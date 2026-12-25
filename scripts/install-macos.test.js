// @vitest-environment node
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// Runs scripts/install-macos.sh under bash the documented way (script text on stdin)
// against stub executables for the macOS and network tools, so no test touches
// /Applications or GitHub. What the stubs cannot show is listed in the PR notes.

const SCRIPT_PATH = path.join(import.meta.dirname, 'install-macos.sh');
const scriptText = fs.readFileSync(SCRIPT_PATH, 'utf8');
const REPO = 'joelst/flint';
const API = `https://api.github.com/repos/${REPO}/releases`;
const DOWNLOADS = `https://github.com/${REPO}/releases/download`;
const API_LATEST = `${API}/latest`;
const apiTag = (tag) => `${API}/tags/${tag}`;
const assetUrl = (tag) => `${DOWNLOADS}/${tag}/Flint_aarch64.app.tar.gz`;
const TOKEN = 'ghs_flintInstallerTestToken0123456789';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });

function findBash() {
  if (process.platform !== 'win32') {
    return spawnSync('bash', ['--version'], { stdio: 'ignore' }).status === 0 ? 'bash' : null;
  }
  // Git for Windows' MSYS bash only: the bash.exe in System32 is WSL and cannot run these
  // stubs, and Git's bin\bash.exe launcher puts its own directories ahead of PATH, which
  // would shadow the stubs.
  const roots = [
    process.env.ProgramFiles,
    process.env['ProgramFiles(x86)'],
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs'),
  ];
  return (
    roots
      .filter(Boolean)
      .map((root) => path.join(root, 'Git', 'usr', 'bin', 'bash.exe'))
      .find((candidate) => fs.existsSync(candidate)) ?? null
  );
}

const bash = findBash();
const toForward = (p) => p.replace(/\\/g, '/');
const toPosix = (p) =>
  process.platform === 'win32' ? toForward(p).replace(/^([A-Za-z]):/, (_, drive) => `/${drive.toLowerCase()}`) : p;

// chmod cannot make a directory unwritable on Windows, or for root, so ask the same bash.
const canMakeDirUnwritable = (() => {
  if (!bash) return false;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flint-install-probe-'));
  try {
    fs.chmodSync(dir, 0o555);
    return spawnSync(bash, ['-c', '[ -w "$1" ]', '_', toPosix(dir)]).status === 1;
  } finally {
    fs.chmodSync(dir, 0o755);
    fs.rmSync(dir, { recursive: true, force: true });
  }
})();

const STUBS = {
  uname: `#!/bin/sh
case "$1" in
  -m) echo "$STUB_UNAME_M" ;;
  -r) echo "$STUB_UNAME_R" ;;
  *) echo "stub uname: unexpected arguments: $*" >&2; exit 2 ;;
esac
`,
  sw_vers: `#!/bin/sh
[ "$1" = "-productVersion" ] || { echo "stub sw_vers: unexpected arguments: $*" >&2; exit 2; }
echo "$STUB_MACOS_VERSION"
`,
  shasum: `#!/bin/sh
{ [ "$1" = "-a" ] && [ "$2" = "256" ]; } || { echo "stub shasum: unexpected arguments: $*" >&2; exit 2; }
if [ -x /usr/bin/shasum ]; then exec /usr/bin/shasum -a 256 "$3"; fi
exec sha256sum "$3"
`,
  xattr: `#!/bin/sh
echo "xattr $*" >> "$STUB_LOG"
`,
  osascript: `#!/bin/sh
exec "$STUB_NODE" "$STUB_OSASCRIPT_JS" "$@"
`,
  curl: `#!/bin/sh
echo "curl-call" >> "$STUB_LOG"
out=""
url=""
header_from_stdin=""
while [ "$#" -gt 0 ]; do
  echo "curl-arg $1" >> "$STUB_LOG"
  case "$1" in
    -o) out="$2"; echo "curl-arg $2" >> "$STUB_LOG"; shift 2 ;;
    --proto) echo "curl-arg $2" >> "$STUB_LOG"; shift 2 ;;
    -H)
      echo "curl-arg $2" >> "$STUB_LOG"
      if [ "$2" = "@-" ]; then header_from_stdin=1; fi
      shift 2
      ;;
    -*) shift ;;
    *) url="$1"; shift ;;
  esac
done
if [ -n "$header_from_stdin" ]; then
  while IFS= read -r line || [ -n "$line" ]; do echo "curl-stdin $line" >> "$STUB_LOG"; done
fi
key=$(printf '%s' "$url" | sed -e 's#^https://##' -e 's#[^A-Za-z0-9]#_#g')
fixture="$STUB_FIXTURES/$key"
if [ ! -f "$fixture" ]; then
  echo "curl: (22) The requested URL returned error: 404" >&2
  exit 22
fi
if [ -n "$out" ]; then cp "$fixture" "$out"; else cat "$fixture"; fi
`,
};

// Git for Windows' tar cannot always fork its own gzip (an MSYS "Loaded to different
// address" fork failure seen on some machines), so decompress in the shell there.
if (process.platform === 'win32') {
  STUBS.tar = `#!/bin/sh
{ [ "$1" = "-xzf" ] && [ "$3" = "-C" ]; } || { echo "stub tar: unexpected arguments: $*" >&2; exit 2; }
gzip -dc "$2" | /usr/bin/tar -xf - -C "$4"
`;
}

// Evaluates the script given to osascript in a context with no ObjC bridge, as the
// installer's parser needs none, and prints what run(argv) returns.
const OSASCRIPT_EMULATOR = `
const vm = require('node:vm');
const args = process.argv.slice(2);
let source = '';
const rest = [];
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '-l') i += 1;
  else if (args[i] === '-e') { i += 1; source += args[i] + '\\n'; }
  else rest.push(args[i]);
}
try {
  const context = vm.createContext({});
  vm.runInContext(source, context);
  process.stdout.write(context.run(rest) + '\\n');
} catch (error) {
  process.stderr.write('osascript: ' + error.message + '\\n');
  process.exit(1);
}
`;

let base;
let stubsDir;
let archive;
let caseCount = 0;

function minimalEnv(pathEntries) {
  const env = { PATH: pathEntries.join(path.delimiter) };
  for (const key of ['SystemRoot', 'windir', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return env;
}

function toolPath(...first) {
  return process.platform === 'win32' ? [...first, path.dirname(bash)] : [...first, process.env.PATH];
}

function buildArchive(dir) {
  const app = path.join(dir, 'Flint.app', 'Contents');
  fs.mkdirSync(path.join(app, 'MacOS'), { recursive: true });
  fs.writeFileSync(path.join(app, 'MacOS', 'Flint'), 'new build\n');
  fs.writeFileSync(path.join(app, 'Info.plist'), '<plist/>\n');
  const tar = spawnSync(bash, ['-c', 'tar -cf - Flint.app | gzip -c > flint.app.tar.gz'], {
    cwd: dir,
    env: minimalEnv(toolPath()),
    encoding: 'utf8',
  });
  if (tar.status !== 0) throw new Error(`could not build the fixture archive: ${tar.stderr}`);
  const bytes = fs.readFileSync(path.join(dir, 'flint.app.tar.gz'));
  return { bytes, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
}

function releaseJson({
  tag = 'v9.9.9',
  prerelease = false,
  draft = false,
  digest = `sha256:${archive.sha256}`,
  omitDigest = false,
  withAsset = true,
  downloadUrl,
} = {}) {
  const version = tag.replace(/^v/, '');
  const asset = (name, url, assetDigest) => ({
    name,
    browser_download_url: url,
    content_type: 'application/octet-stream',
    state: 'uploaded',
    ...(assetDigest === undefined ? {} : { digest: assetDigest }),
  });
  const assets = [
    asset(`Flint_${version}_aarch64.dmg`, `${DOWNLOADS}/${tag}/Flint_${version}_aarch64.dmg`, `sha256:${'1'.repeat(64)}`),
    asset('Flint_aarch64.app.tar.gz.sig', `${DOWNLOADS}/${tag}/Flint_aarch64.app.tar.gz.sig`, `sha256:${'2'.repeat(64)}`),
    asset('Flint_x64.app.tar.gz', `${DOWNLOADS}/${tag}/Flint_x64.app.tar.gz`, `sha256:${'3'.repeat(64)}`),
    asset('latest.json', `${DOWNLOADS}/${tag}/latest.json`, `sha256:${'4'.repeat(64)}`),
  ];
  if (withAsset) {
    assets.splice(3, 0, asset('Flint_aarch64.app.tar.gz', downloadUrl ?? assetUrl(tag), omitDigest ? undefined : digest));
  }
  return { url: `${API}/1`, tag_name: tag, name: `Flint ${tag}`, draft, prerelease, assets };
}

const stable = (options) => {
  const release = releaseJson(options);
  return { [API_LATEST]: release, [assetUrl(release.tag_name)]: archive.bytes };
};

function runBash(args, { cwd, env, input }) {
  return new Promise((resolve, reject) => {
    const child = spawn(bash, args, { cwd, env, windowsHide: true });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill(), 60_000);
    child.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
    child.stdin.on('error', () => {});
    child.on('error', reject);
    child.on('close', (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
    child.stdin.end(input);
  });
}

function parseLog(file) {
  const calls = [];
  const xattr = [];
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  for (const line of text.split('\n')) {
    if (line === 'curl-call') calls.push({ args: [], stdin: [] });
    else if (line.startsWith('curl-arg ')) calls.at(-1).args.push(line.slice('curl-arg '.length));
    else if (line.startsWith('curl-stdin ')) calls.at(-1).stdin.push(line.slice('curl-stdin '.length));
    else if (line.startsWith('xattr ')) xattr.push(line.slice('xattr '.length));
  }
  return { calls, xattr, urls: calls.map((call) => call.args.find((arg) => arg.startsWith('https://'))) };
}

function listFiles(dir, prefix = '') {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) =>
      entry.isDirectory() ? listFiles(path.join(dir, entry.name), `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`],
    )
    .sort();
}

async function install({
  fixtures = {},
  args = [],
  env = {},
  existing = false,
  missingDest = false,
  readOnlyDest = false,
  script = scriptText,
} = {}) {
  const root = path.join(base, `case-${caseCount++}`);
  const dirs = Object.fromEntries(['fixtures', 'dest', 'tmp', 'home'].map((name) => [name, path.join(root, name)]));
  for (const dir of Object.values(dirs)) fs.mkdirSync(dir, { recursive: true });
  for (const [url, content] of Object.entries(fixtures)) {
    const body = Buffer.isBuffer(content) || typeof content === 'string' ? content : JSON.stringify(content);
    fs.writeFileSync(path.join(dirs.fixtures, url.replace(/^https:\/\//, '').replace(/[^A-Za-z0-9]/g, '_')), body);
  }
  if (existing) {
    fs.mkdirSync(path.join(dirs.dest, 'Flint.app'));
    fs.writeFileSync(path.join(dirs.dest, 'Flint.app', 'old.txt'), 'old\n');
    fs.mkdirSync(path.join(dirs.dest, 'Other.app'));
    fs.writeFileSync(path.join(dirs.dest, 'Other.app', 'keep.txt'), 'keep\n');
  }
  if (readOnlyDest) fs.chmodSync(dirs.dest, 0o555);
  const log = path.join(root, 'stub.log');
  const result = await runBash(['-s', '--', ...args], {
    cwd: root,
    input: script,
    env: {
      ...minimalEnv(toolPath(stubsDir)),
      HOME: toPosix(dirs.home),
      TMPDIR: toPosix(dirs.tmp),
      FLINT_INSTALL_DIR: toPosix(missingDest ? path.join(root, 'missing') : dirs.dest),
      MSYS_NO_PATHCONV: '1',
      MSYS2_ARG_CONV_EXCL: '*',
      STUB_LOG: toPosix(log),
      STUB_FIXTURES: toPosix(dirs.fixtures),
      STUB_NODE: toForward(process.execPath),
      STUB_OSASCRIPT_JS: toForward(path.join(stubsDir, 'osascript-emulator.cjs')),
      STUB_UNAME_M: 'arm64',
      STUB_UNAME_R: '23.6.0',
      STUB_MACOS_VERSION: '14.6.1',
      ...env,
    },
  });
  if (readOnlyDest) fs.chmodSync(dirs.dest, 0o755);
  return { ...result, ...parseLog(log), dest: dirs.dest, tmp: dirs.tmp, posixDest: toPosix(dirs.dest) };
}

const installedBuild = (run) => fs.readFileSync(path.join(run.dest, 'Flint.app', 'Contents', 'MacOS', 'Flint'), 'utf8');

it('stays LF-only, because a carriage return breaks bash', () => {
  expect(scriptText).not.toContain('\r');
});

const suite = bash ? describe.concurrent : describe.skip;
suite(`install-macos.sh${bash ? '' : ' (skipped: no bash found; install Git for Windows or bash)'}`, () => {
  beforeAll(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'flint-install-macos-'));
    stubsDir = path.join(base, 'stubs');
    fs.mkdirSync(stubsDir);
    for (const [name, source] of Object.entries(STUBS)) fs.writeFileSync(path.join(stubsDir, name), source, { mode: 0o755 });
    fs.writeFileSync(path.join(stubsDir, 'osascript-emulator.cjs'), OSASCRIPT_EMULATOR);
    archive = buildArchive(path.join(base, 'archive'));
  });
  afterAll(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 3 }));

  it('installs the latest stable release by default and never reads the release list', async () => {
    const run = await install({
      fixtures: {
        ...stable(),
        // What the previous fallback read: a newer prerelease listed first.
        [API]: [releaseJson({ tag: 'v10.0.0-rc.1', prerelease: true })],
      },
    });
    expect(run.status, run.stderr).toBe(0);
    expect(run.urls).toEqual([API_LATEST, assetUrl('v9.9.9')]);
    expect(run.stdout).toContain('Installing Flint v9.9.9, the latest stable release.');
    expect(run.stdout).toContain(`Installed ${run.posixDest}/Flint.app`);
    expect(installedBuild(run)).toBe('new build\n');
    expect(run.xattr).toEqual([`-cr ${run.posixDest}/Flint.app`]);
    expect(fs.readdirSync(run.tmp)).toEqual([]);
  });

  it('refuses a prerelease by default even when /releases/latest reports one', async () => {
    const run = await install({ fixtures: stable({ tag: 'v9.9.9-rc.1', prerelease: true }) });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('is a prerelease');
    expect(run.stderr).toContain('--version v9.9.9-rc.1');
    expect(run.urls).toEqual([API_LATEST]);
    expect(listFiles(run.dest)).toEqual([]);
  });

  it('does not assume a release is stable when it omits the prerelease flag', async () => {
    const release = releaseJson();
    delete release.prerelease;
    const run = await install({ fixtures: { [API_LATEST]: release, [assetUrl('v9.9.9')]: archive.bytes } });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('is a prerelease');
    expect(run.urls).toEqual([API_LATEST]);
    expect(listFiles(run.dest)).toEqual([]);
  });

  it('stops when there is no stable release instead of falling back to the release list', async () => {
    const run = await install({
      fixtures: {
        [API]: [releaseJson({ tag: 'v9.9.9-rc.1', prerelease: true })],
        [assetUrl('v9.9.9-rc.1')]: archive.bytes,
      },
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('latest stable Flint release');
    expect(run.stderr).toContain('--version <tag>');
    expect(run.urls).toEqual([API_LATEST]);
    expect(listFiles(run.dest)).toEqual([]);
  });

  it.each([
    ['FLINT_VERSION', [], { FLINT_VERSION: 'v9.9.9-rc.1' }],
    ['--version <tag>', ['--version', 'v9.9.9-rc.1'], {}],
    ['--version=<tag>', ['--version=v9.9.9-rc.1'], {}],
    ['--version over FLINT_VERSION', ['--version', 'v9.9.9-rc.1'], { FLINT_VERSION: 'v0.0.1' }],
    ['a tag without the v prefix', ['--version', '9.9.9-rc.1'], {}],
  ])('installs a prerelease only when its tag is named: %s', async (_label, args, env) => {
    const tag = 'v9.9.9-rc.1';
    const run = await install({
      args,
      env,
      fixtures: { [apiTag(tag)]: releaseJson({ tag, prerelease: true }), [assetUrl(tag)]: archive.bytes },
    });
    expect(run.status, run.stderr).toBe(0);
    expect(run.urls).toEqual([apiTag(tag), assetUrl(tag)]);
    expect(run.stdout).toContain(`NOTE: ${tag} is a PRERELEASE`);
    expect(installedBuild(run)).toBe('new build\n');
  });

  it('does not call an explicitly named stable release a prerelease', async () => {
    const run = await install({
      args: ['--version', 'v9.9.9'],
      fixtures: { [apiTag('v9.9.9')]: releaseJson(), [assetUrl('v9.9.9')]: archive.bytes },
    });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain('Installing Flint v9.9.9, the release you named.');
    expect(run.stdout).not.toContain('PRERELEASE');
  });

  it('refuses a draft release', async () => {
    const run = await install({ args: ['--version', 'v9.9.9'], fixtures: { [apiTag('v9.9.9')]: releaseJson({ draft: true }) } });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('is a draft');
    expect(run.urls).toEqual([apiTag('v9.9.9')]);
  });

  it.each([
    ['a space', 'v9.9.9 x'],
    ['a slash', 'v9/9'],
    ['shell syntax', 'v9$(id)'],
    ['a quote', "v9'9"],
  ])('refuses a release whose tag name holds %s', async (_label, tag) => {
    const run = await install({ fixtures: stable({ tag }) });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('GitHub returned a release without a usable tag name.');
    expect(run.urls).toEqual([API_LATEST]);
    expect(listFiles(run.dest)).toEqual([]);
  });

  it.each([
    ['a line feed', '\n'],
    ['a carriage return', '\r'],
    ['an escape', '\u001b'],
    ['a delete', '\u007f'],
  ])('treats a download URL holding %s as missing, so it cannot carry a second field', async (_label, control) => {
    const tag = 'v9.9.9';
    const downloadUrl = `${assetUrl(tag)}${control}sha256:${archive.sha256}`;
    const run = await install({
      fixtures: { [API_LATEST]: releaseJson({ tag, omitDigest: true, downloadUrl }), [assetUrl(tag)]: archive.bytes },
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('has no macOS Apple Silicon (aarch64) .app.tar.gz asset');
    expect(run.urls).toEqual([API_LATEST]);
    expect(listFiles(run.dest)).toEqual([]);
  });

  it('treats a tag name holding a line feed as missing, so it cannot carry the other fields', async () => {
    const tag = 'v9.9.9';
    const forged = [tag, 'false', 'false', 'Flint_aarch64.app.tar.gz', assetUrl(tag), `sha256:${archive.sha256}`].join('\n');
    const release = { ...releaseJson({ tag, prerelease: true, withAsset: false }), tag_name: forged };
    const run = await install({ fixtures: { [API_LATEST]: release, [assetUrl(tag)]: archive.bytes } });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('GitHub returned a release without a usable tag name.');
    expect(run.urls).toEqual([API_LATEST]);
    expect(listFiles(run.dest)).toEqual([]);
  });

  it('installs when the digest matches, replacing Flint.app and leaving other apps alone', async () => {
    const run = await install({ existing: true, fixtures: stable() });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain(`Verified SHA-256 ${archive.sha256}`);
    expect(run.stdout).toContain('Replacing existing');
    expect(listFiles(run.dest)).toEqual(['Flint.app/Contents/Info.plist', 'Flint.app/Contents/MacOS/Flint', 'Other.app/keep.txt']);
    expect(installedBuild(run)).toBe('new build\n');
    expect(fs.readdirSync(run.tmp)).toEqual([]);
  });

  it('accepts an upper-case digest', async () => {
    const run = await install({ fixtures: stable({ digest: `sha256:${archive.sha256.toUpperCase()}` }) });
    expect(run.status, run.stderr).toBe(0);
    expect(installedBuild(run)).toBe('new build\n');
  });

  it.each([
    ['a tampered download', () => ({ ...stable(), [assetUrl('v9.9.9')]: Buffer.concat([archive.bytes, Buffer.from('tampered')]) })],
    ['a wrong published digest', () => stable({ digest: `sha256:${'f'.repeat(64)}` })],
  ])('fails closed and leaves the destination untouched on %s', async (_label, fixtures) => {
    const run = await install({ existing: true, fixtures: fixtures() });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('SHA-256 mismatch');
    expect(run.stderr).toContain('Nothing was installed.');
    expect(run.stderr).toMatch(/[0-9a-f]{64}/);
    expect(listFiles(run.dest)).toEqual(['Flint.app/old.txt', 'Other.app/keep.txt']);
    expect(run.xattr).toEqual([]);
    expect(fs.readdirSync(run.tmp)).toEqual([]);
  });

  it.each([
    ['absent', { omitDigest: true }],
    ['null', { digest: null }],
    ['empty', { digest: '' }],
    ['another algorithm', { digest: `sha1:${'a'.repeat(40)}` }],
    ['too short', { digest: 'sha256:abc123' }],
    ['not hex', { digest: `sha256:${'z'.repeat(64)}` }],
  ])('fails closed before downloading when the published digest is %s', async (_label, options) => {
    const run = await install({ existing: true, fixtures: stable(options) });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('publishes no SHA-256 digest');
    expect(run.stderr).toContain('Nothing was installed.');
    expect(run.urls).toEqual([API_LATEST]);
    expect(listFiles(run.dest)).toEqual(['Flint.app/old.txt', 'Other.app/keep.txt']);
    expect(fs.readdirSync(run.tmp)).toEqual([]);
  });

  it('sends GITHUB_TOKEN with the API lookup only, never on a command line', async () => {
    const run = await install({ env: { GITHUB_TOKEN: TOKEN }, fixtures: stable() });
    expect(run.status, run.stderr).toBe(0);
    expect(run.calls).toHaveLength(2);
    const [lookup, download] = run.calls;
    expect(lookup.args).toContain('@-');
    expect(lookup.stdin).toEqual([`Authorization: Bearer ${TOKEN}`]);
    expect(download.stdin).toEqual([]);
    expect(JSON.stringify(run.calls.map((call) => call.args))).not.toContain(TOKEN);
    expect(run.stdout + run.stderr).not.toContain(TOKEN);
  });

  it('sends no credentials when GITHUB_TOKEN is unset', async () => {
    const run = await install({ fixtures: stable() });
    expect(run.status, run.stderr).toBe(0);
    for (const call of run.calls) {
      expect(call.stdin).toEqual([]);
      expect(call.args.join(' ')).not.toContain('Authorization');
    }
  });

  it.each([
    ['without a token', {}],
    ['with GITHUB_TOKEN set', { GITHUB_TOKEN: TOKEN }],
  ])('restricts every request to https %s', async (_label, env) => {
    const run = await install({ env, fixtures: stable() });
    expect(run.status, run.stderr).toBe(0);
    expect(run.calls).toHaveLength(2);
    for (const call of run.calls) {
      expect(call.args[call.args.indexOf('--proto') + 1]).toBe('=https');
    }
  });

  it.each([
    ['an Intel Mac', { STUB_UNAME_M: 'x86_64' }, "Apple Silicon (arm64) only; this Mac reports 'x86_64'."],
    [
      'macOS 13',
      { STUB_UNAME_R: '22.6.0', STUB_MACOS_VERSION: '13.6.1' },
      'requires macOS 14 (Sonoma) or later; this Mac reports macOS 13.6.1.',
    ],
  ])('refuses %s before any request', async (_label, env, message) => {
    const run = await install({ env, fixtures: stable() });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(message);
    expect(run.calls).toEqual([]);
    expect(listFiles(run.dest)).toEqual([]);
  });

  it.skipIf(!canMakeDirUnwritable)('refuses an install directory it cannot write to before any request', async () => {
    const run = await install({ readOnlyDest: true, fixtures: stable() });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('is not a writable directory');
    expect(run.calls).toEqual([]);
  });

  it('refuses an install directory that does not exist before any request', async () => {
    const run = await install({ missingDest: true, fixtures: stable() });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('FLINT_INSTALL_DIR');
    expect(run.calls).toEqual([]);
  });

  it.each([
    [['--version', 'v1;touch pwned'], 1],
    [['--version', 'v1/../../x'], 1],
    [['--version', 'v1 2'], 1],
    [['--version'], 2],
    [['--version='], 2],
    [['--bogus'], 2],
  ])('rejects %j before any request', async (args, status) => {
    const run = await install({ args, fixtures: stable() });
    expect(run.status).toBe(status);
    expect(run.calls).toEqual([]);
  });

  it('prints usage for --help without any request', async () => {
    const run = await install({ args: ['--help'], fixtures: stable() });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('Usage: install-macos.sh');
    expect(run.calls).toEqual([]);
  });

  it('refuses a download URL outside the repository release path', async () => {
    const elsewhere = 'https://evil.example.com/Flint_aarch64.app.tar.gz';
    const run = await install({ fixtures: { [API_LATEST]: releaseJson({ downloadUrl: elsewhere }), [elsewhere]: archive.bytes } });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(`outside https://github.com/${REPO}/releases/download/`);
    expect(run.urls).toEqual([API_LATEST]);
    expect(listFiles(run.dest)).toEqual([]);
  });

  it('refuses a release without an Apple Silicon app archive', async () => {
    const run = await install({ fixtures: stable({ withAsset: false }) });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('no macOS Apple Silicon (aarch64) .app.tar.gz asset');
    expect(run.urls).toEqual([API_LATEST]);
  });

  // "main" alone is a complete command, so a download cut off inside the last line must not leave one:
  // it would run without --version and install the latest release instead of the one asked for.
  it('runs nothing when the stream ends inside the final command line', async () => {
    const start = scriptText.lastIndexOf('\n', scriptText.length - 2) + 1;
    const finalLine = scriptText.slice(start, -1);
    const args = ['--version', 'v9.9.9'];
    const fixtures = {
      ...stable({ tag: 'v10.0.0' }),
      [apiTag('v9.9.9')]: releaseJson(),
      [assetUrl('v9.9.9')]: archive.bytes,
    };
    const cuts = Array.from({ length: finalLine.length }, (_, length) => start + length);
    const runs = await Promise.all(cuts.map((cut) => install({ args, fixtures, script: scriptText.slice(0, cut) })));
    const ran = cuts.filter((_, index) => runs[index].calls.length > 0 || listFiles(runs[index].dest).length > 0);
    expect(ran.map((cut) => scriptText.slice(start, cut))).toEqual([]);

    const whole = await install({ args, fixtures, script: scriptText.slice(0, -1) });
    expect(whole.status, whole.stderr).toBe(0);
    expect(whole.urls).toEqual([apiTag('v9.9.9'), assetUrl('v9.9.9')]);
  });

  it('runs nothing when the script arrives truncated', async () => {
    const cut = scriptText.indexOf('  echo "Installed');
    expect(cut).toBeGreaterThan(0);
    const run = await install({ fixtures: stable(), script: scriptText.slice(0, cut) });
    expect(run.status).not.toBe(0);
    expect(run.calls).toEqual([]);
    expect(listFiles(run.dest)).toEqual([]);
  });
});
