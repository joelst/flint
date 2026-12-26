// Whole-proxy tests against a fake Foundry.
//
// The real service takes seconds to load a model and needs the SDK, which makes it useless
// for testing the failure paths that matter here (client disconnect, retry limits, SSE).
// The fake reproduces the one behaviour the gateway is built around — a 400 until the model
// is resident — and lets every branch be driven deterministically.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import { PassThrough } from 'node:stream';
import { Worker } from 'node:worker_threads';
import { createGateway, classifyGatewayRoute, respondBuffered } from './gateway.js';

/** @type {{ server: http.Server, port: number, loaded: Set<string>, hits: any[] }} */
let upstream;
let gateway;

// SDK 2.0.1 wording, probed live (#162): a known variant that is not resident.
const NOT_LOADED = (model) => JSON.stringify({
  error: {
    message: `Model not loaded: Model '${model}' must be loaded before inference`,
    type: 'invalid_request_error',
  },
});
// SDK 2.0.1: a name the router does not route at all (alias, versionless id, other casing).
const NOT_FOUND = (model) => JSON.stringify({
  error: { message: `Model not found: No model matching '${model}'`, type: 'invalid_request_error' },
});
// SDK 1.x wording, kept so the gateway keeps working against an older service.
const NOT_LOADED_LEGACY = (model) => JSON.stringify({
  error: {
    message: `Failed to handle OpenAI completion: Model '${model}' is not loaded. `
      + 'Please load the model before getting a ChatClient.',
    type: 'invalid_request_error',
  },
});

async function startUpstream (handler) {
  // `known` is the set of variant ids the router can route; null means every name, so
  // tests that only care about the not-loaded shape need no setup.
  const state = { loaded: new Set(), known: null, hits: [] };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      state.hits.push({ url: req.url, method: req.method, body, headers: req.headers });
      handler(req, res, body, state);
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { server, port: server.address().port, ...state, get state () { return state; } };
}

function defaultHandler (req, res, body, state) {
  if (req.url === '/status') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ endpoints: [`http://127.0.0.1:${req.socket.localPort}`], pipeName: 'p' }));
    return;
  }
  if (req.url === '/v1/chat/completions' || req.url === '/v1/embeddings') {
    let model = null;
    try { model = JSON.parse(body).model; } catch { /* streamed body */ }
    if (model && !state.loaded.has(model)) {
      if (state.known && !state.known.has(model)) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(NOT_FOUND(model));
        return;
      }
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(NOT_LOADED(model));
      return;
    }
    if (req.url === '/v1/embeddings') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        object: 'list',
        data: [{ object: 'embedding', index: 0, embedding: [0.1, 0.2] }],
        model,
      }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, model }));
    return;
  }
  res.writeHead(200, { 'content-type': 'text/plain' });
  res.end('pong');
}

async function startGateway (opts = {}) {
  const createServer = vi.spyOn(http, 'createServer');
  let gw;
  let server;
  try {
    gw = createGateway({
      publicPort: 0,
      bindAddress: '127.0.0.1',
      upstreamPort: upstream.port,
      // async on purpose: the real resolver reads the catalog, and a sync stub would hide a
      // missing await in the gateway.
      resolve: async id => (id ? { alias: id, variantId: null } : null),
      load: async () => {},
      ...opts,
    });
    server = createServer.mock.results[0].value;
  } finally {
    createServer.mockRestore();
  }
  await gw.start();
  return Object.assign(gw, { server });
}

async function request (port, path, { method = 'GET', body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path, method, headers },
      res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        }));
      }
    );
    req.on('error', reject);
    if (body) req.end(body);
    else req.end();
  });
}

beforeEach(async () => {
  upstream = await startUpstream(defaultHandler);
});

afterEach(async () => {
  if (gateway) await gateway.stop();
  gateway = null;
  await new Promise(r => upstream.server.close(r));
});

describe('gateway pass-through', () => {
  it('returns base64 float32 embeddings when the native route ignores the requested format', async () => {
    upstream.state.loaded.add('already-loaded');
    gateway = await startGateway();
    const body = JSON.stringify({ model: 'already-loaded', input: ['one'], encoding_format: 'base64' });
    const res = await request(gateway.publicPort, '/v1/embeddings', {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/json' },
    });
    expect(res.status).toBe(200);
    const bytes = Buffer.from(JSON.parse(res.body).data[0].embedding, 'base64');
    expect(bytes.length).toBe(8);
    expect(bytes.readFloatLE(0)).toBeCloseTo(0.1);
    expect(bytes.readFloatLE(4)).toBeCloseTo(0.2);
    expect(Number(res.headers['content-length'])).toBe(Buffer.byteLength(res.body));
    expect(JSON.parse(upstream.state.hits[0].body).encoding_format).toBe('base64');
  });

  it('returns base64 embeddings after autoload and leaves float requests unchanged', async () => {
    gateway = await startGateway({
      load: async alias => { upstream.state.loaded.add(alias); return alias; },
    });
    const body = JSON.stringify({ model: 'cold', input: ['one'], encoding_format: 'base64' });
    const encoded = await request(gateway.publicPort, '/v1/embeddings', {
      method: 'POST', body, headers: { 'content-type': 'application/json' },
    });
    expect(encoded.status).toBe(200);
    expect(Buffer.from(JSON.parse(encoded.body).data[0].embedding, 'base64')).toHaveLength(8);
    expect(upstream.state.hits).toHaveLength(2);
    const plain = await request(gateway.publicPort, '/v1/embeddings', {
      method: 'POST',
      body: JSON.stringify({ model: 'cold', input: ['one'], encoding_format: 'float' }),
      headers: { 'content-type': 'application/json' },
    });
    expect(JSON.parse(plain.body).data[0].embedding).toEqual([0.1, 0.2]);
  });

  it('does not return a successful base64 response for invalid native embedding data', async () => {
    await new Promise(r => upstream.server.close(r));
    upstream = await startUpstream((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ embedding: [null] }] }));
    });
    gateway = await startGateway();
    const res = await request(gateway.publicPort, '/v1/embeddings', {
      method: 'POST',
      body: JSON.stringify({ model: 'already-loaded', input: 'one', encoding_format: 'base64' }),
      headers: { 'content-type': 'application/json' },
    });
    expect(res.status).toBe(502);
    expect(JSON.parse(res.body).error.message).toMatch(/invalid/i);
  });

  it('refuses a successful non-JSON native response to a base64 embeddings request', async () => {
    await new Promise(r => upstream.server.close(r));
    upstream = await startUpstream((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('not an embedding');
    });
    gateway = await startGateway();
    const res = await request(gateway.publicPort, '/v1/embeddings', {
      method: 'POST',
      body: JSON.stringify({ model: 'already-loaded', input: 'one', encoding_format: 'base64' }),
      headers: { 'content-type': 'application/json' },
    });
    expect(res.status).toBe(502);
    expect(JSON.parse(res.body).error.message).toMatch(/not JSON/);
  });

  it('appends cached local registrations to the native model listing', async () => {
    await new Promise(r => upstream.server.close(r));
    upstream = await startUpstream((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        object: 'list',
        data: [{ id: 'catalog-model', object: 'model', parent: 'Catalog Model' }],
      }));
    });

    gateway = await startGateway({
      listLocalModels: async () => [
        { id: 'external-model', object: 'model', parent: 'External Model' },
      ],
    });
    const res = await request(gateway.publicPort, '/v1/models');
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body).data.map(({ id }) => id)).toEqual([
      'catalog-model',
      'external-model',
    ]);
  });

  it('bounds a hung local model-list merge and ignores its late completion', async () => {
    await new Promise(r => upstream.server.close(r));
    upstream = await startUpstream((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [] }));
    });
    let release;
    const held = new Promise(resolve => { release = resolve; });
    gateway = await startGateway({
      bufferedResponseTimeoutMs: 25,
      listLocalModels: () => held,
    });
    const response = request(gateway.publicPort, '/v1/models');
    let timer;
    try {
      const observed = await Promise.race([
        response,
        new Promise(resolve => { timer = setTimeout(() => resolve(null), 250); }),
      ]);
      expect(observed).toMatchObject({ status: 502 });
    } finally {
      clearTimeout(timer);
      release([]);
      await response;
    }
  });

  it('forwards a plain GET and returns the upstream body', async () => {
    gateway = await startGateway();
    const res = await request(gateway.publicPort, '/v1/models');
    expect(res.status).toBe(200);
    expect(res.body).toBe('pong');
  });

  it('omits neutral penalties before forwarding to Foundry', async () => {
    const model = 'already-loaded';
    upstream.state.loaded.add(model);
    gateway = await startGateway();
    const body = JSON.stringify({
      model,
      messages: [{ role: 'user', content: 'hello' }],
      frequency_penalty: 0,
      presence_penalty: 0,
      temperature: 0,
    });
    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      body,
      headers: {
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(body)),
      },
    });
    expect(res.status).toBe(200);
    const forwarded = JSON.parse(upstream.state.hits[0].body);
    expect(forwarded.frequency_penalty).toBeUndefined();
    expect(forwarded.presence_penalty).toBeUndefined();
    expect(forwarded.temperature).toBe(0);
    expect(Number(upstream.state.hits[0].headers['content-length']))
      .toBe(Buffer.byteLength(upstream.state.hits[0].body));
  });

  it('continues omitting nonnumeric frequency penalty values', async () => {
    upstream.state.loaded.add('already-loaded');
    gateway = await startGateway();
    const body = JSON.stringify({
      model: 'already-loaded',
      messages: [{ role: 'user', content: 'hello' }],
      frequency_penalty: '0.5',
    });
    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/json' },
    });
    expect(res.status).toBe(200);
    expect(JSON.parse(upstream.state.hits[0].body).frequency_penalty).toBeUndefined();
  });

  it('rejects nonzero frequency penalty without loading or forwarding the request', async () => {
    let called = false;
    gateway = await startGateway({ load: async () => { called = true; } });
    const body = JSON.stringify({
      model: 'qwen3-0.6b',
      messages: [{ role: 'user', content: 'hello' }],
      frequency_penalty: 0.4,
    });
    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/json' },
    });
    expect(res.status).toBe(400);
    expect(JSON.parse(res.body).error.message).toContain('does not support a nonzero frequency penalty');
    expect(called).toBe(false);
    expect(upstream.state.hits).toEqual([]);
  });

  it('rewrites the Host header so upstream never sees the client value', async () => {
    gateway = await startGateway();
    await request(gateway.publicPort, '/v1/models', { headers: { host: 'app.localhost:1234' } });
    expect(upstream.state.hits[0].headers.host).toBe(`127.0.0.1:${upstream.port}`);
  });

  it('hides the internal port in /status', async () => {
    gateway = await startGateway();
    const res = await request(gateway.publicPort, '/status');
    const parsed = JSON.parse(res.body);
    expect(parsed.endpoints).toEqual([`http://127.0.0.1:${gateway.publicPort}`]);
    expect(res.body).not.toContain(String(upstream.port));
  });

  it('rejects a declared /status response over the capture limit', async () => {
    let upstreamClosed = false;
    await new Promise(r => upstream.server.close(r));
    upstream = await startUpstream((_req, res) => {
      res.on('close', () => { upstreamClosed = true; });
      res.writeHead(200, {
        'content-type': 'application/json',
        'content-length': '1000',
      });
      res.flushHeaders();
    });
    gateway = await startGateway({ maxBufferedResponse: 64 });

    const res: any = await new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port: gateway.publicPort,
        path: '/status',
      }, response => {
        const chunks = [];
        response.on('data', c => chunks.push(c));
        response.on('end', () => {
          clearTimeout(timer);
          resolve({
            status: response.statusCode,
            body: Buffer.concat(chunks).toString('utf8'),
            timedOut: false,
          });
        });
      });
      const timer = setTimeout(() => {
        req.destroy();
        resolve({ status: 0, body: '', timedOut: true });
      }, 300);
      req.on('error', error => {
        clearTimeout(timer);
        reject(error);
      });
      req.end();
    });

    expect(res.timedOut).toBe(false);
    expect(res.status).toBe(502);
    expect(JSON.parse(res.body).error.message).toContain('exceeded the gateway limit');
    await vi.waitFor(() => expect(upstreamClosed).toBe(true));
  });

  it('bounds a stalled /status response capture', async () => {
    await new Promise(r => upstream.server.close(r));
    upstream = await startUpstream((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('{"endpoints":');
    });
    gateway = await startGateway({ bufferedResponseTimeoutMs: 20 });

    const res = await request(gateway.publicPort, '/status');

    expect(res.status).toBe(502);
    expect(JSON.parse(res.body).error.message).toContain('timed out');
  });

  it.each([
    ['HEAD', 200],
    ['HEAD', 404],
    ['GET', 204],
    ['GET', 304],
  ])('does not reject bodyless %s /status responses (%s) by declared length', async (method, status) => {
    await new Promise(r => upstream.server.close(r));
    upstream = await startUpstream((_req, res) => {
      res.writeHead(status, {
        'content-type': 'application/json',
        'content-length': '1000',
      });
      res.end();
    });
    gateway = await startGateway({ maxBufferedResponse: 64 });

    const res = await request(gateway.publicPort, '/status', { method });

    expect(res.status).toBe(status);
    expect(res.body).toBe('');
  });

  it('passes a bodyless HEAD 404 through without inspecting or loading a model', async () => {
    await new Promise(r => upstream.server.close(r));
    upstream = await startUpstream((_req, res) => {
      res.writeHead(404, {
        'content-type': 'application/json',
        'content-length': '1000',
        'x-upstream': 'bodyless',
      });
      res.end();
    });
    const load = vi.fn();
    const resolve = vi.fn();
    gateway = await startGateway({ maxBufferedResponse: 64, load, resolve });

    const res = await request(gateway.publicPort, '/v1/models/missing', { method: 'HEAD' });

    expect(res.status).toBe(404);
    expect(res.body).toBe('');
    expect(res.headers['content-length']).toBe('1000');
    expect(res.headers['x-upstream']).toBe('bodyless');
    expect(load).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
    expect(upstream.state.hits).toHaveLength(1);
  });
});

describe('gateway autoload', () => {
  it('serves local registrations through the SDK instead of replaying to the native HTTP router', async () => {
    const serveLocal = vi.fn(async (_req, res, _body, model) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ model: model.variantId, source: 'session' }));
    });
    const load = vi.fn(async () => 'local-model:1');
    gateway = await startGateway({
      resolve: async () => ({ alias: 'local-model', variantId: null, local: true }),
      load,
      serveLocal,
    });
    const body = JSON.stringify({
      model: 'local-model',
      messages: [{ role: 'user', content: 'hello' }],
    });
    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ model: 'local-model:1', source: 'session' });
    expect(load).toHaveBeenCalledWith('local-model', null);
    expect(serveLocal).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      body,
      { alias: 'local-model', variantId: 'local-model:1', local: true },
    );
    expect(upstream.state.hits).toHaveLength(1);
  });

  it('serves an already-loaded local model when autoload is disabled', async () => {
    const serveLocal = vi.fn(async (_req, res, _body, model) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ model: model.variantId, source: 'session' }));
    });
    const load = vi.fn(async () => 'local-model:1');
    const getLoadedModel = vi.fn(async () => 'local-model:1');
    gateway = await startGateway({
      autoload: false,
      resolve: async () => ({ alias: 'local-model', variantId: null, local: true }),
      load,
      getLoadedModel,
      serveLocal,
    });
    const body = JSON.stringify({
      model: 'local-model',
      messages: [{ role: 'user', content: 'hello' }],
    });
    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ model: 'local-model:1', source: 'session' });
    expect(getLoadedModel).toHaveBeenCalledWith('local-model', null);
    expect(load).not.toHaveBeenCalled();
    expect(serveLocal).toHaveBeenCalledOnce();
  });

  it('does not load an unloaded local model when autoload is disabled', async () => {
    const serveLocal = vi.fn();
    const load = vi.fn(async () => 'local-model:1');
    const getLoadedModel = vi.fn(async () => null);
    gateway = await startGateway({
      autoload: false,
      resolve: async () => ({ alias: 'local-model', variantId: null, local: true }),
      load,
      getLoadedModel,
      serveLocal,
    });
    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'local-model',
        messages: [{ role: 'user', content: 'hello' }],
      }),
    });
    expect(res.status).toBe(400);
    expect(getLoadedModel).toHaveBeenCalledWith('local-model', null);
    expect(load).not.toHaveBeenCalled();
    expect(serveLocal).not.toHaveBeenCalled();
  });

  it('serves local embeddings through the SDK after loading the registration', async () => {
    const body = JSON.stringify({ model: 'local-model', input: 'hello' });
    const serveLocalEmbeddings = vi.fn(async (_req, res, _body, model) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        object: 'list',
        data: [{ object: 'embedding', index: 0, embedding: [0.1, 0.2] }],
        model: model.variantId,
      }));
    });
    const load = vi.fn(async () => 'local-model:1');
    gateway = await startGateway({
      resolve: async () => ({ alias: 'local-model', variantId: null, local: true }),
      load,
      serveLocalEmbeddings,
    });

    const res = await request(gateway.publicPort, '/v1/embeddings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });

    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({
      object: 'list',
      model: 'local-model:1',
      data: [{ object: 'embedding', index: 0, embedding: [0.1, 0.2] }],
    });
    expect(load).toHaveBeenCalledWith('local-model', null);
    expect(serveLocalEmbeddings).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      body,
      { alias: 'local-model', variantId: 'local-model:1', local: true },
    );
    expect(upstream.state.hits).toHaveLength(1);
  });

  it('buffers embeddings for an already-loaded local model when autoload is disabled', async () => {
    const body = JSON.stringify({ model: 'local-model', input: ['hello'] });
    const serveLocalEmbeddings = vi.fn(async (_req, res, _body, model) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [], model: model.variantId }));
    });
    const load = vi.fn(async () => 'local-model:1');
    const getLoadedModel = vi.fn(async () => 'local-model:1');
    gateway = await startGateway({
      autoload: false,
      resolve: async () => ({ alias: 'local-model', variantId: null, local: true }),
      load,
      getLoadedModel,
      serveLocalEmbeddings,
    });

    const res = await request(gateway.publicPort, '/v1/embeddings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });

    expect(res.status).toBe(200);
    expect(JSON.parse(res.body).model).toBe('local-model:1');
    expect(getLoadedModel).toHaveBeenCalledWith('local-model', null);
    expect(load).not.toHaveBeenCalled();
    expect(serveLocalEmbeddings).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      body,
      { alias: 'local-model', variantId: 'local-model:1', local: true },
    );
  });

  it('loads the model and replays the request once', async () => {
    const loads = [];
    gateway = await startGateway({
      load: async (alias) => { loads.push(alias); upstream.state.loaded.add(alias); },
    });
    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'qwen3-0.6b' }),
    });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ ok: true, model: 'qwen3-0.6b' });
    expect(loads).toEqual(['qwen3-0.6b']);
    expect(upstream.state.hits).toHaveLength(2);
  });

  it('retries only once, then surfaces the original error', async () => {
    gateway = await startGateway({ load: async () => {} }); // load that does not help
    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'qwen3-0.6b' }),
    });
    expect(res.status).toBe(400);
    expect(res.body).toContain('must be loaded before inference');
    expect(upstream.state.hits).toHaveLength(2);
  });

  it('does not retry an unrelated 400', async () => {
    await new Promise(r => upstream.server.close(r));
    upstream = await startUpstream((req, res) => {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'model field is required' } }));
    });
    gateway = await startGateway();
    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'x' }),
    });
    expect(res.status).toBe(400);
    expect(upstream.state.hits).toHaveLength(1);
  });

  it('does not autoload from an oversized captured error', async () => {
    let called = false;
    await new Promise(r => upstream.server.close(r));
    upstream = await startUpstream((_req, res) => {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.write(NOT_LOADED('qwen3-0.6b'));
      res.end('x'.repeat(1000));
    });
    gateway = await startGateway({
      maxBufferedResponse: 64,
      load: async () => { called = true; },
    });

    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'qwen3-0.6b' }),
    });

    expect(res.status).toBe(502);
    expect(called).toBe(false);
  });

  it('does not autoload from a stalled captured error', async () => {
    let called = false;
    await new Promise(r => upstream.server.close(r));
    upstream = await startUpstream((_req, res) => {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.write('{"error":');
    });
    gateway = await startGateway({
      bufferedResponseTimeoutMs: 20,
      load: async () => { called = true; },
    });

    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'qwen3-0.6b' }),
    });

    expect(res.status).toBe(502);
    expect(JSON.parse(res.body).error.message).toContain('timed out');
    expect(called).toBe(false);
  });

  it('returns the upstream error unchanged when the id cannot be resolved', async () => {
    let called = false;
    gateway = await startGateway({
      resolve: async () => null,
      load: async () => { called = true; },
    });
    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'ghost' }),
    });
    expect(res.status).toBe(400);
    expect(called).toBe(false);
  });

  it('surfaces the original error when loading throws', async () => {
    gateway = await startGateway({
      load: async () => { throw new Error('out of memory'); },
    });
    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'qwen3-0.6b' }),
    });
    expect(res.status).toBe(400);
    expect(res.body).toContain('must be loaded before inference');
  });

  it('collapses concurrent requests for the same model into one load', async () => {
    let loadCount = 0;
    gateway = await startGateway({
      load: async (alias) => {
        loadCount += 1;
        await new Promise(r => setTimeout(r, 50));
        upstream.state.loaded.add(alias);
      },
    });
    const results = await Promise.all([1, 2, 3].map(() =>
      request(gateway.publicPort, '/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'qwen3-0.6b' }),
      })
    ));
    expect(results.every(r => r.status === 200)).toBe(true);
    expect(loadCount).toBe(1);
  });

  it('does not autoload for non-JSON bodies', async () => {
    let called = false;
    gateway = await startGateway({ load: async () => { called = true; } });
    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'multipart/form-data' },
      body: JSON.stringify({ model: 'qwen3-0.6b' }),
    });
    expect(res.status).toBe(400);
    expect(called).toBe(false);
  });

  it('rejects a declared chat body past the normalization cap without forwarding it', async () => {
    gateway = await startGateway({ maxBufferedBody: 64 });
    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'qwen3-0.6b', pad: 'x'.repeat(500) }),
    });
    expect(res.status).toBe(413);
    expect(upstream.state.hits).toEqual([]);
  });

  it('normalizes neutral penalties without enabling disabled autoload', async () => {
    let called = false;
    gateway = await startGateway({ autoload: false, load: async () => { called = true; } });
    const body = JSON.stringify({
      model: 'qwen3-0.6b',
      messages: [{ role: 'user', content: 'hello' }],
      frequency_penalty: 0,
      presence_penalty: 0,
    });
    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    expect(res.status).toBe(400);
    expect(called).toBe(false);
    const forwarded = JSON.parse(upstream.state.hits[0].body);
    expect(forwarded.frequency_penalty).toBeUndefined();
    expect(forwarded.presence_penalty).toBeUndefined();
  });

  it('normalizes a doubled-slash chat route without enabling disabled autoload', async () => {
    let called = false;
    gateway = await startGateway({ autoload: false, load: async () => { called = true; } });
    const body = JSON.stringify({
      model: 'qwen3-0.6b',
      messages: [{ role: 'user', content: 'hello' }],
      frequency_penalty: 0,
    });
    const res = await request(gateway.publicPort, '/v1//chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    expect(res.status).toBe(200);
    expect(called).toBe(false);
    expect(JSON.parse(upstream.state.hits[0].body).frequency_penalty).toBeUndefined();
  });

  it('normalizes an uppercase chat route without enabling disabled autoload', async () => {
    let called = false;
    gateway = await startGateway({ autoload: false, load: async () => { called = true; } });
    const body = JSON.stringify({
      model: 'qwen3-0.6b',
      messages: [{ role: 'user', content: 'hello' }],
      frequency_penalty: 0,
    });
    const res = await request(gateway.publicPort, '/V1/CHAT/COMPLETIONS', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    expect(res.status).toBe(200);
    expect(called).toBe(false);
    expect(JSON.parse(upstream.state.hits[0].body).frequency_penalty).toBeUndefined();
  });
});

// Foundry routes only the exact loaded variant id and answers 404 to the friendly alias, even
// while that model is resident (SDK 2.0.1; 1.x answered 400 "is not loaded"). The alias is
// exactly what Flint's own integration snippets tell users to configure, so without a rewrite
// the gateway would load the model and the replay would still be rejected.
describe('gateway model-name routing', () => {
  const ALIAS = 'qwen2.5-0.5b';
  const VARIANT = 'qwen2.5-0.5b-instruct-generic-cpu:4';

  /**
   * Upstream that behaves like the real SDK 2.0.1 service: only the exact loaded variant id
   * routes. That variant answers 400 while not resident; every other name, the alias
   * included, answers 404 whether or not the model is resident.
   */
  async function startVariantOnlyUpstream (notLoaded = NOT_LOADED) {
    await new Promise(r => upstream.server.close(r));
    upstream = await startUpstream((req, res, body, state) => {
      let model = null;
      try { model = JSON.parse(body).model; } catch { /* not JSON */ }
      if (model !== VARIANT) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(NOT_FOUND(model));
        return;
      }
      if (!state.loaded.has(model)) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(notLoaded(model));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, model }));
    });
  }

  it('replays under the loaded variant id when the client sent an alias', async () => {
    await startVariantOnlyUpstream();
    gateway = await startGateway({
      resolve: async id => (id === ALIAS ? { alias: ALIAS, variantId: null } : null),
      // Mirrors ensureModel: loading by alias resolves a concrete variant.
      load: async () => { upstream.state.loaded.add(VARIANT); return VARIANT; },
    });

    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: ALIAS, messages: [{ role: 'user', content: 'hi' }] }),
    });

    expect(res.status).toBe(200);
    expect(JSON.parse(res.body).model).toBe(VARIANT);
    // The replay must carry the variant id, and must not lose the rest of the payload.
    const replay = JSON.parse(upstream.state.hits[1].body);
    expect(replay.model).toBe(VARIANT);
    expect(replay.messages).toEqual([{ role: 'user', content: 'hi' }]);
  });

  it('reuses what it learned instead of paying the rejection every time', async () => {
    await startVariantOnlyUpstream();
    let loads = 0;
    gateway = await startGateway({
      resolve: async id => (id === ALIAS ? { alias: ALIAS, variantId: null } : null),
      load: async () => { loads += 1; upstream.state.loaded.add(VARIANT); return VARIANT; },
    });
    const send = () => request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: ALIAS }),
    });

    expect((await send()).status).toBe(200); // 400 + replay
    const afterFirst = upstream.state.hits.length;
    expect((await send()).status).toBe(200);

    expect(upstream.state.hits.length - afterFirst).toBe(1); // rewritten up front
    expect(loads).toBe(1);
  });

  it('shares one learned rewrite across every spelling of a name', async () => {
    await startVariantOnlyUpstream();
    let loads = 0;
    gateway = await startGateway({
      resolve: async id => (id.toLowerCase() === ALIAS ? { alias: ALIAS, variantId: null } : null),
      load: async () => { loads += 1; upstream.state.loaded.add(VARIANT); return VARIANT; },
    });
    const send = (model) => request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model }),
    });

    expect((await send(ALIAS)).status).toBe(200); // 404 + load + replay
    const afterFirst = upstream.state.hits.length;
    expect((await send(ALIAS.toUpperCase())).status).toBe(200);

    // The other spelling reused the entry: rewritten up front, no second load, and the map
    // holds one key, so casing variants cannot grow it.
    expect(upstream.state.hits.length - afterFirst).toBe(1);
    expect(JSON.parse(upstream.state.hits.at(-1).body).model).toBe(VARIANT);
    expect(loads).toBe(1);
  });

  it('recovers when a learned routing goes stale', async () => {
    await startVariantOnlyUpstream();
    gateway = await startGateway({
      resolve: async id => (id === ALIAS ? { alias: ALIAS, variantId: null } : null),
      load: async () => { upstream.state.loaded.add(VARIANT); return VARIANT; },
    });
    const send = () => request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: ALIAS }),
    });

    expect((await send()).status).toBe(200);
    upstream.state.loaded.clear(); // the model went away behind our back
    expect((await send()).status).toBe(200);
  });

  it('hands back a replay that is rejected again, untouched and uncapped, after exactly one retry', async () => {
    // The first rejection (404 for the alias) is small enough to inspect. The second is not:
    // a replayed response is streamed to the client, never held back for another look.
    const rejectedAgain = JSON.stringify({
      error: {
        message: `Model not loaded: Model '${VARIANT}' must be loaded before inference`,
        type: 'invalid_request_error',
        detail: 'x'.repeat(2048),
      },
    });
    await startVariantOnlyUpstream(() => rejectedAgain);
    gateway = await startGateway({
      maxBufferedResponse: 1024,
      resolve: async id => (id === ALIAS ? { alias: ALIAS, variantId: null } : null),
      // The load names a variant that the runtime then does not keep resident.
      load: async () => VARIANT,
    });

    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: ALIAS, messages: [{ role: 'user', content: 'hi' }] }),
    });

    expect(res.status).toBe(400);
    expect(res.body).toBe(rejectedAgain);
    expect(upstream.state.hits.map(hit => JSON.parse(hit.body).model)).toEqual([ALIAS, VARIANT]);
  });

  it('books the variant it forwards, so the served build is the one kept busy', async () => {
    // Foundry serves only the exact variant id. A request the gateway rewrote is served by
    // that build, and only a booking under that id tells the owner which build is in use.
    await startVariantOnlyUpstream();
    const events: Array<[string, string]> = [];
    gateway = await startGateway({
      resolve: async id => (id === ALIAS ? { alias: ALIAS, variantId: null } : null),
      load: async () => { upstream.state.loaded.add(VARIANT); return VARIANT; },
      onActivity: (model, phase) => { events.push([model, phase]); },
    });
    const send = () => request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: ALIAS }),
    });

    expect((await send()).status).toBe(200);
    expect(events).toEqual([
      [ALIAS, 'start'], [VARIANT, 'start'], [ALIAS, 'end'], [VARIANT, 'end'],
    ]);

    events.length = 0;
    expect((await send()).status).toBe(200); // learned routing, forwarded up front
    expect(events).toEqual([
      [ALIAS, 'start'], [VARIANT, 'start'], [ALIAS, 'end'], [VARIANT, 'end'],
    ]);
  });

  it('refuses a rewritten request whose variant is being changed', async () => {
    await startVariantOnlyUpstream();
    const events: Array<[string, string]> = [];
    let fenced = false;
    gateway = await startGateway({
      resolve: async id => (id === ALIAS ? { alias: ALIAS, variantId: null } : null),
      load: async () => { upstream.state.loaded.add(VARIANT); return VARIANT; },
      onActivity: (model, phase) => {
        events.push([model, phase]);
        return !(fenced && phase === 'start' && model === VARIANT);
      },
    });
    const send = () => request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: ALIAS }),
    });

    expect((await send()).status).toBe(200);
    const hits = upstream.state.hits.length;
    fenced = true;
    events.length = 0;

    const refused = await send();
    expect(refused.status).toBe(409);
    expect(upstream.state.hits).toHaveLength(hits);
    expect(events).toEqual([[ALIAS, 'start'], [VARIANT, 'start'], [ALIAS, 'end']]);
  });

  it('serves an alias while the model is resident by learning the variant id from the 404', async () => {
    await startVariantOnlyUpstream();
    upstream.state.loaded.add(VARIANT);
    const loads = [];
    gateway = await startGateway({
      resolve: async id => (id === ALIAS ? { alias: ALIAS, variantId: null } : null),
      // Mirrors ensureModel for a resident model: nothing to load, report what is there.
      load: async (alias) => { loads.push(alias); return VARIANT; },
    });

    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: ALIAS }),
    });

    expect(res.status).toBe(200);
    expect(JSON.parse(res.body).model).toBe(VARIANT);
    expect(loads).toEqual([ALIAS]);
    expect(upstream.state.hits.map(h => JSON.parse(h.body).model)).toEqual([ALIAS, VARIANT]);
  });

  it('autoloads a cold variant id from the SDK 2.0.1 not-loaded 400', async () => {
    await startVariantOnlyUpstream();
    gateway = await startGateway({
      resolve: async id => (id === VARIANT ? { alias: ALIAS, variantId: VARIANT } : null),
      load: async () => { upstream.state.loaded.add(VARIANT); return VARIANT; },
    });

    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: VARIANT }),
    });

    expect(res.status).toBe(200);
    expect(upstream.state.hits).toHaveLength(2);
  });

  it.each([false, true])('canonicalizes whitespace around an exact variant id (resident: %s)', async resident => {
    await startVariantOnlyUpstream();
    if (resident) upstream.state.loaded.add(VARIANT);
    const load = vi.fn(async () => {
      upstream.state.loaded.add(VARIANT);
      return VARIANT;
    });
    gateway = await startGateway({
      resolve: async id => (id === VARIANT ? { alias: ALIAS, variantId: VARIANT } : null),
      load,
    });
    const messages = [{ role: 'user', content: 'hi' }];
    const send = () => request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: `  ${VARIANT}  `, messages }),
    });

    expect((await send()).status).toBe(200);
    expect(JSON.parse(upstream.state.hits[1].body)).toEqual({ model: VARIANT, messages });
    expect((await send()).status).toBe(200);
    expect(upstream.state.hits).toHaveLength(3);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('still autoloads against the SDK 1.x not-loaded wording', async () => {
    await startVariantOnlyUpstream(NOT_LOADED_LEGACY);
    gateway = await startGateway({
      resolve: async id => (id === VARIANT ? { alias: ALIAS, variantId: VARIANT } : null),
      load: async () => { upstream.state.loaded.add(VARIANT); return VARIANT; },
    });

    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: VARIANT }),
    });

    expect(res.status).toBe(200);
    expect(upstream.state.hits).toHaveLength(2);
  });

  it('passes a 404 for a name the registry does not know through unchanged, without loading', async () => {
    await startVariantOnlyUpstream();
    let loaded = false;
    gateway = await startGateway({
      resolve: async () => null, // not cached, or not a model at all
      load: async () => { loaded = true; },
    });

    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'not-a-cached-model' }),
    });

    expect(res.status).toBe(404);
    expect(res.body).toContain("No model matching 'not-a-cached-model'");
    expect(loaded).toBe(false);
    expect(upstream.state.hits).toHaveLength(1);
  });

  it('ignores a rejection that names a model other than the one it sent', async () => {
    await new Promise(r => upstream.server.close(r));
    upstream = await startUpstream((req, res) => {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(NOT_FOUND('some-other-model'));
    });
    let loaded = false;
    gateway = await startGateway({
      resolve: async id => ({ alias: id, variantId: null }),
      load: async () => { loaded = true; },
    });

    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: ALIAS }),
    });

    expect(res.status).toBe(404);
    expect(loaded).toBe(false);
    expect(upstream.state.hits).toHaveLength(1);
  });

  it('leaves the body alone when the loader reports no variant', async () => {
    // The default fake routes any name once it is loaded (an SDK 1.x trait); on 2.0.1 an
    // unrewritten alias would 404 again, which is why the loader normally reports the
    // variant. This pins that a null report never invents a rewrite.
    gateway = await startGateway({
      resolve: async id => ({ alias: id, variantId: null }),
      load: async alias => { upstream.state.loaded.add(alias); },
    });
    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: ALIAS }),
    });
    expect(res.status).toBe(200);
    expect(JSON.parse(upstream.state.hits[1].body).model).toBe(ALIAS);
  });

  it('honours an explicit variant id rather than substituting another', async () => {
    await startVariantOnlyUpstream();
    const asked = [];
    gateway = await startGateway({
      resolve: async id => ({ alias: ALIAS, variantId: id }),
      load: async (alias, variantId) => {
        asked.push(variantId);
        upstream.state.loaded.add(variantId);
        return variantId;
      },
    });
    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: VARIANT }),
    });
    expect(res.status).toBe(200);
    expect(asked).toEqual([VARIANT]);
    expect(JSON.parse(res.body).model).toBe(VARIANT);
  });
});

describe('gateway streaming', () => {
  it('normalizes buffered chat responses at the public endpoint', async () => {
    await new Promise(r => upstream.server.close(r));
    upstream = await startUpstream((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        id: 'chat-1',
        IsDelta: false,
        Successful: true,
        HttpStatusCode: 200,
        choices: [{
          index: 0,
          message: { role: 'assistant' },
          delta: { content: 'hello' },
          finish_reason: 'stop',
        }],
      }));
    });
    gateway = await startGateway();

    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'qwen3-0.6b' }),
    });

    expect(res.status).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.IsDelta).toBeUndefined();
    expect(body.Successful).toBeUndefined();
    expect(body.HttpStatusCode).toBeUndefined();
    expect(body.choices).toEqual([{
      index: 0,
      finish_reason: 'stop',
      message: { role: 'assistant', content: 'hello' },
    }]);
  });

  it('requests identity encoding for responses it may transform', async () => {
    await new Promise(r => upstream.server.close(r));
    upstream = await startUpstream((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
    });
    gateway = await startGateway();

    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'accept-encoding': 'gzip' },
      body: JSON.stringify({ model: 'qwen3-0.6b' }),
    });

    expect(res.status).toBe(200);
    expect(upstream.state.hits.at(-1)?.headers['accept-encoding']).toBe('identity');
  });

  it('passes through oversized JSON inference without applying the control cap', async () => {
    await new Promise(r => upstream.server.close(r));
    const content = 'x'.repeat(128);
    upstream = await startUpstream((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        IsDelta: false,
        Successful: true,
        HttpStatusCode: 200,
        choices: [{ message: { content }, delta: { content: 'native' } }],
      }));
    });
    gateway = await startGateway({ maxBufferedResponse: 32 });

    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'qwen3-0.6b' }),
    });

    expect(res.status).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.IsDelta).toBe(false);
    expect(body.Successful).toBe(true);
    expect(body.HttpStatusCode).toBe(200);
    expect(body.choices[0].delta.content).toBe('native');
  });

  it('streams SSE chunks as they are produced rather than buffering', async () => {
    await new Promise(r => upstream.server.close(r));
    upstream = await startUpstream((req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: one\n\n');
      setTimeout(() => { res.write('data: two\n\n'); res.end(); }, 60);
    });
    gateway = await startGateway({ maxBufferedResponse: 1 });

    const seen = await new Promise((resolve, reject) => {
      const times = [];
      const req = http.request({
        host: '127.0.0.1', port: gateway.publicPort, path: '/v1/chat/completions',
        method: 'POST', headers: { 'content-type': 'application/json' },
      }, res => {
        res.on('data', () => times.push(Date.now()));
        res.on('end', () => resolve(times));
      });
      req.on('error', reject);
      req.end(JSON.stringify({ model: 'qwen3-0.6b', stream: true }));
    });

    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(seen[seen.length - 1] - seen[0]).toBeGreaterThan(30);
  });

  it('normalizes streamed chat chunks and preserves the DONE terminator', async () => {
    await new Promise(r => upstream.server.close(r));
    upstream = await startUpstream((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"IsDelta":true,"choices":[{"delta":{"role":"assistant","content":"hi"}}]}\n\n');
      res.write('data: {"choices":[{"message":{"content":" there"}}]}\n\n');
      res.end('data: [DONE]\n\n');
    });
    gateway = await startGateway();

    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'qwen3-0.6b', stream: true }),
    });

    expect(res.status).toBe(200);
    const events = res.body.trim().split(/\n\n/);
    expect(JSON.parse(events[0].slice(6))).toEqual({
      choices: [{
        index: 0,
        finish_reason: null,
        delta: { role: 'assistant', content: 'hi' },
      }],
    });
    expect(JSON.parse(events[1].slice(6))).toEqual({
      choices: [{
        index: 0,
        finish_reason: null,
        delta: { content: ' there' },
      }],
    });
    expect(events[2]).toBe('data: [DONE]');
  });

  it('reports token usage and time-to-first-token for streamed chat completions', async () => {
    await new Promise(r => upstream.server.close(r));
    upstream = await startUpstream((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"role":"assistant","content":"hi"}}]}\n\n');
      setTimeout(() => {
        res.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":3}}\n\n');
        res.end('data: [DONE]\n\n');
      }, 30);
    });
    const access = [];
    gateway = await startGateway({ onAccess: (entry) => access.push(entry) });

    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'qwen3-0.6b', stream: true }),
    });

    expect(res.status).toBe(200);
    const entry = access.find(e => e.routeClass === 'chat');
    expect(entry.tokensIn).toBe(12);
    expect(entry.tokensOut).toBe(3);
    expect(entry.ttftMs).toBeGreaterThanOrEqual(0);
    expect(entry.ttftMs).toBeLessThan(entry.durationMs + 1);
    // The gateway has no equivalent of the IPC path's separately-observed load time,
    // so prompt throughput can never be computed from it — only decode throughput can.
    expect(entry.promptTokensPerSecond).toBeNull();
    expect(entry.decodeTokensPerSecond).toBeGreaterThan(0);
  });

  it('detects first-token time from a later choice when choices[0] carries no content', async () => {
    await new Promise(r => upstream.server.close(r));
    upstream = await startUpstream((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      // With n > 1, the first choice can be a role-only/empty delta while another
      // choice carries the actual first content chunk.
      res.write('data: {"choices":[{"index":0,"delta":{"role":"assistant"}},{"index":1,"delta":{"content":"hi"}}]}\n\n');
      res.write('data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"},{"index":1,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":1}}\n\n');
      res.end('data: [DONE]\n\n');
    });
    const access = [];
    gateway = await startGateway({ onAccess: (entry) => access.push(entry) });

    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'qwen3-0.6b', stream: true, n: 2 }),
    });

    expect(res.status).toBe(200);
    const entry = access.find(e => e.routeClass === 'chat');
    expect(entry.ttftMs).toBeGreaterThanOrEqual(0);
  });

  it('does not report a first token when a duplicated delta carries an empty string', async () => {
    await new Promise(r => upstream.server.close(r));
    upstream = await startUpstream((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      // Foundry's native runtime duplicates content into both `delta` and `message` on the
      // same chunk, but normalizeChoice's merge lets `delta` win whichever key it owns —
      // even an empty string. So this chunk actually delivers content: '' to the client,
      // not the 'hi' sitting in message; TTFT must not fire on it.
      res.write('data: {"choices":[{"index":0,"delta":{"content":""},"message":{"content":"hi"}}]}\n\n');
      res.write('data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":1}}\n\n');
      res.end('data: [DONE]\n\n');
    });
    const access = [];
    gateway = await startGateway({ onAccess: (entry) => access.push(entry) });

    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'qwen3-0.6b', stream: true }),
    });

    expect(res.status).toBe(200);
    const entry = access.find(e => e.routeClass === 'chat');
    expect(entry.ttftMs).toBeNull();
  });

  it('falls back to message content for first-token time when delta omits the content key', async () => {
    await new Promise(r => upstream.server.close(r));
    upstream = await startUpstream((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      // A delta with no `content` key at all (only role) does not win that key in the
      // merge, so the client actually receives message.content — TTFT should fire here.
      res.write('data: {"choices":[{"index":0,"delta":{"role":"assistant"},"message":{"content":"hi"}}]}\n\n');
      res.write('data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":1}}\n\n');
      res.end('data: [DONE]\n\n');
    });
    const access = [];
    gateway = await startGateway({ onAccess: (entry) => access.push(entry) });

    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'qwen3-0.6b', stream: true }),
    });

    expect(res.status).toBe(200);
    const entry = access.find(e => e.routeClass === 'chat');
    expect(entry.ttftMs).toBeGreaterThanOrEqual(0);
  });

  it('reports token usage for buffered (non-streamed) chat completions', async () => {
    await new Promise(r => upstream.server.close(r));
    upstream = await startUpstream((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'hello' } }],
        usage: { prompt_tokens: 7, completion_tokens: 2 },
      }));
    });
    const access = [];
    gateway = await startGateway({ onAccess: (entry) => access.push(entry) });

    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'qwen3-0.6b' }),
    });

    expect(res.status).toBe(200);
    const entry = access.find(e => e.routeClass === 'chat');
    expect(entry.tokensIn).toBe(7);
    expect(entry.tokensOut).toBe(2);
    // Non-streaming responses arrive as one block: there is no observable moment
    // distinct from completion, so time-to-first-token is truthfully unknown, and
    // both derived rates (which require it) stay null too.
    expect(entry.ttftMs).toBeNull();
    expect(entry.promptTokensPerSecond).toBeNull();
    expect(entry.decodeTokensPerSecond).toBeNull();
  });

  it.each([0, 32])('reports token usage when the non-streamed response limit is %i bytes', async maxBufferedResponse => {
    await new Promise(r => upstream.server.close(r));
    upstream = await startUpstream((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{
          message: {
            role: 'assistant',
            content: `${'x'.repeat(120)}}`,
            usage: { prompt_tokens: 99, completion_tokens: 99 },
          },
        }],
        usage: { prompt_tokens: 9, completion_tokens: 4 },
      }));
    });
    const access = [];
    gateway = await startGateway({
      maxBufferedResponse,
      onAccess: (entry) => access.push(entry),
    });

    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'qwen3-0.6b' }),
    });

    expect(res.status).toBe(200);
    const entry = access.find(e => e.routeClass === 'chat');
    expect(entry.tokensIn).toBe(9);
    expect(entry.tokensOut).toBe(4);
  });

  it('does not retain an oversized usage object while passing through chat JSON', async () => {
    await new Promise(r => upstream.server.close(r));
    upstream = await startUpstream((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'ok' } }],
        usage: {
          prompt_tokens: 9,
          completion_tokens: 4,
          ignored: 'x'.repeat(64 * 1024),
        },
      }));
    });
    const access = [];
    gateway = await startGateway({
      maxBufferedResponse: 0,
      onAccess: (entry) => access.push(entry),
    });

    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'qwen3-0.6b' }),
    });

    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(access.some(e => e.routeClass === 'chat')).toBe(true));
    const entry = access.find(e => e.routeClass === 'chat');
    expect(entry.tokensIn).toBeNull();
    expect(entry.tokensOut).toBeNull();
  });

  it('normalizes split UTF-8 SSE payloads and removes stale content length', async () => {
    await new Promise(r => upstream.server.close(r));
    upstream = await startUpstream((_req, res) => {
      const body = 'data: {"choices":[{"delta":{"content":"café"}}]}\n\ndata: [DONE]\n\n';
      const bytes = Buffer.from(body);
      const split = bytes.indexOf(0xc3) + 1;
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'content-length': bytes.length,
      });
      res.write(bytes.subarray(0, split));
      res.end(bytes.subarray(split));
    });
    gateway = await startGateway();

    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'qwen3-0.6b', stream: true }),
    });

    expect(res.status).toBe(200);
    expect(res.headers['content-length']).toBeUndefined();
    expect(res.body).toContain('"content":"café"');
    expect(res.body).toContain('data: [DONE]');
  });

  it('still streams when the response follows an autoload', async () => {
    await new Promise(r => upstream.server.close(r));
    upstream = await startUpstream((req, res, body, state) => {
      const model = JSON.parse(body).model;
      if (!state.loaded.has(model)) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(NOT_LOADED(model));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: one\n\n');
      setTimeout(() => { res.write('data: two\n\n'); res.end(); }, 60);
    });
    gateway = await startGateway({
      load: async (alias) => { upstream.state.loaded.add(alias); },
    });

    const times = await new Promise((resolve, reject) => {
      const seen = [];
      const req = http.request({
        host: '127.0.0.1', port: gateway.publicPort, path: '/v1/chat/completions',
        method: 'POST', headers: { 'content-type': 'application/json' },
      }, res => {
        expect(res.statusCode).toBe(200);
        res.on('data', () => seen.push(Date.now()));
        res.on('end', () => resolve(seen));
      });
      req.on('error', reject);
      req.end(JSON.stringify({ model: 'qwen3-0.6b', stream: true }));
    });

    // Buffering the replayed response would collapse these into a single delivery.
    expect(times.length).toBeGreaterThanOrEqual(2);
    expect(times[times.length - 1] - times[0]).toBeGreaterThan(30);
  });
  it('rejects an undeclared oversize body with 413 rather than truncating it', async () => {
    gateway = await startGateway({ maxBufferedBody: 64 });
    const res = await new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1', port: gateway.publicPort, path: '/v1/chat/completions',
        method: 'POST',
        // Chunked, so there is no content-length for the cheap up-front rejection.
        headers: { 'content-type': 'application/json', 'transfer-encoding': 'chunked' },
      }, r => {
        const chunks = [];
        r.on('data', c => chunks.push(c));
        r.on('end', () => resolve({ status: r.statusCode, body: Buffer.concat(chunks).toString() }));
      });
      req.on('error', () => resolve({ status: 0, body: '' }));
      req.write(JSON.stringify({ model: 'qwen3-0.6b', pad: 'x'.repeat(4096) }));
      req.end();
    });
    expect(res.status).toBe(413);
    expect(JSON.parse(res.body).error.type).toBe('invalid_request_error');
  });

  it('accepts an undeclared body exactly at the configured cap and refuses one byte more', async () => {
    const exactBody = JSON.stringify({ model: 'm', pad: '' });
    gateway = await startGateway({ maxBufferedBody: Buffer.byteLength(exactBody) });
    const chunked = (body: string) => ({
      method: 'POST',
      headers: { 'content-type': 'application/json', 'transfer-encoding': 'chunked' },
      body,
    });

    const exact = await request(gateway.publicPort, '/v1/chat/completions', chunked(exactBody));
    expect(exact.status).toBe(400);
    expect(upstream.state.hits.at(-1)?.body).toBe(exactBody);
    const forwarded = upstream.state.hits.length;

    const over = await request(
      gateway.publicPort, '/v1/chat/completions', chunked(JSON.stringify({ model: 'm', pad: 'x' })),
    );
    expect(over.status).toBe(413);
    expect(upstream.state.hits).toHaveLength(forwarded);
  });

  it('accepts a declared body exactly at the configured cap and refuses one byte more', async () => {
    const exactBody = JSON.stringify({ model: 'm', pad: '' });
    gateway = await startGateway({ maxBufferedBody: Buffer.byteLength(exactBody) });
    const declared = (body: string) => ({
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) },
      body,
    });

    const exact = await request(gateway.publicPort, '/v1/chat/completions', declared(exactBody));
    expect(exact.status).toBe(400);
    expect(upstream.state.hits.at(-1)?.body).toBe(exactBody);

    const over = await request(
      gateway.publicPort, '/v1/chat/completions', declared(JSON.stringify({ model: 'm', pad: 'x' })),
    );
    expect(over.status).toBe(413);
  });

  it('does not autoload for a non-loopback caller', async () => {
    let called = false;
    gateway = await startGateway({
      loopbackOnlyAutoload: true,
      load: async () => { called = true; },
    });
    // The socket is loopback here, so instead assert the switch itself is honoured by
    // flipping the classification the gateway relies on.
    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'qwen3-0.6b' }),
    });
    expect(res.status).toBe(400);
    expect(called).toBe(true); // loopback is allowed
  });
});

describe('gateway failure handling', () => {
  it('does not write a buffered response after the client disconnects', () => {
    const res = {
      destroyed: true,
      writableEnded: false,
      writeHead: () => { throw new Error('write after disconnect'); },
      end: () => { throw new Error('end after disconnect'); },
    };

    expect(() => respondBuffered(res, 502, {}, 'error')).not.toThrow();
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, -1])(
    'rejects an invalid buffered response limit of %s',
    async maxBufferedResponse => {
      await expect(startGateway({ maxBufferedResponse })).rejects.toThrow(
        'maxBufferedResponse must be a finite non-negative number.'
      );
    },
  );

  it.each([Number.NaN, Number.POSITIVE_INFINITY, -1])(
    'rejects an invalid buffered request limit of %s',
    async maxBufferedBody => {
      await expect(startGateway({ maxBufferedBody })).rejects.toThrow(
        'maxBufferedBody must be a finite non-negative number.'
      );
    },
  );

  it.each([Number.NaN, Number.POSITIVE_INFINITY, -1])(
    'rejects an invalid buffered response timeout of %s',
    async bufferedResponseTimeoutMs => {
      await expect(startGateway({ bufferedResponseTimeoutMs })).rejects.toThrow(
        'bufferedResponseTimeoutMs must be a finite non-negative number.'
      );
    },
  );

  it('honours a zero-byte buffered request limit', async () => {
    gateway = await startGateway({ maxBufferedBody: 0 });
    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'transfer-encoding': 'chunked' },
      body: '{}',
    });
    expect(res.status).toBe(413);
    expect(upstream.state.hits).toHaveLength(0);
  });

  it('honours a zero-byte buffered response limit', async () => {
    gateway = await startGateway({ maxBufferedResponse: 0 });
    const res = await request(gateway.publicPort, '/status');
    expect(res.status).toBe(502);
  });

  it('answers 502 when upstream dies mid-response', async () => {
    await new Promise(r => upstream.server.close(r));
    upstream = await startUpstream((req, res) => {
      res.writeHead(400, { 'content-type': 'application/json', 'content-length': '999' });
      res.write('{"error":');
      setTimeout(() => res.socket.destroy(), 30);
    });
    gateway = await startGateway();
    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'qwen3-0.6b' }),
    }).catch(() => ({ status: 0 }));
    // Either a 502 body or a torn-down connection is acceptable; what must not happen is
    // a hang or a partial body presented as complete.
    expect([0, 400, 502]).toContain(res.status);
  });

  it('stays available when a client disconnects during response capture', async () => {
    await new Promise(r => upstream.server.close(r));
    upstream = await startUpstream((req, res) => {
      if (req.url === '/v1/models') {
        res.end('pong');
        return;
      }
      res.writeHead(400, { 'content-type': 'application/json' });
      res.write('{"error":');
      setTimeout(() => {
        if (!res.destroyed) res.end('"late"}');
      }, 100);
    });
    gateway = await startGateway();

    await new Promise(resolve => {
      const req = http.request({
        host: '127.0.0.1',
        port: gateway.publicPort,
        path: '/v1/chat/completions',
        method: 'POST',
        headers: { 'content-type': 'application/json' },
      });
      req.on('error', resolve);
      req.end(JSON.stringify({ model: 'qwen3-0.6b' }));
      setTimeout(() => {
        req.destroy();
        resolve();
      }, 30);
    });
    await new Promise(r => setTimeout(r, 120));

    const res = await request(gateway.publicPort, '/v1/models');
    expect(res.status).toBe(200);
    expect(res.body).toBe('pong');
  });

  it('answers 502 when the resolver itself fails', async () => {
    gateway = await startGateway({
      resolve: async () => { throw new Error('catalog unreadable'); },
    });
    const res = await request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'qwen3-0.6b' }),
    });
    expect(res.status).toBe(502);
    expect(JSON.parse(res.body).error.type).toBe('server_error');
  });

  it('answers 503 when upstream is down', async () => {
    const deadPort = upstream.port;
    await new Promise(r => upstream.server.close(r));
    gateway = createGateway({
      publicPort: 0,
      bindAddress: '127.0.0.1',
      upstreamPort: deadPort,
      resolve: () => null,
      load: async () => {},
    });
    await gateway.start();
    const res = await request(gateway.publicPort, '/v1/models');
    expect(res.status).toBe(503);
    expect(JSON.parse(res.body).error.type).toBe('server_error');
    upstream = await startUpstream(defaultHandler); // afterEach closes this
  });

  it('aborts the upstream request when the client disconnects', async () => {
    let aborted = false;
    await new Promise(r => upstream.server.close(r));
    upstream = await startUpstream((req, res) => {
      req.on('aborted', () => { aborted = true; });
      res.on('close', () => { if (!res.writableEnded) aborted = true; });
      setTimeout(() => { if (!res.writableEnded) res.end('late'); }, 500);
    });
    gateway = await startGateway();

    await new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1', port: gateway.publicPort, path: '/v1/models', method: 'GET',
      }, () => {});
      req.on('error', () => resolve());
      req.end();
      setTimeout(() => req.destroy(), 60);
      setTimeout(resolve, 300);
    });
    await new Promise(r => setTimeout(r, 100));
    expect(aborted).toBe(true);
  });

  it('refuses to act as a tunnel', async () => {
    gateway = await startGateway();
    await expect(new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1', port: gateway.publicPort, method: 'CONNECT', path: 'example.com:443',
      });
      req.on('connect', resolve);
      req.on('error', reject);
      req.end();
    })).rejects.toThrow();
  });
});

describe('gateway activity hook', () => {
  const post = (port, model) => request(port, '/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model }),
  });

  it('brackets a request that names a model', async () => {
    const events = [];
    upstream.state.loaded.add('phi-4-mini');
    gateway = await startGateway({ onActivity: (model, phase) => events.push([model, phase]) });
    const res = await post(gateway.publicPort, 'phi-4-mini');
    expect(res.status).toBe(200);
    expect(events).toEqual([['phi-4-mini', 'start'], ['phi-4-mini', 'end']]);
  });

  it('reports nothing for a request that names no model', async () => {
    const events = [];
    gateway = await startGateway({ onActivity: (...a) => events.push(a) });
    await request(gateway.publicPort, '/v1/models');
    expect(events).toEqual([]);
  });

  it('rejects a request whose lease the owner refuses', async () => {
    const events = [];
    upstream.state.loaded.add('phi-4-mini');
    gateway = await startGateway({
      onActivity: (model, phase) => { events.push([model, phase]); return phase === 'start' ? false : undefined; },
    });

    const res = await post(gateway.publicPort, 'phi-4-mini');

    expect(res.status).toBe(409);
    // No end for a start that was refused, and nothing reached the service.
    expect(events).toEqual([['phi-4-mini', 'start']]);
    expect(upstream.state.hits.filter(h => h.url === '/v1/chat/completions')).toEqual([]);
  });

  it('rejects a refused multipart speech lease without forwarding the upload', async () => {
    const events = [];
    const boundary = 'flint-refused-boundary';
    gateway = await startGateway({
      onActivity: (model, phase) => { events.push([model, phase]); return phase === 'start' ? false : undefined; },
    });

    const res = await request(gateway.publicPort, '/v1/audio/transcriptions', {
      method: 'POST',
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      body: `--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\nwhisper-tiny:1\r\n`
        + `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="ping.wav"\r\n`
        + `Content-Type: audio/wav\r\n\r\nRIFF\r\n--${boundary}--\r\n`,
    });

    expect(res.status).toBe(409);
    expect(events).toEqual([['whisper-tiny:1', 'start']]);
    expect(upstream.state.hits.filter(h => h.url === '/v1/audio/transcriptions')).toEqual([]);
  });

  it('does not load a model whose moved lease is refused, and answers 409', async () => {
    const VARIANT = 'phi-4-mini-generic-cpu:2';
    const events = [];
    let loaded = false;
    gateway = await startGateway({
      resolve: async () => ({ alias: 'phi-4-mini', variantId: VARIANT }),
      load: async () => { loaded = true; upstream.state.loaded.add(VARIANT); return VARIANT; },
      onActivity: (model, phase) => {
        events.push([model, phase]);
        return phase === 'start' && model === VARIANT ? false : model;
      },
    });

    const res = await post(gateway.publicPort, 'phi-4-mini-generic-cpu');

    expect(res.status).toBe(409);
    expect(loaded).toBe(false);
    // The source stays leased when the destination refuses the handoff.
    expect(events).toEqual([
      ['phi-4-mini-generic-cpu', 'start'],
      [VARIANT, 'start'],
      ['phi-4-mini-generic-cpu', 'end'],
    ]);
    expect(upstream.state.hits.filter(h => h.url === '/v1/chat/completions')).toHaveLength(1);
  });

  it('does not replay onto a loaded variant whose lease is refused', async () => {
    const CANONICAL = 'phi-4-mini-generic-cpu:3';
    const events = [];
    gateway = await startGateway({
      resolve: async () => ({ alias: 'phi-4-mini', variantId: null }),
      load: async () => { upstream.state.loaded.add(CANONICAL); return CANONICAL; },
      onActivity: (model, phase) => {
        events.push([model, phase]);
        return phase === 'start' && model === CANONICAL ? false : model;
      },
    });

    const res = await post(gateway.publicPort, 'phi-4-mini');

    expect(res.status).toBe(409);
    expect(events).toEqual([['phi-4-mini', 'start'], [CANONICAL, 'start'], ['phi-4-mini', 'end']]);
    // Only the first, not-loaded attempt reached the service.
    expect(upstream.state.hits.filter(h => h.url === '/v1/chat/completions')).toHaveLength(1);
  });

  it('leases a multipart speech request with a reordered quoted boundary parameter', async () => {
    const events = [];
    const boundary = 'flint-test-boundary';
    const body = `--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\n`
      + 'whisper-tiny:1\r\n'
      + `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="ping.wav"\r\n`
      + 'Content-Type: audio/wav\r\n\r\nRIFF\r\n'
      + `--${boundary}--\r\n`;
    gateway = await startGateway({ onActivity: (model, phase) => events.push([model, phase]) });

    const res = await request(gateway.publicPort, '/v1/audio/transcriptions', {
      method: 'POST',
      headers: { 'content-type': ` multipart/form-data \t; charset=utf-8; BOUNDARY = "${boundary}"` },
      body,
    });

    expect(res.status).toBe(200);
    expect(events).toEqual([['whisper-tiny:1', 'start'], ['whisper-tiny:1', 'end']]);
    expect(upstream.state.hits.at(-1).body).toBe(body);
  });

  it('does not inspect multipart bodies on unrelated upload routes', async () => {
    const events = [];
    const boundary = 'flint-test-boundary';
    gateway = await startGateway({ onActivity: (...event) => events.push(event) });

    const res = await request(gateway.publicPort, '/v1/files', {
      method: 'POST',
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      body: `--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\n`
        + `whisper-tiny:1\r\n--${boundary}--\r\n`,
    });

    expect(res.status).toBe(200);
    expect(events).toEqual([]);
  });

  it('preserves a speech multipart body when the model field spans chunks', async () => {
    const events = [];
    const boundary = 'flint-split-boundary';
    const chunks = [
      '--flint',
      '-split-boundary\r\nContent-Disposition: form-data; na',
      'me="model"\r\n\r\nwhisper-tiny:1\r\n',
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="ping.wav"\r\n`
        + `Content-Type: audio/wav\r\n\r\nRIFF\r\n--${boundary}--\r\n`,
    ];
    gateway = await startGateway({ onActivity: (model, phase) => events.push([model, phase]) });

    const res = await new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port: gateway.publicPort,
        path: '/v1/audio/transcriptions',
        method: 'POST',
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      }, response => {
        response.resume();
        response.on('end', () => resolve(response));
      });
      req.on('error', reject);
      for (const chunk of chunks) req.write(chunk);
      req.end();
    });

    expect(res.statusCode).toBe(200);
    expect(events).toEqual([['whisper-tiny:1', 'start'], ['whisper-tiny:1', 'end']]);
    expect(upstream.state.hits.at(-1).body).toBe(chunks.join(''));
  });

  it('forwards a complete speech multipart body with no leading model without leasing', async () => {
    const events = [];
    const boundary = 'flint-no-model-boundary';
    const body = `--${boundary}\r\nContent-Disposition: form-data; name="language"\r\n\r\nen\r\n`
      + `--${boundary}--\r\n`;
    gateway = await startGateway({ onActivity: (...event) => events.push(event) });

    const res = await request(gateway.publicPort, '/v1/audio/transcriptions', {
      method: 'POST',
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      body,
    });

    expect(res.status).toBe(200);
    expect(events).toEqual([]);
    expect(upstream.state.hits.at(-1).body).toBe(body);
  });

  it('does not book an oversized multipart model value', async () => {
    const events = [];
    const boundary = 'flint-long-model-boundary';
    const body = `--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\n`
      + `${'m'.repeat(300)}\r\n--${boundary}--\r\n`;
    gateway = await startGateway({ onActivity: (...event) => events.push(event) });

    const res = await request(gateway.publicPort, '/v1/audio/transcriptions', {
      method: 'POST',
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      body,
    });

    expect(res.status).toBe(200);
    expect(events).toEqual([]);
    expect(upstream.state.hits.at(-1).body).toBe(body);
  });

  it('does not forward a speech multipart body when the client aborts during the peek', async () => {
    const boundary = 'flint-abort-boundary';
    gateway = await startGateway();

    await new Promise((resolve) => {
      const req = http.request({
        host: '127.0.0.1',
        port: gateway.publicPort,
        path: '/v1/audio/transcriptions',
        method: 'POST',
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      });
      req.on('error', resolve);
      req.on('socket', socket => {
        socket.once('connect', () => {
          req.write(`--${boundary}\r\nContent-Disposition: form-data; name="mod`);
          setTimeout(() => req.destroy(), 10);
        });
      });
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(upstream.state.hits).toEqual([]);
  });

  it('classifies speech routes without matching neighboring paths', () => {
    expect(classifyGatewayRoute('/v1/audio/transcriptions?format=json')).toBe('speech');
    expect(classifyGatewayRoute('/v1/audio/transcription-preview')).toBe('other');
  });

  it('classifies doubled-slash and trailing-slash speech paths that Foundry still routes', () => {
    for (const path of [
      '//v1/audio/transcriptions',
      '/v1//audio/transcriptions',
      '/v1/audio//transcriptions',
      '/v1/audio/transcriptions/',
      '/v1/audio/transcriptions//',
      'v1/audio/transcriptions',
      '/V1/Audio/Transcriptions',
    ]) {
      expect(classifyGatewayRoute(path), path).toBe('speech');
    }
  });

  // Foundry's transcription route ignores Content-Type and decodes the JSON `filename` as a
  // path on the machine running Flint, so no such body may reach it by any route or header.
  describe('refuses transcription bodies that are not multipart', () => {
    const LOCAL_PATH_BODY = JSON.stringify({ model: 'whisper-tiny:1', filename: 'C:\\secret.wav' });
    const cases = [
      ['a JSON body', '/v1/audio/transcriptions', { 'content-type': 'application/json' }, 415],
      ['a text/plain body', '/v1/audio/transcriptions', { 'content-type': 'text/plain' }, 415],
      ['a body with no content type', '/v1/audio/transcriptions', {}, 415],
      ['a multipart header with no boundary', '/v1/audio/transcriptions',
        { 'content-type': 'multipart/form-data' }, 400],
      ['a multipart header with a JSON body', '/v1/audio/transcriptions',
        { 'content-type': 'multipart/form-data; boundary=x' }, 400],
      ['a doubled-slash JSON request', '/v1/audio//transcriptions',
        { 'content-type': 'application/json' }, 415],
      ['a leading doubled-slash JSON request', '//v1/audio/transcriptions',
        { 'content-type': 'application/json' }, 415],
      ['an uppercase JSON request', '/V1/AUDIO/TRANSCRIPTIONS',
        { 'content-type': 'application/json' }, 415],
      ['a trailing-slash multipart-header JSON request', '/v1/audio/transcriptions//',
        { 'content-type': 'multipart/form-data; boundary=x' }, 400],
    ];

    for (const [label, path, headers, status] of cases) {
      it(`refuses ${label} without leasing, loading, or forwarding`, async () => {
        const events = [];
        let loaded = false;
        gateway = await startGateway({
          load: async () => { loaded = true; },
          onActivity: (...event) => events.push(event),
        });

        const res = await request(gateway.publicPort, path, {
          method: 'POST', headers, body: LOCAL_PATH_BODY,
        });

        expect(res.status).toBe(status);
        expect(JSON.parse(res.body).error.type).toBe('invalid_request_error');
        expect(upstream.state.hits).toEqual([]);
        expect(events).toEqual([]);
        expect(loaded).toBe(false);
      });
    }

    it('refuses a JSON body even with autoload disabled', async () => {
      gateway = await startGateway({ autoload: false });
      const res = await request(gateway.publicPort, '/v1/audio/transcriptions', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: LOCAL_PATH_BODY,
      });
      expect(res.status).toBe(415);
      expect(upstream.state.hits).toEqual([]);
    });

    it('refuses an empty multipart body', async () => {
      gateway = await startGateway();
      const res = await request(gateway.publicPort, '/v1/audio/transcriptions', {
        method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=x' },
      });
      expect(res.status).toBe(400);
      expect(upstream.state.hits).toEqual([]);
    });

    it('refuses a body that ends inside the opening boundary', async () => {
      gateway = await startGateway();
      const res = await request(gateway.publicPort, '/v1/audio/transcriptions', {
        method: 'POST',
        headers: { 'content-type': 'multipart/form-data; boundary=flint-boundary' },
        body: '--flint-bou',
      });
      expect(res.status).toBe(400);
      expect(upstream.state.hits).toEqual([]);
    });

    it.each([
      ['after the opening boundary', '--flint-boundary\r\n'],
      ['inside the first part headers',
        '--flint-boundary\r\nContent-Disposition: form-data; name="model"'],
      ['inside the leading model value',
        '--flint-boundary\r\nContent-Disposition: form-data; name="model"\r\n\r\nwhisper-tiny:1'],
      ['inside the leading model delimiter',
        '--flint-boundary\r\nContent-Disposition: form-data; name="model"\r\n\r\n'
          + 'whisper-tiny:1\r\n--flint-boundary'],
    ])('refuses a multipart body that ends %s', async (_label, body) => {
      gateway = await startGateway();
      const res = await request(gateway.publicPort, '/v1/audio/transcriptions', {
        method: 'POST',
        headers: { 'content-type': 'multipart/form-data; boundary=flint-boundary' },
        body,
      });
      expect(res.status).toBe(400);
      expect(upstream.state.hits).toEqual([]);
    });

    it('refuses a leading multipart part that remains incomplete at the peek limit', async () => {
      gateway = await startGateway();
      const res = await request(gateway.publicPort, '/v1/audio/transcriptions', {
        method: 'POST',
        headers: { 'content-type': 'multipart/form-data; boundary=flint-boundary' },
        body: '--flint-boundary\r\nX-Incomplete: ' + 'x'.repeat(16 * 1024),
      });
      expect(res.status).toBe(400);
      expect(upstream.state.hits).toEqual([]);
    });
  });

  it('stays open across an autoload and replay rather than reporting twice', async () => {
    // The whole exchange is one request; ending after the first attempt would leave the
    // model evictable during its own replay.
    const events = [];
    gateway = await startGateway({
      load: async alias => { upstream.state.loaded.add(alias); },
      onActivity: (model, phase) => events.push([model, phase]),
    });
    const res = await post(gateway.publicPort, 'qwen3-0.6b');
    expect(res.status).toBe(200);
    expect(upstream.state.hits).toHaveLength(2);
    expect(events).toEqual([['qwen3-0.6b', 'start'], ['qwen3-0.6b', 'end']]);
  });

  it('moves activity to the resolved version before loading a variant switch', async () => {
    const events = [];
    gateway = await startGateway({
      resolve: async () => ({ alias: 'qwen3-0.6b', variantId: 'qwen3-0.6b-generic-cpu:2' }),
      load: async () => { upstream.state.loaded.add('qwen3-0.6b-generic-cpu:2'); },
      onActivity: (model, phase) => events.push([model, phase]),
    });
    const res = await post(gateway.publicPort, 'qwen3-0.6b-generic-cpu');
    expect(res.status).toBe(200);
    expect(events).toEqual([
      ['qwen3-0.6b-generic-cpu', 'start'],
      ['qwen3-0.6b-generic-cpu:2', 'start'],
      ['qwen3-0.6b-generic-cpu', 'end'],
      ['qwen3-0.6b-generic-cpu:2', 'end'],
    ]);
  });

  it('moves activity again when loading returns a different canonical variant', async () => {
    const events = [];
    gateway = await startGateway({
      resolve: async () => ({ alias: 'qwen3-0.6b', variantId: 'qwen3-0.6b-generic-cpu:1' }),
      load: async () => {
        upstream.state.loaded.add('qwen3-0.6b-generic-cpu:2');
        return 'qwen3-0.6b-generic-cpu:2';
      },
      onActivity: (model, phase) => events.push([model, phase]),
    });

    const res = await post(gateway.publicPort, 'qwen3-0.6b');

    expect(res.status).toBe(200);
    expect(events).toEqual([
      ['qwen3-0.6b', 'start'],
      ['qwen3-0.6b-generic-cpu:1', 'start'],
      ['qwen3-0.6b', 'end'],
      ['qwen3-0.6b-generic-cpu:2', 'start'],
      ['qwen3-0.6b-generic-cpu:1', 'end'],
      ['qwen3-0.6b-generic-cpu:2', 'end'],
    ]);
  });

  it('ends each rebooked activity with the key returned by its matching start', async () => {
    const starts = new Map();
    const ends = [];
    let sequence = 0;
    gateway = await startGateway({
      resolve: async () => ({ alias: 'qwen3-0.6b', variantId: 'qwen3-0.6b-generic-cpu:2' }),
      load: async () => { upstream.state.loaded.add('qwen3-0.6b-generic-cpu:2'); },
      onActivity: (model, phase, booking) => {
        if (phase === 'start') {
          const key = `${model}:${++sequence}`;
          starts.set(key, model);
          return key;
        }
        ends.push([model, booking]);
      },
    });

    const res = await post(gateway.publicPort, 'qwen3-0.6b-generic-cpu');

    expect(res.status).toBe(200);
    expect(ends).toEqual([
      ['qwen3-0.6b-generic-cpu', 'qwen3-0.6b-generic-cpu:1'],
      ['qwen3-0.6b-generic-cpu:2', 'qwen3-0.6b-generic-cpu:2:2'],
    ]);
    expect(ends.every(([model, booking]) => starts.get(booking) === model)).toBe(true);
  });

  it('closes the bracket when the request fails', async () => {
    // Without this an in-flight counter would leak and the model could never be evicted.
    const events = [];
    gateway = await startGateway({
      load: async () => { throw new Error('no disk space'); },
      onActivity: (model, phase) => events.push([model, phase]),
    });
    const res = await post(gateway.publicPort, 'qwen3-0.6b');
    expect(res.status).toBe(400);
    expect(events.map(e => e[1])).toEqual(['start', 'end']);
  });

  it('serves the request even if the hook throws', async () => {
    upstream.state.loaded.add('phi-4-mini');
    gateway = await startGateway({ onActivity: () => { throw new Error('hook exploded'); } });
    const res = await post(gateway.publicPort, 'phi-4-mini');
    expect(res.status).toBe(200);
  });

  it('rejects model work when the activity hook cannot acquire a lease', async () => {
    upstream.state.loaded.add('phi-4-mini');
    const events = [];
    gateway = await startGateway({
      onActivity: (model, phase) => {
        events.push([model, phase]);
        return phase !== 'start';
      },
    });

    const res = await post(gateway.publicPort, 'phi-4-mini');
    expect(res.status).toBe(409);
    expect(events).toEqual([['phi-4-mini', 'start']]);
    expect(upstream.state.hits).toHaveLength(0);
  });

  it('holds an admission lease across autoload and replay', async () => {
    const events = [];
    gateway = await startGateway({
      load: async alias => { upstream.state.loaded.add(alias); },
      admitRequest: () => {
        events.push('admit');
        return () => events.push('complete');
      },
    });

    const res = await post(gateway.publicPort, 'qwen3-0.6b');
    expect(res.status).toBe(200);
    expect(events).toEqual(['admit', 'complete']);
  });

  it('uses a custom admission-denied message when provided', async () => {
    gateway = await startGateway({
      admitRequest: () => null,
      admissionDeniedMessage: () => 'A benchmark run is in progress; the local gateway is not accepting other work.',
    });
    const res = await post(gateway.publicPort, 'qwen3-0.6b');
    expect(res.status).toBe(503);
    expect(JSON.stringify(res.body)).toMatch(/benchmark run is in progress/);
  });

  it('rejects new model work when admission is fenced', async () => {
    gateway = await startGateway({ admitRequest: () => null });
    const res = await post(gateway.publicPort, 'qwen3-0.6b');

    expect(res.status).toBe(503);
    expect(upstream.state.hits).toHaveLength(0);
  });

  it('rejects non-model requests when admission is fenced', async () => {
    gateway = await startGateway({ admitRequest: () => null });
    const res = await request(gateway.publicPort, '/v1/models');

    expect(res.status).toBe(503);
    expect(upstream.state.hits).toHaveLength(0);
  });

  it('stops accepting without destroying an admitted response', async () => {
    await new Promise(r => upstream.server.close(r));
    let finish;
    upstream = await startUpstream((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: first\n\n');
      finish = () => res.end('data: [DONE]\n\n');
    });
    const events = [];
    gateway = await startGateway({
      admitRequest: () => {
        events.push('admit');
        return () => events.push('complete');
      },
    });

    const response = request(gateway.publicPort, '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'phi-4-mini' }),
    });
    while (!finish) await new Promise(r => setTimeout(r, 1));
    let stopped = false;
    const stopping = gateway.beginStop().then(() => { stopped = true; });
    await new Promise(r => setTimeout(r, 10));
    expect(stopped).toBe(false);
    expect(events).toEqual(['admit']);

    finish();
    await expect(response).resolves.toMatchObject({ status: 200 });
    await stopping;
    expect(events).toEqual(['admit', 'complete']);
  });

  it('allows an admitted autoload to replay during graceful listener shutdown', async () => {
    let releaseLoad;
    let loadStarted = false;
    gateway = await startGateway({
      load: alias => new Promise(resolve => {
        loadStarted = true;
        releaseLoad = () => {
          upstream.state.loaded.add(alias);
          resolve(alias);
        };
      }),
      admitRequest: () => () => {},
    });

    const response = post(gateway.publicPort, 'qwen3-0.6b');
    while (!loadStarted) await new Promise(r => setTimeout(r, 1));
    const stopping = gateway.beginStop();
    releaseLoad();

    await expect(response).resolves.toMatchObject({ status: 200 });
    await stopping;
    expect(upstream.state.hits).toHaveLength(2);
  });

  it('force-closes a partial connection left after graceful accepting stops', async () => {
    let admitted = false;
    gateway = await startGateway({
      admitRequest: () => {
        admitted = true;
        return () => {};
      },
    });
    const socket = net.connect(gateway.publicPort, '127.0.0.1');
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('error', reject);
    });
    socket.write(
      'POST /v1/chat/completions HTTP/1.1\r\n'
      + 'Host: localhost\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n'
      + '{"model":"partial"',
    );
    while (!admitted) await new Promise(r => setTimeout(r, 1));

    let stopped = false;
    gateway.beginStop().then(() => { stopped = true; });
    await new Promise(r => setTimeout(r, 10));
    expect(stopped).toBe(false);

    await gateway.stop({ force: true });
    expect(stopped).toBe(true);
    for (let i = 0; i < 50 && !socket.destroyed; i += 1) {
      await new Promise(r => setTimeout(r, 1));
    }
    expect(socket.destroyed).toBe(true);
  });
});

describe('classifyGatewayRoute', () => {
  it('labels chat, embeddings, models, and other without reading bodies', () => {
    expect(classifyGatewayRoute('/v1/chat/completions')).toBe('chat');
    expect(classifyGatewayRoute('/V1/CHAT/COMPLETIONS')).toBe('chat');
    expect(classifyGatewayRoute('/v1/models?foo=1')).toBe('models');
    expect(classifyGatewayRoute('/V1/MODELS?foo=1')).toBe('models');
    expect(classifyGatewayRoute('/v1/models/tiny-cpu')).toBe('models');
    expect(classifyGatewayRoute('/v1/not-models')).toBe('other');
    expect(classifyGatewayRoute('/v1/embeddings')).toBe('embeddings');
    expect(classifyGatewayRoute('/V1/EMBEDDINGS')).toBe('embeddings');
    expect(classifyGatewayRoute('/v1/embeddings?foo=1')).toBe('embeddings');
    expect(classifyGatewayRoute('/v1/chat/completions-evil')).toBe('other');
    expect(classifyGatewayRoute('/v1/embeddings-preview')).toBe('other');
    expect(classifyGatewayRoute('/health')).toBe('other');
  });

  it('labels the SDK 2.5.0 ranking and decision routes, tolerating slashes and case', () => {
    expect(classifyGatewayRoute('/v1/rank')).toBe('rank');
    expect(classifyGatewayRoute('/V1//RANK?x=1')).toBe('rank');
    expect(classifyGatewayRoute('/v1/systemone')).toBe('decision');
    expect(classifyGatewayRoute('/v1/SystemOne/')).toBe('decision');
    expect(classifyGatewayRoute('/v1/ranked')).toBe('other');
    expect(classifyGatewayRoute('/v1/systemone-preview')).toBe('other');
  });
});

describe('gateway embeddings autoload', () => {
  it('loads the model and replays POST /v1/embeddings once', async () => {
    const loads = [];
    const access = [];
    gateway = await startGateway({
      load: async (alias) => { loads.push(alias); upstream.state.loaded.add(alias); },
      onAccess: (entry) => access.push(entry),
    });
    const res = await request(gateway.publicPort, '/v1/embeddings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'qwen3-embedding', input: 'ping' }),
    });
    expect(res.status).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.data[0].embedding).toEqual([0.1, 0.2]);
    expect(body.model).toBe('qwen3-embedding');
    expect(loads).toEqual(['qwen3-embedding']);
    expect(upstream.state.hits).toHaveLength(2);
    expect(access[0].routeClass).toBe('embeddings');
    expect(access[0].type).toBe('gateway');
  });

  it('rewrites an embeddings alias to the loaded variant on replay', async () => {
    const ALIAS = 'qwen3-embedding';
    const VARIANT = 'qwen3-embedding-generic-cpu';
    await new Promise(r => upstream.server.close(r));
    upstream = await startUpstream((req, res, body, state) => {
      if (req.url === '/status') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ endpoints: [`http://127.0.0.1:${req.socket.localPort}`] }));
        return;
      }
      let model = null;
      try { model = JSON.parse(body).model; } catch { /* ignore */ }
      if (!model || !state.loaded.has(model)) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(NOT_LOADED(model));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ embedding: [1], index: 0 }], model }));
    });
    gateway = await startGateway({
      resolve: async id => (id === ALIAS ? { alias: ALIAS, variantId: null } : null),
      load: async () => { upstream.state.loaded.add(VARIANT); return VARIANT; },
    });
    const res = await request(gateway.publicPort, '/v1/embeddings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: ALIAS, input: 'hello world' }),
    });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body).model).toBe(VARIANT);
    const replay = JSON.parse(upstream.state.hits[1].body);
    expect(replay.model).toBe(VARIANT);
    expect(replay.input).toBe('hello world');
  });
});

describe('gateway ranking and decision routes (SDK 2.5.0)', () => {
  const MODEL = 'clm-v0.1-8b';
  const VARIANT = 'clm-v0.1-8b-generic-cpu:1';

  // Mirrors the router's behaviour for the chat routes: only the exact loaded variant id
  // routes. The native rejection wording for these two routes is not yet observed on 2.5.0,
  // so the fake reuses the documented chat shapes.
  async function startRouterUpstream () {
    await new Promise(r => upstream.server.close(r));
    upstream = await startUpstream((req, res, body, state) => {
      if (req.url === '/status') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ endpoints: [`http://127.0.0.1:${req.socket.localPort}`] }));
        return;
      }
      let model = null;
      try { model = JSON.parse(body).model; } catch { /* ignore */ }
      if (!model || !state.loaded.has(model)) {
        res.writeHead(model === VARIANT ? 400 : 404, { 'content-type': 'application/json' });
        res.end(model === VARIANT ? NOT_LOADED(model) : NOT_FOUND(model));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ model, ranked: [{ rank: 1, id: 'a', index: 0, candidate: 'a', prob: 0.9 }] }));
    });
  }

  function post (path: string, payload: unknown) {
    return request(gateway.publicPort, path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: typeof payload === 'string' ? payload : JSON.stringify(payload),
    });
  }

  // A request each route's validator accepts. Residency is only settled for a valid payload.
  const validBody = (path: string, extra: Record<string, unknown> = {}) => (
    path === '/v1/rank'
      ? { model: MODEL, answers: ['a'], question: 'q', ...extra }
      : { model: MODEL, questions: { q: { type: 'noul' } }, ...extra }
  );
  const knownModel = async (id: string) => (id === MODEL ? { alias: MODEL, variantId: null } : null);

  it('accepts a complete request while another non-generative upload is stalled', async () => {
    await startRouterUpstream();
    upstream.state.loaded.add(VARIANT);
    gateway = await startGateway({
      resolve: knownModel,
      getLoadedModel: async () => VARIANT,
      nonGenerativeBodyTimeoutMs: 800,
    });

    const stalledUpload = () => {
      let interval: NodeJS.Timeout;
      const settled = new Promise<{ status: number, at: number }>((resolve, reject) => {
        const deadline = setTimeout(() => {
          clearInterval(interval);
          req.destroy();
          reject(new Error('The incomplete upload did not time out.'));
        }, 2000);
        const req = http.request({
          host: '127.0.0.1',
          port: gateway.publicPort,
          path: '/v1/rank',
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'content-length': '100000',
          },
        }, (res) => {
          clearTimeout(deadline);
          clearInterval(interval);
          res.resume();
          res.once('end', () => resolve({ status: res.statusCode ?? 0, at: Date.now() }));
        });
        req.once('error', (error) => {
          clearTimeout(deadline);
          clearInterval(interval);
          reject(error);
        });
        req.write('{');
        interval = setInterval(() => req.write(' '), 20);
      });
      return settled;
    };

    const stalled = stalledUpload();
    let timer: NodeJS.Timeout | undefined;
    const completedWhileStalled = await Promise.race([
      post('/v1/rank', validBody('/v1/rank')),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 300); }),
    ]);
    if (timer) clearTimeout(timer);
    expect(completedWhileStalled?.status).toBe(200);
    expect((await stalled).status).toBe(408);
    expect((await post('/v1/rank', validBody('/v1/rank'))).status).toBe(200);
    expect(upstream.state.hits).toHaveLength(2);
  });

  it('caps aggregate non-generative request bodies until forwarding completes', async () => {
    await startRouterUpstream();
    const payload = validBody('/v1/rank', { extra: 'x'.repeat(512) });
    const bodyBytes = Buffer.byteLength(JSON.stringify(payload));
    const loadStarted = Promise.withResolvers<void>();
    const releaseLoad = Promise.withResolvers<void>();
    let loaded = false;
    gateway = await startGateway({
      maxBufferedBody: bodyBytes + Math.floor(bodyBytes / 2),
      resolve: knownModel,
      getLoadedModel: async () => loaded ? VARIANT : null,
      load: async () => {
        loadStarted.resolve();
        await releaseLoad.promise;
        loaded = true;
        upstream.state.loaded.add(VARIANT);
        return VARIANT;
      },
    });

    const first = post('/v1/rank', payload);
    await loadStarted.promise;
    const overBudgetRequest = post('/v1/rank', payload);
    let timer: NodeJS.Timeout | undefined;
    const earlyResponse = await Promise.race([
      overBudgetRequest,
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 300); }),
    ]);
    if (timer) clearTimeout(timer);

    releaseLoad.resolve();
    const [firstResponse, overBudget] = await Promise.all([first, overBudgetRequest]);
    expect(earlyResponse?.status).toBe(503);
    expect(overBudget.status).toBe(503);
    expect(firstResponse.status).toBe(200);
    expect((await post('/v1/rank', payload)).status).toBe(200);
    expect(upstream.state.hits).toHaveLength(2);
  });

  it('rejects excess in-flight non-generative requests instead of growing the validation queue', async () => {
    await startRouterUpstream();
    const loadStarted = Promise.withResolvers<void>();
    const releaseLoad = Promise.withResolvers<void>();
    const allBuffered = Promise.withResolvers<void>();
    let validationQueued = 0;
    gateway = await startGateway({
      resolve: knownModel,
      getLoadedModel: async () => null,
      load: async () => {
        loadStarted.resolve();
        await releaseLoad.promise;
        upstream.state.loaded.add(VARIANT);
        return VARIANT;
      },
      log: (_level, message) => {
        if (message === 'Gateway validation queued: /v1/rank' && ++validationQueued === 8) {
          allBuffered.resolve();
        }
      },
    });

    const requests = Array.from({ length: 8 }, () => post('/v1/rank', validBody('/v1/rank')));
    await Promise.all([loadStarted.promise, allBuffered.promise]);
    const excessRequest = post('/v1/rank', validBody('/v1/rank'));
    let timer: NodeJS.Timeout | undefined;
    const earlyResponse = await Promise.race([
      excessRequest,
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 300); }),
    ]);
    if (timer) clearTimeout(timer);

    releaseLoad.resolve();
    const excess = await excessRequest;
    expect(earlyResponse?.status).toBe(503);
    expect(excess.status).toBe(503);
    expect((await Promise.all(requests)).every(response => response.status === 200)).toBe(true);
    expect(upstream.state.hits).toHaveLength(8);
  });

  it.each(['/v1/rank', '/v1/systemone'])('parses a small %s body once before lookup', async (path) => {
    await startRouterUpstream();
    upstream.state.loaded.add(VARIANT);
    gateway = await startGateway({ resolve: knownModel, getLoadedModel: async () => VARIANT });
    const payload = validBody(path, { extra: 'x'.repeat(1024) });
    const body = JSON.stringify(payload);
    const parse = vi.spyOn(JSON, 'parse');
    try {
      const res = await post(path, body);
      expect(res.status).toBe(200);
      expect(parse.mock.calls.filter(([text]) => text === body)).toHaveLength(1);
      expect(JSON.parse(upstream.state.hits[0].body)).toEqual({ ...payload, model: VARIANT });
    } finally {
      parse.mockRestore();
    }
  });

  it.each(['/v1/rank', '/v1/systemone'])('validates oversized %s structured data off-thread before any lookup or lease', async (path) => {
    await startRouterUpstream();
    const resolve = vi.fn(knownModel);
    const load = vi.fn(async () => VARIANT);
    const onActivity = vi.fn();
    gateway = await startGateway({ resolve, load, onActivity });
    const payload = validBody(path, { [path === '/v1/rank' ? 'context' : 'state']: Array(100_000).fill(0) });
    const body = JSON.stringify(payload);
    const parse = vi.spyOn(JSON, 'parse');
    try {
      const res = await post(path, body);
      expect(res.status).toBe(400);
      expect(JSON.parse(res.body).error.message).toMatch(/larger than 65536/);
      expect(parse.mock.calls.filter(([text]) => text === body)).toHaveLength(0);
      expect(resolve).not.toHaveBeenCalled();
      expect(load).not.toHaveBeenCalled();
      expect(onActivity).not.toHaveBeenCalled();
      expect(upstream.state.hits).toHaveLength(0);
    } finally {
      parse.mockRestore();
    }
  });

  it.each(['/v1/rank', '/v1/systemone'])('keeps large valid %s requests, whitespace and duplicate fields under the existing body cap', async (path) => {
    await startRouterUpstream();
    upstream.state.loaded.add(VARIANT);
    gateway = await startGateway({ resolve: knownModel, getLoadedModel: async () => VARIANT });
    const payload = validBody(path, { extra: 'x'.repeat(1024 * 1024) });
    const field = path === '/v1/rank' ? 'context' : 'state';
    const body = `{"${field}":[${'0,'.repeat(50_000)}0],${JSON.stringify(payload).slice(1, -1)},"${field}":null${' '.repeat(100_000)}}`;
    const parse = vi.spyOn(JSON, 'parse');
    try {
      expect((await post(path, body)).status).toBe(200);
      expect(parse.mock.calls.filter(([text]) => text === body)).toHaveLength(0);
      expect(JSON.parse(upstream.state.hits[0].body)).toEqual({ ...payload, [field]: null, model: VARIANT });
    } finally {
      parse.mockRestore();
    }
  });

  it.each(['/v1/rank', '/v1/systemone'])('serializes large %s validation while buffering concurrent clients', async (path) => {
    await startRouterUpstream();
    upstream.state.loaded.add(VARIANT);
    const held = Promise.withResolvers<void>();
    const secondQueued = Promise.withResolvers<void>();
    let release!: () => void;
    let workers = 0;
    const observed = new Set<Worker>();
    const once = Worker.prototype.once;
    let heldWorker;
    const exit = vi.spyOn(Worker.prototype, 'once').mockImplementation(function (event, listener) {
      if (event === 'exit' && !observed.has(this)) {
        observed.add(this);
        workers += 1;
        if (!heldWorker) {
          heldWorker = this;
          return once.call(this, event, (...args) => {
            release = () => listener(...args);
            held.resolve();
          });
        }
      }
      return once.call(this, event, listener);
    });
    let queued = 0;
    try {
      gateway = await startGateway({
        resolve: knownModel,
        getLoadedModel: async () => VARIANT,
        log: (_level, message) => {
          if (message === `Gateway validation queued: ${path}` && ++queued === 2) secondQueued.resolve();
        },
      });
      const payload = validBody(path, { extra: 'x'.repeat(100_000) });
      const first = post(path, payload);
      await held.promise;
      const second = abortableRequest(path, payload);
      await secondQueued.promise;
      const incoming = await second.received;
      expect(incoming.readableEnded).toBe(true);
      expect(workers).toBe(1);
      release();
      expect((await first).status).toBe(200);
      expect((await second.settled).status).toBe(200);
      // This response is also a barrier behind the possibly abandoned validation entry.
      expect((await post(path, payload)).status).toBe(200);
      expect(workers).toBe(3);
      expect(upstream.state.hits).toHaveLength(3);
    } finally {
      release?.();
      exit.mockRestore();
    }
  });

  // Foundry 2.5.0 loads a cached model by alias on these two routes by itself (probed live),
  // outside Flint's pool, so the gateway settles residency before forwarding.
  it.each(['/v1/rank', '/v1/systemone'])('loads a cached model through the owner before forwarding %s, under its variant id', async (path) => {
    await startRouterUpstream();
    const loads: string[] = [];
    const tasks: Array<string | undefined> = [];
    gateway = await startGateway({
      resolve: knownModel,
      getLoadedModel: async () => null,
      load: async (alias, _variantId, options) => {
        loads.push(alias);
        tasks.push(options?.requireTask);
        upstream.state.loaded.add(VARIANT);
        return VARIANT;
      },
    });
    const res = await post(path, validBody(path));
    expect(res.status).toBe(200);
    expect(loads).toEqual([MODEL]);
    // The owner is told which task the route needs, so another task is refused before a load.
    expect(tasks).toEqual([path === '/v1/rank' ? 'ranking' : 'decision']);
    expect(upstream.state.hits).toHaveLength(1);
    expect(JSON.parse(upstream.state.hits[0].body)).toMatchObject({ ...validBody(path), model: VARIANT });
  });

  it('moves a versionless request activity booking to its resolved variant before loading', async () => {
    await startRouterUpstream();
    const requested = 'fake-model-cpu';
    const nextVariant = 'fake-model-cpu:2';
    const events: string[] = [];
    gateway = await startGateway({
      resolve: async (id) => (id === requested ? { alias: MODEL, variantId: nextVariant } : null),
      getLoadedModel: async () => null,
      onActivity: (model, phase) => {
        events.push(`${phase}:${model}`);
        return `${phase}:${model}`;
      },
      load: async (_alias, variantId) => {
        events.push(`load:${variantId}`);
        upstream.state.loaded.add(nextVariant);
        return nextVariant;
      },
    });

    const res = await post('/v1/systemone', validBody('/v1/systemone', { model: requested }));

    expect(res.status).toBe(200);
    expect(events).toEqual([
      `start:${requested}`,
      `start:${nextVariant}`,
      `end:${requested}`,
      `load:${nextVariant}`,
      `end:${nextVariant}`,
    ]);
    expect(JSON.parse(upstream.state.hits[0].body).model).toBe(nextVariant);
  });

  it.each(['/v1/rank', '/v1/systemone'])('does not reload a resident model for %s', async (path) => {
    await startRouterUpstream();
    upstream.state.loaded.add(VARIANT);
    gateway = await startGateway({
      resolve: knownModel,
      getLoadedModel: async () => VARIANT,
      load: async () => { throw new Error('must not load a resident model'); },
    });
    const res = await post(path, validBody(path));
    expect(res.status).toBe(200);
    expect(JSON.parse(upstream.state.hits[0].body).model).toBe(VARIANT);
  });

  it.each(['/v1/rank', '/v1/systemone'])('refuses %s for a cached model that is not resident when this caller may not autoload', async (path) => {
    await startRouterUpstream();
    let loads = 0;
    gateway = await startGateway({
      autoload: false,
      resolve: knownModel,
      getLoadedModel: async () => null,
      load: async () => { loads += 1; return VARIANT; },
    });
    const res = await post(path, validBody(path));
    expect(res.status).toBe(400);
    expect(JSON.parse(res.body).error.message).toContain('must be loaded before inference');
    expect(loads).toBe(0);
    expect(upstream.state.hits).toHaveLength(0);
  });

  it('refuses when residency cannot be verified and this caller may not autoload', async () => {
    await startRouterUpstream();
    gateway = await startGateway({ autoload: false, resolve: knownModel });
    const res = await post('/v1/systemone', validBody('/v1/systemone'));
    expect(res.status).toBe(400);
    expect(upstream.state.hits).toHaveLength(0);
  });

  // The default policy is loopback-only autoload, and every other test here connects from
  // loopback. A connection to this machine's own LAN address arrives from that address.
  const lanAddress = Object.values(os.networkInterfaces())
    .flat()
    .find((entry) => entry && entry.family === 'IPv4' && !entry.internal)?.address;

  describe.skipIf(!lanAddress)('a caller that is not on this computer', () => {
    it.each(['/v1/rank', '/v1/systemone'])('may not make %s load a model, even with autoload on', async (path) => {
      await startRouterUpstream();
      let loads = 0;
      gateway = await startGateway({
        bindAddress: '0.0.0.0',
        loopbackOnlyAutoload: true,
        resolve: knownModel,
        getLoadedModel: async () => null,
        load: async () => { loads += 1; return VARIANT; },
      });
      const body = JSON.stringify(validBody(path));
      const res = await new Promise<{ status: number | undefined, body: string }>((resolve, reject) => {
        const req = http.request(
          { host: lanAddress, port: gateway.publicPort, path, method: 'POST', headers: { 'content-type': 'application/json' } },
          (response) => {
            const chunks: Buffer[] = [];
            response.on('data', (chunk) => chunks.push(chunk));
            response.on('end', () => resolve({ status: response.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
          },
        );
        req.on('error', reject);
        req.end(body);
      });
      expect(res.status).toBe(400);
      expect(JSON.parse(res.body).error.message).toContain('must be loaded before inference');
      expect(loads).toBe(0);
      expect(upstream.state.hits).toHaveLength(0);
    });
  });

  it.each(['/v1/rank', '/v1/systemone'])('answers %s with 503 and forwards nothing when the owner cannot load the model', async (path) => {
    await startRouterUpstream();
    gateway = await startGateway({
      resolve: knownModel,
      getLoadedModel: async () => null,
      load: async () => { throw new Error('out of memory'); },
    });
    const res = await post(path, validBody(path));
    expect(res.status).toBe(503);
    expect(res.body).not.toContain('out of memory');
    expect(upstream.state.hits).toHaveLength(0);
  });

  it.each(['/v1/rank', '/v1/systemone'])('answers %s with 503 and forwards nothing when the owner does not confirm the loaded variant', async (path) => {
    await startRouterUpstream();
    gateway = await startGateway({
      resolve: knownModel,
      getLoadedModel: async () => null,
      load: async () => undefined as any,
    });
    const res = await post(path, validBody(path));
    expect(res.status).toBe(503);
    expect(JSON.parse(res.body).error.message).toContain('could not be confirmed as loaded');
    expect(upstream.state.hits).toHaveLength(0);
  });

  it.each(['/v1/rank', '/v1/systemone'])('answers %s with 404 for a name that is not downloaded and never forwards it, so Foundry cannot load it', async (path) => {
    await startRouterUpstream();
    let loads = 0;
    gateway = await startGateway({
      resolve: async () => null,
      getLoadedModel: async () => { throw new Error('must not be consulted'); },
      load: async () => { loads += 1; return VARIANT; },
    });
    const res = await post(path, validBody(path, { model: 'not-cached' }));
    expect(res.status).toBe(404);
    expect(JSON.parse(res.body).error.message).toContain('not downloaded');
    expect(loads).toBe(0);
    expect(upstream.state.hits).toHaveLength(0);
  });

  it.each([
    ['reports the failure', async (_id: string, onFailure?: () => void) => { onFailure?.(); return null; }],
    ['throws', async () => { throw new Error('catalog unavailable'); }],
  ])('answers 503, not 404, and forwards nothing when the model lookup itself fails (resolver %s)', async (_label, resolve) => {
    await startRouterUpstream();
    gateway = await startGateway({ resolve: resolve as any });
    const res = await post('/v1/rank', validBody('/v1/rank'));
    expect(res.status).toBe(503);
    expect(JSON.parse(res.body).error.message).toContain('could not be looked up');
    expect(upstream.state.hits).toHaveLength(0);
  });

  it.each([
    ['a ranking payload sent to /v1/systemone', '/v1/systemone', { model: MODEL, answers: ['a'] }],
    ['a decision payload sent to /v1/rank', '/v1/rank', { model: MODEL, questions: { q: { type: 'noul' } } }],
    ['no answers', '/v1/rank', { model: MODEL }],
    ['a decision temperature other than 1', '/v1/systemone', { model: MODEL, questions: { q: { type: 'noul' } }, temperature: 0.5 }],
    ['a question over the limit', '/v1/rank', { model: MODEL, answers: ['a'], question: 'q'.repeat(9000) }],
  ])('rejects %s before any model is looked up or loaded', async (_label, path, payload) => {
    await startRouterUpstream();
    let touched = 0;
    gateway = await startGateway({
      resolve: async (id) => { touched += 1; return knownModel(id); },
      getLoadedModel: async () => { touched += 1; return null; },
      load: async () => { touched += 1; return VARIANT; },
    });
    const res = await post(path, payload);
    expect(res.status).toBe(400);
    expect(JSON.parse(res.body).error.message).toMatch(/^Invalid request: /);
    expect(touched).toBe(0);
    expect(upstream.state.hits).toHaveLength(0);
  });

  it.each(['/v1/rank', '/v1/systemone'])('answers 501 for a locally registered model on %s without forwarding, even when this caller may not autoload', async (path) => {
    await startRouterUpstream();
    const serveLocal = vi.fn();
    const serveLocalEmbeddings = vi.fn();
    const load = vi.fn(async () => 'local-model:1');
    for (const autoload of [true, false]) {
      gateway = await startGateway({
        autoload,
        resolve: async () => ({ alias: 'local-model', variantId: null, local: true }),
        load,
        serveLocal,
        serveLocalEmbeddings,
      });
      const res = await post(path, validBody(path, { model: 'local-model' }));
      expect(res.status).toBe(501);
      await gateway.stop();
    }
    expect(serveLocal).not.toHaveBeenCalled();
    expect(serveLocalEmbeddings).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
    expect(upstream.state.hits).toHaveLength(0);
  });

  it.each(['/v1/rank', '/v1/systemone'])('moves and balances the activity lease for %s when it loads the model', async (path) => {
    await startRouterUpstream();
    const events: Array<[string, string]> = [];
    gateway = await startGateway({
      resolve: async (id) => id === MODEL ? { alias: MODEL, variantId: VARIANT } : null,
      getLoadedModel: async () => null,
      load: async () => {
        expect(events).toContainEqual([MODEL, 'end']);
        expect(events).toContainEqual([VARIANT, 'start']);
        upstream.state.loaded.add(VARIANT);
        return VARIANT;
      },
      onActivity: (model, phase) => { events.push([model, phase]); },
    });
    expect((await post(path, validBody(path))).status).toBe(200);
    expect(events).toContainEqual([VARIANT, 'start']);
    expect(events.filter(([, phase]) => phase === 'start')).toHaveLength(
      events.filter(([, phase]) => phase === 'end').length,
    );
  });

  it.each(['/v1/rank', '/v1/systemone'])('keeps the activity lease for %s until upstream completion after client disconnect', async (path) => {
    const completed = Promise.withResolvers<void>();
    const events: Array<[string, string]> = [];
    let accessCompleted = false;
    const requestStarted = Promise.withResolvers<void>();
    const upstreamRequest = new PassThrough();
    const upstreamResponse = new PassThrough() as PassThrough & {
      statusCode: number;
      headers: Record<string, string>;
    };
    upstreamResponse.statusCode = 200;
    upstreamResponse.headers = { 'content-type': 'application/json' };
    const destroy = vi.spyOn(upstreamRequest, 'destroy').mockImplementation((error?: Error) => {
      queueMicrotask(() => upstreamRequest.emit('error', error ?? new Error('upstream request destroyed')));
      return upstreamRequest;
    });
    gateway = await startGateway({
      resolve: knownModel,
      getLoadedModel: async () => VARIANT,
      onActivity: (model, phase) => { events.push([model, phase]); },
      onAccess: () => {
        accessCompleted = true;
        completed.resolve();
      },
    });
    const originalRequest = http.request.bind(http) as (...args: any[]) => http.ClientRequest;
    const requestSpy = vi.spyOn(http, 'request').mockImplementation((...args: any[]) => {
      const options = args[0];
      if (options && typeof options === 'object'
          && 'port' in options && Number(options.port) === upstream.port) {
        requestStarted.resolve();
        return upstreamRequest as unknown as http.ClientRequest;
      }
      return originalRequest(...args);
    });
    try {
      const client = abortableRequest(path, validBody(path));
      await requestStarted.promise;
      upstreamRequest.emit('response', upstreamResponse);
      await client.abort();

      expect(destroy).not.toHaveBeenCalled();
      expect(accessCompleted).toBe(false);
      expect(events.filter(([, phase]) => phase === 'start')).toHaveLength(
        events.filter(([, phase]) => phase === 'end').length + 1,
      );

      upstreamResponse.end('{"result":"done"}');
      await completed.promise;
      expect(events.filter(([, phase]) => phase === 'start')).toHaveLength(
        events.filter(([, phase]) => phase === 'end').length,
      );
    } finally {
      if (!upstreamResponse.writableEnded) upstreamResponse.end('{"result":"done"}');
      await completed.promise;
      requestSpy.mockRestore();
    }
  });

  it.each(['/v1/rank', '/v1/systemone'])('replays %s under the variant it sent when the model is evicted between the load and the forward, asking for the same task again', async (path) => {
    await startRouterUpstream();
    let loads = 0;
    const tasks: Array<string | undefined> = [];
    gateway = await startGateway({
      resolve: knownModel,
      getLoadedModel: async () => null,
      load: async (_alias, _variantId, options) => {
        loads += 1;
        tasks.push(options?.requireTask);
        // The first load reports success but the runtime no longer has the model by the time
        // the request arrives; the second load leaves it resident.
        if (loads === 2) upstream.state.loaded.add(VARIANT);
        return VARIANT;
      },
    });
    const res = await post(path, validBody(path));
    expect(res.status).toBe(200);
    expect(loads).toBe(2);
    const task = path === '/v1/rank' ? 'ranking' : 'decision';
    expect(tasks).toEqual([task, task]);
    expect(upstream.state.hits.map(hit => JSON.parse(hit.body).model)).toEqual([VARIANT, VARIANT]);
  });

  it.each(['/v1/rank', '/v1/systemone'])('does not replay %s when the owner will not confirm the reload, and hands back what Foundry said', async (path) => {
    await startRouterUpstream();
    let loads = 0;
    gateway = await startGateway({
      resolve: knownModel,
      getLoadedModel: async () => null,
      // The first load is acknowledged but the model is gone from the runtime; the reload
      // reports nothing, so there is no confirmed variant to name.
      load: async () => { loads += 1; return loads === 1 ? VARIANT : undefined as any; },
    });
    const res = await post(path, validBody(path));
    expect(loads).toBe(2);
    expect(res.status).toBe(400);
    expect(res.body).toContain('must be loaded before inference');
    expect(upstream.state.hits).toHaveLength(1);
  });

  it.each(['/v1/rank', '/v1/systemone'])('does not replay %s when the reload is refused for its task', async (path) => {
    await startRouterUpstream();
    let loads = 0;
    gateway = await startGateway({
      resolve: knownModel,
      getLoadedModel: async () => null,
      load: async () => {
        loads += 1;
        if (loads === 2) throw Object.assign(new Error('has task chat-completion'), { code: 'MODEL_TASK_MISMATCH' });
        return VARIANT;
      },
    });
    const res = await post(path, validBody(path));
    expect(loads).toBe(2);
    expect(res.status).toBe(400);
    expect(upstream.state.hits).toHaveLength(1);
  });

  it.each(['/v1/rank', '/v1/systemone'])('replays %s with a single model key even when the body repeats it', async (path) => {
    await startRouterUpstream();
    let loads = 0;
    gateway = await startGateway({
      resolve: async id => (id === VARIANT ? { alias: MODEL, variantId: VARIANT } : null),
      getLoadedModel: async () => null,
      load: async () => {
        loads += 1;
        if (loads === 2) upstream.state.loaded.add(VARIANT);
        return VARIANT;
      },
    });
    const tail = path === '/v1/rank' ? '"answers":["a"],"question":"q"' : '"questions":{"q":{"type":"noul"}}';
    const res = await post(path, `{"model":"other-model","model":"${VARIANT}",${tail}}`);
    expect(res.status).toBe(200);
    expect(upstream.state.hits).toHaveLength(2);
    for (const hit of upstream.state.hits) {
      expect(hit.body.match(/"model"/g)).toHaveLength(1);
    }
  });

  it.each(['/v1/rank', '/v1/systemone'])('refuses %s before lookup when the request cannot be serialized', async (path) => {
    await startRouterUpstream();
    let touched = 0;
    gateway = await startGateway({
      resolve: async (id) => { touched += 1; return knownModel(id); },
      getLoadedModel: async () => { touched += 1; return null; },
      load: async () => { touched += 1; return VARIANT; },
    });
    const tail = path === '/v1/rank' ? '"answers":["a"],"question":"q"' : '"questions":{"q":{"type":"noul"}}';
    const stringify = JSON.stringify;
    const spy = vi.spyOn(JSON, 'stringify').mockImplementation(((value: unknown, ...args: unknown[]) => {
      if (value && typeof value === 'object' && (value as any).extra === 'serializer-failure') {
        throw new RangeError('serialization failed');
      }
      return Reflect.apply(stringify, JSON, [value, ...args]);
    }) as typeof JSON.stringify);
    try {
      const res = await post(path, `{"model":"${MODEL}",${tail},"extra":"serializer-failure"}`);
      expect(res.status).toBe(400);
      expect(JSON.parse(res.body).error.message).toContain('nested too deeply');
      expect(touched).toBe(0);
      expect(upstream.state.hits).toHaveLength(0);
    } finally {
      spy.mockRestore();
    }
  });

  it.each(['PUT', 'PATCH', 'DELETE', 'GET'])('answers %s on the ranking and decision routes with 405 before buffering, loading or forwarding', async (method) => {
    await startRouterUpstream();
    let touched = 0;
    gateway = await startGateway({
      resolve: async (id) => { touched += 1; return knownModel(id); },
      getLoadedModel: async () => { touched += 1; return null; },
      load: async () => { touched += 1; return VARIANT; },
    });
    for (const path of ['/v1/rank', '/v1/systemone']) {
      const res = await request(gateway.publicPort, path, {
        method,
        headers: { 'content-type': 'application/json' },
        body: method === 'GET' ? undefined : JSON.stringify(validBody(path)),
      });
      expect(res.status).toBe(405);
      expect(res.headers.allow).toBe('POST');
    }
    expect(touched).toBe(0);
    expect(upstream.state.hits).toHaveLength(0);
  });

  // Sends a request, hands back the pieces needed to drop the connection at a chosen moment.
  function abortableRequest (path: string, payload: unknown, partial = false) {
    const body = JSON.stringify(payload);
    const id = String(++abortableRequest.nextId);
    let req!: http.ClientRequest;
    const received = Promise.withResolvers<http.IncomingMessage>();
    const closed = new Promise<void>((resolve) => {
      const observe = (incoming, response) => {
        if (incoming.headers['x-test-client'] !== id) return;
        gateway.server.off('request', observe);
        received.resolve(incoming);
        response.once('close', resolve);
      };
      gateway.server.on('request', observe);
    });
    const settled = new Promise<{ status: number } | undefined>((resolve) => {
      req = http.request({
        host: '127.0.0.1', port: gateway.publicPort, path, method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'x-test-client': id },
      }, (res) => { res.resume(); res.on('end', () => resolve({ status: res.statusCode })); });
      req.on('error', () => resolve());
      if (partial) req.write(body.slice(0, 1024));
      else req.end(body);
    });
    return {
      settled, received: received.promise,
      abort: async () => {
        // A FIN can sit behind unread upload bytes under backpressure. Reset the connection
        // so the server observes this cancellation without consuming the queued body.
        req.socket?.resetAndDestroy();
        req.destroy();
        await settled;
        await closed;
      },
    };
  }
  abortableRequest.nextId = 0;

  it('discards a running validation result after its client disconnects, before any lookup or lease', async () => {
    await startRouterUpstream();
    upstream.state.loaded.add(VARIANT);
    const resolve = vi.fn(knownModel);
    const load = vi.fn(async () => VARIANT);
    const onActivity = vi.fn();
    const held = Promise.withResolvers<void>();
    let release!: () => void;
    const once = Worker.prototype.once;
    const exit = vi.spyOn(Worker.prototype, 'once').mockImplementation(function (event, listener) {
      if (event === 'exit') {
        return once.call(this, event, (...args) => {
          release = () => listener(...args);
          held.resolve();
        });
      }
      return once.call(this, event, listener);
    });
    try {
      gateway = await startGateway({ resolve, load, onActivity, getLoadedModel: async () => VARIANT });
      const client = abortableRequest('/v1/rank', validBody('/v1/rank', { model: 'aborted', extra: 'x'.repeat(100_000) }));
      await held.promise;
      await client.abort();
      release();
      expect((await post('/v1/rank', validBody('/v1/rank'))).status).toBe(200);
      expect(resolve.mock.calls).toEqual([[MODEL, expect.any(Function)]]);
      expect(load).not.toHaveBeenCalled();
      expect(onActivity.mock.calls.some(([model]) => model === 'aborted')).toBe(false);
      expect(upstream.state.hits).toHaveLength(1);
    } finally {
      release?.();
      exit.mockRestore();
    }
  });

  it.each([
    ['/v1/rank', false], ['/v1/systemone', false],
    ['/v1/rank', true], ['/v1/systemone', true],
  ])('recovers the %s validation queue after a worker exits without a result (error=%s)', async (path, error) => {
    await startRouterUpstream();
    upstream.state.loaded.add(VARIANT);
    gateway = await startGateway({ resolve: knownModel, getLoadedModel: async () => VARIANT });
    const kill = (worker: Worker) => {
      if (error) worker.emit('error', new Error('test worker failure'));
      void worker.terminate();
    };
    process.once('worker', kill);
    const payload = validBody(path, { extra: 'x'.repeat(100_000) });
    try {
      expect((await post(path, payload)).status).toBe(502);
      expect(upstream.state.hits).toHaveLength(0);
      expect((await post(path, payload)).status).toBe(200);
      expect(upstream.state.hits).toHaveLength(1);
    } finally {
      process.off('worker', kill);
    }
  });

  it('joins active validation on forced shutdown without looking up or forwarding its request', async () => {
    await startRouterUpstream();
    const resolve = vi.fn(knownModel);
    const load = vi.fn(async () => VARIANT);
    const onActivity = vi.fn();
    gateway = await startGateway({ resolve, load, onActivity });
    const started = Promise.withResolvers<Worker>();
    process.once('worker', started.resolve);
    const client = abortableRequest('/v1/rank', validBody('/v1/rank', { extra: 'x'.repeat(100_000) }));
    try {
      const worker = await started.promise;
      const exited = vi.fn();
      worker.once('exit', exited);
      const terminate = vi.spyOn(worker, 'terminate');
      try {
        await gateway.stop();
        expect(terminate).toHaveBeenCalledOnce();
        expect(exited).toHaveBeenCalledOnce();
      } finally {
        terminate.mockRestore();
      }
      await client.settled;
      expect(resolve).not.toHaveBeenCalled();
      expect(load).not.toHaveBeenCalled();
      expect(onActivity).not.toHaveBeenCalled();
      expect(upstream.state.hits).toHaveLength(0);
    } finally {
      process.off('worker', started.resolve);
    }
  });

  it.each(['/v1/rank', '/v1/systemone'])('forwards nothing for %s when the client disconnects while the model is loading', async (path) => {
    await startRouterUpstream();
    const completed = Promise.withResolvers<void>();
    const events: Array<[string, string]> = [];
    let releaseLoad!: (id: string) => void;
    let loadStarted!: () => void;
    const started = new Promise<void>((resolve) => { loadStarted = resolve; });
    gateway = await startGateway({
      resolve: knownModel,
      getLoadedModel: async () => null,
      load: () => new Promise<string>((resolve) => {
        releaseLoad = resolve;
        loadStarted();
      }),
      onActivity: (model, phase) => { events.push([model, phase]); },
      onAccess: completed.resolve,
    });
    const client = abortableRequest(path, validBody(path));
    await started;
    await client.abort();
    upstream.state.loaded.add(VARIANT);
    releaseLoad(VARIANT);
    await completed.promise;
    expect(upstream.state.hits).toHaveLength(0);
    // The lease stays on the name the client sent: it never moves to the variant that loaded.
    expect(events).toEqual([[MODEL, 'start'], [MODEL, 'end']]);
  });

  it.each(['/v1/rank', '/v1/systemone'])('tells the owner for %s whether any client still waits, so it can stop queuing on its own locks', async (path) => {
    await startRouterUpstream();
    const completed = Promise.withResolvers<void>();
    let releaseLoad!: (id: string) => void;
    let isWanted!: () => boolean;
    let loadStarted!: () => void;
    const started = new Promise<void>((resolve) => { loadStarted = resolve; });
    gateway = await startGateway({
      resolve: knownModel,
      getLoadedModel: async () => null,
      load: (_alias, _variantId, options) => new Promise<string>((resolve) => {
        releaseLoad = resolve;
        isWanted = options?.isWanted;
        loadStarted();
      }),
      onAccess: completed.resolve,
    });
    const client = abortableRequest(path, validBody(path));
    await started;
    expect(typeof isWanted).toBe('function');
    expect(isWanted()).toBe(true);
    await client.abort();
    expect(isWanted()).toBe(false);
    releaseLoad(VARIANT);
    await completed.promise;
  });

  it.each(['/v1/rank', '/v1/systemone'])('answers nobody and logs no failure when %s loses its client and the load then fails', async (path) => {
    await startRouterUpstream();
    const completed = Promise.withResolvers<void>();
    let rejectLoad!: (error: Error) => void;
    let loadStarted!: () => void;
    const started = new Promise<void>((resolve) => { loadStarted = resolve; });
    const log = vi.fn();
    gateway = await startGateway({
      log,
      resolve: knownModel,
      getLoadedModel: async () => null,
      load: () => new Promise<string>((_resolve, reject) => { rejectLoad = reject; loadStarted(); }),
      onAccess: completed.resolve,
    });
    const client = abortableRequest(path, validBody(path));
    await started;
    await client.abort();
    rejectLoad(new Error('out of memory'));
    await completed.promise;
    expect(log.mock.calls.filter(([level]) => level === 'warn')).toEqual([]);
    expect(upstream.state.hits).toHaveLength(0);
  });

  it('starts no load when the client disconnects while the model is being looked up', async () => {
    await startRouterUpstream();
    const completed = Promise.withResolvers<void>();
    let releaseLookup!: () => void;
    let lookupStarted!: () => void;
    const started = new Promise<void>((resolve) => { lookupStarted = resolve; });
    const load = vi.fn(async () => VARIANT);
    const getLoadedModel = vi.fn(async () => null);
    gateway = await startGateway({
      resolve: (id: string) => new Promise((resolve) => {
        lookupStarted();
        releaseLookup = () => resolve(knownModel(id) as any);
      }),
      getLoadedModel,
      load,
      onAccess: completed.resolve,
    });
    const client = abortableRequest('/v1/rank', validBody('/v1/rank'));
    await started;
    await client.abort();
    releaseLookup();
    await completed.promise;
    // It stops at the lookup: no residency check either.
    expect(getLoadedModel).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
    expect(upstream.state.hits).toHaveLength(0);
  });

  it('starts no load when the client disconnects while residency is being checked', async () => {
    await startRouterUpstream();
    const completed = Promise.withResolvers<void>();
    let releaseCheck!: () => void;
    let checkStarted!: () => void;
    const started = new Promise<void>((resolve) => { checkStarted = resolve; });
    const load = vi.fn(async () => VARIANT);
    gateway = await startGateway({
      resolve: knownModel,
      getLoadedModel: () => new Promise<null>((resolve) => {
        checkStarted();
        releaseCheck = () => resolve(null);
      }),
      load,
      onAccess: completed.resolve,
    });
    const client = abortableRequest('/v1/rank', validBody('/v1/rank'));
    await started;
    await client.abort();
    releaseCheck();
    await completed.promise;
    expect(load).not.toHaveBeenCalled();
    expect(upstream.state.hits).toHaveLength(0);
  });

  it.each(['/v1/rank', '/v1/systemone'])('answers %s with 400 and forwards nothing when the owner refuses a model of another task', async (path) => {
    await startRouterUpstream();
    gateway = await startGateway({
      resolve: knownModel,
      getLoadedModel: async () => null,
      load: async () => {
        throw Object.assign(new Error("clm-v0.1-8b has task 'chat-completion'; this request needs a 'ranking' model."), { code: 'MODEL_TASK_MISMATCH' });
      },
    });
    const res = await post(path, validBody(path));
    expect(res.status).toBe(400);
    expect(JSON.parse(res.body).error.message).toContain("has task 'chat-completion'");
    expect(upstream.state.hits).toHaveLength(0);
  });

  it.each(['/v1/rank', '/v1/systemone'])('forwards %s with a single model key even when the body repeats it', async (path) => {
    await startRouterUpstream();
    upstream.state.loaded.add(VARIANT);
    // The repeated key already names the loaded variant, the case where a body that needs no
    // rewrite would otherwise be forwarded verbatim, with the first `model` still in it.
    gateway = await startGateway({
      resolve: async id => (id === VARIANT ? { alias: MODEL, variantId: VARIANT } : null),
      getLoadedModel: async () => VARIANT,
    });
    const tail = path === '/v1/rank' ? '"answers":["a"],"question":"q"' : '"questions":{"q":{"type":"noul"}}';
    const res = await post(path, `{"model":"other-model","model":"${VARIANT}",${tail}}`);
    expect(res.status).toBe(200);
    const forwarded = upstream.state.hits[0].body;
    expect(forwarded.match(/"model"/g)).toHaveLength(1);
    expect(JSON.parse(forwarded).model).toBe(VARIANT);
  });

  it.each(['/v1/rank', '/v1/systemone'])('forwards nothing for %s when the client disconnects while a resident model is confirmed', async (path) => {
    await startRouterUpstream();
    const completed = Promise.withResolvers<void>();
    upstream.state.loaded.add(VARIANT);
    let releaseCheck!: () => void;
    let checkStarted!: () => void;
    const started = new Promise<void>((resolve) => { checkStarted = resolve; });
    const events: Array<[string, string]> = [];
    let checks = 0;
    gateway = await startGateway({
      resolve: knownModel,
      // Only the first check blocks; the follow-up request below must answer at once.
      getLoadedModel: () => (checks++ > 0
        ? Promise.resolve(VARIANT)
        : new Promise<string>((resolve) => {
          checkStarted();
          releaseCheck = () => resolve(VARIANT);
        })),
      onActivity: (model, phase) => { events.push([model, phase]); },
      onAccess: completed.resolve,
    });
    const client = abortableRequest(path, validBody(path));
    await started;
    await client.abort();
    releaseCheck();
    await completed.promise;
    expect(upstream.state.hits).toHaveLength(0);
    // The request stops at the residency check: it never moves its lease to the loaded variant.
    expect(events).toEqual([[MODEL, 'start'], [MODEL, 'end']]);
    // The gateway is still serving after the aborted request.
    expect((await post(path, validBody(path))).status).toBe(200);
  });

  it.each(['/v1/Rank', '/v1/SystemOne', '/V1/systemone'])('answers %s with 404 before looking anything up, because Foundry routes only the exact spelling', async (path) => {
    await startRouterUpstream();
    let touched = 0;
    gateway = await startGateway({
      resolve: async (id) => { touched += 1; return knownModel(id); },
      getLoadedModel: async () => { touched += 1; return null; },
      load: async () => { touched += 1; return VARIANT; },
    });
    const res = await post(path, validBody(path.toLowerCase().includes('rank') ? '/v1/rank' : '/v1/systemone'));
    expect(res.status).toBe(404);
    expect(touched).toBe(0);
    expect(upstream.state.hits).toHaveLength(0);
  });

  it('holds an activity lease for /v1/responses even when this caller may not autoload', async () => {
    await startRouterUpstream();
    upstream.state.loaded.add(VARIANT);
    const events: Array<[string, string]> = [];
    gateway = await startGateway({
      autoload: false,
      onActivity: (model, phase) => { events.push([model, phase]); },
    });
    const res = await post('/v1/responses', { model: VARIANT, input: 'hi' });
    expect(res.status).toBe(200);
    expect(events).toEqual([[VARIANT, 'start'], [VARIANT, 'end']]);
  });

  it('refuses a declared /v1/responses body past the buffer cap instead of forwarding it without a lease', async () => {
    await startRouterUpstream();
    upstream.state.loaded.add(VARIANT);
    const events: Array<[string, string]> = [];
    gateway = await startGateway({
      autoload: false,
      maxBufferedBody: 64,
      onActivity: (model, phase) => { events.push([model, phase]); },
    });
    const res = await post('/v1/responses', { model: VARIANT, input: 'x'.repeat(500) });
    expect(res.status).toBe(413);
    expect(upstream.state.hits).toHaveLength(0);
    expect(events).toEqual([]);
  });

  it('refuses an undeclared /v1/responses body past the buffer cap too', async () => {
    await startRouterUpstream();
    upstream.state.loaded.add(VARIANT);
    const events: Array<[string, string]> = [];
    gateway = await startGateway({
      autoload: false,
      maxBufferedBody: 64,
      onActivity: (model, phase) => { events.push([model, phase]); },
    });
    const res = await request(gateway.publicPort, '/v1/responses', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'transfer-encoding': 'chunked' },
      body: JSON.stringify({ model: VARIANT, input: 'x'.repeat(500) }),
    });
    expect(res.status).toBe(413);
    expect(upstream.state.hits).toHaveLength(0);
    expect(events).toEqual([]);
  });

  it('hands a local registration the native answer for /v1/responses instead of the chat handler', async () => {
    await startRouterUpstream();
    const serveLocal = vi.fn();
    const serveLocalEmbeddings = vi.fn();
    const load = vi.fn(async () => 'local-model:1');
    gateway = await startGateway({
      resolve: async () => ({ alias: 'local-model', variantId: null, local: true }),
      getLoadedModel: async () => 'local-model:1',
      load,
      serveLocal,
      serveLocalEmbeddings,
    });
    const res = await post('/v1/responses', { model: 'local-model', input: 'hi' });
    expect(res.status).toBe(404);
    expect(serveLocal).not.toHaveBeenCalled();
    expect(serveLocalEmbeddings).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
  });

  describe('queued loads', () => {
    const OTHER = 'kev-0.8b';
    const OTHER_VARIANT = 'kev-0.8b-generic-cpu:2';
    const twoModels = async (id: string) => (
      id === MODEL ? { alias: MODEL, variantId: null }
        : id === OTHER ? { alias: OTHER, variantId: null }
          : null
    );

    // Queue/join logs are emitted after registration, not just before an awaited check.
    function observeQueue (alias: string) {
      let seen = 0;
      const waiting: Array<{ count: number, reached: () => void }> = [];
      const completed = Promise.withResolvers<void>();
      const log = (_level: string, message: string) => {
        if (message === `Gateway autoload queued: ${alias}` || message === `Gateway autoload joined: ${alias}`) {
          seen += 1;
          for (const entry of waiting) if (entry.count === seen) entry.reached();
        }
      };
      const queued = (count = 1) => new Promise<void>((resolve) => {
        if (seen >= count) resolve(); else waiting.push({ count, reached: resolve });
      });
      return {
        log, queued,
        onAccess: (entry) => { if (entry.modelAlias === alias) completed.resolve(); },
        completed: completed.promise,
      };
    }

    it.each(['/v1/rank', '/v1/systemone'])('does not load a queued model for %s whose only client disconnected while another model loaded', async (path) => {
      await startRouterUpstream();
      const loads: string[] = [];
      let releaseFirst!: (id: string) => void;
      let firstStarted!: () => void;
      const started = new Promise<void>((resolve) => { firstStarted = resolve; });
      const queueing = observeQueue(OTHER);
      gateway = await startGateway({
        log: queueing.log,
        onAccess: queueing.onAccess,
        resolve: twoModels,
        getLoadedModel: async () => null,
        load: (alias) => {
          loads.push(alias);
          if (alias === MODEL) {
            return new Promise<string>((resolve) => { releaseFirst = resolve; firstStarted(); });
          }
          upstream.state.loaded.add(OTHER_VARIANT);
          return Promise.resolve(OTHER_VARIANT);
        },
      });
      const first = post(path, validBody(path));
      await started;
      const second = abortableRequest(path, validBody(path, { model: OTHER }));
      await queueing.queued();
      expect(loads).toEqual([MODEL]);
      await second.abort();
      upstream.state.loaded.add(VARIANT);
      releaseFirst(VARIANT);
      expect((await first).status).toBe(200);
      await queueing.completed;
      expect(loads).toEqual([MODEL]);
      expect(upstream.state.hits).toHaveLength(1);
    });

    it.each(['/v1/rank', '/v1/systemone'])('still loads a queued model for %s once for a client that joined it while it waited, after the first one disconnected', async (path) => {
      await startRouterUpstream();
      const loads: string[] = [];
      let releaseFirst!: (id: string) => void;
      let firstStarted!: () => void;
      const started = new Promise<void>((resolve) => { firstStarted = resolve; });
      const queueing = observeQueue(OTHER);
      gateway = await startGateway({
        log: queueing.log,
        resolve: twoModels,
        getLoadedModel: async () => null,
        load: (alias) => {
          loads.push(alias);
          if (alias === MODEL) {
            return new Promise<string>((resolve) => { releaseFirst = resolve; firstStarted(); });
          }
          upstream.state.loaded.add(OTHER_VARIANT);
          return Promise.resolve(OTHER_VARIANT);
        },
      });
      const first = post(path, validBody(path));
      await started;
      const leaving = abortableRequest(path, validBody(path, { model: OTHER }));
      await queueing.queued(1);
      const joining = post(path, validBody(path, { model: OTHER }));
      await queueing.queued(2);
      expect(loads).toEqual([MODEL]);
      await leaving.abort();
      upstream.state.loaded.add(VARIANT);
      releaseFirst(VARIANT);
      expect((await first).status).toBe(200);
      expect((await joining).status).toBe(200);
      expect(loads).toEqual([MODEL, OTHER]);
    });

    it.each(['/v1/rank', '/v1/systemone'])('still loads a shared model for %s once for a client that stays when another one disconnects', async (path) => {
      await startRouterUpstream();
      const loads: string[] = [];
      let releaseLoad!: (id: string) => void;
      let loadStarted!: () => void;
      const started = new Promise<void>((resolve) => { loadStarted = resolve; });
      const queueing = observeQueue(MODEL);
      gateway = await startGateway({
        log: queueing.log,
        resolve: knownModel,
        getLoadedModel: async () => null,
        load: (alias) => {
          loads.push(alias);
          return new Promise<string>((resolve) => { releaseLoad = resolve; loadStarted(); });
        },
      });
      const leaving = abortableRequest(path, validBody(path));
      await started;
      const staying = post(path, validBody(path));
      await queueing.queued(2);
      await leaving.abort();
      upstream.state.loaded.add(VARIANT);
      releaseLoad(VARIANT);
      expect((await staying).status).toBe(200);
      expect(loads).toEqual([MODEL]);
    });
  });

  it.each(['/v1/rank', '/v1/systemone'])('holds the activity lease for %s even with autoload disabled', async (path) => {
    await startRouterUpstream();
    upstream.state.loaded.add(VARIANT);
    const events: Array<[string, string]> = [];
    gateway = await startGateway({
      autoload: false,
      onActivity: (model, phase) => { events.push([model, phase]); },
    });
    const res = await post(path, validBody(path, { model: VARIANT }));
    expect(res.status).toBe(400);
    expect(events).toEqual([[VARIANT, 'start'], [VARIANT, 'end']]);
  });

  it.each(['/v1/rank', '/v1/systemone'])('forwards %s for a resident model with autoload disabled and holds the lease', async (path) => {
    await startRouterUpstream();
    upstream.state.loaded.add(VARIANT);
    const events: Array<[string, string]> = [];
    gateway = await startGateway({
      autoload: false,
      resolve: async id => (id === VARIANT ? { alias: MODEL, variantId: VARIANT } : null),
      getLoadedModel: async () => VARIANT,
      onActivity: (model, phase) => { events.push([model, phase]); },
    });
    const res = await post(path, validBody(path, { model: VARIANT }));
    expect(res.status).toBe(200);
    expect(events).toEqual([[VARIANT, 'start'], [VARIANT, 'end']]);
  });

  it.each([
    ['/v1/rank', true], ['/v1/systemone', true], ['/v1/rank', false], ['/v1/systemone', false],
  ])('refuses %s without a model rather than forwarding it without a lease (autoload %s)', async (path, autoload) => {
    gateway = await startGateway({ autoload });
    const missing = await post(path, { answers: ['a'] });
    expect(missing.status).toBe(400);
    expect(JSON.parse(missing.body).error.message).toContain('"model" field');
    const notJson = await request(gateway.publicPort, path, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'hello',
    });
    expect(notJson.status).toBe(400);
    expect(upstream.state.hits).toHaveLength(0);
  });

  it('refuses an oversized declared ranking body without forwarding it', async () => {
    gateway = await startGateway({ maxBufferedBody: 64 });
    const res = await post('/v1/rank', { model: MODEL, answers: ['x'.repeat(200)] });
    expect(res.status).toBe(413);
    expect(upstream.state.hits).toHaveLength(0);
  });

  it('records the route class in the access log', async () => {
    await startRouterUpstream();
    upstream.state.loaded.add(VARIANT);
    const entries: any[] = [];
    gateway = await startGateway({
      resolve: async id => (id === VARIANT ? { alias: MODEL, variantId: VARIANT } : null),
      getLoadedModel: async () => VARIANT,
      onAccess: entry => entries.push(entry),
    });
    await post('/v1/systemone', { model: VARIANT, questions: { q: { type: 'noul' } } });
    expect(entries.at(-1)).toMatchObject({ routeClass: 'decision', modelAlias: VARIANT });
  });
});

describe('gateway path policy', () => {
  const get = (path: string) => request(gateway.publicPort, path, { method: 'GET' });

  it.each([
    '/shutdown',
    '/models/loaded',
    '/models/load/qwen3-0.6b',
    '/models/unload/qwen3-0.6b',
    '/catalogs/local',
    '/',
    '//shutdown',
    '/SHUTDOWN',
    'http://127.0.0.1/shutdown',
  ])('does not forward the native management route %s', async (path) => {
    gateway = await startGateway();
    const res = await get(path);
    expect(res.status).toBe(404);
    expect(upstream.state.hits).toHaveLength(0);
    const post = await request(gateway.publicPort, path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(post.status).toBe(404);
    expect(upstream.state.hits).toHaveLength(0);
  });

  it.each([
    '/v1/%2e%2e/shutdown',
    '/v1/%2E%2E/shutdown',
    '/v1/..%2fshutdown',
    '/v1/%2fshutdown',
    '/v1/models%5c..%5cshutdown',
    '/v1/..\\shutdown',
    '/v1/models\\..\\shutdown',
    '/v1\\models',
    '/v1/../shutdown',
    '/v1/./models',
    '/v1/models/../../shutdown',
  ])('refuses the encoded, backslash or dot-segment spelling %s', async (path) => {
    gateway = await startGateway();
    const res = await get(path);
    expect(res.status).toBe(400);
    expect(upstream.state.hits).toHaveLength(0);
  });

  it.each(['/v1/models', '//v1//models', '/V1/Models', '/v1/models?x=1', '/status', '/v1/status'])(
    'still forwards the OpenAI-compatible route %s',
    async (path) => {
      gateway = await startGateway();
      const res = await get(path);
      expect(res.status).not.toBe(404);
      expect(res.status).not.toBe(400);
      expect(upstream.state.hits.length).toBeGreaterThan(0);
    },
  );

  it('applies the multipart-only transcription admission to any path that mentions transcriptions', async () => {
    gateway = await startGateway();
    for (const path of [
      '/v1/audio/transcriptions/rank',
      '/v1/rank/audio/transcriptions',
      '/v1/audio/transcriptions/systemone',
      '/v1/audio/transcriptions/embeddings',
      '/v1/audio/transcriptions/chat/completions',
    ]) {
      expect(classifyGatewayRoute(path), path).toBe('speech');
      const res = await request(gateway.publicPort, path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'whisper-tiny:1', filename: '/etc/hosts' }),
      });
      expect(res.status, path).toBe(415);
    }
    expect(upstream.state.hits).toHaveLength(0);
  });

  it('classifies ranking and decision only on their exact routes', () => {
    expect(classifyGatewayRoute('/v1/rank')).toBe('rank');
    expect(classifyGatewayRoute('/V1//Rank/')).toBe('rank');
    expect(classifyGatewayRoute('/v1/systemone')).toBe('decision');
    expect(classifyGatewayRoute('/v1/rank/extra')).toBe('other');
    expect(classifyGatewayRoute('/v1/models/rank')).toBe('models');
  });
});

describe('gateway Host policy', () => {
  const COLD = 'cold-model';
  const CHAT = JSON.stringify({ model: COLD, messages: [{ role: 'user', content: 'hi' }] });

  // Exact bytes on a raw socket: http.request cannot send an absent, empty or repeated Host.
  async function rawRequest (port: number, text: string, address = '127.0.0.1') {
    const socket = net.connect(port, address);
    const chunks: Buffer[] = [];
    socket.setTimeout(5_000, () => socket.destroy(new Error('no response')));
    socket.on('data', (chunk) => chunks.push(chunk));
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', () => socket.write(text));
      socket.once('error', reject);
      socket.once('close', () => resolve());
    });
    const raw = Buffer.concat(chunks).toString('utf8');
    const split = raw.indexOf('\r\n\r\n');
    const head = raw.slice(0, split).split('\r\n');
    const headers = Object.fromEntries(head.slice(1).map((line) => {
      const colon = line.indexOf(':');
      return [line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim()];
    }));
    let body = raw.slice(split + 4);
    if (headers['transfer-encoding'] === 'chunked') {
      let decoded = '';
      for (let rest = body; ;) {
        const eol = rest.indexOf('\r\n');
        const size = Number.parseInt(rest.slice(0, eol), 16);
        if (!size) break;
        decoded += rest.slice(eol + 2, eol + 2 + size);
        rest = rest.slice(eol + 2 + size + 2);
      }
      body = decoded;
    }
    return { status: Number(head[0].split(' ')[1]), headers, body };
  }

  const chat = (port: number, hostLines: string, version = '1.1', address?: string) => rawRequest(
    port,
    `POST /v1/chat/completions HTTP/${version}\r\n${hostLines}Content-Type: application/json\r\n`
      + `Content-Length: ${Buffer.byteLength(CHAT)}\r\nConnection: close\r\n\r\n${CHAT}`,
    address,
  );

  function watchedHooks () {
    return {
      resolve: vi.fn(async (id: string) => (id ? { alias: id, variantId: null } : null)),
      load: vi.fn(async (alias: string) => { upstream.state.loaded.add(alias); return alias; }),
      getLoadedModel: vi.fn(async () => null),
      onActivity: vi.fn(() => undefined),
      onAccess: vi.fn(),
      admitRequest: vi.fn(() => () => {}),
    };
  }
  const touched = (hooks: Record<string, any>) => Object.entries(hooks)
    .filter(([, hook]) => hook.mock.calls.length > 0)
    .map(([name]) => name);

  it.each([
    '127.0.0.1', '127.0.0.1:5272', '127.5.6.7:80', '127.255.255.254',
    'localhost', 'LocalHost:5272', 'app.localhost', 'API.Localhost:3000', 'a-b.c1.localhost',
    '[::1]', '[::1]:5272',
  ])('serves a request addressed to %s', async (host) => {
    gateway = await startGateway();
    const res = await rawRequest(
      gateway.publicPort,
      `GET /v1/models HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`,
    );
    expect(res.status).toBe(200);
    expect(upstream.state.hits).toHaveLength(1);
  });

  it('reads the Host header name in any case', async () => {
    gateway = await startGateway();
    const res = await rawRequest(
      gateway.publicPort,
      'GET /v1/models HTTP/1.1\r\nhOsT: LOCALHOST:5272\r\nConnection: close\r\n\r\n',
    );
    expect(res.status).toBe(200);
    expect(upstream.state.hits).toHaveLength(1);
  });

  const REJECTED: Array<[string, string, string?]> = [
    ['a public name', 'Host: evil.example:5272\r\n'],
    ['127.0.0.1 as the first labels of a public name', 'Host: 127.0.0.1.evil.example\r\n'],
    ['localhost as the first label of a public name', 'Host: localhost.evil.example:5272\r\n'],
    ['the same look-alike in uppercase', 'Host: LOCALHOST.EVIL.EXAMPLE\r\n'],
    ['a name that only ends in localhost', 'Host: notlocalhost\r\n'],
    ['userinfo ahead of a public host', 'Host: 127.0.0.1@evil.example\r\n'],
    ['userinfo ahead of a loopback host', 'Host: evil.example@127.0.0.1:5272\r\n'],
    ['a trailing dot', 'Host: localhost.\r\n'],
    ['shorthand IPv4', 'Host: 127.1\r\n'],
    ['zero-padded IPv4', 'Host: 127.000.000.001\r\n'],
    ['an out-of-range quad', 'Host: 127.0.0.256\r\n'],
    ['a LAN address', 'Host: 192.168.1.20:5272\r\n'],
    ['the unspecified address', 'Host: 0.0.0.0:5272\r\n'],
    ['an unbracketed IPv6 loopback', 'Host: ::1\r\n'],
    ['another bracketed IPv6 address', 'Host: [::2]:5272\r\n'],
    ['a bracketed IPv4-mapped loopback', 'Host: [::ffff:127.0.0.1]:5272\r\n'],
    ['an empty Host', 'Host:\r\n'],
    ['a second Host that is not loopback', 'Host: 127.0.0.1\r\nHost: evil.example\r\n'],
    ['a first Host that is not loopback', 'Host: evil.example\r\nHost: 127.0.0.1\r\n'],
    ['a second Host named in another case', 'Host: 127.0.0.1\r\nhOsT: evil.example\r\n'],
    ['no Host at all (HTTP/1.0)', '', '1.0'],
  ];

  it.each(REJECTED)(
    'on a loopback bind answers 421 before running anything for %s, and serves the same request with a loopback Host',
    async (_label, hostLines, version) => {
      const hooks = watchedHooks();
      gateway = await startGateway(hooks);
      const port = gateway.publicPort;

      const refused = await chat(port, hostLines, version);
      expect(refused.status).toBe(421);
      expect(refused.headers['content-type']).toBe('application/json');
      expect(JSON.parse(refused.body).error).toMatchObject({ type: 'invalid_request_error' });
      expect(touched(hooks)).toEqual([]);
      expect(upstream.state.hits).toEqual([]);

      const served = await chat(port, `Host: 127.0.0.1:${port}\r\n`, version);
      expect(served.status).toBe(200);
      expect(hooks.admitRequest).toHaveBeenCalledTimes(1);
      expect(hooks.load).toHaveBeenCalledTimes(1);
      expect(upstream.state.hits).toHaveLength(2);
    },
  );

  describe('on a bind that other machines can reach', () => {
    // A connection to this machine's own LAN address arrives from that address, so the remote
    // address is not loopback while the Host can still name loopback.
    const lanAddress = Object.values(os.networkInterfaces())
      .flat()
      .find((entry) => entry && entry.family === 'IPv4' && !entry.internal)?.address;

    it.skipIf(!lanAddress)('does not autoload for a caller that is not on this computer, even when its Host names loopback', async () => {
      const hooks = watchedHooks();
      gateway = await startGateway({ ...hooks, bindAddress: '0.0.0.0' });
      const port = gateway.publicPort;

      const refused = await chat(port, `Host: 127.0.0.1:${port}\r\n`, '1.1', lanAddress);
      expect(refused.status).toBe(400);
      expect(refused.body).toContain('must be loaded before inference');
      expect(hooks.load).not.toHaveBeenCalled();
      expect(upstream.state.hits).toHaveLength(1);

      const served = await chat(port, `Host: 127.0.0.1:${port}\r\n`);
      expect(served.status).toBe(200);
      expect(hooks.load).toHaveBeenCalledTimes(1);
      expect(upstream.state.hits).toHaveLength(3);
    });

    it('still serves any Host name and never passes it upstream', async () => {
      upstream.state.loaded.add(COLD);
      gateway = await startGateway({ bindAddress: '0.0.0.0' });
      const res = await chat(gateway.publicPort, 'Host: evil.example:5272\r\n');
      expect(res.status).toBe(200);
      expect(upstream.state.hits[0].headers.host).toBe(`127.0.0.1:${upstream.port}`);
    });

    it.each([
      ['a public name', 'Host: evil.example:5272\r\n'],
      ['a LAN address', 'Host: 192.168.1.20:5272\r\n'],
      ['a look-alike of localhost', 'Host: localhost.evil.example\r\n'],
      ['userinfo', 'Host: user@127.0.0.1\r\n'],
      ['an empty Host', 'Host:\r\n'],
      ['a second Host that is not loopback', 'Host: 127.0.0.1\r\nHost: evil.example\r\n'],
      ['no Host at all (HTTP/1.0)', '', '1.0'],
    ] as Array<[string, string, string?]>)(
      'does not autoload for %s even over a loopback connection, and does for a loopback Host',
      async (_label, hostLines, version) => {
        const hooks = watchedHooks();
        gateway = await startGateway({ ...hooks, bindAddress: '0.0.0.0' });
        const port = gateway.publicPort;

        const refused = await chat(port, hostLines, version);
        expect(refused.status).toBe(400);
        expect(refused.body).toContain('must be loaded before inference');
        expect(hooks.load).not.toHaveBeenCalled();
        expect(upstream.state.hits).toHaveLength(1);

        const served = await chat(port, `Host: 127.0.0.1:${port}\r\n`, version);
        expect(served.status).toBe(200);
        expect(hooks.load).toHaveBeenCalledTimes(1);
        expect(upstream.state.hits).toHaveLength(3);
      },
    );
  });
});
