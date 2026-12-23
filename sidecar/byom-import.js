// Validation and metadata synthesis for BYOM (bring-your-own-model) imports.
//
// Foundry Local's native scanner treats a directory as a model when it holds
// `genai_config.json` and an `inference_model.json` carrying a `Name`, and has no
// `download.tmp`. Almost no public ONNX repository ships `inference_model.json` — it
// is Foundry-specific — so Flint has to author it. This module decides whether a
// folder is importable and builds the metadata the scanner needs.
//
// Everything here is pure: no filesystem writes and no SDK calls, so it can be unit
// tested and reused from either the sidecar or a future Rust bridge.

import path from 'node:path';

// Template detection and validation live in a Node-free module so the UI can run the
// exact same rules before sending anything to the sidecar.
import {
  selectPromptTemplate,
  validatePromptTemplate,
  TEMPLATE_ROLES,
  TEMPLATE_PRESETS,
} from './prompt-template.js';
import { looksLikeSpeech } from './model-classification.js';

export { selectPromptTemplate, validatePromptTemplate, TEMPLATE_ROLES, TEMPLATE_PRESETS };

/** Foundry's marker for an interrupted download; its presence hides a model. */
export const PARTIAL_DOWNLOAD_MARKER = 'download.tmp';

/** Written by Flint into every directory it creates, so it knows what it may delete. */
export const OWNERSHIP_MARKER = '.flint-import.json';

/** Weights are meaningless without a tokenizer, and the failure is opaque at load time. */
const TOKENIZER_FILES = ['tokenizer.json', 'tokenizer_config.json', 'tokenizer.model'];

/**
 * @typedef {{ filename?: unknown }} GenaiDecoderConfig
 * @typedef {{ type?: unknown, context_length?: unknown, decoder?: GenaiDecoderConfig|null }} GenaiModelConfig
 * @typedef {{ model?: GenaiModelConfig|null }} GenaiConfig
 */

/**
 * Foundry model names appear in URLs and on disk, so keep them conservative.
 *
 * @param {string} raw
 * @returns {string}
 */
export function sanitizeModelName (raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[-.]+/, '')
    .replace(/[-.]+$/, '')
    .replace(/-{2,}/g, '-');
  return cleaned.slice(0, 96);
}

/**
 * Embedding folders are onnxruntime-genai too, but they are not chat models.
 * A guessed PromptTemplate would make the catalog look chat-capable.
 *
 * Detection is the substring `embed` in architecture, folder name, or task —
 * the catalog has no embedding models, so that is the BYOM signal.
 *
 * @param {{ architecture?: string|null, dirName?: string|null, task?: string|null }} [options]
 */
export function isEmbeddingModel (options) {
  const blob = [options?.architecture, options?.dirName, options?.task].filter(Boolean).join(' ').toLowerCase();
  return blob.includes('embed');
}

/** Session tasks Foundry Local accepts on a local registration. `coding` is the text-only chat task, and SDK 2.4.0 still accepts it. */
export const LOCAL_MODEL_TASK = /** @type {const} */ ({
  chat: 'chat-completion',
  vision: 'vision-language-chat',
  embeddings: 'embeddings',
  speech: 'automatic-speech-recognition',
  coding: 'coding',
});

/**
 * @param {{ architecture?: string|null, task?: string|null }} [options]
 */
function isCodingRegistration (options) {
  const task = typeof options?.task === 'string' ? options.task.trim() : '';
  if (/^coding$/i.test(task)) return true;
  const architecture = typeof options?.architecture === 'string' ? options.architecture : '';
  return /\bcoding\b/i.test(architecture);
}

/**
 * Task to register for a folder the public catalog has never labeled.
 * Embeddings, speech, and vision win over coding. Coding comes only from the
 * folder's own task or architecture, not from the directory name.
 *
 * @param {{ architecture?: string|null, dirName?: string|null, task?: string|null }} [options]
 * @returns {'chat-completion'|'vision-language-chat'|'embeddings'|'automatic-speech-recognition'|'coding'}
 */
export function localModelTask (options) {
  if (isEmbeddingModel(options)) return LOCAL_MODEL_TASK.embeddings;
  const blob = [options?.architecture, options?.dirName, options?.task]
    .filter((value) => typeof value === 'string' && value)
    .join(' ');
  if (looksLikeSpeech(blob) || /automatic-speech-recognition/i.test(blob)) {
    return LOCAL_MODEL_TASK.speech;
  }
  // Underscore is a word character, so qwen2_vl and qwen3_vl never reach a
  // `vl` boundary unless the separators are normalized first.
  const separated = blob.replace(/_/g, ' ');
  if (/\b(?:vl|vision)\b|vision-language|multimodal/i.test(separated)) {
    return LOCAL_MODEL_TASK.vision;
  }
  if (isCodingRegistration(options)) return LOCAL_MODEL_TASK.coding;
  return LOCAL_MODEL_TASK.chat;
}

/**
 * Build the `inference_model.json` payload the native scanner requires.
 *
 * A caller-supplied `promptTemplate` always wins over detection, so a user can correct
 * a wrong guess without editing files by hand. Embedding models omit PromptTemplate
 * unless the caller supplied one.
 *
 * @param {{ name: string, version?: number, chatTemplate?: string|null, architecture?: string|null, dirName?: string|null, task?: string|null, promptTemplate?: object|null }} options
 * @returns {{ content: object, templateSource: string, confident: boolean }}
 */
export function buildInferenceModel (options) {
  const name = sanitizeModelName(options?.name);
  if (!name) throw new Error('A model name is required to build inference_model.json.');

  const requestedVersion = options?.version;
  const version = typeof requestedVersion === 'number' && Number.isInteger(requestedVersion) && requestedVersion > 0
    ? requestedVersion
    : 1;

  if (isEmbeddingModel(options) && !options?.promptTemplate) {
    return {
      content: { Name: `${name}:${version}` },
      templateSource: 'not-applicable',
      confident: true,
    };
  }

  if (options?.promptTemplate) {
    const check = validatePromptTemplate(options.promptTemplate);
    if (!check.ok) throw new Error(`Invalid prompt template:\n- ${check.errors.join('\n- ')}`);
    return {
      content: { Name: `${name}:${version}`, PromptTemplate: { ...check.template } },
      templateSource: 'user-supplied',
      confident: true,
    };
  }

  const { template, templateSource, confident } = selectPromptTemplate(options);

  return {
    content: { Name: `${name}:${version}`, PromptTemplate: { ...template } },
    templateSource,
    confident,
  };
}

/**
 * Reject paths that would escape the cache root or follow a link out of it.
 *
 * Import copies attacker-influenced directory trees, so traversal has to be blocked
 * on the resolved path rather than the string the caller supplied.
 *
 * @param {string} cacheRoot
 * @param {string} candidate
 * @returns {boolean} true when `candidate` resolves inside `cacheRoot`
 */
export function isInsideRoot (cacheRoot, candidate) {
  const root = path.resolve(cacheRoot);
  const target = path.resolve(candidate);
  if (root === target) return true;
  const rel = path.relative(root, target);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * What a folder without `genai_config.json` most likely is, from its top-level listing only.
 * Never touches disk. `onnx-genai` means the marker is present; the rest name a source Flint
 * cannot import as it stands.
 *
 * @param {string[]} files
 * @returns {'onnx-genai'|'gguf'|'hf-checkpoint'|'plain-onnx'|'unknown'}
 */
export function classifyModelSource (files) {
  const names = (Array.isArray(files) ? files : []).map(f => path.basename(String(f)).toLowerCase());
  // GGUF wins over the marker: Foundry Local cannot load it however the folder is labeled.
  if (names.some(n => n.endsWith('.gguf'))) return 'gguf';
  if (names.includes('genai_config.json')) return 'onnx-genai';
  if (names.some(n => n.endsWith('.onnx'))) return 'plain-onnx';
  if (names.some(n => n.endsWith('.safetensors') || /^pytorch_model.*\.bin$/.test(n))) return 'hf-checkpoint';
  return 'unknown';
}

/**
 * The shortest honest next step for each unsupported source. Only the ONNX Runtime GenAI
 * model builder is named as a conversion path, because it is the one Foundry Local's own
 * runtime is built from; whether it supports a given architecture is the user's to confirm.
 *
 * @param {ReturnType<typeof classifyModelSource>} kind
 * @returns {string[]}
 */
export function conversionHints (kind) {
  switch (kind) {
    case 'gguf':
      return [
        'Foundry Local cannot load GGUF. A float16 or float32 GGUF can be converted with the ONNX Runtime GenAI model builder: pip install gguf, then python -m onnxruntime_genai.models.builder -m <model-name> -i <file.gguf> -o <output-folder> -p int4 -e cpu (the builder reads GGUF through the gguf package, which onnxruntime-genai does not install). The README of the builder describes only float16/float32 GGUF; a quantized one (Q4_K_M, Q8_0 and similar) should run in a llama.cpp-based tool (Llama on Windows, Ollama, LM Studio) instead.',
      ];
    case 'hf-checkpoint':
      return [
        'This is a Hugging Face checkpoint. Convert it with the ONNX Runtime GenAI model builder, then import the output folder: python -m onnxruntime_genai.models.builder -i <this-folder> -o <output-folder> -p int4 -e cpu (use -e cuda or -e dml for those providers).',
        'Convert only checkpoints you trust: prefer .safetensors over pickled .bin files, leave hf_remote off, and build in a disposable VM or container, because loading a checkpoint runs code with your permissions.',
        'The builder supports a fixed list of architectures; a conversion that fails on an unknown architecture cannot be fixed here.',
      ];
    case 'plain-onnx':
      return [
        'These .onnx files have no genai_config.json, so this is not an ONNX Runtime GenAI package (Transformers.js and Optimum exports look like this). Convert the original checkpoint with the GenAI model builder instead.',
      ];
    case 'unknown':
      return [
        'No GGUF, safetensors or ONNX files were found at the top of this folder. Pick the folder that holds the model files.',
      ];
    default:
      return [];
  }
}

/**
 * Decide whether a directory listing describes an importable ONNX model.
 *
 * Takes a plain listing rather than touching disk so the rules stay testable.
 *
 * @param {{ files: string[], dirName?: string, genaiConfig?: GenaiConfig|null, chatTemplate?: string|null }} input
 * @returns {{ ok: boolean, reasons: string[], warnings: string[], hints: string[], detected: object }}
 */
export function validateModelFolder (input) {
  const files = Array.isArray(input?.files) ? input.files.map(f => String(f)) : [];
  const base = new Set(files.map(f => path.basename(f).toLowerCase()));
  const reasons = [];
  const warnings = [];

  if (files.length === 0) reasons.push('The folder is empty.');

  const sourceKind = classifyModelSource(files);
  if (!base.has('genai_config.json')) {
    reasons.push(
      'No genai_config.json found. Foundry Local runs onnxruntime-genai models; ' +
        'a plain .onnx export or a GGUF file will not load.',
    );
  }
  if (base.has(PARTIAL_DOWNLOAD_MARKER)) {
    reasons.push(`A ${PARTIAL_DOWNLOAD_MARKER} marker is present, so the download is incomplete.`);
  }

  const onnxFiles = files.filter(f => f.toLowerCase().endsWith('.onnx'));
  if (onnxFiles.length === 0) reasons.push('No .onnx weights found in the folder.');

  if (files.some(f => f.toLowerCase().endsWith('.gguf'))) {
    reasons.push('This looks like a GGUF model. Foundry Local is ONNX-only and cannot load GGUF.');
  }

  if (!TOKENIZER_FILES.some(t => base.has(t))) {
    reasons.push('No tokenizer found (expected tokenizer.json, tokenizer_config.json, or tokenizer.model).');
  }

  const genai = input?.genaiConfig ?? null;
  const architecture = genai?.model?.type ? String(genai.model.type) : null;
  const declaredContextLength = genai?.model?.context_length;
  const contextLength = typeof declaredContextLength === 'number' && Number.isFinite(declaredContextLength)
    ? declaredContextLength
    : null;

  // The scanner reads weights via genai_config's decoder.filename; a mismatch loads nothing.
  const declaredWeights = genai?.model?.decoder?.filename ? String(genai.model.decoder.filename) : null;
  if (declaredWeights && !base.has(path.basename(declaredWeights).toLowerCase())) {
    reasons.push(`genai_config.json expects weights named "${declaredWeights}", which are missing.`);
  }

  // External-data files are separate and easy to leave behind when copying by hand.
  const hasExternalData = files.some(f => f.toLowerCase().endsWith('.onnx.data'));
  if (hasExternalData && onnxFiles.length > 0) {
    warnings.push('Weights use external .onnx.data files; all of them must be copied together.');
  }

  if (base.has('inference_model.json')) {
    warnings.push('The folder already has inference_model.json; Flint will keep the existing file.');
  }

  const embedding = isEmbeddingModel({ architecture, dirName: input?.dirName });
  let template = null;
  let templateSource = 'not-applicable';
  let confident = true;
  if (!embedding) {
    const selected = selectPromptTemplate({
      chatTemplate: input?.chatTemplate,
      architecture,
    });
    template = selected.template;
    templateSource = selected.templateSource;
    confident = selected.confident;
    if (!confident) {
      warnings.push(
        `Prompt template guessed from ${templateSource}. Review it before importing — a wrong ` +
          'template is the usual cause of malformed replies.',
      );
    }
  }

  return {
    ok: reasons.length === 0,
    reasons,
    warnings,
    detected: {
      name: sanitizeModelName(input?.dirName || ''),
      architecture,
      contextLength,
      onnxFiles,
      hasExternalData,
      hasInferenceModel: base.has('inference_model.json'),
      templateSource,
      templateConfident: confident,
      promptTemplate: template ? { ...template } : null,
      task: embedding ? 'embeddings' : null,
      fileCount: files.length,
      sourceKind,
    },
    hints: reasons.length > 0 ? conversionHints(sourceKind) : [],
  };
}
