// Request limits and shape checks for Foundry Local's non-generative sessions (SDK 2.5.0):
// ranking (`POST /v1/rank`) and typed decisions (`POST /v1/systemone`).
//
// The SDK validates these requests again before dispatch, but only after the sidecar has
// admitted the command, taken a model lease and possibly loaded a multi-gigabyte model. Keeping
// bounds and shape here lets the IPC layer refuse a bad request first. Import-free so the
// frontend can run the same rules before it sends anything.

export const RANK_MAX_ANSWERS = 64;
export const RANK_MAX_ANSWER_CHARS = 8192;
export const RANK_MAX_QUESTION_CHARS = 8192;
export const DECISION_MAX_QUESTIONS = 16;
export const DECISION_MAX_CRITERIA = 255;
/** Serialized size of `context`, `state`, instructions and criteria combined. */
export const STRUCTURED_MAX_JSON_CHARS = 64 * 1024;
export const STRUCTURED_MAX_DEPTH = 12;
const SERIALIZATION_MAX_DEPTH = 4096;
export const DECISION_QUESTION_TYPES = /** @type {const} */ (['noul', 'choice', 'score']);

/**
 * @param {unknown} value
 * @returns {value is Record<string, any>}
 */
function isPlainObject (value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Returns an error message, or null when `value` is a JSON-compatible structured value
 * within the depth bound. Mirrors the SDK's rules: finite numbers, plain objects, no cycles.
 *
 * @param {unknown} value
 * @param {string} name
 * @param {number} [depth]
 * @param {Set<unknown>} [seen]
 * @returns {string|null}
 */
export function structuredValueError (value, name, depth = 0, seen = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? null : `${name} numbers must be finite`;
  if (typeof value !== 'object') return `${name} must contain only JSON-compatible values`;
  if (depth >= STRUCTURED_MAX_DEPTH) return `${name} is nested deeper than ${STRUCTURED_MAX_DEPTH} levels`;
  if (seen.has(value)) return `${name} must not contain cycles`;
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index += 1) {
        const error = structuredValueError(value[index], `${name}[${index}]`, depth + 1, seen);
        if (error) return error;
      }
      return null;
    }
    if (!isPlainObject(value)) return `${name} must contain only plain JSON objects`;
    for (const [key, item] of Object.entries(value)) {
      const error = structuredValueError(item, `${name}.${key}`, depth + 1, seen);
      if (error) return error;
    }
    return null;
  } finally {
    seen.delete(value);
  }
}

/**
 * @param {unknown[]} parts
 * @param {string} label
 * @returns {string|null}
 */
function structuredSizeError (parts, label) {
  let total = 0;
  const oversized = {};
  /** @param {number} size */
  const charge = (size) => {
    total += size;
    if (total > STRUCTURED_MAX_JSON_CHARS) throw oversized;
  };
  /** @param {string} value */
  const chargeString = (value) => {
    // Escaping can only increase the length. Never serialize an already oversized string.
    if (value.length + 2 > STRUCTURED_MAX_JSON_CHARS - total) throw oversized;
    charge(JSON.stringify(value).length);
  };
  /** @param {any} value @returns {Generator<[string, any]>} */
  function * items (value) {
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index += 1) yield [String(index), value[index]];
    } else {
      for (const key in value) {
        if (Object.hasOwn(value, key)) yield [key, value[key]];
      }
    }
  }
  for (const part of parts) {
    if (part === undefined) continue;
    try {
      // Iterate lazily: Object.entries and a full stringify both materialize an oversized
      // value before discovering its size. An explicit stack also preserves serializable
      // extra fields deeper than the structured fields' separate depth limit.
      const ancestors = new Set();
      /** @type {Array<[string, any]>} */
      const root = [['', part]];
      /** @type {Array<{ iterator: Iterator<[string, any]>, root?: boolean, count: number, value?: any, array?: boolean }>} */
      const stack = [{ iterator: root[Symbol.iterator](), root: true, count: 0 }];
      while (stack.length) {
        const frame = stack[stack.length - 1];
        const next = frame.iterator.next();
        if (next.done) {
          ancestors.delete(frame.value);
          stack.pop();
          continue;
        }
        let [key, value] = next.value;
        if (value && typeof value.toJSON === 'function') value = value.toJSON(key);
        if (value instanceof Number || value instanceof String || value instanceof Boolean) value = value.valueOf();
        const type = typeof value;
        const omitted = type === 'undefined' || type === 'function' || type === 'symbol';
        if (omitted && !frame.array) continue;
        if (!frame.root) {
          if (frame.count++) charge(1);
          if (!frame.array) {
            chargeString(key);
            charge(1);
          }
        }
        if (type === 'string') chargeString(value);
        else if (value === null || omitted) charge(4);
        else if (type === 'object') {
          if (ancestors.has(value)) throw new TypeError('Cyclic JSON');
          ancestors.add(value);
          charge(2);
          stack.push({ iterator: items(value), value, array: Array.isArray(value), count: 0 });
        }
        else charge(JSON.stringify(value).length);
      }
    } catch (error) {
      if (error === oversized) return `${label} is larger than ${STRUCTURED_MAX_JSON_CHARS} characters of JSON`;
      // Serialising a value nested thousands of levels deep overflows the stack.
      return `${label} is nested too deeply`;
    }
  }
  return null;
}

/**
 * Keep serializer depth bounded without recursively walking caller-controlled data.
 * @param {unknown[]} parts
 * @param {string} label
 * @returns {string|null}
 */
function structuredDepthError (parts, label) {
  const stack = parts.map(value => ({ value, depth: 0 }));
  while (stack.length) {
    const frame = stack.pop();
    if (!frame) continue;
    const { value, depth } = frame;
    if (typeof value !== 'object' || value === null) continue;
    if (depth >= SERIALIZATION_MAX_DEPTH) {
      return `${label} is nested too deeply to serialize (maximum ${SERIALIZATION_MAX_DEPTH} levels)`;
    }
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index += 1) {
        stack.push({ value: value[index], depth: depth + 1 });
      }
    } else if (isPlainObject(value)) {
      for (const key in value) {
        if (Object.hasOwn(value, key)) stack.push({ value: value[key], depth: depth + 1 });
      }
    } else {
      return `${label} must contain only plain JSON objects`;
    }
  }
  return null;
}

/**
 * Ranking models accept a temperature in (0, 100]; decision models accept exactly 1.0.
 *
 * @param {unknown} temperature
 * @param {boolean} decision
 */
function temperatureError (temperature, decision) {
  if (temperature === undefined) return null;
  if (typeof temperature !== 'number' || !Number.isFinite(temperature) || temperature <= 0 || temperature > 100) {
    return 'temperature must be a number greater than 0 and at most 100';
  }
  if (decision && temperature !== 1) return 'decision temperature must be exactly 1';
  return null;
}

/**
 * @param {{ answers?: unknown, question?: unknown, context?: unknown, temperature?: unknown }} payload
 * @returns {string|null}
 */
export function rankingPayloadError (payload) {
  const answers = payload?.answers;
  if (!Array.isArray(answers) || answers.length === 0) return 'answers must be a non-empty array';
  if (answers.length > RANK_MAX_ANSWERS) return `answers accepts at most ${RANK_MAX_ANSWERS} candidates`;
  for (const answer of answers) {
    if (typeof answer !== 'string' || answer.length === 0) return 'answers must contain only non-empty strings';
    if (answer.length > RANK_MAX_ANSWER_CHARS) {
      return `answers rejects candidates longer than ${RANK_MAX_ANSWER_CHARS} characters`;
    }
  }
  if (payload.question !== undefined) {
    if (typeof payload.question !== 'string') return 'question must be a string';
    if (payload.question.length > RANK_MAX_QUESTION_CHARS) {
      return `question is longer than ${RANK_MAX_QUESTION_CHARS} characters`;
    }
  }
  if (payload.context !== undefined) {
    const sizeError = structuredSizeError([payload.context], 'context');
    if (sizeError) return sizeError;
    const error = structuredValueError(payload.context, 'context');
    if (error) return error;
  }
  return temperatureError(payload.temperature, false);
}

/**
 * @param {{ questions?: unknown, state?: unknown, temperature?: unknown }} payload
 * @returns {string|null}
 */
export function decisionPayloadError (payload) {
  const questions = payload?.questions;
  if (!isPlainObject(questions)) {
    return 'questions must be a non-empty object';
  }
  const sizeError = structuredSizeError([questions, payload.state], 'questions and state');
  if (sizeError) return sizeError;
  const ids = Object.keys(questions);
  if (ids.length === 0) return 'questions must be a non-empty object';
  if (ids.length > DECISION_MAX_QUESTIONS) return `questions accepts at most ${DECISION_MAX_QUESTIONS} entries`;
  for (const id of ids) {
    const question = questions[id];
    if (!isPlainObject(question)) return `questions.${id} must be an object`;
    if (!DECISION_QUESTION_TYPES.includes(question.type)) {
      return `questions.${id}.type must be 'noul', 'choice', or 'score'`;
    }
    if (question.type === 'choice') {
      if (!isPlainObject(question.criteria)) return `questions.${id}.criteria must be an object`;
      const count = Object.keys(question.criteria).length;
      if (count < 1 || count > DECISION_MAX_CRITERIA) {
        return `questions.${id}.criteria must have 1 to ${DECISION_MAX_CRITERIA} entries`;
      }
    } else if (question.type === 'score') {
      if (!Array.isArray(question.criteria)) return `questions.${id}.criteria must be an array`;
      if (question.criteria.length < 1 || question.criteria.length > DECISION_MAX_CRITERIA) {
        return `questions.${id}.criteria must have 1 to ${DECISION_MAX_CRITERIA} entries`;
      }
    } else if (question.criteria !== undefined && question.criteria !== null) {
      return `questions.${id}.criteria is not supported for noul questions`;
    }
    if (question.criteria !== undefined) {
      const error = structuredValueError(question.criteria, `questions.${id}.criteria`);
      if (error) return error;
    }
    if (question.instructions !== undefined) {
      const error = structuredValueError(question.instructions, `questions.${id}.instructions`);
      if (error) return error;
    }
  }
  if (payload.state !== undefined) {
    const error = structuredValueError(payload.state, 'state');
    if (error) return error;
  }
  const temperature = temperatureError(payload.temperature, true);
  if (temperature) return temperature;
  const depthError = structuredDepthError([questions, payload.state], 'decision request');
  if (depthError) return depthError;
  try {
    JSON.stringify(payload);
  } catch {
    return 'decision request is nested too deeply or cannot be serialized';
  }
  return null;
}

/**
 * The session is already bound to a model, so the request carries no `model` field.
 *
 * @param {{ answers: string[], question?: string, context?: unknown, temperature?: number }} payload
 */
export function buildRankingRequest (payload) {
  return {
    answers: [...payload.answers],
    ...(payload.question !== undefined ? { question: payload.question } : {}),
    ...(payload.context !== undefined ? { context: payload.context } : {}),
    ...(payload.temperature !== undefined ? { temperature: payload.temperature } : {}),
  };
}

/** @param {{ questions: object, state?: unknown, temperature?: number }} payload */
export function buildDecisionRequest (payload) {
  return {
    questions: payload.questions,
    ...(payload.state !== undefined ? { state: payload.state } : {}),
    ...(payload.temperature !== undefined ? { temperature: payload.temperature } : {}),
  };
}
