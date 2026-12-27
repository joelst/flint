# Flint Changelog

## 0.12.0

### Minor Changes

- 7bc21da: Pin Foundry Local SDK and core to 2.5.0, with experimental ranking and decision models (Try it, `/v1/rank`, `/v1/systemone`), BYOM conversion guidance, Playground copy-as-code and more integration recipes. The gateway now forwards only `/status` and `/v1/**`.

### Patch Changes

- 7bc21da: Allow Try it to select cached ranking and decision model variants.
- 7bc21da: Bound ranking and decision request handling across queue waits and malformed input.
- c7361df: Document that Windows x64 CUDA acceleration needs a separate CUDA 12 toolkit and cuDNN 9 install, because Foundry Local's CUDA provider no longer bundles them; without them CUDA stays unregistered and CPU variants keep working.
  Docs also state that the endpoint has no authentication and correct the log, cache and uninstall locations.
- 7bc21da: Bound non-generative request validation work and speed up endpoint self-tests.
  Label unrun integration examples accurately.
- b46ef6c: The macOS install script now installs the latest stable release unless you name a tag, and refuses to install a download whose SHA-256 differs from the digest GitHub publishes.
- 7bc21da: Update the bundled Node runtime to 26.15.1.
- 286541b: Show the sidecar's own error when it fails to start instead of reporting a missing Node.js runtime.
  Stop describing the Node.js 22 PATH fallback as the bundled version in start errors and on the About page.
- 7bc21da: Protect Try it during pool tests and clarify copied request limitations.
- f68e055: A hostile web page or search results page can no longer stall web retrieval.

## 0.11.0

### Minor Changes

- c356d9e: Treat a Foundry model whose own task or architecture is coding as text-only chat, in the catalog and in local registration.
- c356d9e: Upgrade to Foundry Local SDK 2.1.0 and make imported ONNX models discoverable and usable through Playground and the OpenAI-compatible chat endpoint, with ownership-safe removal.
- c356d9e: Pin Foundry Local SDK and its native core to 2.4.1 with the Windows x64 CUDA runtime prerequisites.
- c356d9e: Add an off-by-default shared Foundry host. Flint keeps its own cache and does not fall back to an in-process manager if that host does not start.

### Patch Changes

- c356d9e: Surface catalog failures instead of masking them as missing local models.
- c356d9e: Finish graceful HTTP shutdown promptly after admitted requests complete.
- c356d9e: Add a repeatable live check for simultaneous chat submissions.
- c356d9e: Fix autoload for Foundry Local SDK 2.4 embedding aliases.
- c356d9e: Add a repeatable live check for unknown-model gateway admission.
- c356d9e: Return base64 embeddings for catalog models when local IDE clients request that encoding.
- c356d9e: Make live SDK qualification fail when required model, usage, or tool-turn evidence is missing.
- c356d9e: Recheck Providers prepares the CUDA runtime before repairing a CUDA cache that discovery does not list. A missing CUDA 12 directory keeps that provider unavailable and leaves the cache in place.
- c356d9e: Fix Whisper CUDA transcription by configuring cached provider DLL lookup in the sidecar.
- c356d9e: Update the bundled Node runtime to 22.23.5, Tauri to 2.13 with newer plugins, and patched `zip` and `cookie` crates that close known security advisories.
- c356d9e: Verify temporary-version installers and exercise staged runtime resources with a real model.
- c356d9e: About confirms runtime compatibility only when both SDK and core match known pins.
- c356d9e: Cancel IPC ChatSession inference through the SDK AbortSignal and retain its activity lease until the native request settles.
- c356d9e: Support base64 embedding responses for local models so OpenAI clients can index through Flint.
- c356d9e: Route local embedding registrations through the SDK-backed gateway.
- c356d9e: Clean up partial cache data after cancelled model downloads settle, while preserving fully cached variants.
- c356d9e: Make the Qwen3 embedding BYOM recipe export portable by excluding Olive's build-path manifest.
- c356d9e: Re-register owned models during runtime recovery without the intermittent native restart crash seen on SDK 2.4.0.
- c356d9e: Recheck Providers keeps runtime-verified CUDA and WebGPU caches. Accelerator status now names a refused provider download and says when Foundry stopped retrying it until Flint restarts.
- c356d9e: Stop advertising local models as cached after their source folder disappears.
- c356d9e: Add a repeatable real-model check for pinned idle residency and gateway recovery after eviction.
- c356d9e: Reject unsupported nonzero frequency penalties instead of silently ignoring them.
- c356d9e: Report an unknown execution provider without incorrectly labeling it CPU.
- c356d9e: Refuse native chat requests that exceed the SDK's structural context limit.
- c356d9e: Make the packaged runtime smoke require an explicit readiness result.
- c356d9e: Add a repeatable real-model check for chat context-limit admission.
- c356d9e: Patch development-tool security issues and automate Windows Settings and native runtime qualification.
- c356d9e: CUDA stays unavailable when runtime preparation fails, including after Recheck Providers. Vision imports recognize underscore architectures, a renamed embedding keeps its task, and a catalog name cannot hide a local model.
- c356d9e: Protect independent model links and registration identity, bound model listing, and prevent cancelled chats from dispatching.
- c356d9e: Stage and verify native runtime resources before development and CI checks, and resolve the packaged CUDA binding without a checkout.
- c356d9e: Move the Shared Foundry host control to a startup toggle in Settings.
- c356d9e: Add a repeatable real-model check for same-alias variant switching.
- c356d9e: Report canceled native chat streams as canceled rather than successful partial replies.
- c356d9e: Release qualification rejects stale staged sidecar code instead of accepting filenames alone.

## 0.10.1

### Patch Changes

- 327492c: Explain CUDA allocator load failures with recovery guidance while preserving the original runtime error.
- 3c16b8e: Add a CUDA GPU setting that limits CUDA to one NVIDIA GPU, working around CUDA allocator failures on multi-GPU machines.

## 0.10.0

### Minor Changes

- 6807106: Benchmark Preview suites can set a higher max-token ceiling, up to 20 repeats, and a temperature from 0 to 2. Deleting a suite asks first and removes its saved runs, except a run that is still executing. Formatted results show an unfinished Qwen3 or QwQ thought as thinking. Voice no longer shows a separate Ensure service button.
- f2b187d: Show benchmark suite definitions and case editing, and record full-call response time on finished runs.
- 770ba47: A local endpoint request for a cached build can load that build when another build of the same model is idle. Diagnostics → Test local endpoint runs the chat, embedding, and speech checks against every model id and parent alias the endpoint lists.
- b2be59c: Playground now exposes generation parameters — temperature, max tokens, top-p, top-k, frequency penalty, presence penalty, and a fixed sampling seed — in a collapsible panel next to the Context control, persisted per conversation the same way the model and system prompt are.
- 0720559: Add opt-in, per-conversation public web search and retrieval with bounded isolation and visible sources.
- 0cbd257: **Recheck Providers** on the Models page repairs execution providers that are not registered: it replaces a broken CUDA or WebGPU download, registers the others again, and names any provider that is still not registered. The button is visible in light and dark mode.
- 8715aeb: Add derived transcript timing exports with pause-aware chunking and accurate segment progress, plus model family sorting and search.
  Download SRT captions and their timing note together.

### Patch Changes

- d7b92b9: Keep a single stored content part renderable, sendable, and saved instead of dropping the message, and tighten SDK-import diagnostics.
- aede9a3: Route Whisper and Nemotron through supported single-inference AudioSession paths, validate WAV chunk boundaries, defer uncertain speech-family routing until load, reject known unsupported Parakeet models early, and preserve transcription errors when cleanup also fails.
- 999212b: Fix Playground persona theme colors and align generation settings with the composer width.
- 9cc7044: Populate the model catalog after registering every discovered accelerator so compatible GPU variants are available.
  Keep loaded-model tracking accurate across restarts and eviction, and safely refuse catalog changes blocked by expired telemetry.
- d3f363b: Clarify the "catalog not yet checked" notice so it doesn't imply a check is already running.
- 8a22115: A blocked search result is not listed as a source. A follow-up keeps a short tool-call id and the address Flint used.
- 8a22115: An app baseline that already records the token-default generation keeps an explicit 2048. An older image-only turn stays as a text placeholder. The chat created at startup honors Remember for new chats.
- 8a22115: A page fetch checks the device blocklist again before the request and before each redirect, and stops instead of following a blocked host.
- 8a22115: Copy still includes the reasoning above the answer.
- 8a22115: Copy keeps a role word that the reply still shows.
- 8a22115: An end-of-text marker is left out of the reply and the copy.
- 8a22115: A search for a word such as "profile:" is no longer treated as a file URL. A page-image fetch that fails keeps the text answer, and a model error stays visible instead of an unfinished thinking trace.
- 8a22115: A later reply does not call a page shortened because another page quoted the envelope wording, and a tool-using send leaves room for the tool definitions.
- 8a22115: A later page title stays on its own line inside the reference fence. Fitting a send shortens each fenced text part without repeating the text beside it. A blocklist line is kept only when every label is a DNS label.
- 8a22115: A shortened page is marked only for its own address. A tight follow-up leaves room for the tool result and an image label.
- 8a22115: A page image address is fetched with encoded characters decoded, the context plan reserves the scaled size of a pending web result and its envelope header, and an error or stop note stays visible when a model prefills its thinking trace.
- 8a22115: A page shortened to fit context stays inside the reserved fence, and Sources consulted names that shortening the same way the later source list does.
- 8a22115: Downgrading Flint does not reset a token ceiling recorded by a newer build, and the source list does not offer a fetch it cannot run.
- 8a22115: A search for a bracketed local IPv6 address is still refused when a port follows it.
- 8a22115: A link with an uppercase scheme or an IPv6 address opens, and a later reply remembers the most recent pages rather than the oldest ones.
- 8a22115: A saved reply keeps a role word that it still shows.
- 8a22115: A one-result round does not keep a second tool call's arguments.
- 8a22115: A tight context allows one web result in a round. A quoted error inside reasoning stays in Thinking.
- 8a22115: A page already in this request is not fetched again when another address redirects to it.
- 8a22115: A page stays marked shortened when an earlier copy of that address was not.
- 8a22115: A pending web result is reserved for short words as well as long ones. A search also reserves its query line and headings.
- 8a22115: Unstamped replies stay as written when the selected model changes, so switching to Qwen3 does not hide an older answer. A finished reply that starts with ordinary wording such as "Reading" is not treated as a web-status line. Search queries that name a denied IPv6 address are rejected on the device, and a query is listed under Searched for only after it is approved and about to be sent.
- 8a22115: Blank lines inside a code sample stay.
- 8a22115: A declined web search is not shown as a search that ran.
- 8a22115: A web search query is checked against the text sent to the model in that round, including earlier messages and attached files, not only the system prompt and files attached on this turn.
- 8a22115: A shortened search is marked only for a result whose whole line is that address.
- 8a22115: A search result whose address is longer than 2,048 characters is left out.
- 8a22115: A page is marked shortened only when Flint added that notice at the end of the header.
- 8a22115: Phone links that start with tel:+ open in the system handler, and a source list at the start of a message is shortened like any other fenced page.
- 8a22115: A custom model name that only mentions Qwen3 still shows its reply.
- 8a22115: Web search stays off for a send that has no room for a page result, instead of failing after the search.
- 8a22115: A tight context leaves room for the tool call as well as the page.
- 8a22115: A question stays with its answer, and reading shows while a page loads. Web search stays checked and does not run when the model cannot use tools.
- 8a22115: Earlier page titles are sent as fenced reference data, not as instructions. A text file in the conversation asks before a search even when searches were already allowed. Context fitting counts those files, and a page image is described from the shortened page text.
- 8a22115: A fetched page image is the only image sent in the vision follow-up, and role lines and template markers inside a tilde fence or a longer backtick fence stay in the reply.
- 8a22115: Show web search in the chat header, collapse the conversation list until it is opened, and let an allowed model request a short public search. The gear beside Send opens generation settings.
- 999212b: Align Playground image attachment with composer actions and line up user and assistant messages.
- e3d2f94: Prevent neutral Playground penalty settings from corrupting replies from models such as Gemma 4 E2B.
- a63b103: Search the public web from the composer Search button, with approval once, for the session, or always. Opening a site from the results asks for that domain, or for all public URLs in that conversation until the page reloads, and a redirect to another site asks before that site is opened.
- 26c1e1c: Replace the fixed-option Context turns dropdown with a continuous slider (4-40), fixing a bug where a model's recommended turn count often fell outside the preset list and left the control showing blank.
- d7b92b9: Add a Settings option that opens the webview developer tools, and keep the inspector available in release builds.
- 54190a5: Requests through the local endpoint that name a model alias, or a model that is not loaded yet, work again on Foundry Local 2.0.1: the gateway recognizes its not-loaded and not-found replies, loads the cached model, and replays under the loaded variant id. An explicit `:<version>` that is not cached is no longer served by another version.
- 54190a5: Canonicalize whitespace-padded model IDs before replaying local endpoint requests, including IDs that already match the loaded variant after trimming.
- 3edda9a: Gateway (OpenAI-compatible endpoint) rows in the Access Log now report token counts, time-to-first-token, and decode throughput for chat completions, instead of always showing "—". Captured from the response the proxy already parses for normalization, with no extra buffering of streamed responses.
- a237030: The gateway now refuses non-multipart and structurally incomplete `/v1/audio/transcriptions` requests before they can reach Foundry.
- 8a22115: Gemma 4 answers without web search until the upstream template fix. A reply no longer shows web-tool JSON the model wrote as text, and a repeated web_fetch name is reported once.
- 8f1fa26: Reject malformed IPC envelopes and tool definitions instead of terminating the sidecar, and keep model output out of JSON parse error messages.
- d2aae11: Add a local build command that applies a temporary app version without changing tracked version files.
- 6f77c24: Accept the macOS ONNX Runtime alias after Tauri copies release resources. The staged `libonnxruntime.dylib` is a regular file, not the symlink the SDK installer created, and the bundle check was failing the release on that copy.
- 999212b: Add message timestamps, simplify the copy action, and give user messages a subtle offset.
- 99d9c9f: Builds no longer reuse a cached Foundry native runtime from a different SDK version; the CI cache is keyed to the exact lockfile.
- f785d9d: Fix Playground attachments with native image understanding, compact persistence, text/code files, and a cleaner composer.
- 56aa5d7: Recognize newer Nemotron ASR model names (e.g. `nemotron-3.5-asr-streaming-0.6b`) as speech models instead of chat, matching an `-asr-` marker in addition to the original `-speech-` naming.
- 8f1fa26: Preserve complete tool-call loops across chat transports without exposing reply payloads in renderer logs.
- 8a22115: Playground Max tokens now starts at 8192, and chats still on the old untouched 2048 ceiling move up with it. Bare chat-template role lines no longer appear in the reply.
- d7b92b9: Show a recoverable error instead of a blank Playground when a message fails to render, and stop warning about the expected packaged SDK layout on every launch.
- d7b92b9: Fix the Playground failing to open because two composer snippets were declared outside the scope that renders them.
- 6807106: Destructive actions and exposing the local service ask for confirmation before they run, and an unconfirmed service stop stays available. Benchmark start waits for the previous run to release the machine, long audio no longer freezes the window, and warning text, buttons, and model labels stay readable.
- 999212b: Improve message copy controls and reduce spacing between Playground messages.
- 4c13173: Show authoritative completed benchmark results instead of stale live status or poll errors.
- 0cbd257: Windows installs now replace the Foundry SDK and its ONNX Runtime instead of keeping the previous version's DLLs, and put the previous SDK back if the install fails or is cancelled. Builds no longer package an ONNX Runtime DLL that is not the pinned version.
- 0e35b43: The desktop runtime, updater, and markdown renderer pick up current security and maintenance fixes.
- 70d76af: Update the bundled archive dependency with its latest security and reliability fixes.
- 999212b: Automatically optimize attached images over 200 KiB, enforce the native one-image request limit, surface send failures beside the composer, and simplify the chat composer.
- 0e35b43: Build and coverage tooling uses the patched source-map parser.
- 8f1fa26: Migrate chat and embeddings onto SDK v2 sessions while preserving the wire contract, validating structured response formats, and bounding streamed tool-call snapshots efficiently.
- 2cf6b79: Transcription no longer fails with "Unable to decode audio data" for WAV files some WebView2/Chromium builds reject: Flint parses standard PCM WAV itself instead of relying solely on the browser decoder. Other formats (MP3, etc.) that still fail to decode now report which container was detected and suggest converting to WAV.
- 8a22115: Fetched page text stays out of the saved chat and no longer approves later fetches. Stopping while a page image is read keeps the text answer. A single retrieved page can be shortened to fit context, and a model that does not report tool calling is not offered web search.
- 8a22115: Fence public web results as reference data, fit them to the model context, and confirm a search again after the model has read a page. A device blocklist and a new-chat default sit beside per-chat Web search. A vision model may see one re-encoded image from a fetched page.

## 0.9.2

Maintenance release built from the 0.9.0 line through #150. It adds the About release link, release icon packaging fix, optional startup catalog check, and benchmark/download admission fix, plus selected #153 visual improvements for control contrast, chat-tool layout, and readable compact actions. This is the current published GitHub release. It does not include the later mainline Foundry Local SDK 2.0.1 pin recorded under 0.9.1. The next release from this tree is 0.10.0.

## 0.9.1

### Patch Changes

- af0f764: Refuse to start a benchmark while a model download is still in progress, including one left running by a page reload, and refuse a new download while a benchmark holds exclusive admission.
- 531dacd: Add a Settings → Startup toggle ("Check model catalog on startup") to disable the automatic startup check against Microsoft's Foundry Local model catalog. Recommendations and configured model preloads are skipped for that launch when disabled. Docs now disclose when catalog network access occurs.
- 33cfbf6: Rebuild app resources when Flint icons change and brand the Windows installer and uninstaller with the current app icon.
- f60cffc: Update the bundled Foundry Local SDK from 1.2.4 to 2.0.1 so models such as Gemma 4 can load. Long native load errors stay in the app log; the header shows one truncated line instead of growing to fit the stack trace.
- 2506d2b: Improve control contrast, catalog accelerator labels, and runtime failure diagnostics.
- 87f5dd0: About → Updates: add a "View release" link next to Install/Later that opens the GitHub release page for the available version, so users can download and install it manually as an alternative to the in-app updater.

## 0.9.0

First **stable** channel release after the 0.7.0 evaluation prerelease. 0.8.0 is unused. Publish this version as a full GitHub release (not a prerelease) so `releases/latest` resolves and installed 0.7.0 builds can exercise the in-app updater. **1.0.0** is a later stable, after that upgrade is proven.

### Highlights

- **Native tray, quit, and conversations:** Tray Open/Quit from app start, quit waits for a conversation flush (or 2s), and streaming updates follow the originating conversation.
- **Honest Stop:** Chat Stop settles the caller; Foundry has no abort API, so the UI does not claim native inference stopped. Quick Compare's Stop halts further output for running/pending slots the same way (native generation may still finish in the background); audio transcription cannot be cancelled once started.
- **Diagnostics:** Gateway access log is metadata only. A bounded health ring is included in diagnostics export. **Test local endpoint** checks envelope, chat, stream `[DONE]`, usage, disconnect, tools, and embeddings (blocked when no embedding model is present).
- **Embeddings path:** `POST /v1/embeddings` autoloads like chat. BYOM import of an embedding ONNX folder does not require a chat prompt template. Sidecar `embedTexts` is available. There is still no Flint-tested embedding recipe; Continue's indexer is not verified. Full RAG is not in this release.
- **Model Arena — Quick Compare and Benchmark Preview:** Quick Compare now streams live, Stop halts further output for the running/pending slots (native generation may still finish in the background), and each result shows served variant, execution provider, and run status. A new opt-in **Benchmark Preview** (off by default) under Build adds measured, repeatable multi-model benchmark runs with a hardened Stop/Resume lifecycle (write-ahead-intent-then-terminal-commit journal), plus a testable storage module so save/load failures surface in the App Log instead of failing silently. Benchmark exclusivity drains orphaned load/unload/delete/startService operations left by a previous page instance so a run's timing can't be corrupted by leftover work from a reload. Model downloads and benchmark runs are mutually fenced at the UI (each is blocked from starting while the other is active) but this does not cover a download orphaned by a page reload.
- **Navigation and visual refresh:** Sidebar regrouped into Build (Playground, Model Arena), Discover (Models), Operate (Monitor, Diagnostics, Integrations), and Manage (Settings, Help), with Chat/Audio merged into a single Playground entry. New Flint "F" app icon and favicon across Windows/macOS bundles and web assets. Native selects (including the Models sort dropdown) and the header theme toggle icon now themed correctly in both light and dark mode. Refreshed README/docs screenshots for dark and light mode.
- **Chat reliability:** Requested temperature/maxTokens are now applied on the SDK chat transport (previously only the audio path honored them). Reasoning/"thinking" state no longer bleeds between messages when a render slot is reused, and models whose chat template opens `<think>` in the prompt prefix (e.g. qwen3.5-9b) now collapse their reasoning instead of dumping it into the visible answer.
- **Runtime hardening:** Dependency/native-core stdout noise can no longer corrupt the sidecar's IPC protocol or show up as a spurious log error; the app's own local gateway is reachable at `http://127.0.0.1` (not just `http://localhost`) so the endpoint self-test and other in-app fetches don't fail CSP. Memory/eviction settings no longer silently fail to apply after a reload — a superseded settings change now surfaces a warning instead of failing silently.
- **Integrations:** Only integrations that can actually connect to Flint are shown.
- **Packaging and updater:** Windows CI launches the packaged exe until the sidecar is ready. About can Install / show progress / Restart to update / Later. This release is the first `channel=stable` publish.

### Installing and upgrading

- **From 0.7.0 evaluation:** keep that build installed; after 0.9.0 is published as the latest full release, About should offer the update. Do not install 0.9.0 as a GitHub prerelease or the updater will not see it.
- **Fresh install:** Windows `.msi` or `-setup.exe` from [GitHub Releases](https://github.com/joelst/flint/releases). macOS remains unsigned evaluation-only (`scripts/install-macos.sh` or `xattr -cr`).
- **Rollback:** install the previous Windows MSI/NSIS from GitHub Releases; the updater does not downgrade.

## 0.7.0

Flint 0.7.0 is a foundation evaluation prerelease of the desktop control plane for Microsoft Foundry Local. This release establishes a dependable desktop runtime, truthful service and accelerator lifecycle states, isolated per-conversation data integrity, and a documented extension boundary for tools and experiments.

### Highlights & Capabilities

- **Native Runtime Supervision:** A thin Rust supervisor owns the long-lived Foundry sidecar process, enforces single-instance application launches with existing-window restore, manages generation-tagged stdio JSON-lines communication, and provides bounded write queue backpressure.
- **Model Catalog & Execution Providers:** Discover, download, load, and manage models directly from the Foundry Local SDK catalog. Hardware-aware accelerator tracks (CPU, DirectML/CUDA GPU, NPU) are verified before assignment.
- **Bring Your Own Model (BYOM) & Linked Storage:** Import local ONNX model folders with automatic prompt template synthesis and editing (`inference_model.json`), and link external model directories via directory junctions without copying files or modifying foreign folders.
- **Cache Inventory & Management:** Read-only cache inventory analysis detects duplicate model variants across cache roots, partial download artifacts, and reclaimable disk space.
- **Chat & Conversation Integrity:** Durable per-conversation storage isolates message histories, persists individual settings (model alias, persona, context length, and thread view), supports multi-image vision attachment, host-aware context, URL fetching into context, and offers conversation export (JSON, Markdown, text) with storage safety warnings.
- **Audio & Transcription:** Local speech-to-text audio transcription supporting microphone input and file uploads, protected by strict browser WAV normalization validation before passing bytes to the decoding engine.
- **Model Arena:** Side-by-side multi-model comparison allowing side-by-side prompting, live streaming generation across candidate models, scoring, and evaluation result export.
- **OpenAI-Compatible Local Endpoint:** Reverse proxy gateway running on loopback (`http://127.0.0.1:<port>/v1`) or configurable network interfaces. Features on-demand auto-loading for unresident cached models upon receiving inference requests, and normalizes chat completion JSON and SSE responses with `[DONE]` termination.
- **Monitoring & Resource Watchdog:** Real-time resource gauges, active model pool tracking with LRU eviction and pinning options, memory watchdog alerts, and diagnostic access logging with JSON/CSV export.
- **Zero-Dependency Packaging:** Installers bundle Node 22 runtime binaries and Foundry Local native core libraries, eliminating the requirement for a pre-installed system Node runtime.

### Installing This Prerelease

Flint 0.7.0 is published as a GitHub prerelease, so the in-app updater will not offer it. GitHub's `releases/latest` pointer skips prereleases by design, and this build is an evaluation handoff rather than an in-place upgrade. Install it manually from the release assets: the `.msi` or `-setup.exe` on Windows, or the `.dmg` on macOS Apple Silicon (see the note below).

### macOS Installation Note

macOS builds are currently unsigned and require Apple Silicon (macOS 14+). When downloaded via a browser, macOS Gatekeeper may display a warning that the package is damaged or cannot be opened. To install and launch cleanly:

```bash
# Recommended one-line install:
curl -fsSL https://raw.githubusercontent.com/joelst/flint/main/scripts/install-macos.sh | bash

# Or for manual DMG installs, clear the quarantine flag:
xattr -cr /Applications/Flint.app
```
