import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { validateSidecarResources } from './sidecar-resource-validation.cjs';

describe('staged sidecar qualification', () => {
  let home;
  let source;
  let resource;
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'flint-sidecar-resources-'));
    source = path.join(home, 'source');
    resource = path.join(home, 'resource');
    fs.mkdirSync(path.join(source, 'nested'), { recursive: true });
    fs.mkdirSync(path.join(resource, 'nested'), { recursive: true });
    fs.writeFileSync(path.join(source, 'nested', 'runtime.js'), 'module.exports = "current";\n');
  });
  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

  it('qualifies matching nested runtime bytes without requiring test files', () => {
    fs.copyFileSync(path.join(source, 'nested', 'runtime.js'), path.join(resource, 'nested', 'runtime.js'));
    fs.writeFileSync(path.join(source, 'runtime.test.js'), 'test fixture');
    expect(validateSidecarResources(source, resource)).toEqual({
      files: [path.join('nested', 'runtime.js')],
      invalid: [],
    });
  });

  it('refuses missing staged runtime files', () => {
    expect(validateSidecarResources(source, resource).invalid).toEqual([
      { relativePath: path.join('nested', 'runtime.js'), reason: 'missing' },
    ]);
  });

  it('refuses stale runtime bytes even when the expected filename exists', () => {
    fs.writeFileSync(path.join(resource, 'nested', 'runtime.js'), 'module.exports = "old";\n');
    expect(validateSidecarResources(source, resource).invalid).toEqual([
      { relativePath: path.join('nested', 'runtime.js'), reason: 'stale' },
    ]);
  });
});
