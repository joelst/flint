import { describe, expect, it } from 'vitest';
import {
  CANONICAL_UPDATER_ENDPOINT,
  isCanonicalUpdaterEndpoint,
  isStrictSemver,
  normalizeVersion,
  parseSemver,
  validateReleaseInputs,
} from './release-metadata.cjs';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyReleaseMetadata } from './verify-release-metadata.cjs';

/** Writes the files the checker reads; lock files follow their manifest unless a version is given. */
function writeReleaseFixture(root, versions, endpoints = [CANONICAL_UPDATER_ENDPOINT]) {
  const tauriDir = join(root, 'src-tauri');
  mkdirSync(tauriDir, { recursive: true });
  const npmLockVersion = versions.packageLock ?? versions.package;
  writeFileSync(join(root, 'package.json'), JSON.stringify({ version: versions.package }));
  writeFileSync(join(root, 'package-lock.json'), JSON.stringify({
    name: 'flint',
    version: npmLockVersion,
    packages: { '': { name: 'flint', version: versions.packageLockEntry ?? npmLockVersion } },
  }));
  writeFileSync(join(tauriDir, 'tauri.conf.json'), JSON.stringify({
    version: versions.tauri,
    plugins: { updater: { endpoints } },
  }));
  writeFileSync(join(tauriDir, 'Cargo.toml'), `[package]\nname = "flint"\nversion = "${versions.cargo}"\n`);
  writeFileSync(
    join(tauriDir, 'Cargo.lock'),
    `version = 4\n\n[[package]]\nname = "flint"\nversion = "${versions.cargoLock ?? versions.cargo}"\n`,
  );
}

describe('release metadata validation', () => {
  it('accepts the release versions used by the workflow', () => {
    expect(isStrictSemver('0.7.0')).toBe(true);
    expect(isStrictSemver('0.3.0-rc.1')).toBe(true);
    expect(parseSemver('0.3.0-rc.1')).toEqual({ prerelease: ['rc', '1'] });
  });

  it('normalizes partial release tags like the version sync script', () => {
    expect(normalizeVersion('0.4-mvp')).toBe('0.4.0-mvp');
    expect(normalizeVersion('0.7.0')).toBe('0.7.0');
  });

  it('rejects versions outside the sync script grammar', () => {
    for (const version of ['01.2.3', '0.7.0-01', '0.7.0-a..b', '0.7.0+', '0.7.0+build']) {
      expect(isStrictSemver(version), version).toBe(false);
    }
  });

  it('keeps prereleases out of the stable channel', () => {
    expect(validateReleaseInputs('0.7.0-rc.1', 'stable')).toContain('prerelease');
    expect(validateReleaseInputs('0.7.0-rc.1', 'evaluation')).toBeNull();
    expect(validateReleaseInputs('0.7.0', 'evaluation')).toBeNull();
  });

  it('requires the exact Flint updater endpoint', () => {
    expect(isCanonicalUpdaterEndpoint(CANONICAL_UPDATER_ENDPOINT)).toBe(true);
    expect(isCanonicalUpdaterEndpoint('https://github.com/other/project/releases/latest/download/latest.json')).toBe(false);
    expect(isCanonicalUpdaterEndpoint(`${CANONICAL_UPDATER_ENDPOINT}?wrong=true`)).toBe(false);
    expect(isCanonicalUpdaterEndpoint('not a URL')).toBe(false);
    expect(isCanonicalUpdaterEndpoint(null)).toBe(false);
  });

  it('rejects invalid release inputs', () => {
    expect(validateReleaseInputs('', 'stable')).toBe('invalid version or release channel');
    expect(validateReleaseInputs('0.7.0', 'unknown')).toBe('invalid version or release channel');
  });

  it('covers the checker filesystem and failure paths', () => {
    const root = mkdtempSync(join(tmpdir(), 'flint-release-'));
    const tauriDir = join(root, 'src-tauri');
    const writeFixture = (versions, endpoints) => writeReleaseFixture(root, versions, endpoints);
    const log = { log: () => {}, error: () => {} };
    try {
      writeFixture(
        { package: '0.7.0', tauri: '0.7.0', cargo: '0.7.0' },
        [CANONICAL_UPDATER_ENDPOINT],
      );
      expect(verifyReleaseMetadata(root, '0.7.0', 'evaluation', log)).toBe(true);
      writeFileSync(join(tauriDir, 'Cargo.toml'), '[package]\nname = "flint"\nversion = "0.7.0"\n\n[dependencies]\nversion = "9.9.9"\n');
      expect(verifyReleaseMetadata(root, '0.7.0', 'evaluation', log)).toBe(true);
      writeFixture(
        { package: '0.6.0', tauri: '0.7.0', cargo: '0.7.0' },
        [CANONICAL_UPDATER_ENDPOINT],
      );
      expect(verifyReleaseMetadata(root, '0.7.0', 'evaluation', log)).toBe(false);
      const errors = [];
      writeFixture(
        { package: '0.7.0', tauri: '0.7.0', cargo: '0.7.0' },
        [CANONICAL_UPDATER_ENDPOINT],
      );
      writeFileSync(join(tauriDir, 'Cargo.toml'), '[package]\nname = "flint"\n\n[dependencies]\nversion = "0.7.0"\n');
      expect(verifyReleaseMetadata(root, '0.7.0', 'evaluation', {
        log: () => {},
        error: (message) => errors.push(message),
      })).toBe(false);
      expect(errors).toContain('✗ could not read release metadata: Could not find the Cargo package version');
      writeFixture(
        { package: '0.7.0', tauri: '0.7.0', cargo: '0.7.0' },
        [CANONICAL_UPDATER_ENDPOINT, 'https://example.com/updates.json'],
      );
      expect(verifyReleaseMetadata(root, '0.7.0', 'evaluation', log)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects a lock file that disagrees with its manifest', () => {
    const root = mkdtempSync(join(tmpdir(), 'flint-release-locks-'));
    const errors = [];
    const log = { log: () => {}, error: (message) => errors.push(message) };
    const aligned = { package: '0.12.0', tauri: '0.12.0', cargo: '0.12.0' };
    const check = (versions) => {
      errors.length = 0;
      writeReleaseFixture(root, versions);
      return verifyReleaseMetadata(root, '0.12.0', 'evaluation', log);
    };
    try {
      expect(check(aligned)).toBe(true);
      expect(errors).toEqual([]);

      // `cargo test --locked` fails on exactly this drift.
      expect(check({ ...aligned, cargoLock: '0.11.0' })).toBe(false);
      expect(errors).toEqual(['✗ cargo lock version is 0.11.0; expected 0.12.0']);

      expect(check({ ...aligned, packageLock: '0.10.1', packageLockEntry: '0.12.0' })).toBe(false);
      expect(errors).toEqual(['✗ package lock version is 0.10.1; expected 0.12.0']);

      expect(check({ ...aligned, packageLockEntry: '0.10.1' })).toBe(false);
      expect(errors).toEqual(['✗ package lock root package version is 0.10.1; expected 0.12.0']);

      writeFileSync(join(root, 'src-tauri', 'Cargo.lock'), 'version = 4\n');
      errors.length = 0;
      expect(verifyReleaseMetadata(root, '0.12.0', 'evaluation', log)).toBe(false);
      expect(errors).toEqual(['✗ could not read release metadata: Could not find the flint package in Cargo.lock']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
