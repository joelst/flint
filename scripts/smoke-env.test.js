import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { envWithoutNodeOnPath } from './smoke-env.cjs';

const present =
  (...files) =>
  (file) =>
    files.includes(file);

describe('envWithoutNodeOnPath', () => {
  it('drops POSIX directories that hold node and keeps the others in order', () => {
    const env = { HOME: '/home/a', PATH: '/usr/bin:/opt/node/bin::/usr/local/bin:/opt/node/bin' };
    const { env: next, removed } = envWithoutNodeOnPath(env, {
      platform: 'linux',
      exists: present('/opt/node/bin/node'),
    });
    expect(next).toEqual({ HOME: '/home/a', PATH: '/usr/bin:/usr/local/bin' });
    expect(removed).toEqual(['/opt/node/bin']);
    expect(env.PATH).toBe('/usr/bin:/opt/node/bin::/usr/local/bin:/opt/node/bin');
  });

  it('scrubs every PATH spelling on Windows and keeps each key as written', () => {
    const env = {
      Path: 'C:\\Windows\\System32;"C:\\Program Files\\nodejs";"C:\\Program Files\\Git";C:\\tools',
      PATH: 'D:\\hostedtoolcache\\node\\22\\x64;C:\\tools',
      SystemRoot: 'C:\\Windows',
    };
    const { env: next, removed } = envWithoutNodeOnPath(env, {
      platform: 'win32',
      exists: present(
        'C:\\Program Files\\nodejs\\node.exe',
        'D:\\hostedtoolcache\\node\\22\\x64\\node.exe',
      ),
    });
    expect(next).toEqual({
      Path: 'C:\\Windows\\System32;"C:\\Program Files\\Git";C:\\tools',
      PATH: 'C:\\tools',
      SystemRoot: 'C:\\Windows',
    });
    expect(removed).toEqual(['C:\\Program Files\\nodejs', 'D:\\hostedtoolcache\\node\\22\\x64']);
  });

  it('keys on the executable the platform would launch, not on a directory name', () => {
    expect(
      envWithoutNodeOnPath({ Path: 'C:\\a' }, { platform: 'win32', exists: present('C:\\a\\node') })
        .env.Path,
    ).toBe('C:\\a');
    expect(
      envWithoutNodeOnPath({ PATH: '/a' }, { platform: 'linux', exists: present('/a/node.exe') })
        .env.PATH,
    ).toBe('/a');
    expect(
      envWithoutNodeOnPath({ PATH: '/opt/node' }, { platform: 'linux', exists: present() }).env.PATH,
    ).toBe('/opt/node');
    // A positive control: the same directory goes once the executable is there.
    expect(
      envWithoutNodeOnPath({ PATH: '/opt/node' }, { platform: 'linux', exists: present('/opt/node/node') })
        .env.PATH,
    ).toBe('');
  });

  describe('with a real filesystem', () => {
    const dirs = [];
    afterEach(() => {
      for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
    });

    it('drops the directory that contains the platform node executable', () => {
      const withNode = fs.mkdtempSync(path.join(os.tmpdir(), 'flint-smoke-env-'));
      const without = fs.mkdtempSync(path.join(os.tmpdir(), 'flint-smoke-env-'));
      dirs.push(withNode, without);
      fs.writeFileSync(path.join(withNode, process.platform === 'win32' ? 'node.exe' : 'node'), '');
      const key = process.platform === 'win32' ? 'Path' : 'PATH';
      const { env, removed } = envWithoutNodeOnPath({
        [key]: [withNode, without].join(path.delimiter),
      });
      expect(env[key]).toBe(without);
      expect(removed).toEqual([withNode]);
    });
  });
});
