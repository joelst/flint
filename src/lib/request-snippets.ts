// Turns the current Playground thread into a ready-to-run request against Flint's
// OpenAI-compatible endpoint. Pure so the escaping rules for each language are tested; the
// page only supplies the endpoint, model, settings and thread.

import { normalizeForAlternatingChat } from './chat-request';
import { assistantStoredText } from './message-rendering';

export type SnippetLanguage = 'curl' | 'powershell' | 'python' | 'javascript' | 'csharp';

export const SNIPPET_LANGUAGES: ReadonlyArray<{ id: SnippetLanguage; label: string }> = [
  { id: 'curl', label: 'cURL (bash)' },
  { id: 'powershell', label: 'PowerShell' },
  { id: 'python', label: 'Python (openai)' },
  { id: 'javascript', label: 'JavaScript (openai)' },
  { id: 'csharp', label: 'C# (OpenAI)' },
];

export interface SnippetMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface SnippetRequest {
  /** Base URL including /v1. Empty means the service is not running; a placeholder is used. */
  endpoint: string;
  model: string;
  messages: SnippetMessage[];
  temperature?: number;
  topP?: number;
  maxTokens?: number;
}

export const PLACEHOLDER_ENDPOINT = 'http://localhost:PORT/v1';

export const SNIPPET_REPLAY_LIMITATION =
  'Not an exact Playground replay: Flint host instructions, top-k, presence penalty, seed, web tools and fetched page text are omitted; history selection and context trimming differ.';

/** Keep the limitations with the copied code, using a comment for the selected language. */
export function snippetWithDisclaimer(language: SnippetLanguage, code: string): string {
  const comment = language === 'javascript' || language === 'csharp' ? '//' : '#';
  return `${code}\n\n${comment} ${SNIPPET_REPLAY_LIMITATION}`;
}

interface ThreadMessage {
  role?: unknown;
  content?: unknown;
  isSummary?: unknown;
  isError?: unknown;
  condensed?: unknown;
  pinned?: unknown;
  prefilledThink?: unknown;
}

export interface SnippetThread {
  messages: SnippetMessage[];
  /** Image and attached-file parts cannot be expressed as plain text and are left out. */
  omittedAttachments: boolean;
  /** Total characters across the messages, for the size warning. */
  characters: number;
  /** True when a system prompt was folded into the first user turn rather than sent as its own. */
  systemFolded: boolean;
}

/** Above this the copied request is probably larger than a small local model's context window. */
export const LARGE_SNIPPET_CHARACTERS = 60_000;

interface ResidentModel {
  alias?: unknown;
  variantId?: unknown;
}

/**
 * The model name a copied request should carry. Foundry's router answers only the exact id of
 * a loaded build and 404s its alias; Flint maps an alias for a caller on this computer by
 * loading the model, but a caller elsewhere, or one the gateway cannot autoload for, would be
 * refused. So a resident build is named by its own id, and an unloaded model by its alias.
 */
export function snippetModelName(alias: string, resident: readonly ResidentModel[]): string {
  for (const entry of resident) {
    if (entry?.alias === alias && typeof entry.variantId === 'string' && entry.variantId.trim() !== '') {
      return entry.variantId.trim();
    }
  }
  return alias;
}

/**
 * Plain-text view of a conversation prepared the way Flint's own send prepares it, before it
 * trims history to a model's context: error notes and condensed turns are left out (a summary
 * and pinned turns stay), image and file parts are dropped and reported, empty turns (an
 * unfinished reply) are skipped, chat-template words a model left in a reply are removed, and
 * turns are merged until they alternate user and assistant, with the system prompt folded into
 * the first user turn. A template that requires alternation rejects anything else.
 */
export function snippetThread(systemPrompt: string, thread: ThreadMessage[]): SnippetThread {
  const turns: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  let omittedAttachments = false;
  const system = systemPrompt.trim();

  for (const message of thread) {
    if (message.role !== 'user' && message.role !== 'assistant') continue;
    if (message.isError) continue;
    if (message.condensed && !message.isSummary && !message.pinned) continue;
    let text = '';
    if (typeof message.content === 'string') {
      text = message.content;
    } else if (Array.isArray(message.content)) {
      const parts: string[] = [];
      for (const part of message.content as Array<{ type?: unknown; text?: unknown }>) {
        if (part?.type === 'text' && typeof part.text === 'string') parts.push(part.text);
        else omittedAttachments = true;
      }
      text = parts.join('\n');
    }
    if (!text.trim()) continue;
    turns.push({
      role: message.role,
      content: message.role === 'assistant' ? assistantStoredText(text, message.prefilledThink === true) : text,
    });
  }

  // A system prompt is not a conversation, and a reply with nothing to answer is not a request.
  if (!turns.some((turn) => turn.role === 'user')) {
    return { messages: [], omittedAttachments, characters: 0, systemFolded: false };
  }
  const messages: SnippetMessage[] = [];
  for (const message of normalizeForAlternatingChat(turns, { systemInstruction: system })) {
    if (typeof message.content === 'string') messages.push({ role: message.role, content: message.content });
  }
  const characters = messages.reduce((total, message) => total + message.content.length, 0);
  return { messages, omittedAttachments, characters, systemFolded: system !== '' };
}

/** Why there is nothing to copy, or null when there is. Distinguishes an attachment-only thread. */
export function snippetUnavailableReason(thread: SnippetThread, hasUserTurn: boolean): string | null {
  if (thread.messages.some((message) => message.role === 'user')) return null;
  if (hasUserTurn && thread.omittedAttachments) {
    return 'Nothing to copy: the conversation has only images or attached files, which a text request cannot carry. Send a text message first.';
  }
  return 'Nothing to copy yet: send a message first.';
}

/** The host of an http(s) URL, lower-cased without brackets, or null when it is not one. */
function endpointHost(endpoint: string): string | null {
  try {
    const url = new URL(endpoint);
    return url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  } catch {
    return null;
  }
}

function isLocalHost(host: string): boolean {
  return host === 'localhost' || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host);
}

/**
 * Status line after a successful copy; says plainly what the copy is and is not. `endpoint`
 * is the live service URL, empty when the service is stopped.
 */
export function snippetCopyNotice(
  label: string,
  thread: SnippetThread,
  endpoint: string,
  modelName: { alias: string; name: string } | null = null,
): string {
  let notice = `Copied the visible conversation as a ${label} request`;
  if (thread.systemFolded) notice += ' (the system prompt is in the first user turn, as Flint sends it)';
  if (thread.omittedAttachments) notice += ' (images and attached files are not included)';
  if (modelName && modelName.name !== modelName.alias) {
    notice += `, naming the loaded build ${modelName.name} because Foundry's router answers only that id while the model is loaded`;
  }
  if (thread.characters > LARGE_SNIPPET_CHARACTERS) {
    notice += `. It is large (${thread.characters.toLocaleString('en-US')} characters) and Flint does not trim it to a model's context the way its own sends do`;
  }
  const host = endpoint.trim() ? endpointHost(endpoint) : null;
  if (!endpoint.trim()) {
    notice += '. The service is stopped, so the URL is a placeholder';
  } else if (host !== null && !isLocalHost(host)) {
    // Flint loads a model for a request that names it only when the request comes from this
    // computer, so a name sent from another one must already be resident.
    notice += (!modelName || modelName.name === modelName.alias)
      ? '. Flint starts a model for a name only on requests from this computer, so load the model in Flint and copy again for a caller elsewhere'
      : '. Flint starts a model for a name only on requests from this computer, so keep the model loaded for a caller elsewhere';
  }
  return `${notice}. ${SNIPPET_REPLAY_LIMITATION}`;
}

const endpointOf = (request: SnippetRequest) => request.endpoint.trim().replace(/\/+$/, '') || PLACEHOLDER_ENDPOINT;

/** Chat-completions body with only the settings that were set. */
function requestBody(request: SnippetRequest): Record<string, unknown> {
  return {
    model: request.model,
    messages: request.messages,
    ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
    ...(request.topP !== undefined ? { top_p: request.topP } : {}),
    ...(request.maxTokens !== undefined ? { max_tokens: request.maxTokens } : {}),
  };
}

/**
 * Characters that are invisible or reorder text on screen: DEL, C1 controls, the soft hyphen,
 * zero-width characters, the byte order mark, the Unicode line and paragraph separators, and the
 * bidirectional formatting controls (the "Trojan Source" set).
 * They are written as escapes so a copied snippet reads the same as it runs. C0 controls are
 * not listed because `JSON.stringify` already escapes them and its own newlines must stay.
 */
const INVISIBLE_SOURCE = '[\\u007f-\\u009f\\u00ad\\u061c\\u200b-\\u200f\\u2028\\u2029\\u202a-\\u202e\\u2060\\u2066-\\u2069\\ufeff]';
const INVISIBLE = new RegExp(INVISIBLE_SOURCE, 'g');
const INVISIBLE_ONE = new RegExp(`[\\u0000-\\u001f]|${INVISIBLE_SOURCE}`);

const unicodeEscape = (code: number) => `\\u${code.toString(16).padStart(4, '0')}`;

/** JSON text with invisible characters escaped. They only occur inside strings, so this stays valid JSON. */
function escapeInvisible(json: string): string {
  return json.replace(INVISIBLE, (char) => unicodeEscape(char.charCodeAt(0)));
}

/** JSON text with every non-ASCII UTF-16 unit escaped, so a console's code page cannot alter it. */
function asciiJson(json: string): string {
  return escapeInvisible(json).replace(/[^\u0000-\u007f]/g, (char) => unicodeEscape(char.charCodeAt(0)));
}

const shellSingleQuote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
// PowerShell treats the typographic single quotes U+2018 to U+201B as quote characters too.
const powershellSingleQuote = (value: string) => `'${value.replace(/['\u2018\u2019\u201a\u201b]/g, (quote) => quote + quote)}'`;

function csharpString(value: string): string {
  let out = '"';
  for (const char of value) {
    if (char === '\\') out += '\\\\';
    else if (char === '"') out += '\\"';
    else if (char === '\n') out += '\\n';
    else if (char === '\r') out += '\\r';
    else if (char === '\t') out += '\\t';
    else if (INVISIBLE_ONE.test(char)) out += unicodeEscape(char.charCodeAt(0));
    // Iterating by code point yields a lone surrogate as one unit; a C# source file cannot
    // hold it raw (it is written as U+FFFD), so it is escaped.
    else if (char.length === 1 && char.charCodeAt(0) >= 0xd800 && char.charCodeAt(0) <= 0xdfff) {
      out += unicodeEscape(char.charCodeAt(0));
    } else out += char;
  }
  return `${out}"`;
}

function indent(text: string, spaces: number): string {
  const pad = ' '.repeat(spaces);
  return text.split('\n').map((line) => (line ? pad + line : line)).join('\n');
}

export function buildRequestSnippet(language: SnippetLanguage, request: SnippetRequest): string {
  const endpoint = endpointOf(request);
  const body = requestBody(request);
  const json = escapeInvisible(JSON.stringify(body, null, 2));

  if (language === 'curl') {
    // The quoted heredoc delimiter keeps the shell from expanding anything inside the JSON, and
    // the single-quoted URL keeps it from expanding anything in the endpoint. Bash and zsh only.
    return `curl ${shellSingleQuote(`${endpoint}/chat/completions`)} \\\n  -H "Content-Type: application/json" \\\n  --data-binary @- <<'JSON'\n${json}\nJSON`;
  }

  if (language === 'powershell') {
    // A single-quoted here-string expands nothing and ends only at a line that starts with '@,
    // which JSON never produces. The body is sent as explicit UTF-8 bytes and ASCII-escaped so
    // Windows PowerShell 5.1's default encoding cannot corrupt it.
    return [
      "$body = @'",
      asciiJson(JSON.stringify(body, null, 2)),
      "'@",
      `Invoke-RestMethod -Method Post -Uri ${powershellSingleQuote(`${endpoint}/chat/completions`)} \``,
      "  -ContentType 'application/json; charset=utf-8' \`",
      '  -Body ([System.Text.Encoding]::UTF8.GetBytes($body))',
    ].join('\n');
  }

  if (language === 'python') {
    const extras = [
      request.temperature !== undefined ? `    temperature=${JSON.stringify(request.temperature)},` : '',
      request.topP !== undefined ? `    top_p=${JSON.stringify(request.topP)},` : '',
      request.maxTokens !== undefined ? `    max_tokens=${JSON.stringify(request.maxTokens)},` : '',
    ].filter(Boolean);
    return [
      'from openai import OpenAI',
      '',
      `client = OpenAI(base_url=${JSON.stringify(endpoint)}, api_key="not-needed")`,
      '',
      'response = client.chat.completions.create(',
      `    model=${JSON.stringify(request.model)},`,
      `    messages=${indent(escapeInvisible(JSON.stringify(request.messages, null, 2)), 4).trimStart()},`,
      ...extras,
      ')',
      'print(response.choices[0].message.content)',
    ].join('\n');
  }

  if (language === 'javascript') {
    return [
      'import OpenAI from "openai";',
      '',
      `const client = new OpenAI({ baseURL: ${JSON.stringify(endpoint)}, apiKey: "not-needed" });`,
      '',
      'const response = await client.chat.completions.create(',
      `${indent(json, 2)}`,
      ');',
      'console.log(response.choices[0].message.content);',
    ].join('\n');
  }

  const messageLines = request.messages.map((message) => {
    const type = message.role === 'system'
      ? 'SystemChatMessage'
      : message.role === 'assistant' ? 'AssistantChatMessage' : 'UserChatMessage';
    return `    new ${type}(${csharpString(message.content)}),`;
  });
  // A non-finite value, or an integer beyond C#'s int, would print as source that does not
  // compile (`NaN`, `1e+21`), so such a setting is left out rather than written wrongly.
  const maxTokens = request.maxTokens === undefined ? NaN : Math.trunc(request.maxTokens);
  const options = [
    request.temperature !== undefined && Number.isFinite(request.temperature) ? `    Temperature = ${request.temperature}f,` : '',
    request.topP !== undefined && Number.isFinite(request.topP) ? `    TopP = ${request.topP}f,` : '',
    Number.isSafeInteger(maxTokens) && Math.abs(maxTokens) <= 2_147_483_647 ? `    MaxOutputTokenCount = ${maxTokens},` : '',
  ].filter(Boolean);
  return [
    'using System.ClientModel;',
    'using OpenAI;',
    'using OpenAI.Chat;',
    '',
    `var client = new ChatClient(${csharpString(request.model)}, new ApiKeyCredential("not-needed"),`,
    `    new OpenAIClientOptions { Endpoint = new Uri(${csharpString(endpoint)}) });`,
    '',
    'ChatCompletion completion = client.CompleteChat(',
    '  new ChatMessage[]',
    '  {',
    ...messageLines.map((line) => `  ${line}`),
    '  },',
    '  new ChatCompletionOptions',
    '  {',
    ...options.map((line) => `  ${line}`),
    '  });',
    'Console.WriteLine(completion.Content[0].Text);',
  ].join('\n');
}
