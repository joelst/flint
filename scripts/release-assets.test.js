import { afterEach, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// verify-release-assets.cjs loads release-assets.cjs with the native require; loading both the
// same way keeps a single module instance, which coverage needs to attribute lines correctly.
const require = createRequire(import.meta.url);
const {
  checkAssetInventory,
  checkReleaseRecord,
  checkUpdaterManifest,
  compareVersions,
  expectedAssets,
  formatKeyId,
  parsePublicKey,
  parseSignature,
  parseUpdaterManifest,
  trustedCommentFields,
  verifySignedFile,
} = require('./release-assets.cjs');
const { CANONICAL_UPDATER_ENDPOINT } = require('./release-metadata.cjs');
const { downloadAsset, parseArguments, resolveTagCommit, verifyRelease } = require('./verify-release-assets.cjs');

const fixtureDirectory = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'release-v0.10.0');
const readFixture = (name) => fs.readFileSync(path.join(fixtureDirectory, name), 'utf8');
const wrap = (text) => Buffer.from(text).toString('base64');
const cleanup = [];

afterEach(() => {
  while (cleanup.length) fs.rmSync(cleanup.pop(), { recursive: true, force: true });
});

function temporaryDirectory() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'flint-release-assets-'));
  cleanup.push(directory);
  return directory;
}

function symlinkFixture(target, link, context) {
  try {
    fs.symlinkSync(target, link, 'file');
  } catch (error) {
    if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) context.skip(`Symlink fixtures unavailable (${error.code})`);
    throw error;
  }
}

function hardLinkFixture(target, link, context) {
  try {
    fs.linkSync(target, link);
  } catch (error) {
    if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) context.skip(`Hard link fixtures unavailable (${error.code})`);
    throw error;
  }
}

// Produces minisign files in the same layout Tauri's signer writes.
function createSigner() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  const keyId = crypto.randomBytes(8);
  return {
    pubkey: wrap(`untrusted comment: minisign public key: ${formatKeyId(keyId)}\n${Buffer.concat([Buffer.from('Ed'), keyId, raw]).toString('base64')}\n`),
    sign(bytes, comment, { prehashed = true } = {}) {
      const message = prehashed ? crypto.createHash('blake2b512').update(bytes).digest() : bytes;
      const signature = crypto.sign(null, message, privateKey);
      const global = crypto.sign(null, Buffer.concat([signature, Buffer.from(comment)]), privateKey);
      const body = Buffer.concat([Buffer.from(prehashed ? 'ED' : 'Ed'), keyId, signature]).toString('base64');
      return wrap(`untrusted comment: signature from tauri secret key\n${body}\ntrusted comment: ${comment}\n${global.toString('base64')}\n`);
    },
  };
}

describe('minisign signature verification', () => {
  const bytes = Buffer.from('installer bytes');
  const write = (content) => {
    const file = path.join(temporaryDirectory(), 'asset.bin');
    fs.writeFileSync(file, content);
    return file;
  };

  it('accepts a prehashed signature and rejects a file changed by one byte', () => {
    const signer = createSigner();
    const publicKey = parsePublicKey(signer.pubkey);
    const signature = parseSignature(signer.sign(bytes, 'timestamp:1\tfile:asset.bin\tversion:1.0.0'));
    expect(signature.algorithm).toBe('ED');
    expect(verifySignedFile(publicKey, signature, write(bytes))).toEqual([]);
    expect(verifySignedFile(publicKey, signature, write(Buffer.from('installer byteS')))).toEqual([
      'the file does not match its signature',
    ]);
  });

  it('accepts a plain signature over the file bytes', () => {
    const signer = createSigner();
    const signature = parseSignature(signer.sign(bytes, 'file:asset.bin', { prehashed: false }));
    expect(signature.algorithm).toBe('Ed');
    expect(verifySignedFile(parsePublicKey(signer.pubkey), signature, write(bytes))).toEqual([]);
    expect(verifySignedFile(parsePublicKey(signer.pubkey), signature, write(Buffer.from('other')))).toHaveLength(1);
  });

  it('rejects a signature made by another key', () => {
    const signature = parseSignature(createSigner().sign(bytes, 'file:asset.bin'));
    const [problem] = verifySignedFile(parsePublicKey(createSigner().pubkey), signature, write(bytes));
    expect(problem).toMatch(/^signed with key [0-9A-F]{16}, not the updater key [0-9A-F]{16}$/);
  });

  it('rejects an edited trusted comment', () => {
    const signer = createSigner();
    const original = signer.sign(bytes, 'file:asset.bin\tversion:1.0.0');
    const edited = wrap(Buffer.from(original, 'base64').toString().replace('version:1.0.0', 'version:9.9.9'));
    expect(verifySignedFile(parsePublicKey(signer.pubkey), parseSignature(edited), write(bytes))).toEqual([
      'the trusted comment does not match its signature',
    ]);
  });

  it('refuses files that are not minisign keys or signatures', () => {
    expect(() => parseSignature('')).toThrow('signature is empty');
    expect(() => parseSignature(wrap('hello'))).toThrow('signature is not a minisign file');
    expect(() => parseSignature(wrap('untrusted comment: x\nAAAA\n'))).toThrow('not a minisign Ed25519 signature');
    const signer = createSigner();
    const noComment = Buffer.from(signer.sign(bytes, 'c'), 'base64').toString().split('\n').slice(0, 2).join('\n');
    expect(() => parseSignature(wrap(noComment))).toThrow('signature has no trusted comment');
    const noGlobal = Buffer.from(signer.sign(bytes, 'c'), 'base64').toString().split('\n').slice(0, 3).join('\n');
    expect(() => parseSignature(wrap(noGlobal))).toThrow('signature has no global signature');
    expect(() => parsePublicKey(wrap('untrusted comment: x\nAAAA\n'))).toThrow('not an Ed25519 minisign key');
    expect(() => parsePublicKey(wrap('untrusted comment: x'))).toThrow('not an Ed25519 minisign key');
    expect(() => parseSignature(wrap('untrusted comment: x'))).toThrow('not a minisign Ed25519 signature');
  });

  it('refuses base64 that the updater would not decode', () => {
    const signer = createSigner();
    const good = signer.sign(bytes, 'file:asset.bin');
    expect(() => parseSignature(good)).not.toThrow();
    // Buffer.from skips each of these characters and still produces the same signature.
    for (const junk of ['!', ' ', '\n']) {
      expect(() => parseSignature(`${good.slice(0, 20)}${junk}${good.slice(20)}`)).toThrow('signature is not valid base64');
    }
    const decoded = Buffer.from(good, 'base64').toString().split('\n');
    decoded[1] += ' ';
    expect(() => parseSignature(wrap(decoded.join('\n')))).toThrow('signature is not valid base64');
    expect(() => parsePublicKey(`${signer.pubkey.slice(0, 20)}!${signer.pubkey.slice(20)}`)).toThrow('updater public key is not valid base64');
  });

  // Tauri hands the configured public key to a strict base64 decoder without trimming it, so a key pasted into
  // tauri.conf.json with a stray space or line break stops every update although the file looks fine.
  it.each([
    ['a trailing line feed', (key) => `${key}\n`],
    ['a trailing carriage return and line feed', (key) => `${key}\r\n`],
    ['a trailing space', (key) => `${key} `],
    ['a leading space', (key) => ` ${key}`],
  ])('refuses a public key with %s, which the updater does not trim', (_name, decorate) => {
    const { pubkey } = createSigner();
    expect(parsePublicKey(pubkey).key).toHaveLength(32);
    expect(() => parsePublicKey(decorate(pubkey))).toThrow('updater public key is not valid base64');
  });

  // A .sig file may end with a line break and the updater never reads that file; the signature it does read is the
  // manifest's copy, which checkUpdaterManifest requires to equal the trimmed file exactly.
  it('still reads a signature file that is padded with whitespace', () => {
    const signature = createSigner().sign(bytes, 'file:asset.bin');
    expect(parseSignature(`${signature}\n`).algorithm).toBe('ED');
    expect(parseSignature(` ${signature}\r\n`).algorithm).toBe('ED');
  });

  // Tauri decodes the key and the signature with std::str::from_utf8, which rejects bytes that Buffer#toString would
  // replace with U+FFFD, so a malformed comment must not pass here.
  describe('text that is not valid UTF-8', () => {
    const signer = createSigner();
    const good = signer.sign(bytes, 'file:asset.bin');
    const replaced = (encoded, marker, replacement) => {
      const decoded = Buffer.from(encoded, 'base64');
      const at = decoded.indexOf(marker);
      expect(at).toBeGreaterThan(-1);
      return Buffer.concat([decoded.subarray(0, at), Buffer.from(replacement), decoded.subarray(at + marker.length)]).toString('base64');
    };

    it.each([
      ['a stray 0xff byte', [0xff]],
      ['a truncated three-byte sequence', [0xe2, 0x82]],
      ['a lone continuation byte', [0x80]],
      ['an overlong encoding', [0xc0, 0xaf]],
    ])('rejects %s in the untrusted comment, the trusted comment and the key comment', (_name, replacement) => {
      expect(() => parseSignature(replaced(good, 'tauri secret key', replacement))).toThrow('signature is not valid UTF-8');
      expect(() => parseSignature(replaced(good, 'file:asset.bin', replacement))).toThrow('signature is not valid UTF-8');
      expect(() => parsePublicKey(replaced(signer.pubkey, 'minisign public key', replacement))).toThrow('updater public key is not valid UTF-8');
    });

    it('accepts valid multibyte UTF-8 in the untrusted comment, which the updater decodes too', () => {
      const signature = parseSignature(replaced(good, 'tauri secret key', Buffer.from('clé 😀')));
      expect(verifySignedFile(parsePublicKey(signer.pubkey), signature, write(bytes))).toEqual([]);
    });

    it('does not drop a byte-order mark, so the file fails the minisign header check', () => {
      const withBom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(good, 'base64')]).toString('base64');
      expect(() => parseSignature(withBom)).toThrow('signature is not a minisign file');
    });
  });

  // The updater takes the first version field of the trusted comment (find_map over the tab-separated fields), so a
  // repeated field must not let a later value replace it.
  it('keeps the first of a repeated trusted comment field', () => {
    expect(trustedCommentFields('file:a.msi\tversion:9.9.9\tfile:b.msi\tversion:1.0.0')).toEqual({
      file: 'a.msi', version: '9.9.9',
    });
    expect(trustedCommentFields('toString:a\ttoString:b')).toEqual({ toString: 'a' });
    expect(trustedCommentFields(':x\tversion:1')).toEqual({ version: '1' });
  });

  it('reads the signed fields from a trusted comment', () => {
    expect(trustedCommentFields('timestamp:17\tfile:a.msi\tversion:1.0.0-1\tbroken')).toEqual({
      timestamp: '17', file: 'a.msi', version: '1.0.0-1',
    });
  });
});

// Tauri's reqwest response.json() is serde_json::from_slice over the raw body: it rejects bytes that are not UTF-8 and a
// lone surrogate escape such as \ud800, either of which JSON.parse over a lossy Buffer#toString would let through.
describe('reading latest.json the way Tauri does', () => {
  const text = (value) => Buffer.from(value);
  const inNotes = (...parts) => Buffer.concat([text('{"version":"1.0.0","notes":"a'), ...parts, text('b"}')]);
  const LONE_SURROGATE = 'latest.json has a lone surrogate escape in a string or key; Tauri rejects the whole manifest';

  it('keeps valid multibyte text and a surrogate pair written as escapes', () => {
    expect(parseUpdaterManifest(text('{"version":"1.0.0","notes":"clé \\ud83d\\ude00 😀"}'))).toEqual({ version: '1.0.0', notes: 'clé 😀 😀' });
  });

  it('reads null, numbers and booleans, which the optional fields and unknown keys may hold', () => {
    const json = '{"version":"1.0.0","notes":null,"url":null,"extra":[1,true,null,{"k":null}]}';
    expect(parseUpdaterManifest(text(json))).toEqual(JSON.parse(json));
  });

  it.each([
    ['a stray 0xff byte', inNotes(Buffer.from([0xff]))],
    ['a truncated three-byte sequence', inNotes(Buffer.from([0xe2, 0x82]))],
    ['a lone continuation byte', inNotes(Buffer.from([0x80]))],
    ['an overlong encoding', inNotes(Buffer.from([0xc0, 0xaf]))],
  ])('rejects %s inside a string', (_name, bytes) => {
    expect(() => parseUpdaterManifest(bytes)).toThrow('latest.json is not valid UTF-8');
  });

  it.each([
    ['a leading surrogate in a value', '{"notes":"\\ud800"}'],
    ['a trailing surrogate in a value', '{"notes":"\\udc00"}'],
    ['a leading surrogate followed by other text', '{"notes":"\\ud83d x"}'],
    ['a surrogate in a key', '{"\\ud800":"x"}'],
    ['a surrogate in a nested object', '{"platforms":{"windows-x86_64":{"url":"a\\ud800"}}}'],
    ['a surrogate in a nested key', '{"platforms":{"\\udc00":{}}}'],
    ['a surrogate in an array', '{"platforms":["ok","\\ud800"]}'],
    // serde_json reads every token, so a value that a repeated key later overwrites still fails the manifest
    ['a surrogate in a value that a repeated key overwrites', '{"notes":"\\ud800","notes":"ok"}'],
    ['a surrogate in an object that a repeated key overwrites', '{"platforms":{"windows-x86_64":{"url":"a\\ud800"}},"platforms":{}}'],
    ['a surrogate in an array that a repeated key overwrites', '{"platforms":["\\ud800"],"platforms":[]}'],
    ['a surrogate in a key of an object that a repeated key overwrites', '{"platforms":{"\\udc00":{}},"platforms":{}}'],
  ])('rejects %s', (_name, json) => {
    expect(() => parseUpdaterManifest(text(json))).toThrow(LONE_SURROGATE);
  });

  it('keeps a repeated key whose earlier value is well formed, and reads the last one', () => {
    expect(parseUpdaterManifest(text('{"notes":"a\\ud83d\\ude00","notes":"ok"}'))).toEqual({ notes: 'ok' });
  });

  it('reads an escaped backslash and an escaped quote as text, not as the start of an escape', () => {
    expect(parseUpdaterManifest(text('{"notes":"\\\\ud800 \\" \\\\","url":"a"}'))).toEqual({ notes: '\\ud800 " \\', url: 'a' });
  });

  it('still rejects a byte-order mark and text that is not JSON', () => {
    expect(() => parseUpdaterManifest(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), text('{}')]))).toThrow(SyntaxError);
    expect(() => parseUpdaterManifest(text('{'))).toThrow(SyntaxError);
  });
});

describe('the published v0.10.0 release', () => {
  const tauriConfig = JSON.parse(fs.readFileSync(path.join(fixtureDirectory, '..', '..', '..', 'src-tauri', 'tauri.conf.json'), 'utf8'));
  const updaterAssets = expectedAssets('0.10.0').updater;
  const signatureTexts = Object.fromEntries(updaterAssets.map((name) => [name, readFixture(`${name}.sig`)]));
  const context = { repo: 'joelst/flint', tag: 'v0.10.0', version: '0.10.0', updaterAssets, signatureTexts };
  const manifest = () => JSON.parse(readFixture('latest.json'));

  it('was signed by the key the app embeds today, so installed apps can verify updates', () => {
    const configured = parsePublicKey(tauriConfig.plugins.updater.pubkey);
    for (const name of updaterAssets) {
      const signature = parseSignature(signatureTexts[name]);
      expect(signature.algorithm).toBe('ED');
      expect(signature.keyId.equals(configured.keyId)).toBe(true);
    }
    expect(trustedCommentFields(parseSignature(signatureTexts['Flint_0.10.0_x64_en-US.msi']).trustedComment)).toMatchObject({
      file: 'Flint_0.10.0_x64_en-US.msi', version: '0.10.0',
    });
  });

  it('passes the manifest checks unchanged', () => {
    expect(checkUpdaterManifest(manifest(), context)).toEqual([]);
  });

  it.each([
    ['a different version', (m) => { m.version = '0.10.1'; }, 'latest.json version is 0.10.1; expected 0.10.0'],
    ['no publication date', (m) => { delete m.pub_date; }, 'pub_date is missing'],
    ['a missing NSIS platform', (m) => { delete m.platforms['windows-x86_64-nsis']; }, 'has no windows-x86_64-nsis entry'],
    ['an unknown platform', (m) => { m.platforms['linux-x86_64'] = m.platforms['windows-x86_64']; }, 'unexpected platform linux-x86_64'],
    ['a url from another release', (m) => { m.platforms['windows-x86_64'].url = m.platforms['windows-x86_64'].url.replace('v0.10.0', 'v0.9.2'); }, 'is not a download url of v0.10.0'],
    ['no url', (m) => { delete m.platforms['windows-x86_64'].url; }, 'windows-x86_64: url (missing) is not a download url of v0.10.0'],
    ['a url that does not decode', (m) => { m.platforms['windows-x86_64'].url += '%E0%A4%A'; }, 'windows-x86_64: url is not valid'],
    ['a macOS entry pointing at the MSI', (m) => { m.platforms['darwin-aarch64'].url = m.platforms['windows-x86_64'].url; }, 'does not belong to that platform'],
    ['a signature that is not the published one', (m) => { m.platforms['windows-x86_64'].signature = m.platforms['windows-x86_64-nsis'].signature; }, 'signature differs from the published'],
  ])('fails when the manifest has %s', (_name, mutate, expected) => {
    const changed = manifest();
    mutate(changed);
    expect(checkUpdaterManifest(changed, context).join('\n')).toContain(expected);
  });

  it.each([
    ['a date alone', '2026-01-01'],
    ['no time zone', '2026-01-01T00:00:00'],
    ['no seconds', '2026-01-01T00:00Z'],
    ['free text', 'Jan 1, 2026'],
    ['slashes', '2026/01/01'],
    ['a space in place of the T', '2026-01-01 00:00:00Z'],
    ['an offset without a colon', '2026-01-01T00:00:00+0200'],
    ['an offset hour of 24', '2026-01-01T00:00:00+24:00'],
    ['an offset minute of 60', '2026-01-01T00:00:00+02:60'],
    ['a day the month does not have', '2026-02-31T00:00:00Z'],
    ['February 29 in a common year', '2026-02-29T00:00:00Z'],
    ['February 29 in a century year that is not a leap year', '2100-02-29T00:00:00Z'],
    ['a 13th month', '2026-13-01T00:00:00Z'],
    ['hour 24', '2026-01-01T24:00:00Z'],
    ['minute 60', '2026-01-01T00:60:00Z'],
    ['second 60', '2026-01-01T00:00:60Z'],
    ['a trailing word', '2026-01-01T00:00:00Z later'],
    ['a trailing line feed', '2026-01-01T00:00:00Z\n'],
    ['a two-digit year', '26-01-01T00:00:00Z'],
    ['a fraction with no digits', '2026-01-01T00:00:00.Z'],
    ['day 0', '2026-01-00T00:00:00Z'],
    ['day 31 of a 30-day month', '2026-04-31T00:00:00Z'],
    ['an array holding a valid timestamp', ['2026-01-01T00:00:00Z']],
    ['a leading space', ' 2026-01-01T00:00:00Z'],
    ['a number', 1767225600],
    ['an empty string', ''],
  ])('fails when pub_date is %s, which Tauri cannot read', (_name, value) => {
    const changed = manifest();
    changed.pub_date = value;
    expect(checkUpdaterManifest(changed, context)).toEqual(['latest.json pub_date is missing or not an RFC 3339 timestamp with a time zone']);
  });

  it.each([
    ['whole seconds', '2026-01-01T00:00:00Z'],
    ['fractional seconds as tauri-action writes them', '2026-10-07T19:23:03.679Z'],
    ['nanoseconds', '2026-12-31T23:59:59.999999999Z'],
    ['a positive offset', '2026-01-01T00:00:00+02:00'],
    ['a negative half-hour offset', '2026-01-01T00:00:00-05:30'],
    ['February 29 in a leap year', '2028-02-29T12:00:00Z'],
    ['February 29 in a century year that is a leap year', '2000-02-29T00:00:00Z'],
    ['the last day of a 30-day month', '2026-04-30T00:00:00Z'],
  ])('accepts a pub_date with %s', (_name, value) => {
    const changed = manifest();
    changed.pub_date = value;
    expect(checkUpdaterManifest(changed, context)).toEqual([]);
  });

  it.each([
    ['notes', 'a number', 123, 'latest.json notes is not a string; Tauri rejects the whole manifest'],
    ['notes', 'a boolean', true, 'latest.json notes is not a string; Tauri rejects the whole manifest'],
    ['notes', 'an array holding a string', ['What changed'], 'latest.json notes is not a string; Tauri rejects the whole manifest'],
    ['notes', 'an object', { body: 'What changed' }, 'latest.json notes is not a string; Tauri rejects the whole manifest'],
    ['signature', 'a number', 5, 'latest.json signature is not a string; Tauri rejects the whole manifest'],
    ['signature', 'an object', { text: 'x' }, 'latest.json signature is not a string; Tauri rejects the whole manifest'],
    ['url', 'a number', 5, 'latest.json url is not a URL; Tauri rejects the whole manifest'],
    ['url', 'text that is not a URL', 'not a url', 'latest.json url is not a URL; Tauri rejects the whole manifest'],
    ['url', 'a path with no host', '/download/Flint.msi', 'latest.json url is not a URL; Tauri rejects the whole manifest'],
  ])('fails when %s is %s, which Tauri cannot read as an optional field', (field, _name, value, expected) => {
    const changed = manifest();
    changed[field] = value;
    expect(checkUpdaterManifest(changed, context)).toEqual([expected]);
  });

  it.each([
    ['notes', 'absent', undefined],
    ['notes', 'null', null],
    ['notes', 'an empty string', ''],
    ['notes', 'text', 'What changed'],
    ['signature', 'null', null],
    ['signature', 'a string', 'a signature'],
    ['url', 'null', null],
    ['url', 'an absolute URL', 'https://github.com/joelst/flint/releases/download/v0.10.0/Flint_0.10.0_x64_en-US.msi'],
  ])('accepts %s that is %s', (field, _name, value) => {
    const changed = manifest();
    if (value === undefined) delete changed[field];
    else changed[field] = value;
    expect(checkUpdaterManifest(changed, context)).toEqual([]);
  });

  it.each([
    ['the same value', '0.10.0'],
    ['another value', '0.9.2'],
    ['null', null],
    ['a number', 7],
  ])('fails when name sits beside version with %s, which Tauri reads as one field twice', (_name, value) => {
    const changed = manifest();
    changed.name = value;
    expect(checkUpdaterManifest(changed, context)).toEqual(['latest.json has both version and name; Tauri reads them as one field and rejects the duplicate']);
  });

  it('reports only the missing version when name stands alone, since Tauri would take the name as the version', () => {
    const changed = manifest();
    delete changed.version;
    changed.name = '0.10.0';
    expect(checkUpdaterManifest(changed, context)).toEqual(['latest.json version is undefined; expected 0.10.0']);
  });

  it('fails when a signature file was never published', () => {
    const missing = { ...signatureTexts };
    delete missing['Flint_0.10.0_x64-setup.exe'];
    expect(checkUpdaterManifest(manifest(), { ...context, signatureTexts: missing }).join('\n')).toContain(
      'windows-x86_64-nsis: Flint_0.10.0_x64-setup.exe.sig was not published',
    );
  });

  it('reports platform names that collide with Object.prototype instead of throwing', () => {
    const text = JSON.stringify(manifest()).replace('"platforms":{', '"platforms":{"__proto__":{"url":"x"},"constructor":{},"toString":{},');
    expect(checkUpdaterManifest(JSON.parse(text), context)).toEqual([
      'latest.json has unexpected platform __proto__',
      'latest.json has unexpected platform constructor',
      'latest.json has unexpected platform toString',
    ]);
  });

  it('reports a signature that matches the published file but cannot be read', () => {
    const changed = manifest();
    changed.platforms['windows-x86_64'].signature = wrap('garbage');
    const garbled = { ...signatureTexts, 'Flint_0.10.0_x64_en-US.msi': wrap('garbage') };
    expect(checkUpdaterManifest(changed, { ...context, signatureTexts: garbled }).join('\n'))
      .toContain('windows-x86_64: signature is not a minisign file');
  });

  it('fails when the signed comment names another file or version', () => {
    const signer = createSigner();
    const build = (comment) => {
      const signature = signer.sign(Buffer.from('x'), comment);
      const entry = (asset) => ({ signature, url: `https://github.com/o/r/releases/download/v2.0.0/${asset}` });
      return {
        manifest: {
          version: '2.0.0',
          pub_date: '2026-01-01T00:00:00Z',
          platforms: {
            'windows-x86_64': entry('Flint_2.0.0_x64_en-US.msi'),
            'windows-x86_64-msi': entry('Flint_2.0.0_x64_en-US.msi'),
            'windows-x86_64-nsis': entry('Flint_2.0.0_x64-setup.exe'),
            'darwin-aarch64': entry('Flint_aarch64.app.tar.gz'),
            'darwin-aarch64-app': entry('Flint_aarch64.app.tar.gz'),
          },
        },
        signatureTexts: Object.fromEntries(expectedAssets('2.0.0').updater.map((name) => [name, signature])),
      };
    };
    const base = { repo: 'o/r', tag: 'v2.0.0', version: '2.0.0', updaterAssets: expectedAssets('2.0.0').updater };
    const wrongFile = build('file:other.bin\tversion:2.0.0');
    expect(checkUpdaterManifest(wrongFile.manifest, { ...base, signatureTexts: wrongFile.signatureTexts }).join('\n'))
      .toContain('signed file name is other.bin; expected Flint_2.0.0_x64_en-US.msi');
    const wrongVersion = build('file:Flint_2.0.0_x64_en-US.msi\tversion:1.0.0');
    expect(checkUpdaterManifest(wrongVersion.manifest, { ...base, signatureTexts: wrongVersion.signatureTexts }).join('\n'))
      .toContain('signed version is 1.0.0; expected 2.0.0');
    // The updater reads the first version field, so a repeated one is judged by its first value.
    const firstWrong = build('file:Flint_2.0.0_x64_en-US.msi\tversion:1.0.0\tversion:2.0.0');
    expect(checkUpdaterManifest(firstWrong.manifest, { ...base, signatureTexts: firstWrong.signatureTexts }).join('\n'))
      .toContain('signed version is 1.0.0; expected 2.0.0');
    const firstRight = build('file:Flint_2.0.0_x64_en-US.msi\tversion:2.0.0\tversion:1.0.0');
    expect(checkUpdaterManifest(firstRight.manifest, { ...base, signatureTexts: firstRight.signatureTexts }).join('\n'))
      .not.toContain('signed version');
    expect(checkUpdaterManifest(null, base)).toEqual(['latest.json is not a JSON object']);
  });
});

describe('asset inventory', () => {
  const complete = expectedAssets('0.12.0-1').all;

  it('expects the Tauri file names for each installer and its signature', () => {
    expect([...complete].sort()).toEqual([
      'Flint_0.12.0-1_aarch64.dmg',
      'Flint_0.12.0-1_x64-setup.exe',
      'Flint_0.12.0-1_x64-setup.exe.sig',
      'Flint_0.12.0-1_x64_en-US.msi',
      'Flint_0.12.0-1_x64_en-US.msi.sig',
      'Flint_aarch64.app.tar.gz',
      'Flint_aarch64.app.tar.gz.sig',
      'latest.json',
    ]);
    expect(checkAssetInventory(complete, '0.12.0-1')).toEqual([]);
  });

  it('reports missing, unexpected and duplicate assets', () => {
    const withoutDmg = complete.filter((name) => !name.endsWith('.dmg'));
    expect(checkAssetInventory([...withoutDmg, 'build.log'], '0.12.0-1')).toEqual([
      'missing asset Flint_0.12.0-1_aarch64.dmg',
      'unexpected asset build.log',
    ]);
    expect(checkAssetInventory([...complete, 'latest.json'], '0.12.0-1')).toContain('duplicate asset names');
  });

  it('drops the MSI for NSIS-only releases and then rejects one that is present', () => {
    const nsisOnly = expectedAssets('0.12.0-mvp', { windowsBundles: ['nsis'] }).all;
    expect(nsisOnly.some((name) => name.endsWith('.msi'))).toBe(false);
    expect(checkAssetInventory(nsisOnly, '0.12.0-mvp', { windowsBundles: ['nsis'] })).toEqual([]);
    expect(checkAssetInventory([...nsisOnly, 'Flint_0.12.0-mvp_x64_en-US.msi'], '0.12.0-mvp', { windowsBundles: ['nsis'] }))
      .toEqual(['unexpected asset Flint_0.12.0-mvp_x64_en-US.msi']);
  });
});

describe('updater manifest of an NSIS-only release', () => {
  const version = '0.12.0-rc1';
  const updaterAssets = expectedAssets(version, { windowsBundles: ['nsis'] }).updater;
  const signer = createSigner();
  const signatureTexts = Object.fromEntries(updaterAssets.map((name) => {
    const signedName = name === 'Flint_aarch64.app.tar.gz' ? 'Flint.app.tar.gz' : name;
    return [name, signer.sign(Buffer.from(name), `file:${signedName}\tversion:${version}`)];
  }));
  const entry = (name) => ({ signature: signatureTexts[name], url: `https://github.com/o/r/releases/download/v${version}/${name}` });
  const nsis = `Flint_${version}_x64-setup.exe`;
  const context = { repo: 'o/r', tag: `v${version}`, version, updaterAssets, signatureTexts };
  const manifest = () => ({
    version,
    pub_date: '2026-01-01T00:00:00Z',
    platforms: {
      'windows-x86_64': entry(nsis),
      'windows-x86_64-nsis': entry(nsis),
      'darwin-aarch64': entry('Flint_aarch64.app.tar.gz'),
      'darwin-aarch64-app': entry('Flint_aarch64.app.tar.gz'),
    },
  });

  it('needs no MSI platform', () => {
    expect(checkUpdaterManifest(manifest(), context)).toEqual([]);
  });

  it('rejects an MSI platform the build did not produce', () => {
    const changed = manifest();
    changed.platforms['windows-x86_64-msi'] = entry(nsis);
    expect(checkUpdaterManifest(changed, context)).toEqual(['latest.json has unexpected platform windows-x86_64-msi']);
  });
});

describe('release record', () => {
  const sha = 'a'.repeat(40);
  const digest = `sha256:${'b'.repeat(64)}`;
  const asset = (overrides = {}) => ({ name: 'Flint.msi', state: 'uploaded', size: 10, digest, ...overrides });
  const draft = (overrides = {}) => ({ draft: true, prerelease: false, target_commitish: sha, assets: [asset()], ...overrides });
  const options = (overrides = {}) => ({
    version: '0.12.0', channel: 'stable', published: false, commit: sha, actualDigests: { 'Flint.msi': digest }, ...overrides,
  });

  it('accepts a complete stable draft built from the expected commit', () => {
    expect(checkReleaseRecord(draft(), options())).toEqual({ problems: [], warnings: [] });
  });

  it('requires a draft before publishing and a published release afterwards', () => {
    expect(checkReleaseRecord(draft({ draft: false }), options()).problems).toEqual(['release is published; expected a draft']);
    expect(checkReleaseRecord(draft(), options({ published: true })).problems).toEqual(['release is a draft; expected published']);
    expect(checkReleaseRecord(draft({ draft: false }), options({ published: true })).problems).toEqual([]);
  });

  it('keeps stable releases out of the prerelease channel and evaluation releases out of latest', () => {
    expect(checkReleaseRecord(draft({ prerelease: true }), options()).problems)
      .toEqual(['prerelease flag is true; stable version 0.12.0 needs false']);
    expect(checkReleaseRecord(draft(), options({ channel: 'evaluation' })).problems)
      .toEqual(['prerelease flag is false; evaluation version 0.12.0 needs true']);
    expect(checkReleaseRecord(draft(), options({ version: '0.12.0-1' })).problems)
      .toEqual(['prerelease flag is false; stable version 0.12.0-1 needs true']);
    expect(checkReleaseRecord(draft({ prerelease: true }), options({ version: '0.12.0-1' })).problems).toEqual([]);
  });

  it('requires the release to tag the commit that was built, not a branch name', () => {
    const other = 'c'.repeat(40);
    expect(checkReleaseRecord(draft({ target_commitish: other }), options()).problems)
      .toEqual([`release targets ${other} but ${sha} was built; publishing would tag the wrong commit`]);
    expect(checkReleaseRecord(draft({ target_commitish: 'main' }), options()).problems).toHaveLength(1);
    expect(checkReleaseRecord(draft({ target_commitish: 'main' }), options({ commit: undefined })).problems).toEqual([]);
  });

  it('rejects an asset that is not fully uploaded or is empty', () => {
    expect(checkReleaseRecord(draft({ assets: [asset({ state: 'starter' })] }), options()).problems)
      .toEqual(['Flint.msi is starter, not uploaded']);
    expect(checkReleaseRecord(draft({ assets: [asset({ size: 0 })] }), options()).problems)
      .toEqual(['Flint.msi is empty']);
  });

  it('compares the downloaded bytes with the digest recorded at upload', () => {
    const wrong = `sha256:${'d'.repeat(64)}`;
    expect(checkReleaseRecord(draft(), options({ actualDigests: { 'Flint.msi': wrong } })).problems)
      .toEqual([`Flint.msi digest ${wrong} differs from the uploaded ${digest}`]);
  });

  it('refuses a draft asset that has no upload digest, since its bytes cannot be compared', () => {
    expect(checkReleaseRecord(draft({ assets: [asset({ digest: undefined })] }), options()))
      .toEqual({ problems: ['Flint.msi has no upload digest, so the download cannot be compared with the upload'], warnings: [] });
  });

  it('only warns about a missing digest on a release that was published before digests were recorded', () => {
    expect(checkReleaseRecord(draft({ draft: false, assets: [asset({ digest: undefined })] }), options({ published: true })))
      .toEqual({ problems: [], warnings: ['Flint.msi has no upload digest'] });
  });

  it('compares the downloaded size with the size the release lists, which is all a release without digests offers', () => {
    const undigested = (actualSizes) => checkReleaseRecord(
      draft({ draft: false, assets: [asset({ digest: undefined })] }),
      options({ published: true, actualDigests: {}, actualSizes }),
    ).problems;
    expect(undigested({ 'Flint.msi': 10 })).toEqual([]);
    expect(undigested({ 'Flint.msi': 4 })).toEqual(['Flint.msi downloaded 4 bytes but the release lists 10']);
    expect(undigested({ 'Flint.msi': 11 })).toEqual(['Flint.msi downloaded 11 bytes but the release lists 10']);
    expect(undigested({ 'Flint.msi': 0 })).toEqual(['Flint.msi downloaded 0 bytes but the release lists 10']);
    // A file that was not downloaded has nothing to compare, and an empty upload is already reported as empty.
    expect(undigested({})).toEqual([]);
    expect(checkReleaseRecord(draft({ assets: [asset({ size: 0 })] }), options({ actualSizes: { 'Flint.msi': 3 } })).problems)
      .toEqual(['Flint.msi is empty']);
  });
});

describe('version precedence', () => {
  it.each([
    ['0.10.0', '0.9.2', 1],
    ['0.9.2', '0.10.0', -1],
    ['1.0.0', '1.0.0', 0],
    ['0.12.0-1', '0.12.0', -1],
    ['0.12.0', '0.12.0-1', 1],
    ['0.12.0-2', '0.12.0-10', -1],
    ['0.12.0-alpha', '0.12.0-1', 1],
    ['0.12.0-1', '0.12.0-1.1', -1],
    ['0.12.0-rc.2', '0.12.0-rc.1', 1],
    ['0.12.0-rc.1', '0.12.0-rc.1', 0],
    ['0.12.0-1', '0.12.0-rc', -1],
  ])('%s against %s is %i', (a, b, expected) => {
    expect(compareVersions(a, b)).toBe(expected);
  });

  it('refuses text that is not a version', () => {
    expect(() => compareVersions('next', '1.0.0')).toThrow('cannot compare next and 1.0.0');
  });
});

describe('release verification command', () => {
  it('parses the flags the workflow passes', () => {
    expect(parseArguments(['--tag', 'v0.12.0-1', '--channel', 'evaluation', '--repo', 'a/b', '--windows-bundles', 'nsis', '--previous-tag', 'v0.10.0', '--commit', 'abc', '--published', '--dir', 'x', '--config-root', 'built']))
      .toMatchObject({
        tag: 'v0.12.0-1', version: '0.12.0-1', channel: 'evaluation', repo: 'a/b', windowsBundles: ['nsis'],
        previousTag: 'v0.10.0', commit: 'abc', published: true, dir: 'x', offline: false, configRoot: 'built',
      });
    expect(parseArguments(['--tag', 'v1.0.0', '--dir', 'x', '--offline', '--previous-tag', 'v0.10.0', '--config-root', 'built']))
      .toMatchObject({ dir: 'x', offline: true, previousTag: 'v0.10.0', configRoot: 'built', published: false });
    expect(parseArguments(['--tag', 'v1.0.0'])).toMatchObject({ channel: 'stable', published: false, windowsBundles: ['msi', 'nsis'] });
  });

  it.each([
    [[], '--tag must look like'],
    [['--tag', '1.0.0'], '--tag must look like'],
    [['--tag', 'v1.0.0', '--previous-tag', 'main'], '--previous-tag must look like'],
    [['--tag', 'v1.0.0', '--offline'], '--offline requires --dir'],
    [['--tag', 'v1.0.0', '--dir', 'x', '--offline', '--commit', 'abc'], '--offline cannot check --commit or --published'],
    [['--tag', 'v1.0.0', '--published', '--offline', '--dir', 'x'], '--offline cannot check --commit or --published'],
    [['--tag', 'v1.0.0', '--windows-bundles', 'msi,zip'], '--windows-bundles must list'],
    [['--tag', 'v1.0.0', '--repo'], '--repo requires a value'],
    [['--tag', 'v1.0.0', '--config-root'], '--config-root requires a value'],
    [['--tag', 'v1.0.0', '--bogus'], 'Unknown argument --bogus'],
  ])('rejects %j', (argv, message) => {
    expect(() => parseArguments(argv)).toThrow(message);
  });

  describe('against a generated release directory', () => {
    const version = '1.2.3';
    const base = `https://github.com/o/r/releases/download/v${version}/`;

    function buildRelease() {
      const signer = createSigner();
      const root = temporaryDirectory();
      fs.mkdirSync(path.join(root, 'src-tauri'));
      const writeConfig = (pubkey, endpoints = [CANONICAL_UPDATER_ENDPOINT]) => fs.writeFileSync(
        path.join(root, 'src-tauri', 'tauri.conf.json'),
        JSON.stringify({ plugins: { updater: { pubkey, endpoints } } }),
      );
      writeConfig(signer.pubkey);
      const dir = path.join(root, 'assets');
      fs.mkdirSync(dir);
      const { updater, all } = expectedAssets(version);
      const signatures = {};
      for (const name of all.filter((asset) => !asset.endsWith('.sig') && asset !== 'latest.json')) {
        const content = Buffer.from(`bytes of ${name}`);
        fs.writeFileSync(path.join(dir, name), content);
        if (updater.includes(name)) {
          const signedName = name === 'Flint_aarch64.app.tar.gz' ? 'Flint.app.tar.gz' : name;
          signatures[name] = signer.sign(content, `timestamp:1\tfile:${signedName}\tversion:${version}`);
          fs.writeFileSync(path.join(dir, `${name}.sig`), signatures[name]);
        }
      }
      const entry = (name) => ({ signature: signatures[name], url: `${base}${name}` });
      fs.writeFileSync(path.join(dir, 'latest.json'), JSON.stringify({
        version,
        pub_date: '2026-01-01T00:00:00.000Z',
        platforms: {
          'windows-x86_64': entry(updater[0]),
          'windows-x86_64-msi': entry(updater[0]),
          'windows-x86_64-nsis': entry(updater[1]),
          'darwin-aarch64': entry(updater[2]),
          'darwin-aarch64-app': entry(updater[2]),
        },
      }));
      const options = { tag: `v${version}`, version, channel: 'stable', repo: 'o/r', offline: true, dir, windowsBundles: ['msi', 'nsis'] };
      return { root, dir, options, writeConfig, signer };
    }
    const run = (release, extra = {}) => {
      const errors = [];
      const failures = verifyRelease({ ...release.options, ...extra.options }, { log() {}, error: (message) => errors.push(message) }, { configRoot: release.root, ...extra.deps });
      return { failures, errors };
    };

    it('accepts a complete, correctly signed release', () => {
      expect(run(buildRelease())).toEqual({ failures: [], errors: [] });
    });

    it('fails when an installer was changed after signing', () => {
      const release = buildRelease();
      fs.appendFileSync(path.join(release.dir, 'Flint_1.2.3_x64_en-US.msi'), 'x');
      expect(run(release).failures).toEqual(['Flint_1.2.3_x64_en-US.msi: the file does not match its signature']);
    });

    it('fails when the app embeds a different updater key', () => {
      const release = buildRelease();
      release.writeConfig(createSigner().pubkey);
      const { failures } = run(release);
      expect(failures).toHaveLength(3);
      expect(failures.every((message) => /signed with key/.test(message))).toBe(true);
    });

    // The release job runs the script from the workflow's own revision, and the built commit is a second checkout.
    describe('a built commit checked out apart from the script', () => {
      const quiet = { log() {}, error() {} };

      it('takes the updater key from that checkout, not from the one the script is in', () => {
        const release = buildRelease();
        // Without a root of its own the script reads this repository's tauri.conf.json, whose key did not sign the fixture.
        expect(verifyRelease(release.options, quiet).filter((message) => /signed with key/.test(message))).toHaveLength(3);
        expect(verifyRelease({ ...release.options, configRoot: release.root }, quiet)).toEqual([]);
      });

      it('reads the previous release key where the tags are, in that checkout', () => {
        const release = buildRelease();
        const seen = [];
        const readPreviousConfig = (tag, cwd) => {
          seen.push([tag, cwd]);
          return JSON.stringify({ plugins: { updater: { pubkey: release.signer.pubkey } } });
        };
        expect(verifyRelease({ ...release.options, previousTag: 'v1.2.2', configRoot: release.root }, quiet, { readPreviousConfig })).toEqual([]);
        expect(seen).toEqual([['v1.2.2', release.root]]);
      });
    });

    it('fails when the dmg or latest.json is missing', () => {
      const release = buildRelease();
      fs.rmSync(path.join(release.dir, 'Flint_1.2.3_aarch64.dmg'));
      expect(run(release).failures).toEqual(['missing asset Flint_1.2.3_aarch64.dmg']);
      fs.rmSync(path.join(release.dir, 'latest.json'));
      expect(run(release).failures).toEqual([
        'missing asset latest.json',
        'missing asset Flint_1.2.3_aarch64.dmg',
        'latest.json was not downloaded',
      ]);
    });

    it('fails on an empty file or a directory in place of an asset, offline', () => {
      const release = buildRelease();
      const dmg = path.join(release.dir, 'Flint_1.2.3_aarch64.dmg');
      expect(run(release)).toEqual({ failures: [], errors: [] });
      fs.writeFileSync(dmg, '');
      expect(run(release).failures).toEqual(['Flint_1.2.3_aarch64.dmg is empty']);
      fs.rmSync(dmg);
      fs.mkdirSync(dmg);
      expect(run(release).failures).toEqual(['Flint_1.2.3_aarch64.dmg is not a regular file']);
    });

    describe('an entry that is not a regular file, offline', () => {
      // Each is a file the verifier would read next: the manifest, a signature and a signed installer.
      const names = ['latest.json', 'Flint_1.2.3_x64_en-US.msi.sig', 'Flint_1.2.3_x64_en-US.msi'];

      // What the link points at fails the next check, so a read through it would add a second failure.
      for (const name of names) {
        it(`does not read through a symlink named ${name}`, (context) => {
          const release = buildRelease();
          const entry = path.join(release.dir, name);
          const target = path.join(release.root, 'elsewhere');
          fs.writeFileSync(target, 'not what was published');
          fs.rmSync(entry);
          symlinkFixture(target, entry, context);
          expect(run(release).failures).toEqual([`${name} is not a regular file`]);
        });
      }

      // Opening a FIFO that has no writer blocks for good, so the verifier runs in a child that is killed after a
      // timeout: a regression is then a failed assertion, not a test run that never ends.
      describe.skipIf(process.platform === 'win32')('a FIFO', () => {
        const verifier = path.join(path.dirname(fileURLToPath(import.meta.url)), 'verify-release-assets.cjs');
        const program = `
          const { verifyRelease } = require(${JSON.stringify(verifier)});
          const log = { log() {}, error: (message) => console.error(message) };
          const failures = verifyRelease(JSON.parse(process.argv[1]), log, { configRoot: process.argv[2] });
          process.exit(failures.length === 0 ? 0 : 1);
        `;

        for (const name of names) {
          it(`named ${name} is reported without being opened`, () => {
            const release = buildRelease();
            const entry = path.join(release.dir, name);
            fs.rmSync(entry);
            expect(spawnSync('mkfifo', [entry]).status).toBe(0);
            const child = spawnSync(process.execPath, ['-e', program, JSON.stringify(release.options), release.root], { encoding: 'utf8', timeout: 15_000 });
            expect(child.error).toBeUndefined();
            expect(child.stderr).toBe(`✗ ${name} is not a regular file\n`);
            expect(child.status).toBe(1);
          });
        }
      });
    });

    it('fails on a latest.json that is not JSON', () => {
      const release = buildRelease();
      fs.writeFileSync(path.join(release.dir, 'latest.json'), '{');
      expect(run(release).failures[0]).toMatch(/^latest\.json is not valid JSON/);
    });

    it('fails on a latest.json that Tauri could not read as text, and accepts valid multibyte text', () => {
      const release = buildRelease();
      const manifestPath = path.join(release.dir, 'latest.json');
      const rest = fs.readFileSync(manifestPath).subarray(1);
      const withNotes = (...parts) => fs.writeFileSync(manifestPath, Buffer.concat([Buffer.from('{"notes":"'), ...parts, Buffer.from('",'), rest]));
      withNotes(Buffer.from('clé 😀'));
      expect(run(release)).toEqual({ failures: [], errors: [] });
      withNotes(Buffer.from([0xff]));
      expect(run(release).failures).toEqual(['latest.json is not valid UTF-8']);
      withNotes(Buffer.from('\\ud800'));
      expect(run(release).failures).toEqual(['latest.json has a lone surrogate escape in a string or key; Tauri rejects the whole manifest']);
    });

    it('fails on a signature file holding a raw invalid byte, which the lossy read would turn into U+FFFD', () => {
      const release = buildRelease();
      fs.appendFileSync(path.join(release.dir, 'Flint_1.2.3_x64_en-US.msi.sig'), Buffer.from([0xff]));
      expect(run(release).failures).toContain('Flint_1.2.3_x64_en-US.msi: signature is not valid base64');
    });

    it('fails on an updater key padded with whitespace in tauri.conf.json, which the updater does not trim', () => {
      const release = buildRelease();
      release.writeConfig(`${release.signer.pubkey}\n`);
      expect(run(release).failures).toEqual(['updater public key is not valid base64']);
      release.writeConfig(release.signer.pubkey);
      expect(run(release)).toEqual({ failures: [], errors: [] });
    });

    it('fails on a non-canonical updater endpoint', () => {
      const release = buildRelease();
      release.writeConfig(release.signer.pubkey, ['https://example.com/latest.json']);
      expect(run(release).failures).toEqual([`updater endpoint must be exactly ${CANONICAL_UPDATER_ENDPOINT}`]);
    });

    it('fails on a malformed updater key', () => {
      const release = buildRelease();
      release.writeConfig(wrap('not a key'));
      expect(run(release).failures).toEqual(['updater public key is not a minisign file']);
      release.writeConfig('not a key');
      expect(run(release).failures).toEqual(['updater public key is not valid base64']);
    });

    it('refuses a prerelease on the stable channel and an invalid version', () => {
      const release = buildRelease();
      expect(run(release, { options: { tag: 'v1.2.3-1', version: '1.2.3-1' } }).failures).toEqual([
        '1.2.3-1 is a prerelease but the release channel is stable',
      ]);
      expect(run(release, { options: { version: 'next' } }).failures).toEqual(['invalid version']);
    });

    describe('updater key continuity with the previous release', () => {
      const previous = (pubkey, tag = 'v1.0.0') => ({
        options: { previousTag: tag },
        deps: { readPreviousConfig: () => JSON.stringify({ plugins: { updater: { pubkey } } }) },
      });

      it('passes when the key is unchanged and the version is newer', () => {
        const release = buildRelease();
        expect(run(release, previous(release.signer.pubkey)).failures).toEqual([]);
      });

      // The updater checks the key id and the Ed25519 key; the untrusted comment in front of them is neither.
      const keyFile = (comment, keyId, key) => wrap(`untrusted comment: ${comment}\n${Buffer.concat([Buffer.from('Ed'), keyId, key]).toString('base64')}\n`);

      it('passes when only the untrusted comment of the key differs', () => {
        const release = buildRelease();
        const { keyId, key } = parsePublicKey(release.signer.pubkey);
        const recommented = keyFile('a different comment', keyId, key);
        expect(recommented).not.toBe(release.signer.pubkey);
        expect(run(release, previous(recommented)).failures).toEqual([]);
      });

      it('fails when the key id or the key bytes differ behind the same comment', () => {
        const release = buildRelease();
        const { keyId, key } = parsePublicKey(release.signer.pubkey);
        const comment = `minisign public key: ${formatKeyId(keyId)}`;
        const otherId = Buffer.from(keyId);
        otherId[0] ^= 1;
        const otherKey = Buffer.from(key);
        otherKey[0] ^= 1;
        for (const pubkey of [keyFile(comment, otherId, key), keyFile(comment, keyId, otherKey)]) {
          expect(run(release, previous(pubkey)).failures).toEqual([
            'updater key differs from v1.0.0; apps installed from it cannot verify this release',
          ]);
        }
      });

      it('fails when the previous key is not a key at all', () => {
        const release = buildRelease();
        expect(run(release, previous(wrap('not a key'))).failures).toEqual([
          'updater key differs from v1.0.0; apps installed from it cannot verify this release',
        ]);
      });

      it('fails when the key changed', () => {
        const release = buildRelease();
        expect(run(release, previous(createSigner().pubkey)).failures).toEqual([
          'updater key differs from v1.0.0; apps installed from it cannot verify this release',
        ]);
      });

      it('fails when the version is not newer than the previous release', () => {
        const release = buildRelease();
        expect(run(release, previous(release.signer.pubkey, 'v1.2.3')).failures).toEqual([
          '1.2.3 is not newer than v1.2.3, so the updater would never offer it',
        ]);
      });

      it('reports a previous tag that cannot be read', () => {
        const release = buildRelease();
        const unreadable = { options: { previousTag: 'v0.0.1' }, deps: { readPreviousConfig: () => { throw new Error('unknown revision'); } } };
        expect(run(release, unreadable).failures).toEqual(['could not read v0.0.1: unknown revision']);
      });
    });

    describe('through the GitHub release record', () => {
      const sha = 'a'.repeat(40);
      const digestOf = (file) => `sha256:${crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')}`;

      // Stands in for `gh`: serves the generated directory as the release's assets and records every download.
      function onlineRelease({ record = {}, tagCommit = sha, published = false } = {}) {
        const release = buildRelease();
        const downloadDirectory = temporaryDirectory();
        const downloads = [];
        const asset = (name, index) => ({
          id: index + 1,
          name,
          state: 'uploaded',
          size: fs.statSync(path.join(release.dir, name)).size,
          digest: digestOf(path.join(release.dir, name)),
        });
        const releaseRecord = {
          draft: !published,
          prerelease: false,
          target_commitish: sha,
          assets: fs.readdirSync(release.dir).map(asset),
          ...record,
        };
        const github = {
          findRelease: () => releaseRecord,
          downloadAsset: (_repo, entry, destination) => {
            downloads.push(destination);
            fs.copyFileSync(path.join(release.dir, entry.name), destination);
          },
          resolveTagCommit: () => {
            if (tagCommit instanceof Error) throw tagCommit;
            return tagCommit;
          },
        };
        const options = { ...release.options, offline: false, dir: downloadDirectory, commit: sha, published };
        return { release, releaseRecord, downloads, downloadDirectory, github, options };
      }
      const verify = (online, github = online.github) => {
        const errors = [];
        const lines = [];
        const failures = verifyRelease(online.options, { log: (message) => lines.push(message), error: (message) => errors.push(message) }, { configRoot: online.release.root, github });
        return { failures, errors, lines };
      };

      it('accepts a draft whose uploads and target commit match when its tag does not exist yet', () => {
        const online = onlineRelease({ tagCommit: null });
        const resolved = [];
        const github = { ...online.github, resolveTagCommit: (repo, tag) => { resolved.push([repo, tag]); return null; } };
        const { failures, lines } = verify(online, github);
        expect(failures).toEqual([]);
        expect(resolved).toEqual([['o/r', 'v1.2.3']]);
        expect(online.downloads).toHaveLength(8);
        expect(lines).toContain('✓ tag v1.2.3 does not exist yet; publishing creates it at the target of the draft');
      });

      // The download opens its destination for writing: a symlink there would be written through to whatever it
      // names, and a FIFO would block the open, so only nothing or a regular file may be in the way.
      it('does not download over a symlink that already holds an asset name', (context) => {
        const online = onlineRelease();
        const target = path.join(online.release.root, 'precious');
        const destination = path.join(online.downloadDirectory, 'latest.json');
        fs.writeFileSync(target, 'keep me');
        symlinkFixture(target, destination, context);
        expect(verify(online).failures).toEqual([`latest.json already exists in ${online.downloadDirectory} and is not a regular file`]);
        expect(online.downloads).not.toContain(destination);
        expect(fs.readFileSync(target, 'utf8')).toBe('keep me');
      });

      // The same holds for an expected name the release lacks: it is still read afterwards if something is there.
      it('does not read a symlink that holds the name of an asset the release does not have', (context) => {
        const online = onlineRelease();
        online.releaseRecord.assets = online.releaseRecord.assets.filter((asset) => asset.name !== 'latest.json');
        const target = path.join(online.release.root, 'elsewhere');
        fs.writeFileSync(target, 'not what was published');
        symlinkFixture(target, path.join(online.downloadDirectory, 'latest.json'), context);
        expect(verify(online).failures).toEqual([`latest.json already exists in ${online.downloadDirectory} and is not a regular file`]);
      });

      it('accepts a draft whose existing tag already points at the built commit', () => {
        const { failures, lines } = verify(onlineRelease());
        expect(failures).toEqual([]);
        expect(lines).toContain(`✓ tag v1.2.3 points at the built commit ${sha}`);
      });

      // Publishing keeps a tag that already exists, whatever target_commitish says, so the draft's own
      // target is not enough: here it names the built commit while the tag names another.
      it('refuses a draft whose existing tag points at another commit', () => {
        const other = 'c'.repeat(40);
        const online = onlineRelease({ tagCommit: other });
        expect(online.releaseRecord.target_commitish).toBe(sha);
        expect(verify(online).failures).toEqual([
          `tag v1.2.3 already points at ${other} but ${sha} was built; publishing the draft would keep that tag`,
        ]);
      });

      it('refuses a draft when the tag lookup fails for any reason other than a missing tag', () => {
        expect(verify(onlineRelease({ tagCommit: new Error('gh api failed: HTTP 502') })).failures)
          .toEqual(['could not resolve tag v1.2.3: gh api failed: HTTP 502']);
      });

      it('does not look a draft tag up when no commit was given', () => {
        const online = onlineRelease();
        online.options.commit = undefined;
        const github = { ...online.github, resolveTagCommit: () => { throw new Error('must not be called'); } };
        expect(verify(online, github).failures).toEqual([]);
      });

      it('refuses a draft asset with no upload digest and says so before reporting anything as matched', () => {
        const online = onlineRelease();
        const [missing] = online.releaseRecord.assets;
        delete missing.digest;
        const { failures, lines } = verify(online);
        expect(failures).toEqual([`${missing.name} has no upload digest, so the download cannot be compared with the upload`]);
        expect(lines.some((line) => line.includes('assets match their upload digests'))).toBe(false);
      });

      it('counts only the assets that were compared with an upload digest', () => {
        const all = verify(onlineRelease());
        expect(all.lines).toContain('✓ release v1.2.3 record is consistent: draft, prerelease=false, 8 of 8 assets match their upload digests');
        const online = onlineRelease({ published: true, record: { target_commitish: 'main' } });
        const [first, second] = online.releaseRecord.assets;
        delete first.digest;
        delete second.digest;
        const { failures, lines } = verify(online);
        expect(failures).toEqual([]);
        expect(lines).toContain('✓ release v1.2.3 record is consistent: published, prerelease=false, 6 of 8 assets match their upload digests');
        expect(lines).toContain(`! ${first.name} has no upload digest`);
        expect(lines).toContain(`! ${second.name} has no upload digest`);
      });

      it('downloads only the files the release should contain', () => {
        const online = onlineRelease();
        const stray = (name, id) => ({ id, name, state: 'uploaded', size: 1, digest: `sha256:${'0'.repeat(64)}` });
        online.releaseRecord.assets.push(stray('../../outside.txt', 98), stray('build.log', 99));

        const { failures, lines } = verify(online);
        expect(failures).toEqual(['unexpected asset ../../outside.txt', 'unexpected asset build.log']);
        // The two strays are listed but never downloaded, so they are not counted as compared.
        expect(lines).toContain('✓ release v1.2.3 record is consistent: draft, prerelease=false, 8 of 10 assets match their upload digests');

        expect(online.downloads.every((destination) => path.dirname(destination) === online.downloadDirectory)).toBe(true);
        expect(online.downloads.map((destination) => path.basename(destination))).not.toContain('build.log');
        expect(fs.existsSync(path.resolve(online.downloadDirectory, '../../outside.txt'))).toBe(false);
      });

      it('requires a draft to target the commit that was built', () => {
        const online = onlineRelease({ record: { target_commitish: 'main' } });
        expect(verify(online).failures).toEqual([`release targets main but ${sha} was built; publishing would tag the wrong commit`]);
      });

      it('fails when a download differs from the digest recorded at upload', () => {
        const online = onlineRelease();
        const altered = {
          ...online.github,
          downloadAsset: (repo, entry, destination) => {
            online.github.downloadAsset(repo, entry, destination);
            if (entry.name === 'Flint_1.2.3_x64-setup.exe') fs.appendFileSync(destination, 'x');
          },
        };
        const { failures } = verify(online, altered);
        expect(failures.some((message) => message.startsWith('Flint_1.2.3_x64-setup.exe digest sha256:') && message.includes('differs from the uploaded'))).toBe(true);
      });

      describe('once published', () => {
        // After a draft built from a dispatch run is published in the UI, GitHub reports the branch here.
        const published = (overrides = {}) => onlineRelease({ published: true, record: { target_commitish: 'main' }, ...overrides });

        it('compares the commit the tag points at rather than target_commitish', () => {
          const online = published();
          const resolved = [];
          const github = { ...online.github, resolveTagCommit: (repo, tag) => { resolved.push([repo, tag]); return sha; } };
          expect(verify(online, github).failures).toEqual([]);
          expect(resolved).toEqual([['o/r', 'v1.2.3']]);
        });

        it('fails when the tag points at another commit', () => {
          const other = 'c'.repeat(40);
          expect(verify(published({ tagCommit: other })).failures).toEqual([`tag v1.2.3 points at ${other} but ${sha} was built`]);
        });

        it('fails when the tag cannot be resolved', () => {
          expect(verify(published({ tagCommit: new Error('Not Found') })).failures).toEqual(['could not resolve tag v1.2.3: Not Found']);
        });

        // The DMG has no updater signature, so with no upload digest its size is all that can catch a
        // download that stopped early. The intact download is the positive control.
        it('fails when a download is shorter than the release lists and no digest vouches for it', () => {
          const online = published();
          const dmg = online.releaseRecord.assets.find((entry) => entry.name.endsWith('.dmg'));
          delete dmg.digest;
          const cutShort = {
            ...online.github,
            downloadAsset: (repo, entry, destination) => {
              online.github.downloadAsset(repo, entry, destination);
              if (entry.name === dmg.name) fs.truncateSync(destination, dmg.size - 1);
            },
          };
          expect(verify(online).failures).toEqual([]);
          expect(verify(online, cutShort).failures).toEqual([`${dmg.name} downloaded ${dmg.size - 1} bytes but the release lists ${dmg.size}`]);
        });

        it('fails when the tag does not exist', () => {
          expect(verify(published({ tagCommit: null })).failures).toEqual(['tag v1.2.3 does not exist, but the release is published']);
        });

        it('does not look the tag up when no commit was given', () => {
          const online = published();
          online.options.commit = undefined;
          const github = { ...online.github, resolveTagCommit: () => { throw new Error('must not be called'); } };
          expect(verify(online, github).failures).toEqual([]);
        });
      });
    });
  });

  // The download hands `gh` a descriptor to write the asset to. Opening an existing file for writing would truncate it
  // where it is: a hard link shares that file with every other name it has, and a symlink leads to whatever it names.
  describe('downloading an asset through gh', () => {
    // Stands in for `gh api`, which writes the asset to the descriptor it is given.
    const fakeGh = (bytes) => (_command, _args, options) => {
      fs.writeSync(options.stdio[1], bytes);
      return { status: 0 };
    };
    const download = (destination) => downloadAsset('o/r', { id: 7, name: path.basename(destination) }, destination, fakeGh('published bytes'));
    const spot = () => {
      const directory = temporaryDirectory();
      const unrelated = path.join(directory, 'unrelated');
      fs.writeFileSync(unrelated, 'keep me');
      return { unrelated, destination: path.join(directory, 'latest.json') };
    };

    it('writes the asset to a name nothing holds, and over a longer file without leaving its tail', () => {
      const { destination } = spot();
      download(destination);
      expect(fs.readFileSync(destination, 'utf8')).toBe('published bytes');
      fs.writeFileSync(destination, 'an older file that is much longer than the published one');
      download(destination);
      expect(fs.readFileSync(destination, 'utf8')).toBe('published bytes');
    });

    it('does not write through a hard link to another file', (context) => {
      const { unrelated, destination } = spot();
      hardLinkFixture(unrelated, destination, context);
      download(destination);
      expect(fs.readFileSync(unrelated, 'utf8')).toBe('keep me');
      expect(fs.readFileSync(destination, 'utf8')).toBe('published bytes');
    });

    it('does not write through a symlink either, and replaces the link', (context) => {
      const { unrelated, destination } = spot();
      symlinkFixture(unrelated, destination, context);
      download(destination);
      expect(fs.readFileSync(unrelated, 'utf8')).toBe('keep me');
      expect(fs.lstatSync(destination).isSymbolicLink()).toBe(false);
      expect(fs.readFileSync(destination, 'utf8')).toBe('published bytes');
    });

    // Something can appear under the name after it was removed. Creating the file exclusively turns that into an
    // error, where an open for writing would truncate whatever the new entry leads to.
    it('does not truncate a hard link that appears after the name was removed', (context) => {
      const { unrelated, destination } = spot();
      const probe = `${destination}.probe`;
      hardLinkFixture(unrelated, probe, context);
      fs.rmSync(probe);
      const remove = fs.rmSync;
      const spy = vi.spyOn(fs, 'rmSync').mockImplementation((...args) => {
        remove(...args);
        fs.linkSync(unrelated, destination);
      });
      try {
        expect(() => download(destination)).toThrow(/EEXIST/);
      } finally {
        spy.mockRestore();
      }
      expect(fs.readFileSync(unrelated, 'utf8')).toBe('keep me');
    });

    it('does not remove a directory that stands where the asset goes', () => {
      const { destination } = spot();
      fs.mkdirSync(destination);
      fs.writeFileSync(path.join(destination, 'inner'), 'keep me');
      expect(() => download(destination)).toThrow(/EISDIR/);
      expect(fs.readFileSync(path.join(destination, 'inner'), 'utf8')).toBe('keep me');
    });
  });

  describe('looking a tag up through gh', () => {
    const lookup = 'repos/o/r/git/ref/tags/v1.2.3';

    it('reports a tag that does not exist as null', () => {
      const missing = () => { throw new Error(`gh api ${lookup} failed: gh: Not Found (HTTP 404)`); };
      expect(resolveTagCommit('o/r', 'v1.2.3', missing)).toBeNull();
    });

    it('does not mistake any other failure for a missing tag', () => {
      const unavailable = () => { throw new Error(`gh api ${lookup} failed: gh: HTTP 502`); };
      expect(() => resolveTagCommit('o/r', 'v1.2.3', unavailable)).toThrow('HTTP 502');
    });

    it('follows an annotated tag to its commit, and only the first lookup can mean there is no tag', () => {
      const object = (sha, type) => JSON.stringify({ sha, type });
      const annotated = (args) => (args[1] === lookup ? object('t1', 'tag') : object('c1', 'commit'));
      expect(resolveTagCommit('o/r', 'v1.2.3', annotated)).toBe('c1');

      const tagObjectMissing = (args) => {
        if (args[1] === lookup) return object('t1', 'tag');
        throw new Error('gh api repos/o/r/git/tags/t1 failed: gh: Not Found (HTTP 404)');
      };
      expect(() => resolveTagCommit('o/r', 'v1.2.3', tagObjectMissing)).toThrow('HTTP 404');
    });
  });
});
