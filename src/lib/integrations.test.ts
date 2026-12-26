import { afterEach, describe, expect, it, vi } from 'vitest';
import { detectPlatform, integrations, renderSnippet, type Integration } from './integrations';

const STATUSES = new Set(['verified', 'community', 'research-needed']);
const CATEGORIES = new Set(['editor', 'cli', 'sdk', 'agent', 'chat-ui', 'proxy']);
const LANGUAGES = new Set(['shell', 'powershell', 'json', 'javascript', 'python', 'yaml', 'text']);

function allSnippets(integration: Integration) {
  return [...integration.snippets.windows, ...integration.snippets.unix];
}

describe('integration catalog', () => {
  it('has unique ids and only known statuses, categories and snippet languages', () => {
    const ids = integrations.map((integration) => integration.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const integration of integrations) {
      expect(STATUSES.has(integration.status), integration.id).toBe(true);
      expect(CATEGORIES.has(integration.category), integration.id).toBe(true);
      expect(integration.name.trim(), integration.id).not.toBe('');
      expect(integration.description.trim(), integration.id).not.toBe('');
      for (const snippet of allSnippets(integration)) {
        expect(LANGUAGES.has(snippet.language), `${integration.id}: ${snippet.label}`).toBe(true);
        expect(snippet.body.trim(), `${integration.id}: ${snippet.label}`).not.toBe('');
      }
    }
  });

  it('offers snippets for both operating systems', () => {
    for (const integration of integrations) {
      expect(integration.snippets.windows.length, integration.id).toBeGreaterThan(0);
      expect(integration.snippets.unix.length, integration.id).toBeGreaterThan(0);
    }
  });

  it('substitutes every template token and leaves no unknown placeholder behind', () => {
    for (const integration of integrations) {
      for (const snippet of allSnippets(integration)) {
        const rendered = renderSnippet(snippet.body, 'http://127.0.0.1:5272/v1', 'my-model');
        expect(rendered, `${integration.id}: ${snippet.label}`).not.toMatch(/\{(?:ENDPOINT|MODEL)\}/);
        expect(rendered, `${integration.id}: ${snippet.label}`).not.toMatch(/\{[A-Z][A-Z_]+\}/);
      }
    }
  });

  it('never pins a tested client version on a tool that was not verified, and explains its limits', () => {
    for (const integration of integrations) {
      if (integration.status === 'verified') continue;
      expect(integration.testedWith, integration.id).toBeUndefined();
      expect((integration.limitations ?? []).length, integration.id).toBeGreaterThan(0);
    }
  });

  it('links upstream docs over https only', () => {
    for (const integration of integrations) {
      if (!integration.docsUrl) continue;
      expect(integration.docsUrl, integration.id).toMatch(/^https:\/\//);
    }
  });

  it('covers the OpenAI-compatible clients Flint documents', () => {
    const ids = new Set(integrations.map((integration) => integration.id));
    for (const id of [
      'generic-openai',
      'continue-dev',
      'curl-smoke-test',
      'dotnet-meai',
      'open-webui',
      'aider',
      'langchain-python',
      'litellm-proxy',
    ]) {
      expect(ids.has(id), id).toBe(true);
    }
  });

  it('shows the Continue chat model in the current YAML format and the older JSON format', () => {
    const continueDev = integrations.find((integration) => integration.id === 'continue-dev')!;
    const labels = continueDev.snippets.unix.map((snippet) => snippet.label);
    expect(labels.some((label) => /config\.yaml/.test(label))).toBe(true);
    expect(labels.some((label) => /config\.json/.test(label))).toBe(true);
    const yaml = renderSnippet(continueDev.snippets.unix[0].body, 'http://127.0.0.1:5272/v1', 'qwen');
    expect(yaml).toContain('apiBase: http://127.0.0.1:5272/v1');
    expect(yaml).toContain('model: qwen');
  });
});

describe('recipes that open or reach the endpoint', () => {
  const recipe = (id: string) => integrations.find((integration) => integration.id === id)!;

  it('binds the LiteLLM proxy to loopback and warns about reaching Flint through it', () => {
    const litellm = recipe('litellm-proxy');
    const run = allSnippets(litellm).find((snippet) => snippet.label === 'Run')!;
    // LiteLLM listens on 0.0.0.0 by default, and Flint treats the proxy as a local caller.
    expect(run.body).toMatch(/litellm .*--host 127\.0\.0\.1/);
    expect((litellm.limitations ?? []).join(' ')).toMatch(/master key/);
  });

  it('keeps the line breaks of shell snippets that continue a command with a backslash', () => {
    // In a plain template literal a backslash before a newline joins the two lines, which
    // leaves the recipe showing a single long command.
    const curl = recipe('curl-smoke-test').snippets.unix[0].body;
    expect(curl).toMatch(/\/chat\/completions \\\n {2}-H .* \\\n {2}-d /);
    const docker = recipe('open-webui').snippets.unix.find((snippet) => /docker run/.test(snippet.body))!.body;
    expect(docker).toMatch(/docker run .* \\\n {2}-v \S+ \\\n {2}--add-host=\S+ \\\n {2}-e .* \\\n {2}-e .* \\\n {2}ghcr\.io/);
  });

  it('continues Windows commands without a bash backslash, which PowerShell passes through as an argument', () => {
    for (const integration of integrations) {
      for (const snippet of integration.snippets.windows) {
        expect(snippet.body, `${integration.id}: ${snippet.label}`).not.toMatch(/\\\n/);
      }
    }
  });

  it('continues the Windows Docker command with PowerShell backticks, never a bash backslash', () => {
    const docker = recipe('open-webui').snippets.windows.find((snippet) => /docker run/.test(snippet.body))!;
    expect(docker.language).toBe('powershell');
    expect(docker.body).toMatch(/docker run .* `\n {2}-v \S+ `\n {2}--add-host=\S+ `\n {2}-e .* `\n {2}-e .* `\n {2}ghcr\.io/);
    expect(docker.body).not.toContain('\\');
  });

  it('publishes the Open WebUI container on loopback only, keeps its data in a volume and points it at the host from inside the container', () => {
    for (const os of ['windows', 'unix'] as const) {
      const docker = recipe('open-webui').snippets[os].find((snippet) => /docker run/.test(snippet.body))!.body;
      expect(docker, os).toContain('-p 127.0.0.1:3000:8080');
      expect(docker, os).toContain('-v open-webui:/app/backend/data');
      expect(renderSnippet(docker, 'http://127.0.0.1:5272/v1'), os).toContain('OPENAI_API_BASE_URL="http://host.docker.internal:5272/v1"');
    }
    // The Admin Settings snippet must give a Docker user the container URL too, not leave it to the notes.
    for (const os of ['windows', 'unix'] as const) {
      const connection = recipe('open-webui').snippets[os][0].body;
      expect(renderSnippet(connection, 'http://127.0.0.1:5272/v1'), os).toMatch(
        /URL:\s+http:\/\/127\.0\.0\.1:5272\/v1\n\s+\(Open WebUI in Docker: http:\/\/host\.docker\.internal:5272\/v1\)/,
      );
    }
    const limitations = (recipe('open-webui').limitations ?? []).join(' ');
    expect(limitations).toMatch(/first account that registers its administrator/);
    expect(limitations).toMatch(/keeps its data, including the administrator account, in the open-webui volume/);
    // The gateway refuses a non-loopback Host on a loopback bind, so the text states that outcome.
    expect(limitations).toMatch(/loopback bind does not serve a request addressed to that name: it answers 421 Misdirected Request/);
    expect(limitations).toMatch(/Linux Docker Engine.*loopback-only service does not answer/);
    expect(limitations).toMatch(/only for a request from this computer addressed by a loopback name/);
    expect(limitations).toMatch(/widen the bind in Settings → Network.*no authentication/);
  });

  it('labels the unrun Continue YAML snippet without a verified card badge', () => {
    const continueDev = recipe('continue-dev');
    const yaml = continueDev.snippets.unix.find((snippet) => snippet.language === 'yaml')!;
    expect(yaml.label).toMatch(/not yet run against a real install/);
    expect(continueDev.status).not.toBe('verified');
  });

  it('names the package that provides the .NET function-invocation builder', () => {
    // UseFunctionInvocation lives in Microsoft.Extensions.AI, which the OpenAI package does not bring in.
    expect((recipe('dotnet-meai').limitations ?? []).join(' ')).toContain('dotnet add package Microsoft.Extensions.AI)');
  });

  it('warns wherever a model is picked from the list that the list can name builds that are not downloaded', () => {
    const notDownloaded = /not downloaded|are not\b/i;
    expect(recipe('open-webui').snippets.unix[0].body).toMatch(notDownloaded);
    expect(recipe('curl-smoke-test').limitations?.join(' ')).toMatch(notDownloaded);
  });

  it('sends the PowerShell smoke-test body as UTF-8 bytes', () => {
    const smoke = recipe('curl-smoke-test').snippets.windows[0].body;
    expect(smoke).toContain('[System.Text.Encoding]::UTF8.GetBytes($body)');
    expect(smoke).toContain('charset=utf-8');
  });
});

describe('renderSnippet', () => {
  it('falls back to a visible placeholder endpoint and the default model hint', () => {
    expect(renderSnippet('{ENDPOINT} {MODEL}', '')).toBe(
      'http://localhost:PORT/v1 your-loaded-model-alias',
    );
  });

  it('rewrites only a loopback host for a container, and keeps any other host', () => {
    for (const loopback of ['http://127.0.0.1:5272/v1', 'http://localhost:5272/v1', 'http://[::1]:5272/v1', 'http://0.0.0.0:5272/v1']) {
      expect(renderSnippet('{CONTAINER_ENDPOINT}', loopback)).toBe('http://host.docker.internal:5272/v1');
    }
    expect(renderSnippet('{CONTAINER_ENDPOINT}', 'http://192.168.1.20:5272/v1')).toBe('http://192.168.1.20:5272/v1');
    expect(renderSnippet('{CONTAINER_ENDPOINT} {ENDPOINT}', 'http://127.0.0.1:5272/v1'))
      .toBe('http://host.docker.internal:5272/v1 http://127.0.0.1:5272/v1');
    expect(renderSnippet('{CONTAINER_ENDPOINT}', '')).toBe('http://host.docker.internal:PORT/v1');
  });
});

describe('detectPlatform', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['a Windows platform string', { platform: 'Win32', userAgent: '' }, 'windows'],
    ['a Windows user agent', { platform: '', userAgent: 'Mozilla/5.0 (Windows NT 10.0)' }, 'windows'],
    ['macOS', { platform: 'MacIntel', userAgent: 'Mozilla/5.0 (Macintosh)' }, 'unix'],
    ['Linux', { platform: 'Linux x86_64', userAgent: 'X11' }, 'unix'],
  ])('reports %s', (_label, navigatorValue, expected) => {
    vi.stubGlobal('navigator', navigatorValue);
    expect(detectPlatform()).toBe(expected);
  });

  it('falls back to unix without a navigator', () => {
    vi.stubGlobal('navigator', undefined);
    expect(detectPlatform()).toBe('unix');
  });
});
