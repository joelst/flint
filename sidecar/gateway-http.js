// Pure helpers for Flint's reverse proxy.
//
// Flint sits in front of Foundry Local's own HTTP server so it can load a model that a
// client asked for but that is not resident. Being a proxy brings obligations that have
// nothing to do with that goal — header hygiene, error shapes, response rewriting — and
// they are collected here so they can be tested without sockets.

/**
 * Headers that describe a single network hop and must not be copied to the next one.
 * Forwarding `transfer-encoding` or `connection` verbatim produces a message whose framing
 * contradicts what the proxy actually sends, which is the classic request-smuggling shape.
 */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-connection',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

/**
 * Strip hop-by-hop headers, including any the message itself nominates via `Connection`.
 *
 * @param {Record<string, string|string[]|undefined>} headers
 * @returns {Record<string, string|string[]>}
 */
export function stripHopByHopHeaders (headers) {
  const source = headers && typeof headers === 'object' ? headers : {};

  // `Connection: X, Y` marks X and Y as hop-by-hop for this message only.
  const nominated = new Set();
  const connection = source.connection ?? source.Connection;
  const raw = Array.isArray(connection) ? connection.join(',') : connection;
  for (const token of String(raw || '').split(',')) {
    const name = token.trim().toLowerCase();
    if (name) nominated.add(name);
  }

  /** @type {Record<string, string|string[]>} */
  const out = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (HOP_BY_HOP.has(lower) || nominated.has(lower)) continue;
    out[key] = value;
  }
  return out;
}

/** Parse the case-insensitive media type while ignoring optional whitespace and parameters. */
export function contentTypeMediaType (contentType) {
  return String(contentType || '').split(';', 1)[0].trim().toLowerCase();
}

/** Compare a Content-Type by media type rather than its raw header serialization. */
export function isContentType (contentType, expectedMediaType) {
  const expected = String(expectedMediaType || '').trim().toLowerCase();
  return expected !== '' && contentTypeMediaType(contentType) === expected;
}

/** Media type only, so `application/json; charset=utf-8` still counts as JSON. */
export function isJsonContentType (contentType) {
  return isContentType(contentType, 'application/json');
}

/**
 * Foundry's rejection of the model a request named, which is the whole reason this proxy
 * exists. The retryable responses have these known shapes:
 *
 * - `400`: the router knows the exact variant id but it is not resident. SDK 1.x says
 *   `Model 'X' is not loaded`; SDK 2.0.1 says `Model not loaded: Model 'X' must be loaded
 *   before inference`.
 * - `404 Model not found: No model matching 'X'` (SDK 2.0.1), or `Model not found: X`
 *   (observed on SDK 2.4.0 `/v1/embeddings`): the router does not know the name. It routes
 *   only the exact, case-sensitive loaded variant id, so aliases are rejected even when the
 *   corresponding variant is resident.
 *
 * Matched narrowly and keyed to the exact model name, the one part of the sentence that cannot
 * appear by accident: a retry is a second execution of the client's request, so it must not
 * be triggered by an unrelated failure that happens to mention a model. The caller checks
 * that the returned model name is the one it sent.
 *
 * @param {number} status
 * @param {string} body
 * @returns {{ kind: 'not-loaded'|'not-found', model: string }|null}
 */
export function modelRejection (status, body) {
  if (status !== 400 && status !== 404) return null;
  const text = String(body || '');
  // Foundry wraps the message as {"error":{"message":...}}, but some callers pass the
  // extracted message on its own. Fall back to the raw text unless a message is found.
  let message = text;
  try {
    const parsed = JSON.parse(text)?.error?.message;
    if (typeof parsed === 'string') message = parsed;
  } catch {
    // Not JSON: treat the body as the message itself.
  }
  if (status === 400) {
    const match = /\bModel '([^']+)' (?:is not loaded|must be loaded before inference)\b/i.exec(message);
    return match ? { kind: 'not-loaded', model: match[1] } : null;
  }
  // Match the whole known router phrase. The SDK 2.4.0 form is exact and unquoted; a 404
  // can come from anything behind the proxy, so do not accept arbitrary trailing text.
  const quoted = /\bModel not found: No model matching '([^']+)'/i.exec(message);
  const unquoted = /^Model not found: ([^\s'"]+)$/i.exec(message.trim());
  const model = quoted?.[1] ?? unquoted?.[1];
  return model ? { kind: 'not-found', model } : null;
}

/** True when Foundry's rejection names the model this request sent, ignoring case. */
export function rejectionNames (rejection, sentModel) {
  if (!rejection || typeof sentModel !== 'string') return false;
  return rejection.model.trim().toLowerCase() === sentModel.trim().toLowerCase();
}

/** JSON bodies are buffered for bounded replay or chat-request normalization. */
export const DEFAULT_MAX_BUFFERED_BODY = 32 * 1024 * 1024;

/** Control/error responses are expected to be tiny; never buffer an arbitrary upstream body. */
export const DEFAULT_MAX_BUFFERED_RESPONSE = 1024 * 1024;

/** Captured control/error bodies must finish promptly; ordinary inference remains streamed. */
export const DEFAULT_BUFFERED_RESPONSE_TIMEOUT_MS = 5_000;

/**
 * Decide whether a request body is eligible for bounded JSON buffering.
 *
 * Only JSON is worth buffering: the identifier lives in a JSON field, and audio uploads are
 * both large and shaped so the model name cannot be read without parsing multipart.
 *
 * @param {{ method?: string, contentType?: string, contentLength?: number|null, maxBytes?: number }} input
 */
export function shouldBufferBody (input) {
  const method = String(input?.method || '').toUpperCase();
  if (method !== 'POST' && method !== 'PUT' && method !== 'PATCH') return false;
  if (!isJsonContentType(input?.contentType)) return false;

  const max = input?.maxBytes ?? DEFAULT_MAX_BUFFERED_BODY;
  const declared = input?.contentLength;
  // A declared length over the cap is rejected before a single byte is read.
  if (typeof declared === 'number' && Number.isFinite(declared) && declared > max) return false;
  return true;
}

/** Read the `model` field without letting a malformed body throw into the request path. */
export function extractModelName (body) {
  try {
    const parsed = JSON.parse(typeof body === 'string' ? body : String(body));
    const name = parsed?.model;
    return typeof name === 'string' && name.trim() ? name.trim() : null;
  } catch {
    return null;
  }
}

/** OpenAI-shaped error, so a client's normal error handling still applies. */
export function openAiError (message, type = 'server_error', code = null) {
  return JSON.stringify({ error: { message: String(message), type, code } });
}

/**
 * Replace the `model` field of a buffered JSON body.
 *
 * Foundry routes only the exact, case-sensitive loaded variant id
 * (`qwen2.5-0.5b-instruct-generic-cpu:4`). The friendly alias, the versionless id, and any
 * other casing get `404 Model not found` even while that very model is resident (SDK 1.x
 * accepted the versionless form and answered "is not loaded" for the alias). A replay after
 * an autoload must therefore name the variant that was actually loaded, or it fails exactly
 * as the first attempt did — having spent the memory to load the model.
 *
 * Returns null when the body is not a JSON object, so the caller can send it untouched.
 *
 * @param {string} body
 * @param {string} name
 * @returns {string|null}
 */
export function rewriteModelName (body, name) {
  if (typeof body !== 'string' || typeof name !== 'string' || !name.trim()) return null;
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  // Already correct: return the original rather than a re-serialised equivalent.
  if (parsed.model === name) return body;
  parsed.model = name;
  try {
    return JSON.stringify(parsed);
  } catch {
    // A body nested deeper than the serialiser's stack parses but cannot be written back.
    return null;
  }
}

/**
 * Rewrite Foundry's `/status` payload so it advertises the address clients actually use.
 *
 * Foundry is started on an internal loopback port and reports that port back. Echoing it
 * would hand every caller an endpoint that is wrong, and on a LAN binding, unreachable.
 *
 * @param {string} body
 * @param {string} publicEndpoint e.g. "http://127.0.0.1:5273"
 * @returns {string} rewritten body, or the original when it is not the expected shape
 */
export function rewriteStatusEndpoints (body, publicEndpoint) {
  try {
    const parsed = JSON.parse(body);
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.endpoints)) return body;
    parsed.endpoints = [publicEndpoint];
    return JSON.stringify(parsed);
  } catch {
    return body;
  }
}

export function formatPublicEndpoint (bindAddress, port) {
  const configured = String(bindAddress || '127.0.0.1').trim();
  // ::1 is IPv6 loopback. WebView2 CSP cannot name an IPv6 literal, but
  // localhost is already in connect-src and typically resolves to ::1.
  const host = configured === '0.0.0.0' || configured === '::'
    ? '127.0.0.1'
    : configured === '::1'
      ? 'localhost'
      : configured || '127.0.0.1';
  const urlHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return `http://${urlHost}:${port}`;
}

/** Loopback callers are trusted for autoload; see gateway.js for why that matters. */
export function isLoopbackAddress (address) {
  const addr = String(address || '').replace(/^::ffff:/, '');
  return addr === '127.0.0.1' || addr === '::1' || addr.startsWith('127.');
}

const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const DOTTED_QUAD_OCTET = /^(?:0|[1-9]\d{0,2})$/;

/**
 * A lowercase host name that is loopback by itself: `localhost`, a name under `.localhost`, or
 * a canonical 127.0.0.0/8 dotted quad. A name that merely starts with a loopback label
 * (`localhost.evil.example`, `127.0.0.1.evil.example`), a trailing dot, and shorthand or
 * zero-padded IPv4 are not.
 */
function isLoopbackHostName (name) {
  if (name === 'localhost') return true;
  if (name.endsWith('.localhost')) {
    return name.slice(0, -'.localhost'.length).split('.').every(label => DNS_LABEL.test(label));
  }
  const octets = name.split('.');
  return octets.length === 4
    && octets.every(octet => DOTTED_QUAD_OCTET.test(octet) && Number(octet) <= 255)
    && octets[0] === '127';
}

/**
 * Whether one Host header value names a loopback host: `localhost`, a name under `.localhost`,
 * a 127.0.0.0/8 dotted quad or the bracketed `[::1]`, in any case, with or without a port.
 * Only the host part is checked, never the port: a tunnel or port forward changes it, and a
 * rebinding page can always use the right one. Userinfo and anything else is refused.
 */
export function isLoopbackHostHeader (value) {
  if (typeof value !== 'string') return false;
  const match = /^(\[::1\]|[a-z0-9.-]+)(?::\d{0,5})?$/i.exec(value);
  return match !== null && (match[1] === '[::1]' || isLoopbackHostName(match[1].toLowerCase()));
}

/**
 * Whether a request carries a Host header and every Host line names a loopback host. Reads the
 * raw header list because `req.headers.host` keeps only the first of several Host lines, and a
 * missing Host (HTTP/1.0) or an empty one must count as not loopback.
 */
export function requestHostsAreLoopback (rawHeaders) {
  if (!Array.isArray(rawHeaders)) return false;
  let seen = 0;
  for (let index = 0; index + 1 < rawHeaders.length; index += 2) {
    if (String(rawHeaders[index]).toLowerCase() !== 'host') continue;
    if (!isLoopbackHostHeader(rawHeaders[index + 1])) return false;
    seen += 1;
  }
  return seen > 0;
}

/**
 * Whether a configured bind address can only be reached from this computer: a 127.0.0.0/8
 * literal, `::1`, `localhost` or a name under `.localhost`. Everything else (`0.0.0.0`, `::`,
 * a LAN address, any other host name or spelling) counts as reachable from the network.
 */
export function isLoopbackBindAddress (bindAddress) {
  if (typeof bindAddress !== 'string') return false;
  const value = bindAddress.toLowerCase();
  return value === '::1' || isLoopbackHostName(value);
}
