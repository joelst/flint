import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  describeNodeRuntimeForAbout,
  parseNodeVersion,
  isNodeVersionAtLeast,
  evaluateNodeProbe,
  formatNodeVersion,
  MIN_NODE_VERSION,
  buildNodeMissingMessage,
  buildNodeTooOldMessage,
  pickBestNodePreflightFailure,
  buildNodeProbeFailedMessage,
  formatSidecarStartupFailure,
} from './node-runtime';

describe('parseNodeVersion', () => {
  it('parses v-prefixed and plain versions', () => {
    expect(parseNodeVersion('v18.19.0')).toEqual({
      major: 18,
      minor: 19,
      patch: 0,
      raw: 'v18.19.0',
    });
    expect(parseNodeVersion('20.11.1\n')).toEqual({
      major: 20,
      minor: 11,
      patch: 1,
      raw: 'v20.11.1',
    });
  });

  it('returns null for garbage', () => {
    expect(parseNodeVersion('')).toBeNull();
    expect(parseNodeVersion('not a version')).toBeNull();
  });
});

describe('isNodeVersionAtLeast', () => {
  it('compares major/minor/patch against Node 22 floor', () => {
    expect(isNodeVersionAtLeast({ major: 22, minor: 0, patch: 0 })).toBe(true);
    expect(isNodeVersionAtLeast({ major: 22, minor: 1, patch: 0 })).toBe(true);
    expect(isNodeVersionAtLeast({ major: 24, minor: 0, patch: 0 })).toBe(true);
    expect(isNodeVersionAtLeast({ major: 20, minor: 20, patch: 2 })).toBe(false);
    expect(isNodeVersionAtLeast({ major: 18, minor: 19, patch: 0 })).toBe(false);
    expect(
      isNodeVersionAtLeast(
        { major: 22, minor: 0, patch: 0 },
        { major: 22, minor: 0, patch: 1 },
      ),
    ).toBe(false);
  });
});

describe('evaluateNodeProbe', () => {
  it('accepts Node 22+ (security-supported floor)', () => {
    const r = evaluateNodeProbe({ stdout: 'v22.11.0' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.version.major).toBe(22);
  });

  it('rejects missing node (enoent)', () => {
    const r = evaluateNodeProbe({
      probeError: "Error: spawn node ENOENT",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe('NODE_MISSING');
      expect(r.message).toContain('nodejs.org');
      expect(r.message).toContain(formatNodeVersion(MIN_NODE_VERSION));
    }
  });

  it('rejects EOL and pre-22 versions', () => {
    for (const ver of ['v16.20.2', 'v18.19.0', 'v20.20.2']) {
      const r = evaluateNodeProbe({ stdout: ver });
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.code).toBe('NODE_TOO_OLD');
        expect(r.message).toContain(ver);
        expect(r.message).toContain('winget');
      }
    }
  });

  it('handles unrecognized output', () => {
    const r = evaluateNodeProbe({ stdout: 'weird' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('NODE_PROBE_FAILED');
  });
});

describe('guidance messages', () => {
  it('defaults to both-modes copy when no context', () => {
    const missing = buildNodeMissingMessage();
    expect(missing).toContain('Bundled runtime was not available');
    expect(missing).toContain('PATH');
    expect(missing).toContain('winget');
    expect(missing).toContain('brew');
    expect(missing).toContain('ensure:node');
  });

  it('uses bundled-only copy when only bundled was tried', () => {
    const viaFlag = buildNodeMissingMessage(undefined, { bundledOnly: true });
    expect(viaFlag).toContain('bundled Node');
    expect(viaFlag).toContain('reinstalling');
    expect(viaFlag).not.toContain('winget');
    expect(viaFlag).not.toContain('not found on PATH');

    const viaTried = buildNodeMissingMessage(undefined, { tried: ['bundled'] });
    expect(viaTried).toContain('bundled Node');
    expect(viaTried).not.toContain('winget');
  });

  it('uses PATH-only copy when only PATH was tried', () => {
    const pathOnly = buildNodeMissingMessage(undefined, { tried: ['path'] });
    expect(pathOnly).toContain('on your PATH');
    expect(pathOnly).toContain('Node.js was not found');
    expect(pathOnly).toContain('winget');
    expect(pathOnly).not.toContain('Bundled runtime was not available');
    expect(pathOnly).not.toContain('ensure:node');
  });

  it('mentions both when auto order failed', () => {
    const both = buildNodeMissingMessage(undefined, { tried: ['bundled', 'path'] });
    expect(both).toContain('Bundled runtime was not available');
    expect(both).toContain('PATH');
    expect(both).toContain('ensure:node');
  });

  it('too-old guidance still points at upgrade paths', () => {
    const old = buildNodeTooOldMessage({
      major: 16,
      minor: 0,
      patch: 0,
      raw: 'v16.0.0',
    });
    expect(old).toContain('too old');
    expect(old).toContain('nodejs.org');
    expect(old).toContain('ensure:node');
  });
});

describe('minimum Node version copy', () => {
  const floor = formatNodeVersion(MIN_NODE_VERSION);

  it('keeps the PATH floor out of the bundled runtime wording', () => {
    const bundledOnly = buildNodeMissingMessage(undefined, { tried: ['bundled'] });
    expect(bundledOnly).toContain('bundled Node.js runtime');
    expect(bundledOnly).not.toContain(floor);

    const both = buildNodeMissingMessage(undefined, { tried: ['bundled', 'path'] });
    const [first, second] = both.split('\n');
    expect(first).toContain('bundled Node.js runtime');
    expect(first).not.toContain(floor);
    expect(second).toContain(`Node.js ${floor}+ was not found on PATH`);

    // The floor belongs to the PATH fallback.
    expect(buildNodeMissingMessage(undefined, { tried: ['path'] })).toContain(`Node.js ${floor}+`);
  });

  it('does not offer a bundled Node.js at the PATH floor when the probe cannot be read', () => {
    const message = buildNodeProbeFailedMessage('boom');
    expect(message).toContain('bundled Node.js runtime');
    expect(message).toContain(`Node.js ${floor}+ on PATH`);
    expect(message).toContain('Details: boom');
  });
});

describe('describeNodeRuntimeForAbout', () => {
  const floor = formatNodeVersion(MIN_NODE_VERSION);
  const running = { major: 26, minor: 15, patch: 1, raw: 'v26.15.1' };

  it('labels a working runtime with the mode that started it', () => {
    expect(describeNodeRuntimeForAbout({ ok: true, version: running, mode: 'bundled' })).toEqual({
      label: 'v26.15.1 (bundled)',
      ok: true,
    });
    expect(describeNodeRuntimeForAbout({ ok: true, version: running, mode: 'path' })).toEqual({
      label: 'v26.15.1 (PATH)',
      ok: true,
    });
    expect(describeNodeRuntimeForAbout({ ok: true, version: running })).toEqual({
      label: 'v26.15.1',
      ok: true,
    });
  });

  it('keeps the PATH floor off the bundled runtime when nothing was found', () => {
    const result = describeNodeRuntimeForAbout({
      ok: false,
      code: 'NODE_MISSING',
      message: 'not found',
    });
    expect(result).toEqual({
      label: `Not found (bundled runtime unavailable; PATH needs ${floor}+)`,
      ok: false,
    });
    expect(result.label).not.toContain(`need ${floor}+`);
  });

  it('names the floor for a Node that was found but is too old', () => {
    expect(
      describeNodeRuntimeForAbout({
        ok: false,
        code: 'NODE_TOO_OLD',
        message: 'too old',
        found: { major: 20, minor: 1, patch: 0, raw: 'v20.1.0' },
      }),
    ).toEqual({ label: `v20.1.0 (need ${floor}+)`, ok: false });
  });

  it('is what the About page renders (+page.svelte is not type-checked)', () => {
    const page = readFileSync(join(process.cwd(), 'src', 'routes', '+page.svelte'), 'utf8');
    const sdk = readFileSync(join(process.cwd(), 'src', 'lib', 'sdk.ts'), 'utf8');
    // A dropped import would be swallowed by refreshNodeAboutLine's catch and show "Unknown".
    expect(page).toMatch(/import\s*\{[^}]*\bdescribeNodeRuntimeForAbout\b[^}]*\}\s*from\s*"\$lib\/sdk"/);
    expect(sdk).toMatch(/export\s*\{[^}]*\bdescribeNodeRuntimeForAbout\b[^}]*\}\s*from\s*'\.\/node-runtime'/);
    expect(page).toContain('describeNodeRuntimeForAbout(await ensureNodeRuntime())');
    expect(page).not.toContain('; bundled or PATH)');
  });
});

describe('formatSidecarStartupFailure', () => {
  const base = {
    stdoutEventFired: false,
    stderrLines: [] as string[],
    closeData: null,
    commandError: null,
    activeNodeMode: 'bundled' as const,
  };

  it('shows the sidecar error instead of blaming the Node binary for "not found" in stderr', () => {
    const message = formatSidecarStartupFailure({
      ...base,
      stderrLines: [
        '(node:4120) ExperimentalWarning: an unrelated earlier line',
        'Error: foundry_local.dll not found at C:\\Flint\\resources',
      ],
      closeData: { code: 1 },
    });
    expect(message).toBe(
      'Sidecar did not emit ready signal (stdout listener fired: false, exit code: 1, ' +
        'last stderr: Error: foundry_local.dll not found at C:\\Flint\\resources)',
    );
    expect(message).not.toContain('nodejs.org');
  });

  it('does not read a failed child spawn in stderr as a missing Node', () => {
    const message = formatSidecarStartupFailure({
      ...base,
      stderrLines: ['Error: spawn powershell.exe ENOENT'],
      closeData: { code: 1, signal: 'SIGTERM' },
    });
    expect(message).toContain('last stderr: Error: spawn powershell.exe ENOENT');
    expect(message).toContain('signal: SIGTERM');
    expect(message).not.toContain('bundled Node.js');
  });

  it.each([
    'Could not start the runtime: spawn node ENOENT',
    'node: command not found',
    "'node' is not recognized as an internal or external command",
    'failed to find sidecar node',
    'sidecar binary is missing',
  ])('still reports a missing Node when the native error says so: %s', (commandError) => {
    expect(formatSidecarStartupFailure({ ...base, commandError })).toBe(
      buildNodeMissingMessage(undefined, { bundledOnly: true, tried: ['bundled'] }),
    );
  });

  it('describes both runtimes when no Node mode had been selected', () => {
    expect(
      formatSidecarStartupFailure({
        ...base,
        activeNodeMode: null,
        commandError: 'program not found',
      }),
    ).toBe(buildNodeMissingMessage(undefined, { tried: ['bundled', 'path'] }));
  });

  it('keeps a non-missing native error visible alongside the exit details', () => {
    expect(
      formatSidecarStartupFailure({
        ...base,
        stdoutEventFired: true,
        commandError: 'The runtime pipe closed',
        closeData: { code: null },
      }),
    ).toBe(
      'Sidecar did not emit ready signal (stdout listener fired: true, ' +
        'shell error: The runtime pipe closed, exit code: unknown)',
    );
  });
});

describe('pickBestNodePreflightFailure', () => {
  const missingBundled = {
    ok: false as const,
    code: 'NODE_MISSING' as const,
    message: 'bundled missing',
    mode: 'bundled' as const,
  };
  const missingPath = {
    ok: false as const,
    code: 'NODE_MISSING' as const,
    message: 'path missing',
    mode: 'path' as const,
  };
  const tooOldPath = {
    ok: false as const,
    code: 'NODE_TOO_OLD' as const,
    message: buildNodeTooOldMessage({
      major: 18,
      minor: 0,
      patch: 0,
      raw: 'v18.0.0',
    }),
    mode: 'path' as const,
    found: { major: 18, minor: 0, patch: 0, raw: 'v18.0.0' },
  };
  const probeFailed = {
    ok: false as const,
    code: 'NODE_PROBE_FAILED' as const,
    message: 'weird probe',
    mode: 'bundled' as const,
  };

  it('prefers NODE_TOO_OLD over NODE_MISSING', () => {
    const r = pickBestNodePreflightFailure(
      [missingBundled, tooOldPath],
      ['bundled', 'path'],
    );
    expect(r.code).toBe('NODE_TOO_OLD');
    expect(r.message).toContain('too old');
    expect(r.found?.raw).toBe('v18.0.0');
  });

  it('prefers NODE_PROBE_FAILED over NODE_MISSING', () => {
    const r = pickBestNodePreflightFailure(
      [probeFailed, missingPath],
      ['bundled', 'path'],
    );
    expect(r.code).toBe('NODE_PROBE_FAILED');
    expect(r.message).toBe('weird probe');
  });

  it('rewrites NODE_MISSING with full tried modes', () => {
    const r = pickBestNodePreflightFailure(
      [missingBundled, missingPath],
      ['bundled', 'path'],
    );
    expect(r.code).toBe('NODE_MISSING');
    expect(r.message).toContain('Bundled runtime was not available');
    expect(r.message).toContain('PATH');
  });

  it('returns empty-set as NODE_MISSING with tried context', () => {
    const r = pickBestNodePreflightFailure([], ['path']);
    expect(r.code).toBe('NODE_MISSING');
    expect(r.message).toContain('on your PATH');
  });
});
