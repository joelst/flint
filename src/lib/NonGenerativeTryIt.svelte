<script lang="ts">
  import {
    buildDecisionFromForm,
    buildRankingFromForm,
    DEFAULT_DECISION_QUESTIONS,
    rankingRows,
    type TryItKind,
  } from "./non-generative-try-it";
  import type { DecisionRequest, DecisionResult, RankingRequest, RankingResult } from "./sdk";

  let {
    kind,
    modelAlias,
    cachedVariantIds = [],
    disabledReason = null,
    onRank,
    onDecide,
  }: {
    kind: TryItKind;
    modelAlias: string;
    cachedVariantIds?: string[];
    disabledReason?: string | null;
    onRank: (model: string, variantId: string | undefined, request: RankingRequest) => Promise<RankingResult>;
    onDecide: (model: string, variantId: string | undefined, request: DecisionRequest) => Promise<DecisionResult>;
  } = $props();

  let selectedVariantId = $state(cachedVariantIds[0] ?? "");
  let question = $state("");
  let candidates = $state("");
  let context = $state("");
  let questions = $state(DEFAULT_DECISION_QUESTIONS);
  let decisionState = $state("");
  let busy = $state(false);
  let error = $state<string | null>(null);
  let rankResult = $state<RankingResult | null>(null);
  let decisionResult = $state<DecisionResult | null>(null);

  $effect(() => {
    if (!cachedVariantIds.includes(selectedVariantId)) {
      selectedVariantId = cachedVariantIds[0] ?? "";
    }
  });

  async function run() {
    if (busy || disabledReason) return;
    error = null;
    rankResult = null;
    decisionResult = null;
    busy = true;
    try {
      if (kind === "rank") {
        const built = buildRankingFromForm({ question, candidates, context });
        if (!built.ok) throw new Error(built.error);
        rankResult = await onRank(modelAlias, selectedVariantId || undefined, built.value);
      } else {
        const built = buildDecisionFromForm({ questions, state: decisionState });
        if (!built.ok) throw new Error(built.error);
        decisionResult = await onDecide(modelAlias, selectedVariantId || undefined, built.value);
      }
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }
</script>

<section class="try-it" aria-label={kind === "rank" ? "Try ranking" : "Try decision"}>
  <h4>
    {kind === "rank" ? "Try ranking" : "Try a decision"}
    <span class="try-it-experimental">Experimental</span>
  </h4>
  <p class="small muted">
    Flint has run a decision model on one macOS CPU build only. Ranking models, Windows and GPU
    builds have not been run, so results here are not yet qualified.
  </p>
  <p class="small muted">
    {#if kind === "rank"}
      Orders candidate answers by how well they answer the question. Runs on this device through
      the model's own session, not the chat path.
    {:else}
      Answers typed questions (choice, score or noul) from the state you provide. "noul" is the
      SDK's own spelling: it takes no criteria and answers with a number. Runs on this device through the model's own
      session, not the chat path.
    {/if}
  </p>

  {#if cachedVariantIds.length > 0}
    <label>
      Cached variant
      <select bind:value={selectedVariantId} disabled={busy}>
        {#each cachedVariantIds as variantId (variantId)}
          <option value={variantId}>{variantId}</option>
        {/each}
      </select>
    </label>
  {/if}

  {#if kind === "rank"}
    <label>
      Question
      <input type="text" bind:value={question} placeholder="Optional" disabled={busy} />
    </label>
    <label>
      Candidates, one per line
      <textarea rows="4" bind:value={candidates} disabled={busy}></textarea>
    </label>
    <label>
      Context (JSON, optional)
      <textarea rows="2" bind:value={context} disabled={busy}></textarea>
    </label>
  {:else}
    <label>
      Questions (JSON)
      <textarea rows="6" bind:value={questions} disabled={busy}></textarea>
    </label>
    <label>
      State (JSON, optional)
      <textarea rows="3" bind:value={decisionState} disabled={busy}></textarea>
    </label>
  {/if}

  <div class="try-it-actions">
    <span class="try-it-wrap" title={disabledReason ?? ""}>
      <button type="button" onclick={run} disabled={busy || !!disabledReason}>
        {busy ? "Running…" : kind === "rank" ? "Rank" : "Decide"}
      </button>
    </span>
    {#if disabledReason}<span class="small muted">{disabledReason}</span>{/if}
  </div>

  {#if error}<div class="notice try-it-error" role="alert">{error}</div>{/if}

  <!-- Always present, so a screen reader announces a result that appears later. -->
  <div class="try-it-result" role="status" aria-live="polite">
    {#if rankResult}
      <ol class="try-it-results">
        {#each rankingRows(rankResult) as row}
          <li><span class="try-it-percent">{row.percent}</span> {row.candidate}</li>
        {/each}
      </ol>
    {/if}
    {#if decisionResult}
      <pre class="try-it-json">{JSON.stringify(decisionResult.answers, null, 2)}</pre>
    {/if}
  </div>
</section>

<style>
  .try-it { grid-column: 1 / -1; display: flex; flex-direction: column; gap: 8px; margin-top: 8px; }
  .try-it h4 { margin: 0; display: flex; align-items: center; gap: 8px; }
  .try-it-experimental {
    font-size: 0.7rem; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em;
    padding: 1px 6px; border-radius: 4px;
    border: 1px solid color-mix(in srgb, var(--fg) 40%, var(--border));
  }
  .try-it label { display: flex; flex-direction: column; gap: 4px; font-size: 0.85rem; }
  .try-it textarea, .try-it input { font-family: inherit; font-size: 0.85rem; }
  .try-it-actions { display: flex; align-items: center; gap: 8px; }
  .try-it-wrap { display: inline-block; }
  .try-it-wrap :global(button:disabled) { pointer-events: none; }
  .try-it-results { margin: 0; padding-left: 20px; }
  .try-it-percent { font-variant-numeric: tabular-nums; opacity: 0.75; margin-right: 6px; }
  .try-it-json { margin: 0; padding: 8px; overflow: auto; max-height: 200px; font-size: 0.8rem; }
  .try-it-error { padding: 8px; }
</style>
