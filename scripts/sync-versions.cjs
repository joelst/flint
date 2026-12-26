#!/usr/bin/env node
/**
 * Syncs the version from package.json (or an explicit argument) into every file that records it:
 *  - src-tauri/tauri.conf.json
 *  - src-tauri/Cargo.toml
 *  - src-tauri/Cargo.lock (the app's own entry: `cargo --locked` fails when it disagrees with Cargo.toml)
 *  - package-lock.json (the top-level and `packages[""]` versions)
 *
 * This is intended to be called after `changeset version` (or manually).
 * It is also used by the release workflow as a robust alternative to inline node -e.
 *
 * Every file is read and checked before any is written, so a malformed file leaves all of them as they were.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { isStrictSemver, normalizeVersion } = require('./release-metadata.cjs');
const {
  formatJson,
  readCargoPackage,
  readPackageLockVersions,
  setCargoLockVersion,
  setCargoPackageVersion,
  setPackageLockVersions,
} = require('./version-files.cjs');

const ROOT = path.resolve(__dirname, '..');

/**
 * @param {{ root?: string, explicitVersion?: string, log?: { log: (message: string) => void } }} [options]
 * @returns {{ version: string, changed: string[] }}
 */
function syncVersions({ root = ROOT, explicitVersion, log = console } = {}) {
  const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');
  const packageText = read('package.json');
  const version = normalizeVersion(explicitVersion || JSON.parse(packageText).version);
  if (!version || !isStrictSemver(version)) {
    throw new Error(`Invalid version: ${version}`);
  }

  const withVersion = (text) => {
    const data = JSON.parse(text);
    return data.version === version ? text : formatJson({ ...data, version }, text);
  };

  const steps = [];
  // An explicit version updates package.json first; without one it is the source of truth.
  if (explicitVersion) {
    steps.push({ relative: 'package.json', next: withVersion(packageText), current: packageText });
  }
  const tauriText = read('src-tauri/tauri.conf.json');
  steps.push({ relative: 'src-tauri/tauri.conf.json', current: tauriText, next: withVersion(tauriText) });

  const cargoText = read('src-tauri/Cargo.toml');
  const cargoPackage = readCargoPackage(cargoText);
  const cargoNext = setCargoPackageVersion(cargoText, version);
  if (!cargoPackage || !cargoPackage.name || cargoNext === null) {
    throw new Error('Could not locate the [package] name and version in src-tauri/Cargo.toml');
  }
  steps.push({ relative: 'src-tauri/Cargo.toml', current: cargoText, next: cargoNext });

  const lockText = read('src-tauri/Cargo.lock');
  const lockNext = setCargoLockVersion(lockText, cargoPackage.name, version);
  if (lockNext === null) {
    throw new Error(`Could not find the ${cargoPackage.name} package in src-tauri/Cargo.lock`);
  }
  steps.push({ relative: 'src-tauri/Cargo.lock', current: lockText, next: lockNext });

  const packageLockText = read('package-lock.json');
  const packageLock = JSON.parse(packageLockText);
  const recorded = readPackageLockVersions(packageLock);
  const packageLockNext = recorded.root === version && (recorded.workspace === null || recorded.workspace === version)
    ? packageLockText
    : formatJson(setPackageLockVersions(packageLock, version), packageLockText);
  steps.push({ relative: 'package-lock.json', current: packageLockText, next: packageLockNext });

  log.log(`Syncing version ${version} across the version files...`);
  const changed = [];
  for (const step of steps) {
    if (step.next === step.current) {
      log.log(`  ✓ ${step.relative} already matches`);
      continue;
    }
    fs.writeFileSync(path.join(root, step.relative), step.next);
    changed.push(step.relative);
    log.log(`  ✓ Updated ${step.relative}`);
  }
  log.log('Version sync complete.');
  return { version, changed };
}

/**
 * Command line entry: `node scripts/sync-versions.cjs [version]`. Without a version, package.json is
 * the source of truth (used by `npm run version`).
 * @returns {number} The process exit code.
 */
function main(argv, { root = ROOT, log = console } = {}) {
  try {
    syncVersions({ root, explicitVersion: argv[0], log });
    return 0;
  } catch (error) {
    log.error(error.message);
    return 1;
  }
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = { main, syncVersions };
