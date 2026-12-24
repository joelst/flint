import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildDecisionFromForm,
  buildRankingFromForm,
  cachedTryItVariantIds,
  DEFAULT_DECISION_QUESTIONS,
  rankingRows,
  runTryItWithPoolFence,
  tryItAvailability,
} from './non-generative-try-it';
import { decisionPayloadError } from '../../sidecar/non-generative-requests.js';

describe('tryItAvailability', () => {
  it('offers nothing for chat, embedding or unlabeled models', () => {
    expect(tryItAvailability({ task: 'chat-completion', isCached: true })).toEqual({ kind: null, disabledReason: null });
    expect(tryItAvailability({ isCached: true })).toEqual({ kind: null, disabledReason: null });
  });

  it('enables a cached model that declares an SDK 2.5.0 task, read from task or info.task', () => {
    expect(tryItAvailability({ task: 'ranking', isCached: true })).toEqual({ kind: 'rank', disabledReason: null });
    expect(tryItAvailability({ info: { task: 'Decision' }, isCached: true }))
      .toEqual({ kind: 'decision', disabledReason: null });
  });

  it('offers only explicitly cached variant IDs and enables a cached build when the default is uncached', () => {
    const model = {
      task: 'ranking',
      isCached: false,
      variants: [
        { id: 'rank-cpu:1', cached: true },
        { id: 'rank-cuda:2', cached: false },
        { id: '', cached: true },
      ],
    };
    expect(cachedTryItVariantIds(model)).toEqual(['rank-cpu:1']);
    expect(tryItAvailability(model)).toEqual({ kind: 'rank', disabledReason: null });
  });

  it('refuses a model that is not downloaded rather than starting a download', () => {
    const result = tryItAvailability({ task: 'ranking', isCached: false });
    expect(result.kind).toBe('rank');
    expect(result.disabledReason).toMatch(/Download this model first/);
    expect(tryItAvailability({ task: 'ranking' }).disabledReason).toMatch(/Download/);
  });

  it('explains legacy task names instead of running them, whatever the cache state', () => {
    const rank = tryItAvailability({ task: 'text-ranking', isCached: true });
    expect(rank.kind).toBe('rank');
    expect(rank.disabledReason).toMatch(/'text-ranking'.*SDK 2\.5\.0.*'ranking'/);
    const decision = tryItAvailability({ task: 'typed-decision', isCached: true });
    expect(decision.kind).toBe('decision');
    expect(decision.disabledReason).toMatch(/'decision'/);
  });

  it('is unavailable while a benchmark holds the pool', () => {
    expect(tryItAvailability({ task: 'decision', isCached: true }, { benchmarkActive: true }).disabledReason)
      .toMatch(/benchmark/);
  });

  it('is unavailable during an endpoint self-test', () => {
    expect(tryItAvailability({ task: 'ranking', isCached: true }, { selfTestActive: true }).disabledReason)
      .toMatch(/endpoint self-test/i);
  });
});

describe('Try it pool fence', () => {
  it('refuses a trial before booking or starting when an exclusive run is active', async () => {
    let booked = false;
    let started = false;
    await expect(runTryItWithPoolFence({
      blocked: () => 'Endpoint self-test is running',
      begin: () => { booked = true; return () => {}; },
      run: async () => { started = true; },
    })).rejects.toThrow('Endpoint self-test is running');
    expect(booked).toBe(false);
    expect(started).toBe(false);
  });

  it('holds the mutation until the trial settles and releases it on success or failure', async () => {
    let count = 0;
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const begin = () => { count += 1; return () => { count -= 1; }; };
    const trial = runTryItWithPoolFence({ blocked: () => null, begin, run: () => pending });
    expect(count).toBe(1);
    finish();
    await trial;
    expect(count).toBe(0);
    await expect(runTryItWithPoolFence({
      blocked: () => null,
      begin,
      run: async () => { throw new Error('trial failed'); },
    })).rejects.toThrow('trial failed');
    expect(count).toBe(0);
  });

  it('refreshes pool state before releasing the fence on success and failure, preserving both errors', async () => {
    let count = 0;
    const order: string[] = [];
    const begin = () => {
      count += 1;
      return () => { order.push(`release:${count}`); count -= 1; };
    };
    const refresh = async () => { order.push(`refresh:${count}`); };

    await expect(runTryItWithPoolFence({
      blocked: () => null,
      begin,
      run: async () => { order.push('run'); return 'ok'; },
      refresh,
    })).resolves.toBe('ok');
    expect(order).toEqual(['run', 'refresh:1', 'release:1']);

    const runError = new Error('trial failed');
    const refreshError = new Error('pool refresh failed');
    await expect(runTryItWithPoolFence({
      blocked: () => null,
      begin,
      run: async () => { throw runError; },
      refresh: async () => {
        order.push(`failed-refresh:${count}`);
        throw refreshError;
      },
    })).rejects.toMatchObject({
      name: 'AggregateError',
      errors: [runError, refreshError],
    });
    expect(count).toBe(0);
    expect(order.at(-2)).toBe('failed-refresh:1');
    expect(order.at(-1)).toBe('release:1');
  });
});

describe('form parsing', () => {
  it('splits candidates by line and drops blanks', () => {
    expect(buildRankingFromForm({ question: '', candidates: ' a \r\n\n b\n  \nc', context: '' }))
      .toEqual({ ok: true, value: { answers: ['a', 'b', 'c'] } });
  });

  it('treats blank optional JSON as absent and reports malformed JSON by field', () => {
    const form = { question: '', candidates: 'a', context: '  ' };
    expect(buildRankingFromForm(form)).toEqual({ ok: true, value: { answers: ['a'] } });
    expect(buildRankingFromForm({ ...form, context: '{"a":1}' }))
      .toEqual({ ok: true, value: { answers: ['a'], context: { a: 1 } } });
    const bad = buildRankingFromForm({ ...form, context: '{nope' });
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.error).toMatch(/^Context is not valid JSON/);
  });

  it('builds a ranking request, omitting empty optional parts', () => {
    expect(buildRankingFromForm({ question: ' ', candidates: 'x\ny', context: '' }))
      .toEqual({ ok: true, value: { answers: ['x', 'y'] } });
    expect(buildRankingFromForm({ question: 'q?', candidates: 'x', context: '["doc"]' }))
      .toEqual({ ok: true, value: { answers: ['x'], question: 'q?', context: ['doc'] } });
    expect(buildRankingFromForm({ question: '', candidates: 'x', context: '{' }).ok).toBe(false);
  });

  it('requires decision questions and accepts the bundled example', () => {
    expect(buildDecisionFromForm({ questions: '', state: '' })).toEqual({ ok: false, error: 'Questions are required.' });
    expect(buildDecisionFromForm({ questions: '{', state: '' }).ok).toBe(false);
    expect(buildDecisionFromForm({ questions: '{}', state: 'nope' }).ok).toBe(false);
    const example = buildDecisionFromForm({ questions: DEFAULT_DECISION_QUESTIONS, state: '{"ticket":"printer jam"}' });
    expect(example.ok).toBe(true);
    // The shipped example must satisfy the same rules the sidecar enforces.
    expect(example.ok && decisionPayloadError(example.value)).toBeNull();
  });
});

describe('rankingRows', () => {
  it('orders by rank and formats probabilities as bounded percentages', () => {
    const rows = rankingRows({
      ranked: [
        { rank: 2, id: 'b', index: 1, candidate: 'b', prob: 0.1234 },
        { rank: 1, id: 'a', index: 0, candidate: 'a', prob: 0.9 },
        { rank: 3, id: 'c', index: 2, candidate: 'c', prob: 7 },
        { rank: 4, id: 'd', index: 3, candidate: 'd', prob: Number.NaN },
      ],
    });
    expect(rows.map((row) => row.candidate)).toEqual(['a', 'b', 'c', 'd']);
    expect(rows.map((row) => row.percent)).toEqual(['90.0%', '12.3%', '100.0%', '0.0%']);
  });

  it('tolerates a missing result', () => {
    expect(rankingRows(null)).toEqual([]);
    expect(rankingRows({} as never)).toEqual([]);
  });
});

describe('Try it panel markup', () => {
  const source = readFileSync(join(process.cwd(), 'src', 'lib', 'NonGenerativeTryIt.svelte'), 'utf8');

  it('selects and passes a cached model variant to both session commands', () => {
    expect(source).toContain('bind:value={selectedVariantId}');
    expect(source).toContain('onRank(modelAlias, selectedVariantId || undefined, built.value)');
    expect(source).toContain('onDecide(modelAlias, selectedVariantId || undefined, built.value)');
  });

  it('announces both failures and results to a screen reader', () => {
    expect(source).toContain('class="notice try-it-error" role="alert"');
    // The live region wraps the result and is always in the DOM, so a later result is announced.
    const region = source.indexOf('role="status" aria-live="polite"');
    expect(region).toBeGreaterThan(-1);
    expect(source.indexOf('{#if rankResult}')).toBeGreaterThan(region);
    expect(source.indexOf('{#if decisionResult}')).toBeGreaterThan(region);
  });
});
