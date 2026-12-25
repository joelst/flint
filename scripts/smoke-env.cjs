'use strict';

const fs = require('node:fs');
const path = require('node:path');

// The runtime starts the bundled Node first and falls back to `node` on PATH. A smoke that
// leaves a host Node on PATH therefore passes even when the packaged Node is missing or
// unusable, so it cannot show that an install needs no Node of its own.
//
// The runtime launches Node from its own directory, so a relative entry resolves somewhere this
// check never looked and is dropped, and an emptied POSIX PATH would be one empty entry, which
// is the current directory.
function isAbsoluteEntry(dir, windows) {
  return windows ? /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/])/.test(dir) : dir.startsWith('/');
}

function envWithoutNodeOnPath(env, { platform = process.platform, exists = fs.existsSync } = {}) {
  const windows = platform === 'win32';
  const delimiter = windows ? ';' : ':';
  const nodeFile = windows ? 'node.exe' : 'node';
  const join = windows ? path.win32.join : path.posix.join;
  const removed = [];
  const next = {};

  for (const [key, value] of Object.entries(env)) {
    // Windows keeps one environment, but a spread can leave `Path` and `PATH` side by side.
    const isPath = windows ? key.toLowerCase() === 'path' : key === 'PATH';
    if (!isPath) {
      next[key] = value;
      continue;
    }
    const kept = [];
    for (const entry of String(value ?? '').split(delimiter)) {
      // An empty POSIX entry means the current directory, so it is not kept either.
      const dir = windows ? entry.trim().replace(/^"(.*)"$/, '$1') : entry;
      if (!dir) continue;
      if (!isAbsoluteEntry(dir, windows) || exists(join(dir, nodeFile))) {
        if (!removed.includes(dir)) removed.push(dir);
      } else {
        kept.push(entry);
      }
    }
    next[key] = kept.length === 0 && !windows ? '/dev/null' : kept.join(delimiter);
  }

  return { env: next, removed };
}

module.exports = { envWithoutNodeOnPath };
