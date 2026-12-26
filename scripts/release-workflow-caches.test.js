import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const workflow = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.github', 'workflows', 'release.yml');

// The actions the release workflow uses. Some cache by default (setup-node for npm, setup-go, the Rust setup actions), so
// a new or swapped one has to be read for that before it is listed here.
const knownActions = [
  'actions/checkout',
  'actions/setup-node',
  'actions/upload-artifact',
  'azure/login',
  'dtolnay/rust-toolchain',
  'tauri-apps/tauri-action',
];

// The one line that may mention a cache: the setup-node input that turns its automatic npm cache off.
const switchOff = /^\s*["']?package-manager-cache["']?\s*:\s*["']?false["']?\s*(#.*)?$/i;

const codeLines = (text) => text.split(/\r?\n/).filter((line) => !/^\s*#/.test(line));

// Every other non-comment line that mentions a cache restores one, whatever its spelling: a cache action, a `cache:` or
// `cache-dependency-path:` input in any case or inside a flow mapping, or `package-manager-cache: true`.
function cachingLines(text) {
  return codeLines(text).filter((line) => /cache/i.test(line) && !switchOff.test(line));
}

// Every distinct action a workflow uses, lower-cased and without its version, in any spelling of the `uses` key: quoted, with
// a space before the colon, inside a flow mapping. A local action or a Docker image shows up under its own name, so it is
// never listed by accident. A line that mentions `uses` without a readable value (the value on the next line, a sentence in
// a `run:` step) is listed as `unreadable uses: <line>`, so it fails the comparison with the known list instead of passing it.
function actionsUsed(text) {
  const names = new Set();
  for (const line of codeLines(text)) {
    if (!/\buses\b/i.test(line)) continue;
    const keys = [...line.matchAll(/(?:^|[\s{,])["']?uses["']?\s*:\s*["']?([^\s"'#,}]*)/gi)];
    const values = keys.map((key) => key[1]).filter(Boolean);
    if (values.length === 0 || values.length < keys.length) names.add(`unreadable uses: ${line.trim()}`);
    for (const value of values) names.add(value.split('@')[0].toLowerCase());
  }
  return [...names].sort();
}

// actions/setup-node restores an npm cache with no `cache:` input once package.json names npm in `packageManager` or
// `devEngines.packageManager` (`package-manager-cache` defaults to true), so each step that uses it must switch that off in
// its own `with:` mapping. Returns the 1-based line of every setup-node step that does not, and of every setup-node mention
// that is not a block-style `uses:` step this reader understands (a flow mapping, say), so an unusual layout fails closed.
function setupNodeStepsWithAutomaticCache(text) {
  const lines = text.split(/\r?\n/);
  const indentOf = (line) => line.length - line.trimStart().length;
  const flagged = [];
  lines.forEach((line, index) => {
    if (/^\s*#/.test(line) || !/actions\/setup-node@/i.test(line)) return;
    const uses = /^(\s*)(-\s+)?uses:\s*["']?actions\/setup-node@/i.exec(line);
    if (!uses) {
      flagged.push(index + 1);
      return;
    }
    const column = uses[1].length + (uses[2] ? uses[2].length : 0);
    let first = index;
    if (!uses[2]) {
      while (first > 0 && !(indentOf(lines[first]) === column - 2 && lines[first].trimStart().startsWith('- '))) first -= 1;
    }
    let last = index;
    while (last + 1 < lines.length && (lines[last + 1].trim() === '' || indentOf(lines[last + 1]) >= column)) last += 1;
    const keyOwning = (at) => {
      for (let i = at - 1; i >= first; i -= 1) if (lines[i].trim() !== '' && indentOf(lines[i]) <= column) return lines[i].trim();
      return '';
    };
    const off = lines
      .slice(first, last + 1)
      .some((candidate, offset) => switchOff.test(candidate) && /^with:\s*(#.*)?$/.test(keyOwning(first + offset)));
    if (!off) flagged.push(index + 1);
  });
  return flagged;
}

describe('release workflow caches', () => {
  it('finds every way a workflow restores a cache', () => {
    const sample = [
      '      - uses: actions/cache@v5.1.0',
      '      - uses: "actions/cache/restore@v5"',
      '      - uses: Swatinem/rust-cache@v2',
      '          cache: "npm"',
      '          Cache: npm',
      '          "cache": npm',
      '          cache-dependency-path: package-lock.json',
      '      - { uses: actions/setup-node@v7, with: { cache: npm } }',
      '          package-manager-cache: true',
      '          package-manager-cache: false',
      '          "package-manager-cache": "false" # off',
      '      # cache: "npm" in a comment restores nothing',
      '      - run: npm run ci:deps',
    ].join('\n');
    expect(cachingLines(sample).map((line) => line.trim())).toEqual([
      '- uses: actions/cache@v5.1.0',
      '- uses: "actions/cache/restore@v5"',
      '- uses: Swatinem/rust-cache@v2',
      'cache: "npm"',
      'Cache: npm',
      '"cache": npm',
      'cache-dependency-path: package-lock.json',
      '- { uses: actions/setup-node@v7, with: { cache: npm } }',
      'package-manager-cache: true',
    ]);
  });

  it('finds each setup-node step that leaves its automatic npm cache on', () => {
    const sample = [
      'jobs:',
      '  a:',
      '    steps:',
      '      - name: Switched off',
      '        uses: actions/setup-node@v7',
      '        with:',
      '          package-manager-cache: false',
      '      - name: Never mentioned',
      '        uses: actions/setup-node@v7',
      '        with:',
      '          node-version: "22"',
      '      - name: Another step setting it does not count',
      '        uses: actions/other@v1',
      '        with:',
      '          package-manager-cache: false',
      '      - uses: actions/setup-node@v7',
      '        with:',
      '          # package-manager-cache: false',
      '          package-manager-cache: true',
      '      - uses: actions/setup-node@v7',
      '        with:',
      '          package-manager-cache: "false"',
      '      - name: With before uses',
      '        with:',
      '          package-manager-cache: false',
      '        uses: actions/setup-node@v7',
      '      - name: Quoted uses, never mentioned',
      '        uses: "actions/setup-node@v7"',
      '        with:',
      '          node-version: "22"',
      '      - name: Quoted uses, switched off',
      '        uses: "actions/setup-node@v7"',
      '        with:',
      '          package-manager-cache: false',
      '      - name: Under env, not with',
      '        uses: actions/setup-node@v7',
      '        env:',
      '          package-manager-cache: false',
      '      - { uses: actions/setup-node@v7, with: { node-version: "22" } }',
      '      - name: Quoted key, switched off',
      "        'uses': actions/setup-node@v7",
      '        with:',
      '          package-manager-cache: false',
      '      # uses: actions/setup-node@v7 in a comment is not a step',
    ].join('\n');
    expect(setupNodeStepsWithAutomaticCache(sample)).toEqual([9, 16, 28, 36, 39, 41]);
  });

  it('lists the actions a workflow uses', () => {
    const sample = [
      '      - uses: actions/checkout@3d3c42e # v7',
      '      - uses: "Actions/Setup-Node@v7"',
      "      - { uses: 'azure/login@v2', with: { client-id: x } }",
      '      - uses: ./.github/actions/local',
      '      - uses: docker://alpine:3',
      "      - 'uses': actions/setup-go@master",
      '      - "uses" : actions/setup-java@v4',
      "      - { 'uses': azure/functions-action@v1, with: { app-name: x } }",
      '      - {uses: actions/setup-ruby@v1}',
      '      - {name: x,uses: actions/setup-elixir@v1}',
      "      - { uses: actions/setup-dotnet@v4, with: { 'uses': } }",
      '      - uses:',
      '          actions/setup-python@v5',
      '      - run: echo "this step uses npm"',
      '      # uses: actions/cache@v5 in a comment',
      '      - run: echo "reuses nothing"',
    ].join('\n');
    expect(actionsUsed(sample)).toEqual([
      './.github/actions/local',
      'actions/checkout',
      'actions/setup-dotnet',
      'actions/setup-elixir',
      'actions/setup-go',
      'actions/setup-java',
      'actions/setup-node',
      'actions/setup-ruby',
      'azure/functions-action',
      'azure/login',
      'docker://alpine:3',
      'unreadable uses: - run: echo "this step uses npm"',
      'unreadable uses: - uses:',
      "unreadable uses: - { uses: actions/setup-dotnet@v4, with: { 'uses': } }",
    ]);
  });

  // A signed release must not contain anything that an earlier run, or a run for another ref, could have written to a cache.
  it('restores none in release.yml', () => {
    const text = fs.readFileSync(workflow, 'utf8');
    expect(text).toContain('actions/setup-node@');
    expect(cachingLines(text)).toEqual([]);
    expect(setupNodeStepsWithAutomaticCache(text)).toEqual([]);
  });

  it('uses only the actions listed here', () => {
    expect(actionsUsed(fs.readFileSync(workflow, 'utf8'))).toEqual(knownActions);
  });
});
