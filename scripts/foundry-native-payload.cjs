'use strict';

const fs = require('node:fs');
const path = require('node:path');

const TRIPLE_TO_PLATFORM_KEY = {
  'x86_64-pc-windows-msvc': 'win32-x64',
  'x86_64-pc-windows-gnu': 'win32-x64',
  'aarch64-pc-windows-msvc': 'win32-arm64',
  'x86_64-apple-darwin': 'darwin-x64',
  'aarch64-apple-darwin': 'darwin-arm64',
  'x86_64-unknown-linux-gnu': 'linux-x64',
  'aarch64-unknown-linux-gnu': 'linux-arm64',
};

const INSTALLABLE_PLATFORM_KEYS = new Set([
  'win32-x64',
  'win32-arm64',
  'linux-x64',
  'linux-arm64',
  'darwin-arm64',
]);

function platformKeyForTriple(triple) {
  return TRIPLE_TO_PLATFORM_KEY[triple] || null;
}

function readDependencies(sdkRoot) {
  const depsPath = path.join(sdkRoot, 'deps_versions.json');
  const deps = JSON.parse(fs.readFileSync(depsPath, 'utf8'));
  const ortVersion = deps?.onnxruntime?.version;
  const genaiVersion = deps?.['onnxruntime-genai']?.version;
  if (typeof ortVersion !== 'string' || typeof genaiVersion !== 'string') {
    throw new Error(`Invalid Foundry dependency metadata: ${depsPath}`);
  }
  return { ortVersion, genaiVersion };
}

function versionMatches(actual, expected) {
  return actual === expected || actual.startsWith(`${expected}.`);
}

/**
 * Windows records FileVersion as UTF-16 in the version resource. ORT 1.28.0
 * is stored as `1.28.0.20260724...`; the pinned deps_versions value is the
 * prefix. Returns null when the buffer has no FileVersion. Every ONNX Runtime
 * and GenAI DLL Foundry 1.2.4 and 2.0.1 ship has one, so a Windows runtime
 * file that returns null is rejected rather than trusted by size.
 */
function readUtf16FileVersion(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return null;
  const key = Buffer.from('FileVersion', 'utf16le');
  let at = buffer.indexOf(key);
  while (at !== -1) {
    let pos = at + key.length;
    while (pos + 1 < buffer.length && buffer.readUInt16LE(pos) === 0) pos += 2;
    let value = '';
    for (let i = pos; i + 1 < buffer.length && value.length < 80; i += 2) {
      const code = buffer.readUInt16LE(i);
      if (code === 0) break;
      if (code < 32 || code > 126) {
        value = '';
        break;
      }
      value += String.fromCharCode(code);
    }
    if (/^\d+\.\d+/.test(value)) return value;
    at = buffer.indexOf(key, at + 2);
  }
  return null;
}

const MH_MAGIC_64 = 0xfeedfacf;
const LC_ID_DYLIB = 0xd;

/**
 * The install-name version (`current version`) of a thin 64-bit little-endian Mach-O
 * dylib, as `major.minor.patch`, or null when it cannot be read. ONNX Runtime stamps its
 * release there (1.32.0 for Foundry 2.5.0); ORT-GenAI and the Foundry core stamp 0.0.0, so
 * only ONNX Runtime can be proven this way.
 */
function readMachOCurrentVersion(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 32) return null;
  if (buffer.readUInt32LE(0) !== MH_MAGIC_64) return null;
  const commandCount = buffer.readUInt32LE(16);
  const commandBytes = buffer.readUInt32LE(20);
  const commandEnd = 32 + commandBytes;
  if (commandEnd > buffer.length) return null;
  let offset = 32;
  let version = null;
  for (let i = 0; i < commandCount; i += 1) {
    if (offset + 8 > commandEnd) return null;
    const command = buffer.readUInt32LE(offset);
    const size = buffer.readUInt32LE(offset + 4);
    if (size < 8 || offset + size > commandEnd) return null;
    if (command === LC_ID_DYLIB) {
      if (size < 24) return null;
      const packed = buffer.readUInt32LE(offset + 16);
      version = `${packed >>> 16}.${(packed >>> 8) & 0xff}.${packed & 0xff}`;
    }
    offset += size;
  }
  if (offset !== commandEnd) return null;
  return version;
}

/** Windows: the FileVersion resource. macOS: the ONNX Runtime install-name version. Else not checked. */
function readNativeFileVersion(platformKey, file, filePath) {
  if (!file.runtimeVersion) return undefined;
  const isWindows = platformKey.startsWith('win32-');
  const isMacOnnxRuntime = platformKey === 'darwin-arm64' && /^libonnxruntime(?:\.\d+)?\.dylib$/.test(file.name);
  if (!isWindows && !isMacOnnxRuntime) return undefined;
  try {
    const buffer = fs.readFileSync(filePath);
    return isWindows ? readUtf16FileVersion(buffer) : readMachOCurrentVersion(buffer);
  } catch {
    return null;
  }
}

function requiredNativeFiles(platformKey, dependencies) {
  const { ortVersion, genaiVersion } = dependencies;
  const ortMajor = ortVersion.split('.')[0];
  if (!ortMajor) throw new Error(`Invalid ONNX Runtime version: ${ortVersion}`);

  const common = [
    { name: 'foundry_local_node.node', minBytes: 10_000, role: 'Node native addon' },
    { name: 'foundry_local_preload.node', minBytes: 10_000, role: 'native preload addon' },
  ];

  if (platformKey.startsWith('win32-')) {
    return [
      ...common,
      { name: 'foundry_local.dll', minBytes: 1_000_000, role: 'Foundry Local core' },
      { name: 'onnxruntime.dll', minBytes: 1_000_000, role: 'ONNX Runtime', runtimeVersion: ortVersion },
      {
        name: 'onnxruntime_providers_shared.dll',
        minBytes: 10_000,
        role: 'ONNX Runtime shared provider bridge',
        runtimeVersion: ortVersion,
      },
      {
        name: 'onnxruntime-genai.dll',
        minBytes: 1_000_000,
        role: 'ONNX Runtime GenAI',
        runtimeVersion: genaiVersion,
      },
      {
        name: 'Microsoft.Windows.AI.MachineLearning.dll',
        minBytes: 100_000,
        role: 'Windows AI Machine Learning runtime',
      },
    ];
  }
  if (platformKey === 'darwin-arm64') {
    return [
      ...common,
      { name: 'libfoundry_local.dylib', minBytes: 1_000_000, role: 'Foundry Local core' },
      {
        name: `libonnxruntime.${ortMajor}.dylib`,
        minBytes: 1_000_000,
        role: 'ONNX Runtime',
        runtimeVersion: ortVersion,
      },
      {
        name: 'libonnxruntime.dylib',
        minBytes: 1_000_000,
        role: 'ONNX Runtime unversioned alias',
        // The SDK installer symlinks this name at the versioned dylib. Tauri's
        // resource copy replaces that symlink with a regular file of the same
        // bytes (tauri-apps/tauri#13219). Either form can load.
        symlinkTo: `libonnxruntime.${ortMajor}.dylib`,
        runtimeVersion: ortVersion,
      },
      {
        name: 'libonnxruntime-genai.dylib',
        minBytes: 1_000_000,
        role: 'ONNX Runtime GenAI',
        runtimeVersion: genaiVersion,
      },
    ];
  }
  if (platformKey.startsWith('linux-')) {
    return [
      ...common,
      { name: 'libfoundry_local.so', minBytes: 1_000_000, role: 'Foundry Local core' },
      { name: 'libonnxruntime.so.1', minBytes: 1_000_000, role: 'ONNX Runtime', runtimeVersion: ortVersion },
      {
        name: 'libonnxruntime-genai.so',
        minBytes: 1_000_000,
        role: 'ONNX Runtime GenAI',
        runtimeVersion: genaiVersion,
      },
    ];
  }
  throw new Error(`Unsupported Foundry platformKey: ${platformKey}`);
}

function inspectNativeFile(filePath) {
  try {
    const linkStat = fs.lstatSync(filePath);
    if (linkStat.isSymbolicLink()) {
      let size = 0;
      try {
        const stat = fs.statSync(filePath);
        if (stat.isFile()) size = stat.size;
      } catch {
        size = 0;
      }
      // The versioned library the link stands in for is validated as its own entry, but only
      // if the link really resolves to that sibling in this directory: a link into another
      // directory, or through another file, could share its basename.
      let escapes = false;
      try {
        const target = path.basename(fs.readlinkSync(filePath));
        escapes = fs.realpathSync(filePath) !== path.join(fs.realpathSync(path.dirname(filePath)), target);
      } catch {
        escapes = false;
      }
      return { size, linkTarget: path.basename(fs.readlinkSync(filePath)), linkEscapes: escapes };
    }
    if (linkStat.isFile()) return { size: linkStat.size, linkTarget: null };
  } catch {
    // Missing. Reported with the rest of the payload.
  }
  return { size: 0, linkTarget: null };
}

function nativeFileProblem(file, inspected) {
  const { size, linkTarget, linkEscapes, fileVersion } = inspected;
  if (linkTarget && file.symlinkTo && (linkTarget !== file.symlinkTo || linkEscapes)) return 'wrong-link';
  // A versioned library that is itself a link is never read, so whatever it points at would
  // pass as the pinned build. Only the alias the payload is expected to link may be a link.
  if (linkTarget && !file.symlinkTo && file.runtimeVersion) return 'wrong-link';
  if (size < file.minBytes) return size === 0 ? 'missing' : 'truncated';
  if (!file.runtimeVersion || fileVersion === undefined) return null;
  // null: a Windows file, or a macOS ONNX Runtime dylib, was read and has no readable
  // version. The SDK installer skips a name that exists, so an unproven file must not stay.
  if (fileVersion === null) return 'unknown-version';
  if (!versionMatches(fileVersion, file.runtimeVersion)) return 'wrong-version';
  return null;
}

function describeInvalidNativeFile(file) {
  if (file.reason === 'missing') return 'missing';
  if (file.reason === 'wrong-link') {
    return file.symlinkTo
      ? `a symlink to ${file.linkTarget || 'nothing'}, not ${file.symlinkTo}`
      : `a symlink to ${file.linkTarget || 'nothing'}, not the library itself`;
  }
  if (file.reason === 'wrong-version') {
    return `version ${file.fileVersion}, not ${file.runtimeVersion}`;
  }
  if (file.reason === 'unknown-version') {
    return `missing a readable ${file.versionSource || 'FileVersion'}, expected ${file.runtimeVersion}`;
  }
  return `only ${file.size} bytes`;
}

function validateNativePayload(sdkRoot, platformKey) {
  const dependencies = readDependencies(sdkRoot);
  const platformDir = path.join(sdkRoot, 'prebuilds', platformKey);
  const files = requiredNativeFiles(platformKey, dependencies);
  const invalid = [];

  for (const file of files) {
    const filePath = path.join(platformDir, file.name);
    const inspected = inspectNativeFile(filePath);
    if (inspected.size > 0 && !inspected.linkTarget) {
      const fileVersion = readNativeFileVersion(platformKey, file, filePath);
      if (fileVersion !== undefined) {
        inspected.fileVersion = fileVersion;
        if (!platformKey.startsWith('win32-')) inspected.versionSource = 'Mach-O install-name version';
      }
    }
    const reason = nativeFileProblem(file, inspected);
    if (reason) {
      invalid.push({ ...file, filePath, ...inspected, reason });
    }
  }

  return { dependencies, files, invalid, platformDir };
}

/**
 * Delete ONNX Runtime files that are present but are not the build pinned in
 * deps_versions.json. The SDK installer skips a download when the unversioned
 * filename already exists, so a 1.26 DLL left in a 2.0.1 tree (or the reverse)
 * would be packaged as-is.
 */
function removeUnpinnedRuntimeFiles(sdkRoot) {
  let dependencies;
  try {
    dependencies = readDependencies(sdkRoot);
  } catch {
    return [];
  }
  const removed = [];
  for (const platformKey of INSTALLABLE_PLATFORM_KEYS) {
    const platformDir = path.join(sdkRoot, 'prebuilds', platformKey);
    if (!fs.existsSync(platformDir)) continue;
    for (const file of requiredNativeFiles(platformKey, dependencies)) {
      if (!file.runtimeVersion) continue;
      const filePath = path.join(platformDir, file.name);
      const inspected = inspectNativeFile(filePath);
      if (inspected.size > 0 && !inspected.linkTarget) {
        const fileVersion = readNativeFileVersion(platformKey, file, filePath);
        if (fileVersion !== undefined) inspected.fileVersion = fileVersion;
      }
      const reason = nativeFileProblem(file, inspected);
      if (!reason || reason === 'missing') continue;
      fs.rmSync(filePath, { force: true });
      removed.push(filePath);
    }
  }
  return removed;
}

module.exports = {
  INSTALLABLE_PLATFORM_KEYS,
  describeInvalidNativeFile,
  platformKeyForTriple,
  readDependencies,
  readMachOCurrentVersion,
  readUtf16FileVersion,
  removeUnpinnedRuntimeFiles,
  requiredNativeFiles,
  validateNativePayload,
};
