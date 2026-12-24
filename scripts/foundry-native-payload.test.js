import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const {
  describeInvalidNativeFile,
  platformKeyForTriple,
  readMachOCurrentVersion,
  readUtf16FileVersion,
  removeUnpinnedRuntimeFiles,
  requiredNativeFiles,
  validateNativePayload,
} = require('./foundry-native-payload.cjs');
const ensureScript = join(process.cwd(), 'scripts', 'ensure-foundry-native.cjs');

const dependencies = { ortVersion: '1.28.0', genaiVersion: '0.15.2' };
const fixtureDirs = new Set();

function makeFixtureDir(prefix = 'flint-native-payload-') {
  const directory = mkdtempSync(join(process.cwd(), `.${prefix}`));
  fixtureDirs.add(directory);
  return directory;
}

afterEach(() => {
  for (const directory of fixtureDirs) {
    rmSync(directory, { recursive: true, force: true });
    fixtureDirs.delete(directory);
  }
});

function symlinkFixture(target, link, context) {
  try {
    symlinkSync(target, link);
  } catch (error) {
    if (error && ['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) {
      context.skip(`Symlink fixtures unavailable (${error.code})`);
    }
    throw error;
  }
}

function fileVersionBytes(version, minBytes) {
  const payload = Buffer.from(`FileVersion\0${version}`, 'utf16le');
  const buffer = Buffer.alloc(Math.max(minBytes, payload.length));
  payload.copy(buffer);
  return buffer;
}

/** A minimal 64-bit Mach-O whose LC_ID_DYLIB carries `version` as its current version. */
function machODylib(version, minBytes = 0) {
  const [major, minor, patch] = version.split('.').map(Number);
  const name = Buffer.from('@rpath/libonnxruntime.1.dylib\0');
  const commandSize = Math.ceil((24 + name.length) / 8) * 8;
  const buffer = Buffer.alloc(Math.max(minBytes, 40 + commandSize));
  buffer.writeUInt32LE(0xfeedfacf, 0);
  buffer.writeUInt32LE(2, 16);
  buffer.writeUInt32LE(commandSize + 8, 20);
  // A leading unrelated command proves the reader walks the load-command list.
  buffer.writeUInt32LE(0x1b, 32);
  buffer.writeUInt32LE(8, 36);
  const at = 40;
  buffer.writeUInt32LE(0xd, at);
  buffer.writeUInt32LE(commandSize, at + 4);
  buffer.writeUInt32LE(24, at + 8);
  buffer.writeUInt32LE(((major << 16) | (minor << 8) | patch) >>> 0, at + 16);
  name.copy(buffer, at + 24);
  return buffer;
}

/** A fixture file: runtime files carry their pinned version, like the real libraries. */
function pinnedBody(file, platformKey) {
  if (platformKey === 'darwin-arm64' && /^libonnxruntime(?:\.\d+)?\.dylib$/.test(file.name)) {
    return machODylib(file.runtimeVersion, file.minBytes);
  }
  return file.runtimeVersion
    ? fileVersionBytes(`${file.runtimeVersion}.0`, file.minBytes)
    : Buffer.alloc(file.minBytes);
}

function makeSdk(platformKey, omitted = null) {
  const sdkRoot = makeFixtureDir();
  writeFileSync(
    join(sdkRoot, 'deps_versions.json'),
    JSON.stringify({
      onnxruntime: { version: dependencies.ortVersion },
      'onnxruntime-genai': { version: dependencies.genaiVersion },
    }),
  );
  const platformDir = join(sdkRoot, 'prebuilds', platformKey);
  mkdirSync(platformDir, { recursive: true });
  for (const file of requiredNativeFiles(platformKey, dependencies)) {
    if (file.name !== omitted) {
      writeFileSync(join(platformDir, file.name), pinnedBody(file, platformKey));
    }
  }
  return sdkRoot;
}

describe('Foundry native payload manifest', () => {
  it('maps release target triples to SDK platform directories', () => {
    expect(platformKeyForTriple('x86_64-pc-windows-msvc')).toBe('win32-x64');
    expect(platformKeyForTriple('aarch64-apple-darwin')).toBe('darwin-arm64');
    expect(platformKeyForTriple('unknown-target')).toBeNull();
  });

  it('derives the versioned macOS ONNX Runtime filename from SDK metadata', () => {
    const files = requiredNativeFiles('darwin-arm64', dependencies);
    expect(files.map((file) => file.name)).toContain('libonnxruntime.1.dylib');
    expect(files.find((file) => file.name === 'libonnxruntime.dylib')?.symlinkTo).toBe(
      'libonnxruntime.1.dylib',
    );
  });

  it('rejects a partial install that has the core but is missing ORT-GenAI', () => {
    const sdkRoot = makeSdk('win32-x64', 'onnxruntime-genai.dll');
    const result = validateNativePayload(sdkRoot, 'win32-x64');

    expect(result.invalid.map((file) => file.name)).toEqual(['onnxruntime-genai.dll']);
  });

  it('accepts a complete model-load payload', () => {
    const sdkRoot = makeSdk('linux-x64');
    expect(validateNativePayload(sdkRoot, 'linux-x64').invalid).toEqual([]);
  });

  it('accepts a macOS ONNX Runtime alias that packaging copied as a regular file', () => {
    const sdkRoot = makeSdk('darwin-arm64');
    expect(validateNativePayload(sdkRoot, 'darwin-arm64').invalid).toEqual([]);
  });

  it('reports a missing macOS ONNX Runtime alias as missing, not as a bad symlink', () => {
    const sdkRoot = makeSdk('darwin-arm64', 'libonnxruntime.dylib');
    const invalid = validateNativePayload(sdkRoot, 'darwin-arm64').invalid;

    expect(invalid.map((file) => file.name)).toEqual(['libonnxruntime.dylib']);
    expect(describeInvalidNativeFile(invalid[0])).toBe('missing');
  });

  it('rejects a macOS ONNX Runtime alias that points at the wrong library', (context) => {
    const sdkRoot = makeSdk('darwin-arm64');
    const alias = join(sdkRoot, 'prebuilds', 'darwin-arm64', 'libonnxruntime.dylib');
    rmSync(alias);
    symlinkFixture('libonnxruntime-genai.dylib', alias, context);

    const invalid = validateNativePayload(sdkRoot, 'darwin-arm64').invalid;
    expect(invalid.map((file) => file.name)).toEqual(['libonnxruntime.dylib']);
    expect(describeInvalidNativeFile(invalid[0])).toBe(
      'a symlink to libonnxruntime-genai.dylib, not libonnxruntime.1.dylib',
    );
  });

  it('rejects a macOS ONNX Runtime alias whose link leaves the payload directory', (context) => {
    const sdkRoot = makeSdk('darwin-arm64');
    const platformDir = join(sdkRoot, 'prebuilds', 'darwin-arm64');
    const outside = join(sdkRoot, 'elsewhere');
    mkdirSync(outside, { recursive: true });
    // Same basename as the expected target, but not the file validated in this directory.
    writeFileSync(join(outside, 'libonnxruntime.1.dylib'), Buffer.alloc(1_000_000));
    const alias = join(platformDir, 'libonnxruntime.dylib');
    rmSync(alias);
    symlinkFixture(join('..', '..', 'elsewhere', 'libonnxruntime.1.dylib'), alias, context);

    const invalid = validateNativePayload(sdkRoot, 'darwin-arm64').invalid;
    expect(invalid.map((file) => file.name)).toEqual(['libonnxruntime.dylib']);
    expect(invalid[0].reason).toBe('wrong-link');
  });

  it('rejects a versioned macOS ONNX Runtime library that is itself a symlink, because its version is never read', (context) => {
    const sdkRoot = makeSdk('darwin-arm64');
    const platformDir = join(sdkRoot, 'prebuilds', 'darwin-arm64');
    const versioned = join(platformDir, 'libonnxruntime.1.dylib');
    // A same-directory file of unknown version stands in for the pinned library.
    writeFileSync(join(platformDir, 'libonnxruntime.other.dylib'), Buffer.alloc(1_000_000));
    rmSync(versioned);
    symlinkFixture('libonnxruntime.other.dylib', versioned, context);

    const invalid = validateNativePayload(sdkRoot, 'darwin-arm64').invalid;
    const entry = invalid.find((file) => file.name === 'libonnxruntime.1.dylib');
    expect(entry?.reason).toBe('wrong-link');
    expect(describeInvalidNativeFile(entry)).toBe(
      'a symlink to libonnxruntime.other.dylib, not the library itself',
    );
  });

  it('accepts a macOS ONNX Runtime alias that is a symlink to its sibling', (context) => {
    const sdkRoot = makeSdk('darwin-arm64');
    const alias = join(sdkRoot, 'prebuilds', 'darwin-arm64', 'libonnxruntime.dylib');
    rmSync(alias);
    symlinkFixture('libonnxruntime.1.dylib', alias, context);
    expect(validateNativePayload(sdkRoot, 'darwin-arm64').invalid).toEqual([]);
  });

  it('reads the Windows FileVersion resource, including the ORT build suffix', () => {
    const buffer = fileVersionBytes('1.28.0.20260724.14.da9b5e3', 64);
    expect(readUtf16FileVersion(buffer)).toBe('1.28.0.20260724.14.da9b5e3');
  });

  it('rejects an ONNX Runtime DLL built for a different Foundry SDK', () => {
    const sdkRoot = makeSdk('win32-x64');
    const dll = join(sdkRoot, 'prebuilds', 'win32-x64', 'onnxruntime.dll');
    writeFileSync(dll, fileVersionBytes('1.26.0.20260520.2', 1_000_000));

    const invalid = validateNativePayload(sdkRoot, 'win32-x64').invalid;
    expect(invalid.map((file) => file.name)).toEqual(['onnxruntime.dll']);
    expect(describeInvalidNativeFile(invalid[0])).toBe('version 1.26.0.20260520.2, not 1.28.0');
  });

  it('accepts the 2.0.1 ONNX Runtime file version pinned as 1.28.0', () => {
    const sdkRoot = makeSdk('win32-x64');
    writeFileSync(
      join(sdkRoot, 'prebuilds', 'win32-x64', 'onnxruntime.dll'),
      fileVersionBytes('1.28.0.20260724.14.da9b5e3', 1_000_000),
    );
    writeFileSync(
      join(sdkRoot, 'prebuilds', 'win32-x64', 'onnxruntime-genai.dll'),
      fileVersionBytes('0.15.2', 1_000_000),
    );

    expect(validateNativePayload(sdkRoot, 'win32-x64').invalid).toEqual([]);
  });

  it('rejects a Windows ONNX Runtime DLL with no readable FileVersion', () => {
    const sdkRoot = makeSdk('win32-x64');
    writeFileSync(join(sdkRoot, 'prebuilds', 'win32-x64', 'onnxruntime.dll'), Buffer.alloc(1_000_000));

    const invalid = validateNativePayload(sdkRoot, 'win32-x64').invalid;
    expect(invalid.map((file) => file.name)).toEqual(['onnxruntime.dll']);
    expect(invalid[0].reason).toBe('unknown-version');
    expect(describeInvalidNativeFile(invalid[0])).toBe('missing a readable FileVersion, expected 1.28.0');
  });

  it('deletes a Windows runtime DLL with no readable FileVersion so the installer downloads the pinned one', () => {
    const sdkRoot = makeSdk('win32-x64');
    const dll = join(sdkRoot, 'prebuilds', 'win32-x64', 'onnxruntime-genai.dll');
    writeFileSync(dll, Buffer.alloc(1_000_000));

    expect(removeUnpinnedRuntimeFiles(sdkRoot)).toEqual([dll]);
    expect(existsSync(dll)).toBe(false);
  });

  it('reads the macOS ONNX Runtime install-name version, not a Windows FileVersion resource', () => {
    expect(readMachOCurrentVersion(machODylib('1.32.0', 1_000_000))).toBe('1.32.0');
    expect(readMachOCurrentVersion(fileVersionBytes('1.32.0', 1_000_000))).toBeNull();
  });

  it.each([0, 3, 19, 31])('rejects a Mach-O header truncated to %i bytes', (length) => {
    expect(readMachOCurrentVersion(machODylib('1.32.0').subarray(0, length))).toBeNull();
  });

  it.each([0, 4, 7])('rejects a Mach-O load-command header with only %i bytes remaining', (remaining) => {
    const truncated = machODylib('1.32.0').subarray(0, 40 + remaining);
    expect(readMachOCurrentVersion(truncated)).toBeNull();
  });

  it('rejects a Mach-O command extending one byte past EOF even when its version is readable', () => {
    const truncated = machODylib('1.32.0').subarray(0, -1);
    expect(readMachOCurrentVersion(truncated)).toBeNull();
  });

  it('bounds Mach-O commands by the header-declared load-command region', () => {
    const tooSmall = machODylib('1.32.0');
    tooSmall.writeUInt32LE(31, 20);
    expect(readMachOCurrentVersion(tooSmall)).toBeNull();

    const tooLarge = machODylib('1.32.0');
    tooLarge.writeUInt32LE(tooLarge.readUInt32LE(20) + 8, 20);
    expect(readMachOCurrentVersion(tooLarge)).toBeNull();

    const tooLargeWithinFile = machODylib('1.32.0', 1_000_000);
    tooLargeWithinFile.writeUInt32LE(tooLargeWithinFile.readUInt32LE(20) + 8, 20);
    expect(readMachOCurrentVersion(tooLargeWithinFile)).toBeNull();

    expect(readMachOCurrentVersion(machODylib('1.32.0'))).toBe('1.32.0');
  });

  it.each([0, 7])('rejects a Mach-O load command declaring a %i-byte size', (size) => {
    const buffer = machODylib('1.32.0');
    buffer.writeUInt32LE(size, 36);
    expect(readMachOCurrentVersion(buffer)).toBeNull();
  });

  it('rejects an undersized Mach-O command before walking into overlapping commands', () => {
    const original = machODylib('1.32.0');
    const buffer = Buffer.concat([original.subarray(0, 32), Buffer.alloc(17), original.subarray(40)]);
    buffer.writeUInt32LE(3, 16);
    buffer.writeUInt32LE(buffer.length - 32, 20);
    buffer.writeUInt32LE(0x1b, 32);
    buffer.writeUInt32LE(4, 36);
    // Without the minimum size, the overlapping command at 36 skips to LC_ID_DYLIB at 49.
    buffer.writeUInt32LE(13, 40);
    expect(readMachOCurrentVersion(buffer)).toBeNull();
  });

  it.each([8, 20, 23])('rejects a Mach-O LC_ID_DYLIB declaring only %i bytes', (size) => {
    const buffer = machODylib('1.32.0').subarray(0, 40 + size);
    buffer.writeUInt32LE(size + 8, 20);
    buffer.writeUInt32LE(size, 44);
    expect(readMachOCurrentVersion(buffer)).toBeNull();
  });

  it('reads a 24-byte Mach-O LC_ID_DYLIB header ending exactly at EOF', () => {
    const buffer = machODylib('1.32.0').subarray(0, 64);
    buffer.writeUInt32LE(32, 20);
    buffer.writeUInt32LE(24, 44);
    expect(readMachOCurrentVersion(buffer)).toBe('1.32.0');
  });

  it.each(['0.0.0', '1.32.0', '65535.255.255'])(
    'reads Mach-O version %s after an unrelated command, with the last command ending exactly at EOF',
    (version) => {
      expect(readMachOCurrentVersion(machODylib(version))).toBe(version);
    },
  );

  it.each([0, 1])('does not read a Mach-O version beyond the declared %i commands', (count) => {
    const buffer = machODylib('1.32.0');
    buffer.writeUInt32LE(count, 16);
    expect(readMachOCurrentVersion(buffer)).toBeNull();
  });

  it.each(['past EOF', 'undersized'])(
    'rejects and removes a macOS runtime whose Mach-O command is %s, despite a readable pinned version',
    (malformation) => {
      const sdkRoot = makeSdk('darwin-arm64');
      const runtime = join(sdkRoot, 'prebuilds', 'darwin-arm64', 'libonnxruntime.1.dylib');
      const buffer = machODylib(dependencies.ortVersion, 1_000_000);
      buffer.writeUInt32LE(malformation === 'past EOF' ? buffer.length - 40 + 1 : 23, 44);
      writeFileSync(runtime, buffer);

      const invalid = validateNativePayload(sdkRoot, 'darwin-arm64').invalid;
      expect(invalid.map((file) => file.name)).toEqual(['libonnxruntime.1.dylib']);
      expect(invalid[0].reason).toBe('unknown-version');
      expect(removeUnpinnedRuntimeFiles(sdkRoot)).toEqual([runtime]);
      expect(existsSync(runtime)).toBe(false);
    },
  );

  it('rejects a stale macOS ONNX Runtime left by an earlier Foundry SDK', () => {
    const sdkRoot = makeSdk('darwin-arm64');
    const runtime = join(sdkRoot, 'prebuilds', 'darwin-arm64', 'libonnxruntime.1.dylib');
    writeFileSync(runtime, machODylib('1.26.0', 1_000_000));
    const invalid = validateNativePayload(sdkRoot, 'darwin-arm64').invalid;
    expect(invalid.map((file) => file.name)).toContain('libonnxruntime.1.dylib');
    const stale = invalid.find((file) => file.name === 'libonnxruntime.1.dylib');
    expect(stale.reason).toBe('wrong-version');
    expect(describeInvalidNativeFile(stale)).toBe('version 1.26.0, not 1.28.0');
  });

  it('rejects a macOS ONNX Runtime with no readable install-name version and deletes it before the installer can skip it', () => {
    const sdkRoot = makeSdk('darwin-arm64');
    const runtime = join(sdkRoot, 'prebuilds', 'darwin-arm64', 'libonnxruntime.1.dylib');
    writeFileSync(runtime, Buffer.alloc(1_000_000));
    const [invalid] = validateNativePayload(sdkRoot, 'darwin-arm64').invalid.filter(
      (file) => file.name === 'libonnxruntime.1.dylib',
    );
    expect(invalid.reason).toBe('unknown-version');
    expect(describeInvalidNativeFile(invalid)).toBe('missing a readable Mach-O install-name version, expected 1.28.0');
    expect(removeUnpinnedRuntimeFiles(sdkRoot)).toContain(runtime);
    expect(existsSync(runtime)).toBe(false);
  });

  it('rejects a truncated core that is present but cannot be a real runtime', () => {
    const sdkRoot = makeSdk('win32-x64');
    writeFileSync(join(sdkRoot, 'prebuilds', 'win32-x64', 'foundry_local.dll'), 'truncated');

    expect(validateNativePayload(sdkRoot, 'win32-x64').invalid.map((file) => file.name)).toContain(
      'foundry_local.dll',
    );
  });

  it('rejects an SDK platform that the installer cannot populate', () => {
    const sdkRoot = makeSdk('linux-x64');
    expect(() => validateNativePayload(sdkRoot, 'darwin-x64')).toThrow(
      'Unsupported Foundry platformKey',
    );
  });

  it('runs the SDK installer as the requested cross-target platform before validating', () => {
    const sdkRoot = makeFixtureDir('flint-cross-target-install-');
    const platformDir = join(sdkRoot, 'prebuilds', 'linux-arm64');
    const scriptDir = join(sdkRoot, 'script');
    mkdirSync(platformDir, { recursive: true });
    mkdirSync(scriptDir, { recursive: true });
    writeFileSync(
      join(sdkRoot, 'deps_versions.json'),
      JSON.stringify({
        onnxruntime: { version: dependencies.ortVersion },
        'onnxruntime-genai': { version: dependencies.genaiVersion },
      }),
    );
    for (const file of requiredNativeFiles('linux-arm64', dependencies)) {
      if (!file.name.includes('onnxruntime')) {
        writeFileSync(join(platformDir, file.name), Buffer.alloc(file.minBytes));
      }
    }
    writeFileSync(
      join(scriptDir, 'install-native.cjs'),
      `const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
async function main() {
  const dir = path.join(__dirname, '..', 'prebuilds', os.platform() + '-' + os.arch());
  fs.writeFileSync(path.join(__dirname, '..', 'installed-platform.txt'), os.platform() + '-' + os.arch());
  fs.writeFileSync(path.join(dir, 'libonnxruntime.so.1'), Buffer.alloc(1000000));
  fs.writeFileSync(path.join(dir, 'libonnxruntime-genai.so'), Buffer.alloc(1000000));
  return 0;
}
module.exports = { main };
if (require.main === module) main().then((code) => { process.exitCode = code; });
`,
    );

    const result = spawnSync(process.execPath, [ensureScript], {
      encoding: 'utf8',
      env: {
        ...process.env,
        FLINT_FOUNDRY_SDK_DIR: sdkRoot,
        FOUNDRY_PLATFORM_KEY: 'linux-arm64',
      },
    });

    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(readFileSync(join(sdkRoot, 'installed-platform.txt'), 'utf8')).toBe('linux-arm64');
  });

  it('deletes a leftover ONNX Runtime DLL before the SDK installer can skip it', () => {
    const sdkRoot = makeFixtureDir('flint-ort-replace-');
    const platformDir = join(sdkRoot, 'prebuilds', 'win32-x64');
    const scriptDir = join(sdkRoot, 'script');
    mkdirSync(platformDir, { recursive: true });
    mkdirSync(scriptDir, { recursive: true });
    writeFileSync(
      join(sdkRoot, 'deps_versions.json'),
      JSON.stringify({
        onnxruntime: { version: dependencies.ortVersion },
        'onnxruntime-genai': { version: dependencies.genaiVersion },
      }),
    );
    for (const file of requiredNativeFiles('win32-x64', dependencies)) {
      const body = file.name === 'onnxruntime.dll'
        ? fileVersionBytes('1.26.0.20260520.2', file.minBytes)
        : pinnedBody(file);
      writeFileSync(join(platformDir, file.name), body);
    }
    const pinnedOrt = fileVersionBytes('1.28.0.20260724.14', 1_000_000).toString('base64');
    writeFileSync(
      join(scriptDir, 'install-native.cjs'),
      `const fs = require('node:fs');
const path = require('node:path');
async function main() {
  const dll = path.join(__dirname, '..', 'prebuilds', 'win32-x64', 'onnxruntime.dll');
  fs.writeFileSync(path.join(__dirname, '..', 'dll-present-at-install.txt'), fs.existsSync(dll) ? 'present' : 'absent');
  fs.writeFileSync(dll, Buffer.from('${pinnedOrt}', 'base64'));
  return 0;
}
module.exports = { main };
if (require.main === module) {
  main().then((code) => { process.exitCode = code; });
}
`,
    );

    const result = spawnSync(process.execPath, [ensureScript], {
      encoding: 'utf8',
      env: {
        ...process.env,
        FLINT_FOUNDRY_SDK_DIR: sdkRoot,
        FOUNDRY_PLATFORM_KEY: 'win32-x64',
      },
    });

    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(readFileSync(join(sdkRoot, 'dll-present-at-install.txt'), 'utf8')).toBe('absent');
  });
});
