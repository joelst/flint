import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isRuntimeSmokeSuccessful } from './runtime-smoke-result.cjs';
import { runPackagedSmoke } from './smoke-packaged-runtime.cjs';

describe('runPackagedSmoke', () => {
  const dirs = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  function tempDir() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flint-smoke-run-'));
    dirs.push(dir);
    return dir;
  }

  it('launches the app with the smoke flag and no Node directory on PATH', () => {
    const withNode = tempDir();
    const without = tempDir();
    fs.writeFileSync(path.join(withNode, process.platform === 'win32' ? 'node.exe' : 'node'), '');
    const launches = [];
    runPackagedSmoke({
      exe: process.execPath,
      env: { PATH: [withNode, without].join(path.delimiter) },
      spawn: (exe, args, options) => {
        launches.push({ exe, env: options.env });
        return { status: 0, stdout: '', stderr: '[flint] runtime smoke: ready' };
      },
      log: () => {},
    });
    expect(launches).toHaveLength(1);
    expect(launches[0].exe).toBe(process.execPath);
    expect(launches[0].env.FLINT_RUNTIME_SMOKE).toBe('1');
    expect(launches[0].env.PATH).toBe(without);
  });

  it('names the missing PATH Node when the runtime never becomes ready', () => {
    const timedOut = {
      status: 1,
      stdout: '',
      stderr: '[flint] runtime smoke: timed out waiting for ready',
    };
    expect(() =>
      runPackagedSmoke({ exe: process.execPath, env: {}, spawn: () => timedOut, log: () => {} }),
    ).toThrow(/No Node was on PATH/);
  });
});

describe('isRuntimeSmokeSuccessful', () => {
  it('requires an explicit ready result and a zero exit', () => {
    expect(
      isRuntimeSmokeSuccessful({
        status: 0,
        stdout: '',
        stderr: '[flint] runtime smoke: ready',
      }),
    ).toBe(true);
  });

  it('rejects a timeout even when the executable exits zero', () => {
    expect(
      isRuntimeSmokeSuccessful({
        status: 0,
        stdout: '',
        stderr: '[flint] runtime smoke: timed out waiting for ready',
      }),
    ).toBe(false);
  });

  it('rejects a ready message when the executable exits nonzero', () => {
    expect(
      isRuntimeSmokeSuccessful({
        status: 1,
        stdout: '',
        stderr: '[flint] runtime smoke: ready',
      }),
    ).toBe(false);
  });
});
