# Backlog

Open work only. Completed items are deleted, not archived — `git log` and `CHANGELOG.md`
hold the history. Durable facts belong in
[`.github/copilot-instructions.md`](../.github/copilot-instructions.md), not here.

Verify an item against the tree before acting on it.

**1.0 sequenced work lives in [PRODUCT_PLAN.md](./PRODUCT_PLAN.md)** against the bar in
[RELEASE_ROADMAP.md](../RELEASE_ROADMAP.md). This file is deferred and post-1.0 only.
Do not add 1.0 work here; that duplicates the plan and the two will drift.

**Linux work is deferred:** preserve existing checks and mappings. Continue
Linux-specific work only where it is already part of another feature; shared
Windows/macOS fixes do not establish Linux release support. 1.0 production is
Windows; macOS Apple Silicon is evaluation-only.

## Audio

- [ ] **Convert instead of rejecting** — the browser now transcodes formats its audio
      decoder supports to 16 kHz mono PCM WAV and rejects conversion failures without
      sending invalid bytes; broader WebM/Opus and MP3 coverage still needs a decoder
      that doesn't bloat the bundle. Not a 1.0 blocker; document supported formats
      in the operator runbook / USER_GUIDE as part of 1.0 docs.
- [ ] **Word-level timestamps** — blocked upstream
      ([microsoft/Foundry-Local#392](https://github.com/microsoft/Foundry-Local/issues/392),
      open). Revisit when granularity lands; `parakeet-tdt-0.6b-v2` is already in the
      catalog and produces word timings natively.

## Test coverage (ongoing)

These are engineering hygiene, not the 1.0 testing criterion (that bar is unit +
contract + sidecar E2E + packaged Windows smoke in PRODUCT_PLAN Wave 7).

- [ ] **`+page.svelte` is untested** and holds most of the app (`@ts-nocheck`). Keep
      extracting pure logic into `src/lib/*.ts` with tests rather than testing the
      component. The line count is the progress measure for that extraction — keep
      it current.
- [ ] **No component-test layer** — `@testing-library/svelte` is a dependency; no
      `*.svelte` tests exercise UI. Out of the 1.0 bar.
- [ ] **Coverage allowlist blind spots** — `vite.config.js` measures an allowlist of
      files at 97/94/84/95, deliberately set just under actual so regressions fail.
      Outside the allowlist: `src/lib/sdk.ts` and `sidecar/foundry-sidecar.js`, both
      core paths. Add them as they gain tests rather than widening the allowlist and
      dropping the thresholds to accommodate them.

## Runtime strategy

- [ ] **Rust runtime replacement** — deferred pending parity and measured benefit.
      Preserve one model-manager authority and separate-process crash isolation;
      do not keep competing JS/Rust runtimes or replay uncertain operations. Gate:
      [PRODUCT_PLAN.md](./PRODUCT_PLAN.md)#gate-for-reconsidering-a-rust-runtime-replacement.
- [ ] **Runtime contract suite** — golden JSON-lines transcripts (service
      start/stop with rollback, load/unload, cancel during download, partial
      accelerator registration, process-kill recovery, gateway autoload and
      replay) runnable against any runtime executable. It is the missing row of the
      Rust gate and is useful before any Rust work. See
      [PLATFORM_REVIEW.md](./PLATFORM_REVIEW.md#rust).
- [ ] **BYOM import blocks the sidecar event loop** — import copies with
      synchronous `copyFileSync` and retries with `Atomics.wait`. Replace both with
      async equivalents; no toolchain change needed.
- [ ] **Port `web-tool.js` to the Rust host (optional)** — only after shared
      table-driven vectors keep `web-address-policy.js` and its Rust counterpart in
      agreement; it does not remove Node by itself.
- [ ] **Shrink the bundled-Node spawn surface** — packaged builds already ship Node
      22, so end users do not install Node. Remaining work is attack-surface
      reduction, not restoring a user-visible Node requirement.

## Endpoint / agent compatibility (post-1.0)

1.0 integrations are chat-completion recipes plus the behavioral self-test
(PRODUCT_PLAN Wave 5). The items below stay open after that.

- [ ] **Broader response-shape conformance** — gateway chat JSON and SSE already
      remove Foundry-only fields and emit one OpenAI-shaped message or delta choice
      when JSON is within the bounded normalization threshold; larger JSON responses
      remain byte-preserving pass-through. Broader endpoint capability conformance
      remains open.
- [ ] **Qualify ranking and decision beyond one macOS model** — experimental, not
      a release gate. `kev-0.8b` (CPU) runs through IPC `decide` and the gateway
      `/v1/systemone` on macOS. Still open: `clm-v0.1-8b` ranking on any host, a
      Windows host and GPU builds, the Try it panel in the installed app, and
      `kev-4b`. Record the native wording for an unloaded model on `/v1/rank`
      (the gateway no longer relies on it, because it settles residency before
      forwarding).
- [ ] **Fence Try it as a pool mutation** — the Try it panel calls `rankCandidates` and
      `decide` directly, so a cold trial can load a model, and under a residency cap evict
      another, while the endpoint self-test is running and expects to restore the pool it
      snapshotted. Wrap both callbacks in `blockedByExclusivePoolRun()` and
      `beginPoolMutation()` as the Models and Monitor actions are, and add a wiring test.
- [ ] **Filter `/v1/models` to downloaded models** — on SDK 2.5.0 (macOS) the native
      listing carried all 90 catalog variants while two were cached, and the gateway
      passes it through, so Open WebUI, Continue and similar pickers can offer builds
      that are not downloaded. Flint's own endpoint self-test already skips them. Not yet
      checked on older SDKs. Filter with the cached-model
      registry, keeping local registrations, and add a gateway test.
- [ ] **Virtual model aliases** (`flint/fast` → a model) — deferred. Needs
      collision and cycle handling, a cached-only and remote-autoload policy,
      physical-model leases, self-test mapping, and reporting a routed variant only
      when the load confirms it. No silent fallback. See
      [PLATFORM_REVIEW.md](./PLATFORM_REVIEW.md#request-routing).
- [ ] **Peer OpenAI-compatible endpoints** (Llama on Windows, Ollama, LM Studio) in
      Compare and Benchmark, labelled with runtime and format; then gateway
      federation. Needs endpoint profiles with secrets outside `localStorage`.
- [ ] **Azure ML registry catalog** (`CatalogType.AzureRegistry`) — needs native API
      v4, an Azure identity, and a registry to test against. See
      [PLATFORM_REVIEW.md](./PLATFORM_REVIEW.md#azure-ml-registry-catalog-not-wired).
- [ ] **Promote `research-needed` integrations** (OpenCode, Codex CLI, Cline, Zed,
      Hermes Agent, Droid, Pi, desktop chat clients) with a recorded run against a
      live endpoint each.
- [ ] **Recorded BYOM embedding recipe** — gateway autoload and `embedTexts` are
      present (PRODUCT_PLAN Wave 9). The cached Qwen3 0.6B catalog model passed
      `/v1/embeddings` and `embedTexts` IPC; the cached 8B model passed both
      paths as well. An isolated SDK 2.4.0 local-registration probe using a
      temporary external copy of the cached 0.6B folder returned two finite
      1,024-dimensional vectors with CUDA masked to GPU 1. Cache metadata
      identifies the export as
      `azureml://registries/azureml/models/qwen3-embedding-0.6b-cuda-gpu/versions/1`
      with Apache-2.0 licensing; the candidate upstream
      [Qwen/Qwen3-Embedding-0.6B](https://huggingface.co/Qwen/Qwen3-Embedding-0.6B/tree/97b0c614be4d77ee51c0cef4e5f07c00f9eb65b3)
      is pinned to that Hub revision. This evidence is from SDK/core 2.4.0; Flint
      now pins 2.5.0 and none of it has been re-run there. Available
      metadata does not tie the registry export to that source commit. The
      pinned candidate procedure is recorded in
      [the Olive recipe note](./spikes/qwen3-embedding-olive-recipe.md); fresh
      pinned-environment replay and BYOM embedding smoke passed. The portable
      export also reached SciFact Recall@10 0.83489 and nDCG@10 0.70395 over
      the full corpus and 300 judged test queries through Flint on GPU 1;
      the cached registry artifact's provenance and quality remain unproven.
      A temporary build
      using the pinned model snapshot and recipe commit was imported and
      validated through sidecar 2.4.0 gateway and IPC; detailed evidence is in
      PRODUCT_PLAN. The upstream checked-in recipe required disabling
      input-embedding quantization and temporarily hiding the optional TensorRT
      provider DLL, so it is not reproducible from its checked-in configuration.
      Microsoft maintains
      an [Olive CUDA recipe at pinned repository commit
      `1ebab74`](https://github.com/microsoft/olive-recipes/tree/1ebab74ab474869c53575954fda0772cee723ecf/Qwen-Qwen3-Embedding-0.6B/cuda)
      that builds an ONNX GenAI INT4 model from this upstream model, but its
      config omits the Hugging Face revision and its README installs Olive from
      `main`; it also requires copying `config_sentence_transformers.json` and
      correcting `tie_word_embeddings` after export. Treat it as a candidate
      recipe, not as evidence for the existing AzureML artifact. Its
      `requirements.txt` pins only
      `onnxruntime-genai-cuda==0.12.2` and `transformers==4.52.4`; `olive-ai`,
      `onnxruntime-gpu`, and the other tooling dependencies are unpinned.
      Continue source review at commit
      [`5522c6f`](https://github.com/continuedev/continue/commit/5522c6f44ca0ac3528b37244818fbfa39b5af470)
      indicates local indexing does not require a Continue account: the VS Code
      adapter provides local IDE settings with an empty user token, and the
      indexer builds when an embed-role model and an indexing context provider
      are configured. The codebase provider requests embeddings, full-text, and
      chunk indexes; remote chunk-cache lookup is optional and missing chunks
      are computed locally. An isolated VS Code Insiders profile running
      Continue 2.0.0 completed a codebase index through Flint's real SDK/core
      2.4.0 gateway using the `codebase` context provider and an explicit
      `embed`-role model. With cached
      `qwen3-embedding-0.6b-cuda-gpu:1` on physical GPU 1 and a CUDA-only
      provider filter, it sent 101 `/v1/embeddings` requests and populated
      3,179 vector-cache rows across 782 indexed paths; pool `inFlight` returned
      to zero and the indexing lock was released. This verifies Continue
      indexing through Flint's local endpoint, not normal all-provider
      startup, ranked-retrieval quality for the cached artifact, or packaged-app
      behavior. The separately replayed BYOM export passed a source-pinned
      SciFact retrieval evaluation; cached catalog-export provenance remains open.
      An isolated Continue 2.0.0 run against that BYOM export required base64
      embeddings. After Flint supported float32 base64 for local models,
      the paired HTTP response and two persisted cache rows matched at 1,024
      components and identical float32 hashes. The earlier unpaired
      256-component observation from the cached catalog artifact is still open.
      The [onnx-community ONNX export](https://huggingface.co/onnx-community/Qwen3-Embedding-0.6B-ONNX/tree/c25a394dd583836952667c12f008335071b3f43d)
      explicitly targets Transformers.js and is not a tested ONNX Runtime GenAI
      folder, so it does not close the recipe gate. The upstream
      [0.6B](https://huggingface.co/Qwen/Qwen3-Embedding-0.6B/discussions/18)
      and [8B](https://huggingface.co/Qwen/Qwen3-Embedding-8B/discussions/13)
      ONNX conversion discussions likewise show SBERT/Optimum exports, not
      ONNX Runtime GenAI folders. The separate
      [onnx-community/Qwen3-8B-ONNX](https://huggingface.co/onnx-community/Qwen3-8B-ONNX)
      recipe is for the Qwen3-8B chat model, not its embedding variant.

## Dependencies

- [ ] **Trial TypeScript 7.x** on a branch (`~6.0.3` today); `checkJs` over the
      sidecar is untested there.
- [ ] **Rust release profile** — no `[profile.release]` or `rust-version`. Add
      `lto`/`strip`/`codegen-units`; do not use `panic = "abort"` until
      child-process cleanup is tested.
- [ ] **Migrate `tauri-plugin-shell::open` to the opener plugin** when upstream
      removes it; update `security-boundary.test.ts` and the capability ACL
      together.
- [ ] **macOS quarantines the SDK's ad-hoc-signed dylib** — see docs/DEVELOPMENT.md.
      Not fixable here (Microsoft would need to notarize it); revisit when the SDK
      pin moves. Separate from Flint.app signing, which is a post-1.0 calendar item.

## Operation outcomes

- [ ] **Text Compare aborts on an ordinary service-start failure, which is a policy
      choice rather than a technical requirement.** The sidecar can serve text Compare
      through direct SDK inference with no HTTP endpoint, so a run could in principle
      proceed without the web service. Compare currently requires the endpoint for
      every slot because that is the path it shares with the rest of the app;
      relaxing it would mean a second inference path to keep correct. Revisit if
      endpoint startup proves to be a common failure in practice.

- [ ] **`setBenchmarkExclusive(false)` has no way to reject a stale release.** The client
      (`pendingExclusiveRelease` in `+page.svelte`) now tracks every outstanding release call
      (not just the newest) so a later run's acquire correctly waits for all of them, but the
      `join()` calls that guard remain unbounded — if a dispatched release call's IPC promise
      never settles (sidecar wedged without crashing, so `drainPending` never fires), a later
      Start/Resume can block forever. A sidecar-side generation/lease token — acquire returns a
      generation id, release must supply it, and a release for a superseded generation is a
      safe no-op — would let the client bound every wait without needing perfect client-side
      promise tracking at all, since a stale release could never clear a newer acquire's flag.
      Bigger change (new payload field in three schema locations plus client plumbing); revisit
      if the current client-side tracking proves fragile in practice.

## Conversation persistence (post-1.0)

Quit-flush and conversation-id stream routing are PRODUCT_PLAN Wave 2.

- [ ] **The settings baseline cannot be edited.** Per-conversation settings now apply,
      resolved against an application baseline held in `appSettingDefaults`. That
      baseline is deliberately stable — an in-chat change belongs to the chat, and
      moving the baseline underneath every conversation that inherits from it is a
      different operation — but there is no control that performs that different
      operation. Persona, context length and thread view are therefore frozen at
      whatever was persisted before the upgrade: the projection that writes the
      settings blob deliberately does not emit them from the live chat.

      The model alias is the exception, and intentionally so. It is read back from
      `selectedModelAlias`, the application's pre-existing "last model used" value,
      which drives startup prewarming and is what a rolled-back build would chat
      with. The component still writes it on every model switch, so the alias part
      of the baseline does move between sessions. That is the right trade: an
      inheriting conversation should open with a model that works, and unlike a
      persona an alias does not carry the previous chat's character. Only
      conversations created before this feature inherit at all, since new ones are
      stamped explicitly. Closing this means a "defaults for new chats" control in
      Settings.
- [ ] **The export cannot always prove where it landed.** `classifyDestination`
      refuses an application-data destination by comparing filesystem identity, and
      detects a symlinked ancestor by disagreement between `stat` and `lstat`. It
      cannot see aliasing that leaves no link — a bind mount, or a hard-linked
      directory — and Windows reports no `dev`/`ino` through the pinned `plugin-fs`,
      so the whole check degrades to "unverified" there. The Save dialog also grants
      the chosen file rather than its ancestors, so an ordinary Downloads export is
      expected to report unverified. The file is written either way and the
      uncertainty is stated rather than hidden. Closing this means a native resolver
      that canonicalises the path.
- [ ] **Storage inventory is assessed once per launch.** `storageInventoryUnknown` is
      computed when conversations load and stays set for the session, so a warning
      survives storage recovering underneath it. Closing this means re-taking the
      inventory after a later successful enumeration.

## Future features (unscheduled)

Not yet started; no version assigned. Depend on the 1.0 reliability bar landing
first per [PRODUCT_PLAN.md](./PRODUCT_PLAN.md) — these are not 1.0 work.

- [ ] **Apple Developer ID + notarization** — 1.0 macOS stays evaluation-only.
      Signing Flint.app does not un-quarantine the SDK dylib. Budget the paid
      Developer ID and dogfood Gatekeeper-clean installs only as a post-1.0
      calendar item.
- [ ] **Playground thread actions** — regenerate, edit and resend, delete from
      here, branching. Each mutates history, so each needs in-flight cancellation
      with late completions ignored, a commit through the single-key archive write
      that surfaces a failed write, and no extension of the frozen
      `flint-chat-persist` thread. See
      [PLATFORM_REVIEW.md](./PLATFORM_REVIEW.md#playground-versus-other-tools).
- [ ] **Broad tool-calling execution layer** — shell, file, authenticated HTTP,
      browser automation, uploads, and autonomous multi-step loops remain
      post-1.0. Delegate agent loops to purpose-built tools (OpenClaw, Scout,
      etc.) rather than duplicating their sandbox and permission systems.
      PRODUCT_PLAN's bounded public web-search/retrieval helper is a narrow,
      read-only exception: it receives no ambient credentials or filesystem
      operation/path inputs, keeps fetched bodies request-scoped, and cannot
      let retrieved text authorize a fetch or a later search. The user's
      consent does. That exception does not establish a general Flint-native
      tool runtime.
- [ ] **RAG (local file indexing)** — extend the bounded request-only URL context pattern
      from a single public page to an indexed local knowledge base
      (embedded vector store). Show retrieved chunks and sources in the UI, following
      the URL-fetch chip precedent. Needs an embedding model — the 2.4.0 catalog lists
      `qwen3-embedding-0.6b` and `qwen3-embedding-8b`; the `/v1/embeddings` item above
      records what passed on 2.4.0 and what is not yet re-run on 2.5.0.
- [ ] **Workspace export/import** — bundle selected models, endpoint profiles, personas,
      conversation history, and settings for backup or migration. Exclude credentials;
      require re-entry on import.
- [ ] **Azure AI Foundry cloud connections** — endpoint profiles (name/type/base
      URL/auth/routing role) alongside local models in the same session. Secure local
      credential storage (OS keychain) — never localStorage or plaintext disk.
- [ ] **Enterprise controls** — per-model/per-endpoint allow/deny rules, optional local
      API key requirement, an IT-deployable machine-level policy file, a device
      toggle for “fetch only hosts on my list, never search,” and the Purview
      SDK implementation (design memo already done: [PURVIEW_GOVERNANCE.md](./PURVIEW_GOVERNANCE.md)).
- [ ] **Full endpoint scheduler** — sticky routing, fallback, and health-check-based
      failover; escalate chat from local to a cloud endpoint when a prompt exceeds local
      context length. Explicitly **not** a 1.0 requirement (the 1.0 bar is one local
      endpoint).
- [ ] **Curated ONNX catalog** — Flint-validated imports (pinned repo/revision, tested
      EP, required files). See [RELEASE_ROADMAP.md](../RELEASE_ROADMAP.md) "After 1.0".
- [ ] **Windows ML Server (watch)** — Windows-only, and only after llama.cpp
      compatibility and the experimental server API settle. `WinMLServer.exe` is a
      closed binary from the `Microsoft.Windows.AI.MachineLearning` package. It can
      serve a GGUF, or an ONNX language model, on loopback with a bearer key that
      changes every start. If that API settles, Flint could supervise the process
      beside the Foundry sidecar and keep Foundry's gateway on its own port. The
      Windows ML CLI may also help prepare an ONNX folder before Foundry
      registration. The open
      question for registration itself is [spikes/foundry-2.1.0-spike.md](./spikes/foundry-2.1.0-spike.md).

## Control CLI — not planned

Foundry owns terminal-first `foundry model` / `run` / `server`. Flint's wedge is SDK
catalog + GUI + OpenAI endpoint + Integrations. Non-goals: shadowing the `foundry` CLI,
cloning Ollama's `pull`/`run` REPL, any CLI before the desktop app is solid.

- [ ] Revisit only if automation demand proves real, as a thin wrapper mapping 1:1 to
      existing sidecar commands with no CLI-only logic.
