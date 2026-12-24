'use strict';

const fs = require('fs');
const path = require('path');

function versionMetadataPath(binariesDir, target) {
  return path.join(binariesDir, `node-${target}.VERSION`);
}

function alreadyStaged(outPath, binariesDir, target, version) {
  if (!fs.existsSync(outPath)) return false;
  const verFile = versionMetadataPath(binariesDir, target);
  if (!fs.existsSync(verFile)) return false;
  const staged = fs.readFileSync(verFile, 'utf8').trim();
  return staged === version;
}

module.exports = { alreadyStaged, versionMetadataPath };
