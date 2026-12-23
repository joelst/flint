'use strict';

const fs = require('node:fs');
const path = require('node:path');

function validateSidecarResources(sourceDir, resourceDir) {
  const files = [];
  const invalid = [];
  function visit(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const source = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        visit(source);
      } else if (entry.isFile() && entry.name.endsWith('.js') && !entry.name.endsWith('.test.js')) {
        const relativePath = path.relative(sourceDir, source);
        files.push(relativePath);
        const resource = path.join(resourceDir, relativePath);
        if (!fs.statSync(resource, { throwIfNoEntry: false })?.isFile()) {
          invalid.push({ relativePath, reason: 'missing' });
        } else if (!fs.readFileSync(source).equals(fs.readFileSync(resource))) {
          invalid.push({ relativePath, reason: 'stale' });
        }
      }
    }
  }
  visit(sourceDir);
  return { files, invalid };
}

module.exports = { validateSidecarResources };
