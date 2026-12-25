#!/usr/bin/env node
/**
 * Launch a debug Flint binary with FLINT_RUNTIME_SMOKE=1 and require a 0 exit
 * once the sidecar reports ready. Does not load a model. GUI may flash on CI.
 *
 * Every PATH directory that holds a `node` executable is removed for the launch, so only the
 * packaged Node can start the sidecar. A pass therefore shows an install needs no host Node.
 *
 * Usage: node scripts/smoke-packaged-runtime.cjs [--exe path]
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { isRuntimeSmokeSuccessful } = require('./runtime-smoke-result.cjs');
const { envWithoutNodeOnPath } = require('./smoke-env.cjs');

const root = path.resolve(__dirname, '..');

function defaultExe() {
  const debug = path.join(root, 'src-tauri', 'target', 'debug');
  if (process.platform === 'win32') {
    return path.join(debug, 'Flint.exe');
  }
  return path.join(debug, 'Flint');
}

function runPackagedSmoke({ exe, env = process.env, spawn = spawnSync, log = console.log }) {
  if (!fs.existsSync(exe)) {
    throw new Error(`Flint debug binary not found at ${exe}. Build with tauri --debug first.`);
  }
  const { env: launchEnv, removed } = envWithoutNodeOnPath({
    ...env,
    FLINT_RUNTIME_SMOKE: '1',
  });
  log(
    `[smoke-packaged-runtime] launching ${exe} without Node on PATH` +
      (removed.length ? ` (removed ${removed.join(', ')})` : ' (none was on PATH)'),
  );
  const result = spawn(exe, [], {
    cwd: root,
    encoding: 'utf8',
    env: launchEnv,
    timeout: 60_000,
    windowsHide: false,
  });
  if (result.error) {
    throw result.error;
  }
  const output = `${result.stdout || ''}\n${result.stderr || ''}`;
  if (output.trim()) log(output.trim());
  if (!isRuntimeSmokeSuccessful(result)) {
    throw new Error(
      `Runtime smoke did not report readiness (exit ${result.status}). No Node was on PATH, so ` +
        'the packaged Node had to start the sidecar; check that it is present next to the app and runs.',
    );
  }
  log('[smoke-packaged-runtime] ready');
}

function main() {
  const args = process.argv.slice(2);
  let exe = defaultExe();
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--exe' && args[i + 1]) exe = args[i + 1];
  }
  runPackagedSmoke({ exe });
}

if (require.main === module) {
  main();
}

module.exports = { runPackagedSmoke };
