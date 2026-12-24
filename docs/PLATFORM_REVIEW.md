# Platform review: SDK 2.5.0, routing, BYOM, peer runtimes, Playground

Evaluation record behind the SDK 2.5.0 work. It states what Flint does now, what it
decided not to do, and what would have to be true to change that. Sequencing and
acceptance gates stay in [PRODUCT_PLAN.md](./PRODUCT_PLAN.md); open items are in
[BACKLOG.md](./BACKLOG.md). Claims marked **unverified** have not been run on a real
model or host.

## SDK 2.5.0

What Flint uses:

- **Pin.** `foundry-local-sdk` 2.5.0, ONNX Runtime 1.32.0, ONNX Runtime GenAI 0.20.0,
  Windows ML 2.5.96. The pin is not qualification; the real-model gates in
  [PRODUCT_PLAN.md](./PRODUCT_PLAN.md#sdk-250-and-real-byom-shipping-plan) still apply.
- **Ranking and decision sessions (experimental, not a release gate).**
  `RankingSession.rank` and `DecisionSession.decide` are exposed as the sidecar commands
  `rankCandidates` and `decide`, a **Try it** panel on a cached `ranking`/`decision`
  model, and gateway routes `POST /v1/rank` and `POST /v1/systemone`. The routes are
  bounded and activity-leased. They refuse a local registration (501), because the
  local-registration fallback serves chat and embeddings only. The catalog on macOS
  listed one ranking model (`clm-v0.1-8b`) and two decision models (`kev-0.8b`,
  `kev-4b`).
  - **Run on real SDK 2.5.0 (macOS arm64):** `kev-0.8b` (CPU) answered through IPC
    `decide` (cold and resident) and through the gateway `/v1/systemone` by alias and by
    variant id. `/v1/rank` on that decision model returned the runtime's `400 … has task
    'decision'; expected 'ranking'`. A decision request for a model that is not
    downloaded returns `400 … selected model package is not available locally` from the
    native listener and starts no download; through Flint's gateway the same request is
    `404`, because the gateway never asks Foundry about a name it does not know as cached.
  - **Not run:** any `ranking` model (`clm-v0.1-8b` is 8.5 GB and the probe host is
    memory-constrained), Windows, GPU builds, the installed app. Treat results as
    unqualified; the open work is in [BACKLOG.md](./BACKLOG.md).
  - **Native self-load.** On 2.5.0 these two routes load a cached model by name on the
    first request (2.9 s for `kev-0.8b`), outside Flint's pool, so the max-resident cap,
    idle eviction, Monitor and `loopbackOnlyAutoload` would not see it. The gateway
    therefore settles residency itself before forwarding: it loads through the owner when
    the caller may autoload, refuses otherwise, and forwards under the exact variant id.
  - **Other native routes.** 2.5.0 also serves `POST /shutdown`, `GET /models/loaded`
    and `GET /models/load/{name}`. The gateway forwards only `/status` and `/v1/**`, so
    none of them is reachable through Flint's endpoint.
- **Task names.** 2.5.0 uses `ranking` and `decision`; 2.4.x used `text-ranking` and
  `typed-decision`. The session constructors accept only the new names, so a model
  labelled with an old name still gets a **Try it** panel, but it is disabled and says
  which SDK the name needs.
- **macOS payload proof.** The ONNX Runtime dylib's Mach-O install-name version proves
  the native payload is not a stale 2.4.x leftover. GenAI and core dylibs stamp
  `0.0.0`, so they cannot be proven this way.

### Azure ML registry catalog (not wired)

`CatalogType.AzureRegistry` with `getCatalog(type, { name, credential })` exposes a
second public model source that authenticates with `az login` or a workload identity.
Flint does not use it: it needs native API v4, an Azure identity and a registry name,
and a probe without registry access failed with `403 Azure ML registry discovery failed`.
Wiring it means a registry-name setting, credential choice, a separate model-list source
labelled by origin, and download/eviction behaviour that matches the public catalog.
Revisit when a user has a registry to test against. See [BACKLOG.md](./BACKLOG.md).

## Dependencies

No audit result is recorded here: `npm audit` could not reach its advisory endpoint when this was written, and CI does not run it. Position per item:

| Item | Position |
|---|---|
| `@mozilla/readability` | Not a dependency. Never imported; a test asserts the sidecar has no Readability. |
| `esrap` | No override. The earlier pin sat below the `^2.4.2` Svelte declares. |
| `source-map-js` | Override `^1.2.2` kept: GHSA-68fv-2mgg-jv7q affects versions below 1.2.2, and the lockfile resolves 1.2.4. |
| `adm-zip` override | Kept. It raises the `^0.6.0` the SDK declares to `^0.6.1` (the lockfile resolves 0.6.1); drop it once the SDK's own range is at least that. |
| `@types/node` | `^22`, matching the Node 22 minimum supported for development and PATH fallback. |
| `koffi` | Kept. `AddDllDirectory` must run inside the Node child for the CUDA DLL chain; a Rust parent cannot do it for the child. |
| `marked` + allowlist sanitizer + CSP | Kept. |
| `foundry-local-sdk-winml` | Not used. It stops at 1.2.4; the 2.x SDK carries Windows ML. |
| Tauri | Core `tauri` and `@tauri-apps/api`/`cli` 2.13.0. Plugins are versioned independently: dialog 2.9.0, fs 2.8.0, shell 2.6.0, updater 2.14.1 (the JS and Rust halves match per plugin). |
| `tauri-plugin-shell::open` | Kept. Deprecated upstream in favour of the opener plugin, but a security test forbids the opener plugin; migrate with that test and the ACL together. |
| TypeScript | `~6.0.3`. Trial TypeScript 7.x on a branch before moving; `checkJs` over the sidecar is untested there. |
| Rust release profile | No `[profile.release]` or `rust-version` yet. Avoid `panic = "abort"` until child-process cleanup is tested. |

## Rust

**Decision: no broad move now.** The Node sidecar is the SDK host, so gateway autoload,
pool eviction, activity leases and model registry cannot move piecemeal without a second
source of truth for pool state ([EXTENDING.md](./EXTENDING.md)).

- An official Rust crate (`foundry-local-sdk` 2.5.0) exists, so a Rust runtime is now
  feasible. That does not make it advisable until the gate in
  [PRODUCT_PLAN.md](./PRODUCT_PLAN.md#gate-for-reconsidering-a-rust-runtime-replacement)
  has numbers: parity, crash isolation, measured benefit.
- **Never move:** the import-free modules shared with the browser (`prompt-template.js`,
  `image-dimensions.js`, `web-address-policy.js`, `model-classification.js`), frontend
  policy (`memory-watchdog.ts`, `context-packer.ts`, the conversation repository), the
  gateway without the pool, or the pool eviction planner without the pool. Rust may mirror
  them under shared test vectors, never replace them.
- **Do not** hand-bind the raw `libfoundry_local` C ABI or host socket protocol, and do
  not load the Rust SDK inside the Tauri process, which loses crash isolation.
- **Later, optional:** `web-tool.js` (572 lines; a Rust host already supervises it).
  Needs table-driven vectors shared by vitest and `cargo test` for
  `web-address-policy.js` first.
- **Cheap Node-side fixes first:** BYOM import uses synchronous `copyFileSync` and an
  `Atomics.wait` retry, the largest event-loop stall found. Replacing them needs no
  toolchain change.
- **Sequence if pursued:** a transport-level JSON-lines contract suite that any runtime
  executable must pass, then a one- to two-week throwaway spike of a Rust runtime
  binary speaking the existing protocol for a subset, then a decision against the gate.

## Request routing

Flint's proxy already does the high-value part: it forwards, and on a
model-not-loaded rejection for a cached model it loads the model and replays once.
Alias requests work because the gateway rewrites them to the loaded variant id.

Probed on SDK 2.5.0 (macOS, isolated cache):

- `POST /v1/rank` and `POST /v1/systemone` load a cached model by alias themselves, outside
  Flint's pool, eviction and activity accounting. The gateway therefore validates the
  payload and settles residency under its own lease before it forwards either route. It
  answers 400, 404, 501 or 503 itself rather than forwarding when it cannot, and it refuses
  a downloaded model of another task before loading it, so the request cannot evict a model.
- `POST /v1/responses` and `GET /v1/models/{name}` do not load: a non-resident alias gets
  the same `404 Model not found: No model matching …` as chat, and `/models/loaded` stayed
  empty. They are forwarded unchanged, except that the gateway reads a `/v1/responses` JSON
  body so the request holds a model lease. A replay after a gateway load for
  `/v1/responses` has not been run.
- `GET /v1/models` listed all 90 catalog variants while two were cached. The gateway passes
  that listing through, so a client's model picker can offer builds that are not
  downloaded. See [BACKLOG.md](./BACKLOG.md).

Options considered, ordered by risk:

1. **Advertised ids plus client configs.** Clients use the variant ids from
   `GET /v1/models` or the alias with autoload, and the Integrations catalog carries a
   config for each tool. Two of those tools (the OpenAI SDK and Continue's older
   `config.json`) have been run against the endpoint; the rest are community or
   research-needed (see *Tools Flint documents*). Lowest risk, no new routing state.
2. **Virtual aliases** (`flint/fast` → a model). **Deferred.** It is not the cheapest
   win: it needs collision and cycle handling against real aliases, a cached-only and
   remote-autoload policy, physical-model leases so eviction counts the real model,
   self-test mapping from virtual to resident variant, and reporting a routed variant only
   when the load confirms it.
3. **Peer-endpoint federation** (route some model ids to another OpenAI-compatible
   endpoint). Planned; see the next section. Larger than aliases because it adds
   credentials, a second failure domain and egress rules.
4. **Cloud escalation / fallback.** Deferred. No silent fallback: a request for a local
   model must not be answered by a different model, or leave the device, without the
   user choosing it.

## BYOM

Flint imports or links an ONNX Runtime GenAI folder and authors `inference_model.json`
when absent. It does not convert models. The import dialog classifies a rejected
folder (GGUF, Hugging Face checkpoint, plain ONNX, unknown), shows the next step and
links the hosted recipes.
[BYOM_RECIPES.md](./BYOM_RECIPES.md) holds the provider-specific conversion routes.

Considered and not built:

- **A conversion-command generator or in-app converter.** Needs bundled Python and
  per-architecture knowledge Flint cannot verify. Guidance, not automation.
- **Hugging Face download inside Flint.** Adds credentials, size and licence handling.
- **A curated, pinned catalog of validated imports.** Still the right shape; each entry
  needs a real-model replay. See [BACKLOG.md](./BACKLOG.md).
- The one replayed recipe is Qwen3 Embedding 0.6B on SDK 2.4.x
  ([note](./spikes/qwen3-embedding-olive-recipe.md)). It is not proof for 2.5.0.

## Llama on Windows and peer runtimes

Llama on Windows is a Windows 11 tray app built with .NET and WinUI 3, powered by
llama.cpp, from the Hugging Face and llama.cpp teams (open source at
`ggml-org/Llama-Windows`); Microsoft's .NET blog
[describes using it](https://devblogs.microsoft.com/dotnet/local-models-dotnet-llama-windows/).
It stores models in the Hugging Face cache, serves an OpenAI-compatible `/v1` on
`http://localhost:9931`, and loads on demand with a five-minute idle unload. Foundry Local
stays ONNX-only.

| | Models | Interface | Hardware choice |
|---|---|---|---|
| Flint | ONNX (Foundry catalog, BYOM) | Desktop app plus a managed OpenAI-compatible endpoint | Per-variant execution provider (CPU, CUDA, DirectML/WinML, NPU) |
| Foundry Local CLI/service | ONNX (Foundry catalog) | CLI and REST, no GUI | Per-variant execution provider |
| Llama on Windows | GGUF (llama.cpp) | Tray app, browser chat, OpenAI-compatible endpoint | Chosen by llama.cpp; the app shows a hardware-fit indicator |
| Ollama, LM Studio | GGUF (LM Studio also MLX on Apple silicon) | CLI/REST (Ollama), desktop GUI (LM Studio), both with local OpenAI-compatible servers | Chosen by the runtime |

The first three rows are from this repository and the blog post above; the last row is
each project's public description and was not re-checked here.

**Is Flint still useful?** Yes, for a different job. Llama on Windows is a runtime; it does
not replace a desktop control plane for Foundry's hardware variants. What Flint has that
those runtimes do not:

- Foundry catalog variants by hardware (CPU, DirectML, WinML, CUDA, NPU) with the
  execution-provider readiness model.
- ONNX BYOM import and linking.
- Speech (Whisper, Nemotron) with long-audio handling.
- Compare, Arena and Benchmark over local models, with a real hardware-exclusive handoff.
- A gateway with autoload, eviction, pinning and an access log.

What peers do better today: LM Studio, Jan and Open WebUI have broader model-format support
(GGUF), chat features (edit, regenerate, branches) and plugin ecosystems.

**Embrace and extend.** Treat other local servers as peers, not competitors:

1. Keep the Integrations catalog accurate for tools that talk to any of them.
2. Let Compare and Benchmark target a user-configured OpenAI-compatible peer endpoint
   (Llama on Windows on `:9931`, Ollama, LM Studio), labelled with its format and runtime
   so a GGUF-on-llama.cpp result is never read as an ONNX-on-Foundry one. Not built.
   Needs endpoint profiles, no stored secrets in `localStorage`, and a rule that peer
   traffic is never mixed into Foundry's pool statistics.
3. Later, route to a peer through the gateway (federation above).

Flint does not supervise or install another runtime.

## Tools Flint documents

The Integrations view carries a recipe for each entry. `verified` means exercised against
Flint's endpoint; `community` means a documented, untested configuration; `research-needed`
means the shape is known but unconfirmed.

- **Verified:** OpenAI SDK (generic), and Continue.dev for chat completions with the
  older `config.json` (the current-schema `config.yaml` snippet has not been run).
- **Community:** GitHub Copilot (VS Code), OpenClaw, curl/PowerShell smoke test, .NET
  Microsoft.Extensions.AI, Open WebUI, Aider, LangChain (Python), LiteLLM proxy.
- **Research needed:** OpenCode, Codex CLI, Cline, Zed, Hermes Agent, Droid, Pi, and other
  desktop chat clients (Jan, AnythingLLM, Msty).

Promoting an entry needs a recorded run against a live endpoint, not a doc review.

## Playground versus other tools

Present: streaming chat, personas, per-conversation settings, pinned and condensed
history, summarize-and-compact, image and text/code attachments, bounded web search,
per-conversation model, copy request as code (cURL for bash/zsh, PowerShell, Python,
JavaScript, C#), and Compare.

Parity with LM Studio, Open WebUI and Msty is **not delivered beyond copy request as
code**. Every gap below is open. Regenerate was the lowest-risk candidate and was still
not built: `sendMessage` in `+page.svelte` is about 660 lines of composer, attachment
epoch, web-consent and vision follow-up logic in a file the compiler does not check, so a
regenerate path through it needs the cancellation rules below and a refactor into a pure
module first.

| Gap | Status |
|---|---|
| Regenerate the last reply | Not built. Needs the cancellation and ownership rules below. |
| Edit and resend a user turn | Not built. Replaces history; needs persistence and rollback rules. |
| Delete from here / delete one message | Not built. Same preconditions. |
| Branching a thread | Not built. Needs a data-model decision in the v2 archive. |
| Presets for sampling settings | Partly covered by personas and per-conversation settings. |
| Tool calling in chat beyond web search | Deferred ([BACKLOG.md](./BACKLOG.md)). |

Preconditions for any thread-mutating action: a send in flight must be cancelled and its
late completion ignored (the epoch and ownership rules already used for attachments);
the change must commit through the single-key archive write and surface a failed write;
and `flint-chat-persist`'s frozen legacy thread must not be extended. Thread editing is
deferred because a mistake here loses conversations, not because it is hard to draw.

## Developer experience

In place: the SDK-surface contract test fails a bump that drops `RankingSession`,
`DecisionSession` or `CatalogType.AzureRegistry`; the IPC contract script covers the new
commands; the macOS payload check detects a stale ONNX Runtime; the Playground copies a
conversation as a runnable request; `docs/DEVELOPMENT.md` records the install flow when
npm lifecycle scripts are disabled.

Open: the transport-level JSON-lines contract suite (Rust section), a time-boxed
TypeScript 7 trial, and a Rust `[profile.release]`/`rust-version`.
