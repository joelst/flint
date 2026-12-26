'use strict';

/**
 * Pure readers and writers for every file that records the app version, shared by the sync script
 * and the release verifier so they cannot disagree about where a version lives.
 *
 * `cargo --locked` fails when Cargo.lock names a different version than Cargo.toml, so both lock
 * files are part of the set. Nothing here touches the filesystem.
 */

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// TOML lets a table header be indented, pad its brackets and carry a trailing comment, and `[[x]]`
// opens an array of tables; all of them end the [package] body.
const PACKAGE_HEADER = /^[ \t]*\[[ \t]*package[ \t]*\][ \t]*(?:#[^\r\n]*)?$/m;
const TABLE_HEADER = /^[ \t]*\[\[?[^\]\r\n]+\]\]?[ \t]*(?:#[^\r\n]*)?$/m;

/** Offsets of the body of the [package] table: after its header, up to the next table header. */
function cargoPackageBody(text) {
  const header = PACKAGE_HEADER.exec(text);
  if (!header) return null;
  const start = header.index + header[0].length;
  const next = text.slice(start).search(TABLE_HEADER);
  return { start, end: next === -1 ? text.length : start + next };
}

/** @returns {{ name: string | null, version: string | null } | null} */
function readCargoPackage(text) {
  const bounds = cargoPackageBody(text);
  if (!bounds) return null;
  const body = text.slice(bounds.start, bounds.end);
  const name = /^[ \t]*name[ \t]*=[ \t]*(["'])([^"'\r\n]+)\1/m.exec(body);
  const version = /^[ \t]*version[ \t]*=[ \t]*(["'])([^"'\r\n]+)\1/m.exec(body);
  return { name: name ? name[2] : null, version: version ? version[2] : null };
}

/** Only the [package] version changes; a dependency's `version = "..."` is never touched. */
function setCargoPackageVersion(text, version) {
  const bounds = cargoPackageBody(text);
  if (!bounds) return null;
  const body = text.slice(bounds.start, bounds.end);
  const pattern = /^([ \t]*version[ \t]*=[ \t]*)(["'])[^"'\r\n]*\2/m;
  if (!pattern.test(body)) return null;
  const updated = body.replace(pattern, (_match, prefix, quote) => `${prefix}${quote}${version}${quote}`);
  return text.slice(0, bounds.start) + updated + text.slice(bounds.end);
}

/** The app is a path package, so its lock entry has no `source` line; a registry crate of the same name does. */
function cargoLockEntry(name) {
  return new RegExp(
    `(^\\[\\[package\\]\\]\\r?\\nname = "${escapeRegExp(name)}"\\r?\\nversion = ")([^"\\r\\n]*)(")(?!\\r?\\nsource = )`,
    'm',
  );
}

/** @returns {string | null} */
function readCargoLockVersion(text, name) {
  const match = cargoLockEntry(name).exec(text);
  return match ? match[2] : null;
}

/** @returns {string | null} The new text, or null when Cargo.lock has no entry for the app. */
function setCargoLockVersion(text, name, version) {
  const pattern = cargoLockEntry(name);
  if (!pattern.test(text)) return null;
  return text.replace(pattern, (_match, before, _old, after) => `${before}${version}${after}`);
}

/** @returns {{ root: string | null, workspace: string | null }} */
function readPackageLockVersions(lock) {
  const root = lock && typeof lock.version === 'string' ? lock.version : null;
  const entry = lock && lock.packages ? lock.packages[''] : null;
  const workspace = entry && typeof entry.version === 'string' ? entry.version : null;
  return { root, workspace };
}

/** Sets the top-level version and the `packages[""]` version when one is recorded, the two places npm keeps the app's own. */
function setPackageLockVersions(lock, version) {
  const next = { ...lock, version };
  const entry = lock.packages ? lock.packages[''] : null;
  if (entry && typeof entry.version === 'string') {
    next.packages = { ...lock.packages, '': { ...entry, version } };
  }
  return next;
}

/** Serializes like npm (two spaces, trailing newline) and keeps the file's existing line endings. */
function formatJson(data, originalText) {
  const eol = originalText.includes('\r\n') ? '\r\n' : '\n';
  const text = JSON.stringify(data, null, 2);
  return (eol === '\n' ? text : text.replace(/\n/g, eol)) + eol;
}

module.exports = {
  formatJson,
  readCargoLockVersion,
  readCargoPackage,
  readPackageLockVersions,
  setCargoLockVersion,
  setCargoPackageVersion,
  setPackageLockVersions,
};
