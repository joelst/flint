// Flint's reverse proxy in front of Foundry Local's HTTP server.
//
// Why this exists: Foundry only serves a model that is already resident in memory, and only
// under its exact loaded variant id. Any other OpenAI-compatible client — a coding agent, an
// IDE plugin, a curl one-liner — reads `GET /v1/models`, posts to a name it found there, and
// gets back `400 Model 'X' must be loaded before inference` for a known variant that is not
// resident, or `404 Model not found: No model matching 'X'` for an alias or a versionless id
// (SDK 1.x said `400 Model 'X' is not loaded` for both). A client has no supported way to
// recover on its own: SDK 2.0.1 had no HTTP load route, and the 2.5.0 service has
// `GET /models/load/{name}`, `GET /models/loaded` and `POST /shutdown`, which this proxy
// deliberately does not forward (see `gatewayPathRefusal`). Loading stays under Flint's
// control, in this process, through the SDK.
//
// So Flint listens on the port the user configured, forwards everything to Foundry on an
// internal loopback port, and when — and only when — one of those two rejections comes back
// naming the model this request sent, and the cached-model registry knows that name, it
// loads the model through the SDK and replays the request once under the loaded variant id.
//
// Reactive rather than proactive: the request is forwarded first and inspected only after
// it fails. Checking "is this loaded?" up front would put an SDK call on every hot-path
// request, and would happily spend five seconds loading a multi-gigabyte model for a
// request that was going to be rejected for a bad route or malformed body anyway. Letting
// Foundry answer first means we load only after it rejected the request for naming a model
// that is not loaded. SDK 1.x sent that rejection after body validation; SDK 2.0.1 routes by
// name first and answers 404 to an alias before reading the rest of the body, so an alias
// request with an otherwise invalid body can cost one load before Foundry rejects the body.

import http from 'node:http';
import { Transform, pipeline } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { normalizeChatResponse } from './chat-response.js';
import { encodeEmbeddingResponse } from './embedding-encoding.js';
import { unsupportedFrequencyPenaltyMessage } from './chat-parameter-policy.js';
import { buildInferenceMetrics } from './inference-metrics.js';
import { decisionPayloadError, rankingPayloadError, STRUCTURED_MAX_JSON_CHARS } from './non-generative-requests.js';
import {
  stripHopByHopHeaders,
  modelRejection,
  rejectionNames,
  shouldBufferBody,
  extractModelName,
  openAiError,
  rewriteModelName,
  rewriteStatusEndpoints,
  formatPublicEndpoint,
  isLoopbackAddress,
  isLoopbackBindAddress,
  requestHostsAreLoopback,
  isContentType,
  isJsonContentType,
  DEFAULT_BUFFERED_RESPONSE_TIMEOUT_MS,
  DEFAULT_MAX_BUFFERED_BODY,
  DEFAULT_MAX_BUFFERED_RESPONSE,
} from './gateway-http.js';

/** Upstream is on loopback, so a long timeout only ever means the model is thinking. */
const UPSTREAM_TIMEOUT_MS = 0; // no timeout: generation can legitimately run for minutes
const DEFAULT_NON_GENERATIVE_BODY_TIMEOUT_MS = 30_000; // body intake only; inference remains unbounded
const MAX_NON_GENERATIVE_IN_FLIGHT = 8; // includes requests waiting on model loads and inference
const MULTIPART_MODEL_PEEK_BYTES = 16 * 1024;
const MULTIPART_MODEL_MAX_CHARS = 256;
// Usage is a small top-level object in OpenAI chat responses. Keep its independent
// inspection bounded when the response itself is too large to normalize.
const MAX_USAGE_METRICS_CHARS = 64 * 1024;
const MAX_EMBEDDING_RESPONSE_BYTES = 32 * 1024 * 1024;
const multipartModel = Symbol('multipartModel');
const multipartPrefix = Symbol('multipartPrefix');
const multipartEnded = Symbol('multipartEnded');
const nonGenerativePayload = Symbol('nonGenerativePayload');
const NOT_MULTIPART = Symbol('notMultipart');
const TRANSCRIPTION_REQUIRES_MULTIPART =
  'Audio transcription requires a multipart/form-data body beginning with its declared boundary.';

/**
 * Validate and serialize in the same context that parsed the body. Only strings cross the
 * worker boundary: cloning a many-property parsed object would block the receiving thread.
 * @param {string} body
 * @param {boolean} rank
 * @returns {{ model: string|null, error: string|null, fields: string|null }}
 */
function prepareNonGenerativeBody (body, rank) {
  let payload;
  try { payload = JSON.parse(body); } catch { payload = null; }
  const name = payload?.model;
  const model = typeof name === 'string' && name.trim() ? name.trim() : null;
  if (!model) return { model: null, error: null, fields: null };
  const error = payload && typeof payload === 'object' && !Array.isArray(payload)
    ? (rank ? rankingPayloadError(payload) : decisionPayloadError(payload))
    : 'the request body must be a JSON object';
  if (error) return { model, error, fields: null };
  try {
    // Omit the client's model once. The loaded id can then be prepended without parsing or
    // serializing a potentially large set of otherwise valid, unrecognized fields again.
    return { model, error: null, fields: JSON.stringify({ ...payload, model: undefined }) };
  } catch {
    return { model, error: 'the request body is nested too deeply', fields: null };
  }
}

if (!isMainThread && workerData?.flintGatewayValidation === true) {
  parentPort.postMessage(prepareNonGenerativeBody(workerData.body, workerData.rank));
}

function canonicalGatewayPath (urlPath) {
  return String(urlPath || '')
    .split(/[?#]/)[0]
    .replace(/\/{2,}/g, '/')
    .replace(/\/+$/, '')
    .toLowerCase();
}

const ENCODED_PATH_SEPARATOR = /%(?:2e|2f|5c)|\\/i;

/**
 * Which request paths this proxy forwards. Foundry's own listener also serves management
 * routes (SDK 2.5.0 answers `POST /shutdown` and `GET /models/load/{name}`, probed live), and
 * anything that can reach the bind address would otherwise reach them: stop the service, or
 * load a model past `loopbackOnlyAutoload`. Only OpenAI-compatible `/v1/**` routes and the
 * rewritten `/status` are forwarded. Encoded separators and dot segments are refused outright
 * so a path cannot be spelled to classify as one thing here and route as another upstream.
 *
 * @param {string} urlPath request target as received
 * @returns {{ status: number, message: string } | null} null when the path may be forwarded
 */
export function gatewayPathRefusal (urlPath) {
  const raw = String(urlPath || '').split(/[?#]/)[0];
  if (ENCODED_PATH_SEPARATOR.test(raw)) {
    return { status: 400, message: 'The request path contains an encoded or backslash separator.' };
  }
  const path = canonicalGatewayPath(urlPath);
  if (path.split('/').some(segment => segment === '.' || segment === '..')) {
    return { status: 400, message: 'The request path contains a dot segment.' };
  }
  if (path === '/status' || path.startsWith('/v1/')) return null;
  return { status: 404, message: 'This route is not served by Flint\'s local endpoint. Use the OpenAI-compatible /v1 routes.' };
}

/**
 * Classify OpenAI-compatible routes for metadata-only access logging.
 *
 * Treat `/models` as a path segment so `/v1/models` and `/v1/models/<id>` are
 * grouped together without matching unrelated names that merely contain it.
 */
export function classifyGatewayRoute (urlPath) {
  // Foundry's router collapses empty segments (`/v1/audio//transcriptions` routes), so the
  // classification must too, and it matches paths case-insensitively.
  const path = canonicalGatewayPath(urlPath);
  // Speech first: its multipart-only admission must apply to any path that mentions it.
  if (/(^|\/)audio\/transcriptions(\/|$)/.test(path)) return 'speech';
  if (path === '/v1/rank') return 'rank';
  if (path === '/v1/systemone') return 'decision';
  if (/(^|\/)chat\/completions(\/|$)/.test(path)) return 'chat';
  if (/(^|\/)embeddings(\/|$)/.test(path)) return 'embeddings';
  if (/(^|\/)models(\/|$)/.test(path)) return 'models';
  return 'other';
}

/**
 * Returns undefined while the leading field is incomplete, NOT_MULTIPART when the body does
 * not open with its declared boundary (or ends before the leading field is structurally
 * complete), null when the first part is not `model`, or the submitted model value once its
 * terminating boundary is available.
 */
function extractLeadingMultipartModel (body, boundary, ended = false) {
  const opening = `--${boundary}\r\n`;
  if (!body.startsWith(opening)) {
    return !ended && body.length < opening.length && opening.startsWith(body)
      ? undefined
      : NOT_MULTIPART;
  }
  const headersEnd = body.indexOf('\r\n\r\n', opening.length);
  if (headersEnd < 0) return ended ? NOT_MULTIPART : undefined;
  const headers = body.slice(opening.length, headersEnd);
  const isModelPart = /^content-disposition:[^\r\n]*\bname="model"(?:;|\r?$)/im.test(headers);
  const valueStart = headersEnd + 4;
  const delimiter = `\r\n--${boundary}`;
  const valueEnd = body.indexOf(delimiter, valueStart);
  if (valueEnd < 0) return ended ? NOT_MULTIPART : undefined;
  const delimiterSuffix = body.slice(valueEnd + delimiter.length, valueEnd + delimiter.length + 2);
  if (delimiterSuffix.length < 2) return ended ? NOT_MULTIPART : undefined;
  if (delimiterSuffix !== '\r\n' && delimiterSuffix !== '--') return NOT_MULTIPART;
  if (!isModelPart) return null;
  const value = body.slice(valueStart, valueEnd).trim();
  if (value.length > MULTIPART_MODEL_MAX_CHARS) return null;
  return value || null;
}

/**
 * @param {object} options
 * @param {number} options.publicPort        port clients connect to
 * @param {string} options.bindAddress       interface to listen on. On a loopback bind (a
 *        127.0.0.0/8 literal, `::1`, `localhost`) every request must carry only loopback Host
 *        values, otherwise it is refused with 421 before anything else runs; any other bind
 *        accepts every Host and is unauthenticated.
 * @param {number} options.upstreamPort      loopback port Foundry was started on
 * @param {(id: string) => Promise<{alias: string, variantId: string|null}|null>} options.resolve
 * @param {(alias: string, variantId: string|null, options?: { requireTask?: string, isWanted?: () => boolean }) => Promise<string|null|void>} options.load
 *        resolves to the variant id actually loaded, which the replay needs to name.
 *        `requireTask` and `isWanted` are passed only for routes whose native handler would
 *        load a model itself (rank, decision); `isWanted()` turns false once every client
 *        waiting on this load has gone.
 * @param {(req: object, res: object, body: string, model: object) => Promise<void>} [options.serveLocal]
 *        serves a local registration through the in-process SDK when Foundry's HTTP router
 *        cannot expose that registration
 * @param {(req: object, res: object, body: string, model: object) => Promise<void>} [options.serveLocalEmbeddings]
 *        serves embeddings for a local registration through the in-process SDK
 * @param {(alias: string, variantId: string|null) => Promise<string|null>} [options.getLoadedModel]
 *        returns the resident variant id without loading; used when remote autoload is disabled
 * @param {() => Promise<object[]>} [options.listLocalModels]
 *        returns cached local registrations to append to the native `/v1/models` listing
 * @param {(level: string, msg: string) => void} [options.log]
 * @param {(model: string, phase: 'start'|'end', booking?: unknown) => unknown} [options.onActivity]
 *        called around every request that names a model, so the owner can keep a model
 *        alive while it is being served and record when it was last used. The value returned
 *        for start is supplied to its matching end call; returning exactly `false` refuses the
 *        lease (the model is being unloaded), which rejects the request with 409 and books
 *        no matching end.
 * @param {(entry: object) => void} [options.onAccess]
 *        metadata-only access log (no bodies, no headers) after each request finishes
 * @param {() => (() => void)|null} [options.admitRequest]
 *        atomically admits a request and returns its completion callback; null rejects it
 * @param {string|(() => string)} [options.admissionDeniedMessage]
 * @param {boolean} [options.autoload]       default true
 * @param {boolean} [options.loopbackOnlyAutoload] default true: autoload needs a loopback remote
 *        address and a loopback Host name, so a page that rebinds a name to loopback cannot
 *        start a model on a bind that accepts any Host
 * @param {number} [options.maxBufferedBody]
 * @param {number} [options.maxBufferedResponse]
 * @param {number} [options.bufferedResponseTimeoutMs]
 * @param {number} [options.nonGenerativeBodyTimeoutMs]
 */
export function createGateway (options) {
  const {
    publicPort,
    bindAddress = '127.0.0.1',
    upstreamPort,
    resolve,
    load,
    serveLocal,
    serveLocalEmbeddings,
    getLoadedModel,
    listLocalModels = async () => [],
    log = () => {},
    onActivity = () => {},
    onAccess = () => {},
    admitRequest,
    admissionDeniedMessage,
    autoload = true,
    loopbackOnlyAutoload = true,
    maxBufferedBody = DEFAULT_MAX_BUFFERED_BODY,
    maxBufferedResponse = DEFAULT_MAX_BUFFERED_RESPONSE,
    bufferedResponseTimeoutMs = DEFAULT_BUFFERED_RESPONSE_TIMEOUT_MS,
    nonGenerativeBodyTimeoutMs = DEFAULT_NON_GENERATIVE_BODY_TIMEOUT_MS,
  } = options;
  if (typeof maxBufferedResponse !== 'number'
      || !Number.isFinite(maxBufferedResponse)
      || maxBufferedResponse < 0) {
    throw new RangeError('maxBufferedResponse must be a finite non-negative number.');
  }
  if (typeof maxBufferedBody !== 'number'
      || !Number.isFinite(maxBufferedBody)
      || maxBufferedBody < 0) {
    throw new RangeError('maxBufferedBody must be a finite non-negative number.');
  }
  if (typeof bufferedResponseTimeoutMs !== 'number'
      || !Number.isFinite(bufferedResponseTimeoutMs)
      || bufferedResponseTimeoutMs < 0) {
    throw new RangeError('bufferedResponseTimeoutMs must be a finite non-negative number.');
  }
  if (typeof nonGenerativeBodyTimeoutMs !== 'number'
      || !Number.isFinite(nonGenerativeBodyTimeoutMs)
      || nonGenerativeBodyTimeoutMs <= 0) {
    throw new RangeError('nonGenerativeBodyTimeoutMs must be a finite positive number.');
  }
  const bufferedBodyLimit = Math.floor(maxBufferedBody);
  const bufferedResponseLimit = Math.floor(maxBufferedResponse);
  const bufferedResponseTimeout = Math.floor(bufferedResponseTimeoutMs);
  const nonGenerativeBodyTimeout = Math.max(1, Math.floor(nonGenerativeBodyTimeoutMs));
  const loopbackBind = isLoopbackBindAddress(bindAddress);

  // Keep-alive to upstream: without it every request pays a fresh TCP handshake, and a
  // busy client can exhaust ephemeral ports with sockets stuck in TIME_WAIT.
  const agent = new http.Agent({ keepAlive: true, maxSockets: 64 });

  /** @type {Map<string, Promise<void>>} in-flight loads, keyed by alias+variant */
  const inflight = new Map();
  // A cold load is memory-bound, not CPU-bound: two at once can exhaust VRAM and fail both.
  // One at a time, queued.
  let loadChain = Promise.resolve();
  // One slow upload uses only one of eight request slots; worker validation and retained bodies
  // have separate bounds so requests waiting on inference cannot accumulate unbounded copies.
  let validationChain = Promise.resolve();
  let validationWorker = null;
  let nonGenerativeInFlight = 0;
  let nonGenerativeBufferedBytes = 0;
  const nonGenerativeReservationReleases = new WeakMap();

  let generation = 0; // bumped on stop, so a load resolving late cannot trigger a replay
  let boundPort = null; // actual port, which differs from publicPort when 0 was requested

  // Identifiers we have learned need rewriting before Foundry will route them, mapped to
  // the variant id that works. Keyed case-insensitively, like the registry, so the map is
  // bounded by the catalog: a key is only recorded after resolving against the cached-model
  // index, and every spelling of one name shares an entry.
  const rewrites = new Map();
  const rewriteKey = (name) => String(name).trim().toLowerCase();

  /**
   * Coalesce loads of one build and run them one at a time.
   *
   * `wanted` says whether this caller still needs the result. A load that waited in the queue
   * is skipped when no caller that joined it wants it any more, so a client that disconnected
   * while another model was loading does not cost a load of its own. `requireTask` is passed
   * to the owner's load hook for routes that only a model of one task can serve.
   *
   * @param {string} alias
   * @param {string|null|undefined} variantId
   * @param {{ requireTask?: string|null, wanted?: () => boolean }} [options]
   */
  function loadOnce (alias, variantId, { requireTask = null, wanted = () => true } = {}) {
    const key = `${alias}::${variantId ?? ''}::${requireTask ?? ''}`;
    const existing = inflight.get(key);
    if (existing) {
      existing.waiters.add(wanted);
      log('debug', `Gateway autoload joined: ${alias}`);
      return existing.promise;
    }

    const waiters = new Set([wanted]);
    const stillWanted = () => [...waiters].some((waiter) => {
      try {
        return waiter();
      } catch {
        return true;
      }
    });
    const run = loadChain.then(async () => {
      if (!stillWanted()) throw new Error('No client is waiting for this model any more.');
      log('info', `Gateway autoload: ${alias}${variantId ? ` (${variantId})` : ''}`);
      // `isWanted` lets the owner stop waiting on its own locks once every client is gone.
      return requireTask
        ? await load(alias, variantId, { requireTask, isWanted: stillWanted })
        : await load(alias, variantId);
    });
    // The chain must not break on failure, or every later load would reject immediately.
    loadChain = run.catch(() => {});
    const tracked = run.finally(() => {
      if (inflight.get(key)?.promise === tracked) inflight.delete(key);
    });
    inflight.set(key, { promise: tracked, waiters });
    log('debug', `Gateway autoload queued: ${alias}`);
    return tracked;
  }

  const server = http.createServer({ joinDuplicateHeaders: false }, (req, res) => {
    res.once('finish', () => {
      // The socket becomes idle after finish; shutdown's first idle sweep ran earlier.
      if (closePromise) setImmediate(() => server.closeIdleConnections?.());
    });
    handleRequest(req, res).catch(err => {
      if (res.destroyed || res.writableEnded) return;
      log('warn', `Gateway request error: ${err?.message ?? err}`);
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'application/json' });
        res.end(openAiError('Gateway failure contacting the local service.', 'server_error'));
      } else {
        res.destroy();
      }
    });
  });

  // A proxy that answers CONNECT or upgrades a connection becomes a tunnel to anywhere.
  // Foundry serves neither, so refusing is both correct and the safe default.
  server.on('connect', (_req, socket) => socket.destroy());
  server.on('upgrade', (_req, socket) => socket.destroy());

  /** A hook the owner supplied must never be able to take a request down with it. */
  function notifyActivity (model, phase, booking) {
    try {
      return onActivity(model, phase, booking);
    } catch (err) {
      log('warn', `Gateway activity hook failed: ${err?.message ?? err}`);
      return undefined;
    }
  }

  function notifyAccess (entry) {
    try {
      onAccess(entry);
    } catch (err) {
      log('warn', `Gateway access hook failed: ${err?.message ?? err}`);
    }
  }

  async function readNonGenerative (req, res, mayAutoload) {
    const gen = generation;
    if (nonGenerativeInFlight >= MAX_NON_GENERATIVE_IN_FLIGHT) {
      res.writeHead(503, { 'content-type': 'application/json', connection: 'close' });
      res.end(openAiError('Too many ranking and decision requests are in flight. Try again shortly.', 'server_error'));
      req.resume();
      return ABORTED;
    }

    nonGenerativeInFlight += 1;
    let reservedBytes = 0;
    let transferred = false;
    let released = false;
    const releaseReservation = () => {
      if (released) return;
      released = true;
      nonGenerativeInFlight -= 1;
      nonGenerativeBufferedBytes -= reservedBytes;
    };

    try {
      if (gen !== generation || res.destroyed || res.writableEnded) return ABORTED;
      const body = await maybeBufferBody(
        req,
        res,
        mayAutoload,
        nonGenerativeBodyTimeout,
        (bytes) => {
          if (nonGenerativeBufferedBytes + bytes > bufferedBodyLimit) return false;
          nonGenerativeBufferedBytes += bytes;
          reservedBytes += bytes;
          return true;
        },
      );
      if (body === ABORTED) return ABORTED;

      const previous = validationChain;
      let releaseValidation;
      validationChain = new Promise(resolve2 => { releaseValidation = resolve2; });
      try {
        try { log('debug', `Gateway validation queued: ${req.url}`); } catch { /* diagnostic only */ }
        await previous;
        if (gen !== generation || res.destroyed || res.writableEnded) return ABORTED;
        const prepared = body === null ? null : await prepareNonGenerative(req, res, body);
        if (prepared === ABORTED) return ABORTED;
        nonGenerativeReservationReleases.set(req, releaseReservation);
        transferred = true;
        return { body: body === null ? null : prepared?.fields ?? '', prepared };
      } finally {
        releaseValidation();
      }
    } finally {
      if (!transferred) releaseReservation();
    }
  }

  async function prepareNonGenerative (req, res, body) {
    const rank = classifyGatewayRoute(req.url) === 'rank';
    if (body.length <= STRUCTURED_MAX_JSON_CHARS) return prepareNonGenerativeBody(body, rank);
    const gen = generation;
    const abandoned = () => gen !== generation || res.destroyed || res.writableEnded;
    // No smaller route-specific body cap: large answer sets, whitespace, duplicate keys and
    // unknown fields may be valid. The validation chain bounds this to one worker per gateway.
    if (abandoned()) return ABORTED;
    const prepared = await new Promise((resolve2, reject) => {
      const worker = new Worker(new URL(import.meta.url), {
        workerData: { flintGatewayValidation: true, body, rank },
      });
      validationWorker = worker;
      let result;
      let failure;
      worker.once('message', value => { result = value; });
      worker.once('error', error => { failure = error; });
      worker.once('exit', () => {
        if (validationWorker === worker) validationWorker = null;
        if (failure) reject(failure);
        else if (result) resolve2(result);
        else reject(new Error('Gateway request validation did not complete.'));
      });
    });
    return abandoned() ? ABORTED : prepared;
  }

  async function handleRequest (req, res) {
    // A page can point a name it controls at loopback (DNS rebinding) and then read or drive
    // this endpoint as its own origin, so on a loopback bind the Host must name loopback. The
    // check is first: nothing is admitted, leased, looked up, loaded or forwarded for it.
    if (loopbackBind && !requestHostsAreLoopback(req.rawHeaders)) {
      res.writeHead(421, { 'content-type': 'application/json', connection: 'close' });
      res.end(openAiError('This endpoint is bound to the loopback interface and answers only requests addressed to localhost, a 127.0.0.0/8 address or [::1].', 'invalid_request_error'));
      req.resume();
      return;
    }
    const completeAdmission = admitRequest?.();
    if (admitRequest && !completeAdmission) {
      const denied = typeof admissionDeniedMessage === 'function'
        ? admissionDeniedMessage()
        : (admissionDeniedMessage || 'The local runtime is draining and is not accepting new work.');
      res.writeHead(503, { 'content-type': 'application/json' });
      res.end(openAiError(denied, 'server_error'));
      return;
    }
    try {
      return await handleAdmittedRequest(req, res);
    } finally {
      const releaseReservation = nonGenerativeReservationReleases.get(req);
      if (releaseReservation) {
        nonGenerativeReservationReleases.delete(req);
        releaseReservation();
      }
      completeAdmission?.();
    }
  }

  async function handleAdmittedRequest (req, res) {
    const startedAt = Date.now();
    const refusal = gatewayPathRefusal(req.url);
    if (refusal) {
      res.writeHead(refusal.status, { 'content-type': 'application/json', connection: 'close' });
      res.end(openAiError(refusal.message, 'invalid_request_error'));
      req.resume();
      return;
    }
    if (isNonGenerativePath(req.url)) {
      if (req.method !== 'POST') {
        // Another method would still be buffered and could admit a model load before Foundry
        // refused it.
        res.writeHead(405, { 'content-type': 'application/json', allow: 'POST', connection: 'close' });
        res.end(openAiError('Ranking and decision requests use POST.', 'invalid_request_error'));
        req.resume();
        return;
      }
      // Foundry routes these two paths case-sensitively (SDK 2.5.0 answers 404 to
      // /v1/SystemOne), so a spelling it would reject must not cost a model load first.
      const spelled = String(req.url).split(/[?#]/)[0].replace(/\/{2,}/g, '/').replace(/\/+$/, '');
      if (spelled !== '/v1/rank' && spelled !== '/v1/systemone') {
        res.writeHead(404, { 'content-type': 'application/json', connection: 'close' });
        res.end(openAiError('This route is not served by Flint\'s local endpoint. Use /v1/rank or /v1/systemone exactly.', 'invalid_request_error'));
        req.resume();
        return;
      }
    }
    const mayAutoload = autoload && autoloadAllowedFor(req);
    const nonGenerative = isNonGenerativePath(req.url);
    const preparation = nonGenerative ? await readNonGenerative(req, res, mayAutoload) : null;
    if (preparation === ABORTED) return;
    let buffered = nonGenerative ? preparation.body : await maybeBufferBody(req, res, mayAutoload);
    if (buffered === ABORTED) return;
    if (buffered !== null) {
      const normalized = normalizeChatRequestPenalties(req.url, buffered);
      if (normalized.error) {
        res.writeHead(400, { 'content-type': 'application/json', connection: 'close' });
        res.end(openAiError(normalized.error, 'invalid_request_error'));
        req.resume();
        return;
      }
      buffered = normalized.body;
    }

    let requested;
    if (nonGenerative) {
      const prepared = preparation.prepared;
      if (prepared === ABORTED || res.destroyed || res.writableEnded) return;
      req[nonGenerativePayload] = prepared;
      requested = prepared?.model ?? null;
      if (prepared?.error) {
        res.writeHead(400, { 'content-type': 'application/json', connection: 'close' });
        res.end(openAiError(`Invalid request: ${prepared.error}.`, 'invalid_request_error'));
        req.resume();
        return;
      }
    } else {
      requested = buffered === null ? req[multipartModel] ?? null : extractModelName(buffered);
    }
    if (nonGenerative && !requested) {
      // Ranking and typed decisions run for as long as the model needs, so the request must
      // name its model for the activity lease that keeps the pool from evicting it mid-run.
      res.writeHead(400, { 'content-type': 'application/json', connection: 'close' });
      res.end(openAiError(
        'Ranking and decision requests require a JSON body with a "model" field.',
        'invalid_request_error',
      ));
      req.resume();
      return;
    }

    // Populated only for chat completions, streamed or not, by parsing the response the
    // proxy is already decoding for SSE/JSON normalization — never a separate buffering pass.
    const metrics = { firstTokenAt: null, tokensIn: null, tokensOut: null };
    let activeModel = requested;
    let activeBooking;
    let booked = false;
    try {
      if (!requested) {
        return await route(req, res, buffered, requested, undefined, metrics, mayAutoload);
      }

      // Mark the model busy for the whole life of the request, not just the load. Gateway
      // traffic is proxied straight to Foundry, so the sidecar has no other way to tell a
      // model generating a long completion apart from one sitting idle — and unloading the
      // former would kill a live request.
      activeBooking = notifyActivity(requested, 'start');
      // An explicit `false` is the owner refusing the lease because that model is being
      // unloaded. Forwarding anyway would race the teardown, and the unleased request would
      // later decrement an in-flight count it never took.
      if (activeBooking === false) return respondUnloading(req, res, requested);
      booked = true;
      try {
        return await route(req, res, buffered, requested, (model) => {
          if (!model || model === activeModel) return true;
          const nextBooking = notifyActivity(model, 'start');
          // route stops before loading or replaying when this is refused. Nothing has been
          // sent to the client yet, so it gets the same 409 as a refused first booking.
          if (nextBooking === false) return false;
          if (booked) notifyActivity(activeModel, 'end', activeBooking);
          activeModel = model;
          activeBooking = nextBooking;
          booked = true;
          return true;
        }, metrics, mayAutoload);
      } finally {
        if (booked) notifyActivity(activeModel, 'end', activeBooking);
      }
    } finally {
      const completedAt = Date.now();
      const built = buildInferenceMetrics({
        startedAt,
        firstTokenAt: metrics.firstTokenAt,
        completedAt,
        tokensIn: metrics.tokensIn,
        tokensOut: metrics.tokensOut,
      });
      notifyAccess({
        ts: startedAt,
        type: 'gateway',
        method: req.method || null,
        routeClass: classifyGatewayRoute(req.url),
        modelAlias: requested,
        status: res.statusCode || null,
        source: 'gateway',
        ok: typeof res.statusCode === 'number' ? res.statusCode < 400 : null,
        durationMs: built.durationMs,
        ttftMs: built.ttftMs,
        promptTokensPerSecond: built.promptTokensPerSecond,
        decodeTokensPerSecond: built.decodeTokensPerSecond,
        tokensIn: built.tokensIn,
        tokensOut: built.tokensOut,
      });
    }
  }

  /** The owner refused a lease because the model is being unloaded. */
  function respondUnloading (req, res, model) {
    res.writeHead(409, { 'content-type': 'application/json', connection: 'close' });
    res.end(openAiError(
      `Model ${model} is unavailable because an unload or deletion is in progress.`,
      'server_error',
    ));
    req.resume();
  }

  /** A transcription request that must not reach Foundry. Nothing was leased or forwarded. */
  function refuseTranscription (req, res, status) {
    res.writeHead(status, { 'content-type': 'application/json', connection: 'close' });
    res.end(openAiError(TRANSCRIPTION_REQUIRES_MULTIPART, 'invalid_request_error'));
    req.resume();
    return ABORTED;
  }

  /**
   * Foundry 2.5.0's ranking and decision routes load a cached model by name themselves
   * (probed live: an alias that was not resident answered 200 after a 2.9 s load). That load
   * happens outside Flint's pool, so the max-resident cap, idle eviction, the Monitor and
   * `loopbackOnlyAutoload` would all be bypassed. These are slow one-shot calls rather than a
   * hot path, so Flint settles everything first and forwards only when it is certain:
   *
   * - a payload the route's validator rejects never costs a model load (400);
   * - a name the cached-model registry does not know, or cannot look up, is answered here
   *   (404 or 503) and never forwarded, so Foundry cannot load it on its own;
   * - a local registration is answered 501, because no ranking or decision task is registrable;
   * - a resident model is forwarded under its exact variant id; a cached one is loaded through
   *   the owner's load hook only when this client may autoload (400 otherwise), the hook is
   *   told the task the route needs so a model of another task is refused before it can evict
   *   anything, and the owner must confirm the loaded variant id before anything is forwarded;
   * - the forwarded body is the validated parse re-serialised with the variant id, so a body
   *   that repeats a key cannot be read differently by Flint and by Foundry;
   * - a client that disconnected, or a gateway that stopped, while waiting starts no load and
   *   forwards nothing.
   *
   * @param {any} req
   * @param {any} res
   * @param {string} requested the model name the client sent
   * @param {(model: string) => boolean} setActivityModel
   * @param {boolean} mayAutoload
   * @returns {Promise<{ body: any, model: string } | typeof SENT>} what to forward, or SENT when answered
   */
  async function settleNonGenerativeResidency (req, res, requested, setActivityModel, mayAutoload) {
    const gen = generation;
    const abandoned = () => gen !== generation || res.writableEnded || res.destroyed;
    const refuse = (status, message, type) => {
      res.writeHead(status, { 'content-type': 'application/json', connection: 'close' });
      res.end(openAiError(message, type));
      req.resume();
      return SENT;
    };

    if (abandoned()) return SENT;
    let lookupFailed = false;
    let target = null;
    try {
      target = await resolve(requested, () => { lookupFailed = true; });
    } catch (err) {
      lookupFailed = true;
      log('warn', `Gateway could not look up ${requested}: ${err?.message ?? err}`);
    }
    if (abandoned()) return SENT;
    if (lookupFailed) return refuse(503, `Model '${requested}' could not be looked up. Try again shortly.`, 'server_error');
    if (!target) {
      return refuse(
        404,
        `Model '${requested}' is not downloaded. Download it in Flint first; a request never starts a download.`,
        'invalid_request_error',
      );
    }
    if (target.local === true) {
      return refuse(501, 'Ranking and decision requests are not supported for locally registered models.', 'server_error');
    }

    let loadedId = null;
    if (typeof getLoadedModel === 'function') {
      try {
        loadedId = await getLoadedModel(target.alias, target.variantId) ?? null;
      } catch (err) {
        log('warn', `Gateway could not verify residency of ${target.alias}: ${err?.message ?? err}`);
      }
    }
    if (abandoned()) return SENT;
    if (!loadedId) {
      if (!mayAutoload) {
        return refuse(
          400,
          `Model '${requested}' must be loaded before inference. Automatic loading is not available for this request.`,
          'invalid_request_error',
        );
      }
      if (target.variantId && !setActivityModel(target.variantId)) {
        respondUnloading(req, res, target.variantId);
        return SENT;
      }
      try {
        loadedId = await loadOnce(target.alias, target.variantId, {
          requireTask: nonGenerativeTask(req.url),
          wanted: () => !abandoned(),
        });
      } catch (err) {
        if (abandoned()) return SENT;
        // The owner refused the build before loading it: this route cannot be served by a
        // model of another task, which is the caller's mistake, not an outage.
        if (err?.code === 'MODEL_TASK_MISMATCH') {
          return refuse(400, `Model '${requested}' cannot serve this request: ${err.message}`, 'invalid_request_error');
        }
        log('warn', `Gateway could not load ${target.alias} for ${classifyGatewayRoute(req.url)}: ${err?.message ?? err}`);
        return refuse(503, `Model '${requested}' could not be loaded.`, 'server_error');
      }
      if (abandoned()) return SENT;
    }
    if (typeof loadedId !== 'string' || !loadedId) {
      return refuse(503, `Model '${requested}' could not be confirmed as loaded.`, 'server_error');
    }
    if (!setActivityModel(loadedId)) {
      respondUnloading(req, res, loadedId);
      return SENT;
    }
    const forwardBody = serializeNonGenerative(req[nonGenerativePayload].fields, loadedId);
    return { body: forwardBody, model: loadedId };
  }

  /** The validated canonical fields with exactly one model key, without another parse. */
  function serializeNonGenerative (fields, model) {
    return `{"model":${JSON.stringify(model)},${fields.slice(1)}`;
  }

  /**
   * @param {(model: string) => boolean} [setActivityModel] moves the request's lease to
   *        `model`; false means the owner refused it, and the request must not load or replay.
   * @param {{firstTokenAt: number|null, tokensIn: number|null, tokensOut: number|null}} [metrics]
   *        mutable response metrics accumulator, populated while decoding chat responses.
   */
  async function route (
    req,
    res,
    buffered,
    requested,
    setActivityModel = () => true,
    metrics,
    mayAutoload = false,
  ) {

    // An identifier that needed rewriting once needs it on every later request, and the
    // upstream rejection that teaches us costs a round trip each time. Reuse it, and let
    // the not-loaded path below correct the entry if it has gone stale.
    let outgoing = buffered;
    const known = requested ? rewrites.get(rewriteKey(requested)) : null;
    if (known && !isNonGenerativePath(req.url)) {
      outgoing = rewriteModelName(buffered, known) ?? buffered;
      if (!setActivityModel(known)) return respondUnloading(req, res, known);
    }

    // Upstream's rejection must name the model we sent, which is the rewritten id when a
    // rewrite was applied, not the client's own wording.
    let sentModel = known ?? requested;
    if (requested && buffered !== null && isNonGenerativePath(req.url)) {
      const settled = await settleNonGenerativeResidency(
        req, res, requested, setActivityModel, mayAutoload,
      );
      if (settled === SENT) return;
      outgoing = settled.body;
      sentModel = settled.model;
    }
    const localFallbackMayBeNeeded = isChatCompletionPath(req.url) || isEmbeddingsPath(req.url);
    let encodeEmbeddings = false;
    if (isEmbeddingsPath(req.url) && buffered !== null) {
      try {
        encodeEmbeddings = JSON.parse(buffered)?.encoding_format === 'base64';
      } catch {
        // The native route remains responsible for reporting invalid JSON requests.
      }
    }
    const attempt = await forward(req, res, outgoing, {
      captureNotLoaded: mayAutoload || localFallbackMayBeNeeded,
      sentModel,
      metrics,
      encodeEmbeddings,
    });
    if (attempt === SENT) return;

    // Only reached when upstream rejected the model we named as not loaded or not found, and
    // the body was buffered, so replaying it is safe. The registry indexes cached models
    // only, so a name it does not know is handed back as upstream answered it: a stray
    // identifier must never start a download.
    const target = requested ? await resolve(requested) : null;
    if (!target) {
      // Nothing to load: hand back what upstream said rather than inventing an error.
      return respondBuffered(res, attempt.status, attempt.headers, attempt.body);
    }
    if (!mayAutoload && target.local !== true) {
      return respondBuffered(res, attempt.status, attempt.headers, attempt.body);
    }
    // Only chat and embeddings have a local-registration handler. Any other route (for
    // example /v1/responses, whose body has no `messages`) gets the native answer.
    if (target.local === true && !localFallbackMayBeNeeded) {
      return respondBuffered(res, attempt.status, attempt.headers, attempt.body);
    }
    // `requested` can be a versionless variant id that aliases a resident model even when
    // the catalog resolves it to a different version. Move the activity lease to the exact
    // resolved id before loading so the switch does not mistake this request for work against
    // the build it is replacing.
    if (target.variantId && !setActivityModel(target.variantId)) {
      return respondUnloading(req, res, target.variantId);
    }

    const gen = generation;
    const clientWaiting = () => gen === generation && !res.writableEnded && !res.destroyed;
    // A ranking or decision replay repeats every guard of the first forward: the task the
    // route needs, a residency confirmation from the owner, and the re-serialised body.
    const nonGenerativeTaskName = isNonGenerativePath(req.url) ? nonGenerativeTask(req.url) : null;
    let loadedId = null;
    if (target.local === true && !mayAutoload) {
      loadedId = await getLoadedModel?.(target.alias, target.variantId) ?? null;
      if (!loadedId) {
        return respondBuffered(res, attempt.status, attempt.headers, attempt.body);
      }
    } else {
      try {
        loadedId = await loadOnce(
          target.alias,
          target.variantId,
          nonGenerativeTaskName
            ? { requireTask: nonGenerativeTaskName, wanted: clientWaiting }
            : { wanted: clientWaiting },
        );
      } catch (err) {
        log('warn', `Gateway autoload failed for ${target.alias}: ${err?.message ?? err}`);
        return respondBuffered(res, attempt.status, attempt.headers, attempt.body);
      }
    }
    if (gen !== generation || res.writableEnded || res.destroyed) return;
    if (nonGenerativeTaskName && (typeof loadedId !== 'string' || !loadedId)) {
      return respondBuffered(res, attempt.status, attempt.headers, attempt.body);
    }

    if (target.local === true) {
      const canonical = typeof loadedId === 'string' && loadedId ? loadedId : target.variantId;
      if (canonical && !setActivityModel(canonical)) {
        return respondUnloading(req, res, canonical);
      }
      const localHandler = isEmbeddingsPath(req.url) ? serveLocalEmbeddings : serveLocal;
      if (typeof localHandler !== 'function') {
        res.writeHead(501, { 'content-type': 'application/json' });
        res.end(openAiError('Local model inference is unavailable through this gateway.', 'server_error'));
        return;
      }
      if (buffered === null) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(openAiError('A buffered JSON request is required for local model inference.', 'invalid_request_error'));
        return;
      }
      await localHandler(req, res, buffered, {
        ...target,
        variantId: canonical ?? target.variantId,
      });
      return;
    }

    // Name the variant that was actually loaded. Foundry routes only that exact id and
    // answers 404 to the alias even when the model is resident, so replaying the client's
    // own wording would reproduce the very error the load was meant to resolve.
    let replayBody = nonGenerativeTaskName ? outgoing : buffered;
    const canonical = typeof loadedId === 'string' && loadedId ? loadedId : target.variantId;
    if (canonical && canonical !== target.variantId && !setActivityModel(canonical)) {
      return respondUnloading(req, res, canonical);
    }
    if (canonical) {
      const rewritten = nonGenerativeTaskName
        ? serializeNonGenerative(req[nonGenerativePayload].fields, canonical)
        : rewriteModelName(replayBody, canonical);
      if (rewritten !== null) {
        replayBody = rewritten;
        rewrites.set(rewriteKey(requested), canonical);
        log('info', `Gateway routing ${requested} → ${canonical}`);
      }
    }

    // captureNotLoaded: false — the retry already happened, so a second rejection is the
    // real answer and belongs to the client rather than being swallowed again.
    const second = await forward(req, res, replayBody, {
      captureNotLoaded: false, metrics, encodeEmbeddings,
    });
    if (second !== SENT) {
      respondBuffered(res, attempt.status, attempt.headers, attempt.body);
    }
  }

  /**
   * Read bounded JSON chat, embeddings, ranking and decision bodies. The first two feed the
   * local SDK fallback; the last two must name their model so the request can hold an activity
   * lease. Other JSON requests are buffered only when this caller may autoload and replay them.
   * @param {(bytes: number) => boolean} [reserveChunk]
   * @returns {Promise<string|null|typeof ABORTED>}
   */
  function maybeBufferBody (req, res, mayAutoload, bodyTimeoutMs = 0, reserveChunk) {
    const contentType = Array.isArray(req.headers['content-type'])
      ? req.headers['content-type'][0]
      : req.headers['content-type'];
    if (classifyGatewayRoute(req.url) === 'speech') {
      // Foundry's transcription route ignores Content-Type and reads any JSON body's
      // `filename` as a path on this machine. Only a body that opens with its multipart
      // boundary (never valid JSON) may reach it, and nothing else is buffered or loaded.
      if (!isContentType(contentType, 'multipart/form-data')) {
        return Promise.resolve(refuseTranscription(req, res, 415));
      }
      return peekMultipartModel(req).then(model => {
        if (model === ABORTED) return ABORTED;
        if (model === NOT_MULTIPART) return refuseTranscription(req, res, 400);
        req[multipartModel] = model;
        return null;
      });
    }

    const declared = Number(req.headers['content-length']);
    const bufferableJson = shouldBufferBody({
      method: req.method,
      contentType: req.headers['content-type'],
      contentLength: Number.isFinite(declared) ? declared : null,
      maxBytes: bufferedBodyLimit,
    });
    const isChatJson = isChatCompletionPath(req.url) && shouldBufferBody({
      method: req.method,
      contentType: req.headers['content-type'],
      contentLength: null,
      maxBytes: bufferedBodyLimit,
    });
    const isEmbeddingsJson = isEmbeddingsPath(req.url) && shouldBufferBody({
      method: req.method,
      contentType: req.headers['content-type'],
      contentLength: null,
      maxBytes: bufferedBodyLimit,
    });
    const isNonGenerativeJson = isNonGenerativePath(req.url) && shouldBufferBody({
      method: req.method,
      contentType: req.headers['content-type'],
      contentLength: null,
      maxBytes: bufferedBodyLimit,
    });
    const isResponsesJson = isResponsesPath(req.url) && shouldBufferBody({
      method: req.method,
      contentType: req.headers['content-type'],
      contentLength: null,
      maxBytes: bufferedBodyLimit,
    });
    // A body that is not buffered cannot name its model, so it would reach Foundry without an
    // activity lease and idle eviction could unload the model underneath it.
    if (
      (isChatJson || isEmbeddingsJson || isNonGenerativeJson || isResponsesJson)
      && Number.isFinite(declared) && declared > bufferedBodyLimit
    ) {
      res.writeHead(413, { 'content-type': 'application/json', connection: 'close' });
      res.end(openAiError('Request body too large.', 'invalid_request_error'));
      req.resume();
      return Promise.resolve(ABORTED);
    }
    const wanted = bufferableJson
      && (isChatJson || isEmbeddingsJson || isNonGenerativeJson || isResponsesPath(req.url) || mayAutoload);
    if (!wanted) return Promise.resolve(null);

    return new Promise(resolve2 => {
      const chunks = [];
      let size = 0;
      let done = false;
      let timer = null;
      const finish = value => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        resolve2(value);
      };

      req.on('data', chunk => {
        if (done) return;
        size += chunk.length;
        if (size > bufferedBodyLimit) {
          // Undeclared oversize. The stream is already partly consumed, so it can no
          // longer be forwarded faithfully; refusing is the only honest answer.
          //
          // The response must go out before the socket dies, so the connection is closed
          // by the `connection: close` header rather than by destroying the request — a
          // destroy here would take the 413 down with it.
          if (!res.headersSent) {
            res.writeHead(413, { 'content-type': 'application/json', connection: 'close' });
            res.end(openAiError('Request body too large.', 'invalid_request_error'));
          }

          req.resume(); // drain rather than stall; the close header bounds how much arrives
          finish(ABORTED);
          return;
        }
        if (reserveChunk && !reserveChunk(chunk.length)) {
          if (!res.headersSent) {
            res.writeHead(503, { 'content-type': 'application/json', connection: 'close' });
            res.end(openAiError(
              'Too much ranking and decision request data is already in flight. Try again shortly.',
              'server_error',
            ));
          }
          req.resume();
          finish(ABORTED);
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => finish(Buffer.concat(chunks).toString('utf8')));
      req.on('error', () => finish(ABORTED));
      req.on('aborted', () => finish(ABORTED));
      if (bodyTimeoutMs > 0) {
        timer = setTimeout(() => {
          finish(timeoutBodyReception(req, res));
        }, bodyTimeoutMs);
      }
    });
  }

  function timeoutBodyReception (req, res) {
    if (!res.destroyed && !res.writableEnded && !res.headersSent) {
      res.writeHead(408, { 'content-type': 'application/json', connection: 'close' });
      res.end(openAiError('Request body timed out.', 'invalid_request_error'));
    }
    req.pause();
    return ABORTED;
  }

  function normalizeChatRequestPenalties (url, body) {
    if (!isChatCompletionPath(url) || typeof body !== 'string') return { body, error: null };
    try {
      const parsed = JSON.parse(body);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { body, error: null };
      let changed = false;
      if (Object.prototype.hasOwnProperty.call(parsed, 'frequency_penalty')) {
        const frequencyPenaltyError = unsupportedFrequencyPenaltyMessage(parsed.frequency_penalty);
        if (frequencyPenaltyError) return { body, error: frequencyPenaltyError };
        delete parsed.frequency_penalty;
        changed = true;
      }
      if (parsed.presence_penalty === 0) {
        delete parsed.presence_penalty;
        changed = true;
      }
      return { body: changed ? JSON.stringify(parsed) : body, error: null };
    } catch {
      return { body, error: null };
    }
  }

  /**
   * Peek only the leading multipart field so we can lease known speech work without buffering
   * or replaying the audio upload. Flint's own probe writes `model` first; requests whose first
   * part is anything else remain opaque pass-through traffic. A missing boundary or a body
   * that does not open with it resolves to NOT_MULTIPART and is never forwarded.
   */
  function peekMultipartModel (req) {
    const contentType = Array.isArray(req.headers['content-type'])
      ? req.headers['content-type'][0]
      : req.headers['content-type'];
    const boundaryMatch = typeof contentType === 'string'
      ? /(?:^|;)\s*boundary\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(contentType)
      : null;
    const boundary = boundaryMatch?.[1] || boundaryMatch?.[2];
    if (!boundary) return Promise.resolve(NOT_MULTIPART);

    return new Promise(resolve2 => {
      const chunks = [];
      let size = 0;
      let settled = false;
      const finish = model => {
        if (settled) return;
        settled = true;
        req.off('data', onData);
        req.off('error', onAbort);
        req.off('aborted', onAbort);
        req.off('end', onEnd);
        req.pause();
        req[multipartPrefix] = Buffer.concat(chunks);
        resolve2(model);
      };
      const onEnd = () => {
        req[multipartEnded] = true;
        const body = Buffer.concat(chunks).toString('latin1');
        finish(extractLeadingMultipartModel(body, boundary, true));
      };
      const onAbort = () => finish(ABORTED);
      const onData = chunk => {
        req.pause();
        chunks.push(chunk);
        size += chunk.length;
        const model = extractLeadingMultipartModel(
          Buffer.concat(chunks).toString('latin1'),
          boundary,
        );
        if (model !== undefined || size >= MULTIPART_MODEL_PEEK_BYTES) {
          finish(model === undefined ? NOT_MULTIPART : model);
          return;
        }
        req.resume();
      };
      req.on('data', onData);
      req.once('error', onAbort);
      req.once('aborted', onAbort);
      req.once('end', onEnd);
      req.resume();
    });
  }

  /**
   * Autoload is a remotely triggerable memory allocation, so keep it to local callers. A
   * loopback remote address is not enough on its own: a page that rebinds its own name to
   * loopback connects from loopback too, so the Host must name loopback as well.
   */
  function autoloadAllowedFor (req) {
    if (!loopbackOnlyAutoload) return true;
    return isLoopbackAddress(req.socket?.remoteAddress) && requestHostsAreLoopback(req.rawHeaders);
  }

  /**
   * Send one request upstream.
   *
   * `captureNotLoaded` decides who owns a not-loaded rejection. On the first attempt we
   * hold it back, because the client must not see an error we are about to fix. On the
   * replay we let it through: the load already happened, so a second rejection is the
   * genuine outcome. There is no third attempt — one load is either enough or it is not.
   *
   * Returns SENT when the client response has already been written; otherwise a
   * `{ status, headers, body }` record the caller may replay after loading.
   */
  function forward (req, res, buffered, {
    captureNotLoaded, sentModel = null, metrics = null, encodeEmbeddings = false,
  }) {
    return new Promise(resolve2 => {
      // A client that is already gone gets no upstream request: `close` fired before the
      // listener below exists, so nothing else would ever cancel it.
      if (res.destroyed || res.writableEnded) {
        resolve2(SENT);
        return;
      }
      const headers = stripHopByHopHeaders(req.headers);
      // Upstream is addressed by us, never derived from the client's Host header — that
      // would let a request choose its own destination.
      headers.host = `127.0.0.1:${upstreamPort}`;
      headers['accept-encoding'] = 'identity';
      if (buffered !== null) headers['content-length'] = String(Buffer.byteLength(buffered));

      const upstream = http.request({
        host: '127.0.0.1',
        port: upstreamPort,
        method: req.method,
        path: req.url,
        headers,
        agent,
        timeout: UPSTREAM_TIMEOUT_MS || undefined,
      });

      const keepNonGenerativeWork = isNonGenerativePath(req.url);
      let clientGone = false;
      let responseStream = null;
      const onClientClose = () => {
        if (res.writableEnded) return;
        if (keepNonGenerativeWork) {
          // A disconnected client cannot cancel native one-shot inference. Keep draining
          // its response so the activity lease remains held until the exchange settles.
          clientGone = true;
          responseStream?.unpipe(res);
          responseStream?.resume();
          return;
        }
        // The client gave up; generation upstream would otherwise keep burning compute.
        if (!upstream.destroyed) upstream.destroy();
      };
      res.on('close', onClientClose);

      upstream.on('error', err => {
        res.off('close', onClientClose);
        if (res.headersSent || res.writableEnded) {
          res.destroy();
        } else {
          res.writeHead(503, { 'content-type': 'application/json' });
          res.end(openAiError(
            `Local service unavailable: ${err?.message ?? err}`, 'server_error'
          ));
        }
        resolve2(SENT);
      });

      upstream.on('response', upRes => {
        responseStream = upRes;
        const status = upRes.statusCode ?? 502;
        const outHeaders = stripHopByHopHeaders(upRes.headers);

        // Two cases need the whole body before anything reaches the client: a possible
        // retry (the client must never see the error we intend to paper over) and /status
        // (whose contents we rewrite). Everything else streams, which keeps SSE tokens
        // flowing as they are produced.
        // 400 is a known variant that is not resident; 404 is a name the router does not
        // route (alias, versionless id, other casing). Both are tiny JSON bodies, and only a
        // rejection that names the model we sent is acted on below.
        const mayRetry = captureNotLoaded && buffered !== null && (status === 400 || status === 404);
        const isStatus = isStatusPath(req.url);
        const isModelList = req.method === 'GET'
          && canonicalGatewayPath(req.url) === '/v1/models';

        const isChatJson = isChatCompletionPath(req.url) && isJsonContentType(upRes.headers['content-type']);
        const isChatStream = isChatCompletionPath(req.url) && isEventStream(upRes.headers['content-type']);
        const base64EmbeddingSuccess = encodeEmbeddings && req.method === 'POST'
          && status >= 200 && status < 300;
        const convertEmbeddings = base64EmbeddingSuccess
          && isJsonContentType(upRes.headers['content-type']);
        if (base64EmbeddingSuccess && !convertEmbeddings) {
          upRes.destroy();
          res.off('close', onClientClose);
          respondBuffered(
            res,
            502,
            { 'content-type': 'application/json' },
            openAiError('Upstream embedding response was not JSON.', 'server_error'),
          );
          resolve2(SENT);
          return;
        }
        if (!mayRetry && !isStatus && !isChatJson && !isModelList && !convertEmbeddings) {
          if (isChatStream) {
            delete outHeaders['content-length'];
            delete outHeaders['Content-Length'];
          }
          res.writeHead(status, outHeaders);
          if (keepNonGenerativeWork) {
            let completed = false;
            const done = () => {
              if (completed) return;
              completed = true;
              res.off('close', onClientClose);
              resolve2(SENT);
            };
            upRes.once('end', done);
            upRes.once('close', done);
            upRes.once('error', () => {
              if (!clientGone && !res.destroyed) res.destroy();
              done();
            });
            if (clientGone) upRes.resume();
            else upRes.pipe(res);
            return;
          }
          // Resolve only when the pipeline finishes, not when it is registered. The caller
          // brackets the activity lease around this promise, so resolving early reports the
          // model idle while it is still streaming tokens — long enough for the eviction
          // sweep to unload it mid-generation.
          const done = () => {
            res.off('close', onClientClose);
            resolve2(SENT);
          };
          if (isChatStream) pipeline(upRes, normalizeChatStream(metrics), res, done);
          else pipeline(upRes, res, done);
          return;
        }

        if (isChatJson && !mayRetry) {
          delete outHeaders['content-length'];
          delete outHeaders['Content-Length'];
          res.writeHead(status, outHeaders);
          pipeline(upRes, normalizeChatJsonStream(bufferedResponseLimit, metrics), res, () => {
            res.off('close', onClientClose);
            resolve2(SENT);
          });
          return;
        }

        const chunks = [];
        let size = 0;
        let settled = false;
        let captureTimer = null;
        const captureDeadline = Date.now() + bufferedResponseTimeout;
        const finish = callback => {
          if (settled) return;
          settled = true;
          if (captureTimer) clearTimeout(captureTimer);
          res.off('close', onClientClose);
          callback();
        };
        const failBufferedResponse = () => finish(() => {
          upRes.destroy();
          respondBuffered(
            res,
            502,
            { 'content-type': 'application/json' },
            openAiError(
              convertEmbeddings
                ? 'Upstream embedding response exceeded the gateway limit.'
                : 'Upstream control response exceeded the gateway limit.',
              'server_error',
            ),
          );
          resolve2(SENT);
        });
        const failBufferedResponseTimeout = () => finish(() => {
          upRes.destroy();
          respondBuffered(
            res,
            502,
            { 'content-type': 'application/json' },
            openAiError('Upstream control response timed out.', 'server_error'),
          );
          resolve2(SENT);
        });
        if (!convertEmbeddings) {
          captureTimer = setTimeout(failBufferedResponseTimeout, bufferedResponseTimeout);
        }
        const responseLimit = convertEmbeddings
          ? MAX_EMBEDDING_RESPONSE_BYTES
          : bufferedResponseLimit;
        const declaredLength = Number(upRes.headers['content-length']);
        const bodyAllowed = req.method !== 'HEAD'
          && status !== 204
          && status !== 304
          && (status < 100 || status >= 200);
        if (bodyAllowed
            && Number.isFinite(declaredLength)
            && declaredLength > responseLimit) {
          failBufferedResponse();
          return;
        }
        upRes.on('data', c => {
          size += c.length;
          if (size > responseLimit) {
            failBufferedResponse();
            return;
          }
          chunks.push(c);
        });
        upRes.on('error', () => finish(() => {
          respondBuffered(
            res,
            502,
            { 'content-type': 'application/json' },
            openAiError('Upstream response failed.', 'server_error'),
          );
          resolve2(SENT);
        }));
        upRes.on('end', () => finish(() => {
          const body = Buffer.concat(chunks).toString('utf8');

          if (mayRetry && rejectionNames(modelRejection(status, body), sentModel)) {
            resolve2({ status, headers: outHeaders, body });
            return;
          }

          if (convertEmbeddings) {
            try {
              respondBuffered(res, status, outHeaders, encodeEmbeddingResponse(body));
            } catch (error) {
              log('warn', `Could not encode upstream embeddings: ${error?.message ?? error}`);
              respondBuffered(
                res,
                502,
                { 'content-type': 'application/json' },
                openAiError('Upstream embedding response was invalid.', 'server_error'),
              );
            }
            resolve2(SENT);
            return;
          }

          if (isModelList && status >= 200 && status < 300) {
            void (async () => {
              let finalBody = body;
              let parsed;
              try {
                parsed = JSON.parse(body);
              } catch {
                parsed = null;
              }
              if (parsed && typeof parsed === 'object' && Array.isArray(parsed.data)) {
                const remaining = captureDeadline - Date.now();
                if (remaining <= 0) throw new Error('Local model listing timed out.');
                let mergeTimer;
                const localModels = await Promise.race([
                  Promise.resolve().then(listLocalModels),
                  new Promise((_, reject) => {
                    mergeTimer = setTimeout(() => reject(new Error('Local model listing timed out.')), remaining);
                  }),
                ]).finally(() => clearTimeout(mergeTimer));
                if (!Array.isArray(localModels)) {
                  throw new TypeError('Local model listing did not return an array.');
                }
                const seen = new Set(parsed.data
                  .map((entry) => typeof entry?.id === 'string' ? entry.id.toLowerCase() : '')
                  .filter(Boolean));
                const additions = localModels.filter((entry) =>
                  entry && typeof entry.id === 'string'
                  && entry.id.trim()
                  && !seen.has(entry.id.toLowerCase()),
                );
                if (additions.length) {
                  finalBody = JSON.stringify({ ...parsed, data: [...parsed.data, ...additions] });
                }
              }
              if (Buffer.byteLength(finalBody) > bufferedResponseLimit) {
                throw new Error('Merged model listing exceeded the gateway response limit.');
              }
              respondBuffered(res, status, outHeaders, finalBody);
              resolve2(SENT);
            })().catch((error) => {
              log('warn', `Could not merge local models into the gateway listing: ${error?.message ?? error}`);
              respondBuffered(
                res,
                502,
                { 'content-type': 'application/json' },
                openAiError('Could not build the local model listing.', 'server_error'),
              );
              resolve2(SENT);
            });
            return;
          }

          const finalBody = isStatus
            ? rewriteStatusEndpoints(body, formatPublicEndpoint(bindAddress, boundPort ?? publicPort))
            : body;
          respondBuffered(res, status, outHeaders, finalBody);
          resolve2(SENT);
        }));
      });

      if (buffered !== null) {
        upstream.end(buffered);
      } else if (req[multipartPrefix]) {
        upstream.write(req[multipartPrefix]);
        if (req[multipartEnded]) upstream.end();
        else pipeline(req, upstream, () => {});
      } else {
        pipeline(req, upstream, () => {});
      }
    });
  }

  function isChatCompletionPath (url) {
    return canonicalGatewayPath(url) === '/v1/chat/completions';
  }

  function isEmbeddingsPath (url) {
    return canonicalGatewayPath(url) === '/v1/embeddings';
  }

  /**
   * `POST /v1/responses` is forwarded to Foundry unchanged. Its body is read so the request
   * names its model and holds an activity lease, which keeps idle eviction from unloading the
   * model mid-response even for a caller that may not autoload.
   */
  function isResponsesPath (url) {
    return canonicalGatewayPath(url) === '/v1/responses';
  }

  /** `POST /v1/rank` and `POST /v1/systemone`: non-generative sessions Foundry added in SDK 2.5.0. */
  function isNonGenerativePath (url) {
    const route = canonicalGatewayPath(url);
    return route === '/v1/rank' || route === '/v1/systemone';
  }

  /** The catalog task a ranking or decision route needs, or null for any other route. */
  function nonGenerativeTask (url) {
    const route = classifyGatewayRoute(url);
    if (route === 'rank') return 'ranking';
    return route === 'decision' ? 'decision' : null;
  }

  function isEventStream (contentType) {
    return String(contentType || '').split(';')[0].trim().toLowerCase() === 'text/event-stream';
  }

  function normalizeChatJsonStream (normalizationLimit, metrics) {
    let chunks = [];
    let size = 0;
    let passthrough = normalizationLimit === 0;
    let inspectUsage = passthrough ? createChatUsageInspector(metrics) : null;
    return new Transform({
      transform (chunk, _encoding, callback) {
        if (passthrough) {
          inspectUsage(chunk);
          callback(null, chunk);
          return;
        }
        size += chunk.length;
        chunks.push(chunk);
        if (size > normalizationLimit) {
          passthrough = true;
          inspectUsage = createChatUsageInspector(metrics);
          const buffered = Buffer.concat(chunks);
          inspectUsage(buffered);
          callback(null, buffered);
          chunks = [];
          return;
        }
        callback();
      },
      flush (callback) {
        if (passthrough) {
          inspectUsage.end();
          callback();
          return;
        }
        const body = Buffer.concat(chunks).toString('utf8');
        try {
          const parsed = JSON.parse(body);
          captureChatUsageMetrics(parsed?.usage, metrics);
          callback(null, JSON.stringify(normalizeChatResponse(parsed)));
        } catch {
          callback(null, body);
        }
      },
    });
  }

  function createChatUsageInspector (metrics) {
    const decoder = new StringDecoder('utf8');
    let captured = false;
    let depth = 0;
    let quoted = false;
    let escaped = false;
    let collectingKey = false;
    let key = '';
    let topLevelKey = null;
    let waitingForUsage = false;
    let usage = null;
    let usageLength = 0;
    let usageDepth = 0;
    let usageQuoted = false;
    let usageEscaped = false;

    function inspectText (text) {
      if (captured) return;
      for (const char of text) {
        if (usage !== null) {
          if (usageLength === MAX_USAGE_METRICS_CHARS) {
            usage = null;
            captured = true;
            return;
          } else {
            usage.push(char);
            usageLength++;
            if (usageQuoted) {
              if (usageEscaped) usageEscaped = false;
              else if (char === '\\') usageEscaped = true;
              else if (char === '"') usageQuoted = false;
            } else if (char === '"') {
              usageQuoted = true;
            } else if (char === '{') {
              usageDepth++;
            } else if (char === '}' && --usageDepth === 0) {
              try {
                captureChatUsageMetrics(JSON.parse(usage.join('')), metrics);
                captured = true;
                return;
              } catch {
                usage = null;
              }
            }
          }
        }

        if (quoted) {
          if (escaped) {
            escaped = false;
            if (collectingKey) key += char;
          } else if (char === '\\') {
            escaped = true;
          } else if (char === '"') {
            quoted = false;
            if (collectingKey) {
              topLevelKey = key;
              collectingKey = false;
            }
          } else if (collectingKey) {
            key += char;
          }
          continue;
        }

        if (waitingForUsage) {
          if (/\s/.test(char)) continue;
          waitingForUsage = false;
          if (char === '{') {
            usage = ['{'];
            usageLength = 1;
            usageDepth = 1;
            usageQuoted = false;
            usageEscaped = false;
          }
        }

        if (char === '{') {
          depth++;
          if (depth === 1) collectingKey = true;
        } else if (char === '}') {
          depth--;
          if (depth < 1) topLevelKey = null;
        } else if (char === ',' && depth === 1) {
          collectingKey = true;
          topLevelKey = null;
        } else if (char === '"') {
          quoted = true;
          if (depth === 1 && collectingKey) {
            key = '';
          } else {
            collectingKey = false;
          }
        } else if (char === ':' && depth === 1) {
          waitingForUsage = topLevelKey === 'usage';
          topLevelKey = null;
        }
      }
    }

    function inspect (chunk) {
      inspectText(decoder.write(chunk));
    }

    inspect.end = () => {
      if (!captured) inspectText(decoder.end());
    };
    return inspect;
  }

  function normalizeChatStream (metrics) {
    const decoder = new StringDecoder('utf8');
    let pending = '';
    return new Transform({
      transform (chunk, _encoding, callback) {
        pending += decoder.write(chunk);
        const lines = pending.split(/\r?\n/);
        pending = lines.pop() || '';
        callback(null, lines.map(line => normalizeSseLine(line, metrics)).join('\n') + (lines.length ? '\n' : ''));
      },
      flush (callback) {
        pending += decoder.end();
        callback(null, pending ? normalizeSseLine(pending, metrics) : null);
      },
    });
  }

  function normalizeSseLine (line, metrics) {
    if (!line.startsWith('data:')) return line;
    const payload = line.slice(5).trimStart();
    if (payload === '[DONE]') return line;
    try {
      const parsed = JSON.parse(payload);
      captureChatUsageMetrics(parsed?.usage, metrics);
      const normalized = normalizeChatResponse(parsed, { stream: true });
      // A streamed chunk that carries no delta text (e.g. a trailing usage-only chunk)
      // never counts as the first token — only actual assistant content does. With
      // `n > 1` the first choice can be a role/empty delta while a later choice carries
      // the first content, so every choice must be checked, not just choices[0].
      // Detection is done on `normalized`, not the raw `parsed` payload: Foundry's native
      // runtime duplicates content into both `delta` and `message` on one chunk, and
      // `normalizeChoice` (chat-response.js) resolves that duplication into the single
      // `delta.content` the client actually receives — whichever field owns the `content`
      // key wins, even if its value is an empty string. Checking the same merged value
      // keeps the metric truthful to what was streamed, rather than reporting a token that
      // was never delivered.
      if (metrics && metrics.firstTokenAt == null && Array.isArray(normalized?.choices)) {
        const hasContent = normalized.choices.some(choice =>
          typeof choice?.delta?.content === 'string' && choice.delta.content.length > 0);
        if (hasContent) metrics.firstTokenAt = Date.now();
      }
      return `data: ${JSON.stringify(normalized)}`;
    } catch {
      return line;
    }
  }

  /** Record token counts the moment they are observed; a later, absent usage must not erase them. */
  function captureChatUsageMetrics (usage, metrics) {
    if (!metrics || !usage || typeof usage !== 'object') return;
    const tokensIn = usage.prompt_tokens ?? usage.input_tokens;
    const tokensOut = usage.completion_tokens ?? usage.output_tokens;
    if (Number.isFinite(tokensIn)) metrics.tokensIn = tokensIn;
    if (Number.isFinite(tokensOut)) metrics.tokensOut = tokensOut;
  }

  let closePromise = null;

  function beginStop () {
    if (closePromise) return closePromise;
    closePromise = new Promise(resolve2 => {
      if (!server.listening) {
        resolve2();
        return;
      }
      server.close(() => resolve2());
      server.closeIdleConnections?.();
    });
    closePromise.then(() => rewrites.clear());
    return closePromise;
  }

  return {
    get publicPort () { return boundPort ?? publicPort; },
    /** Bind before Foundry starts so a port clash surfaces as a clear error, not a hang. */
    start () {
      return new Promise((resolve2, reject) => {
        const onError = err => { server.off('listening', onListening); reject(err); };
        const onListening = () => {
          server.off('error', onError);
          boundPort = server.address()?.port ?? publicPort;
          resolve2();
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(publicPort, bindAddress);
      });
    },
    beginStop,
    stop ({ force = true } = {}) {
      const closing = beginStop();
      if (force) {
        generation += 1;
        validationWorker?.terminate();
        rewrites.clear();
        agent.destroy();
        server.closeAllConnections?.();
      }
      return Promise.all([closing, validationChain]).then(() => {});
    },
  };
}

const SENT = Symbol('sent');
const ABORTED = Symbol('aborted');

function isStatusPath (url) {
  const path = canonicalGatewayPath(url);
  return path === '/status' || path === '/v1/status';
}

export function respondBuffered (res, status, headers, body) {
  if (res.writableEnded || res.destroyed) return;
  const out = { ...headers };
  delete out['content-length'];
  delete out['Content-Length'];
  res.writeHead(status, { ...out, 'content-length': String(Buffer.byteLength(body)) });
  res.end(body);
}
