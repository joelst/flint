// Download a pinned Node.js binary and stage it as a Tauri externalBin sidecar.
//
// Output (gitignored):
//   src-tauri/binaries/node-<target-triple>[.exe]
//   src-tauri/binaries/node-<target-triple>.VERSION   (the staged version)
//   src-tauri/binaries/node-<target-triple>.SHA256    (the pinned archive digest it came from)
//
// Usage:
//   node scripts/ensure-bundled-node.cjs
//   node scripts/ensure-bundled-node.cjs --target x86_64-pc-windows-msvc
//   node scripts/ensure-bundled-node.cjs --force
//   node scripts/ensure-bundled-node.cjs --update-pins 26.15.1   (bump: rewrites the pins)
//
// Env:
//   NODE_BUNDLE_VERSION=26.15.1  (only for versions that have pins in scripts/node-bundle-pins.json)
//   NODE_BUNDLE_DOWNLOAD_TIMEOUT_MS=120000  (per request; default 120s)
//   TAURI_ENV_TARGET_TRIPLE when set by `tauri build --target …`
//
// Security:
//   - HTTPS only (including redirects); never follows http://
//   - Per-request timeout
//   - Verifies the archive SHA-256 against the digest committed in scripts/node-bundle-pins.json
//     before extracting. nodejs.org's SHASUMS256.txt comes from the same origin as the archive,
//     so it is only cross-checked against the pin, never trusted on its own.
//   - Refuses a version with no pin, a SHASUMS256.txt that disagrees with the pin, and an archive
//     whose hash differs from the pin.

'use strict';

const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { URL } = require('url');
const { execFileSync, spawnSync } = require('child_process');
const { createWriteStream } = require('fs');
const { alreadyStaged, digestMetadataPath, versionMetadataPath } = require('./node-bundle-metadata.cjs');

const root = path.resolve(__dirname, '..');
const DEFAULT_BINARIES_DIR = path.join(root, 'src-tauri', 'binaries');
const DEFAULT_STAGING_ROOT = path.join(root, 'runtime', 'node-staging');

/**
 * The bundled Node release (`version`) and the SHA-256 of every archive this script can
 * download, keyed by archive file name. NODE_BUNDLE_VERSION can only select a version whose
 * archives are pinned here.
 */
const PINS_PATH = path.join(__dirname, 'node-bundle-pins.json');
const PINS_LABEL = 'scripts/node-bundle-pins.json';

/** Per HTTPS request timeout (ms). Large archives need headroom on slow links. */
const DOWNLOAD_TIMEOUT_MS = Math.max(
  10_000,
  Number(process.env.NODE_BUNDLE_DOWNLOAD_TIMEOUT_MS) || 120_000,
);

const MAX_REDIRECTS = 5;

const TRIPLE_TO_NODE_DIST = {
  'x86_64-pc-windows-msvc': { dist: 'win-x64', archive: 'zip', binary: 'node.exe', outExt: '.exe' },
  'aarch64-pc-windows-msvc': { dist: 'win-arm64', archive: 'zip', binary: 'node.exe', outExt: '.exe' },
  'x86_64-apple-darwin': { dist: 'darwin-x64', archive: 'tar.gz', binary: 'bin/node', outExt: '' },
  'aarch64-apple-darwin': { dist: 'darwin-arm64', archive: 'tar.gz', binary: 'bin/node', outExt: '' },
  'x86_64-unknown-linux-gnu': { dist: 'linux-x64', archive: 'tar.xz', binary: 'bin/node', outExt: '' },
  'aarch64-unknown-linux-gnu': { dist: 'linux-arm64', archive: 'tar.xz', binary: 'bin/node', outExt: '' },
};

function hostTriple(platform = process.platform, arch = process.arch) {
  if (platform === 'win32' && arch === 'x64') return 'x86_64-pc-windows-msvc';
  if (platform === 'win32' && arch === 'arm64') return 'aarch64-pc-windows-msvc';
  if (platform === 'darwin' && arch === 'arm64') return 'aarch64-apple-darwin';
  if (platform === 'darwin' && arch === 'x64') return 'x86_64-apple-darwin';
  if (platform === 'linux' && arch === 'x64') return 'x86_64-unknown-linux-gnu';
  if (platform === 'linux' && arch === 'arm64') return 'aarch64-unknown-linux-gnu';
  throw new Error(`Unsupported host for bundled Node: ${platform}-${arch}`);
}

function parseArgs(argv, env = process.env) {
  let target = env.TAURI_ENV_TARGET_TRIPLE || null;
  let force = false;
  let updatePins = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--force') force = true;
    else if (a === '--target' && argv[i + 1]) {
      target = argv[++i];
    } else if (a.startsWith('--target=')) {
      target = a.slice('--target='.length);
    } else if (a === '--update-pins') {
      updatePins = argv[++i] ?? '';
    } else if (a.startsWith('--update-pins=')) {
      updatePins = a.slice('--update-pins='.length);
    }
  }
  return { target, force, updatePins };
}

function distUrl(version, distKey, archive) {
  const base = `node-v${version}-${distKey}`;
  const file = archive === 'zip' ? `${base}.zip` : `${base}.${archive}`;
  return {
    url: `https://nodejs.org/dist/v${version}/${file}`,
    shasumsUrl: `https://nodejs.org/dist/v${version}/SHASUMS256.txt`,
    fileName: file,
    folderName: base,
  };
}

/**
 * Parse and require an absolute https: URL. Rejects http and other schemes.
 * @returns {URL}
 */
function assertHttpsUrl(urlString, context) {
  let u;
  try {
    u = new URL(urlString);
  } catch {
    throw new Error(`Invalid URL (${context}): ${urlString}`);
  }
  if (u.protocol !== 'https:') {
    throw new Error(
      `Refusing non-HTTPS URL (${context}): ${urlString} (protocol=${u.protocol})`,
    );
  }
  return u;
}

/**
 * HTTPS GET to a file on disk. Follows redirects only when the next hop is HTTPS.
 */
function downloadHttpsToFile(urlString, dest, redirectCount = 0) {
  const u = assertHttpsUrl(urlString, 'download');
  if (redirectCount > MAX_REDIRECTS) {
    return Promise.reject(new Error(`Too many HTTPS redirects (>${MAX_REDIRECTS}) for ${urlString}`));
  }

  return new Promise((resolve, reject) => {
    const req = https.get(
      u,
      {
        headers: { 'User-Agent': 'flint-ensure-bundled-node' },
        timeout: DOWNLOAD_TIMEOUT_MS,
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          let nextHref;
          try {
            nextHref = new URL(res.headers.location, u).href;
          } catch {
            reject(new Error(`Bad redirect Location from ${urlString}: ${res.headers.location}`));
            return;
          }
          // Enforce HTTPS on the resolved redirect target before following.
          try {
            assertHttpsUrl(nextHref, 'redirect');
          } catch (e) {
            reject(e);
            return;
          }
          downloadHttpsToFile(nextHref, dest, redirectCount + 1).then(resolve, reject);
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`GET ${urlString} → HTTP ${res.statusCode}`));
          return;
        }
        const out = createWriteStream(dest);
        res.pipe(out);
        out.on('finish', () => out.close((err) => (err ? reject(err) : resolve(dest))));
        out.on('error', reject);
        res.on('error', reject);
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error(`Download timed out after ${DOWNLOAD_TIMEOUT_MS}ms: ${urlString}`));
    });
    req.on('error', reject);
  });
}

/**
 * HTTPS GET entire body as utf8 string (for SHASUMS256.txt).
 */
function downloadHttpsText(urlString, redirectCount = 0) {
  const u = assertHttpsUrl(urlString, 'download-text');
  if (redirectCount > MAX_REDIRECTS) {
    return Promise.reject(new Error(`Too many HTTPS redirects (>${MAX_REDIRECTS}) for ${urlString}`));
  }

  return new Promise((resolve, reject) => {
    const req = https.get(
      u,
      {
        headers: { 'User-Agent': 'flint-ensure-bundled-node' },
        timeout: DOWNLOAD_TIMEOUT_MS,
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          let nextHref;
          try {
            nextHref = new URL(res.headers.location, u).href;
          } catch {
            reject(new Error(`Bad redirect Location from ${urlString}: ${res.headers.location}`));
            return;
          }
          try {
            assertHttpsUrl(nextHref, 'redirect');
          } catch (e) {
            reject(e);
            return;
          }
          downloadHttpsText(nextHref, redirectCount + 1).then(resolve, reject);
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`GET ${urlString} → HTTP ${res.statusCode}`));
          return;
        }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        res.on('error', reject);
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error(`Download timed out after ${DOWNLOAD_TIMEOUT_MS}ms: ${urlString}`));
    });
    req.on('error', reject);
  });
}

/** SHA-256 hex digest of a file (streaming). */
function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(1024 * 1024);
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

/**
 * Parse official SHASUMS256.txt and return expected hex digest for fileName.
 * Lines: `<64-hex>  <filename>` (two spaces per Node dist convention).
 */
function expectedSha256FromSums(sumsText, fileName) {
  for (const line of sumsText.split(/\r?\n/)) {
    const m = line.match(/^([a-fA-F0-9]{64})\s+(\S+)\s*$/);
    if (m && m[2] === fileName) {
      return m[1].toLowerCase();
    }
  }
  throw new Error(`No SHASUMS256 entry for ${fileName}`);
}

/** Load the committed pins and check their shape. */
function readPins(pinsPath = PINS_PATH) {
  let pins;
  try {
    pins = JSON.parse(fs.readFileSync(pinsPath, 'utf8'));
  } catch (err) {
    throw new Error(`Cannot read ${PINS_LABEL}: ${err.message}`);
  }
  const shaped =
    typeof pins?.version === 'string' &&
    typeof pins.sha256 === 'object' &&
    pins.sha256 !== null &&
    !Array.isArray(pins.sha256);
  if (!shaped) {
    throw new Error(
      `${PINS_LABEL} must look like {"version": "26.15.1", "sha256": {"<archive file>": "<64 hex digits>"}}`,
    );
  }
  return pins;
}

/** The pinned lowercase SHA-256 for an archive, or a refusal that says where to add it. */
function pinnedSha256(pins, fileName, version) {
  const pinned = Object.hasOwn(pins.sha256, fileName) ? pins.sha256[fileName] : undefined;
  if (pinned === undefined) {
    throw new Error(
      `No pinned SHA-256 for ${fileName}. Refusing to download Node v${version}: ` +
        `add its digests to ${PINS_LABEL} (npm run ensure:node -- --update-pins ${version}).`,
    );
  }
  if (typeof pinned !== 'string' || !/^[0-9a-f]{64}$/i.test(pinned)) {
    throw new Error(`The pinned SHA-256 for ${fileName} in ${PINS_LABEL} is not a 64-digit hex string.`);
  }
  return pinned.toLowerCase();
}

/** nodejs.org serves SHASUMS256.txt from the archive's origin, so it may only confirm the pin. */
function assertShasumsMatchPin(sumsText, fileName, pinned) {
  const listed = expectedSha256FromSums(sumsText, fileName);
  if (listed !== pinned) {
    throw new Error(
      `SHASUMS256.txt lists ${listed} for ${fileName} but ${PINS_LABEL} pins ${pinned}. ` +
        'Refusing to download. If Node republished this release, check the new digest against ' +
        'the GPG-signed SHASUMS256.txt.asc before updating the pin.',
    );
  }
}

function verifyArchiveSha256(archivePath, fileName, pinned) {
  const actual = sha256File(archivePath);
  if (actual !== pinned) {
    throw new Error(
      `SHA-256 mismatch for ${fileName}: pinned ${pinned} (${PINS_LABEL}), got ${actual}. Refusing to extract.`,
    );
  }
  return pinned;
}

function extractZipWindows(zipPath, destDir, exec = execFileSync) {
  fs.mkdirSync(destDir, { recursive: true });
  // Under a pwsh parent (GitHub's Windows `run:` shell), PSModulePath lists the
  // PowerShell 7 modules first. Windows PowerShell then loads the PS7 Archive
  // module, whose Expand-Archive fails on .NET Framework with a non-terminating
  // error, so the exit code stays 0 and nothing is extracted. Let Windows
  // PowerShell rebuild its own module path, and make any error fatal.
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === 'psmodulepath') delete env[key];
  }
  exec(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `$ErrorActionPreference = 'Stop'; Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`,
    ],
    { stdio: 'inherit', env },
  );
}

function extractTar(archivePath, destDir, kind, spawn = spawnSync) {
  fs.mkdirSync(destDir, { recursive: true });
  const args =
    kind === 'tar.xz'
      ? ['-xJf', archivePath, '-C', destDir]
      : ['-xzf', archivePath, '-C', destDir];
  const r = spawn('tar', args, { stdio: 'inherit' });
  if (r.status !== 0) {
    throw new Error(`tar extract failed for ${archivePath} (exit ${r.status})`);
  }
}

function outputBinaryPath(binariesDir, triple, outExt) {
  return path.join(binariesDir, `node-${triple}${outExt}`);
}

function extractArchive(archivePath, extractDir, kind, platform = process.platform, runners = {}) {
  const { exec = execFileSync, spawn = spawnSync } = runners;
  if (kind === 'zip') {
    if (platform === 'win32') {
      extractZipWindows(archivePath, extractDir, exec);
    } else {
      const r = spawn('tar', ['-xf', archivePath, '-C', extractDir], { stdio: 'inherit' });
      if (r.status !== 0) {
        throw new Error('Failed to extract Node zip (need unzip/tar)');
      }
    }
  } else {
    extractTar(archivePath, extractDir, kind, spawn);
  }
}

const defaultIo = {
  downloadText: downloadHttpsText,
  downloadFile: downloadHttpsToFile,
  extract: extractArchive,
  log: console.log,
};

/**
 * Download, verify and stage one Node archive. `io` is injectable so tests never touch the network.
 * @returns {Promise<{ skipped: boolean, outPath: string }>}
 */
async function stageBundledNode(options, io = defaultIo) {
  const {
    target,
    force = false,
    version,
    pins,
    binariesDir = DEFAULT_BINARIES_DIR,
    stagingRoot = DEFAULT_STAGING_ROOT,
    platform = process.platform,
  } = options;
  const { downloadText, downloadFile, extract, log } = io;
  const mapping = TRIPLE_TO_NODE_DIST[target];
  if (!mapping) {
    throw new Error(
      `Unknown target triple: ${target}\nSupported: ${Object.keys(TRIPLE_TO_NODE_DIST).join(', ')}`,
    );
  }

  const { url, shasumsUrl, fileName, folderName } = distUrl(
    version,
    mapping.dist,
    mapping.archive,
  );
  // Before the skip check, so a version without a pin never stages or passes as staged.
  const pinned = pinnedSha256(pins, fileName, version);

  const outPath = outputBinaryPath(binariesDir, target, mapping.outExt);
  fs.mkdirSync(binariesDir, { recursive: true });

  if (!force && alreadyStaged(outPath, binariesDir, target, version, pinned)) {
    const st = fs.statSync(outPath);
    log(
      `Bundled Node already staged: ${path.relative(root, outPath)} (${(st.size / (1024 * 1024)).toFixed(1)} MB, v${version})`,
    );
    return { skipped: true, outPath };
  }

  fs.mkdirSync(stagingRoot, { recursive: true });
  const archivePath = path.join(stagingRoot, fileName);
  const extractDir = path.join(stagingRoot, `extract-${target}`);
  const sumsPath = path.join(stagingRoot, `SHASUMS256-v${version}.txt`);

  log(`Fetching Node v${version} for ${target}…`);
  log(`  archive:  ${url}`);
  log(`  checksum: ${shasumsUrl}`);
  log(`  timeout:  ${DOWNLOAD_TIMEOUT_MS}ms per request (HTTPS only)`);

  log('  downloading SHASUMS256.txt…');
  const sumsText = await downloadText(shasumsUrl);
  fs.writeFileSync(sumsPath, sumsText, 'utf8');
  assertShasumsMatchPin(sumsText, fileName, pinned);

  log(`  downloading ${fileName}…`);
  await downloadFile(url, archivePath);
  const archMb = fs.statSync(archivePath).size / (1024 * 1024);
  log(`  downloaded ${archMb.toFixed(1)} MB → ${path.relative(root, archivePath)}`);

  const digest = verifyArchiveSha256(archivePath, fileName, pinned);
  log(`  ✓ SHA-256 matches the pin (${digest.slice(0, 12)}…)`);

  if (fs.existsSync(extractDir)) {
    fs.rmSync(extractDir, { recursive: true, force: true });
  }
  fs.mkdirSync(extractDir, { recursive: true });

  await extract(archivePath, extractDir, mapping.archive, platform);

  const extractedBinary = path.join(extractDir, folderName, mapping.binary);
  const altBinary = path.join(extractDir, mapping.binary);
  let sourceBinary = null;
  if (fs.existsSync(extractedBinary)) sourceBinary = extractedBinary;
  else if (fs.existsSync(altBinary)) sourceBinary = altBinary;
  else {
    const walk = (dir, depth) => {
      if (depth > 3 || sourceBinary) return;
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        const p = path.join(dir, ent.name);
        if (ent.isFile() && (ent.name === 'node.exe' || ent.name === 'node')) {
          sourceBinary = p;
          return;
        }
        if (ent.isDirectory()) walk(p, depth + 1);
      }
    };
    walk(extractDir, 0);
  }

  if (!sourceBinary || !fs.existsSync(sourceBinary)) {
    throw new Error(`Could not find Node binary inside archive (looked for ${mapping.binary})`);
  }

  fs.copyFileSync(sourceBinary, outPath);
  if (platform !== 'win32') {
    try {
      fs.chmodSync(outPath, 0o755);
    } catch {
      /* ignore */
    }
  }

  fs.writeFileSync(versionMetadataPath(binariesDir, target), `${version}\n`, 'utf8');
  fs.writeFileSync(digestMetadataPath(binariesDir, target), `${digest}\n`, 'utf8');
  fs.writeFileSync(
    path.join(binariesDir, `node-${target}.README.txt`),
    [
      'Generated by scripts/ensure-bundled-node.cjs — do not commit node-* binaries.',
      `Node version: ${version}`,
      `Target: ${target}`,
      `Archive SHA-256: ${digest}`,
      'Tauri externalBin name: binaries/node',
      `Download: HTTPS-only; archive SHA-256 pinned in ${PINS_LABEL}`,
      '',
    ].join('\n'),
    'utf8',
  );

  const outMb = fs.statSync(outPath).size / (1024 * 1024);
  log(`Staged ${path.relative(root, outPath)} (${outMb.toFixed(1)} MB)`);
  log('Done. Tauri externalBin key: binaries/node');
  return { skipped: false, outPath };
}

/**
 * Rewrite the pins for `version`: download every archive this script can stage, hash it, and
 * write the digests only when each equals the one SHASUMS256.txt lists. nodejs.org serves both
 * from one origin, so the diff still needs an independent check (the GPG-signed SHASUMS256.txt.asc).
 */
async function updatePins(version, options = {}, io = defaultIo) {
  const { pinsPath = PINS_PATH, stagingRoot = DEFAULT_STAGING_ROOT } = options;
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error(`--update-pins needs a Node version such as 26.15.1 (got "${version}")`);
  }
  const archives = Object.values(TRIPLE_TO_NODE_DIST).map((m) =>
    distUrl(version, m.dist, m.archive),
  );
  io.log(`Pinning Node v${version}: downloading and hashing ${archives.length} archives…`);
  const sumsText = await io.downloadText(archives[0].shasumsUrl);
  fs.mkdirSync(stagingRoot, { recursive: true });
  // A directory of its own: stageBundledNode verifies and then extracts the archive of the same name
  // in stagingRoot, so a pin update must neither overwrite nor delete anything there.
  const workDir = fs.mkdtempSync(path.join(stagingRoot, 'update-pins-'));
  const sha256 = {};
  try {
    for (const { url, fileName } of archives) {
      const listed = expectedSha256FromSums(sumsText, fileName);
      const archivePath = path.join(workDir, fileName);
      await io.downloadFile(url, archivePath);
      const actual = sha256File(archivePath);
      fs.rmSync(archivePath, { force: true });
      if (actual !== listed) {
        throw new Error(
          `SHASUMS256.txt lists ${listed} for ${fileName} but the download hashes to ${actual}. ${PINS_LABEL} was not changed.`,
        );
      }
      sha256[fileName] = actual;
      io.log(`  ${actual}  ${fileName}`);
    }
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
  fs.writeFileSync(pinsPath, `${JSON.stringify({ version, sha256 }, null, 2)}\n`, 'utf8');
  io.log(`Wrote ${PINS_LABEL}. Verify the digests against the signed SHASUMS256.txt.asc before committing.`);
  io.log(`Then update v${version} in the bundled-node cache keys of ci.yml.`);
}

async function main(argv = process.argv.slice(2), env = process.env, io = defaultIo, paths = {}) {
  const args = parseArgs(argv, env);
  const { pinsPath = PINS_PATH, ...dirs } = paths;
  if (args.updatePins !== null) {
    await updatePins(args.updatePins, { pinsPath, stagingRoot: dirs.stagingRoot }, io);
    return;
  }
  const pins = readPins(pinsPath);
  await stageBundledNode(
    {
      ...dirs,
      target: args.target || hostTriple(),
      force: args.force,
      version: env.NODE_BUNDLE_VERSION || pins.version,
      pins,
    },
    io,
  );
}

module.exports = {
  PINS_PATH,
  TRIPLE_TO_NODE_DIST,
  assertHttpsUrl,
  assertShasumsMatchPin,
  distUrl,
  downloadHttpsText,
  downloadHttpsToFile,
  expectedSha256FromSums,
  extractArchive,
  extractTar,
  extractZipWindows,
  hostTriple,
  main,
  parseArgs,
  pinnedSha256,
  readPins,
  sha256File,
  stageBundledNode,
  updatePins,
  verifyArchiveSha256,
};

/* v8 ignore start -- command-line entrypoint, run by `npm run ensure:node` */
if (require.main === module) {
  main().catch((err) => {
    console.error(err?.stack || err);
    process.exit(1);
  });
}
/* v8 ignore stop */
