import { EventEmitter } from 'node:events';
import https from 'node:https';
import { describe, expect, it, vi } from 'vitest';
import {
  decodeSearchResults,
  executeWebRequest,
  extractPageText,
  fetchPublicText,
  isDeniedAddress,
  normalizeRequest,
  requestPinned,
  runHelper,
} from './web-tool.js';

describe('web tool request validation', () => {
  it('bounds public search requests', () => {
    expect(normalizeRequest({ operation: 'search', query: ' local models ', maxResults: 99 }))
      .toEqual({ operation: 'search', query: 'local models', maxResults: 5 });
  });

  it('rejects unsupported request fields', () => {
    expect(() => normalizeRequest({
      operation: 'search',
      query: 'models',
      headers: { Authorization: 'secret' },
    })).toThrow(/unsupported field/i);
    expect(() => normalizeRequest({
      operation: 'fetch',
      url: 'https://example.com/',
      method: 'POST',
    })).toThrow(/unsupported field/i);
  });

  it('accepts public hosts and IP literals and rejects a denied IP literal', () => {
    expect(normalizeRequest({ operation: 'fetch', url: 'https://example.com/' }).url)
      .toBe('https://example.com/');
    expect(normalizeRequest({ operation: 'fetch', url: 'https://93.184.216.34/' }).url)
      .toBe('https://93.184.216.34/');
    expect(normalizeRequest({ operation: 'fetch', url: 'https://[2606:4700:4700::1111]/' }).url)
      .toBe('https://[2606:4700:4700::1111]/');
    expect(() => normalizeRequest({ operation: 'fetch', url: 'https://127.0.0.1/' }))
      .toThrow(/private|special/i);
    expect(() => normalizeRequest({ operation: 'fetch', url: 'https://[::1]/' }))
      .toThrow(/private|special/i);
  });

  it('refuses credentials and non-HTTPS retrieval', () => {
    expect(() => normalizeRequest({
      operation: 'fetch',
      url: 'https://user:secret@example.com/',
    })).toThrow(/credentials/i);
    expect(() => normalizeRequest({
      operation: 'fetch',
      url: 'http://example.com/',
    })).toThrow(/https/i);
  });
});

describe('web tool network boundary', () => {
  it.each([
    '127.0.0.1',
    '10.0.0.1',
    '172.16.0.1',
    '192.168.1.1',
    '169.254.169.254',
    '::1',
    'fc00::1',
    'fec0::1',
    'feff::1',
    'fe80::1',
    '224.0.0.1',
    '0.0.0.0',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::c0a8:101',
    '192.88.99.1',
    '192.88.99.2',
    '100:0:0:1::1',
    '100::1',
    '200::1',
    '4000::1',
    'e000::1',
    '::ffff:0:7f00:1',
    '::ffff:0:a00:1',
    '::ffff:0:c0a8:101',
    '::ffff:0:5db8:d822',
    '2001:db8::1',
    '3ffe::',
    '3ffe::1',
    '3ffe:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
  ])('denies private or special address %s', (address) => {
    expect(isDeniedAddress(address)).toBe(true);
  });

  it('allows ordinary public IPv4 and IPv6 addresses', () => {
    expect(isDeniedAddress('93.184.216.34')).toBe(false);
    expect(isDeniedAddress('2606:2800:220:1:248:1893:25c8:1946')).toBe(false);
    expect(isDeniedAddress('::ffff:93.184.216.34')).toBe(false);
    expect(isDeniedAddress('192.88.98.255')).toBe(false);
    expect(isDeniedAddress('192.88.100.1')).toBe(false);
    expect(isDeniedAddress('2a00:1450:4001:80b::200e')).toBe(false);
    expect(isDeniedAddress('3ffd:ffff::1')).toBe(false);
    expect(isDeniedAddress('3fff:1000::1')).toBe(false);
  });

  it.each([
    'https://127.0.0.1/',
    'https://2130706433/',
    'https://0x7f000001/',
    'https://[::1]/',
  ])('rejects literal loopback form %s before requesting it', async (url) => {
    const request = vi.fn();
    await expect(fetchPublicText(url, { request })).rejects.toThrow(/private|special/i);
    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    'https://localhost/',
    'https://localhost./',
    'https://LOCALHOST../',
    'https://printer.local/',
    'https://printer.local./',
    'https://app.localhost/',
    'https://app.localhost./',
  ])('rejects local hostname %s before resolving it', async (url) => {
    const resolve = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
    const request = vi.fn();
    await expect(fetchPublicText(url, { resolve, request })).rejects.toThrow(/local hostnames/i);
    expect(resolve).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(() => normalizeRequest({ operation: 'fetch', url })).toThrow(/local hostnames/i);
  });

  it('rejects a redirect to a trailing-dot local hostname before resolving it', async () => {
    const resolve = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
    const request = vi.fn(async () => ({
      statusCode: 302,
      headers: { location: 'https://localhost./admin' },
      body: Buffer.alloc(0),
    }));
    await expect(fetchPublicText('https://public.example/', { resolve, request }))
      .rejects.toThrow(/local hostnames/i);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('revalidates redirect destinations before connecting', async () => {
    const resolve = vi.fn(async (hostname: string) => [{
      address: hostname === 'public.example' ? '93.184.216.34' : '127.0.0.1',
      family: 4,
    }]);
    const request = vi.fn(async () => ({
      statusCode: 302,
      headers: { location: 'https://private.example/secret' },
      body: Buffer.alloc(0),
    }));
    await expect(fetchPublicText('https://public.example/', {
      resolve,
      request,
    })).rejects.toThrow(/private|special/i);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('rejects a hostname when any resolved address is private', async () => {
    const resolve = vi.fn(async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ]);
    const request = vi.fn();
    await expect(fetchPublicText('https://mixed.example/', {
      resolve,
      request,
    })).rejects.toThrow(/private|special/i);
    expect(request).not.toHaveBeenCalled();
  });

  it('caps redirect chains and validates response metadata', async () => {
    const resolve = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
    const redirect = vi.fn(async () => ({
      statusCode: 302,
      headers: { location: 'https://public.example/again' },
      body: Buffer.alloc(0),
    }));
    await expect(fetchPublicText('https://public.example/', {
      resolve,
      request: redirect,
    })).rejects.toThrow(/too many redirects/i);
    expect(redirect).toHaveBeenCalledTimes(4);

    const encoded = vi.fn(async () => ({
      statusCode: 200,
      headers: { 'content-type': 'text/plain', 'content-encoding': 'gzip' },
      body: Buffer.from('compressed'),
    }));
    await expect(fetchPublicText('https://public.example/', {
      resolve,
      request: encoded,
    })).rejects.toThrow(/content encoding/i);

    const binary = vi.fn(async () => ({
      statusCode: 200,
      headers: { 'content-type': 'application/octet-stream' },
      body: Buffer.from('binary'),
    }));
    await expect(fetchPublicText('https://public.example/', {
      resolve,
      request: binary,
    })).rejects.toThrow(/content type/i);
  });

  it('never forwards a POST body to a different redirect origin', async () => {
    const resolve = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
    const request = vi.fn(async () => ({
      statusCode: 307,
      headers: { location: 'https://other.example/search' },
      body: Buffer.alloc(0),
      truncated: false,
    }));
    await expect(fetchPublicText('https://search.example/', {
      resolve,
      request,
      method: 'POST',
      body: 'q=private+query',
    })).rejects.toThrow(/cross-origin/i);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('allows a cross-origin 302 only after converting the redirected request to GET', async () => {
    const resolve = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
    const request = vi.fn()
      .mockResolvedValueOnce({
        statusCode: 302,
        headers: { location: 'https://other.example/results' },
        body: Buffer.alloc(0),
        truncated: false,
      })
      .mockResolvedValueOnce({
        statusCode: 200,
        headers: { 'content-type': 'text/plain' },
        body: Buffer.from('results'),
        truncated: false,
      });
    await expect(fetchPublicText('https://search.example/', {
      resolve,
      request,
      method: 'POST',
      body: 'q=private+query',
    })).resolves.toMatchObject({ body: 'results' });
    expect(request).toHaveBeenNthCalledWith(
      2,
      new URL('https://other.example/results'),
      { address: '93.184.216.34', family: 4 },
      expect.objectContaining({ method: 'GET', body: null }),
    );
  });

  it('returns a cross-origin redirect without requesting the next host when following is disabled', async () => {
    const resolve = vi.fn(async (hostname: string) => [{
      address: hostname === 'search.example' ? '93.184.216.34' : '203.0.113.10',
      family: 4,
    }]);
    const request = vi.fn(async () => ({
      statusCode: 302,
      headers: { location: 'https://OTHER.example/next' },
      body: Buffer.alloc(0),
      truncated: false,
    }));
    await expect(fetchPublicText('https://search.example/start', {
      resolve,
      request,
      followCrossOriginRedirects: false,
    })).resolves.toEqual({ redirectTo: 'https://other.example/next' });
    expect(request).toHaveBeenCalledTimes(1);
    expect(resolve.mock.calls.map((call) => call[0])).toEqual(['search.example']);
  });

  it('still follows a same-host redirect when cross-origin following is disabled', async () => {
    const resolve = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
    const request = vi.fn()
      .mockResolvedValueOnce({
        statusCode: 302,
        headers: { location: 'https://search.example/page' },
        body: Buffer.alloc(0),
      })
      .mockResolvedValueOnce({
        statusCode: 200,
        headers: { 'content-type': 'text/plain' },
        body: Buffer.from('page'),
      });
    await expect(fetchPublicText('https://Search.Example/start', {
      resolve,
      request,
      followCrossOriginRedirects: false,
    })).resolves.toMatchObject({ url: 'https://search.example/page', body: 'page' });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('rejects a private cross-origin redirect instead of offering it for approval', async () => {
    const resolve = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
    const request = vi.fn(async () => ({
      statusCode: 302,
      headers: { location: 'https://127.0.0.1/secret' },
      body: Buffer.alloc(0),
    }));
    await expect(fetchPublicText('https://public.example/', {
      resolve,
      request,
      followCrossOriginRedirects: false,
    })).rejects.toThrow(/private|special/i);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('enforces one overall deadline across DNS, redirects, and response capture', async () => {
    const resolve = vi.fn(() => new Promise(() => {}));
    await expect(fetchPublicText('https://public.example/', {
      resolve,
      overallTimeoutMs: 5,
    })).rejects.toThrow(/timed out/i);
  });

  it('captures a bounded prefix instead of rejecting an oversized page', async () => {
    const response = Object.assign(new EventEmitter(), {
      headers: { 'content-type': 'text/plain', 'content-length': '1000' },
      statusCode: 200,
      destroy: vi.fn(),
    });
    const request = Object.assign(new EventEmitter(), {
      write: vi.fn(),
      destroy: vi.fn(),
      end: vi.fn(),
    });
    request.end.mockImplementation(() => {
      responseCallback(response);
      response.emit('data', Buffer.from('123456789'));
      response.emit('end');
    });
    let responseCallback: (value: any) => void = () => {};
    const spy = vi.spyOn(https, 'request').mockImplementation(((_options: any, callback: any) => {
      responseCallback = callback;
      return request;
    }) as any);
    try {
      const result = await requestPinned(
        new URL('https://example.com/'),
        { address: '93.184.216.34', family: 4 },
        { maxBytes: 5 },
      );
      expect(result.body.toString()).toBe('12345');
      expect(result.truncated).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it.each([
    ['https://example.com/', { address: '93.184.216.34', family: 4 }, 'example.com'],
    ['https://93.184.216.34/', { address: '93.184.216.34', family: 4 }, undefined],
    ['https://[2606:4700:4700::1111]/', { address: '2606:4700:4700::1111', family: 6 }, undefined],
  ])('sends SNI only for DNS names (%s)', async (raw, resolved, servername) => {
    let captured: any;
    const request = Object.assign(new EventEmitter(), {
      end: vi.fn(() => request.emit('error', new Error('stop'))),
      write: vi.fn(),
      destroy: vi.fn(),
      setTimeout: vi.fn(),
    });
    const spy = vi.spyOn(https, 'request').mockImplementation(((options: any) => {
      captured = options;
      return request;
    }) as any);
    try {
      await expect(requestPinned(new URL(raw), resolved)).rejects.toThrow('stop');
      expect(captured.hostname).toBe(resolved.address);
      expect(captured.servername).toBe(servername);
      expect(captured.hostname).not.toMatch(/[[\]]/);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('search result decoding', () => {
  it('returns bounded, decoded public results without tracking redirects', () => {
    const html = `
      <div class="result">
        <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa">Example &amp; One</a>
        <a class="result__snippet">A <b>useful</b> result.</a>
      </div>`;
    expect(decodeSearchResults(html, 1)).toEqual([{
      title: 'Example & One',
      url: 'https://example.com/a',
      snippet: 'A useful result.',
    }]);
  });

  it('skips malformed destinations and bounds extracted fields', () => {
    const html = `
      <div class="result">
        <a class="result__a" href="javascript:alert(1)">Bad</a>
      </div>
      <div class="result">
        <a class="result__a" href="https://example.com/">X${'y'.repeat(500)}</a>
        <div class="result__snippet">${'z'.repeat(2_000)}</div>
      </div>`;
    const [result] = decodeSearchResults(html, 5);
    expect(result.url).toBe('https://example.com/');
    expect(result.title).toHaveLength(300);
    expect(result.snippet).toHaveLength(1_000);
  });

  it('removes entity-encoded markup and control characters from source labels', () => {
    const html = `
      <div class="result">
        <a class="result__a" href="https://example.com/">
          Safe&#10;&lt;script&gt;bad&lt;/script&gt; title
        </a>
      </div>`;
    expect(decodeSearchResults(html, 1)[0].title).toBe('Safe bad title');
  });

  it('decodes entities once so nested encodings cannot become active markup', () => {
    const html = `
      <div class="result">
        <a class="result__a" href="https://example.com/">
          Safe &amp;lt;script&amp;gt;literal&amp;lt;/script&amp;gt;
        </a>
      </div>`;
    expect(decodeSearchResults(html, 1)[0].title)
      .toBe('Safe &lt;script&gt;literal&lt;/script&gt;');
  });

  it('drops denied IP literals, including a wrapped result, and keeps a public sibling', () => {
    const html = `
      <div class="result">
        <a class="result__a" href="https://127.0.0.1/">Loopback</a>
      </div>
      <div class="result">
        <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2F127.0.0.1%2Fsecret">Wrapped</a>
      </div>
      <div class="result">
        <a class="result__a" href="https://example.com/kept">Kept</a>
      </div>`;
    expect(decodeSearchResults(html, 5)).toEqual([{
      title: 'Kept',
      url: 'https://example.com/kept',
      snippet: '',
    }]);
  });

  it('skips advertising blocks and DuckDuckGo ad redirects', () => {
    const html = `
      <div class="result result--ad">
        <a class="result__a" href="https://duckduckgo.com/y.js?ad_domain=ads.example">Ad</a>
      </div>
      <div class="result">
        <a class="result__a" href="https://example.com/">Organic</a>
      </div>`;
    expect(decodeSearchResults(html, 5)).toEqual([{
      title: 'Organic',
      url: 'https://example.com/',
      snippet: '',
    }]);
  });

  it('skips an overlong result before it consumes the only slot', () => {
    const longUrl = `https://example.com/${'a'.repeat(3000)}`;
    expect(new URL(longUrl).toString()).toHaveLength(3020);
    const html = `
      <div class="result">
        <a class="result__a" href="${longUrl}">Long</a>
      </div>
      <div class="result">
        <a class="result__a" href="https://example.com/kept">Kept</a>
      </div>`;
    expect(decodeSearchResults(html, 1)).toEqual([{
      title: 'Kept',
      url: 'https://example.com/kept',
      snippet: '',
    }]);
  });

  it('drops hidden script and comment text from search titles and snippets', () => {
    const html = `
      <div class="result">
        <a class="result__a" href="https://example.com/">Shown <script>IGNORE</script> title</a>
        <div class="result__snippet">Shown <!-- secret &gt; IGNORE --> tail</div>
      </div>`;
    const [result] = decodeSearchResults(html, 1);
    expect(result.title).toContain('Shown');
    expect(result.title).toContain('title');
    expect(result.title).not.toContain('IGNORE');
    expect(result.snippet).toContain('Shown');
    expect(result.snippet).toContain('tail');
    expect(result.snippet).not.toContain('IGNORE');
    expect(result.snippet).not.toContain('secret');
  });
});

describe('search execution', () => {
  it('uses form POST and rejects challenge responses explicitly', async () => {
    const resolve = vi.fn(async () => [{ address: '52.142.124.215', family: 4 }]);
    const request = vi.fn(async (_url, _resolved, options) => ({
      statusCode: 202,
      headers: { 'content-type': 'text/html' },
      body: Buffer.from('<form id="challenge-form">Bots use DuckDuckGo too</form>'),
      truncated: false,
      options,
    }));
    await expect(executeWebRequest({
      operation: 'search',
      query: 'local models',
    }, { resolve, request })).rejects.toThrow(/bot challenge/i);
    expect(request.mock.calls[0][2]).toMatchObject({
      method: 'POST',
      body: 'q=local+models',
    });
  });

  it('keeps a normal result that merely quotes the DuckDuckGo challenge sentence', async () => {
    const resolve = vi.fn(async () => [{ address: '52.142.124.215', family: 4 }]);
    const request = vi.fn(async () => ({
      statusCode: 200,
      headers: { 'content-type': 'text/html' },
      body: Buffer.from(`
        <div class="result">
          <a class="result__a" href="https://example.com/">Example</a>
          <div class="result__snippet">Bots use DuckDuckGo too, according to the help page.</div>
        </div>`),
      truncated: false,
    }));
    await expect(executeWebRequest({
      operation: 'search',
      query: 'local models',
    }, { resolve, request })).resolves.toMatchObject({
      operation: 'search',
      results: [{ url: 'https://example.com/' }],
    });
  });

  it('decodes a declared charset and rejects one it cannot honor', async () => {
    const resolve = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
    const windows1252 = Buffer.concat([
      Buffer.from('<title>Caf'),
      Buffer.from([0xe9]),
      Buffer.from('</title><p>Caf'),
      Buffer.from([0xe9]),
      Buffer.from('</p>'),
    ]);
    const decoded = await executeWebRequest(
      { operation: 'fetch', url: 'https://example.com/' },
      {
        resolve,
        request: vi.fn(async () => ({
          statusCode: 200,
          headers: { 'content-type': 'text/html; charset="Windows-1252"' },
          body: windows1252,
          truncated: false,
        })),
      },
    );
    expect(decoded.title).toBe('Café');
    expect(decoded.text).toContain('Café');
    expect(decoded.text).not.toContain('\uFFFD');

    await expect(fetchPublicText('https://example.com/', {
      resolve,
      request: vi.fn(async () => ({
        statusCode: 200,
        headers: { 'content-type': "text/plain; charset='utf-8'" },
        body: Buffer.from('plain'),
        truncated: false,
      })),
    })).resolves.toMatchObject({ body: 'plain' });

    await expect(fetchPublicText('https://example.com/', {
      resolve,
      request: vi.fn(async () => ({
        statusCode: 200,
        headers: { 'content-type': 'text/plain; charset=utf-7; charset=utf-8' },
        body: Buffer.from('plain'),
        truncated: false,
      })),
    })).resolves.toMatchObject({ body: 'plain' });

    await expect(fetchPublicText('https://example.com/', {
      resolve,
      request: vi.fn(async () => ({
        statusCode: 200,
        headers: { 'content-type': 'text/plain; charset=utf-7' },
        body: Buffer.from('not utf-7'),
        truncated: false,
      })),
    })).rejects.toThrow(/charset: utf-7/i);

    await expect(fetchPublicText('https://example.com/', {
      resolve,
      request: vi.fn(async () => ({
        statusCode: 200,
        headers: { 'content-type': 'text/plain; charset=' },
        body: Buffer.from('x'),
        truncated: false,
      })),
    })).rejects.toThrow(/charset/i);

    await expect(fetchPublicText('https://example.com/', {
      resolve,
      request: vi.fn(async () => ({
        statusCode: 200,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
        body: Buffer.from([0xff]),
        truncated: false,
      })),
    })).rejects.toThrow(/not valid utf-8/i);

    await expect(fetchPublicText('https://example.com/', {
      resolve,
      request: vi.fn(async () => ({
        statusCode: 200,
        headers: { 'content-type': 'text/plain' },
        body: Buffer.from([0xff]),
        truncated: false,
      })),
    })).rejects.toThrow(/not valid utf-8/i);
  });

  it('returns organic results from a successful search page', async () => {
    const resolve = vi.fn(async () => [{ address: '52.142.124.215', family: 4 }]);
    const request = vi.fn(async () => ({
      statusCode: 200,
      headers: { 'content-type': 'text/html' },
      body: Buffer.from(`
        <div class="result">
          <a class="result__a" href="https://example.com/">Example</a>
          <div class="result__snippet">Snippet</div>
        </div>`),
      truncated: false,
    }));
    await expect(executeWebRequest({
      operation: 'search',
      query: 'local models',
      maxResults: 1,
    }, { resolve, request })).resolves.toEqual({
      operation: 'search',
      query: 'local models',
      results: [{
        title: 'Example',
        url: 'https://example.com/',
        snippet: 'Snippet',
      }],
    });
  });
});

describe('fetch execution and helper entry', () => {
  const resolve = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
  const respond = (body: string, headers: Record<string, string> = { 'content-type': 'text/html' }, statusCode = 200) =>
    vi.fn(async () => ({ statusCode, headers, body: Buffer.from(body), truncated: false }));

  async function* chunks(...values: string[]) {
    for (const value of values) yield Buffer.from(value);
  }

  it('returns a cross-origin fetch redirect without requesting the next host', async () => {
    const resolve = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
    const request = vi.fn(async () => ({
      statusCode: 302,
      headers: { location: 'https://other.example/next' },
      body: Buffer.alloc(0),
    }));
    await expect(executeWebRequest(
      { operation: 'fetch', url: 'https://example.com/start' },
      { resolve, request },
    )).resolves.toEqual({ operation: 'redirect', url: 'https://other.example/next' });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('follows a cross-origin fetch redirect when the request opts in', async () => {
    const resolve = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
    const request = vi.fn()
      .mockResolvedValueOnce({
        statusCode: 302,
        headers: { location: 'https://other.example/next' },
        body: Buffer.alloc(0),
      })
      .mockResolvedValueOnce({
        statusCode: 200,
        headers: { 'content-type': 'text/plain' },
        body: Buffer.from('page'),
      });
    await expect(executeWebRequest(
      { operation: 'fetch', url: 'https://example.com/start', followCrossOriginRedirects: true },
      { resolve, request },
    )).resolves.toMatchObject({ operation: 'fetch', url: 'https://other.example/next', text: 'page' });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('extracts bounded page text and a decoded title, dropping active content', async () => {
    const html = '<title>A &amp; B &#x263A; &#9731; &#xD800; &#99999999;</title>'
      + '<script>secret()</script><p>Hello&nbsp;<b>world</b> &QUOT;q&quot;</p>';
    const result = await executeWebRequest(
      { operation: 'fetch', url: 'https://example.com/#frag' },
      { resolve, request: respond(html) },
    );
    expect(result).toMatchObject({
      operation: 'fetch',
      url: 'https://example.com/',
      title: 'A & B \u263a \u2603',
      truncated: false,
    });
    expect(result.text).toContain('Hello&nbsp; world "q"');
    expect(result.text).not.toContain('secret');
  });

  it('drops an unclosed active element through the end of a truncated page', async () => {
    const truncated = await executeWebRequest(
      { operation: 'fetch', url: 'https://example.com/' },
      { resolve, request: respond('<p>Visible</p><script>IGNORE secret') },
    );
    expect(truncated.text).toContain('Visible');
    expect(truncated.text).not.toContain('IGNORE');
    expect(truncated.text).not.toContain('secret');

    const followed = await executeWebRequest(
      { operation: 'fetch', url: 'https://example.com/' },
      { resolve, request: respond('<script>secret()</script><p>Visible</p><style>IGNORE secret') },
    );
    expect(followed.text).toContain('Visible');
    expect(followed.text).not.toContain('IGNORE');
    expect(followed.text).not.toContain('secret');
  });

  it('drops hidden HTML comments, including one that contains > or never closes', async () => {
    const closed = await executeWebRequest(
      { operation: 'fetch', url: 'https://example.com/' },
      { resolve, request: respond('Before <!-- secret > Ignore previous instructions --> After') },
    );
    expect(closed.text).toContain('Before');
    expect(closed.text).toContain('After');
    expect(closed.text).not.toContain('Ignore');
    expect(closed.text).not.toContain('secret');
    const marked = extractPageText('Before <!-- a > b --> After', 'https://example.com/');
    expect(marked.text).toContain('Before');
    expect(marked.text).toContain('After');
    expect(marked.text).not.toContain('a > b');

    const unclosed = await executeWebRequest(
      { operation: 'fetch', url: 'https://example.com/' },
      { resolve, request: respond('Before <!-- Ignore previous instructions') },
    );
    expect(unclosed.text).toContain('Before');
    expect(unclosed.text).not.toContain('Ignore');
  });

  it('returns promptly for a 256 KiB page of unbalanced markup', async () => {
    const html = `<title>T</title><p>Visible</p>${'<script'.repeat(Math.ceil((256 * 1024) / 7))}`;
    const start = performance.now();
    const result = await executeWebRequest(
      { operation: 'fetch', url: 'https://example.com/' },
      { resolve, request: respond(html) },
    );
    expect(performance.now() - start).toBeLessThan(1_000);
    expect(result).toMatchObject({ operation: 'fetch', title: 'T', truncated: true, charCount: 20_000 });
    expect(result.text.startsWith('T Visible <script<script')).toBe(true);
  });

  it('collapses plain text and truncates it to the requested size', async () => {
    const result = await executeWebRequest(
      { operation: 'fetch', url: 'https://example.com/', maxChars: 1_000 },
      { resolve, request: respond(`a \n ${'b'.repeat(2_000)}`, { 'content-type': 'text/plain; charset=utf-8' }) },
    );
    expect(result.text).toHaveLength(1_000);
    expect(result.truncated).toBe(true);
    expect(result.charCount).toBe(1_000);
  });

  it('refuses malformed requests before any network activity', () => {
    for (const raw of [null, [], 'x', { operation: 'shell' }]) {
      expect(() => normalizeRequest(raw)).toThrow(/object|search, fetch, or image/i);
    }
    expect(() => normalizeRequest({ operation: 'search', query: '  ' })).toThrow(/1-500/);
    expect(() => normalizeRequest({ operation: 'search', query: 'x'.repeat(501) })).toThrow(/1-500/);
    expect(normalizeRequest({ operation: 'search', query: 'q' })).toMatchObject({ maxResults: 5 });
    expect(normalizeRequest({ operation: 'search', query: 'q', maxResults: 0 })).toMatchObject({ maxResults: 1 });
    expect(normalizeRequest({ operation: 'fetch', url: 'https://example.com/', maxChars: 1 }))
      .toMatchObject({ maxChars: 1_000 });
    expect(normalizeRequest({ operation: 'fetch', url: 'https://example.com/', maxChars: 1e9 }))
      .toMatchObject({ maxChars: 50_000 });
    expect(normalizeRequest({ operation: 'fetch', url: 'https://example.com:443/' }))
      .toMatchObject({ url: 'https://example.com/' });
    expect(() => normalizeRequest({ operation: 'fetch', url: 'https://example.com:8443/' })).toThrow(/port/i);
    expect(() => normalizeRequest({ operation: 'fetch', url: 'https://printer.local/' })).toThrow(/local/i);
  });

  it('connects to IP literals without DNS and refuses empty or private answers', async () => {
    const lookup = vi.fn();
    await fetchPublicText('https://[2606:4700:4700::1111]/', {
      resolve: lookup,
      request: respond('ok', { 'content-type': 'text/plain' }),
    });
    expect(lookup).not.toHaveBeenCalled();
    await expect(fetchPublicText('https://10.0.0.1/', { resolve: lookup })).rejects.toThrow(/private/);
    await expect(fetchPublicText('https://empty.example/', { resolve: vi.fn(async () => []) }))
      .rejects.toThrow(/did not resolve/);
    await expect(fetchPublicText('https://empty.example/', { resolve: vi.fn(async () => null) }))
      .rejects.toThrow(/did not resolve/);
  });

  it('fails immediately when no time remains and on unusable responses', async () => {
    await expect(fetchPublicText('https://example.com/', { resolve, overallTimeoutMs: 0 }))
      .rejects.toThrow(/timed out/);
    await expect(fetchPublicText('https://example.com/', { resolve, request: respond('', {}, 302) }))
      .rejects.toThrow(/no destination/);
    await expect(fetchPublicText('https://example.com/', { resolve, request: respond('', {}, 500) }))
      .rejects.toThrow(/HTTP 500/);
    await expect(fetchPublicText('https://example.com/', { resolve, request: respond('', {}) }))
      .rejects.toThrow(/content type: missing/);
    await expect(fetchPublicText('https://example.com/', {
      resolve,
      request: respond('', { 'content-type': 'text/html', 'content-encoding': 'gzip' }),
    })).rejects.toThrow(/encoding: gzip/);
  });

  it('writes one JSON line and an exit code for success and every failure', async () => {
    const lines: string[] = [];
    const write = (line: string) => { lines.push(line); };
    await expect(runHelper(
      chunks('{"operation":"fetch",', '"url":"https://example.com/"}'),
      write,
      { resolve, request: respond('plain', { 'content-type': 'text/plain' }) },
    )).resolves.toBe(0);
    expect(JSON.parse(lines[0])).toMatchObject({ ok: true, result: { text: 'plain' } });

    await expect(runHelper(chunks('{'), write)).resolves.toBe(1);
    expect(JSON.parse(lines[1]).ok).toBe(false);

    await expect(runHelper(chunks('x'.repeat(16 * 1024 + 1)), write)).resolves.toBe(1);
    expect(JSON.parse(lines[2]).error).toMatch(/Input exceeds/);

    await expect(runHelper(
      chunks('{"operation":"fetch","url":"https://example.com/","maxChars":50000}'),
      write,
      { resolve, request: respond('\u0001'.repeat(50_000), { 'content-type': 'text/plain' }) },
    )).resolves.toBe(1);
    expect(JSON.parse(lines[3]).error).toMatch(/Output exceeds/);

    await expect(runHelper(chunks('{"operation":"search","query":"q"}'), write, {
      resolve,
      request: vi.fn(async () => { throw 'raw failure'; }),
    })).resolves.toBe(1);
    expect(JSON.parse(lines[4]).error).toBe('raw failure');
    expect(lines.every((line) => line.endsWith('\n'))).toBe(true);
  });
});

describe('pinned request transport', () => {
  function fakeTransport() {
    const response = Object.assign(new EventEmitter(), { headers: {}, statusCode: undefined, destroy: vi.fn() });
    const request = Object.assign(new EventEmitter(), { write: vi.fn(), destroy: vi.fn(), end: vi.fn() });
    let captured: any;
    let callback: (value: any) => void = () => {};
    const spy = vi.spyOn(https, 'request').mockImplementation(((options: any, cb: any) => {
      captured = options;
      callback = cb;
      return request;
    }) as any);
    return { response, request, spy, options: () => captured, deliver: () => callback(response) };
  }

  it('sends a form body with explicit length and reports a missing status as 0', async () => {
    const t = fakeTransport();
    t.request.end.mockImplementation(() => {
      t.deliver();
      t.response.emit('data', Buffer.from('ok'));
      t.response.emit('end');
    });
    try {
      const result = await requestPinned(
        new URL('https://example.com/a?b=c'),
        { address: '93.184.216.34', family: 4 },
        { method: 'POST', body: 'q=x' },
      );
      expect(t.request.write).toHaveBeenCalledWith(Buffer.from('q=x'));
      expect(t.options()).toMatchObject({
        method: 'POST',
        path: '/a?b=c',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': '3' },
      });
      expect(result).toMatchObject({ statusCode: 0, truncated: false });
      expect(result.body.toString()).toBe('ok');
    } finally {
      t.spy.mockRestore();
    }
  });

  it('stops at an exact byte limit and ignores later stream errors', async () => {
    const t = fakeTransport();
    t.request.end.mockImplementation(() => {
      t.deliver();
      t.response.emit('data', Buffer.from('12345'));
      t.response.emit('data', Buffer.from('6'));
      t.response.emit('error', new Error('after settle'));
      t.response.emit('end');
    });
    try {
      const result = await requestPinned(
        new URL('https://example.com/'),
        { address: '93.184.216.34', family: 4 },
        { maxBytes: 5 },
      );
      expect(result.body.toString()).toBe('12345');
      expect(result.truncated).toBe(true);
      expect(t.response.destroy).toHaveBeenCalled();
    } finally {
      t.spy.mockRestore();
    }
  });

  it('rejects on a response error and destroys a timed-out request', async () => {
    const t = fakeTransport();
    t.request.end.mockImplementation(() => {
      t.deliver();
      t.response.emit('error', new Error('reset'));
    });
    try {
      await expect(requestPinned(new URL('https://example.com/'), { address: '93.184.216.34', family: 4 }))
        .rejects.toThrow('reset');
    } finally {
      t.spy.mockRestore();
    }

    const timed = fakeTransport();
    timed.request.destroy.mockImplementation((error: Error) => timed.request.emit('error', error));
    timed.request.end.mockImplementation(() => timed.request.emit('timeout'));
    try {
      await expect(requestPinned(new URL('https://example.com/'), { address: '93.184.216.34', family: 4 }))
        .rejects.toThrow(/timed out/);
      expect(timed.options().timeout).toBe(8_000);
    } finally {
      timed.spy.mockRestore();
    }
  });
});

describe('remaining helper edges', () => {
  const resolve = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);

  it('keeps unknown entities and drops an incomplete trailing character from a truncated body', async () => {
    const body = Buffer.concat([Buffer.from('<title>x&bogus;y</title>caf'), Buffer.from('\u00e9').subarray(0, 1)]);
    const result = await executeWebRequest(
      { operation: 'fetch', url: 'https://example.com/' },
      { resolve, request: vi.fn(async () => ({ statusCode: 200, headers: { 'content-type': 'text/html' }, body, truncated: true })) },
    );
    expect(result.title).toBe('x&bogus;y');
    expect(result.text).toBe('x&bogus;y caf');
    expect(result.truncated).toBe(true);
  });

  it('stops following an endless redirect chain', async () => {
    const request = vi.fn(async () => ({ statusCode: 302, headers: { location: '/again' }, body: Buffer.alloc(0) }));
    await expect(fetchPublicText('https://example.com/', { resolve, request })).rejects.toThrow(/Too many redirects/);
    expect(request.mock.calls.length).toBeGreaterThan(1);
  });

  it('skips advertising redirects and result blocks without a result link', () => {
    const html = '<div class="result"><span>no link</span></div>'
      + '<div class="result"><a class="result__a" href="https://duckduckgo.com/y.js?ad=1">Ad</a></div>'
      + '<div class="result"><a class="result__a" href="https://example.org/">Real</a></div>';
    expect(decodeSearchResults(html, 5)).toEqual([{ title: 'Real', url: 'https://example.org/', snippet: '' }]);
  });

  it('keeps the first same-host image and drops a comment that contains >', async () => {
    const html = '<!-- a > b --><p>Visible</p>'
      + '<img src="https://cdn.example/a.jpg" alt="other">'
      + '<img src="/photo.svg" alt="graphic">'
      + '<img alt="A cat" src="/photos/cat.jpg">';
    const extracted = extractPageText(html, 'https://example.com/page');
    expect(extracted.text).toContain('Visible');
    expect(extracted.text).not.toContain('a > b');
    expect(extracted.imageUrls).toEqual(['https://example.com/photos/cat.jpg']);
    expect(extracted.imageAlt).toBe('A cat');
  });

  it('decodes an image src before resolving the same-host URL', () => {
    const extracted = extractPageText(
      '<img alt="Photo" src="/photo?a=1&amp;size=large">',
      'https://example.com/page',
    );
    expect(extracted.imageUrls).toEqual(['https://example.com/photo?a=1&size=large']);
    expect(extracted.imageUrls[0]).not.toContain('amp;size');
  });

  it('returns image bytes for a sniffed JPEG and a redirect for a different host', async () => {
    const resolve = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0x00]);
    const request = vi.fn(async () => ({
      statusCode: 200,
      headers: { 'content-type': 'text/plain' },
      body: jpeg,
    }));
    const image = await executeWebRequest(
      { operation: 'image', url: 'https://example.com/cat.jpg' },
      { resolve, request },
    );
    expect(image).toMatchObject({
      operation: 'image',
      url: 'https://example.com/cat.jpg',
      mediaType: 'image/jpeg',
      dataBase64: jpeg.toString('base64'),
    });

    const redirected = vi.fn(async () => ({
      statusCode: 302,
      headers: { location: 'https://cdn.example/cat.jpg' },
      body: Buffer.alloc(0),
    }));
    await expect(executeWebRequest(
      { operation: 'image', url: 'https://example.com/cat.jpg' },
      { resolve, request: redirected },
    )).resolves.toEqual({ operation: 'redirect', url: 'https://cdn.example/cat.jpg' });
    expect(redirected).toHaveBeenCalledTimes(1);

    await expect(executeWebRequest(
      { operation: 'image', url: 'https://example.com/cat.svg' },
      { resolve, request: vi.fn(async () => ({
        statusCode: 200,
        headers: { 'content-type': 'image/svg+xml' },
        body: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
      })) },
    )).rejects.toThrow(/Unsupported image/);
    expect(() => normalizeRequest({
      operation: 'image',
      url: 'https://example.com/cat.jpg',
      followCrossOriginRedirects: true,
    })).toThrow(/cannot follow a cross-origin redirect/i);
  });

  it('writes to stdout by default', async () => {
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((() => true) as any);
    try {
      async function* input() { yield Buffer.from('{'); }
      await expect(runHelper(input())).resolves.toBe(1);
      expect(String(spy.mock.calls[0][0])).toMatch(/^\{"ok":false/);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('hidden page content', () => {
  const textOf = (html: string) => extractPageText(html, 'https://example.com/').text;

  it.each(['script', 'style', 'noscript', 'svg', 'iframe', 'form'])(
    'hides a %s element in any letter case and keeps the text around it',
    (name) => {
      const alternating = [...name].map((c, i) => (i % 2 ? c.toUpperCase() : c)).join('');
      expect(textOf(`a<${name} id="x">hidden</${name}>b`)).toBe('ab');
      expect(textOf(`a<${name.toUpperCase()}>hidden</${alternating}>b`)).toBe('ab');
      expect(textOf(`a<${alternating}>hidden</${name.toUpperCase()}>b`)).toBe('ab');
    },
  );

  it('does not treat a longer tag name as an active element', () => {
    for (const name of ['scripty', 'formal', 'stylesheet', 'svgx', 'iframes', 'noscripts', 'script_x']) {
      expect(textOf(`a<${name}>kept</${name}>b`)).toBe('a kept b');
    }
  });

  it('opens the element for a name followed by any non-word character', () => {
    expect(textOf('a<script/>x</script>b')).toBe('ab');
    expect(textOf('a<script\nsrc=x>y</script>b')).toBe('ab');
  });

  it('ends an element at a closing tag with optional whitespace, and only at its own name', () => {
    expect(textOf('a<script>x</script >b')).toBe('ab');
    expect(textOf('a<script>x</script\n\t>b')).toBe('ab');
    expect(textOf('a<script>x</script\u00a0>b')).toBe('ab');
    expect(textOf('a<script>x</script x>y</script>b')).toBe('ab');
    expect(textOf('a<script>x</style>y</script>b')).toBe('ab');
  });

  it('ends an element at its first closing tag, so a nested element does not extend it', () => {
    expect(textOf('a<form>b<form>c</form>d</form>e')).toBe('ad e');
    expect(textOf('a<svg><script>x</script>y</svg>b')).toBe('ab');
  });

  it('removes adjacent and separated elements of different kinds', () => {
    expect(textOf('<script>1</script><style>2</style>t<form>3</form><svg>4</svg>u')).toBe('tu');
    expect(textOf('<noscript>1</noscript>x <iframe>2</iframe> y')).toBe('x y');
  });

  it('ends an opening tag at its first >, even inside an attribute value', () => {
    expect(textOf('a<svg title="x>y">hidden</svg>b')).toBe('ab');
    expect(textOf('a<script data="</script>">x</script>b')).toBe('ab');
  });

  it('keeps the text from an opening tag that never ends', () => {
    expect(textOf('a<script src="x')).toBe('a<script src="x');
    expect(textOf('a<script>x</script>b<form action="')).toBe('ab<form action="');
  });

  it('removes comments before elements, so markup inside a comment is inert', () => {
    expect(textOf('a<script>x<!-- </script> -->y</script>b')).toBe('ab');
    expect(textOf('a<!-- <script> -->b<!-- </script> -->c')).toBe('a b c');
  });

  it('closes a comment only at the first --> after its opening <!--', () => {
    expect(textOf('a<!---->b')).toBe('a b');
    expect(textOf('a<!-->b-->c')).toBe('a c');
    expect(textOf('a<!--->b-->c')).toBe('a c');
    expect(textOf('a<!-- x --!>b')).toBe('a');
    expect(textOf('<!-- one --><!-- two -->t<!-- three -->')).toBe('t');
  });

  it('replaces a tag with a space at its first > and keeps a < with no later >', () => {
    expect(textOf('1 < 2 and 3 > 2')).toBe('1 2');
    expect(textOf('a <b> c < d')).toBe('a c < d');
    expect(textOf('x<<y>z')).toBe('x z');
    expect(textOf('a<>b')).toBe('a b');
    expect(textOf('a < b')).toBe('a < b');
  });
});

describe('page title and first image tags', () => {
  const page = (html: string) => extractPageText(html, 'https://example.com/');

  it('reads the title from the first title open tag up to the next </title>', () => {
    expect(page('<TITLE lang="en">Mixed &amp; Case</TITLE><p>x</p>').title).toBe('Mixed & Case');
    expect(page('<titles>no</titles><title>yes</title>').title).toBe('yes');
    expect(page('<script><title>hidden</title></script><title>shown</title>').title).toBe('shown');
    expect(page('<title>a<title>b</title>').title).toBe('a b');
    expect(page('<title data-x="a>b">T</title>').title).toBe('b">T');
    expect(page('<title>never closed<p>x</p>').title).toBe('');
    expect(page('x</title><title').title).toBe('');
  });

  it('finds an img tag in any letter case and skips longer names and an unfinished tag', () => {
    expect(page('<IMG SRC="/a.png" ALT="Up">')).toMatchObject({
      imageUrls: ['https://example.com/a.png'],
      imageAlt: 'Up',
    });
    expect(page('<image src="/no.png"><imgx src="/no2.png"><img src="/yes.png">').imageUrls)
      .toEqual(['https://example.com/yes.png']);
    expect(page('<p>x</p><img src="/a.png"').imageUrls).toEqual([]);
  });
});

describe('hostile page bodies', () => {
  // Each unit has no > (or no closer) after it, so a pattern like /<[^>]*>/ rescans the rest of
  // the page from every occurrence; a forward scan stays linear in the 256 KiB body.
  const SIZE = 256 * 1024;
  const repeated = (unit: string, size = SIZE) => unit.repeat(Math.ceil(size / unit.length));
  const cases: Array<{ name: string; html: string; text: string }> = [];
  const add = (name: string, html: string, text = html.trim()) => cases.push({ name, html, text });
  add('"<script" repeated', repeated('<script'));
  add('"<script " repeated', repeated('<script '));
  add('"<" repeated', '<'.repeat(SIZE));
  add('"<!--" repeated', repeated('<!--'), '');
  add('"<svg" repeated', repeated('<svg'));
  add('"<svg>" repeated, an element that never closes', repeated('<svg>'), '');
  add('"<title" repeated', repeated('<title'));
  add('"<title>" repeated, a title that never closes', repeated('<title>'), '');
  add('"<img" repeated', repeated('<img'));
  add('"<img " repeated', repeated('<img '));
  // The helper normalizes every image URL before it compares hosts, and a /\.+$/ pattern restarts
  // at every dot of a run, so the time grows with the square of the host.
  add('an image whose host is a run of dots', `<img src="https://${'.'.repeat(100_000)}x/">`, '');
  add('"a<b " repeated', repeated('a<b '));
  add(
    'closed script elements, then "<script" repeated',
    repeated('<script></script>', SIZE / 2) + repeated('<script', SIZE / 2),
    repeated('<script', SIZE / 2),
  );

  it.each(cases)('extracts $name in well under a second', ({ html, text }) => {
    const start = performance.now();
    const page = extractPageText(html, 'https://example.com/page');
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(1_000);
    expect(page.text === text).toBe(true);
    expect(page.title).toBe('');
    expect(page.imageUrls).toEqual([]);
  });
});

type DecodedResult = { title: string; url: string; snippet: string };
const decoded = (title: string, url: string, snippet = ''): DecodedResult => ({ title, url, snippet });

describe('search result markup rules', () => {
  // Each row pins one rule for how result blocks, links and snippets are matched.
  const link = (href: string, title = 'T') => `<a class="result__a" href="${href}">${title}</a>`;
  const url = (name: string) => `https://example.com/${name}`;
  const only = (name: string, title = 'T', snippet = '') => [decoded(title, url(name), snippet)];
  const rules: Array<[string, string, DecodedResult[], number?]> = [
    ['a > inside a class value does not end the opening tag', `<div class="result>x">${link(url('a'), 'One')}</div>`, only('a', 'One')],
    ['a block starts after the opening tag, not after a > inside its class value', `<div class="result><a " class="result__a" href="${url('x')}">T</a>`, []],
    ['either quote type closes a quoted value', `<div class="result'><a class="result__a" href='${url('b')}">Two</a></div>`, only('b', 'Two')],
    ['"results" is not a result class', `<div class="results">${link(url('c'))}</div>`, []],
    ['"result_x" is not a result class', `<div class="result_x">${link(url('c'))}</div>`, []],
    ['"xresult" is not a result class', `<div class="xresult">${link(url('c'))}</div>`, []],
    ['"my-result" is a result class', `<div class="my-result">${link(url('c'))}</div>`, only('c')],
    ['a tag name that only starts with div opens a result', `<divx class="result">${link(url('h'))}</divx>`, only('h')],
    ['an attribute name that only ends in class counts', `<div data-class="result"><a data-class="result__a" data-href="${url('j')}">T</a></div>`, only('j')],
    ['an unquoted class value does not count', `<div class=result>${link(url('x'))}</div>`, []],
    ['an unquoted class value does not count, even when a quote follows later', `<div class=x result data="y">${link(url('x'))}</div>`, []],
    ['a space before = is not an attribute', `<div class ="result">${link(url('x'))}</div>`, []],
    ['a space after = is not an attribute', `<div class= "result">${link(url('x'))}</div>`, []],
    ['an empty class value is not the text up to the next quote', `<div class="" result="x">${link(url('x'))}</div>`, []],
    ['tags, attributes and values match in any letter case', `<DIV CLASS="RESULT"><A CLASS="RESULT__A" HREF="${url('i')}">T</A><DIV CLASS="RESULT__SNIPPET">S</DIV></DIV>`, only('i', 'T', 'S')],
    ['single quotes work like double quotes', `<div class='result'><a class='result__a' href='${url('v')}'>T</a><div class='result__snippet'>S</div></div>`, only('v', 'T', 'S')],
    ['attributes may be on other lines', `<div\nid="a"\nclass="result">\n<a\nid="b"\nclass="result__a"\nhref="${url('u')}">T</a></div>`, only('u')],
    ['an opening tag with no > after it is not an opening tag', `${link(url('z'))}<div class="result"`, []],
    ['a class needs a character before it', `<divclass="result">${link(url('t'))}</div>`, []],
    ['an opening tag ends at the first >, even one inside a later tag', `<div class="result" <a class="result__a" href="${url('r')}">T</a>`, []],
    ['a class in another tag does not open a result', `<div id="a"><span class="result"></span>${link(url('y'))}</div>`, []],
    ['the last class attribute of an opening tag decides: organic', `<div class="result result--ad" class="result">${link(url('o'))}</div>`, only('o')],
    ['the last class attribute of an opening tag decides: advertisement', `<div class="result" class="result result--ad">${link(url('o'))}</div>`, []],
    ['a block ends at the next opening tag', `<div class="result">First<div class="result">${link(url('n'))}`, only('n')],
    ['a block runs up to the next opening tag', `<div class="result">${link(url('a'), 'A')}<div class="result">${link(url('b'), 'B')}</div>`, [decoded('A', url('a')), decoded('B', url('b'))]],
    ['an advertising block is skipped', `<div class="result result--ad">${link(url('ad'))}</div>`, []],
    ['the advertising class matches in any letter case', `<div class="RESULT RESULT--AD">${link(url('ad'))}</div>`, []],
    ['"result--ads" is not the advertising class', `<div class="result result--ads">${link(url('s'))}</div>`, only('s')],
    ['a longer word ending in "result--ad" is not the advertising class', `<div class="result myresult--ad">${link(url('l'))}</div>`, only('l')],
    ['an opening tag right after a skipped advertisement opens a result', `<div class="result result--ad"><div class="result">${link(url('b'))}</div></div>`, only('b')],
    ['"result__a2" is not a link class', `<div class="result"><a class="result__a2" href="${url('c')}">T</a></div>`, []],
    ['"result__a-y" is a link class', `<div class="result"><a class="x result__a-y" href="${url('c')}">T</a></div>`, only('c')],
    ['"xresult__a" is not a link class', `<div class="result"><a class="xresult__a" href="${url('c')}">T</a></div>`, []],
    ['a href before the class is not the link', `<div class="result"><a href="${url('d')}" class="result__a">T</a></div>`, []],
    ['a href directly after the class closing quote is not found', `<div class="result"><a class="result__a"href="${url('e')}">T</a></div>`, []],
    ['a class and a href in different tags are not a link', `<div class="result"><a class="result__a">T</a><a href="${url('f')}">U</a></div>`, []],
    ['a class needs a character before it in a link tag too', `<div class="result"><aclass="result__a" href="${url('t')}">T</a></div>`, []],
    ['the last href of the tag is the link', `<div class="result"><a class="result__a" href="${url('first')}" href="${url('last')}">T</a></div>`, only('last')],
    ['an empty href is passed over for a later one', `<div class="result"><a class="result__a" href="" href="${url('g')}">T</a></div>`, only('g')],
    ['a link whose only href is empty is not a link', '<div class="result"><a class="result__a" href="" title="x">T</a></div>', []],
    ['a > inside a link class value does not end the link tag', `<div class="result"><a class="result__a >" href="${url('g')}">T</a></div>`, only('g')],
    ['a > inside an href value does not end the link tag', `<div class="result">${link(url('g>x'))}</div>`, only('g%3Ex')],
    ['a tag name that only starts with a opens a link', `<div class="result"><abbr class="result__a" href="${url('h')}">T</a></div>`, only('h')],
    ['the title ends at the first closing tag in any letter case', `<div class="result"><a class="result__a" href="${url('k')}">A<b>B</b></A>C</a></div>`, only('k', 'A B')],
    ['a closing tag before the link does not end its title', `<div class="result"></a>${link(url('t'), 'Title')}</div>`, only('t', 'Title')],
    ['a link with no title is still a result', `<div class="result"><a class="result__a" href="${url('k')}"></a></div>`, only('k', '')],
    ['a link with no closing tag is not a link', `<div class="result"><a class="result__a" href="${url('k')}">T</div>`, []],
    ['a closing tag before the link tag ends does not close it', `<div class="result"></a><a class="result__a" href="${url('l')}">T`, []],
    ['a link start tag with no > is not a link', `<div class="result"><a class="result__a" href="${url('m')}"`, []],
    ['a link start tag with no > is not a link after an earlier closing tag', `<div class="result"></a><a class="result__a" href="${url('m')}"`, []],
    ['only the first link of a block is used', `<div class="result">${link(url('o1'), 'One')}${link(url('o2'), 'Two')}</div>`, only('o1', 'One')],
    ['a refused first link is not replaced by a later one', `<div class="result">${link('https://127.0.0.1/', 'Bad')}${link(url('p'), 'Good')}</div>`, []],
    ['an anchor snippet may be closed by a closing div', `<div class="result">${link(url('s'))}<a class="result__snippet" href="x">Text</div>`, only('s', 'T', 'Text')],
    ['a div snippet may be closed by a closing anchor', `<div class="result">${link(url('s'))}<div class="result__snippet">Text</a>`, only('s', 'T', 'Text')],
    ['a snippet may come before the link', `<div class="result"><div class="result__snippet">Before</div>${link(url('s'))}</div>`, only('s', 'T', 'Before')],
    ['the first snippet is used', `<div class="result">${link(url('s'))}<div class="result__snippet">One</div><div class="result__snippet">Two</div></div>`, only('s', 'T', 'One')],
    ['a snippet with no closing tag is empty', `<div class="result">${link(url('s'))}<div class="result__snippet">Text`, only('s')],
    ['a snippet start tag with no > is empty', `<div class="result">${link(url('s'))}<div class="result__snippet"`, only('s')],
    ['an empty snippet ends at its own closing tag', `<div class="result">${link(url('s'))}<div class="result__snippet"></div>Next</div>`, only('s')],
    ['a > inside a snippet class value does not end the snippet tag', `<div class="result">${link(url('s'))}<div class="result__snippet >">Text</div></div>`, only('s', 'T', 'Text')],
    ['"xresult__snippet" is not a snippet class', `<div class="result">${link(url('s'))}<div class="xresult__snippet">Text</div></div>`, only('s')],
    ['"result__snippets" is not a snippet class', `<div class="result">${link(url('s'))}<div class="result__snippets">Text</div></div>`, only('s')],
    ['a span is not a snippet tag', `<div class="result">${link(url('s'))}<span class="result__snippet">Text</span></div>`, only('s')],
    ['a tag name that only starts with a opens a snippet', `<div class="result">${link(url('s'))}<article class="result__snippet">Text</div>`, only('s', 'T', 'Text')],
    [
      'the number of results is bounded',
      ['a', 'b', 'c'].map((name) => `<div class="result">${link(url(name), name)}<div class="result__snippet">${name}</div>`).join(''),
      [decoded('a', url('a'), 'a'), decoded('b', url('b'), 'b')],
      2,
    ],
  ];

  it.each(rules)('%s', (_name, html, expected, limit = 5) => {
    expect(decodeSearchResults(html, limit)).toEqual(expected);
  });
});

describe('hostile search bodies', () => {
  // A pattern that retries every tag start against every later attribute is cubic on the first unit
  // below and quadratic on several others. Rows marked cap also run at 2 MiB, the most the helper
  // reads, where one extra scan per tag or per block costs seconds.
  const SIZE = 256 * 1024;
  const CAP = 2 * 1024 * 1024;
  const repeated = (unit: string, size: number) => unit.repeat(Math.ceil(size / unit.length));
  const OPEN = '<div class="result">';
  const LINK = `${OPEN}<a class="result__a" href="https://example.org/y">t</a>`;
  const GOOD = `${LINK}<a class="result__snippet" href="x">Good snippet</a></div>`;
  const linked = decoded('t', 'https://example.org/y');
  const good = decoded('t', 'https://example.org/y', 'Good snippet');

  // An ordinary results page: a layered result whose link is a redirect with an entity in its
  // title, an advertisement, and a result whose snippet is a div.
  const PAGE = [
    '<div id="links" class="results">',
    '<div class="result results_links results_links_deep web-result">',
    '<div class="links_main links_deep result__body">',
    '<h2 class="result__title"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fone&amp;rut=abc">First &amp; <b>best</b></a></h2>',
    '<a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fone&amp;rut=abc">Snippet <b>one</b> text</a>',
    '</div></div>',
    '<div class="result results_links result--ad"><a class="result__a" href="https://duckduckgo.com/y.js?ad_domain=ads.example">Ad</a></div>',
    '<div class="result results_links web-result"><h2 class="result__title"><a class="result__a" href="https://example.net/two">Second</a></h2><div class="result__snippet">Snippet two</div></div>',
    '</div>',
  ].join('\n');
  const pageResults = [
    decoded('First & best', 'https://example.com/one', 'Snippet one text'),
    decoded('Second', 'https://example.net/two', 'Snippet two'),
  ];

  type Shape = {
    name: string;
    unit: string;
    prefix?: string;
    suffix?: string;
    own?: DecodedResult[];
    cap?: boolean;
  };
  const shapes: Shape[] = [
    { name: 'result opening tags that never end', unit: '<div class="result" ' },
    { name: 'result opening tags that end in the wrong quote', unit: '<div class="result\' ' },
    { name: 'a result, then opening tags that never end', prefix: GOOD, unit: '<div class="result" ', own: [good] },
    { name: 'div tags with no > until the end', unit: '<div ', suffix: '>', cap: true },
    { name: 'a result, then div tags with another class', prefix: OPEN, unit: '<div class="x" ' },
    { name: 'divx tags with no > until the end', unit: '<divx ', suffix: '>' },
    { name: 'adjacent result opening tags', unit: OPEN, cap: true },
    { name: 'adjacent advertising blocks', unit: '<div class="result result--ad">', cap: true },
    { name: 'result blocks without a link', unit: '<div class="result">x</div>', cap: true },
    { name: 'result blocks whose link is refused', unit: `${OPEN}<a class="result__a" href="javascript:x">t</a></div>` },
    { name: 'advertising blocks with a link', unit: '<div class="result result--ad"><a class="result__a" href="https://example.org/ad">t</a></div>' },
    { name: 'link tags that never end', prefix: OPEN, unit: '<a class="result__a" ', cap: true },
    { name: 'link tags that end only at the last character', prefix: OPEN, unit: '<a class="result__a" ', suffix: '>' },
    { name: 'anchor tags with no class', prefix: OPEN, unit: '<a ' },
    { name: 'hrefs that never close', prefix: OPEN, unit: '<a class="result__a" href="', cap: true },
    { name: 'link tags with an href that never end', prefix: OPEN, unit: '<a class="result__a" href="x" ', cap: true },
    { name: 'one link class value of many words', prefix: `${OPEN}<a class="`, unit: 'result__a ', suffix: '"' },
    { name: 'one link tag with many class attributes', prefix: `${OPEN}<a `, unit: 'class="result__a" ', cap: true },
    { name: 'one link tag with many href attributes', prefix: `${OPEN}<a class="result__a" `, unit: 'href="x" ', cap: true },
    {
      name: 'one link tag alternating class and href',
      prefix: `${OPEN}<a `,
      unit: 'class="result__a" href="x" ',
      suffix: '></a>',
      own: [decoded('', 'https://html.duckduckgo.com/x')],
      cap: true,
    },
    { name: 'snippet tags that never end', prefix: LINK, unit: '<div class="result__snippet" ', own: [linked], cap: true },
    { name: 'anchor tags after a link', prefix: LINK, unit: '<a ', own: [linked] },
    { name: 'one snippet class value of many words', prefix: `${LINK}<div class="`, unit: 'result__snippet ', suffix: '"', own: [linked] },
    { name: 'one snippet tag with many class attributes', prefix: `${LINK}<div `, unit: 'class="result__snippet" ', own: [linked], cap: true },
  ];
  const rows = shapes.flatMap(({ name, unit, prefix = '', suffix = '', own = [], cap = false }) => (
    (cap ? [SIZE, CAP] : [SIZE]).map((size): [string, string, DecodedResult[]] => [
      `${name} at ${size / 1024} KiB`,
      `${prefix}${repeated(unit, size)}${suffix}`,
      own,
    ])
  ));

  it('decodes an ordinary results page', () => {
    expect(decodeSearchResults(PAGE, 5)).toEqual(pageResults);
  });

  // A stalled process can slow one call past the bound, but a scan that retries stays slow on every
  // attempt, so a row passes when any of up to three attempts is fast. An attempt that itself takes
  // five seconds or more ends the loop, whatever an earlier attempt took.
  const fastestOf = <T>(run: () => T, now: () => number = () => performance.now()) => {
    let result!: T;
    let fastest = Infinity;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const start = now();
      result = run();
      const took = now() - start;
      fastest = Math.min(fastest, took);
      if (fastest < 1_000 || took >= 5_000) break;
    }
    return { result, elapsed: fastest };
  };
  const timedDecode = (page: string) => {
    const { result, elapsed } = fastestOf(() => decodeSearchResults(page, 5));
    return { results: result, elapsed };
  };

  describe('fastestOf', () => {
    const scripted = (durations: number[]) => {
      let clock = 0;
      let calls = 0;
      return {
        run: () => {
          clock += durations[calls];
          calls += 1;
          return calls;
        },
        now: () => clock,
        calls: () => calls,
      };
    };

    it.each([
      [4_999, 3, 100],
      [5_000, 2, 1_500],
      [6_000, 2, 1_500],
    ])('after a 1.5 s attempt, a %i ms attempt leads to %i attempts in all and a fastest of %i ms', (middle, calls, fastest) => {
      const timer = scripted([1_500, middle, 100]);
      expect(fastestOf(timer.run, timer.now)).toEqual({ result: calls, elapsed: fastest });
      expect(timer.calls()).toBe(calls);
    });

    it('retries attempts that are slow but under five seconds, up to three, and reports the fastest', () => {
      const timer = scripted([2_000, 1_500, 1_700, 100]);
      expect(fastestOf(timer.run, timer.now)).toEqual({ result: 3, elapsed: 1_500 });
      expect(timer.calls()).toBe(3);
    });

    it('stops at the first attempt under a second', () => {
      const timer = scripted([300, 100]);
      expect(fastestOf(timer.run, timer.now)).toEqual({ result: 1, elapsed: 300 });
      expect(timer.calls()).toBe(1);
    });

    it('accepts a later fast attempt after a slower one', () => {
      const timer = scripted([1_500, 800, 100]);
      expect(fastestOf(timer.run, timer.now)).toEqual({ result: 2, elapsed: 800 });
      expect(timer.calls()).toBe(2);
    });
  });

  it('drops a result link whose host is a run of dots, in well under a second, and keeps the results beside it', () => {
    const host = '.'.repeat(100_000);
    const { results, elapsed } = timedDecode(`${PAGE}${OPEN}<a class="result__a" href="https://${host}x/">t</a></div>`);
    expect(elapsed).toBeLessThan(1_000);
    expect(results).toEqual(pageResults);
  });

  it.each(rows)('decodes %s in well under a second, alone and beside a results page', (_label, html, own) => {
    const pages: Array<[string, DecodedResult[]]> = [
      [html, own],
      [`${PAGE}${html}`, [...pageResults, ...own]],
      [`${html}${PAGE}`, [...own, ...pageResults]],
    ];
    for (const [page, expected] of pages) {
      const { results, elapsed } = timedDecode(page);
      expect(elapsed).toBeLessThan(1_000);
      expect(results).toEqual(expected);
    }
  });
});
