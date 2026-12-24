// Model-name classification heuristics shared between the sidecar and the browser bundle.
//
// Some catalog models carry no discriminating task/capability metadata (an opaque ASR
// model like `nemotron-3.5-asr-streaming-0.6b` reports neither), so classification must
// fall back to matching the alias/variant-id text itself. Two independent call sites need
// the exact same answer -- the sidecar's `getSTTModels` IPC query (Audio picker) and the
// frontend's endpoint self-test / chat-vs-audio classifier -- so this module deliberately
// imports nothing, not even Node builtins, and is required by the sidecar and re-exported
// into `src/lib` for the frontend, the same way `prompt-template.js` is shared.

/**
 * Whether a model/variant name looks like a speech (ASR/STT) model based on naming
 * conventions alone, for models whose task/capabilities metadata doesn't say so.
 *
 * `nemotron-speech-...` is the original English-only Nemotron ASR family; newer
 * generations (e.g. `nemotron-3.5-asr-streaming-0.6b`) use an `-asr-` marker instead of
 * `-speech-`, so match either rather than only the original naming.
 *
 * @param {string} name
 * @returns {boolean}
 */
function looksLikeSpeech(name) {
  return /(whisper|parakeet|-stt(?:-|$)|(?:^|-)stt-|nemotron.*(?:speech|asr))/.test(
    (name || '').toLowerCase(),
  );
}

// SDK 2.5.0 renamed the one-shot session tasks: `text-ranking` is now `ranking` and
// `typed-decision` is now `decision`. A catalog, a local registration, or a cached copy can
// still carry the earlier spelling, so both are accepted.
const RANKING_TASKS = new Set(['ranking', 'text-ranking', 'rerank', 'reranking']);
const DECISION_TASKS = new Set(['decision', 'typed-decision']);

/**
 * The non-generative session kind a model's task or capability metadata declares, or null.
 *
 * Matching is by whole token so an unrelated task such as `encoding` or `decision-support-chat`
 * never counts. Task metadata is authoritative; names are not consulted here.
 *
 * @param {unknown} task
 * @param {unknown} [capabilities]
 * @returns {'rank'|'decision'|null}
 */
function modelTaskKind(task, capabilities = '') {
  const tokens = [task, capabilities]
    .flatMap((value) => (Array.isArray(value) ? value : [value]))
    .filter((value) => typeof value === 'string')
    .flatMap((value) => value.toLowerCase().split(/[^a-z0-9-]+/))
    .filter(Boolean);
  if (tokens.some((token) => DECISION_TASKS.has(token))) return 'decision';
  if (tokens.some((token) => RANKING_TASKS.has(token))) return 'rank';
  return null;
}

/**
 * Whether a name carries an explicit reranker marker (`qwen3-reranker-0.6b`), for catalogs
 * that publish no task metadata for it.
 *
 * @param {string} name
 * @returns {boolean}
 */
function looksLikeReranker(name) {
  return /(?:^|[-_.])rerank(?:er|ing)?(?:[-_.:\d]|$)/.test((name || '').toLowerCase());
}

/**
 * Classify whether the currently proven AudioSession URI request shape should
 * be attempted for a speech model.
 *
 * `supported` is intentionally narrow: only Whisper has been verified with
 * Item.audioFromUri() in the pinned SDK. Nemotron needs an ItemQueue/raw-PCM
 * request and Parakeet has no working AudioSession shape yet. Unknown families
 * remain `unknown` so a new model can still probe the additive path and fall
 * back safely if the runtime rejects it.
 *
 * @param {{ alias?: unknown, id?: unknown, info?: {
 *   alias?: unknown, id?: unknown, modelType?: unknown, task?: unknown, capabilities?: unknown
 * } }|null|undefined} model
 * @returns {'supported'|'unsupported'|'unknown'}
 */
function audioSessionUriSupport(model) {
  const info = model?.info || {};
  const names = [
    model?.alias,
    model?.id,
    info.alias,
    info.id,
    info.modelType,
    info.task,
    info.capabilities,
  ].filter((value) => typeof value === 'string').join(' ').toLowerCase();

  if (/parakeet/.test(names) || /nemotron.*(?:speech|asr)/.test(names)) {
    return 'unsupported';
  }
  if (/whisper/.test(names)) return 'supported';
  return 'unknown';
}

export { looksLikeSpeech, looksLikeReranker, modelTaskKind, audioSessionUriSupport };
