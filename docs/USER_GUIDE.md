# Flint user guide

Short path from install to chat and external tools. For **why** Flint exists, see the [README](../README.md). For development, see [DEVELOPMENT.md](./DEVELOPMENT.md).

---

## Requirements

- **Windows** (primary) or **macOS on Apple silicon**  
  Intel Mac is not supported until Foundry publishes `darwin-x64` native cores.
  *macOS Installation note:* Unsigned macOS builds may prompt macOS Gatekeeper to report *"Flint is damaged and can't be opened."* To install without quarantine or fix an existing drag-and-drop install, see [macOS Gatekeeper Installation](#macos-gatekeeper-installation-unsigned-builds).
- **Node for the JS sidecar:** release builds ship a **bundled Node 26** binary; PATH Node is only a fallback (dev or incomplete install).
- Foundry Local **runtime is bundled** — you do not need a separate Foundry CLI for normal use.

Flint prefers the packaged Node on launch (About shows `bundled` vs `PATH`) and shows guidance if neither works.

---

## Navigation

The sidebar is grouped by workflow:

- **Build** — Playground (Chat/Voice), Model Arena, and an opt-in **Benchmark Preview**
- **Discover** — Models
- **Operate** — Monitor, Diagnostics, Integrations
- **Manage** — Settings and Help

## First five minutes

1. **Open Flint**  
   If the getting-started coach appears, follow it or open **Help**.

2. **Models**  
   - Browse the catalog (broader surface than the Foundry CLI alone — SDK-backed).  
   - Download a **small** starter if recommended, then **Load** a chat-capable model.  
   - Avoid loading only an STT (audio) model if you want Chat.

3. **Playground**  
   - Open **Playground**, send a message. A **Chat / Voice** toggle inside switches modes.  
   - Optional: personas, text or code files, one image on a vision model, URL chips, and the header **Web search** checkbox. The first search asks before it runs.

4. **Optional — service for other apps**  
   - **Diagnostics → Start service**.  
   - **Integrations** — pick OS, copy snippets.  
   - Client URL is usually **`http://127.0.0.1:<port>/v1`** (loopback) — clients inside WSL2 are the exception, see [Network bind vs client URL](#network-bind-vs-client-url).

---

## Common tasks

### Download / load / unload models

- **Models** tab: search, filter, download with progress, load into the pool.  
- While a model download is active, its button becomes **Cancel download**. Cancellation is cooperative: Flint requests it, keeps the operation in flight until the runtime settles, then refreshes the cache view. A completion race can still produce a successful download.
- Multiple models can stay loaded when memory allows (see **Monitor**).  
- Update badges: newer catalog versions for the **same** acceleration track (CPU/GPU/NPU), not cross-grade noise.
- Listing/refreshing the catalog contacts Microsoft's Foundry Local model catalog over the network (separate from inference, which stays local). Flint checks it on startup by default; disable **Settings → Startup → "Check model catalog on startup"** to skip recommendations and configured model preloads for that launch. **Refresh catalog** later populates the Models view but does not replay startup-only work. Accelerator setup is separate: Flint runs it automatically at startup, and Foundry Local may download execution-provider components when needed. **Recheck Providers** on the Models page asks Foundry Local to register each execution provider that is not registered. CUDA and WebGPU are downloaded into Flint's own cache, so for those two it removes the cached copy first and Foundry Local downloads a new one. The other providers (QNN, OpenVINO, DirectML, NvTensorRTRTX) come from Windows ML or the runtime and have no Flint cache; Recheck only registers them again, which can still fetch their package. When every provider is already registered, it does nothing. A CUDA or WebGPU cache whose files are still loaded, so Windows will not delete them, is left in place and not downloaded again. The status line names any provider that is still not registered afterward. Model actions such as download or import may also require network access or refresh the catalog afterward.

### NVIDIA CUDA prerequisite (Windows x64)

CUDA acceleration on Windows x64 needs a **separate CUDA 12 toolkit and cuDNN 9 install**. Foundry Local's CUDA provider no longer ships either, and neither does Flint's installer. Flint looks for the CUDA 12 `bin` directory in this order and uses the first that exists:

1. `%CUDA_PATH%\bin`, when `CUDA_PATH` names CUDA 12 (a custom root without a version also qualifies)
2. `%CUDA_PATH_V12_*%\bin`
3. `C:\Program Files\NVIDIA GPU Computing Toolkit\CUDA\v12.*\bin`, newest version first

Put the cuDNN 9 DLLs in that `bin` directory. A machine with only CUDA 13 does not satisfy this. When no directory is found, Flint does not register CUDA, CUDA variants cannot load, and CPU variants keep working. Startup reports it in the status line and the app log as `CUDAExecutionProvider (CUDA 12 runtime directory was not found. Install CUDA 12 with cuDNN 9 in that bin directory before using the CUDA execution provider.)`. Install them, then restart Flint so it reads the new environment.

### CUDA allocator load failures

If CUDA never registered, first check the prerequisite above, then
[Windows accelerator download troubleshooting](./ADMIN.md#troubleshoot-windows-accelerator-downloads).

If loading a CUDA variant reports **CUDA could not initialize a GPU allocator**
(`Failed to create allocator for CUDA: No requested allocator available`), Flint
shows recovery guidance and keeps the original runtime detail in the app log.
This signature does not identify whether the cause is GPU visibility, the NVIDIA
driver, or the runtime. It is not proof of insufficient VRAM or a damaged model.

Use **Models → Recheck Providers** and check your NVIDIA driver. On a machine with
multiple NVIDIA GPUs, pick one in **Models → CUDA GPU** and restart Flint. The
choice is saved by the GPU's UUID (so it survives device reordering) and is
applied as `CUDA_VISIBLE_DEVICES` to the runtime child process only, not to your
global environment. With no saved choice, the runtime inherits any existing
`CUDA_VISIBLE_DEVICES` value from Flint's environment; the Models panel reports
that inherited restriction instead of implying all GPUs are available. The
picker appears when more than one NVIDIA GPU reports a UUID through `nvidia-smi`,
and stays visible while a choice is saved. It limits
CUDA only: DirectML and WebGPU can still use other GPUs. Arena VRAM checks apply
the choice the running runtime was started with, to CUDA models only. Foundry Local
initializes once per process and has no per-model device option, so the choice
applies to every CUDA model in the runtime.

Without the picker, you can launch the installed Windows app from PowerShell
with only one CUDA device exposed:

```powershell
$env:CUDA_VISIBLE_DEVICES = '0'
Start-Process -FilePath "$($env:LOCALAPPDATA)\Flint\Flint.exe"
```

Device 0 is the CUDA ordinal; do not assume it matches Windows' display ordering.
An already running runtime will not adopt either change. Alternatively, explicitly
select a downloaded CPU variant. Flint does not automatically retry, switch
devices, or change model variants after this error. Per-model GPU placement is
not currently exposed.

### Chat and conversations

- Conversations live in the sidebar; new chat via UI or shortcut (see **?**).  
- Streaming responses. **Stop** settles Flint's own caller and hides further output, but Foundry Local has no native abort API, so the background generation may still finish; text already received before Stop is kept.
- Vision: attach one image when the loaded model supports it. Flint compacts large
  images before saving them so attachments remain available after restart without exhausting
  conversation storage. Supported formats are PNG, JPEG, GIF, WebP, and BMP; convert HEIC,
  AVIF, or SVG first.
- Attach up to four local text or code files (128 KB each, 256 KB of formatted prompt context
  combined, including framing and escaping). Flint stores them with the conversation, shows them
  as attachment chips, and labels their contents as untrusted reference text when sending them
  to the model. PDF and Office documents are not decoded. The attach button's picker shows all
  files; anything Flint cannot attach is reported in a notice above the composer rather than skipped silently.
- Persona is beside the message controls. The gear beside Send opens and closes the
  **Generation settings** drawer. The conversation list starts collapsed. The panel button
  opens it (tooltip **Expand conversations**) and closes it (tooltip **Collapse conversations**).
  Foundry Local does not support nonzero Frequency penalty; set it to 0 before sending.
  **Export conversations** is the download icon and stays available while the list is collapsed.
  **New conversation** is the plus icon.
  Qwen3 and QwQ start a reply inside reasoning. Playground keeps that text under **Thinking**
  until the model closes it. If **Max tokens** runs out first, the answer area says the reply
  stopped before the answer. A reply saved before Flint recorded that fact stays as written
  when you later select Qwen3 or QwQ. The ceiling starts at 8192. **Max tokens** limits the reply
  length. It does not change the memory the loaded
  model uses. The context meter is the prompt's share of the model's context window. High
  memory warnings use system RAM and GPU memory, which move when a model loads.
- **Web search** in the chat header is off by default and applies only to the current conversation.
  When it is on, and the selected model reports tool calling, the model may request a short public search.
  The checkbox stays checked and disabled for a model that does not report tool calling, and that send does not offer web search. Gemma 4 answers without web search until the upstream template fix.
  Flint asks you to allow that query
  just once, for this session, or always. Later searches skip that question when you chose session
  or always, unless the model wrote the query after it had already read web text in that same send,
  or a text or code file is attached anywhere in the conversation.
  When the query followed web text, that dialog says so, and **Allow** runs that one search. Declining lets the answer continue without the search.
  A query you decline, or that Flint rejects on this device, is not listed as a search that ran. If an answer needs a page from
  those results, Flint asks you to allow that domain once, for this session, or always, or to allow
  all public URLs in the conversation named in that prompt until the page reloads.
  If that page redirects to a different site, Flint asks before opening the new site.
  A URL you typed or attached as a chip is still fetched only as public HTTPS. Retrieved text is untrusted reference
  material, and consulted sources (and any tool issues) appear in a separate **Sources consulted**
  section under the answer that the model's text cannot hide or alter. A search that returns
  nothing is listed as a web tool issue instead of leaving no record. A URL chip that finishes in
  an error, or with no readable text, is listed the same way. A chip you dismissed, or one still
  loading when you send, is not recorded. Copying the message includes that section.
  Search terms and requested public URLs leave the
  device. Search queries go to DuckDuckGo over HTTPS. The request identifies Flint with the user agent
  `Flint-Web-Tool/1.0 (+https://github.com/joelst/flint)`. Flint does not send cookies, credentials, or browser state.
  On a later message, Flint may name those pages again. The titles are reference data inside the same kind of fence, not instructions, and the page text is not sent again.
  Page text is fenced as reference data. The fence stops a page from closing that block. It does not stop a
  weak model from copying private text into a later query. Flint's check of that query is best-effort: it
  rejects local names, private IPv4 and IPv6 addresses, a `file:` scheme, key-shaped text, and a long run copied from the
  messages in this send, including earlier turns and attached files. It does not catch short secrets. The consent dialog is the control for those.
  A host on the device blocklist is not fetched, and a grant does not override that list.
  A line is kept only when each label is a DNS name; a leading dot, an empty label, or a label that starts or ends with a hyphen is rejected.
  Adding a detected URL as a context chip and then
  clicking that chip's **Fetch** is a separate explicit action: the page is requested immediately,
  with the toggle on or off and before you send, through the same isolated helper. Sending clears
  every URL chip; a page still loading when you send is not used for that message or any later one.
  **Ask again for search and sites** is in **Settings → Web**. The same button also appears in the chat header while an approval is stored. It clears those approvals. It does not clear
  the blocklist or the new-chat default.
  If that saved choice cannot be written, Flint reports the failure and leaves the previous choice in place.
  **Remember for new chats** in Settings is separate from the header checkbox. The first time it is turned
  on, Flint says that new chats on this device will start with Web search on. It does not change chats
  that already exist. While a consent dialog is open the chat is inert, so Stop cannot be clicked.
  Escape declines. Stop during a retrieval suppresses any continuation after an in-flight request returns;
  it does not prove that an already-started network request was cancelled.
  Web tools cannot be combined with an image you attached. That send leaves search and fetch off and continues.
  A vision model may be shown one image from a fetched page, re-encoded as JPEG, so camera metadata is gone.
  That image is not saved with the conversation. If that request fails, the text answer remains.
  Attached text files count toward that plan as the framed prompt, not the raw file.
  When a model does not report its context length, Flint plans the send as 4,096 tokens and holds back
  the smaller of Max tokens and a quarter of that window for the reply. Lowering Max tokens, or choosing
  a model that reports a larger context, leaves more room for page text. A page that does not fit is
  shortened, and the status line says so.
- **Export conversations**: Export any chat thread as structured JSON, formatted Markdown, or plain text for documentation or archive.
- **Copy as code**: in the Playground header, choose cURL (bash), PowerShell, Python, JavaScript or C# and **Copy as code** to put the visible conversation on the clipboard as a runnable request against Flint's OpenAI-compatible endpoint, using the selected model and the current temperature, top-p and max-tokens. It is not an exact Playground replay: Flint's additional host instructions, top-k, presence penalty, seed, web tools and fetched page text are omitted, and history selection and context trimming differ. The copied code and status line say so. PowerShell is the default on Windows and cURL elsewhere; the cURL form needs bash or zsh. Condensed turns are left out (a summary and pinned turns stay), error notes are left out, chat-template words a reply carries are removed, and turns are merged until they alternate user and assistant, with the selected system prompt in the first user turn. Images and attached files are not included; the status line says so. A very long thread may not fit a small model (the status line warns above about 60,000 characters). When the service is stopped the URL is a `localhost:PORT` placeholder. A model that is loaded is named by its own build id (the endpoint's router answers a loaded build's id from any caller, and answers an alias only through Flint's autoload for a caller on this computer or a rewrite the gateway has already learned); one that is not loaded is named by its alias. Flint starts a model for a name only on requests that come from this computer, so when the endpoint address is not local the status line reminds you to load the model first.
- **Ranking and decision models (experimental)**: a downloaded `ranking` or `decision` model (SDK 2.5.0 catalog) has a **Try it** panel in its model details. Ranking orders candidate answers for a question; decision answers structured choice or score questions. It is disabled for a model that is not downloaded and while a benchmark or endpoint self-test runs. Flint's endpoint also serves `POST /v1/rank` and `POST /v1/systemone` for these models. A caller on this machine gets a downloaded model loaded on first use; a remote caller must load it in Flint first (400 otherwise). Nothing is loaded for a request Flint refuses: an invalid body (the endpoint applies the same bounds as the Try it panel) or a model of another kind gets 400, a model that is not downloaded gets 404, a locally imported or linked model gets 501, and any method other than POST gets 405. Flint has run one decision model (`kev-0.8b`, CPU) on macOS; no ranking model, Windows host or GPU build has been run, so treat results as unqualified ([PLATFORM_REVIEW.md](PLATFORM_REVIEW.md)).

### Bring Your Own Model (BYOM) and External Linking

- **Import local ONNX models**: Add an ONNX GenAI folder with `genai_config.json`, a tokenizer, and an `.onnx` file from Models. A copied import can supply its own `inference_model.json` or let Flint create one in Flint's copy; Flint does not modify the source.
- **Embedding models**: folders whose architecture or name contains `embed` import without a chat prompt template. The gateway supports `POST /v1/embeddings` with autoload, and the sidecar has an `embedTexts` command. SDK/core 2.4.0 lists `qwen3-embedding-0.6b` and `qwen3-embedding-8b`; both cached CUDA variants passed gateway and IPC probes. A separate [Qwen3 embedding BYOM recipe](spikes/qwen3-embedding-olive-recipe.md) passed an isolated Continue indexing replay on 2.4.0; it is not yet a 2.5.0 installed-app qualification.
- **Folders that cannot be imported**: the dialog says why and what to do instead. A GGUF file, a Hugging Face checkpoint, or plain `.onnx` files without `genai_config.json` need converting or a different runtime first; [BYOM recipes](BYOM_RECIPES.md) lists the routes and their limits.
- **Link external model folders**: Connect an existing folder that already has an `inference_model.json` using a directory junction without duplicating weights. Flint cannot add missing metadata to a linked source, so a folder without one must be imported (copied) instead.
- **Prompt template authoring**: Validate and customize Jinja/chat prompt templates using the `{Content}` placeholder to ensure proper message formatting. Embedding imports skip this.

### Model Cache Inventory

- View comprehensive disk space breakdowns across cached models, catalog families, and custom variants.
- Inspect and manage model footprint between Flint (`~/.flint`) and Foundry CLI (`~/.foundry`) storage roots.

### Automatic Model Loading (On-Demand Gateway)

- When external integrations (IDE extensions, agent frameworks, CLI tools) send requests to `http://127.0.0.1:<port>/v1/chat/completions` or `POST /v1/embeddings` for a model that is cached but not resident, Flint's gateway automatically loads the optimal variant into memory and completes the request seamlessly without failing with `400 Model is not loaded`.

### Audio transcription

- **Playground → Voice**: pick an STT model, use mic or file.  
- Chat and audio share the local service — only one “active” path at a time for some flows; load the right model for the task.
- Transcription cannot be stopped once started; Voice says so beside Transcribe while it is in flight.
- Long recordings use approximately 28-second windows with overlap at fixed cuts. Flint may snap
  individual boundaries to detected pauses and rebalances fixed cuts to avoid an unsuitable short
  final window, but every displayed timestamp is a Flint-derived estimate, never timing reported
  by the model. Mixed plans identify unsnapped boundaries as approximate.
- **Copy with estimated times** includes that timing disclaimer. **Download .srt bundle (.zip)**
  creates one archive holding a standard SRT and a `.timing.txt` note with the same filename
  stem, so the captions cannot circulate without the statement that Flint derived the times.
  WebVTT carries that note in its standard `NOTE` block and so downloads as a single file.
- Failed, uncertain, and unprocessed ranges remain visible as transcript gaps. A successfully
  processed window with no recognized text is reported separately and is not treated as proven silence.

### Diagnostics self-test

**Diagnostics → Test local endpoint** checks the local gateway's envelope, then runs a chat round-trip, streaming `[DONE]` termination, `usage`, and tool-call behavior for every listed chat id and parent alias. SDK 2.5.0 lists every catalog build, downloaded or not, so Flint skips the ones this catalog shows as not downloaded and says how many on the envelope line; an id the catalog does not know (a local registration, for example) is still tested. Each listed embedding id gets an embeddings check, and each listed speech id gets a transcription check. After all ids for one alias are tested, Flint puts that alias back the way it was just before its first probe: a model that was resident then is reloaded to that exact variant, and one that was not is unloaded. While the test runs, loading or unloading models from Models, Monitor, the chat model switch, or the Arena is refused, and the test does not start while one of those is in progress. The sidecar fences that guarded unload atomically, so new gateway or IPC work is rejected before it can race model teardown. If restoration fails or new activity makes an unload unsafe, the remaining probes are blocked instead of loading more models. A single endpoint-level disconnect check runs after every other model probe because aborting the client stream does not prove that native generation has stopped, so it is not reported as per-model verification. That terminal chat model can remain resident when no chat model was resident before the test; unloading it immediately could interrupt native generation that outlived the client abort. Speech checks prepare the model first and submit its loaded variant because multipart transcription requests cannot be gateway-replayed. The embeddings check is blocked when no embedding-capable model is cached — a blocked check is not evidence embeddings work end to end (see BYOM above).

### Tray and quitting

Flint installs its native tray icon at app start, independent of the window (Open Flint, Quit). On quit, Flint waits for an in-flight conversation save to flush (up to ~2 seconds) before exiting, and streaming replies are tracked by their originating conversation so switching chats mid-stream doesn't misroute updates.

### Updating Flint

On Windows, **Settings → About** checks the stable release channel. Checking is always manual — click **Check**; Flint never checks automatically and there is no update-available banner elsewhere in the app. When an update is available you can **Install** it, watch download progress, then **Restart to update** or **Later** (revisit anytime from About); or click **View release** to open the GitHub release page instead and download/install it yourself. Prereleases are never offered through this channel.

### Model Arena

- Pick 2–3 models or variants, send one prompt, and watch results stream live into side-by-side cards. Each result shows the served variant, execution provider, and run status. **Stop** prevents further slots from starting and stops showing new output for the active slot, but generation has no native abort API — the sidecar keeps draining it in the background and it may run to completion; text already streamed is kept.
- Useful before downloading large weights.
- **Benchmark Preview** (opt-in, off by default — enable under Settings): a separate, repeatable multi-model benchmark. A suite holds up to 3 models and its cases (a prompt each, or a JSONL file that can also carry multi-message cases). Optional temperature from 0 to 2, max tokens, one warmup, and 1–20 repeats are part of the definition, which stays available after the first run and can be collapsed. Targets and each case are listed under their own headings; a case expands to its prompt or messages, including each message's role and text. Edit is only available before any run; duplicate the suite to change what a later run measures. Delete asks for confirmation, removes the suite and any saved runs, and cannot be undone. An optional expected answer is stored and not scored. A run is persisted and resumable. **Stop** prevents further cases from starting; a model already generating may finish, and Flint only records a result it durably saved. When the run is no longer active, each measured case shows response time (the full call, not time to first token), token counts, the served variant, and the response. The formatted view shows an unfinished Qwen3 or QwQ reply that never closed its think tag as the thought; Raw and copy keep the stored text. Warmups are listed separately and are not part of the timing summary.

### Monitor

- Pool table, resource gauges, access log (in-memory + `~/.flint/logs/`).  
- Export access log as JSON/CSV from the Monitor toolbar.

### Network bind vs client URL

| Setting | Meaning |
|---|---|
| **Bind address** (Settings → Network) | Interface the service **listens** on (`127.0.0.1`, `0.0.0.0`, or a custom IP). |
| **Client / Integrations URL** | Usually **`http://127.0.0.1:<port>/v1`**; WSL NAT clients use the Windows host address from the manual setup below. |
| **WSL clients** (Settings → Network) | One-click **mirrored networking** lets tools running inside WSL2 use the usual loopback URL; NAT users can follow the manual setup below. |

After changing port or bind: **Apply & restart** (or Apply if the service is stopped, then Start in Diagnostics). Non-loopback bind asks for confirmation — it can expose the service on your network. The endpoint has no authentication or API key: anyone who can reach the port can send requests to your loaded models. Flint loads a downloaded model on request only for callers connecting from a loopback address, so a remote caller cannot make it load one. Keep the bind on `127.0.0.1` unless the network is trusted.

On a loopback bind (`127.0.0.1`, `::1`, `localhost`) the service answers only requests addressed to `localhost`, a `127.x.x.x` address or `[::1]`. Any other Host name gets `421 Misdirected Request`, which stops a web page that points its own domain at your computer from using the endpoint. Only the name is checked, not the port. A reverse proxy or tunnel that forwards a public name to a loopback-bound Flint must rewrite the Host header to a loopback name. A non-loopback bind has no sign-in: any machine that can reach the port can use the endpoint under any Host name. Flint starts a model on demand only for a request that comes from this computer and is addressed to a loopback name.

#### Tools running inside WSL2

WSL2's default NAT mode gives the VM its own loopback, so a client inside WSL — OpenClaw, OpenCode, Codex CLI — **cannot reach Flint on `127.0.0.1`**, even though the same URL works fine from Windows. This is the most common reason a copied Integrations snippet fails with a connection error.

Fix it in **Settings → Network → WSL clients**: it reports whether WSL is in NAT or mirrored mode and offers **Enable mirrored networking** in one click. Mirrored mode shares the host's interfaces including loopback, so Flint stays bound to `127.0.0.1` and WSL clients use the ordinary client URL with no change to the snippet. WSL must restart to apply; the panel offers that too. If you would rather stay on NAT, the same panel lists the manual steps for connecting to the Windows host address instead.

### Keyboard shortcuts

Press **`?`** in the app for the full list (views, new chat, send, push-to-talk, etc.).

---

## Flint vs Foundry CLI (quick)

| | CLI | Flint |
|---|---|---|
| Model surface | The CLI's model list | The **SDK catalog** + acceleration variants, plus your own ONNX GenAI folders |
| Wrapper | Often DIY for a full app | Flint **is** the control plane |
| External tools | You wire the OpenAI-compatible service | Start service + Integrations snippets |

---

## Troubleshooting

| Symptom | What to try |
|---|---|
| macOS: "Flint is damaged and can't be opened" | Unsigned macOS build quarantine. Run `xattr -cr /Applications/Flint.app` in Terminal or use the install script. |
| Could not start Foundry / sidecar | Release builds ship a bundled Node 26 (About shows `bundled`). Restart Flint. PATH Node is only a fallback for `tauri dev` or an incomplete install. |
| No models | **Models** → download a starter; wait for catalog. |
| Chat disabled | Load a **chat** model (not STT-only); check Help → Troubleshooting. |
| Integrations “not started” | **Diagnostics → Start service**. |
| Bind/port ignored | Settings → **Apply & restart**. |
| WSL client cannot connect (works from Windows) | WSL2 NAT mode cannot reach `127.0.0.1` on the host. **Settings → Network → WSL clients → Enable mirrored networking**, then restart WSL. |
| Foundry prints `The requested API version [32] is not available, only API versions [1, 31]` (or similar ONNX Runtime wording) | An `ORT_LIB_PATH` environment variable points Foundry Local at another ONNX Runtime, older than the 1.32 the SDK ships. On macOS arm64 with SDK 2.5.0 start-up, a model load and a decision call still worked with the message printed; other hosts and models were not tried, and a mismatched runtime is unsupported. Unset `ORT_LIB_PATH` for the account that launches Flint and restart. |
| Models fail to load after installing an older Flint over a newer one | Foundry Local's model cache (`~/.flint`) is shared between versions and compatibility across a downgrade is not verified. For a catalog model, delete it in **Models** and download it again. Do not delete a model you imported: Flint removes its own copy and the catalog cannot restore it, so keep the original folder and re-import from it (a linked model only loses its link). |
| Windows SmartScreen warning | Installers are signed with a public-trust certificate, but a new publisher identity can still show a SmartScreen prompt until it accumulates reputation. Before bypassing the warning, confirm the installer came from Flint's official GitHub release and that its Authenticode signature is valid and names the expected publisher; only then choose **More info → Run anyway**. |

In-app: **Help** tab and the first-run coach (Help → “Show the getting-started coach” if dismissed).

---

## macOS Gatekeeper Installation (Unsigned Builds)

Because macOS builds are not signed with an Apple Developer ID certificate, downloading the `.dmg` in a web browser attaches the `com.apple.quarantine` attribute. macOS Gatekeeper will then report that the app is *"damaged and can't be opened."*

### Recommended: Install via CLI (bypasses quarantine)
```bash
curl -fsSL https://raw.githubusercontent.com/joelst/flint/main/scripts/install-macos.sh | bash
```

`scripts/install-macos.sh` needs an Apple Silicon Mac on macOS 14 or later and uses only tools macOS ships. It:

- installs the **latest stable release** (GitHub's `releases/latest`, which excludes drafts and prereleases). It installs a prerelease, or any other release, only when you name its tag with `--version <tag>` or `FLINT_VERSION=<tag>`, and it says when that tag is a prerelease.
- downloads the release's `Flint_aarch64.app.tar.gz` over HTTPS only, from `https://github.com/joelst/flint/releases/download/`, and compares its SHA-256 with the `digest` GitHub publishes for that asset. On a mismatch it installs nothing and removes the download. When GitHub publishes no digest for the asset, it stops before downloading.
- copies `Flint.app` into `/Applications` (`FLINT_INSTALL_DIR` names another existing, writable folder), replacing an existing copy, then runs `xattr -cr` on it.
- sends `GITHUB_TOKEN`, when set, with its GitHub API requests only (to raise the anonymous rate limit), never with the download.

What it does not verify:

- The minisign signature (`Flint_aarch64.app.tar.gz.sig`) that Flint's in-app updater checks. The digest is GitHub's record of the file uploaded to the release: it catches a corrupted or altered download, not a file published to the release by someone with release access. Authenticity rests on who can publish releases to `joelst/flint`.
- The script itself. The one-liner runs whatever `scripts/install-macos.sh` is on the `main` branch at that moment.

To read the script before it runs, download it, read it, then run it (`--version <tag>` names a release; piped, pass it as `curl -fsSL <script URL> | bash -s -- --version <tag>`):

```bash
curl -fsSLo install-macos.sh https://raw.githubusercontent.com/joelst/flint/main/scripts/install-macos.sh
less install-macos.sh
bash install-macos.sh
```

### Manual DMG installation:
If you manually downloaded the DMG and dragged Flint to `/Applications`:
```bash
xattr -cr /Applications/Flint.app
```
Then launch Flint normally from Finder or Spotlight.

---

## Tool calling

Models may return `tool_calls` on the OpenAI-compatible API. **Flint’s chat UI does not execute general tools.** With **Web search** on, the model may request Flint’s `web_search` (a query of at most 200 characters) and `web_fetch` for a URL already allowed for that send. Flint runs at most two of those rounds, then requires an answer with no further tool request. A malformed call is reported for that call. A missing id, a duplicate id, or more than two calls fails the send. It never runs a tool a model invents. For anything else, point an agent client (Continue, Cline, your code) at the local endpoint; that client owns permissions and confirmation. See [Chat and conversations](#chat-and-conversations).

---

## Get more help

- [README](../README.md) — why Flint, screenshots, status  
- [Help](../src/routes/+page.svelte) tab in the app  
- [Foundry Local](https://github.com/microsoft/Foundry-Local) upstream  
- [GitHub Issues](https://github.com/joelst/flint/issues) for Flint bugs
