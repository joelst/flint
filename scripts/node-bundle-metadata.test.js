import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { alreadyStaged, versionMetadataPath } from './node-bundle-metadata.cjs';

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

    expect(alreadyStaged(x64Binary, binariesDir, windowsX64, '26.15.1')).toBe(false);
    expect(alreadyStaged(arm64Binary, binariesDir, windowsArm64, '26.15.1')).toBe(true);
  });

  it('requires both the target binary and its version metadata', () => {
    const binariesDir = mkdtempSync(path.join(tmpdir(), 'flint-node-metadata-'));
    temporaryDirs.push(binariesDir);
    const target = 'x86_64-pc-windows-msvc';
    const binary = path.join(binariesDir, `node-${target}.exe`);
    writeFileSync(versionMetadataPath(binariesDir, target), '26.15.1\n');

    expect(alreadyStaged(binary, binariesDir, target, '26.15.1')).toBe(false);
    writeFileSync(binary, 'current binary');
    rmSync(versionMetadataPath(binariesDir, target));
    expect(alreadyStaged(binary, binariesDir, target, '26.15.1')).toBe(false);
  });
});
