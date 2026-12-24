// Pure support for the ranking / decision "Try it" panel in the model details dialog.
// Kept out of the Svelte component so input parsing and availability rules are tested.

import type { DecisionRequest, RankingRequest, RankingResult } from './sdk';

export type TryItKind = 'rank' | 'decision';

interface TryItModel {
  task?: unknown;
  info?: { task?: unknown } | null;
  isCached?: boolean;
  variants?: Array<{ id?: unknown; cached?: unknown }>;
}

interface TryItAvailability {
  kind: TryItKind | null;
  /** Why the panel cannot run right now; null means it can. */
  disabledReason: string | null;
}

/** The task names SDK 2.5.0 sessions accept. Older runtimes called them text-ranking and typed-decision. */
const EXECUTABLE_TASKS: Record<string, TryItKind> = { ranking: 'rank', decision: 'decision' };
const LEGACY_TASKS: Record<string, string> = { 'text-ranking': 'ranking', 'typed-decision': 'decision' };

/** Catalog variants are the authoritative selectable builds for non-generative trials. */
export function cachedTryItVariantIds(model: TryItModel): string[] {
  if (!Array.isArray(model.variants)) return [];
  const ids: string[] = [];
  for (const variant of model.variants) {
    if (variant?.cached === true && typeof variant.id === 'string' && variant.id.trim()) {
      ids.push(variant.id);
    }
  }
  return ids;
}

/**
 * Decide whether a model offers Try it and whether it can run now. Only the exact SDK 2.5.0
 * task names are executable: the session constructors reject anything else, and a legacy
 * name means the runtime predates them, so the panel explains that instead of failing later.
 * A model that is not downloaded is refused here because loading it would start a download.
 */
export function tryItAvailability(
  model: TryItModel,
  options: { benchmarkActive?: boolean; selfTestActive?: boolean } = {},
): TryItAvailability {
  const task = String(model.task ?? model.info?.task ?? '').trim().toLowerCase();
  const legacy = LEGACY_TASKS[task];
  if (legacy) {
    return {
      kind: legacy === 'ranking' ? 'rank' : 'decision',
      disabledReason: `This runtime labels the model '${task}'. Try it needs Foundry Local SDK 2.5.0, which calls it '${legacy}'.`,
    };
  }
  const kind = EXECUTABLE_TASKS[task] ?? null;
  if (!kind) return { kind: null, disabledReason: null };
  if (model.isCached !== true && cachedTryItVariantIds(model).length === 0) {
    return { kind, disabledReason: 'Download this model first; Try it does not start downloads.' };
  }
  if (options.benchmarkActive) {
    return { kind, disabledReason: 'A benchmark run is active. Try it is available when it finishes.' };
  }
  if (options.selfTestActive) {
    return { kind, disabledReason: 'The endpoint self-test is running. Try it is available when it finishes.' };
  }
  return { kind, disabledReason: null };
}

/** Hold the shared pool-mutation fence for the entire trial, including failures. */
export async function runTryItWithPoolFence<T>(options: {
  blocked: () => string | null;
  begin: () => () => void;
  run: () => Promise<T>;
  refresh?: () => Promise<void>;
}): Promise<T> {
  const reason = options.blocked();
  if (reason) throw new Error(reason);
  const release = options.begin();
  try {
    let result!: T;
    let runFailed = false;
    let runError: unknown;
    try {
      result = await options.run();
    } catch (error) {
      runFailed = true;
      runError = error;
    }

    let refreshFailed = false;
    let refreshError: unknown;
    try {
      if (options.refresh) await options.refresh();
    } catch (error) {
      refreshFailed = true;
      refreshError = error;
    }

    if (runFailed && refreshFailed) {
      const message = (error: unknown) => error instanceof Error ? error.message : String(error);
      throw new AggregateError(
        [runError, refreshError],
        `Try it failed: ${message(runError)}; pool refresh failed: ${message(refreshError)}.`,
      );
    }
    if (runFailed) throw runError;
    if (refreshFailed) throw refreshError;
    return result;
  } finally {
    release();
  }
}

/** One candidate per non-empty line; surrounding whitespace is dropped. */
function parseCandidateLines(text: string): string[] {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

type JsonParse<T> = { ok: true; value: T } | { ok: false; error: string };

/** Parse an optional JSON field. Blank text means "not provided". */
function parseOptionalJson(text: string, label: string): JsonParse<unknown | undefined> {
  const trimmed = text.trim();
  if (!trimmed) return { ok: true, value: undefined };
  try {
    return { ok: true, value: JSON.parse(trimmed) };
  } catch (error) {
    const reason = error instanceof SyntaxError ? error.message : 'invalid JSON';
    return { ok: false, error: `${label} is not valid JSON: ${reason}` };
  }
}

export function buildRankingFromForm(form: {
  question: string;
  candidates: string;
  context: string;
}): JsonParse<RankingRequest> {
  const context = parseOptionalJson(form.context, 'Context');
  if (!context.ok) return context;
  const question = form.question.trim();
  return {
    ok: true,
    value: {
      answers: parseCandidateLines(form.candidates),
      ...(question ? { question } : {}),
      ...(context.value !== undefined ? { context: context.value as RankingRequest['context'] } : {}),
    },
  };
}

export function buildDecisionFromForm(form: {
  questions: string;
  state: string;
}): JsonParse<DecisionRequest> {
  const questions = parseOptionalJson(form.questions, 'Questions');
  if (!questions.ok) return questions;
  if (questions.value === undefined) return { ok: false, error: 'Questions are required.' };
  const state = parseOptionalJson(form.state, 'State');
  if (!state.ok) return state;
  return {
    ok: true,
    value: {
      questions: questions.value as DecisionRequest['questions'],
      ...(state.value !== undefined ? { state: state.value as DecisionRequest['state'] } : {}),
    },
  };
}

export const DEFAULT_DECISION_QUESTIONS = JSON.stringify(
  {
    urgency: {
      type: 'choice',
      criteria: { low: 'Can wait', high: 'Needs attention today' },
    },
  },
  null,
  2,
);

interface RankingRow {
  rank: number;
  candidate: string;
  /** Percentage with one decimal, from the model's own probability. */
  percent: string;
}

/** Rows in the order the model ranked them, tolerating a result missing optional fields. */
export function rankingRows(result: Pick<RankingResult, 'ranked'> | null | undefined): RankingRow[] {
  const rows = Array.isArray(result?.ranked) ? result!.ranked : [];
  return [...rows]
    .sort((a, b) => a.rank - b.rank)
    .map((row) => ({
      rank: row.rank,
      candidate: row.candidate,
      percent: `${(Math.max(0, Math.min(1, Number(row.prob) || 0)) * 100).toFixed(1)}%`,
    }));
}
