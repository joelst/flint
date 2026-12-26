import path from 'node:path';
import { compile } from 'svelte/compiler';
import ts from 'typescript';

// 2304/2552: cannot find name; 18004: shorthand property with no value in scope.
const UNDECLARED_NAME_CODES = new Set([2304, 2552, 18004]);
const LIB_FILES = ['lib.es2023.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'];

/**
 * Identifiers a Svelte component reads without declaring them. A component marked
 * `@ts-nocheck` is invisible to svelte-check, and such a name only fails when the code runs.
 * The Svelte compiler erases types, so only value references remain in its output; checking that
 * output with unresolved imports (everything imported is `any`) flags a name that is neither
 * declared, imported, nor a browser global.
 *
 * @param {string} source component source
 * @param {string} [filename]
 * @returns {Array<{ code: number, message: string, compiled: string }>}
 */
export function findUndeclaredIdentifiers(source, filename = 'Component.svelte') {
  const { js } = compile(source, { filename, generate: 'client', dev: false });
  const virtualFile = path.resolve('__undeclared_identifiers__.js');
  const options = {
    allowJs: true,
    checkJs: true,
    noEmit: true,
    noResolve: true,
    skipLibCheck: true,
    strict: false,
    types: [],
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    lib: LIB_FILES,
  };
  const host = ts.createCompilerHost(options, true);
  const isVirtual = (name) => path.resolve(name) === virtualFile;
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, languageVersion, ...rest) =>
    isVirtual(name)
      ? ts.createSourceFile(name, js.code, languageVersion, true, ts.ScriptKind.JS)
      : getSourceFile(name, languageVersion, ...rest);
  const fileExists = host.fileExists.bind(host);
  host.fileExists = (name) => isVirtual(name) || fileExists(name);

  const program = ts.createProgram({ rootNames: [virtualFile], options, host });
  const sourceFile = program.getSourceFile(virtualFile);
  const lines = js.code.split('\n');
  return program
    .getSemanticDiagnostics(sourceFile)
    .filter((d) => UNDECLARED_NAME_CODES.has(d.code))
    .map((d) => ({
      code: d.code,
      message: ts.flattenDiagnosticMessageText(d.messageText, ' '),
      compiled: (lines[sourceFile.getLineAndCharacterOfPosition(d.start ?? 0).line] ?? '').trim(),
    }));
}
