'use strict';

const fs = require('fs');
const path = require('path');

function versionMetadataPath(binariesDir, target) {
  return path.join(binariesDir, `node-${target}.VERSION`);
}

function digestMetadataPath(binariesDir, target) {
  return path.join(binariesDir, `node-${target}.SHA256`);
}

// A stage is current only when it records both the version and the digest of the archive it was
// staged from, and the digest is the one pinned now. A stage with no digest predates the pin
// check, so it is downloaded and verified again instead of being trusted on its version alone.
function alreadyStaged(outPath, binariesDir, target, version, pinnedSha256) {
  const verFile = versionMetadataPath(binariesDir, target);
  const digestFile = digestMetadataPath(binariesDir, target);
  if (![outPath, verFile, digestFile].every((file) => fs.existsSync(file))) return false;
  return (
    fs.readFileSync(verFile, 'utf8').trim() === version &&
    fs.readFileSync(digestFile, 'utf8').trim() === pinnedSha256
  );
}

module.exports = { alreadyStaged, digestMetadataPath, versionMetadataPath };
