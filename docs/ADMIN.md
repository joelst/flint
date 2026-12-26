# Flint operator runbook

How an installed Flint behaves on a machine. Cutting a signed build is
[RELEASE.md](./RELEASE.md). End-user first steps are [USER_GUIDE.md](./USER_GUIDE.md).

**1.0 production is Windows.** macOS Apple Silicon is evaluation-only (unsigned).
Linux is not a release target.

## Logs

| What | Where |
|---|---|
| Flint sidecar access/audit log (metadata only — no request/response bodies) | `~/.flint/logs/sidecar-<date>.log` |
| Foundry native runtime | `~/.flint/logs/foundry_local_<date>.log` |
| In-app | Diagnostics → Copy All Diagnostics (includes the health ring) |

The sidecar deletes `.log` and `.jsonl` files in `~/.flint/logs/` that are older than 7 days when it starts. The Foundry CLI keeps its own logs under `~/.foundry/logs`, which Flint does not use.

## Service lifecycle

1. Start the local service from **Diagnostics**.
2. The **client URL** is usually `http://127.0.0.1:<port>/v1`. Copy it from Diagnostics or About.
3. **Bind address** (Settings → Network) is where the gateway listens. Apply & restart after changes. A loopback bind answers `421 Misdirected Request` to any Host that is not `localhost`, a `*.localhost` name, a `127.x.x.x` address or `[::1]` (DNS-rebinding protection). Only the host part is checked, so a reverse proxy or tunnel in front of it must rewrite Host to a loopback name.
4. Non-loopback bind exposes the service on the network and asks for confirmation. The endpoint has no authentication or API key, so anyone who can reach the port can use the loaded models. It serves any Host, and starts a model on demand only for a caller on this computer that is addressed by a loopback name.
5. WSL2 NAT cannot reach host `127.0.0.1`. Settings → Network → WSL clients can enable mirrored networking.

Stop / Stop & Unload withdraws the endpoint. A Stop acknowledgement is not proof the native listener has gone quiet. **Stop service** withdraws HTTP availability only; **Stop & Unload** additionally fences new work and unloads models once admitted work and eviction finish.

Loaded-model telemetry has a 10-second sidecar wait budget. Expired queued reads never
start. If an already-dispatched asynchronous read remains unresolved, catalog mutations
are refused before changing files; retry after the read settles or restart the runtime.
The warning appears in the sidecar log, and unavailable loaded-state telemetry is reported
as unknown. This deadline does not cancel native work or interrupt a synchronous native
call that blocks Node's event loop.

## Packaged vs PATH Node

About shows Node as `bundled` or `PATH`. Release installers include Node 26. PATH Node is a development fallback. If About says Node is missing, the install is incomplete — reinstall from GitHub Releases, do not install Node as a user requirement.

## Offline and first run

The installer contains Flint, bundled Node, and Foundry native libraries. It does **not** contain chat model weights. Downloading your first model needs network access; cached models remain usable offline.

## Playground public web retrieval

Public web search is disabled by default and enabled per conversation from the **Web search**
checkbox in the chat header. With that toggle on, the model may request `web_search` with a
query of at most 200 characters. Flint asks for confirmation of that query before dispatch when
no session or forever search approval is already remembered. Declining records the refusal and
the answer continues. Separately, a pasted or typed URL can be added as a
context chip and then fetched by clicking **Fetch** on that chip. That explicit, user-initiated
fetch happens immediately, independent of the toggle and of sending, and uses the same isolated
helper and network rules. Search, fetch, and chip fetch all run in a short-lived helper process
separate from the Foundry sidecar.
The helper accepts only bounded public HTTPS search/fetch requests, rejects local and special IP
ranges on every DNS resolution and redirect, sends no cookies or credentials, and returns only
bounded text through memory-backed pipes. Raw retrieved bodies are not written to Flint's
conversation archive or access logs; the final answer and its source links and tool issues are
persisted, the links and issues in a separate message field shown under the answer, outside the
model's Markdown. A public search that returns no organic results is still recorded as a tool
issue. So is a finished URL-chip fetch that failed or returned no readable text. A dismissed
chip, or one still loading when the message is sent, is not.
Search terms and requested public URLs are disclosed to the public search service and destination
site. The model writes the query, collapsed to one line and limited to 200 characters. Flint
runs at most two tool rounds and then requires a tool-free answer. The first search asks for
approval once, for this session, or forever. Session approval lasts until the page reloads. Forever approval is stored in
local storage. If that write fails, Flint reports it and leaves the previous saved choice in place.
A fetch of a search-result host asks for that
domain once, for this session, forever, or for all public URLs in that conversation until the page reloads.
A redirect to a different host asks for that host before it is contacted.
URLs the user typed or attached do not ask again. A model `web_fetch` may use an HTTPS URL typed
or attached in that same send without another prompt, or, after the domain approval above, a
search-result URL from the conversation that ran the search. **Ask again for search and sites**, in **Settings → Web** and in the chat header while an approval is stored,
clears the saved and session approvals when the saved choice can be removed. If that write fails,
Flint reports it and leaves both in place.
Flint admits at most two helper processes at once and refuses excess retrievals explicitly. The
Foundry chat transport does not support tools and image parts together. A send that
includes image context leaves web search and fetch off and continues.
The helper inherits only minimal Windows runtime environment variables, but it is not an OS
security boundary against other processes running as the same signed-in user.
Search queries are sent to DuckDuckGo over HTTPS. Every helper request uses `Accept-Encoding: identity`
and the user agent `Flint-Web-Tool/1.0 (+https://github.com/joelst/flint)`.
**Remember for new chats** is a device default. One use of that control turns Web search on for future
new chats on this device. It does not rewrite existing conversations. Consent still gates each search,
including a search written after the model has already read web text, and each new host.
A device blocklist of hostnames is checked before a fetch and before a search-result URL is remembered.
Allow once, for the session, forever, and Allow all URLs do not admit a blocked host. A model fetch URL
must match the allowlist for that round exactly. The query scrub is best-effort and does not replace
the consent dialog. Fencing page text does not make the model immune to a page that asks it to repeat
private text. While the consent dialog is open the chat shell is inert, so Stop cannot be clicked.
Escape declines and leaves the previous grant unchanged.

## Startup and model-management network access

Listing or refreshing the model catalog (which models exist, and whether a newer variant is
available) calls Foundry Local's SDK, which contacts Microsoft's remote Foundry model catalog
over the network — separate from inference, which always stays local. By default Flint checks
the catalog on startup and after actions like downloads. **Settings → Startup → "Check model
catalog on startup"** disables the startup check; the **Refresh catalog** button in the
Models view remains available for on-demand checks. Disabling the startup check also skips
recommendations and configured model preloads for that launch. A later manual refresh
populates the Models view but does not replay startup-only work; model-management actions can
also refresh the catalog to show their results.

Accelerator setup is separate from the catalog setting. Flint runs it automatically at startup,
and Foundry Local may download and register execution-provider components when the machine needs
them. Flint completes that registration before its first catalog read so the SDK includes every
compatible provider-specific variant in the snapshot. Turning off the startup catalog check does
not disable accelerator setup. Model downloads
and other explicitly requested model-management operations can also require network access.
There is currently no separate switch for startup accelerator setup, so prepare the required
components before disconnecting if the machine must launch fully offline.

**Recheck Providers** uses the same registration/catalog queue as startup and
**Install / Update Accelerators**. It waits for active setup before attempting
cache repair. If the catalog snapshot is unconfirmed, repair is deferred without
removing provider caches. After a confirmed snapshot, provider repair can proceed,
but Flint must restart before newly available variants enter the model catalog.

### CUDA 12 runtime on Windows x64

CUDA needs a CUDA 12 toolkit and cuDNN 9 installed on the machine; neither is in the installer or in Foundry Local's CUDA provider download. To roll it out, install both with your own tooling and put the cuDNN 9 DLLs in the CUDA 12 `bin` directory. Flint searches `%CUDA_PATH%`, `%CUDA_PATH_V12_*%`, then `C:\Program Files\NVIDIA GPU Computing Toolkit\CUDA\v12.*`, as set out in the [user guide](./USER_GUIDE.md#nvidia-cuda-prerequisite-windows-x64). Without it the startup status and the app log name `CUDAExecutionProvider` with the reason `CUDA 12 runtime directory was not found`, and CPU variants keep working. Restart Flint after installing.

### Troubleshoot Windows accelerator downloads

When Foundry logged why CUDA or WebGPU did not register, Flint's status names
it after startup or **Recheck Providers**. For example: `CUDAExecutionProvider
download failed with HTTP 403 for cuda-ep-bins-win-x64-….zip`. The full Foundry
lines from the same attempt are in **Diagnostics → Diagnostic Log**. A `403`
means the provider bundle request was denied before the provider could load. If
the status also says **Foundry stopped retrying** the provider, the runtime will
not try that install again in this session: restart Flint before rechecking.
Recheck keeps a runtime-managed provider cache (`bundles/` or `active` under
`~/.flint/ep/<provider>-ep`) rather than deleting it. Check the artifact URL with your network
administrator. If it still returns Azure `AuthorizationFailure`, report the
SDK/core version, artifact URL, UTC timestamp, and Azure request reference
(`x-azure-ref`, if present) to Foundry Local support. Use a CPU variant in the
meantime. Deleting the cache or copying provider DLLs from an older runtime does
not fix a denied download. Once the download is reachable, restart Flint (or
recheck providers if Foundry has not stopped retrying), then restart again if
needed to refresh the catalog.

A Defender attack surface reduction (ASR) block is a separate diagnosis. In
Event Viewer, open **Applications and Services Logs → Microsoft → Windows →
Windows Defender → Operational** and check event **1121** for the same time and
blocked file (`Path`). The
[prevalence, age, or trusted list rule](https://learn.microsoft.com/en-us/defender-endpoint/attack-surface-reduction-rules-reference#block-executable-files-from-running-unless-they-meet-a-prevalence-age-or-trusted-list-criterion)
can block the temporary helper launched by an unsigned NSIS uninstaller. That
is an uninstall block, not a CUDA registration block. Prefer official signed
installers, and have your security administrator review any block on a verified
release rather than disabling ASR.

## Uninstall leftovers

Removing the app does not delete:

- `~/.flint/`: `cache/models` (downloaded and imported models, multi-GB), `ep/` (execution-provider caches), and `logs/`
- The app's WebView storage, which holds conversations, Arena and benchmark history, custom personas, and settings. On Windows it is `%LOCALAPPDATA%\com.flint.flint`
- `~/.foundry/`, if the Foundry CLI created it; Flint does not use it

Delete those directories only if you intend to drop local models and chat history.

## Updater

The in-app updater follows GitHub `releases/latest`. **Prereleases are skipped** and must be installed by hand. The current published stable release is **0.10.0**; any newer version in the tree is not a published release. **1.0.0** is a later stable after the qualification gates are complete.

Checking for updates is always manual (**Settings → About → Check**); Flint does not poll for updates automatically and shows no update-available banner elsewhere in the app. When an update is available, About offers two paths: **Install** it in place (visible download progress, then **Restart to update** or **Later**), or **View release** to open the GitHub release page and download/install it yourself.

If an update misbehaves: install the previous MSI/NSIS from GitHub Releases and do not take the in-app updater offer. See [RELEASE.md](./RELEASE.md).

## macOS evaluation

Unsigned builds. Prefer:

```bash
curl -fsSL https://raw.githubusercontent.com/joelst/flint/main/scripts/install-macos.sh | bash
```

The script installs the latest stable release into `/Applications` (`FLINT_INSTALL_DIR` overrides it); it installs a prerelease or another release only with `--version <tag>` or `FLINT_VERSION=<tag>`. It installs nothing unless the download's SHA-256 matches the `digest` GitHub publishes for the release asset. It does not verify the minisign updater signature, it runs from the `main` branch, and authenticity rests on who can publish releases to `joelst/flint`. Set `GITHUB_TOKEN` (sent with API requests only) on shared hosts to avoid GitHub's anonymous rate limit. To read the script before it runs, download it and run it from disk: [USER_GUIDE.md](./USER_GUIDE.md#macos-gatekeeper-installation-unsigned-builds).

After a browser DMG install, `xattr -cr /Applications/Flint.app` clears the quarantine instead. Signing Flint.app does not un-quarantine the SDK's ad-hoc dylib.

## Packaged runtime smoke

After a debug Tauri build:

```bash
FLINT_RUNTIME_SMOKE=1  # set by the script
npm run smoke:runtime
```

The app starts, waits until the sidecar is ready, then exits 0. It does not download a model. The script removes every PATH directory that holds a `node` executable first, so a pass shows the packaged Node started the sidecar; with a host Node left on PATH, a missing bundled Node would fall back to it and still pass. CI runs this on Windows only.

## Embeddings

`POST /v1/embeddings` is proxied and autoloaded like chat. Use an embedding model from the Foundry
catalog (it lists `qwen3-embedding` builds; download one in Models) or import an onnxruntime-genai
**embedding** ONNX folder via Models → Add model folder (no chat template). Flint has replayed one
embedding recipe, Qwen3 Embedding 0.6B, with Continue 2.0.0 indexing on SDK 2.4.x
([evidence](./spikes/qwen3-embedding-olive-recipe.md)); it has not been re-run on SDK 2.5.0, so do
not treat Continue's indexer as verified on this runtime. Diagnostics → Test local endpoint **blocks**
the embeddings check when no embedding model is in the local cache (`GET /v1/models`).

Full RAG (local file index, retrieval chips) is not in this release.

## Supported audio

The sidecar accepts 16 kHz mono PCM WAV. The browser transcodes whatever Web Audio can decode; conversion failures are rejected before bytes are sent. Broader container coverage is not a 1.0 promise.
