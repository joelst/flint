import { describe, expect, it } from 'vitest';
import { buildKnownUncachedEndpointModelFilter, endpointLoadTarget } from './endpoint-load-target';

const whisper = {
  alias: 'whisper-tiny',
  variants: [
    { id: 'openai-whisper-tiny-generic-cpu:3', cached: false },
    { id: 'openai-whisper-tiny-generic-cpu:1', cached: true },
    { id: 'openai-whisper-tiny-generic-cpu:2', cached: true },
  ],
};
const uncached = {
  alias: 'whisper-large',
  variants: [{ id: 'openai-whisper-large-generic-cpu:1', cached: false }],
};

describe('endpointLoadTarget', () => {
  it('loads the highest cached version for a versionless id, not the first catalog match', () => {
    expect(endpointLoadTarget([whisper], 'openai-whisper-tiny-generic-cpu')).toEqual({
      model: whisper,
      variantId: 'openai-whisper-tiny-generic-cpu:2',
    });
  });

  it('loads exactly the cached version a versioned id names', () => {
    expect(endpointLoadTarget([whisper], 'openai-whisper-tiny-generic-cpu:1')?.variantId)
      .toBe('openai-whisper-tiny-generic-cpu:1');
  });

  it('never selects an uncached build', () => {
    expect(endpointLoadTarget([whisper], 'openai-whisper-tiny-generic-cpu:3')?.variantId)
      .toBeUndefined();
    expect(endpointLoadTarget([uncached], 'openai-whisper-large-generic-cpu')).toBeNull();
    expect(endpointLoadTarget([uncached], 'whisper-large')).toBeNull();
  });

  it('pins no variant for an alias, as the gateway does', () => {
    expect(endpointLoadTarget([whisper], 'whisper-tiny')).toEqual({ model: whisper, variantId: null });
  });

  it('returns null for an id no cached model advertises', () => {
    expect(endpointLoadTarget([whisper], 'unknown-model')).toBeNull();
  });
});

describe('isKnownUncachedEndpointModel', () => {
  it('is true for an alias, a versionless id or a build that the catalog lists with nothing downloaded', () => {
    const isKnownUncachedEndpointModel = buildKnownUncachedEndpointModelFilter([uncached]);
    expect(isKnownUncachedEndpointModel('whisper-large')).toBe(true);
    expect(isKnownUncachedEndpointModel('openai-whisper-large-generic-cpu')).toBe(true);
    expect(isKnownUncachedEndpointModel('openai-whisper-large-generic-cpu:1')).toBe(true);
    expect(isKnownUncachedEndpointModel(' OpenAI-Whisper-Large-Generic-CPU:1 ')).toBe(true);
  });

  it('is true for an exact version that is not downloaded even when another version is', () => {
    const isKnownUncachedEndpointModel = buildKnownUncachedEndpointModelFilter([whisper]);
    expect(isKnownUncachedEndpointModel('openai-whisper-tiny-generic-cpu:3')).toBe(true);
  });

  it('is false for anything a downloaded build serves', () => {
    const isKnownUncachedEndpointModel = buildKnownUncachedEndpointModelFilter([whisper]);
    expect(isKnownUncachedEndpointModel('whisper-tiny')).toBe(false);
    expect(isKnownUncachedEndpointModel('openai-whisper-tiny-generic-cpu')).toBe(false);
    expect(isKnownUncachedEndpointModel('openai-whisper-tiny-generic-cpu:2')).toBe(false);
  });

  it('does not skip unknown ids or local registrations without catalog variants', () => {
    const isKnownUncachedEndpointModel = buildKnownUncachedEndpointModelFilter([
      whisper, uncached, { alias: 'my-imported-model', variants: null },
    ]);
    expect(isKnownUncachedEndpointModel('my-imported-model')).toBe(false);
    expect(isKnownUncachedEndpointModel('unknown-model')).toBe(false);
    expect(isKnownUncachedEndpointModel('openai-whisper-tiny-generic-cpu:999')).toBe(false);
    expect(isKnownUncachedEndpointModel('')).toBe(false);
    expect(buildKnownUncachedEndpointModelFilter([])('whisper-tiny')).toBe(false);
  });

  it('keeps the self-test snapshot stable and sees cache changes only on the next run', () => {
    const models = structuredClone([whisper]);
    const isKnownUncachedEndpointModel = buildKnownUncachedEndpointModelFilter(models);
    models[0].variants[0].cached = true;
    expect(isKnownUncachedEndpointModel('openai-whisper-tiny-generic-cpu:3')).toBe(true);
    expect(buildKnownUncachedEndpointModelFilter(models)('openai-whisper-tiny-generic-cpu:3')).toBe(false);
  });

  it('does not rescan the catalog for each listed endpoint model', () => {
    let reads = 0;
    const models = [{
      alias: uncached.alias,
      get variants() {
        reads += 1;
        return uncached.variants;
      },
    }];
    const isKnownUncachedEndpointModel = buildKnownUncachedEndpointModelFilter(models);
    const snapshotReads = reads;
    for (const id of ['whisper-large', 'openai-whisper-large-generic-cpu', 'openai-whisper-large-generic-cpu:1']) {
      expect(isKnownUncachedEndpointModel(id)).toBe(true);
    }
    expect(reads).toBe(snapshotReads);
  });
});
