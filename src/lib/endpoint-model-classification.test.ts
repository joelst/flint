import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildEndpointModelClassifier,
  endpointModelKind,
  isChatCapableModel,
} from './endpoint-model-classification';

describe('endpoint model classification', () => {
  it('classifies metadata independently for every catalog model', () => {
    const classify = buildEndpointModelClassifier([
      {
        alias: 'vectorizer-one',
        task: 'embeddings',
        info: {},
        variants: [{ id: 'custom-model-one-generic-cpu:1' }],
      },
      {
        alias: 'semantic-two',
        capabilities: ['embedding'],
        variants: [{ id: 'custom-model-two-generic-cpu:2' }],
      },
    ]);

    expect(classify('custom-model-one-generic-cpu', 'vectorizer-one')).toBe('embed');
    expect(classify('custom-model-two-generic-cpu:2', 'semantic-two')).toBe('embed');
  });

  it('uses narrow speech metadata without treating generic speech capability text as STT', () => {
    // Generic speech-input capability is not STT, and with no other marker the model is
    // unknown rather than chat, so the listed id's own heuristics get to decide.
    expect(endpointModelKind({
      alias: 'audio-chat',
      capabilities: ['speech-input'],
    })).toBeNull();
    expect(endpointModelKind({ alias: 'assistant', task: 'chat-completion' })).toBe('chat');
    expect(endpointModelKind({ alias: 'coder', task: 'coding' })).toBe('chat');
    expect(endpointModelKind({ alias: 'coder', capabilities: 'coding' })).toBe('chat');
    expect(endpointModelKind({ alias: 'coder', capabilities: ['text-generation', 'coding'] })).toBe('chat');
    expect(endpointModelKind({ alias: 'encoder', task: 'encoding' })).toBeNull();
    expect(endpointModelKind({ alias: 'encoder', capabilities: 'encoding' })).toBeNull();
    expect(endpointModelKind({ alias: 'vectors', task: 'embeddings', capabilities: 'coding' })).toBe('embed');
    expect(endpointModelKind({
      alias: 'listener',
      task: 'automatic-speech-recognition',
      capabilities: 'coding',
    })).toBe('speech');
    expect(endpointModelKind({
      alias: 'opaque-audio-model',
      task: 'stt',
    })).toBe('speech');
    expect(endpointModelKind({ alias: 'parakeet-tdt-0.6b-v3' })).toBe('speech');
    expect(endpointModelKind({ alias: 'nemotron-speech-streaming-en-0.6b' })).toBe('speech');
    // Newer Nemotron ASR generations use an `-asr-` marker instead of `-speech-`.
    expect(endpointModelKind({ alias: 'nemotron-3.5-asr-streaming-0.6b' })).toBe('speech');
  });

  it('reads the kind from a variant id when the alias and metadata say nothing', () => {
    const classify = buildEndpointModelClassifier([
      { alias: 'opaque-speech', variants: [{ id: 'whisper-tiny-generic-cpu:1' }] },
      { alias: 'opaque-vectors', variants: [{ id: 'bge-embed-generic-cpu:2' }] },
    ]);

    expect(endpointModelKind({ alias: 'opaque-speech', variants: [{ id: 'whisper-tiny-generic-cpu:1' }] })).toBe('speech');
    expect(classify('whisper-tiny-generic-cpu', 'opaque-speech')).toBe('speech');
    expect(classify('bge-embed-generic-cpu', null)).toBe('embed');
  });

  it('answers null for a model with no marker anywhere, so the listed id can decide', () => {
    const classify = buildEndpointModelClassifier([
      { alias: 'opaque-model', variants: [{ id: 'zzz-generic-cpu:1' }] },
    ]);

    expect(endpointModelKind({ alias: 'opaque-model', variants: [{ id: 'zzz-generic-cpu:1' }] })).toBeNull();
    expect(classify('zzz-generic-cpu', 'opaque-model')).toBeNull();
    expect(classify('opaque-model', null)).toBeNull();
  });

  it('ignores blank aliases and parentless lookups instead of creating a shared empty key', () => {
    const classify = buildEndpointModelClassifier([
      { alias: '', task: 'embeddings' },
      { alias: 'chat-model', task: 'chat-completion' },
    ]);

    expect(classify('opaque-parentless-model', null)).toBeNull();
    expect(classify('chat-model', null)).toBe('chat');
  });

  it('lets an exact parent identify an opaque variant before its own id lookup', () => {
    const classify = buildEndpointModelClassifier([
      {
        alias: 'vectorizer',
        task: 'embeddings',
        variants: [{ id: 'shared-id:1' }],
      },
      {
        alias: 'chat-model',
        task: 'chat-completion',
        variants: [{ id: 'shared-id:2' }],
      },
    ]);

    expect(classify('shared-id', 'vectorizer')).toBe('embed');
    expect(classify('shared-id', 'chat-model')).toBe('chat');
  });

  it('classifies the SDK 2.5.0 ranking and decision tasks and their pre-2.5.0 spellings', () => {
    expect(endpointModelKind({ alias: 'clm-v0.1-8b', task: 'ranking' })).toBe('rank');
    expect(endpointModelKind({ alias: 'old-ranker', task: 'text-ranking' })).toBe('rank');
    expect(endpointModelKind({ alias: 'kev-4b', task: 'decision' })).toBe('decision');
    expect(endpointModelKind({ alias: 'old-kev', info: { task: 'typed-decision' } })).toBe('decision');
    expect(endpointModelKind({ alias: 'tagged', capabilities: ['ranking'] })).toBe('rank');
    // Declared task metadata beats a name that merely looks like an embedding model.
    expect(endpointModelKind({ alias: 'embed-ranker', task: 'ranking' })).toBe('rank');
    // Whole tokens only: an unrelated task that contains the word is not a one-shot session.
    expect(endpointModelKind({ alias: 'assistant', task: 'decision-support-chat' })).toBe('chat');
    expect(endpointModelKind({ alias: 'assistant', task: 'decision-support' })).toBeNull();
    expect(endpointModelKind({ alias: 'assistant', task: 'chat-completion' })).toBe('chat');
  });

  it('recognises an explicit reranker name only when no task is declared', () => {
    expect(endpointModelKind({ alias: 'qwen3-reranker-0.6b' })).toBe('rank');
    expect(endpointModelKind({
      alias: 'qwen3-reranker-0.6b',
      variants: [{ id: 'qwen3-reranker-0.6b-generic-cpu:1' }],
    })).toBe('rank');
    expect(endpointModelKind({ alias: 'qwen3-reranker-0.6b', task: 'chat-completion' })).toBe('chat');
    expect(endpointModelKind({ alias: 'prerank-planner' })).toBeNull();
  });

  it('keeps ranking and decision variants out of the endpoint classifier chat default', () => {
    const classify = buildEndpointModelClassifier([
      { alias: 'clm-v0.1-8b', task: 'ranking', variants: [{ id: 'clm-v0.1-8b-generic-cpu:2' }] },
      { alias: 'kev-0.8b', task: 'decision', variants: [{ id: 'kev-0.8b-generic-gpu:2' }] },
    ]);

    expect(classify('clm-v0.1-8b-generic-cpu:2', null)).toBe('rank');
    expect(classify('clm-v0.1-8b-generic-cpu', 'clm-v0.1-8b')).toBe('rank');
    expect(classify('kev-0.8b-generic-gpu', null)).toBe('decision');
  });

  it('offers only chat or unknown models where a chat model is expected', () => {
    expect(isChatCapableModel({ alias: 'qwen3-0.6b', task: 'chat-completion' })).toBe(true);
    expect(isChatCapableModel({ alias: 'opaque-model' })).toBe(true);
    expect(isChatCapableModel({ alias: 'kev-0.8b', task: 'decision' })).toBe(false);
    expect(isChatCapableModel({ alias: 'clm-v0.1-8b', task: 'ranking' })).toBe(false);
    expect(isChatCapableModel({ alias: 'qwen3-embedding-0.6b', task: 'embeddings' })).toBe(false);
    expect(isChatCapableModel({ alias: 'parakeet-tdt-0.6b-v3' })).toBe(false);
  });

  it('wires the covered catalog classifier into the page self-test call', () => {
    const source = readFileSync(join(process.cwd(), 'src', 'routes', '+page.svelte'), 'utf8');
    const start = source.indexOf('async function runGatewaySelfTest()');
    const end = source.indexOf('endpointSelfTestBusy = false;', start);
    const selfTestFlow = source.slice(start, end);

    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(selfTestFlow).toContain('buildEndpointModelClassifier(catalogModels)');
    expect(selfTestFlow).toContain('classifyModel,');
    expect(selfTestFlow).toContain('await pollPoolStatus()');
    expect(selfTestFlow).toContain('createSelfTestResidencyController');
    expect(selfTestFlow).toContain('afterModelProbe: residency.restore');
    expect(selfTestFlow).toContain('preferredResidentChatAlias(initialPool, classifyModel)');
  });
});
