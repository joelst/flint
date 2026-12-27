# Development Guide

How to build, run, test, and version Flint locally.

For product overview and screenshots, see [README.md](../README.md).  
For the forward plan through 1.0, see [RELEASE_ROADMAP.md](../RELEASE_ROADMAP.md).  
For signed release pipeline setup, see [RELEASE.md](./RELEASE.md).

---

## Prerequisites

- **Node.js 22+** + npm (needed to *build* Flint; release installers **bundle** a Node binary for the sidecar)
- **Rust** + Cargo (Tauri)
- Windows: Visual Studio Build Tools / MSVC for native builds; run Cargo and Tauri from a Developer PowerShell for Visual Studio (or any shell with `cl.exe` and the Windows SDK on PATH), otherwise the build stops with "cannot find cl.exe"

`npm install` runs the Foundry Local SDK install script, which downloads the ONNX Runtime / ORT-GenAI libraries into `node_modules/foundry-local-sdk/prebuilds/<platform>/`, next to the `foundry_local` native the package itself ships. Release builds also run `npm run ensure:foundry` so missing native assets fail before packaging. In the CI workflow, `npm run ci:deps` restores `runtime/foundry-native-cache` into that directory before the install script runs; the cache records the SDK and runtime versions it was saved from and a restore that does not match them is refused. The release workflow restores no caches: a signed build must not contain a binary that an earlier run could have written to a cache. `scripts/release-workflow-caches.test.js` guards that: no line of `release.yml` may mention a cache except `package-manager-cache: false`, every `setup-node` step must set that input (`setup-node` otherwise restores an npm cache whenever `package.json` names npm in `packageManager` or `devEngines.packageManager`), and the workflow may use only the actions the test lists, so an action whose defaults cache is read before it is added.

`npm ci --ignore-scripts` skips that download, and `npm ci` replaces `node_modules`, discarding any native payload already in `node_modules/foundry-local-sdk/prebuilds/`. After either, run `npm run ensure:foundry` to restore it. On macOS the check also reads the ONNX Runtime dylib's Mach-O install-name version, so a payload left from an older SDK is rejected rather than reused.

### Bundled Node runtime

End-user installers ship Node as a Tauri **externalBin** sidecar (`binaries/node`), so PATH Node is not required when the package is complete.

| Piece | Location |
|---|---|
| Stage script | `npm run ensure:node` → `scripts/ensure-bundled-node.cjs` |
| Binary (gitignored) | `src-tauri/binaries/node-<target-triple>[.exe]` |
| Version and archive hashes | `scripts/node-bundle-pins.json`. `NODE_BUNDLE_VERSION` picks another version only when that file pins it. `src-tauri/binaries/node-<target-triple>.VERSION` records the staged version and `.SHA256` the pinned archive digest it was staged from; a stage whose version or digest differs from the pin, or that has no digest, is downloaded and verified again |
| App selection | Prefer bundled → fall back to PATH `node` (dev) |
| Override (build-time) | `VITE_FLINT_NODE_RUNTIME=auto\|bundled\|path` |

Dev without staging still works if Node 22+ is on PATH. For release/dogfood of “no PATH Node”:

```bash
npm run ensure:node
npm run smoke:node
# Windows local: run this from a Developer PowerShell for Visual Studio so cl.exe is on PATH
npm run tauri:build:local
npm run verify:bundle
```

Spike A (2026-08-10): MSI ~**54 MB** / NSIS ~**38 MB** with bundled Node (~+30 / +20 MB vs pre-spike 0.3.1 artifacts). Details: [spikes/node-bundle-spike.md](./spikes/node-bundle-spike.md).

**CI:** `cargo check` and Tauri builds require `src-tauri/binaries/node-<triple>` to exist (`externalBin`) and `npm run stage:koffi` to create the native-binding resource tree. Build workflows run `npm run ci:deps` (not plain `npm ci`) so the Foundry native cache is restored before staging Node. The version workflow is the exception: it installs with `npm ci --ignore-scripts` because it stages and builds nothing and its Changesets step runs with `GITHUB_TOKEN`, so no dependency install script may run beside that token. Before running Cargo directly, stage both Node and koffi; `tauri dev` and `tauri build` stage koffi automatically.

**Workflow actions:** Pin every `uses:` in `.github/workflows/` to a full commit SHA with a trailing version comment (`# v7.0.1`). `dtolnay/rust-toolchain` otherwise selects the toolchain from the ref name, so a SHA pin needs an explicit `toolchain:` input. `.github/dependabot.yml` opens one grouped weekly pull request for the `github-actions` ecosystem to move the pins.

**Integrity:** `ensure:node` extracts an archive only when its SHA-256 equals the digest committed for it in `scripts/node-bundle-pins.json`. nodejs.org serves `SHASUMS256.txt` from the same origin as the archive, so it is only compared with the pin. A version with no pin, an archive that differs from its pin, and a `SHASUMS256.txt` that disagrees with the pin are each refused with a message naming the file. A binary already staged for the pinned version is skipped without being hashed again; `npm run ensure:node -- --force` downloads and verifies it again.

**Bumping the bundled Node:**

1. Run `npm run ensure:node -- --update-pins <version>` (for example `26.16.0`). It downloads all six archives, hashes them, and rewrites `scripts/node-bundle-pins.json` only when every hash equals the one `SHASUMS256.txt` lists. Both come from nodejs.org, so before committing, check the new digests against the GPG-signed `https://nodejs.org/dist/v<version>/SHASUMS256.txt.asc` (`gpg --verify SHASUMS256.txt.asc` with the keys from [nodejs/release-keys](https://github.com/nodejs/release-keys)).
2. Change `v<version>` in the two `bundled-node-…` cache keys in `ci.yml`. `scripts/ensure-bundled-node.test.js` fails until they match the pinned version.
3. Update any doc that names the old version, run `npm run ensure:node -- --force` and `npm run smoke:node`, and add a changeset.

On Windows x64, the staging tests also load the real native binding from an
isolated flattened resource tree without `node_modules` or `NODE_PATH`.
The sidecar resolves the bundled koffi entry beside it; development uses the
installed dependency. A broken bundled binding is reported, not bypassed.

`ensure:foundry` prefers the **build target**, not the host:

- Uses `TAURI_ENV_PLATFORM` / `TAURI_ENV_ARCH` / `TAURI_ENV_TARGET_TRIPLE` when set by `tauri build --target …`
- Overrides: `FOUNDRY_PLATFORM_KEY=darwin-arm64` or `npm run ensure:foundry -- --target aarch64-apple-darwin`
- When host arch ≠ target, it re-runs the SDK install script with patched `os.platform()` / `os.arch()` so the correct NuGet RID is downloaded

Supported Foundry core layouts today: `win32-x64`, `win32-arm64`, `linux-x64`, `linux-arm64`, `darwin-arm64` (no `darwin-x64` in current SDK).

---

## Common commands

| Command | Purpose |
|---|---|
| `npm install` | Install dependencies (+ host Foundry native cores) |
| `npm run ensure:foundry` | Ensure Foundry cores for host or build target |
| `npm run ensure:node` | Download/stage bundled Node for Tauri externalBin |
| `npm run stage:koffi` | Stage native koffi packages required by Tauri resources and Windows x64 CUDA setup |
| `npm run smoke:node` | Prove staged Node 26 + foundry-local-sdk native load |
| `npm run tauri dev` | Dev app (hot reload + sidecar) |
| `npm run check` | Svelte/TS check |
| `npm run check:watch` | Watch mode type check |
| `npm test` | Vitest unit tests |
| `npm run test:coverage` | Tests + coverage |
| `npm run build` | Frontend web build only |
| `npm run tauri:build` | Package installers (msi/nsis/dmg); runs ensure:node + ensure:foundry first |
| `npm run tauri:build:local` | Local package via `--no-sign`: skips **all** code signing (updater signatures, Windows Authenticode, macOS bundle signing), so no `TAURI_SIGNING_PRIVATE_KEY` is needed |
| `npm run tauri:build:local:version -- <semver>` | Build an unsigned local package with a temporary app version override; tracked version files are unchanged |
| `npm run verify:bundle` | Post-build bundle resource check |
| `npm run verify:release -- 0.9.0 --channel=stable` | Verify package/Tauri/Cargo versions and stable-channel metadata |
| `npm run verify:release-assets -- --tag v0.12.0` | Verify a draft GitHub release: asset inventory, upload digests, `latest.json`, and every updater signature against the key in the app. Needs `gh` with write access to see drafts; the release workflow runs it automatically. See [RELEASE.md](./RELEASE.md#4-test-the-pipeline) |
| `npm run run:built` | Launch a release build without installing MSI |
| `cd src-tauri && cargo check` | Rust/Tauri compile check |

For a target-specific temporary-version build, pass the same version to the
strict verifier:

```powershell
npm run verify:bundle -- --target x86_64-pc-windows-msvc --require-build --version 0.11.0
```

Without `--version`, the verifier checks the tracked `package.json` version.
Pass `--packaged-root <release-dir>` to `scripts/byom-gateway-live.mjs` to
exercise the staged `node.exe`, sidecar, and SDK with an isolated model cache.
This tests staged resources, not the installed GUI or an installer signature.
Windows installers can consume source resources directly without refreshing
loose resource folders beside the executable. Refresh any manually staged
folders before qualification: bundle verification and native probes reject
sidecar runtime bytes that differ from the current checkout.

### Repeatable Windows runtime qualification

Run `scripts/byom-gateway-live.mjs` using the bundled `node.exe`, with
`CUDA_VISIBLE_DEVICES` set to an explicitly chosen NVIDIA GPU UUID. The driver
isolates its cache, hashes source models before/after, requires confirmed
graceful shutdown, and exits nonzero on a failed or uncertain result.

For a cached catalog chat model, combine `--catalog-alias`, `--catalog-variant`,
`--model`, `--cancel-stream`, `--concurrent`, `--admission-errors`, `--preflight`,
and `--require-tools`. Add `--switch-model` and `--switch-variant` to test an
actual CPU/GPU variant replacement. BYOM copy and link runs use `--model` and
`--restart`, with `--copy` for the copy case. Add `--packaged-root` to qualify
staged resources rather than repository runtime files.

`npm run smoke:gui:windows -- -exePath <Flint.exe>` uses built-in Windows
accessibility with an isolated profile to check Settings navigation and the
Shared Foundry host toggle's placement. Windows CI runs it on the debug app.
It loads no model and requires no CDP endpoint or additional packages.

These automate native runtime and Settings shell checks, not installer
signatures or updater validation. GUI import/chat/Stop/persistence and
Benchmark Start/Stop/Resume remain separate release gates.

---

## Architecture (short)

- **Frontend:** Svelte 5 + SvelteKit SPA (`src/routes/+layout.ts` sets `ssr = false`). Most UI lives in `src/routes/+page.svelte`.
- **SDK boundary:** `src/lib/sdk.ts` — do not import Foundry Local directly into the web bundle.
- **Sidecar:** `sidecar/foundry-sidecar.js` is the process entry (stdout guard, then
  `foundry-sidecar-main.js`). Rust owns the single child process and transport;
  Foundry lifecycle and inference remain in Node.
- **Vite** externalizes `foundry-local-sdk` and Node builtins so the web bundle stays buildable.

When adding sidecar commands: update **both** `src/lib/sdk.ts` (and IPC contracts if applicable) and `sidecar/foundry-sidecar-main.js`.

### Parallel contributor handoff

See [EXTENDING.md](./EXTENDING.md#working-safely-in-parallel) for work lanes,
shared hotspots, and the `npm run verify:ipc-contracts` check.

### Local OpenAI-compatible endpoint

- **Bind address** (Settings → Network) controls which interface the service *listens* on (`127.0.0.1`, `0.0.0.0`, or a custom IP).
- **Client / Integrations URL** (`sharedEndpoint`) is usually `http://127.0.0.1:<port>/v1` so this app and local tools connect over loopback even when the service is bound to all interfaces. WSL2 NAT clients should follow **Settings → Network → WSL clients** for mirrored networking or the manual Windows host-address setup; LAN clients should use the machine's LAN IP.
- A loopback bind answers `421` to any Host that is not loopback; a bind other machines can reach serves any Host but autoloads only for a loopback caller addressed by a loopback Host (`sidecar/gateway.js`, `sidecar/gateway-http.js`). A client behind a reverse proxy or tunnel must send a loopback Host to a loopback bind.
- Use **Apply & restart** after changing port or bind so the sidecar re-creates the Foundry manager with the new `webServiceUrls`.

### Why a sidecar?

Direct use of `foundry-local-sdk` from the Svelte frontend hits bundling limits (Node core modules externalized; native prebuilts/DLL resolution). The JS sidecar is the current production path for all Foundry integration.

Release installers ship a **bundled Node** binary via Tauri `externalBin`, so end users need not install Node ([details](#bundled-node-runtime)). A full Rust Foundry bridge remains the longer-term path to remove the Node process entirely.

The sidecar emits `{ "ready": true }` after listener setup and lazy-loads the SDK
on first `init`. Rust resolves the trusted packaged resource path, configures
`cwd`/`NODE_PATH`, and spawns bundled `node` or the explicit development PATH
fallback. Generation-tagged native events carry complete JSON frames, stderr,
and observed exit to the frontend.

---

## Running a production build

```bash
npm run tauri:build
npm run verify:bundle
```

`tauri:build` signs the updater artifacts and therefore requires `TAURI_SIGNING_PRIVATE_KEY`.
Without it the build compiles and bundles the app, then fails at the last step with
`A public key has been found, but no private key`. For a local build, use:

```bash
npm run tauri:build:local
npm run verify:bundle
```

`--no-sign` skips **all** code signing — updater signatures, Windows Authenticode and macOS
bundle signing alike — so release builds must keep using `tauri:build`. The release workflow
invokes `tauri-action` directly and is unaffected by the local script.

To build locally with a version that has not been rolled into the repository, pass a full
SemVer version. The command writes a temporary Tauri config override and passes the same version
to the frontend build, so both the app's About screen and the packaged app use it. The temporary
config is removed after the build, and `package.json`, `src-tauri/tauri.conf.json`, and
`src-tauri/Cargo.toml` remain unchanged:

```bash
npm run tauri:build:local:version -- 0.11.0
```

Forward additional Tauri build options after the version, for example
`--target x86_64-pc-windows-msvc`. Do not pass `--config` or `-c`; this command supplies
the version override, and a later config would replace it. Windows builds that need
`cl.exe` and SignTool on PATH use the same local setup as the other commands in this guide.

macOS builds are Apple Silicon only and declare a minimum of macOS 14.0, because the bundled
`libonnxruntime.dylib` is built with `minos 14.0` and `foundry-local-sdk` ships no `darwin-x64`
prebuild.

### macOS: Gatekeeper quarantines the Foundry native library

`foundry-local-sdk` ships `prebuilds/darwin-arm64/libfoundry_local.dylib` **ad-hoc signed only** — it
carries no Developer ID signature and is not notarized. macOS therefore tags it with
`com.apple.quarantine` on install and refuses to `dlopen` it, showing a *"Apple could not verify
… is free of malware"* dialog. Choose **Done**, never *Move to Trash* — trashing it breaks
`node_modules`.

The symptom is a block of sidecar test failures that look unrelated to your change (the SDK
load probe and every BYOM end-to-end case), so it is easy to mistake for a pre-existing
baseline. Clear the attribute after any `npm install` that refreshes the SDK:

```bash
xattr -d -r com.apple.quarantine node_modules/foundry-local-sdk
```

Verify with `xattr -r -p com.apple.quarantine node_modules/foundry-local-sdk`, which should
print nothing. This is deliberately not automated in `postinstall`: stripping Gatekeeper
metadata is a decision each developer should make knowingly.

- **Dev:** `npm run tauri dev`
- **Test release exe without MSI:** `npm run run:built` or `scripts\run-built.bat`
- **Distribute:** MSI/NSIS under `src-tauri/target/release/bundle/`

---

## Versioning & changesets

App version lives in **three** places and must stay in sync:

- `package.json`
- `src-tauri/tauri.conf.json`
- `src-tauri/Cargo.toml`

Workflow:

1. Make code changes.
2. `npm run changeset` — choose patch/minor/major and a short summary.
3. Commit the generated `.changeset/*.md` with the PR.
4. CI fails PRs that change code without a changeset (docs-only may be exempt depending on CI rules).
5. `npm run version` runs `changeset version` and `scripts/sync-versions.cjs`, which writes the version to `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` and the app's own entries in `src-tauri/Cargo.lock` and `package-lock.json`. The CI `check` job fails when any of the five version files disagrees with `package.json`; `node scripts/sync-versions.cjs` repairs it.
6. Releases: push a `v*` tag (release workflow builds installers). See [RELEASE.md](./RELEASE.md).

---

## Icons

```powershell
pwsh .\scripts\flint-icon-generator.ps1 -SourceImage .\static\flint-master-1024.png -RepositoryRoot .
```

Updates `static\` and `src-tauri\icons\`, using the Tauri CLI for the platform bundle
assets so `.ico` contains the required Windows sizes and `.icns` is generated consistently
on every development OS. SVG generation is intentionally excluded.

---

## Screenshots

README and docs screenshots go stale after UI changes (nav labels, theme, branding).
Use the next release version when recapturing them; do not claim a version for
existing PNGs without inspecting them.

To refresh them:

1. Launch the dev build with the version the screenshots should show. Help and
   Settings render `VITE_FLINT_BUILD_VERSION` when it is set, and otherwise
   `package.json`. Set it to the next release (currently `0.11.0`) in the same
   terminal that starts the dev build, before Vite starts. That does not change
   `package.json`, `src-tauri/tauri.conf.json`, or `src-tauri/Cargo.toml`.
   On Windows, from a Developer PowerShell for Visual Studio, also enable
   WebView2's remote debugging port so its content can be driven over the
   Chrome DevTools Protocol (CDP):
   ```powershell
   $env:VITE_FLINT_BUILD_VERSION = "0.11.0"
   $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9222"
   npm run tauri dev
   ```
   On macOS, run `VITE_FLINT_BUILD_VERSION=0.11.0 npm run tauri dev`. The terminal
   that invokes the capture script needs Accessibility and Screen Recording
   permission.
2. Once the window is visible and connected, in another terminal run:
   ```powershell
   node scripts/capture-screenshots.mjs
   ```
   Windows captures each sidebar section in both themes at 1600x1000. macOS captures
   the same sections and themes as native app windows with `flint-macos-` filenames.
3. Review the diffs — the app's live state (loaded models, conversation history, sample
   data) ends up in the screenshot, so put the app into a presentable state first (a
   clean/representative conversation, a model loaded, no error banners) before capturing.
4. Update both `SHOTS` and `MAC_SHOTS` in `scripts/capture-screenshots.mjs` if sidebar
   labels or page headings change (or replace them with a shared configuration), and update
   `README.md`'s Screenshots section if sections are added, renamed, or removed.

On Windows, the script only uses Node built-ins (global `fetch`/`WebSocket`), so it needs
no new dependency. On macOS, it additionally shells out to the `swift` compiler and
`/usr/sbin/screencapture`; `/usr/sbin/screencapture` ships with macOS, but `swift` requires
Xcode or the Xcode Command Line Tools (`xcode-select --install`) to be installed.

---

## Model pool spike (optional)

Empirical co-residency / HTTP routing tests for multi-model load:

- Protocol: [POOL_SPIKE.md](./POOL_SPIKE.md)
- Script: `sidecar/scripts/pool-spike.mjs`
- Canonical result: [pool-spike-results](./pool-spike-results/)

---

## UI / state conventions

- Svelte 5 runes (`$state`, `$derived`, `$effect`) in `+page.svelte`.
- Conversations persist in `localStorage` key `flint-conversations-v2`; `flint-chat-persist` holds app settings and the pre-v2 thread frozen at launch (see [Conversations and storage](../.github/copilot-instructions.md#conversations-and-storage)).
- STT/vision filtering is metadata-driven (`task`, `capabilities`, aliases) — avoid hardcoded model family lists.
- Diagnostics and Integrations surface the local OpenAI-compatible endpoint; keep them aligned with sidecar service state.

AI/coding-agent conventions: [`.github/copilot-instructions.md`](../.github/copilot-instructions.md).
