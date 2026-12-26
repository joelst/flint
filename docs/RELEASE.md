# Release Guide

How to produce **signed installers** and **updater-compatible artifacts** for Flint.

Windows release builds use Azure Trusted Signing with a **public trust** certificate profile, so installers verify against the Microsoft-managed public root on any machine. Local Windows builds skip code signing unless the Azure Trusted Signing environment variables are present.

---

## 1. Code signing

### Windows (Azure Trusted Signing, public trust)

Windows release builds sign through Azure Trusted Signing using `scripts/Invoke-AzureTrustedSigning.ps1` as Tauri's custom `signCommand`. The release workflow authenticates with Azure by GitHub OIDC, installs the `ArtifactSigning` PowerShell module, and signs each Windows binary/installer during `tauri build`.

Azure setup:

1. Create an Azure Trusted Signing account.
2. Create a **Public Trust** certificate profile in that account (requires identity validation; the current profile is `personal-public-trust-cert`).
3. Create a Microsoft Entra app registration or managed identity for GitHub Actions OIDC.
4. Add a federated credential for this repository, with:
   - **Entity type**: GitHub Actions deploying Azure resources (or "Environment" scenario)
   - **Organization**: `joelst`, **Repository**: `flint`
   - **Entity**: `Environment`, **GitHub environment name**: `release`
   - This produces a subject of `repo:joelst/flint:environment:release`, which stays valid for every future release tag. Do **not** use the "Tag" entity type here — GitHub issues a distinct OIDC subject per tag (e.g. `repo:joelst/flint:ref:refs/tags/v0.4.1`), so a tag-scoped federated credential only works for that one tag and every new release tag fails with `AADSTS700213: No matching federated identity record found`. The release workflow's job runs under the `release` GitHub environment (`environment: release` in `.github/workflows/release.yml`) specifically so its OIDC subject stays constant across tags. The workflow also preflights the OIDC token before Azure login and fails with the observed subject if GitHub does not issue the expected environment-scoped token.
5. Assign `Artifact Signing Certificate Profile Signer` on the certificate profile (or the narrowest parent scope that is acceptable).

GitHub Actions secrets:

| Secret | Description |
|---|---|
| `AZURE_CLIENT_ID` | Client/application ID for the OIDC-enabled Entra app or managed identity |
| `AZURE_TENANT_ID` | Azure tenant ID |
| `AZURE_SUBSCRIPTION_ID` | Azure subscription ID containing the Trusted Signing account |

GitHub Actions variables:

| Variable | Description |
|---|---|
| `AZURE_TRUSTED_SIGNING_ENDPOINT` | Trusted Signing endpoint, for example `https://eus.codesigning.azure.net/` |
| `AZURE_TRUSTED_SIGNING_ACCOUNT_NAME` | Trusted Signing account name |
| `AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME` | Public trust certificate profile name (currently `personal-public-trust-cert`) |

The signing script fails in CI if any Azure Trusted Signing variable is missing. For local Windows release builds, the script warns and skips code signing when these variables are absent.

#### Smoke-test the real signing path

Before configuring production, provision a separate test/staging Trusted Signing account and certificate profile with the GitHub OIDC federated credential and `Artifact Signing Certificate Profile Signer` role described above. Set the release workflow's Azure secrets and Trusted Signing variables to those staging values, then use **Actions → Release → Run workflow** from the default branch with a test version.

Download a produced Windows `.exe` or `.msi` and verify that Windows recognizes its signature:

```powershell
Get-ChildItem -Path . -File -Filter 'Flint_*' |
  Where-Object { $_.Extension -in '.msi', '.exe' } |
  ForEach-Object { Get-AuthenticodeSignature -FilePath $_.FullName } |
  Format-List Status, StatusMessage, SignerCertificate
```

Confirm `Status` is `Valid` and the signer certificate is the expected staging profile before changing the secrets and variables to production values.

### macOS

Any app downloaded through a browser gets a quarantine attribute. Unless it is signed with an Apple **Developer ID Application** certificate *and* notarized, Gatekeeper reports it as **"Flint is damaged and can't be opened"**. There is no free signing route: Developer ID is not an App Store thing — it is Apple's certificate for distributing *outside* the App Store, and it still requires the paid ($99/yr) developer account. Self-signed and ad-hoc signatures do not satisfy Gatekeeper.

Flint currently ships **unsigned** macOS builds and works around quarantine instead:

- **Recommended install path** — `scripts/install-macos.sh` fetches the latest stable release with `curl`, which never applies the quarantine attribute, so the app runs with no Gatekeeper interaction at all:

  ```bash
  curl -fsSL https://raw.githubusercontent.com/joelst/flint/main/scripts/install-macos.sh | bash
  ```

  The script reads GitHub's `releases/latest`, so a draft or prerelease is never its default (a prerelease installs only when named with `--version <tag>` or `FLINT_VERSION=<tag>`), and publishing a full release changes what the one-liner installs. It installs the release's `Flint_aarch64.app.tar.gz` only when that file's SHA-256 equals the `digest` GitHub publishes for the asset; a release whose asset has no published digest installs nothing. It does not verify the minisign `.sig` the in-app updater checks, so authenticity rests on who can publish releases to the repository. Users who want to read it first can download it and run it from disk ([USER_GUIDE.md](./USER_GUIDE.md#macos-gatekeeper-installation-unsigned-builds)).

- **Manual DMG install** — after dragging Flint to Applications, clear the quarantine attribute (the "damaged" dialog offers no "Open Anyway" path for unsigned apps, so right-click → Open does not help):

  ```bash
  xattr -cr /Applications/Flint.app
  ```

- Once installed, the built-in Tauri updater downloads updates itself (not through a browser), so updates are not re-quarantined.

The release workflow warns when building unsigned, and fails only on the half-configured state (certificate present but notarization secrets missing), because a signed-but-unnotarized app is still blocked.

#### Optional: Developer ID signing + notarization

If a paid Apple Developer account is ever added, set the secrets below and `tauri-action` signs and notarizes automatically — no workflow changes needed:

1. In the Apple Developer portal, create a **Developer ID Application** certificate and export it (with its private key) as a `.p12` from Keychain Access.
2. Base64-encode the `.p12` (`base64 -i cert.p12 | pbcopy`) → `APPLE_CERTIFICATE` secret; its password → `APPLE_CERTIFICATE_PASSWORD`.
3. Set `APPLE_SIGNING_IDENTITY` to the certificate's full identity name, e.g. `Developer ID Application: Your Name (TEAMID)`.
4. For notarization, create an app-specific password at appleid.apple.com → `APPLE_PASSWORD`, plus `APPLE_ID` (the account email) and `APPLE_TEAM_ID`.

`tauri-action` imports the certificate into a temporary keychain, signs the bundle with the hardened runtime, and submits it to `notarytool` when the notarization secrets are present.

---

## 2. GitHub repository setup

### Actions permissions

**Settings → Actions → General**

- Workflow permissions: **Read and write permissions** (or rely on the workflow `permissions` block).
- Optional: artifact retention (e.g. 90 days).

### Required secrets

**Settings → Secrets and variables → Actions**

| Secret | Description |
|---|---|
| `AZURE_CLIENT_ID` | Client/application ID for GitHub OIDC Azure login |
| `AZURE_TENANT_ID` | Azure tenant ID |
| `AZURE_SUBSCRIPTION_ID` | Azure subscription ID |
| `TAURI_SIGNING_PRIVATE_KEY` | Tauri updater signing key (section 3). Release builds need it to sign the updater artifacts; `--no-sign` local builds do not |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Password for that key |
| `APPLE_CERTIFICATE` | *Optional* — Base64-encoded `.p12` (macOS). Unset = unsigned macOS builds (see section 1) |
| `APPLE_CERTIFICATE_PASSWORD` | *Optional* — `.p12` password |
| `APPLE_SIGNING_IDENTITY` | *Optional* — certificate identity, e.g. `Developer ID Application: Name (TEAMID)` |
| `APPLE_ID` | *Optional* — Apple ID; required if `APPLE_CERTIFICATE` is set (notarization) |
| `APPLE_PASSWORD` | *Optional* — app-specific password; required if `APPLE_CERTIFICATE` is set |
| `APPLE_TEAM_ID` | *Optional* — Apple Team ID; required if `APPLE_CERTIFICATE` is set |

Set the Azure secrets plus the Azure Trusted Signing repository variables before cutting Windows releases.

### Workflow permissions (already in YAML)

`.github/workflows/release.yml` declares:

```yaml
permissions:
  contents: write
  id-token: write
```

This lets `tauri-action` create releases and upload installers + updater metadata, and lets `azure/login` request an OIDC token for Azure Trusted Signing. The `verify-release` job narrows its own token to `contents: write`, because only a token with write access can list a draft release.

### Release environment protection

The release build jobs run in the `release` environment, and the Azure federated credential's subject (`repo:joelst/flint:environment:release`) depends on it, so whoever can start a job in that environment can sign as Flint. These settings keep that to the owner (**Settings → Environments → `release`** and **Settings → Rules → Rulesets**):

| Setting | Value |
|---|---|
| Required reviewer | `joelst`. Each build job waits for approval before it starts. **Prevent self-review** is off because there is one maintainer: with it on and one reviewer, nobody could approve |
| Allow administrators to bypass | Off, so approval is the only way a waiting job starts |
| Deployment branches and tags | The `main` branch and `v*` tags. A job on any other ref fails within seconds with `… is not allowed to deploy to release due to environment protection rules` and receives no secret |
| `release-tags` ruleset | Only a repository admin can create, move or delete a tag that matches `v*`, so a workflow token or another writer cannot create a tag the environment accepts |

Each build job asks for its own approval. The builds run one after the other, so a run asks again when the first build finishes. Approve from the run page with **Review deployments**; an agent or script must not approve on the owner's behalf. **Pin the commit to build** and **Verify draft release** do not use the environment and never wait.

The environment holds no secrets of its own. The updater key and the Azure IDs above are repository secrets, which every workflow in the repository can use if it names them; the environment's rules guard the Azure signing identity, not those values.

To dry-run a change that is not on `main`, allow that one branch under **Deployment branches and tags** for the length of the test and delete the rule afterwards.

Check the settings as a repository admin:

```bash
gh api repos/joelst/flint/environments/release --jq '{can_admins_bypass, protection_rules: [.protection_rules[].type]}'
gh api repos/joelst/flint/environments/release/deployment-branch-policies --jq '.branch_policies[] | {name, type}'
gh api repos/joelst/flint/rulesets --jq '.[] | {name, target, enforcement}'
```

### Immutable releases

**Settings → General → Releases → Enable release immutability** is on for this repository. It locks the assets and the tag of every release published after it was turned on: GitHub documents that nothing can be added, replaced or deleted and that the tag cannot be moved or deleted while the release exists, while the title, notes, pre-release flag and latest-release marking stay editable (so `gh release edit <tag> --latest` in section 5 remains available). A draft is never locked, and a release published before the setting was turned on is not locked either. A workflow can react to publication (`release: published` fires once the release is public) but cannot gate it, so no check in the workflow can stop a build that is still uploading from replacing the files of a draft that was published in the meantime (the release action finds a release by tag whether or not it is still a draft), or the step that empties a reused draft from deleting them; with immutability on, GitHub rejects that upload or deletion, the build fails and the public release keeps the files it held when it was published, an incomplete set if a rebuild had already emptied part of the draft, and then the fix is a new version. GitHub documents the rejection; it has not been seen against this workflow, because seeing it needs a release published while a build is running.

A release published while the setting is on stays locked, so a fix to it is a new version, which this workflow already requires, and GitHub does not let the tag name of a deleted immutable release be used again.

Check the setting, and each release after it is published:

```bash
gh api repos/joelst/flint/immutable-releases
gh api repos/joelst/flint/releases/tags/<tag> --jq .immutable
gh release verify <tag> --repo joelst/flint
```

The first answers `{"enabled":true,"enforced_by_owner":false}`. The second prints `true` for a locked release, and the third checks the release attestation GitHub creates for one. A release published before the setting was turned on prints `false` and fails the third with `no attestations for tag …`. `gh api -X DELETE repos/joelst/flint/immutable-releases` turns the setting off for releases published afterwards, and `gh api -X PUT repos/joelst/flint/immutable-releases` turns it on.

---

## 3. Tauri updater signing key

Separate from OS code signing. Required for `plugins.updater`. Run the command below from the repository root after `npm ci`, so it uses the `@tauri-apps/cli` version in `package-lock.json`; outside the project a bare `npx tauri` would download the unrelated legacy `tauri` npm package instead.

```bash
npm run tauri -- signer generate -w ~/.tauri/flint.key
```

- **Never commit** the private key.
- Put the **public key** in `src-tauri/tauri.conf.json` → `plugins.updater.pubkey`.
- Fix any `YOUR_ORG` / placeholder updater endpoint URL to the real `owner/repo`.

Private key stays offline (or a secure secret store). Standard Tauri release flow produces `latest.json` + `.sig` when the plugin is configured.

### Updater endpoint

The endpoint is the floating "latest release" URL:

```
https://github.com/joelst/flint/releases/latest/download/latest.json
```

GitHub's `/releases/latest/` pointer **skips drafts and pre-releases**. A release
left as a draft, or published with "Set as a pre-release" checked, is invisible to
the updater and every installed client silently reports "up to date". Publishing a
release as the latest full release is therefore a required release step, not a
cosmetic one.

> **Do not** use `releases/download/v{{current_version}}/latest.json`. That resolves
> to the manifest attached to the version the user is *already running*, so it always
> reports the current version and the updater can never discover a newer one.

---

## 4. Test the pipeline

Every run builds a **draft** release. A draft is invisible to the updater and to anyone without write access; only publishing makes it public.

### What the workflow checks

- **Before building:** the version must look like `1.2.3` or `1.2.3-1`, `verify:release` checks the release metadata, and the run **refuses to continue when a published release already exists for the tag**, or when the tag already points at a commit other than the one being built (publishing a draft keeps an existing tag, so that build would be published under a tag that names another commit, and **Verify draft release** would reject it only after both builds; a tag that does not exist yet is fine, because publishing creates it). A stable build is checked against the version files as committed, before the workflow stamps the version, so it stops unless the Version Packages pull request is already merged; an evaluation build stamps its version at build time. Publishing a draft that has no tag yet makes GitHub create the tag, and that tag push starts this workflow again; without the refusal the second build would replace the assets that were verified before publication. A draft can be rebuilt. A reused draft that was built for another commit is first emptied of its assets and then pointed at the commit being built, because the release action keeps the commit a draft was created for (publishing would otherwise tag that one) and replaces assets only by name (a file left over from the other build would pass every later check). The step lists the drafts once and then deletes every asset of each draft it empties without asking again, so a draft published after the listing is emptied while it is public (the rule below, publish only when no run for that version is in progress, keeps that from happening; the workflow cannot enforce it, and only release immutability, section 2, makes GitHub reject the deletion). Both build jobs must then upload again, so re-running one failed job of an older run empties a draft that now belongs to a newer commit, and **Verify draft release** fails until that older run has been re-run in full. At the same commit nothing is emptied and nothing records which run uploaded a file, so the reverse holds: a job re-run in an older run keeps whatever a newer run uploaded, including files whose smoke test failed in that newer run, and **Verify draft release** (signatures, digests, manifest, inventory) can then pass for the older run. Re-run failed jobs only in the latest run for that version. A published release cannot be rebuilt. Runs for the same version never overlap: a run that has started is never cancelled, one more request may wait behind it, and a further request cancels the one that is waiting (GitHub's default for a concurrency group; the cancelled run has no jobs and finishes a second after it was created), so ask again for the rebuild that is still wanted. A first job, **Pin the commit to build**, resolves `checkout_ref` once (empty means the commit that started the run), and both build jobs and **Verify draft release** use that commit, so a tag or branch that moves during a run cannot split it across two commits. Re-running only the failed jobs keeps the pinned commit; re-running all jobs resolves `checkout_ref` again, so give it as a tag or a full commit SHA, never a branch, when a run may be re-run later. The two builds run one after the other, so a reused draft is never emptied while the other build is uploading; a full run takes the two build times added together.
- **After both builds:** the **Verify draft release** job runs `scripts/verify-release-assets.cjs` against the draft. It checks the exact asset inventory, every upload digest (an asset with none recorded fails, because its bytes cannot be compared), that each download is as long as the release lists (the only comparison a short download can fail on a published release recorded without digests), that the draft is a draft with the right prerelease flag, that it targets the built commit and that a tag which already exists points at that commit too (publishing keeps an existing tag whatever the draft targets; each build job already refuses a tag that exists when it reaches that check, near its start, so this catches one created after the last of those checks), that `latest.json` names this version under `version` alone (Tauri also accepts `name` for it, so both keys together are a duplicate field), these platforms and this release's URLs with the same signature text as each published `.sig`, and carries a `pub_date` and any `notes`, `url` or `signature` of the types Tauri deserializes (that duplicate, or one value of another type, makes every installed app reject the whole manifest), that the manifest and every signature file are valid UTF-8 and the manifest holds no lone surrogate escape such as `\ud800` in a key or a string, including one that a repeated key overwrites (the updater's decoders reject each), that the public key in `tauri.conf.json` has no space or line break around it (the updater decodes it as it stands, without trimming) and that a signature's signed version is the first `version:` field of its trusted comment (the one the updater reads), and that every updater artifact's minisign signature verifies against that public key. Against the previous stable it also requires the same updater key and, for a stable release, a newer version, compared with the latest release at the moment the job runs, so two stable versions verified side by side both pass against the same previous stable. Publish only after it passes, not while a release run for that version is still in progress, and in ascending version order (section 5). That is a rule the workflow cannot enforce; release immutability (see **Immutable releases** in section 2) is the control that can. With the setting off, a draft published while a build is uploading has its assets replaced, and one published while a reused draft is being emptied loses every installer and `latest.json` from the public release, even if the rebuild then uploads nothing. With it on, GitHub rejects the upload or the deletion, the build that attempted it fails and the public release keeps the files it held when it was published. If both builds finish, this job then fails with `release is published; expected a draft`; if a build fails it never runs, and the red run is the only sign. The job runs the script from the revision the workflow runs from (the default branch for a dispatch), not from the commit being released, and reads the updater key, the endpoint and the previous tag's key from a second checkout of that commit (`--config-root`), so a rebuild of an older tag is checked by today's rules even though that tag has no verifier or an older one. It runs with a token that can read drafts, so it catches mistakes and corruption; it is not an authorization boundary against someone who can change what is built. The refusal above lives in the workflow file too, so a tag push or dispatch from a maintenance branch or an older commit has it only when it was back-ported.

Run the same check from a workstation (`gh` needs write access to see a draft):

```bash
npm run verify:release-assets -- --tag vX.Y.Z --channel stable --commit <built commit sha> --previous-tag vA.B.C
```

Pass `--published` to check a release after it is public. A published release must not be a draft, and `--commit` is then compared with the commit the tag points at (the tag must exist), because GitHub may report a branch name instead of a commit in the release's `target_commitish` once a draft built from a dispatch run is published in the UI (v0.10.0 does). An asset with no upload digest only warns there, since a release published before GitHub recorded digests has none. The updater key and endpoint are read from `src-tauri/tauri.conf.json` in the checkout the script is in, and the previous tag's key from that checkout's git history; `--config-root <dir>` reads them from another checkout instead, such as a worktree of the tag being checked, with its tags (`git worktree add --detach ../flint-v0.10.0 v0.10.0`); the job does the same with a second checkout of the built commit.

### Dry run (no tag)

1. **Actions → Release → Run workflow**, using the workflow from `main`. The environment rejects any other branch (section 2).
2. Enter a version with a numeric pre-release identifier, such as `1.2.3-1`, and set `channel` to `evaluation`. A non-numeric identifier such as `-rc1` builds NSIS only, because the WiX MSI bundler accepts only numeric pre-release identifiers, and skips the installed-MSI smoke below.
3. Approve each build job when the run asks (**Review deployments**). Wait for both build jobs and **Verify draft release**; the draft then holds the installers, signatures and `latest.json`.
4. Delete the draft. A dry run is never published.

### Full path with throwaway tag

```bash
git tag vX.Y.Z-1
git push origin vX.Y.Z-1
```

### Rebuild an existing tag after workflow fixes

GitHub runs tag-triggered workflows from the workflow file stored at the tagged commit. If a tag was created before the `release` environment OIDC fix, rerunning that tag's workflow will keep requesting a tag-scoped OIDC subject such as `repo:joelst/flint:ref:refs/tags/v0.7.0`.

To rebuild that existing source without retagging:

1. Open **Actions → Release → Run workflow**.
2. Select the default branch that contains the fixed workflow, not the old tag.
3. Set `version` to the release version, for example `1.2.3`.
4. Set `checkout_ref` to the tag to build, for example `v1.2.3`.

This runs the fixed workflow under the `release` environment while checking out the tagged source for the build. The release must still be a draft; a published release is refused. **Verify draft release** checks the rebuild by today's rules (the script comes from the workflow's revision, the updater key from the tag), so a tag that does not meet them fails: a stable version that is not newer than the latest published release is not published (ship a higher version), and a tag with another updater key has to be checked by hand. The build jobs run the tag's own npm scripts and helper scripts, with today's arguments, among them `ci:deps`, `ensure:node`, `smoke:node`, `smoke:runtime`, `verify:bundle`, `scripts/release-metadata.cjs`, `scripts/sync-versions.cjs`, `scripts/verify-release-metadata.cjs` and, on Windows, `scripts/Invoke-AzureTrustedSigning.ps1`. A tag that lacks `ci:deps`, `ensure:node` or one of the three version scripts stops early, before the draft is touched (`v0.7.0` has no `ci:deps`); one that lacks the signing script stops after the draft step (which empties a draft built for another commit) and before anything is uploaded; one that lacks `smoke:node`, `smoke:runtime` or `verify:bundle` stops after the build has uploaded, which leaves a draft whose checks never ran, so do not publish it. The tags `v0.9.0` and later have all of those names (`v0.7.0` also lacks `smoke:runtime`); whether their scripts accept today's arguments has not been run, and neither has a rebuild of any old tag.

### Expected artifacts

- Windows x64: `Flint_<version>_x64_en-US.msi` (not built for non-numeric pre-release identifiers) and `Flint_<version>_x64-setup.exe`
- macOS, Apple silicon only: `Flint_<version>_aarch64.dmg` and `Flint_aarch64.app.tar.gz`
- Updater: `latest.json` and a `.sig` for every updater artifact (MSI, setup.exe, app archive)

For numeric prerelease identifiers and stable builds, the Windows release job
installs the signed MSI into its temporary directory, verifies the installed
executable's signature, and requires the installed runtime to report ready.
This does not test the installed GUI, model inference, NSIS installation, or
updater/rollback; qualify those separately before publishing a stable release.

---

## 5. Cut a real release

1. Reconcile `CHANGELOG.md` / changesets for the version, then merge the **Version Packages** pull request so `package.json`, `tauri.conf.json`, `Cargo.toml` and `CHANGELOG.md` carry it. The release body is only "See CHANGELOG for details.", so `CHANGELOG.md` is the release notes.
2. Updater pubkey + endpoint configured (not placeholders).
3. Azure Trusted Signing secrets/variables present (Windows). Apple secrets are optional — without them the macOS build ships unsigned (see section 1 for user install instructions).
4. Green CI on the release branch / PR to `main`.
5. After a change to the pipeline, signing or the runtime, dry-run an evaluation candidate first (section 4).
6. Tag `vX.Y.Z` on the merged commit and push it as a repository admin (the `release-tags` ruleset allows no one else) → release workflow, approving each build job when it asks → a **draft** that **Verify draft release** has passed. Cut real releases tag-first: publishing a draft built from a dispatch run creates the tag, and the tag-push run then stops at the published-release refusal.
7. Qualify what the workflow does not test (the end of section 4) before publishing a stable release.
8. Publish the draft as the **latest full release** — leave "Set as a pre-release" unchecked,
   or the updater will not see it (see section 3). Publish stable versions in ascending order. If another stable release was published after **Verify draft release** ran, re-run that job first: it compares the version with the latest release when it runs, and a lower version fails it and must not be published (ship a higher version instead).
9. Check that `gh release list --repo joelst/flint --exclude-drafts --exclude-pre-releases` labels the new version **Latest** and lists no higher stable version (a lower version that has just become the latest still passes the `latest.json` check below; `gh release edit <tag> --latest --repo joelst/flint` on the highest stable release fixes it, after which that release is the one labelled Latest and named by `latest.json`), that `gh api repos/joelst/flint/releases/tags/<tag> --jq .immutable` prints `true` (section 2), and that `curl -sL https://github.com/joelst/flint/releases/latest/download/latest.json` reports the new version, then sweep the prose that names the published stable: `git grep -n -E "published stable|That release is" -- README.md RELEASE_ROADMAP.md docs`.

Versioning details: [DEVELOPMENT.md](./DEVELOPMENT.md#versioning--changesets).

---

## 6. Common issues

| Problem | Likely cause | Fix |
|---|---|---|
| Cannot create release | Missing `contents: write` | Permissions block + repo Actions settings |
| A build job fails within seconds with `… is not allowed to deploy to release due to environment protection rules` | The run's ref is neither `main` nor a `v*` tag, the only refs the environment accepts (section 2) | Dispatch from `main`; to build another ref, set `checkout_ref` to it. For a branch test, allow that one branch for the length of the test |
| The run stays **Waiting** and a build job has not started | The job is waiting for the required reviewer (section 2) | Open the run and choose **Review deployments**. The second build asks again when the first finishes |
| A run for a version shows **Cancelled**, has no jobs, and finished a second after it was created | A run for that version was already running and another was already waiting. GitHub keeps one waiting run per concurrency group and cancels the older one when a newer request arrives (section 4) | Nothing was built or emptied. The running build finishes and the newest request runs after it; ask again if the cancelled run carried a `checkout_ref` you still need |
| Pushing or deleting a `v*` tag is rejected with `GH013: Repository rule violations found` | The `release-tags` ruleset lets only a repository admin create, move or delete such a tag | Push as the owner; delete a tag pushed by mistake the same way |
| The version step fails with "A stable build needs version files that already say X" | A stable version was tagged or dispatched on a commit whose version files still carry an older version (the Version Packages pull request is not merged there) | Merge the Version Packages pull request and build the merge commit. For a trial build use an evaluation version such as `X-1`, which stamps its version at build time |
| A build job stops at **Refuse a tag that points at another commit** | The tag for this version already exists at a commit other than the one this run builds, for example a dispatch from `main` for a version whose tag run failed on one platform. Publishing a draft keeps that tag, so this build would be published under a tag that names another commit | The job that stopped built, emptied and deleted nothing; if the tag was created after the first build job's check, that job has already uploaded. Re-run the failed jobs of the tag's own run, or dispatch with `checkout_ref` set to the tag; delete the tag only if it was never released, or use a new version |
| **Verify draft release** is skipped or cancelled | A build job failed or never got a runner (the macOS runner pool can be unavailable), so the draft may hold only one platform | **Re-run failed jobs** of the latest run for that version and approve each re-run build job when it asks (an older run misleads both ways: after a newer run moved the draft to another commit it empties the draft, so re-run that older run in full, and after a newer run at the same commit it keeps that run's files, including any whose smoke test failed there, and can still pass verification); the draft is not published, so the refusal lets it through. Do not publish until **Verify draft release** is green in the latest run |
| **Verify draft release** fails | The first `✗` line names the problem: a missing or unexpected asset, a digest that differs from the upload or is missing, a tag that already points at another commit, a `latest.json` entry that is wrong, a signature the key in the app rejects, a changed updater key, or (stable only) a version that is not newer than the latest release | Fix the cause and re-run the build jobs; delete the draft if it cannot be repaired. For a tag that already points at another commit, build the commit the tag names (`checkout_ref` = the tag) or delete the tag if it was never released. For a version that is not newer than the latest release, ship a higher version. A failed check means the draft must not be published |
| Windows signing fails before build upload | Azure secrets/variables missing, OIDC not federated, or signer role missing | Verify Azure GitHub OIDC setup and `Artifact Signing Certificate Profile Signer` on the certificate profile |
| Local Windows build fails with only `failed to run pwsh` | Tauri swallows the signCommand output; the real error is in `src-tauri/target/flint-signing.log`. A 403 during "Submitting digest" means the *local* Azure identity (whatever `DefaultAzureCredential` resolves — usually `az login`) lacks the signer role, which CI's federated identity has but your user does not | Assign `Artifact Signing Certificate Profile Signer` to your user, scoped to the Trusted Signing account; allow a minute for RBAC propagation. To see signtool's real output, run `scripts/Invoke-AzureTrustedSigning.ps1 -FilePath <copy of any exe>` directly with the three `AZURE_TRUSTED_SIGNING_*` env vars set |
| `AADSTS700213: No matching federated identity record found for presented assertion subject 'repo:joelst/flint:ref:refs/tags/vX.Y.Z'` | Federated credential is scoped to a specific tag, or the workflow is running from an old tag that predates the `release` environment fix | Recreate the federated credential using the `Environment` entity type with GitHub environment `release`, so the subject is `repo:joelst/flint:environment:release` (see section 1 above). If rebuilding an existing tag, run `workflow_dispatch` from the fixed default branch and put the tag in `checkout_ref`. |
| macOS notarization fails | Apple ID / team ID | App-specific password + correct team |
| macOS says the app is "damaged" after install | Unsigned build downloaded through a browser gets quarantined; Gatekeeper blocks it (expected for Flint's unsigned releases) | Install via `scripts/install-macos.sh`, or run `xattr -cr /Applications/Flint.app` after a DMG install; signing/notarization secrets (section 1) make it go away entirely |
| macOS app shows the wrong icon | `src-tauri/icons/icon.icns` is stale (it is generated separately from the PNG/ICO icons) | Regenerate with `npx tauri icon` from the master `icon.png` |
| `latest.json` missing | Updater plugin / pubkey not configured | `tauri.conf.json` plugins.updater |
| Updater always reports "up to date" | Release is still a draft or is flagged pre-release, so `/releases/latest/` skips it; or a lower stable version was published after a higher one and is the latest release, so the updater reads its `latest.json` (`gh release list --repo joelst/flint --exclude-drafts --exclude-pre-releases` shows which release is labelled Latest) | Publish as the latest full release (see section 3); if a lower version is the latest, run `gh release edit <tag> --latest --repo joelst/flint` on the highest published stable release |
| “Resource not accessible” | Token scope | Repo workflow permissions |

---

## 7. Updater rollback

There is no automatic downgrade. If a stable update misbehaves:

1. Do not take a further in-app updater offer.
2. Install the previous Windows MSI or NSIS from [GitHub Releases](https://github.com/joelst/flint/releases).
3. Confirm About still reports the intended version.

A downgrade does not roll back the model cache (`~/.flint`) or conversations (the app's
`localStorage`). Whether an older Flint and SDK read a cache written by a newer SDK is
**not verified**. If a catalog model fails to load after a downgrade, delete it in Models
and download it again. Do not do that to a model you imported: Flint deletes its own copy
and the catalog cannot restore it, so keep the original folder and re-import from it (a
linked model only loses its link). Export conversations first if they matter.

Prereleases never appear on `releases/latest`; only a published stable release does.

---

## Related

- [RELEASE_ROADMAP.md](../RELEASE_ROADMAP.md) — forward plan through 1.0
- [DEVELOPMENT.md](./DEVELOPMENT.md) — local build and versioning
- `src-tauri/tauri.conf.json` — updater plugin config
- `.github/workflows/release.yml` — release workflow

Update this document when secret names, workflow variables, or signing requirements change.
