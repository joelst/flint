// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  buildDecisionRequest,
  buildRankingRequest,
  decisionPayloadError,
  rankingPayloadError,
  RANK_MAX_ANSWERS,
  RANK_MAX_ANSWER_CHARS,
  RANK_MAX_QUESTION_CHARS,
  STRUCTURED_MAX_DEPTH,
  STRUCTURED_MAX_JSON_CHARS,
  structuredValueError,
} from './non-generative-requests.js';

describe('rankingPayloadError', () => {
  it('accepts a minimal and a full request', () => {
    expect(rankingPayloadError({ answers: ['a'] })).toBeNull();
    expect(rankingPayloadError({
      answers: ['a', 'b'], question: 'which?', context: { doc: ['x', 1, null, true] }, temperature: 0.5,
    })).toBeNull();
  });

  it('rejects empty, oversized and non-string candidates', () => {
    expect(rankingPayloadError({})).toMatch(/non-empty array/);
    expect(rankingPayloadError({ answers: [] })).toMatch(/non-empty array/);
    expect(rankingPayloadError({ answers: ['a', ''] })).toMatch(/non-empty strings/);
    expect(rankingPayloadError({ answers: [1] })).toMatch(/non-empty strings/);
    expect(rankingPayloadError({ answers: Array(RANK_MAX_ANSWERS + 1).fill('a') })).toMatch(/at most/);
    expect(rankingPayloadError({ answers: ['x'.repeat(RANK_MAX_ANSWER_CHARS + 1)] })).toMatch(/longer than/);
  });

  it('bounds the question, the structured context and the temperature', () => {
    expect(rankingPayloadError({ answers: ['a'], question: 3 })).toMatch(/question must be a string/);
    expect(rankingPayloadError({ answers: ['a'], question: 'q'.repeat(RANK_MAX_QUESTION_CHARS) })).toBeNull();
    expect(rankingPayloadError({ answers: ['a'], question: 'q'.repeat(RANK_MAX_QUESTION_CHARS + 1) }))
      .toMatch(/question is longer than/);
    expect(rankingPayloadError({ answers: ['a'], context: { n: Infinity } })).toMatch(/finite/);
    expect(rankingPayloadError({ answers: ['a'], context: 'x'.repeat(STRUCTURED_MAX_JSON_CHARS) })).toMatch(/larger than/);
    expect(rankingPayloadError({ answers: ['a'], temperature: 0 })).toMatch(/temperature/);
    expect(rankingPayloadError({ answers: ['a'], temperature: 101 })).toMatch(/temperature/);
    expect(rankingPayloadError({ answers: ['a'], temperature: 100 })).toBeNull();
  });
});

describe('decisionPayloadError', () => {
  const choice = { type: 'choice', criteria: { yes: 'agree', no: 'disagree' } };

  it('accepts each question type', () => {
    expect(decisionPayloadError({
      questions: { a: choice, b: { type: 'score', criteria: ['low', 'high'] }, c: { type: 'noul' } },
      state: { facts: [1, 2] },
    })).toBeNull();
    expect(decisionPayloadError({ questions: { c: { type: 'noul', criteria: null } } })).toBeNull();
  });

  it('rejects malformed questions before any model is loaded', () => {
    expect(decisionPayloadError({})).toMatch(/non-empty object/);
    expect(decisionPayloadError({ questions: {} })).toMatch(/non-empty object/);
    expect(decisionPayloadError({ questions: [choice] })).toMatch(/non-empty object/);
    expect(decisionPayloadError({ questions: { a: 'x' } })).toMatch(/questions\.a must be an object/);
    expect(decisionPayloadError({ questions: { a: { type: 'rank' } } })).toMatch(/type must be/);
    expect(decisionPayloadError({ questions: { a: { type: 'choice', criteria: ['x'] } } })).toMatch(/must be an object/);
    expect(decisionPayloadError({ questions: { a: { type: 'choice', criteria: {} } } })).toMatch(/1 to 255/);
    expect(decisionPayloadError({ questions: { a: { type: 'score', criteria: {} } } })).toMatch(/must be an array/);
    expect(decisionPayloadError({ questions: { a: { type: 'score', criteria: [] } } })).toMatch(/1 to 255/);
    expect(decisionPayloadError({ questions: { a: { type: 'noul', criteria: ['x'] } } })).toMatch(/not supported for noul/);
  });

  it('requires the exact decision temperature the SDK enforces', () => {
    expect(decisionPayloadError({ questions: { a: choice }, temperature: 1 })).toBeNull();
    expect(decisionPayloadError({ questions: { a: choice }, temperature: 0.7 })).toMatch(/exactly 1/);
    expect(decisionPayloadError({ questions: { a: choice }, temperature: 'hot' })).toMatch(/temperature/);
  });

  it('bounds the number of questions, the combined size, instructions and state', () => {
    const many = Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`q${i}`, { type: 'noul' }]));
    expect(decisionPayloadError({ questions: many })).toMatch(/at most 16/);
    expect(decisionPayloadError({
      questions: { a: choice }, state: 'x'.repeat(STRUCTURED_MAX_JSON_CHARS),
    })).toMatch(/larger than/);
    expect(decisionPayloadError({ questions: { a: { ...choice, instructions: { n: NaN } } } })).toMatch(/finite/);
    expect(decisionPayloadError({ questions: { a: choice }, state: () => 1 })).toMatch(/JSON-compatible/);
  });

  it('reports a field nested too deeply to serialise instead of throwing', () => {
    // An unvalidated extra key is not depth-checked, and stringifying it overflows the stack.
    let deep: unknown = 'x';
    for (let i = 0; i < 200_000; i += 1) deep = [deep];
    expect(() => JSON.stringify(deep)).toThrow(RangeError);
    expect(decisionPayloadError({ questions: { a: { type: 'noul', extra: deep } } })).toMatch(/nested too deeply/);
  });
});

describe('structuredValueError', () => {
  it('rejects cycles, class instances and excessive depth but allows a shared reference', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(structuredValueError(cyclic, 'v')).toMatch(/cycles/);
    expect(structuredValueError(new Date(), 'v')).toMatch(/plain JSON objects/);
    let deep: unknown = 'x';
    for (let i = 0; i <= STRUCTURED_MAX_DEPTH; i += 1) deep = [deep];
    expect(structuredValueError(deep, 'v')).toMatch(/nested deeper/);
    const shared = { a: 1 };
    expect(structuredValueError([shared, shared], 'v')).toBeNull();
  });
});

describe('request builders', () => {
  it('drop the model field and unset options so the bound session decides', () => {
    expect(buildRankingRequest({ answers: ['a'], question: 'q', context: { c: 1 } }))
      .toEqual({ answers: ['a'], question: 'q', context: { c: 1 } });
    expect(buildRankingRequest({ answers: ['a'], temperature: 2 })).toEqual({ answers: ['a'], temperature: 2 });
    expect(buildDecisionRequest({ questions: { a: { type: 'noul' } } })).toEqual({ questions: { a: { type: 'noul' } } });
    expect(buildDecisionRequest({ questions: {}, state: { s: 1 }, temperature: 1 }))
      .toEqual({ questions: {}, state: { s: 1 }, temperature: 1 });
  });
});
