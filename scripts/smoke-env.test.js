import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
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
    // A positive control: the same directory goes once the executable is there. Emptying a POSIX
    // PATH would leave one empty entry, which is the current directory, so it points at nothing.
    expect(
      envWithoutNodeOnPath({ PATH: '/opt/node' }, { platform: 'linux', exists: present('/opt/node/node') })
        .env.PATH,
    ).toBe('/dev/null');
  });

  it('drops relative entries, which the runtime resolves from its own directory', () => {
    const { env: next, removed } = envWithoutNodeOnPath(
      { PATH: '/usr/bin:tools:./bin:../x:~/bin:/opt/ok' },
      { platform: 'linux', exists: present() },
    );
    expect(next.PATH).toBe('/usr/bin:/opt/ok');
    expect(removed).toEqual(['tools', './bin', '../x', '~/bin']);
  });

  it('keeps only drive-absolute and UNC entries on Windows', () => {
    const { env: next, removed } = envWithoutNodeOnPath(
      {
        Path: 'C:\\Windows;tools;.\\bin;C:tools;\\tools;c:/tools;\\\\server\\share\\bin;"D:\\Quoted Dir";"rel dir"',
      },
      { platform: 'win32', exists: present() },
    );
    expect(next.Path).toBe('C:\\Windows;c:/tools;\\\\server\\share\\bin;"D:\\Quoted Dir"');
    expect(removed).toEqual(['tools', '.\\bin', 'C:tools', '\\tools', 'rel dir']);
  });

  it('never leaves a POSIX PATH empty, but an empty Windows value stays empty', () => {
    for (const value of ['', ':', 'tools', '/opt/node']) {
      expect(
        envWithoutNodeOnPath({ PATH: value }, { platform: 'linux', exists: present('/opt/node/node') })
          .env.PATH,
      ).toBe('/dev/null');
    }
    expect(
      envWithoutNodeOnPath({ Path: 'C:\\n' }, { platform: 'win32', exists: present('C:\\n\\node.exe') })
        .env.Path,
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

    // Linux only: execvp reads an empty PATH value as one empty entry, the current directory.
    it.skipIf(process.platform !== 'linux')('leaves no node findable from the working directory', () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flint-smoke-env-'));
      dirs.push(dir);
      fs.writeFileSync(path.join(dir, 'node'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      const lookup = (value) =>
        spawnSync('/bin/sh', ['-c', 'command -v node'], {
          cwd: dir,
          env: { PATH: value },
          encoding: 'utf8',
        });

      // Positive control: an empty PATH does find it, so the miss below means something.
      expect(lookup('').stdout.trim()).not.toBe('');

      const { env } = envWithoutNodeOnPath(
        { PATH: '/opt/node' },
        { platform: 'linux', exists: () => true },
      );
      const missed = lookup(env.PATH);
      expect(missed.stdout.trim()).toBe('');
      expect(missed.status).not.toBe(0);
    });
  });
});
