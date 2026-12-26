'use strict';

/**
 * Pure checks for a Flint release's updater artifacts: the minisign signatures the
 * Tauri updater verifies, the `latest.json` manifest and the asset inventory. No
 * network or `gh` access lives here; scripts/verify-release-assets.cjs fetches the
 * release and calls these.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const TRUSTED_COMMENT_PREFIX = 'trusted comment: ';
const ALGORITHM_PLAIN = 'Ed';
const ALGORITHM_PREHASHED = 'ED';
const MAC_UPDATER_ASSET = 'Flint_aarch64.app.tar.gz';
// tauri-action renames the macOS updater archive when it uploads it, but the minisign
// trusted comment keeps the name the bundler signed.
const SIGNED_FILE_NAMES = { [MAC_UPDATER_ASSET]: 'Flint.app.tar.gz' };

// Buffer.from(..., 'base64') skips characters it does not know, so a signature with junk in it would still
// decode. The app's decoder is strict; accept only text that re-encodes to itself.
function decodeBase64(text, what) {
  const bytes = Buffer.from(text, 'base64');
  if (bytes.toString('base64') !== text) throw new Error(`${what} is not valid base64`);
  return bytes;
}

// Tauri decodes the minisign key and signature text with std::str::from_utf8 and the manifest with serde_json::from_slice,
// both of which reject the malformed UTF-8 that Buffer#toString('utf8') silently turns into U+FFFD. ignoreBOM keeps a
// leading byte-order mark in the text, as toString does, so it still fails the header or JSON check that follows.
function decodeUtf8(bytes, what) {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error(`${what} is not valid UTF-8`);
  }
}

// The updater decodes the configured public key with a strict base64 decoder and no trimming, so a key with a stray
// space or line break in tauri.conf.json stops every update; by default the text is decoded exactly as given. A .sig
// file read from disk may be padded with whitespace, which is harmless because the updater never reads that file, so
// parseSignature trims it; the manifest's own copy, which the updater does read, must equal the trimmed file.
function decodeMinisignFile(encoded, what, { trim = false } = {}) {
  if (typeof encoded !== 'string' || encoded.trim() === '') throw new Error(`${what} is empty`);
  const lines = decodeUtf8(decodeBase64(trim ? encoded.trim() : encoded, what), what).split(/\r?\n/);
  if (!lines[0].startsWith('untrusted comment:')) throw new Error(`${what} is not a minisign file`);
  return lines;
}

function parsePublicKey(encoded) {
  const lines = decodeMinisignFile(encoded, 'updater public key');
  const bytes = decodeBase64(lines[1] || '', 'updater public key');
  if (bytes.length !== 42 || bytes.subarray(0, 2).toString('latin1') !== ALGORITHM_PLAIN) {
    throw new Error('updater public key is not an Ed25519 minisign key');
  }
  return { keyId: bytes.subarray(2, 10), key: bytes.subarray(10) };
}

function parseSignature(encoded) {
  const lines = decodeMinisignFile(encoded, 'signature', { trim: true });
  const bytes = decodeBase64(lines[1] || '', 'signature');
  const algorithm = bytes.subarray(0, 2).toString('latin1');
  if (bytes.length !== 74 || (algorithm !== ALGORITHM_PLAIN && algorithm !== ALGORITHM_PREHASHED)) {
    throw new Error('signature is not a minisign Ed25519 signature');
  }
  const comment = lines[2] || '';
  if (!comment.startsWith(TRUSTED_COMMENT_PREFIX)) throw new Error('signature has no trusted comment');
  const globalSignature = decodeBase64(lines[3] || '', 'signature');
  if (globalSignature.length !== 64) throw new Error('signature has no global signature');
  return {
    algorithm,
    keyId: bytes.subarray(2, 10),
    signature: bytes.subarray(10),
    trustedComment: comment.slice(TRUSTED_COMMENT_PREFIX.length),
    globalSignature,
  };
}

// The updater takes the first version field of the trusted comment (find_map over the tab-separated fields), so the
// first of a repeated field is the one that counts.
function trustedCommentFields(comment) {
  const fields = {};
  for (const part of String(comment).split('\t')) {
    const colon = part.indexOf(':');
    if (colon <= 0) continue;
    const key = part.slice(0, colon);
    if (!Object.hasOwn(fields, key)) fields[key] = part.slice(colon + 1);
  }
  return fields;
}

// minisign prints key ids little-endian.
function formatKeyId(keyId) {
  return Buffer.from(keyId).reverse().toString('hex').toUpperCase();
}

function hashFile(filePath, algorithm) {
  const hash = crypto.createHash(algorithm);
  const fd = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.allocUnsafe(1 << 20);
    for (;;) {
      const read = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (read === 0) break;
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest();
}

// Returns the list of problems; empty means the file and its trusted comment verify.
function verifySignedFile(publicKey, signature, filePath) {
  if (!signature.keyId.equals(publicKey.keyId)) {
    return [`signed with key ${formatKeyId(signature.keyId)}, not the updater key ${formatKeyId(publicKey.keyId)}`];
  }
  const key = crypto.createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, publicKey.key]),
    format: 'der',
    type: 'spki',
  });
  const message = signature.algorithm === ALGORITHM_PREHASHED
    ? hashFile(filePath, 'blake2b512')
    : fs.readFileSync(filePath);
  const problems = [];
  if (!crypto.verify(null, message, key, signature.signature)) problems.push('the file does not match its signature');
  const trusted = Buffer.concat([signature.signature, Buffer.from(signature.trustedComment, 'utf8')]);
  if (!crypto.verify(null, trusted, key, signature.globalSignature)) {
    problems.push('the trusted comment does not match its signature');
  }
  return problems;
}

function expectedAssets(version, { windowsBundles = ['msi', 'nsis'] } = {}) {
  const updater = [];
  const other = ['latest.json', `Flint_${version}_aarch64.dmg`];
  if (windowsBundles.includes('msi')) updater.push(`Flint_${version}_x64_en-US.msi`);
  if (windowsBundles.includes('nsis')) updater.push(`Flint_${version}_x64-setup.exe`);
  updater.push(MAC_UPDATER_ASSET);
  return { updater, all: [...other, ...updater, ...updater.map((name) => `${name}.sig`)] };
}

function checkAssetInventory(assetNames, version, options) {
  const expected = expectedAssets(version, options).all;
  const actual = new Set(assetNames);
  const problems = [];
  for (const name of expected) {
    if (!actual.has(name)) problems.push(`missing asset ${name}`);
  }
  for (const name of assetNames) {
    if (!expected.includes(name)) problems.push(`unexpected asset ${name}`);
  }
  if (actual.size !== assetNames.length) problems.push('duplicate asset names');
  return problems;
}

/**
 * Problems with the release record itself: draft or published state, the prerelease flag, the
 * commit it will tag, and the state, size and digest of every uploaded asset. `actualDigests`
 * maps an asset name to the `sha256:<hex>` of the bytes that were downloaded for it, and
 * `actualSizes` to how many bytes that was. A draft asset with no upload digest is a problem
 * because nothing can be compared; a published release may predate upload digests, so there it
 * is only a warning, and the size is then the one thing a short download can be caught by.
 */
function checkReleaseRecord(release, { version, channel, published, commit, actualDigests = {}, actualSizes = {} }) {
  const problems = [];
  const warnings = [];
  const state = (draft) => (draft ? 'a draft' : 'published');
  if (release.draft === published) problems.push(`release is ${state(release.draft)}; expected ${state(!published)}`);
  const expectedPrerelease = channel === 'evaluation' || String(version).includes('-');
  if (release.prerelease !== expectedPrerelease) {
    problems.push(`prerelease flag is ${release.prerelease}; ${channel} version ${version} needs ${expectedPrerelease}`);
  }
  if (commit && release.target_commitish !== commit) {
    problems.push(`release targets ${release.target_commitish} but ${commit} was built; publishing would tag the wrong commit`);
  }
  for (const asset of release.assets || []) {
    if (asset.state !== 'uploaded') problems.push(`${asset.name} is ${asset.state}, not uploaded`);
    else if (!asset.size) problems.push(`${asset.name} is empty`);
    if (!asset.digest) {
      if (published) warnings.push(`${asset.name} has no upload digest`);
      else problems.push(`${asset.name} has no upload digest, so the download cannot be compared with the upload`);
    } else if (actualDigests[asset.name] !== undefined && actualDigests[asset.name] !== asset.digest) {
      problems.push(`${asset.name} digest ${actualDigests[asset.name]} differs from the uploaded ${asset.digest}`);
    }
    if (asset.size && actualSizes[asset.name] !== undefined && actualSizes[asset.name] !== asset.size) {
      problems.push(`${asset.name} downloaded ${actualSizes[asset.name]} bytes but the release lists ${asset.size}`);
    }
  }
  return { problems, warnings };
}

// Tauri reads pub_date as an RFC 3339 date-time and rejects the whole manifest otherwise, which would stop every
// installed app from updating. Date.parse is far looser (a date alone, no time zone, 2026-02-31, "1"), so the
// shape is spelled out. Only the upper-case T and Z that toISOString writes are accepted, and no second 60.
function isRfc3339Timestamp(value) {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-](\d{2}):(\d{2}))$/.exec(value);
  if (!match) return false;
  const [year, month, day, hour, minute, second, offsetHour, offsetMinute] = match.slice(1).map((part) => Number(part ?? 0));
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return day >= 1 && day <= daysInMonth && hour <= 23 && minute <= 59 && second <= 59 && offsetHour <= 23 && offsetMinute <= 59;
}

// Tauri parses the top-level url with the url crate, which needs an absolute URL; a path or free text is rejected.
function isAbsoluteUrl(value) {
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

// serde_json reads every string token and rejects a lone surrogate escape such as \ud800 in any of them, a key included. That
// holds for a value or a key that a repeated key later overwrites, which JSON.parse has already dropped from its result,
// so the check runs over the text's own string tokens and not over the parsed value. The text has parsed, so a quote
// outside a string never occurs and a token ends at the first quote that no backslash escapes. Malformed bytes are refused
// before this runs, so a lone surrogate in a token can only have come from an escape.
function hasLoneSurrogate(text) {
  let start = -1;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (start < 0) {
      if (char === '"') start = i;
    } else if (char === '\\') {
      i += 1;
    } else if (char === '"') {
      if (!JSON.parse(text.slice(start, i + 1)).isWellFormed()) return true;
      start = -1;
    }
  }
  return false;
}

// Reads the bytes of a downloaded latest.json the way the updater's response.json() does.
function parseUpdaterManifest(bytes) {
  const text = decodeUtf8(bytes, 'latest.json');
  const manifest = JSON.parse(text);
  if (hasLoneSurrogate(text)) {
    throw new Error('latest.json has a lone surrogate escape in a string or key; Tauri rejects the whole manifest');
  }
  return manifest;
}

function platformsFor(updaterAssets) {
  const required = {};
  for (const name of updaterAssets) {
    if (name.endsWith('.msi')) required['windows-x86_64-msi'] = [name];
    else if (name.endsWith('-setup.exe')) required['windows-x86_64-nsis'] = [name];
    else if (name === MAC_UPDATER_ASSET) {
      required['darwin-aarch64'] = [name];
      required['darwin-aarch64-app'] = [name];
    }
  }
  const windows = updaterAssets.filter((name) => name.endsWith('.msi') || name.endsWith('-setup.exe'));
  if (windows.length) required['windows-x86_64'] = windows;
  return required;
}

/**
 * Checks `latest.json` against the release: version (with no `name` key beside it, which Tauri reads as the same
 * field twice), publication date, the types Tauri reads for the optional notes, url and signature fields, platform
 * keys, that every url is this release's download url for an updater asset, and that each embedded signature is
 * exactly the published `.sig` file for that asset and names the same file and version in its signed trusted comment.
 */
function checkUpdaterManifest(manifest, { repo, tag, version, updaterAssets, signatureTexts }) {
  const problems = [];
  if (!manifest || typeof manifest !== 'object') return ['latest.json is not a JSON object'];
  if (manifest.version !== version) problems.push(`latest.json version is ${manifest.version}; expected ${version}`);
  // Tauri parses the body into a serde_json::Value first, so a key repeated in the text collapses the way JSON.parse
  // does, and then maps it onto a struct where `name` is an alias of `version`: both keys together are a duplicate field.
  if (Object.hasOwn(manifest, 'version') && Object.hasOwn(manifest, 'name')) {
    problems.push('latest.json has both version and name; Tauri reads them as one field and rejects the duplicate');
  }
  if (!isRfc3339Timestamp(manifest.pub_date)) {
    problems.push('latest.json pub_date is missing or not an RFC 3339 timestamp with a time zone');
  }
  // Tauri reads these optional fields as a string (url as a URL) and rejects the whole manifest when one is present
  // with any other type, even though each platform carries its own url and signature.
  for (const field of ['notes', 'url', 'signature']) {
    const value = manifest[field];
    if (value === undefined || value === null) continue;
    const isUrlField = field === 'url';
    if (typeof value !== 'string' || (isUrlField && !isAbsoluteUrl(value))) {
      problems.push(`latest.json ${field} is not ${isUrlField ? 'a URL' : 'a string'}; Tauri rejects the whole manifest`);
    }
  }
  const platforms = manifest.platforms && typeof manifest.platforms === 'object' ? manifest.platforms : {};
  const required = platformsFor(updaterAssets);
  for (const platform of Object.keys(required)) {
    if (!platforms[platform]) problems.push(`latest.json has no ${platform} entry`);
  }
  // Own keys only: a platform named __proto__, constructor or toString must be reported, not looked up.
  for (const platform of Object.keys(platforms)) {
    if (!Object.hasOwn(required, platform)) problems.push(`latest.json has unexpected platform ${platform}`);
  }
  const urlPrefix = `https://github.com/${repo}/releases/download/${tag}/`;
  for (const [platform, entry] of Object.entries(platforms)) {
    if (!Object.hasOwn(required, platform)) continue;
    const prefix = `${platform}:`;
    const url = entry && typeof entry.url === 'string' ? entry.url : '';
    if (!url.startsWith(urlPrefix)) {
      problems.push(`${prefix} url ${url || '(missing)'} is not a download url of ${tag}`);
      continue;
    }
    let asset;
    try {
      asset = decodeURIComponent(url.slice(urlPrefix.length));
    } catch {
      problems.push(`${prefix} url is not valid`);
      continue;
    }
    if (!required[platform].includes(asset)) {
      problems.push(`${prefix} url names ${asset}, which does not belong to that platform`);
      continue;
    }
    const published = signatureTexts[asset];
    if (typeof published !== 'string') {
      problems.push(`${prefix} ${asset}.sig was not published`);
      continue;
    }
    if (entry.signature !== published.trim()) {
      problems.push(`${prefix} signature differs from the published ${asset}.sig`);
      continue;
    }
    try {
      const fields = trustedCommentFields(parseSignature(entry.signature).trustedComment);
      const signedName = SIGNED_FILE_NAMES[asset] || asset;
      if (fields.file !== signedName) problems.push(`${prefix} signed file name is ${fields.file}; expected ${signedName}`);
      if (fields.version !== version) problems.push(`${prefix} signed version is ${fields.version}; expected ${version}`);
    } catch (error) {
      problems.push(`${prefix} ${error.message}`);
    }
  }
  return problems;
}

function parseCore(version) {
  const match = String(version).match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/);
  if (!match) return null;
  return { core: [Number(match[1]), Number(match[2]), Number(match[3])], pre: match[4] ? match[4].split('.') : [] };
}

// Semver precedence: negative when a is older than b.
function compareVersions(a, b) {
  const left = parseCore(a);
  const right = parseCore(b);
  if (!left || !right) throw new Error(`cannot compare ${a} and ${b}`);
  for (let index = 0; index < 3; index += 1) {
    if (left.core[index] !== right.core[index]) return left.core[index] < right.core[index] ? -1 : 1;
  }
  if (!left.pre.length || !right.pre.length) return left.pre.length === right.pre.length ? 0 : left.pre.length ? -1 : 1;
  for (let index = 0; index < Math.max(left.pre.length, right.pre.length); index += 1) {
    const x = left.pre[index];
    const y = right.pre[index];
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    if (x === y) continue;
    const xNumeric = /^\d+$/.test(x);
    const yNumeric = /^\d+$/.test(y);
    if (xNumeric && yNumeric) return Number(x) < Number(y) ? -1 : 1;
    if (xNumeric !== yNumeric) return xNumeric ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

module.exports = {
  checkAssetInventory,
  checkReleaseRecord,
  checkUpdaterManifest,
  compareVersions,
  expectedAssets,
  formatKeyId,
  hashFile,
  parsePublicKey,
  parseSignature,
  parseUpdaterManifest,
  trustedCommentFields,
  verifySignedFile,
};
