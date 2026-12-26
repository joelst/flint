import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { alreadyStaged, digestMetadataPath, versionMetadataPath } from './node-bundle-metadata.cjs';

const PIN = 'a'.repeat(64);
const temporaryDirs = [];

afterEach(() => {
  for (const directory of temporaryDirs.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('bundled Node target metadata', () => {
  it('does not let staging one target mark another target current', () => {
    const binariesDir = mkdtempSync(path.join(tmpdir(), 'flint-node-metadata-'));
    temporaryDirs.push(binariesDir);
    const windowsX64 = 'x86_64-pc-windows-msvc';
    const windowsArm64 = 'aarch64-pc-windows-msvc';
    const x64Binary = path.join(binariesDir, `node-${windowsX64}.exe`);
    const arm64Binary = path.join(binariesDir, `node-${windowsArm64}.exe`);
    writeFileSync(x64Binary, 'old binary');
    writeFileSync(arm64Binary, 'current binary');
    writeFileSync(versionMetadataPath(binariesDir, windowsX64), '22.23.5\n');
    writeFileSync(versionMetadataPath(binariesDir, windowsArm64), '26.15.1\n');
    writeFileSync(digestMetadataPath(binariesDir, windowsX64), `${PIN}\n`);
    writeFileSync(digestMetadataPath(binariesDir, windowsArm64), `${PIN}\n`);

    expect(alreadyStaged(x64Binary, binariesDir, windowsX64, '26.15.1', PIN)).toBe(false);
    expect(alreadyStaged(arm64Binary, binariesDir, windowsArm64, '26.15.1', PIN)).toBe(true);
  });

  it('requires the target binary and both of its markers', () => {
    const binariesDir = mkdtempSync(path.join(tmpdir(), 'flint-node-metadata-'));
    temporaryDirs.push(binariesDir);
    const target = 'x86_64-pc-windows-msvc';
    const binary = path.join(binariesDir, `node-${target}.exe`);
    const versionFile = versionMetadataPath(binariesDir, target);
    const digestFile = digestMetadataPath(binariesDir, target);
    writeFileSync(versionFile, '26.15.1\n');
    writeFileSync(digestFile, `${PIN}\n`);

    expect(alreadyStaged(binary, binariesDir, target, '26.15.1', PIN)).toBe(false);
    writeFileSync(binary, 'current binary');
    expect(alreadyStaged(binary, binariesDir, target, '26.15.1', PIN)).toBe(true);
    rmSync(versionFile);
    expect(alreadyStaged(binary, binariesDir, target, '26.15.1', PIN)).toBe(false);
    writeFileSync(versionFile, '26.15.1\n');
    rmSync(digestFile);
    expect(alreadyStaged(binary, binariesDir, target, '26.15.1', PIN)).toBe(false);
  });

  it('trusts a stage only when the digest it records is the pinned one', () => {
    const binariesDir = mkdtempSync(path.join(tmpdir(), 'flint-node-metadata-'));
    temporaryDirs.push(binariesDir);
    const target = 'x86_64-pc-windows-msvc';
    const binary = path.join(binariesDir, `node-${target}.exe`);
    writeFileSync(binary, 'current binary');
    writeFileSync(versionMetadataPath(binariesDir, target), '26.15.1\n');
    writeFileSync(digestMetadataPath(binariesDir, target), `${'b'.repeat(64)}\n`);

    expect(alreadyStaged(binary, binariesDir, target, '26.15.1', PIN)).toBe(false);
    writeFileSync(digestMetadataPath(binariesDir, target), `${PIN}\n`);
    expect(alreadyStaged(binary, binariesDir, target, '26.15.1', PIN)).toBe(true);
    // A caller that forgets the pin must never skip verification.
    expect(alreadyStaged(binary, binariesDir, target, '26.15.1')).toBe(false);
  });
});
