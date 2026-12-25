// @vitest-environment node
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// createRequire keeps one instance of each CommonJS module for the coverage run.
const require = createRequire(import.meta.url);
const fs = require('node:fs');
const https = require('node:https');
const stage = require('./ensure-bundled-node.cjs');
const realPins = require('./node-bundle-pins.json');

const VERSION = '26.15.1';
const LINUX = 'x86_64-unknown-linux-gnu';
const LINUX_FILE = `node-v${VERSION}-linux-x64.tar.xz`;
const ARCHIVE = Buffer.from('bytes of the official archive');
const NODE_BINARY = Buffer.from('bytes of the node executable');

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const PIN = sha256(ARCHIVE);

function put(file, bytes = NODE_BINARY) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, bytes);
}

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(process.cwd(), '.flint-ensure-node-'));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

/** Real fixture directories, with the network and the archive extractor replaced. */
function harness(o = {}) {
  const file = o.file ?? LINUX_FILE;
  const folder = file.replace(/\.(zip|tar\.gz|tar\.xz)$/, '');
  const layout = o.layout ?? ((root) => put(join(root, folder, 'bin', 'node')));
  const io = {
    log: vi.fn(),
    downloadText: vi.fn(async () => o.sums ?? `${PIN}  ${file}\n`),
    downloadFile: vi.fn(async (_url, dest) => put(dest, o.archive ?? ARCHIVE)),
    extract: vi.fn((_archivePath, extractDir) => layout(extractDir)),
  };
  const options = {
    target: o.target ?? LINUX,
    version: VERSION,
    pins: o.pins ?? { version: VERSION, sha256: { [file]: PIN } },
    binariesDir: join(dir, 'binaries'),
    stagingRoot: join(dir, 'staging'),
    platform: o.platform ?? 'linux',
    force: o.force ?? false,
  };
  return { io, options };
}

const staged = (options, suffix = '') => join(options.binariesDir, `node-${options.target}${suffix}`);

function seedStaged(options, bytes = 'previously staged', version = VERSION, digest = PIN) {
  put(staged(options), bytes);
  writeFileSync(staged(options, '.VERSION'), `${version}\n`);
  if (digest !== null) writeFileSync(staged(options, '.SHA256'), `${digest}\n`);
}

describe('stageBundledNode', () => {
  it('stages the binary, its version stamp and a README naming the pin', async () => {
    const { io, options } = harness();
    const result = await stage.stageBundledNode(options, io);

    expect(result).toEqual({ skipped: false, outPath: staged(options) });
    expect(io.downloadText).toHaveBeenCalledWith(`https://nodejs.org/dist/v${VERSION}/SHASUMS256.txt`);
    expect(io.downloadFile).toHaveBeenCalledWith(
      `https://nodejs.org/dist/v${VERSION}/${LINUX_FILE}`,
      join(options.stagingRoot, LINUX_FILE),
    );
    expect(readFileSync(staged(options))).toEqual(NODE_BINARY);
    expect(readFileSync(staged(options, '.VERSION'), 'utf8')).toBe(`${VERSION}\n`);
    expect(readFileSync(staged(options, '.SHA256'), 'utf8')).toBe(`${PIN}\n`);
    const readme = readFileSync(staged(options, '.README.txt'), 'utf8');
    expect(readme).toContain(`Archive SHA-256: ${PIN}`);
    expect(readme).toContain('SHA-256 pinned in scripts/node-bundle-pins.json');
  });

  it('accepts a pin written in upper case', async () => {
    const { io, options } = harness({ pins: { version: VERSION, sha256: { [LINUX_FILE]: PIN.toUpperCase() } } });
    await expect(stage.stageBundledNode(options, io)).resolves.toMatchObject({ skipped: false });
  });

  it('refuses a version with no pin before downloading or writing anything', async () => {
    const { io, options } = harness({ pins: { version: VERSION, sha256: {} } });

    await expect(stage.stageBundledNode(options, io)).rejects.toThrow(
      `No pinned SHA-256 for ${LINUX_FILE}. Refusing to download Node v${VERSION}: ` +
        'add its digests to scripts/node-bundle-pins.json',
    );
    expect(io.downloadText).not.toHaveBeenCalled();
    expect(io.downloadFile).not.toHaveBeenCalled();
    expect(existsSync(options.binariesDir)).toBe(false);
  });

  it('refuses an unpinned version even when a binary of that version is already staged', async () => {
    const { io, options } = harness({ pins: { version: VERSION, sha256: {} } });
    seedStaged(options);

    await expect(stage.stageBundledNode(options, io)).rejects.toThrow('No pinned SHA-256');
    expect(io.downloadText).not.toHaveBeenCalled();
  });

  it('refuses an archive whose hash differs from the pin and leaves the staged binary alone', async () => {
    const tampered = Buffer.from('a substituted download');
    const { io, options } = harness({ archive: tampered });
    seedStaged(options, 'older node', '25.9.0');

    await expect(stage.stageBundledNode(options, io)).rejects.toThrow(
      `SHA-256 mismatch for ${LINUX_FILE}: pinned ${PIN} (scripts/node-bundle-pins.json), ` +
        `got ${sha256(tampered)}. Refusing to extract.`,
    );
    expect(io.extract).not.toHaveBeenCalled();
    expect(readFileSync(staged(options), 'utf8')).toBe('older node');
    expect(readFileSync(staged(options, '.VERSION'), 'utf8')).toBe('25.9.0\n');
    expect(readFileSync(staged(options, '.SHA256'), 'utf8')).toBe(`${PIN}\n`);
  });

  it('refuses a substituted release whose SHASUMS256.txt was swapped to match, before downloading it', async () => {
    const substituted = Buffer.from('a substituted release');
    const { io, options } = harness({
      archive: substituted,
      sums: `${sha256(substituted)}  ${LINUX_FILE}\n`,
    });

    await expect(stage.stageBundledNode(options, io)).rejects.toThrow(
      `SHASUMS256.txt lists ${sha256(substituted)} for ${LINUX_FILE} ` +
        `but scripts/node-bundle-pins.json pins ${PIN}.`,
    );
    expect(io.downloadFile).not.toHaveBeenCalled();
    expect(io.extract).not.toHaveBeenCalled();
    expect(existsSync(staged(options))).toBe(false);
  });

  it('refuses when SHASUMS256.txt has no entry for the archive', async () => {
    const { io, options } = harness({ sums: `${PIN}  node-v${VERSION}-another-archive.tar.xz\n` });

    await expect(stage.stageBundledNode(options, io)).rejects.toThrow(`No SHASUMS256 entry for ${LINUX_FILE}`);
    expect(io.downloadFile).not.toHaveBeenCalled();
  });

  it('skips a binary already staged for this version without downloading anything', async () => {
    const { io, options } = harness();
    seedStaged(options);

    const result = await stage.stageBundledNode(options, io);

    expect(result).toEqual({ skipped: true, outPath: staged(options) });
    expect(io.downloadText).not.toHaveBeenCalled();
    expect(io.downloadFile).not.toHaveBeenCalled();
    expect(readFileSync(staged(options), 'utf8')).toBe('previously staged');
  });

  it('verifies a binary again when it was staged before archive digests were recorded', async () => {
    const { io, options } = harness();
    seedStaged(options, 'staged under the old same-origin check', VERSION, null);

    const result = await stage.stageBundledNode(options, io);

    expect(result.skipped).toBe(false);
    expect(io.downloadFile).toHaveBeenCalledOnce();
    expect(readFileSync(staged(options))).toEqual(NODE_BINARY);
    expect(readFileSync(staged(options, '.SHA256'), 'utf8')).toBe(`${PIN}\n`);
  });

  it('verifies a binary again when the pin is no longer the digest it was staged from', async () => {
    const { io, options } = harness();
    seedStaged(options, 'staged from an earlier pin', VERSION, sha256('an earlier archive'));

    const result = await stage.stageBundledNode(options, io);

    expect(result.skipped).toBe(false);
    expect(io.downloadFile).toHaveBeenCalledOnce();
    expect(readFileSync(staged(options))).toEqual(NODE_BINARY);
    expect(readFileSync(staged(options, '.SHA256'), 'utf8')).toBe(`${PIN}\n`);
  });

  it('skips a stage recorded from the pin even when the pin is written in upper case', async () => {
    const { io, options } = harness({ pins: { version: VERSION, sha256: { [LINUX_FILE]: PIN.toUpperCase() } } });
    seedStaged(options);

    await expect(stage.stageBundledNode(options, io)).resolves.toMatchObject({ skipped: true });
    expect(io.downloadFile).not.toHaveBeenCalled();
  });

  it('downloads and verifies again with force even when the version is already staged', async () => {
    const { io, options } = harness({ force: true });
    seedStaged(options, 'corrupted');

    const result = await stage.stageBundledNode(options, io);

    expect(result.skipped).toBe(false);
    expect(io.downloadFile).toHaveBeenCalledOnce();
    expect(readFileSync(staged(options))).toEqual(NODE_BINARY);
  });

  it('replaces a binary staged for another version and rewrites its stamp', async () => {
    const { io, options } = harness();
    seedStaged(options, 'older node', '25.9.0');

    const result = await stage.stageBundledNode(options, io);

    expect(result.skipped).toBe(false);
    expect(readFileSync(staged(options))).toEqual(NODE_BINARY);
    expect(readFileSync(staged(options, '.VERSION'), 'utf8')).toBe(`${VERSION}\n`);
  });

  it('rejects an unknown target triple and lists the supported ones', async () => {
    const { io, options } = harness({ target: 'riscv64-unknown-linux-gnu' });

    await expect(stage.stageBundledNode(options, io)).rejects.toThrow(
      /^Unknown target triple: riscv64-unknown-linux-gnu\nSupported: x86_64-pc-windows-msvc, /,
    );
    expect(io.downloadText).not.toHaveBeenCalled();
  });

  it('stages a Windows zip as node-<triple>.exe and leaves permissions alone', async () => {
    const chmod = vi.spyOn(fs, 'chmodSync');
    const file = `node-v${VERSION}-win-x64.zip`;
    const { io, options } = harness({
      target: 'x86_64-pc-windows-msvc',
      file,
      platform: 'win32',
      layout: (root) => put(join(root, `node-v${VERSION}-win-x64`, 'node.exe')),
    });

    const result = await stage.stageBundledNode(options, io);

    expect(result.outPath).toBe(staged(options, '.exe'));
    expect(readFileSync(result.outPath)).toEqual(NODE_BINARY);
    expect(io.extract).toHaveBeenCalledWith(
      join(options.stagingRoot, file),
      join(options.stagingRoot, 'extract-x86_64-pc-windows-msvc'),
      'zip',
      'win32',
    );
    expect(chmod).not.toHaveBeenCalled();
  });

  it('marks the binary executable outside Windows, and carries on if that fails', async () => {
    const chmod = vi.spyOn(fs, 'chmodSync');
    const first = harness();
    await stage.stageBundledNode(first.options, first.io);
    expect(chmod).toHaveBeenCalledWith(staged(first.options), 0o755);

    chmod.mockImplementation(() => {
      throw new Error('EPERM');
    });
    const second = harness({ force: true });
    await expect(stage.stageBundledNode(second.options, second.io)).resolves.toMatchObject({ skipped: false });
  });

  it.each([
    ['directly under the extract directory', (root) => put(join(root, 'bin', 'node'))],
    [
      'in an unexpected folder, ignoring other folders',
      (root) => {
        put(join(root, 'a', 'node'));
        mkdirSync(join(root, 'b'));
      },
    ],
  ])('finds the binary %s', async (_name, layout) => {
    const { io, options } = harness({ layout });

    const result = await stage.stageBundledNode(options, io);

    expect(readFileSync(result.outPath)).toEqual(NODE_BINARY);
  });

  it('fails when the archive has no node binary within the search depth', async () => {
    const { io, options } = harness({ layout: (root) => put(join(root, 'a', 'b', 'c', 'd', 'e', 'node')) });

    await expect(stage.stageBundledNode(options, io)).rejects.toThrow(
      'Could not find Node binary inside archive (looked for bin/node)',
    );
    expect(existsSync(staged(options))).toBe(false);
  });
});

describe('pinnedSha256', () => {
  it('returns the digest in lower case', () => {
    const pins = { sha256: { f: PIN.toUpperCase() } };
    expect(stage.pinnedSha256(pins, 'f', VERSION)).toBe(PIN);
  });

  it('does not treat names inherited from Object as pins', () => {
    expect(() => stage.pinnedSha256({ sha256: {} }, 'constructor', VERSION)).toThrow(
      'No pinned SHA-256 for constructor',
    );
  });

  it.each([
    ['too short', 'abc'],
    ['not hex', 'z'.repeat(64)],
    ['a number', 7],
    ['empty', ''],
  ])('refuses a pin that is %s', (_name, bad) => {
    expect(() => stage.pinnedSha256({ sha256: { f: bad } }, 'f', VERSION)).toThrow(
      'The pinned SHA-256 for f in scripts/node-bundle-pins.json is not a 64-digit hex string.',
    );
  });
});

describe('readPins', () => {
  const write = (text) => {
    const file = join(dir, 'pins.json');
    writeFileSync(file, text);
    return file;
  };

  it('reads the version and the digests', () => {
    const pins = { version: '1.2.3', sha256: { a: 'b' } };
    expect(stage.readPins(write(JSON.stringify(pins)))).toEqual(pins);
  });

  it('names the pin file when it is missing or not JSON', () => {
    expect(() => stage.readPins(join(dir, 'missing.json'))).toThrow(/^Cannot read scripts\/node-bundle-pins\.json: /);
    expect(() => stage.readPins(write('{'))).toThrow(/^Cannot read scripts\/node-bundle-pins\.json: /);
  });

  it.each([
    'null',
    '[]',
    '{}',
    '{"version":26,"sha256":{}}',
    '{"version":"1.2.3"}',
    '{"version":"1.2.3","sha256":null}',
    '{"version":"1.2.3","sha256":[]}',
    '{"version":"1.2.3","sha256":"x"}',
  ])('rejects the malformed pin file %s', (text) => {
    expect(() => stage.readPins(write(text))).toThrow('must look like {"version": "26.15.1", "sha256"');
  });
});

describe('the committed pins', () => {
  const archives = Object.values(stage.TRIPLE_TO_NODE_DIST).map(
    (m) => stage.distUrl(realPins.version, m.dist, m.archive).fileName,
  );

  it('cover exactly the archives this script can download, as distinct lower-case SHA-256 digests', () => {
    expect(Object.keys(realPins.sha256).sort()).toEqual([...archives].sort());
    for (const file of archives) {
      expect(stage.pinnedSha256(realPins, file, realPins.version)).toBe(realPins.sha256[file]);
      expect(realPins.sha256[file]).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(new Set(Object.values(realPins.sha256)).size).toBe(archives.length);
  });

  it('are what readPins loads by default', () => {
    expect(stage.readPins()).toEqual(realPins);
    expect(stage.PINS_PATH).toBe(join(process.cwd(), 'scripts', 'node-bundle-pins.json'));
  });

  it('belong to the bundled-node cache keys in ci.yml', () => {
    const text = readFileSync(join(process.cwd(), '.github', 'workflows', 'ci.yml'), 'utf8');
    const keys = text.match(/key: bundled-node-.*$/gm) ?? [];

    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      expect(key).toContain(`-v${realPins.version}-`);
      expect(key).toContain("hashFiles('scripts/ensure-bundled-node.cjs', 'scripts/node-bundle-pins.json')");
    }
  });
});

describe('expectedSha256FromSums', () => {
  const other = 'a'.repeat(64);

  it('finds the entry for the file, lower-cases it and tolerates CRLF', () => {
    const text = [`${other}  node-v1-win-x64.zip`, `${PIN.toUpperCase()}  ${LINUX_FILE}`, ''].join('\r\n');
    expect(stage.expectedSha256FromSums(text, LINUX_FILE)).toBe(PIN);
  });

  it('ignores malformed lines and other files', () => {
    const text = `${'b'.repeat(63)}  ${LINUX_FILE}\nnot a checksum line\n${other}  ${LINUX_FILE}.sig\n`;
    expect(() => stage.expectedSha256FromSums(text, LINUX_FILE)).toThrow(`No SHASUMS256 entry for ${LINUX_FILE}`);
  });
});

describe('parseArgs', () => {
  it.each([
    [[], {}, { target: null, force: false, updatePins: null }],
    [['--force'], {}, { target: null, force: true, updatePins: null }],
    [['--target', 'a'], {}, { target: 'a', force: false, updatePins: null }],
    [['--target=b'], { TAURI_ENV_TARGET_TRIPLE: 'a' }, { target: 'b', force: false, updatePins: null }],
    [[], { TAURI_ENV_TARGET_TRIPLE: 'c' }, { target: 'c', force: false, updatePins: null }],
    [['--target'], {}, { target: null, force: false, updatePins: null }],
    [['--update-pins', '27.0.0'], {}, { target: null, force: false, updatePins: '27.0.0' }],
    [['--update-pins=27.0.0'], {}, { target: null, force: false, updatePins: '27.0.0' }],
    [['--update-pins'], {}, { target: null, force: false, updatePins: '' }],
  ])('reads %j with environment %j', (argv, env, expected) => {
    expect(stage.parseArgs(argv, env)).toEqual(expected);
  });
});

describe('hostTriple', () => {
  it.each([
    ['win32', 'x64', 'x86_64-pc-windows-msvc'],
    ['win32', 'arm64', 'aarch64-pc-windows-msvc'],
    ['darwin', 'arm64', 'aarch64-apple-darwin'],
    ['darwin', 'x64', 'x86_64-apple-darwin'],
    ['linux', 'x64', 'x86_64-unknown-linux-gnu'],
    ['linux', 'arm64', 'aarch64-unknown-linux-gnu'],
  ])('maps %s %s to %s', (platform, arch, triple) => {
    expect(stage.hostTriple(platform, arch)).toBe(triple);
  });

  it('refuses a host it has no Node build for', () => {
    expect(() => stage.hostTriple('freebsd', 'x64')).toThrow('Unsupported host for bundled Node: freebsd-x64');
  });

  it('defaults to the machine running the tests', () => {
    expect(Object.keys(stage.TRIPLE_TO_NODE_DIST)).toContain(stage.hostTriple());
  });
});

describe('extractArchive', () => {
  it('unpacks tar.xz and tar.gz with the matching tar flags', () => {
    const spawn = vi.fn(() => ({ status: 0 }));

    stage.extractArchive('a.tar.xz', join(dir, 'x'), 'tar.xz', 'linux', { spawn });
    stage.extractArchive('a.tar.gz', join(dir, 'g'), 'tar.gz', 'darwin', { spawn });

    expect(spawn.mock.calls.map(([command, args]) => [command, args])).toEqual([
      ['tar', ['-xJf', 'a.tar.xz', '-C', join(dir, 'x')]],
      ['tar', ['-xzf', 'a.tar.gz', '-C', join(dir, 'g')]],
    ]);
  });

  it('unpacks a zip with tar outside Windows', () => {
    const spawn = vi.fn(() => ({ status: 0 }));

    stage.extractArchive('a.zip', join(dir, 'z'), 'zip', 'linux', { spawn });

    expect(spawn).toHaveBeenCalledWith('tar', ['-xf', 'a.zip', '-C', join(dir, 'z')], { stdio: 'inherit' });
  });

  it('unpacks a zip with Windows PowerShell, quoting the paths and dropping PSModulePath', () => {
    vi.stubEnv('PSModulePath', 'C:\\pwsh7\\modules');
    vi.stubEnv('PSMODULEPATH', 'C:\\pwsh7\\modules');
    const exec = vi.fn();
    const zip = join(dir, "o'brien.zip");

    stage.extractArchive(zip, join(dir, 'z'), 'zip', 'win32', { exec });

    const [command, args, options] = exec.mock.calls[0];
    expect(command).toBe('powershell.exe');
    expect(args.at(-1)).toContain(`Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}'`);
    expect(Object.keys(options.env).filter((key) => key.toLowerCase() === 'psmodulepath')).toEqual([]);
  });

  it('fails when tar exits non-zero', () => {
    const spawn = vi.fn(() => ({ status: 2 }));

    expect(() => stage.extractArchive('a.tar.xz', join(dir, 'x'), 'tar.xz', 'linux', { spawn })).toThrow(
      'tar extract failed for a.tar.xz (exit 2)',
    );
    expect(() => stage.extractArchive('a.zip', join(dir, 'z'), 'zip', 'linux', { spawn })).toThrow(
      'Failed to extract Node zip (need unzip/tar)',
    );
  });
});

/** Replace https.get with canned responses keyed by URL. */
function fakeHttps(routes) {
  return vi.spyOn(https, 'get').mockImplementation((url, _options, callback) => {
    const request = new EventEmitter();
    request.destroy = (error) => request.emit('error', error);
    const route = routes[url.href];
    queueMicrotask(() => {
      if (route.error) {
        request.emit('error', route.error);
      } else if (route.timeout) {
        request.emit('timeout');
      } else {
        const response = new PassThrough();
        response.statusCode = route.status ?? 200;
        response.headers = route.headers ?? {};
        callback(response);
        response.end(route.body);
      }
    });
    return request;
  });
}

describe('HTTPS downloads', () => {
  const START = 'https://nodejs.org/dist/v1.0.0/SHASUMS256.txt';

  it('reads a text body, following a redirect', async () => {
    const get = fakeHttps({
      [START]: { status: 302, headers: { location: '/moved/SHASUMS256.txt' } },
      'https://nodejs.org/moved/SHASUMS256.txt': { body: 'sums' },
    });

    await expect(stage.downloadHttpsText(START)).resolves.toBe('sums');
    expect(get).toHaveBeenCalledTimes(2);
    expect(get.mock.calls[0][1].headers['User-Agent']).toBe('flint-ensure-bundled-node');
  });

  it('writes a file body to disk, following a redirect', async () => {
    fakeHttps({
      [START]: { status: 301, headers: { location: 'https://cdn.nodejs.org/file' } },
      'https://cdn.nodejs.org/file': { body: 'archive bytes' },
    });
    const dest = join(dir, 'archive.bin');

    await expect(stage.downloadHttpsToFile(START, dest)).resolves.toBe(dest);
    expect(readFileSync(dest, 'utf8')).toBe('archive bytes');
  });

  it.each([
    ['a redirect to http', { status: 302, headers: { location: 'http://evil.test/x' } }, 'Refusing non-HTTPS URL (redirect): http://evil.test/x'],
    ['a redirect it cannot parse', { status: 302, headers: { location: 'http://[' } }, 'Bad redirect Location from'],
    ['a non-200 status', { status: 404 }, `GET ${START} → HTTP 404`],
    ['a connection error', { error: new Error('ECONNRESET') }, 'ECONNRESET'],
    ['a timeout', { timeout: true }, `Download timed out after`],
  ])('rejects %s', async (_name, route, message) => {
    fakeHttps({ [START]: route });

    await expect(stage.downloadHttpsText(START)).rejects.toThrow(message);
    await expect(stage.downloadHttpsToFile(START, join(dir, 'never.bin'))).rejects.toThrow(message);
  });

  it('gives up after too many redirects', async () => {
    const get = fakeHttps({ [START]: { status: 302, headers: { location: START } } });

    await expect(stage.downloadHttpsText(START)).rejects.toThrow('Too many HTTPS redirects (>5)');
    expect(get).toHaveBeenCalledTimes(6);
    await expect(stage.downloadHttpsToFile(START, join(dir, 'never.bin'))).rejects.toThrow(
      'Too many HTTPS redirects (>5)',
    );
  });

  it('rejects when the destination cannot be written', async () => {
    fakeHttps({ [START]: { body: 'archive bytes' } });

    await expect(stage.downloadHttpsToFile(START, join(dir, 'missing-dir', 'archive.bin'))).rejects.toThrow('ENOENT');
  });

  it('requires an absolute https URL', () => {
    expect(() => stage.assertHttpsUrl('http://nodejs.org/x', 'download')).toThrow(
      'Refusing non-HTTPS URL (download): http://nodejs.org/x (protocol=http:)',
    );
    expect(() => stage.assertHttpsUrl('not a url', 'download')).toThrow('Invalid URL (download): not a url');
    expect(stage.assertHttpsUrl('https://nodejs.org/x', 'download').host).toBe('nodejs.org');
  });
});

describe('sha256File', () => {
  it('hashes a file larger than one read buffer', () => {
    const bytes = Buffer.alloc(1024 * 1024 + 17, 7);
    const file = join(dir, 'big.bin');
    writeFileSync(file, bytes);

    expect(stage.sha256File(file)).toBe(sha256(bytes));
  });
});

/** A fake release: every archive's bytes are derived from its name, and SHASUMS256.txt lists them. */
function releaseIo(version, { tamper = null, omit = null } = {}) {
  const files = Object.values(stage.TRIPLE_TO_NODE_DIST).map((m) => stage.distUrl(version, m.dist, m.archive).fileName);
  const bytesOf = (file) => Buffer.from(`archive ${file}`);
  const sums = files
    .filter((file) => file !== omit)
    .map((file) => `${sha256(bytesOf(file))}  ${file}`)
    .join('\n');
  const io = {
    log: vi.fn(),
    downloadText: vi.fn(async () => `${sums}\n`),
    downloadFile: vi.fn(async (_url, dest) => {
      const file = basename(dest);
      put(dest, file === tamper ? Buffer.from('swapped') : bytesOf(file));
    }),
  };
  return { files, bytesOf, io };
}

describe('updatePins', () => {
  it('writes the version and one digest per archive, then removes the downloads', async () => {
    const { files, bytesOf, io } = releaseIo('27.0.0');
    const pinsPath = join(dir, 'pins.json');
    const stagingRoot = join(dir, 'staging');

    await stage.updatePins('27.0.0', { pinsPath, stagingRoot }, io);

    const text = readFileSync(pinsPath, 'utf8');
    const written = JSON.parse(text);
    expect(text.endsWith('}\n')).toBe(true);
    expect(written.version).toBe('27.0.0');
    expect(Object.keys(written.sha256)).toEqual(files);
    expect(written.sha256).toEqual(Object.fromEntries(files.map((file) => [file, sha256(bytesOf(file))])));
    expect(io.downloadText).toHaveBeenCalledWith('https://nodejs.org/dist/v27.0.0/SHASUMS256.txt');
    expect(io.downloadFile).toHaveBeenCalledTimes(files.length);
    expect(readdirSync(stagingRoot)).toEqual([]);
  });

  it('keeps the existing pins when a download differs from the digest SHASUMS256.txt lists', async () => {
    const { files, bytesOf, io } = releaseIo('27.0.0', { tamper: 'node-v27.0.0-darwin-x64.tar.gz' });
    const pinsPath = join(dir, 'pins.json');
    const stagingRoot = join(dir, 'staging');
    writeFileSync(pinsPath, 'old pins');

    await expect(stage.updatePins('27.0.0', { pinsPath, stagingRoot }, io)).rejects.toThrow(
      `SHASUMS256.txt lists ${sha256(bytesOf(files[2]))} for ${files[2]} ` +
        `but the download hashes to ${sha256('swapped')}. scripts/node-bundle-pins.json was not changed.`,
    );
    expect(readFileSync(pinsPath, 'utf8')).toBe('old pins');
    expect(readdirSync(stagingRoot)).toEqual([]);
  });

  it('leaves the archive that staging uses for the same file name alone', async () => {
    const { files, io } = releaseIo('27.0.0');
    const stagingRoot = join(dir, 'staging');
    const stagedArchive = join(stagingRoot, files[0]);
    put(stagedArchive, Buffer.from('verified by staging, not yet extracted'));

    await stage.updatePins('27.0.0', { pinsPath: join(dir, 'pins.json'), stagingRoot }, io);

    expect(readFileSync(stagedArchive, 'utf8')).toBe('verified by staging, not yet extracted');
    expect(readdirSync(stagingRoot)).toEqual([files[0]]);
  });

  it('removes its own download directory and still leaves a staged archive alone when a digest differs', async () => {
    const { files, io } = releaseIo('27.0.0', { tamper: 'node-v27.0.0-darwin-x64.tar.gz' });
    const stagingRoot = join(dir, 'staging');
    const stagedArchive = join(stagingRoot, files[2]);
    put(stagedArchive, Buffer.from('verified by staging, not yet extracted'));

    await expect(stage.updatePins('27.0.0', { pinsPath: join(dir, 'pins.json'), stagingRoot }, io)).rejects.toThrow(
      'SHASUMS256.txt lists',
    );

    expect(readFileSync(stagedArchive, 'utf8')).toBe('verified by staging, not yet extracted');
    expect(readdirSync(stagingRoot)).toEqual([files[2]]);
  });

  it('holds one downloaded archive on disk at a time', async () => {
    const { files, io } = releaseIo('27.0.0');
    const write = io.downloadFile.getMockImplementation();
    let most = 0;
    io.downloadFile = vi.fn(async (url, dest) => {
      await write(url, dest);
      most = Math.max(most, readdirSync(dirname(dest)).length);
    });

    await stage.updatePins('27.0.0', { pinsPath: join(dir, 'pins.json'), stagingRoot: join(dir, 'staging') }, io);

    expect(io.downloadFile).toHaveBeenCalledTimes(files.length);
    expect(most).toBe(1);
  });

  it('keeps the existing pins when SHASUMS256.txt lacks an archive', async () => {
    const { io } = releaseIo('27.0.0', { omit: 'node-v27.0.0-linux-arm64.tar.xz' });
    const pinsPath = join(dir, 'pins.json');

    await expect(stage.updatePins('27.0.0', { pinsPath, stagingRoot: join(dir, 'staging') }, io)).rejects.toThrow(
      'No SHASUMS256 entry for node-v27.0.0-linux-arm64.tar.xz',
    );
    expect(existsSync(pinsPath)).toBe(false);
  });

  it.each(['', '26', 'v26.15.1', '26.15.1-rc.1', '../26.15.1'])('refuses the version %j', async (version) => {
    const { io } = releaseIo('27.0.0');

    await expect(stage.updatePins(version, { pinsPath: join(dir, 'pins.json') }, io)).rejects.toThrow(
      '--update-pins needs a Node version such as 26.15.1',
    );
    expect(io.downloadText).not.toHaveBeenCalled();
  });
});

describe('main', () => {
  function cli(pins = { version: VERSION, sha256: { [LINUX_FILE]: PIN } }) {
    const pinsPath = join(dir, 'pins.json');
    writeFileSync(pinsPath, JSON.stringify(pins));
    const { io, options } = harness();
    return { io, options, paths: { pinsPath, binariesDir: options.binariesDir, stagingRoot: options.stagingRoot } };
  }

  it('stages the version in the pins for the target in TAURI_ENV_TARGET_TRIPLE', async () => {
    const { io, options, paths } = cli();

    await stage.main([], { TAURI_ENV_TARGET_TRIPLE: LINUX }, io, paths);

    expect(readFileSync(staged(options))).toEqual(NODE_BINARY);
    expect(readFileSync(staged(options, '.VERSION'), 'utf8')).toBe(`${VERSION}\n`);
  });

  it('lets NODE_BUNDLE_VERSION choose only a version that has pins', async () => {
    const { io, paths } = cli();

    await expect(
      stage.main(['--target', LINUX], { NODE_BUNDLE_VERSION: '99.0.0' }, io, paths),
    ).rejects.toThrow('No pinned SHA-256 for node-v99.0.0-linux-x64.tar.xz');
    expect(io.downloadText).not.toHaveBeenCalled();
  });

  it('targets the machine it runs on when no target is given', async () => {
    const { io, paths } = cli({ version: VERSION, sha256: {} });

    await expect(stage.main([], {}, io, paths)).rejects.toThrow(`No pinned SHA-256 for node-v${VERSION}-`);
  });

  it('downloads again with --force', async () => {
    const { io, options, paths } = cli();
    seedStaged(options, 'corrupted');

    await stage.main(['--target', LINUX, '--force'], {}, io, paths);

    expect(readFileSync(staged(options))).toEqual(NODE_BINARY);
  });

  it('rewrites the pins with --update-pins instead of staging', async () => {
    const { paths } = cli();
    const { io } = releaseIo('27.0.0');

    await stage.main(['--update-pins', '27.0.0'], {}, io, paths);

    expect(JSON.parse(readFileSync(paths.pinsPath, 'utf8')).version).toBe('27.0.0');
  });
});
