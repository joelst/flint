#!/usr/bin/env node
/**
 * Verify a Flint GitHub release before it can become the updater's `latest`:
 * asset inventory, upload digests, the `latest.json` manifest, and the minisign
 * signature of every updater artifact against the key embedded in the app.
 *
 * Usage:
 *   node scripts/verify-release-assets.cjs --tag v0.12.0 [--channel stable|evaluation]
 *     [--repo owner/name] [--windows-bundles msi,nsis] [--previous-tag v0.10.0]
 *     [--commit <sha>] [--published] [--dir <download dir>] [--offline] [--config-root <built checkout>]
 *
 * Without --published the release must still be a draft; --commit is compared with its target commit and,
 * when the tag already exists, with the commit the tag points at, because publishing keeps an existing tag.
 * With --published, --commit is compared with the commit the tag points at. With --offline the release is
 * the directory given by --dir (no GitHub access, no upload digests, and so no --commit or --published, which are
 * refused rather than ignored); a symlink, FIFO or directory in it is reported
 * without being read, and one under the name of a release file is refused before a download. A download replaces an
 * existing regular file by name, so a hard link to it keeps its content. GitHub access uses the `gh` CLI, so GH_TOKEN
 * needs write access to see draft releases.
 *
 * The updater key and endpoint come from src-tauri/tauri.conf.json, and the previous tag's key from its git history,
 * in the checkout this script is in. --config-root names another checkout for both, so the script can run from one
 * revision while the commit that was built is checked out beside it, with its tags.
 */

'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { isStrictSemver, normalizeVersion, validateReleaseInputs, CANONICAL_UPDATER_ENDPOINT, isCanonicalUpdaterEndpoint } = require('./release-metadata.cjs');
const assets = require('./release-assets.cjs');

const root = path.resolve(__dirname, '..');
const TAG_PATTERN = /^v\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

function parseArguments(argv) {
  const options = { channel: 'stable', published: false, offline: false, windowsBundles: ['msi', 'nsis'] };
  const valueFlags = new Map([
    ['--tag', 'tag'], ['--channel', 'channel'], ['--repo', 'repo'], ['--previous-tag', 'previousTag'],
    ['--commit', 'commit'], ['--dir', 'dir'], ['--windows-bundles', 'windowsBundles'], ['--config-root', 'configRoot'],
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '--published') options.published = true;
    else if (flag === '--offline') options.offline = true;
    else if (valueFlags.has(flag)) {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) throw new Error(`${flag} requires a value`);
      options[valueFlags.get(flag)] = flag === '--windows-bundles' ? value.split(',') : value;
      index += 1;
    } else {
      throw new Error(`Unknown argument ${flag}`);
    }
  }
  if (!options.tag || !TAG_PATTERN.test(options.tag)) throw new Error('--tag must look like v1.2.3 or v1.2.3-1');
  if (options.previousTag && !TAG_PATTERN.test(options.previousTag)) throw new Error('--previous-tag must look like v1.2.3');
  if (options.offline && !options.dir) throw new Error('--offline requires --dir');
  // Both read the GitHub release, which an offline run never opens, so accepting them would pass without checking.
  if (options.offline && (options.commit || options.published)) {
    throw new Error('--offline cannot check --commit or --published; both read the GitHub release');
  }
  if (!options.windowsBundles.every((bundle) => bundle === 'msi' || bundle === 'nsis')) {
    throw new Error('--windows-bundles must list msi and/or nsis');
  }
  options.repo = options.repo || process.env.GITHUB_REPOSITORY || 'joelst/flint';
  options.version = options.tag.slice(1);
  return options;
}

function gh(args) {
  const result = spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`gh ${args.slice(0, 2).join(' ')} failed: ${(result.stderr || '').trim()}`);
  return result.stdout;
}

function findRelease(repo, tag) {
  const lines = gh(['api', `repos/${repo}/releases`, '--paginate', '--jq', `.[] | select(.tag_name == "${tag}")`])
    .split('\n').filter(Boolean);
  if (lines.length === 0) throw new Error(`no release with tag ${tag} (draft releases need a token with write access)`);
  if (lines.length > 1) throw new Error(`${lines.length} releases share tag ${tag}`);
  return JSON.parse(lines[0]);
}

function downloadAsset(repo, asset, destination, run = spawnSync) {
  // Opening an existing file for writing truncates it where it is, and a hard link shares that file with every other
  // name it has. Removing the name first and creating the file exclusively never opens what was there.
  fs.rmSync(destination, { force: true });
  const fd = fs.openSync(destination, 'wx');
  try {
    const result = run('gh', ['api', '-H', 'Accept: application/octet-stream', `repos/${repo}/releases/assets/${asset.id}`], {
      stdio: ['ignore', fd, 'pipe'],
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`downloading ${asset.name} failed: ${String(result.stderr || '').trim()}`);
  } finally {
    fs.closeSync(fd);
  }
}

function readTauriConfig(contents) {
  const config = JSON.parse(contents);
  return { pubkey: config.plugins?.updater?.pubkey, endpoints: config.plugins?.updater?.endpoints || [] };
}

function readTaggedConfig(tag, cwd) {
  return execFileSync('git', ['show', `${tag}:src-tauri/tauri.conf.json`], {
    cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
  });
}

/**
 * The commit a tag points at, following annotated tag objects to the commit underneath, or null when
 * there is no such tag. Only a 404 on the first lookup means that; any other failure is thrown, and
 * so is a 404 on the tag object behind an annotated tag, which would be a broken ref.
 */
function resolveTagCommit(repo, tag, run = gh) {
  let object;
  try {
    object = JSON.parse(run(['api', `repos/${repo}/git/ref/tags/${tag}`, '--jq', '.object']));
  } catch (error) {
    if (/\(HTTP 404\)/.test(error.message)) return null;
    throw error;
  }
  for (let depth = 0; object.type === 'tag' && depth < 5; depth += 1) {
    object = JSON.parse(run(['api', `repos/${repo}/git/tags/${object.sha}`, '--jq', '.object']));
  }
  if (object.type !== 'commit') throw new Error(`tag ${tag} does not point at a commit`);
  return object.sha;
}

const githubAccess = { findRelease, downloadAsset, resolveTagCommit };

// The updater matches a signature's key id and verifies with the Ed25519 key. The untrusted comment in front of them
// is neither, so two key files that differ only there are one key. A key that does not parse is not the current one.
function isSameUpdaterKey(previousPubkey, publicKey) {
  try {
    const previous = assets.parsePublicKey(previousPubkey);
    return previous.keyId.equals(publicKey.keyId) && previous.key.equals(publicKey.key);
  } catch {
    return false;
  }
}

function verifyRelease(options, log = console, { configRoot = options.configRoot || root, readPreviousConfig = readTaggedConfig, github = githubAccess } = {}) {
  const results = [];
  const pass = (message) => { log.log(`✓ ${message}`); };
  const fail = (message) => { log.error(`✗ ${message}`); results.push(message); };
  const warn = (message) => { log.log(`! ${message}`); };

  const normalized = normalizeVersion(options.version);
  const inputError = isStrictSemver(normalized) ? validateReleaseInputs(normalized, options.channel) : 'invalid version';
  if (inputError) {
    fail(inputError);
    return results;
  }

  const configuration = readTauriConfig(fs.readFileSync(path.join(configRoot, 'src-tauri', 'tauri.conf.json'), 'utf8'));
  let publicKey;
  try {
    publicKey = assets.parsePublicKey(configuration.pubkey);
    pass(`updater key ${assets.formatKeyId(publicKey.keyId)} parsed from tauri.conf.json`);
  } catch (error) {
    fail(error.message);
    return results;
  }
  if (configuration.endpoints.length !== 1 || !isCanonicalUpdaterEndpoint(configuration.endpoints[0])) {
    fail(`updater endpoint must be exactly ${CANONICAL_UPDATER_ENDPOINT}`);
  } else {
    pass('updater endpoint is the canonical latest.json URL');
  }

  if (options.previousTag) {
    try {
      const previous = readTauriConfig(readPreviousConfig(options.previousTag, configRoot));
      if (isSameUpdaterKey(previous.pubkey, publicKey)) pass(`updater key unchanged since ${options.previousTag}, so installed apps can verify this update`);
      else fail(`updater key differs from ${options.previousTag}; apps installed from it cannot verify this release`);
      if (options.channel === 'stable') {
        if (assets.compareVersions(normalized, options.previousTag.slice(1)) > 0) pass(`${normalized} is newer than ${options.previousTag}`);
        else fail(`${normalized} is not newer than ${options.previousTag}, so the updater would never offer it`);
      }
    } catch (error) {
      fail(`could not read ${options.previousTag}: ${error.message}`);
    }
  }

  const workDirectory = options.dir ? path.resolve(options.dir) : fs.mkdtempSync(path.join(os.tmpdir(), 'flint-release-'));
  fs.mkdirSync(workDirectory, { recursive: true });
  try {
    let listing;
    if (options.offline) {
      listing = fs.readdirSync(workDirectory).map((name) => {
        const stat = fs.lstatSync(path.join(workDirectory, name));
        return { name, size: stat.size, regular: stat.isFile() };
      });
      // Online, the release record rejects an empty asset. A local directory has no record, and the DMG
      // carries no signature that would fail on an empty file, so the files are checked here.
      for (const asset of listing) {
        if (!asset.regular) fail(`${asset.name} is not a regular file`);
        else if (asset.size === 0) fail(`${asset.name} is empty`);
      }
      // Reading a FIFO or a device can block for good, and a symlink would be read as whatever it points at, so
      // while any entry is not a regular file nothing else in the directory is opened.
      if (listing.some((asset) => !asset.regular)) return results;
    } else {
      const release = github.findRelease(options.repo, options.tag);
      listing = release.assets;
      const expectedNames = assets.expectedAssets(normalized, { windowsBundles: options.windowsBundles }).all;
      // Whatever is already under a name a release can hold may be read after the download, even when this release
      // lacks it: a symlink would be read through and a FIFO would block, so only nothing or a regular file may be
      // there. The download replaces that file by name instead of writing into it.
      const blocked = expectedNames.filter((name) => {
        const entry = fs.lstatSync(path.join(workDirectory, name), { throwIfNoEntry: false });
        return entry && !entry.isFile();
      });
      for (const name of blocked) fail(`${name} already exists in ${workDirectory} and is not a regular file`);
      if (blocked.length > 0) return results;
      // Only the files this release is meant to contain are downloaded, so an asset name taken from the
      // release is never used as a path; anything else is reported by the inventory check below.
      const actualDigests = {};
      const actualSizes = {};
      for (const asset of listing) {
        if (!expectedNames.includes(asset.name)) continue;
        const destination = path.join(workDirectory, asset.name);
        github.downloadAsset(options.repo, asset, destination);
        actualDigests[asset.name] = `sha256:${assets.hashFile(destination, 'sha256').toString('hex')}`;
        actualSizes[asset.name] = fs.statSync(destination).size;
      }
      // Once published, the tag is what decides the commit: GitHub may then report a branch name in
      // target_commitish, as it does for v0.10.0.
      const record = assets.checkReleaseRecord(release, {
        version: normalized,
        channel: options.channel,
        published: options.published,
        commit: options.published ? undefined : options.commit,
        actualDigests,
        actualSizes,
      });
      const compared = listing.filter((asset) => asset.digest && actualDigests[asset.name] !== undefined).length;
      if (record.problems.length === 0) pass(`release ${options.tag} record is consistent: ${options.published ? 'published' : 'draft'}, prerelease=${release.prerelease}, ${compared} of ${listing.length} assets match their upload digests`);
      for (const problem of record.problems) fail(problem);
      for (const warning of record.warnings) warn(warning);
      // Publishing keeps a tag that already exists, whatever a draft's target_commitish says, so an existing
      // tag is checked for a draft too. A draft with no tag yet gets one created at its target, which the
      // record check above compared with the built commit.
      if (options.commit) {
        try {
          const tagCommit = github.resolveTagCommit(options.repo, options.tag);
          if (tagCommit === null) {
            if (options.published) fail(`tag ${options.tag} does not exist, but the release is published`);
            else pass(`tag ${options.tag} does not exist yet; publishing creates it at the target of the draft`);
          } else if (tagCommit === options.commit) {
            pass(`tag ${options.tag} points at the built commit ${options.commit}`);
          } else if (options.published) {
            fail(`tag ${options.tag} points at ${tagCommit} but ${options.commit} was built`);
          } else {
            fail(`tag ${options.tag} already points at ${tagCommit} but ${options.commit} was built; publishing the draft would keep that tag`);
          }
        } catch (error) {
          fail(`could not resolve tag ${options.tag}: ${error.message}`);
        }
      }
    }

    const names = listing.map((asset) => asset.name);
    const inventory = assets.checkAssetInventory(names, normalized, { windowsBundles: options.windowsBundles });
    if (inventory.length === 0) pass(`asset inventory is exactly the ${names.length} expected files`);
    for (const problem of inventory) fail(problem);

    const expected = assets.expectedAssets(normalized, { windowsBundles: options.windowsBundles });
    const signatureTexts = {};
    for (const name of expected.updater) {
      const signaturePath = path.join(workDirectory, `${name}.sig`);
      if (fs.existsSync(signaturePath)) signatureTexts[name] = fs.readFileSync(signaturePath, 'utf8');
    }
    const manifestPath = path.join(workDirectory, 'latest.json');
    if (!fs.existsSync(manifestPath)) {
      fail('latest.json was not downloaded');
      return results;
    }
    let manifest;
    try {
      manifest = assets.parseUpdaterManifest(fs.readFileSync(manifestPath));
    } catch (error) {
      fail(error.name === 'SyntaxError' ? `latest.json is not valid JSON: ${error.message}` : error.message);
      return results;
    }
    const manifestProblems = assets.checkUpdaterManifest(manifest, {
      repo: options.repo, tag: options.tag, version: normalized, updaterAssets: expected.updater, signatureTexts,
    });
    if (manifestProblems.length === 0) pass(`latest.json describes ${normalized} for ${Object.keys(manifest.platforms).join(', ')}`);
    for (const problem of manifestProblems) fail(`latest.json: ${problem}`);

    for (const name of expected.updater) {
      const filePath = path.join(workDirectory, name);
      if (!fs.existsSync(filePath) || signatureTexts[name] === undefined) continue;
      try {
        const problems = assets.verifySignedFile(publicKey, assets.parseSignature(signatureTexts[name]), filePath);
        if (problems.length === 0) pass(`${name} verifies against the updater key`);
        for (const problem of problems) fail(`${name}: ${problem}`);
      } catch (error) {
        fail(`${name}: ${error.message}`);
      }
    }
  } finally {
    if (!options.dir) fs.rmSync(workDirectory, { recursive: true, force: true });
  }
  return results;
}

if (require.main === module) {
  let options;
  try {
    options = parseArguments(process.argv.slice(2));
  } catch (error) {
    console.error(`${error.message}\nSee the usage comment at the top of scripts/verify-release-assets.cjs.`);
    process.exit(2);
  }
  let failures;
  try {
    failures = verifyRelease(options);
  } catch (error) {
    console.error(`✗ ${error.message}`);
    process.exit(1);
  }
  if (failures.length > 0) {
    console.error(`\n${failures.length} problem(s) found in release ${options.tag}.`);
    process.exit(1);
  }
  console.log(`\nRelease ${options.tag} verified.`);
}

module.exports = { downloadAsset, parseArguments, resolveTagCommit, verifyRelease };
