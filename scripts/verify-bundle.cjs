// Verify Foundry Local native binaries are present for packaging / after build.
// Fails hard when foundry_local is missing — that is the
// FoundryLocalCorePath error mode in release installs.

'use strict';

const fs = require('fs');
const path = require('path');
const { validateKoffiNative } = require('./stage-koffi-native.cjs');
const { isStrictSemver } = require('./release-metadata.cjs');
const { validateSidecarResources } = require('./sidecar-resource-validation.cjs');
const {
  describeInvalidNativeFile,
  platformKeyForTriple,
  validateNativePayload,
} = require('./foundry-native-payload.cjs');
const { versionMetadataPath } = require('./node-bundle-metadata.cjs');

const root = path.resolve(__dirname, '..');

// Release builds run `tauri build --target <triple>`, which puts output under
// target/<triple>/release instead of target/release. Without --target the
// staging and installer checks below silently find nothing and "pass".
function parseArgs(argv) {
  let target = process.env.FLINT_VERIFY_TARGET || null;
  let requireBuild = false;
  let version = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--target') {
      target = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--target=')) {
      target = arg.slice('--target='.length);
    } else if (arg === '--require-build') {
      requireBuild = true;
    } else if (arg === '--version') {
      version = argv[++i];
      if (!isStrictSemver(version)) throw new Error('--version requires a valid semver version.');
    }
  }
  return { target: target || null, requireBuild, version };
}

const { target: buildTarget, requireBuild, version: buildVersion } = parseArgs(process.argv.slice(2));
const targetPlatformKey = buildTarget ? platformKeyForTriple(buildTarget) : null;
if (buildTarget && !targetPlatformKey) {
  console.error(`Unknown --target triple: ${buildTarget}`);
  process.exit(1);
}
const releaseDir = buildTarget
  ? path.join(root, 'src-tauri', 'target', buildTarget, 'release')
  : path.join(root, 'src-tauri', 'target', 'release');

const platformKey =
  targetPlatformKey ||
  `${process.platform}-${process.arch}`;

let failed = false;

function ok(msg) {
  console.log(`  ✓ ${msg}`);
}

function bad(msg) {
  console.error(`  ✗ ${msg}`);
  failed = true;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function checkPayloadAt(label, dir) {
  let validation;
  try {
    validation = validateNativePayload(dir, platformKey);
  } catch (error) {
    bad(`${label}: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
  for (const file of validation.invalid) {
    bad(
      `${label}: ${path.relative(root, file.filePath)} is ${describeInvalidNativeFile(file)}`,
    );
  }
  if (validation.invalid.length === 0) {
    ok(`${label}: complete ${platformKey} native payload (${validation.files.length} files)`);
  }
  return validation.files;
}

function checkKoffiAt(label, koffiRoot, nativeRoot) {
  if (platformKey !== 'win32-x64') return;
  try {
    validateKoffiNative(koffiRoot, nativeRoot, platformKey);
    ok(`${label}: Windows x64 koffi CUDA binding`);
  } catch (error) {
    bad(`${label}: ${error.message}`);
  }
}

console.log('Verifying Foundry Local SDK packaging prerequisites...');
console.log(`Platform: ${platformKey}`);
checkKoffiAt(
  'koffi staging',
  path.join(root, 'node_modules', 'koffi'),
  path.join(root, 'runtime', 'koffi-stage', '@koromix'),
);

const requiredSidecarSources = ['web-tool.js', 'web-address-policy.js', 'chat-parameter-policy.js', 'embedding-encoding.js'];
for (const file of requiredSidecarSources) {
  if (!fs.existsSync(path.join(root, 'sidecar', file))) {
    bad(`missing sidecar/${file}`);
  } else {
    ok(`sidecar runtime source: sidecar/${file}`);
  }
}

// --- Bundled Node (Spike A: Tauri externalBin binaries/node) ---
function hostTripleForNode() {
  const { platform, arch } = process;
  if (platform === 'win32' && arch === 'x64') return 'x86_64-pc-windows-msvc';
  if (platform === 'win32' && arch === 'arm64') return 'aarch64-pc-windows-msvc';
  if (platform === 'darwin' && arch === 'arm64') return 'aarch64-apple-darwin';
  if (platform === 'darwin' && arch === 'x64') return 'x86_64-apple-darwin';
  if (platform === 'linux' && arch === 'x64') return 'x86_64-unknown-linux-gnu';
  if (platform === 'linux' && arch === 'arm64') return 'aarch64-unknown-linux-gnu';
  return null;
}

console.log('Checking bundled Node runtime (externalBin)...');
const triple = buildTarget || hostTripleForNode();
const nodeExt = triple?.includes('windows') ? '.exe' : '';
const nodeBin = triple
  ? path.join(root, 'src-tauri', 'binaries', `node-${triple}${nodeExt}`)
  : null;
const nodeVerFile = triple
  ? versionMetadataPath(path.join(root, 'src-tauri', 'binaries'), triple)
  : null;
if (!triple) {
  bad(`unsupported platform for bundled Node: ${process.platform}-${process.arch}`);
} else if (!fs.existsSync(nodeBin)) {
  bad(
    `missing ${path.relative(root, nodeBin)} — run: npm run ensure:node`,
  );
} else {
  const st = fs.statSync(nodeBin);
  const mb = st.size / (1024 * 1024);
  if (mb < 20) {
    bad(`${path.relative(root, nodeBin)} is only ${mb.toFixed(1)} MB (expected full Node binary)`);
  } else {
    ok(`bundled Node: ${path.relative(root, nodeBin)} (${mb.toFixed(1)} MB)`);
  }
  if (fs.existsSync(nodeVerFile)) {
    ok(`${path.basename(nodeVerFile)}: ${fs.readFileSync(nodeVerFile, 'utf8').trim()}`);
  } else {
    bad(`missing ${path.relative(root, nodeVerFile)}`);
  }
}

const sdkRoot = path.join(root, 'node_modules', 'foundry-local-sdk');
let expectedFiles = [];
if (!fs.existsSync(sdkRoot)) {
  bad('node_modules/foundry-local-sdk not installed — run npm install');
} else {
  expectedFiles = checkPayloadAt('node_modules', sdkRoot);
}

// macOS resources are inside the .app; Windows stages them beside the executable.
const resourceDir = platformKey.startsWith('darwin-')
  ? path.join(releaseDir, 'bundle', 'macos', 'Flint.app', 'Contents', 'Resources')
  : releaseDir;
const stagedSdk = path.join(resourceDir, 'foundry-local-sdk');
const nsiPath = path.join(releaseDir, 'nsis', 'x64', 'installer.nsi');
const wixPath = path.join(releaseDir, 'wix', 'x64', 'main.wxs');
if (fs.existsSync(releaseDir)) {
  const looseResources = fs.existsSync(stagedSdk) ||
    fs.existsSync(path.join(resourceDir, 'sidecar')) ||
    fs.existsSync(path.join(resourceDir, 'koffi'));
  if (platformKey === 'win32-x64' && !looseResources) {
    // Tauri can package directly from source paths without copying resources beside the exe.
    console.log('Checking Windows installer resource manifests (no loose release resources)...');
  } else {
    console.log(`Checking bundled resources (${path.relative(root, resourceDir)})...`);
    checkKoffiAt('bundled resources', path.join(resourceDir, 'koffi'), path.join(resourceDir, '@koromix'));
    for (const file of requiredSidecarSources) {
      if (!fs.existsSync(path.join(resourceDir, 'sidecar', file))) {
        bad(`bundled resources missing sidecar/${file}`);
      } else {
        ok(`bundled resources include sidecar/${file}`);
      }
    }
    try {
      const validation = validateSidecarResources(path.join(root, 'sidecar'), path.join(resourceDir, 'sidecar'));
      for (const file of validation.invalid) {
        bad(`bundled sidecar/${file.relativePath} is ${file.reason}; refresh staged resources before qualification`);
      }
      if (validation.invalid.length === 0) {
        ok(`bundled sidecar matches current runtime source (${validation.files.length} files)`);
      }
    } catch (error) {
      bad(`bundled sidecar validation failed: ${error.message}`);
    }
    if (!fs.existsSync(stagedSdk)) {
      bad(
        `no bundled foundry-local-sdk under ${path.relative(root, resourceDir)} — run tauri build`
      );
    } else {
      checkPayloadAt(
        `bundled resources (${path.relative(root, stagedSdk)})`,
        stagedSdk,
      );
    }
  }

  // Prefer definitive checks; size is only a coarse safety net.
  // NSIS compresses much better than MSI (good builds: MSI ~24MB, NSIS ~17MB;
  // broken without core: MSI ~6MB, NSIS ~4MB).
  let appVersion = buildVersion;
  if (!appVersion) {
    try {
      appVersion = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
    } catch {
      /* ignore */
    }
  }
  const versionNeedle = appVersion ? `_${appVersion}_` : null;

  // Tauri-generated WiX/NSIS manifests list the files each Windows installer consumes.
  const manifests = [
    ['MSI', wixPath],
    ['NSIS', nsiPath],
  ].filter(([, file]) => fs.existsSync(file));
  if (platformKey === 'win32-x64' && !looseResources && manifests.length === 0) {
    bad('no Windows installer resource manifest found; cannot verify bundled resources');
  }
  for (const [label, manifestPath] of manifests) {
    const manifest = fs.readFileSync(manifestPath, 'utf8');
    const requiredPaths = [
      ...requiredSidecarSources.map((file) => `sidecar/${file}`),
      ...expectedFiles.map((file) => `prebuilds/${platformKey}/${file.name}`),
      '@koromix/koffi-win32-x64/package.json',
    ];
    for (const file of requiredPaths) {
      const fileRe = new RegExp(file.split('/').map(escapeRegExp).join('[\\\\/]'), 'i');
      if (fileRe.test(manifest)) {
        ok(`${label} script includes ${file}`);
      } else {
        bad(`${label} script missing ${file}: ${path.relative(root, manifestPath)}`);
      }
    }
  }
  if (!fs.existsSync(nsiPath)) {
    console.log('  (no installer.nsi yet — skipped NSIS file-list check)');
  }

  function checkInstallers(dir, ext, minMb) {
    if (!fs.existsSync(dir)) return 0;
    let names = fs.readdirSync(dir).filter((f) => f.endsWith(ext));
    if (versionNeedle) {
      const matched = names.filter((f) => f.includes(versionNeedle));
      if (matched.length) names = matched;
      else {
        console.log(`  (no ${ext} for version ${appVersion} in ${path.relative(root, dir)})`);
        return 0;
      }
    }
    for (const name of names) {
      const p = path.join(dir, name);
      const mb = fs.statSync(p).size / (1024 * 1024);
      if (mb < minMb) {
        bad(
          `${name} is only ${mb.toFixed(1)} MB (min ${minMb} MB) — native Foundry core was almost certainly not packaged. Rebuild after ensure-foundry-native.`
        );
      } else {
        ok(`${name}: ${mb.toFixed(1)} MB`);
      }
    }
    return names.length;
  }

  // MSI: looser compression → higher floor. NSIS: solid LZMA → lower floor.
  let installerCount = 0;
  installerCount += checkInstallers(path.join(releaseDir, 'bundle', 'msi'), '.msi', 20);
  installerCount += checkInstallers(path.join(releaseDir, 'bundle', 'nsis'), '.exe', 12);
  installerCount += checkInstallers(path.join(releaseDir, 'bundle', 'dmg'), '.dmg', 12);

  if (requireBuild && installerCount === 0) {
    bad(
      `--require-build: no installers found under ${path.relative(root, path.join(releaseDir, 'bundle'))}`
    );
  }
} else if (requireBuild) {
  bad(
    `--require-build: no release build at ${path.relative(root, releaseDir)}` +
      (buildTarget ? '' : ' (pass --target <triple> if this was a --target build)')
  );
} else {
  console.log(
    `No release build under ${path.relative(root, releaseDir)} — skipped staging/installer checks.`
  );
}

if (failed) {
  console.error('\nVerification FAILED. Fix with:');
  console.error('  npm run ensure:node');
  console.error('  node scripts/ensure-foundry-native.cjs');
  console.error('  npm run stage:koffi');
  console.error('  npm run tauri:build:local');
  console.error('  npm run verify:bundle');
  process.exit(1);
}

console.log('\nVerification passed.');
