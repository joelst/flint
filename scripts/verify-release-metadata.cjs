#!/usr/bin/env node
/**
 * Verify the version and release-channel metadata before a Flint handoff.
 *
 * Usage:
 *   node scripts/verify-release-metadata.cjs 0.7.0
 */

'use strict';

const fs = require('fs');
const path = require('path');
const {
  CANONICAL_UPDATER_ENDPOINT,
  isCanonicalUpdaterEndpoint,
  isStrictSemver,
  normalizeVersion,
  validateReleaseInputs,
} = require('./release-metadata.cjs');
const {
  readCargoLockVersion,
  readCargoPackage,
  readPackageLockVersions,
} = require('./version-files.cjs');

const root = path.resolve(__dirname, '..');
function readText(rootPath, relativePath) {
  return fs.readFileSync(path.join(rootPath, relativePath), 'utf8');
}

function readJson(rootPath, relativePath) {
  return JSON.parse(readText(rootPath, relativePath));
}

/** The app's own versions from Cargo.toml and from the entry Cargo.lock records for it. */
function readCargoVersions(rootPath) {
  const cargoPackage = readCargoPackage(readText(rootPath, 'src-tauri/Cargo.toml'));
  if (!cargoPackage || !cargoPackage.name || !cargoPackage.version) {
    throw new Error('Could not find the Cargo package version');
  }
  const lockVersion = readCargoLockVersion(readText(rootPath, 'src-tauri/Cargo.lock'), cargoPackage.name);
  if (lockVersion === null) throw new Error(`Could not find the ${cargoPackage.name} package in Cargo.lock`);
  return { cargo: cargoPackage.version, cargoLock: lockVersion };
}

function verifyReleaseMetadata(rootPath, rawExpected, channel, log = console) {
  const expected = normalizeVersion(rawExpected);
  const inputError = validateReleaseInputs(expected, channel);
  if (inputError) {
    log.error(`✗ ${inputError}`);
    return false;
  }

  let tauriConfig;
  let cargoVersions;
  let packageVersion;
  let packageLockVersions;
  try {
    tauriConfig = readJson(rootPath, 'src-tauri/tauri.conf.json');
    packageVersion = readJson(rootPath, 'package.json').version;
    cargoVersions = readCargoVersions(rootPath);
    packageLockVersions = readPackageLockVersions(readJson(rootPath, 'package-lock.json'));
  } catch (error) {
    log.error(`✗ could not read release metadata: ${error.message}`);
    return false;
  }
  // Cargo.lock is checked because `cargo --locked` fails when it names another version than Cargo.toml.
  const actual = {
    package: packageVersion,
    tauri: tauriConfig.version,
    cargo: cargoVersions.cargo,
    'cargo lock': cargoVersions.cargoLock,
    'package lock': packageLockVersions.root,
  };
  // Only a version the lock file records can disagree; older lock formats do not record one for the app.
  if (packageLockVersions.workspace !== null) {
    actual['package lock root package'] = packageLockVersions.workspace;
  }
  let failed = false;
  for (const [source, version] of Object.entries(actual)) {
    if (version !== expected) {
      log.error(`✗ ${source} version is ${version}; expected ${expected}`);
      failed = true;
    } else {
      log.log(`✓ ${source} version ${version}`);
    }
  }

  const updaterEndpoints = tauriConfig.plugins?.updater?.endpoints || [];
  if (updaterEndpoints.length !== 1 || !isCanonicalUpdaterEndpoint(updaterEndpoints[0])) {
    log.error(`✗ updater configuration must use exactly the canonical endpoint: ${CANONICAL_UPDATER_ENDPOINT}`);
    failed = true;
  } else {
    log.log(
      channel === 'evaluation'
        ? `✓ exact application updater endpoint remains configured; publication channel is evaluation: ${updaterEndpoints[0]}`
        : `✓ exact updater endpoint configured for stable release: ${updaterEndpoints[0]}`,
    );
  }

  if (!failed) log.log(`Release metadata verified for ${expected}.`);
  return !failed;
}

if (require.main === module) {
  const rawExpected = process.argv[2] || process.env.FLINT_RELEASE_VERSION;
  const channelArgument = process.argv.find((arg) => arg.startsWith('--channel='));
  const channel = channelArgument ? channelArgument.slice('--channel='.length) : 'stable';
  if (!rawExpected || !isStrictSemver(normalizeVersion(rawExpected)) || !['stable', 'evaluation'].includes(channel)) {
    console.error('Usage: node scripts/verify-release-metadata.cjs <version> [--channel=stable|evaluation]');
    process.exit(1);
  }
  process.exit(verifyReleaseMetadata(root, rawExpected, channel) ? 0 : 1);
}

module.exports = { verifyReleaseMetadata };
