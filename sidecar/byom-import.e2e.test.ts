// End-to-end coverage for the BYOM import path.
//
// These tests drive the real sidecar over its JSON-lines protocol and then ask the real
// Foundry SDK whether the imported model is registered. That last step is the point:
// unit tests can prove Flint writes the files it intends to, but only the local catalog
// can prove Foundry kept the session task.
//
// Everything happens under a throwaway appName, so the developer's own ~/.flint is never
// touched.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import fs from 'node:fs';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { killAndWait } from './test-process.js';

const APP = `flint-byom-test-${process.pid}`;
const appHome = path.join(os.homedir(), `.${APP}`);
const cacheRoot = path.join(appHome, 'cache', 'models');
// The native core loaded into this test process keeps its log file open until the process exits,
// so a log under appHome could never be deleted and would leave the directory behind in the home
// folder. Its log goes to the temp folder instead; the sidecar's own log stays under appHome and
// is removable once the sidecar has exited.
const nativeLogsDir = path.join(os.tmpdir(), `${APP}-native-logs`);
const libraryPath = path.resolve(
  'node_modules/foundry-local-sdk/prebuilds/win32-x64',
);

// The native core is Windows-only and ships as a platform binary. Tests that ask the
// real SDK to resolve an imported model can only run where that binary exists; the
// rest of this file drives the sidecar directly and runs everywhere.
const hasNativeSdk = process.platform === 'win32'
  && fs.existsSync(path.join(libraryPath, 'foundry_local.dll'));
const CUSTOM_TEMPLATE = {
  system: '[SYS]{Content}[/SYS]',
  user: '[U]{Content}[/U]',
  assistant: '[A]{Content}[/A]',
  prompt: '[U]{Content}[/U][A]',
};

let proc: ChildProcessWithoutNullStreams;
let nextId = 1;
const pending = new Map<number, (msg: any) => void>();
let nativeManager: any;

async function getNativeManager() {
  if (nativeManager) return nativeManager;
  const { FoundryLocalManager } = await import('foundry-local-sdk');
  nativeManager = (FoundryLocalManager as any).create({
    appName: APP,
    logLevel: 'error',
    logsDir: nativeLogsDir,
    libraryPath,
  });
  return nativeManager;
}

function send(cmd: string, payload: Record<string, unknown> = {}): Promise<any> {
  const id = nextId++;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    proc.stdin.write(`${JSON.stringify({ id, cmd, ...payload })}\n`);
  });
}

/** A synthetic repo shaped like a real HF ONNX export: nested, no inference_model.json. */
function makeSourceRepo(options: { nested?: boolean; chatTemplate?: string | null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'byom-src-'));
  const dir = options.nested === false ? root : path.join(root, 'onnx');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'genai_config.json'),
    JSON.stringify({ model: { type: 'qwen3', context_length: 4096, decoder: { filename: 'model.onnx' } } }),
  );
  fs.writeFileSync(path.join(dir, 'model.onnx'), Buffer.alloc(1024, 7));
  fs.writeFileSync(path.join(dir, 'tokenizer.json'), '{"version":"1.0"}');
  const tpl = options.chatTemplate === undefined ? '<|im_start|>user\n{{ x }}<|im_end|>' : options.chatTemplate;
  if (tpl !== null) fs.writeFileSync(path.join(dir, 'chat_template.jinja'), tpl);
  return root;
}

/** Nested ONNX folder whose architecture names it as embeddings, with no chat template. */
function makeEmbeddingSourceRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'byom-embed-'));
  const dir = path.join(root, 'onnx');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'genai_config.json'),
    JSON.stringify({ model: { type: 'qwen3-embedding', context_length: 8192, decoder: { filename: 'model.onnx' } } }),
  );
  fs.writeFileSync(path.join(dir, 'model.onnx'), Buffer.alloc(1024, 7));
  fs.writeFileSync(path.join(dir, 'tokenizer.json'), '{"version":"1.0"}');
  return root;
}

const tempDirs: string[] = [];
function track(dir: string) { tempDirs.push(dir); return dir; }

beforeAll(async () => {
  proc = spawn(process.execPath, ['sidecar/foundry-sidecar.js'], {
    cwd: process.cwd(),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const rl = readline.createInterface({ input: proc.stdout });
  rl.on('line', (line) => {
    let msg: any;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg?.id && pending.has(msg.id)) {
      // Accelerator downloads emit progress on this command's id before the reply.
      if (msg.progress !== undefined || msg.stream) return;
      pending.get(msg.id)!(msg);
      pending.delete(msg.id);
    }
  });
  await new Promise<void>((resolve) => {
    const t = setTimeout(resolve, 15000);
    const probe = readline.createInterface({ input: proc.stderr });
    probe.on('line', () => {});
    const check = setInterval(() => {
      if (proc.pid) { clearInterval(check); clearTimeout(t); resolve(); }
    }, 50);
  });
  // init binds the cache root to our throwaway appName.
  await send('init', { appName: APP, logLevel: 'error' });
  // Catalog mutations are gated behind accelerator registration so they cannot commit an
  // incomplete SDK snapshot. Establish provider setup once; the first mutation below still
  // owns the initial native catalog scan and has a matching timeout.
  await send('ensureAccelerators');
}, 600_000);

afterAll(async () => {
  if (proc) await killAndWait(proc);
  for (const d of tempDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
  // appHome holds only the sidecar's files now, so a failure here is a real leak: say so.
  try {
    fs.rmSync(appHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch (error) {
    console.warn(`Could not remove ${appHome}: ${(error as Error).message}`);
  }
  // Still open in this process on Windows; the OS temp folder is where such debris belongs.
  try { fs.rmSync(nativeLogsDir, { recursive: true, force: true }); } catch {}
}, 15000);

describe('BYOM inspect', () => {
  it('accepts a nested HF-style export and reads its metadata', async () => {
    const src = track(makeSourceRepo());
    const res = await send('inspectModelFolder', { folderPath: src });
    expect(res.ok).toBe(true);
    expect(res.result.ok).toBe(true);
    expect(res.result.nested).toBe(true);
    expect(res.result.detected.architecture).toBe('qwen3');
    expect(res.result.detected.contextLength).toBe(4096);
    expect(res.result.detected.templateConfident).toBe(true);
  });

  it('rejects a GGUF folder with an explicit reason', async () => {
    const bad = track(fs.mkdtempSync(path.join(os.tmpdir(), 'byom-bad-')));
    fs.writeFileSync(path.join(bad, 'model.gguf'), 'x');
    const res = await send('inspectModelFolder', { folderPath: bad });
    expect(res.ok).toBe(true);
    expect(res.result.ok).toBe(false);
    expect(JSON.stringify(res.result.reasons)).toMatch(/genai_config/);
  });

  it('errors on a folder that does not exist', async () => {
    const res = await send('inspectModelFolder', { folderPath: path.join(os.tmpdir(), 'definitely-not-here-xyz') });
    expect(res.ok).toBeFalsy();
    expect(String(res.error)).toMatch(/does not exist/i);
  });
});

describe('BYOM import', () => {
  it('imports, authors inference_model.json, and leaves no staging directory', async () => {
    const src = track(makeSourceRepo());
    const res = await send('importModelFolder', { folderPath: src, name: 'imported-a' });
    expect(res.ok, JSON.stringify(res)).toBe(true);

    const dir = res.result.path;
    expect(fs.existsSync(dir)).toBe(true);
    expect(fs.readdirSync(path.dirname(dir)).some((n) => n.startsWith('.staging'))).toBe(false);

    const inf = JSON.parse(fs.readFileSync(path.join(dir, 'v1', 'inference_model.json'), 'utf8'));
    expect(inf.Name).toBe('imported-a:1');
    expect(inf.PromptTemplate.user).toContain('<|im_start|>');

    // Ownership marker is what lets Flint know it may delete this directory later.
    expect(fs.existsSync(path.join(dir, '.flint-import.json'))).toBe(true);
  }, 120000);

  it('refuses to overwrite an existing model', async () => {
    const src = track(makeSourceRepo());
    await send('importModelFolder', { folderPath: src, name: 'imported-dup' });
    const again = await send('importModelFolder', { folderPath: src, name: 'imported-dup' });
    expect(again.ok).toBeFalsy();
    expect(String(again.error)).toMatch(/already exists/i);
  });

  it('refuses a source folder that already lives in the cache', async () => {
    const src = track(makeSourceRepo());
    const first = await send('importModelFolder', { folderPath: src, name: 'imported-b' });
    expect(first.ok).toBe(true);
    const res = await send('importModelFolder', { folderPath: first.result.path, name: 'imported-b-copy' });
    expect(res.ok).toBeFalsy();
    expect(String(res.error)).toMatch(/already inside/i);
  });

  it('sanitizes a traversal name instead of escaping the cache root', async () => {
    const src = track(makeSourceRepo());
    const res = await send('importModelFolder', { folderPath: src, name: '../../escape-attempt' });
    expect(res.ok).toBe(true);
    const rel = path.relative(path.resolve(cacheRoot), path.resolve(res.result.path));
    expect(rel.startsWith('..')).toBe(false);
    expect(path.isAbsolute(rel)).toBe(false);
  });

  it('leaves nothing behind when validation fails', async () => {
    const bad = track(fs.mkdtempSync(path.join(os.tmpdir(), 'byom-bad2-')));
    fs.writeFileSync(path.join(bad, 'readme.md'), 'not a model');
    const res = await send('importModelFolder', { folderPath: bad, name: 'should-not-exist' });
    expect(res.ok).toBeFalsy();
    const publisherDir = path.join(cacheRoot, 'Imported');
    if (fs.existsSync(publisherDir)) {
      expect(fs.readdirSync(publisherDir).some((n) => n.includes('should-not-exist'))).toBe(false);
    }
  });

  it('rejects an unknown field on the command', async () => {
    const res = await send('importModelFolder', { folderPath: 'x', name: 'y', evil: 1 });
    expect(res.ok).toBeFalsy();
    expect(String(res.error)).toMatch(/unknown field/i);
  });

  it('rejects a non-integer version', async () => {
    const res = await send('importModelFolder', { folderPath: 'x', name: 'y', version: 1.5 });
    expect(res.ok).toBeFalsy();
    expect(String(res.error)).toMatch(/positive integer/i);
  });

  it('imports an embedding folder without authoring PromptTemplate', async () => {
    const src = track(makeEmbeddingSourceRepo());
    const inspected = await send('inspectModelFolder', { folderPath: src });
    expect(inspected.ok, JSON.stringify(inspected)).toBe(true);
    expect(inspected.result.detected.task).toBe('embeddings');
    expect(inspected.result.detected.promptTemplate).toBeNull();

    const res = await send('importModelFolder', { folderPath: src, name: 'embed-import' });
    expect(res.ok, JSON.stringify(res)).toBe(true);
    expect(res.result.templateSource).toBe('not-applicable');

    const inf = JSON.parse(fs.readFileSync(path.join(res.result.path, 'v1', 'inference_model.json'), 'utf8'));
    expect(inf.Name).toBe('embed-import:1');
    expect(inf.PromptTemplate).toBeUndefined();
  });
});

describe('BYOM link', () => {
  it('refuses to link a folder lacking inference_model.json', async () => {
    // Linking must never write to the source, so it cannot author the missing file.
    const src = track(makeSourceRepo());
    const res = await send('linkModelFolder', { folderPath: src, name: 'linked-a' });
    expect(res.ok).toBeFalsy();
    expect(String(res.error)).toMatch(/no inference_model\.json/i);
  });

  it('links a complete model without copying or modifying the source', async () => {
    const src = track(makeSourceRepo({ nested: false }));
    fs.writeFileSync(
      path.join(src, 'inference_model.json'),
      JSON.stringify({ Name: 'linked-b:1', PromptTemplate: { user: '<|im_start|>user\n{Content}<|im_end|>' } }),
    );
    const before = fs.readdirSync(src).sort();

    const res = await send('linkModelFolder', { folderPath: src, name: 'linked-b' });
    expect(res.ok, JSON.stringify(res)).toBe(true);
    expect(fs.existsSync(res.result.linkPath)).toBe(true);
    expect(fs.lstatSync(res.result.linkPath).isSymbolicLink()).toBe(true);

    // The source must be untouched: no marker file, no metadata rewrite.
    expect(fs.readdirSync(src).sort()).toEqual(before);
  });

  it.skipIf(!hasNativeSdk)('does not serve a linked registration while its source is missing', async () => {
    const src = track(makeSourceRepo({ nested: false }));
    const alias = 'temporarily-missing-link';
    fs.writeFileSync(
      path.join(src, 'inference_model.json'),
      JSON.stringify({ Name: `${alias}:1`, PromptTemplate: CUSTOM_TEMPLATE }),
    );
    const linked = await send('linkModelFolder', { folderPath: src, name: alias });
    expect(linked.ok, JSON.stringify(linked)).toBe(true);

    const moved = `${src}-hidden`;
    fs.renameSync(src, moved);
    let serviceStarted = false;
    try {
      const listed = await send('listModels');
      expect(listed.ok, JSON.stringify(listed)).toBe(true);
      const model = listed.result.find((row: any) => row.alias === alias);
      expect(model).toBeDefined();
      expect(model.cached).toBe(false);
      expect(model.variants.every((variant: any) => !variant.cached)).toBe(true);

      const load = await send('load', { alias });
      expect(load.ok).toBeFalsy();
      expect(String(load.error)).toMatch(/not cached|not found|does not exist|missing|ENOENT/i);

      const reservation = createServer();
      await new Promise<void>((resolve, reject) => {
        reservation.once('error', reject).listen(0, '127.0.0.1', resolve);
      });
      const address = reservation.address();
      await new Promise<void>((resolve, reject) => {
        reservation.close((error) => error ? reject(error) : resolve());
      });
      if (!address || typeof address === 'string') throw new Error('No loopback port available.');
      const started = await send('startService', {
        port: address.port,
        bindAddress: '127.0.0.1',
        gateway: true,
      });
      expect(started.ok, JSON.stringify(started)).toBe(true);
      serviceStarted = true;
      const endpoint = (await send('getEndpoint')).endpoint;
      expect(endpoint).toBeTypeOf('string');
      const models = await fetch(`${endpoint}/models`, { signal: AbortSignal.timeout(30000) });
      expect(models.ok).toBe(true);
      expect((await models.json()).data.some((row: any) => row.parent === alias)).toBe(false);
      const chat = await fetch(`${endpoint}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: alias,
          messages: [{ role: 'user', content: 'hello' }],
        }),
        signal: AbortSignal.timeout(30000),
      });
      expect(chat.status).toBe(404);
      await chat.text();
    } finally {
      try {
        if (serviceStarted) {
          const stopped = await send('stopService');
          expect(stopped.ok, JSON.stringify(stopped)).toBe(true);
        }
      } finally {
        fs.renameSync(moved, src);
      }
    }

    const deleted = await send('deleteModel', { alias });
    expect(deleted.ok, JSON.stringify(deleted)).toBe(true);
    expect(fs.existsSync(src)).toBe(true);
    expect(fs.existsSync(linked.result.linkPath)).toBe(false);
  }, 120000);
});

describe('BYOM discovery by the Foundry SDK', () => {
  it.skipIf(!hasNativeSdk)('registers an imported model on the local catalog with its session task', async () => {
    const src = track(makeSourceRepo());
    const imported = await send('importModelFolder', { folderPath: src, name: 'discoverable-model' });
    expect(imported.ok, JSON.stringify(imported)).toBe(true);
    expect(imported.result.registered).toBe(true);
    expect(imported.result.registrationTask).toBe('chat-completion');

    const embedSrc = track(makeEmbeddingSourceRepo());
    const embedImported = await send('importModelFolder', { folderPath: embedSrc, name: 'discoverable-embed' });
    expect(embedImported.ok, JSON.stringify(embedImported)).toBe(true);
    expect(embedImported.result.registrationTask).toBe('embeddings');

    const templateSrc = track(makeSourceRepo());
    await send('importModelFolder', { folderPath: templateSrc, name: 'tpl-write-sdk' });
    const templateUpdated = await send('setModelTemplate', {
      name: 'tpl-write-sdk',
      promptTemplate: CUSTOM_TEMPLATE,
    });
    expect(templateUpdated.ok, JSON.stringify(templateUpdated)).toBe(true);

    const { CatalogType } = await import('foundry-local-sdk');
    const mgr = await getNativeManager();
    const local = mgr.getCatalog(CatalogType.Local);
    const cached = await local.getCachedModels();

    const found = cached.find((m: any) => String(m.id).startsWith('discoverable-model'));
    expect(found, `cached: ${cached.map((m: any) => m.id).join(', ')}`).toBeTruthy();
    expect(found.info.providerType).toBe('LocalRegistration');
    expect(found.info.task).toBe('chat-completion');

    const foundEmbed = cached.find((m: any) => String(m.id).startsWith('discoverable-embed'));
    expect(foundEmbed, `cached: ${cached.map((m: any) => m.id).join(', ')}`).toBeTruthy();
    expect(foundEmbed.info.providerType).toBe('LocalRegistration');
    expect(foundEmbed.info.task).toBe('embeddings');

    const byAlias = await local.getModel('discoverable-model');
    expect(byAlias.id).toBe('discoverable-model:1');
    expect(byAlias.info.task).toBe('chat-completion');
    const rewrittenTemplate = await local.getModel('tpl-write-sdk');
    expect(rewrittenTemplate.id).toBe('tpl-write-sdk:1');
  }, 60000);
});

describe('BYOM prompt template editing', () => {
  const custom = CUSTOM_TEMPLATE;

  it('honours a template supplied at import time', async () => {
    const src = track(makeSourceRepo());
    const res = await send('importModelFolder', { folderPath: src, name: 'tpl-import', promptTemplate: custom });
    expect(res.ok, JSON.stringify(res)).toBe(true);

    const inf = JSON.parse(fs.readFileSync(path.join(res.result.path, 'v1', 'inference_model.json'), 'utf8'));
    expect(inf.PromptTemplate).toEqual(custom);
    expect(res.result.templateSource).toBe('user-supplied');
  });

  it('rejects an invalid template at import time and imports nothing', async () => {
    const src = track(makeSourceRepo());
    const res = await send('importModelFolder', {
      folderPath: src,
      name: 'tpl-invalid',
      promptTemplate: { ...custom, user: 'no placeholder' },
    });
    expect(res.ok).toBeFalsy();
    expect(String(res.error)).toMatch(/\{Content\}/);
    expect(fs.existsSync(path.join(cacheRoot, 'Imported', 'tpl-invalid'))).toBe(false);
  });

  it('reads back the template of an imported model along with the presets', async () => {
    const src = track(makeSourceRepo());
    await send('importModelFolder', { folderPath: src, name: 'tpl-read' });
    const res = await send('getModelTemplate', { name: 'tpl-read' });
    expect(res.ok, JSON.stringify(res)).toBe(true);
    expect(res.result.modelName).toBe('tpl-read:1');
    expect(res.result.promptTemplate.user).toContain('{Content}');
    expect(Object.keys(res.result.presets)).toContain('chatml');
  });

  it('rewrites the template and reads back as user-edited', async () => {
    const src = track(makeSourceRepo());
    const imported = await send('importModelFolder', { folderPath: src, name: 'tpl-write' });
    expect(imported.ok, JSON.stringify(imported)).toBe(true);

    const res = await send('setModelTemplate', { name: 'tpl-write', promptTemplate: custom });
    expect(res.ok, JSON.stringify(res)).toBe(true);

    const readBack = await send('getModelTemplate', { name: 'tpl-write' });
    expect(readBack.result.promptTemplate).toEqual(custom);
    expect(readBack.result.templateSource).toBe('user-edited');

    // The Name field must survive the rewrite, or the scanner drops the model.
    const inf = JSON.parse(
      fs.readFileSync(path.join(imported.result.path, 'v1', 'inference_model.json'), 'utf8'),
    );
    expect(inf.Name).toBe('tpl-write:1');
  });

  it('leaves the previous template intact when the new one is invalid', async () => {
    const src = track(makeSourceRepo());
    await send('importModelFolder', { folderPath: src, name: 'tpl-guard' });
    const before = await send('getModelTemplate', { name: 'tpl-guard' });

    const res = await send('setModelTemplate', {
      name: 'tpl-guard',
      promptTemplate: { ...custom, assistant: '' },
    });
    expect(res.ok).toBeFalsy();

    const after = await send('getModelTemplate', { name: 'tpl-guard' });
    expect(after.result.promptTemplate).toEqual(before.result.promptTemplate);
  });

  it('refuses to edit a linked model, whose files belong to the user', async () => {
    const src = track(makeSourceRepo({ nested: false }));
    fs.writeFileSync(
      path.join(src, 'inference_model.json'),
      JSON.stringify({ Name: 'linked-tpl:1', PromptTemplate: { user: '<|im_start|>user\n{Content}<|im_end|>' } }),
    );
    const linked = await send('linkModelFolder', { folderPath: src, name: 'linked-tpl' });
    expect(linked.ok, JSON.stringify(linked)).toBe(true);

    const res = await send('setModelTemplate', { name: 'linked-tpl', promptTemplate: custom });
    expect(res.ok).toBeFalsy();
    expect(String(res.error)).toMatch(/only models imported by flint/i);

    // The user's own file must be byte-identical after the refusal.
    const inf = JSON.parse(fs.readFileSync(path.join(src, 'inference_model.json'), 'utf8'));
    expect(inf.PromptTemplate).not.toEqual(custom);
  });

  it('errors for a model Flint never imported', async () => {
    const res = await send('getModelTemplate', { name: 'never-imported-model' });
    expect(res.ok).toBeFalsy();
    expect(String(res.error)).toMatch(/no flint-imported model/i);
  });

  it('rejects a non-object promptTemplate on the command', async () => {
    const res = await send('setModelTemplate', { name: 'tpl-read', promptTemplate: 'chatml' });
    expect(res.ok).toBeFalsy();
    expect(String(res.error)).toMatch(/must be an object/i);
  });
});

describe('BYOM template ownership guard', () => {
  const custom = {
    system: '[SYS]{Content}[/SYS]',
    user: '[U]{Content}[/U]',
    assistant: '[A]{Content}[/A]',
    prompt: '[U]{Content}[/U][A]',
  };

  /** A catalog-shaped model directory Flint did not create: no ownership marker. */
  function makeForeignModelDir(name: string) {
    const dir = path.join(cacheRoot, 'Microsoft', `${name}-1`);
    fs.mkdirSync(path.join(dir, 'v1'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'v1', 'genai_config.json'),
      JSON.stringify({ model: { type: 'qwen3', decoder: { filename: 'model.onnx' } } }),
    );
    fs.writeFileSync(
      path.join(dir, 'v1', 'inference_model.json'),
      JSON.stringify({ Name: `${name}:1`, PromptTemplate: { user: '<|im_start|>user\n{Content}<|im_end|>' } }),
    );
    return dir;
  }

  it('refuses to rewrite a model directory Flint did not import', async () => {
    const dir = makeForeignModelDir('catalog-owned');
    const infPath = path.join(dir, 'v1', 'inference_model.json');
    const before = fs.readFileSync(infPath, 'utf8');

    const res = await send('setModelTemplate', { name: 'catalog-owned', promptTemplate: custom });
    expect(res.ok).toBeFalsy();
    expect(String(res.error)).toMatch(/only models imported by flint/i);
    expect(fs.readFileSync(infPath, 'utf8')).toBe(before);
  });

  it('refuses to read the template of a model Flint did not import', async () => {
    makeForeignModelDir('catalog-owned-read');
    const res = await send('getModelTemplate', { name: 'catalog-owned-read' });
    expect(res.ok).toBeFalsy();
    expect(String(res.error)).toMatch(/no flint-imported model/i);
  });
});
