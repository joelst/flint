import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { findUndeclaredIdentifiers } from './find-undeclared-identifiers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function component(script, markup = '') {
  return `<script lang="ts">\n${script}\n</script>\n${markup}\n`;
}

describe('findUndeclaredIdentifiers', () => {
  it('flags a script name that is never declared, as the Arena VRAM summary once did', () => {
    const found = findUndeclaredIdentifiers(
      component(`
        function summarize(gpus: Array<{ totalMb: number }>) {
          for (const g of gpus) totalMb += g.totalMb;
          return { totalMb };
        }
        export const run = summarize;
      `),
    );
    expect(found.map((f) => f.code).sort()).toEqual([18004, 2304]);
    expect(found.every((f) => f.message.includes("'totalMb'"))).toBe(true);
  });

  it('flags a name that only the markup reads', () => {
    const found = findUndeclaredIdentifiers(component('let shown = $state(true);', '{#if shown}<p>{ghost}</p>{/if}'));
    expect(found).toHaveLength(1);
    expect(found[0].message).toContain("'ghost'");
  });

  it('accepts declarations, imports, runes, loop variables, snippet parameters and browser globals', () => {
    const found = findUndeclaredIdentifiers(
      component(
        `
        import { tick } from '$lib/not-resolved';
        type Row = { id: number; label: MissingType };
        let rows = $state<Row[]>([]);
        let total = $derived(rows.length);
        const stamp = () => localStorage.getItem(String(window.innerWidth)) ?? String(total);
        async function go() { await tick(); return stamp(); }
      `,
        '{#snippet item(row)}<li>{row.label}</li>{/snippet}{#each rows as row (row.id)}{@render item(row)}{/each}<button onclick={go}>go</button>',
      ),
    );
    expect(found).toEqual([]);
  });

  it('finds no undeclared name in any component that opts out of svelte-check', () => {
    const opted = fs
      .readdirSync(path.join(root, 'src'), { recursive: true })
      .map(String)
      .filter((file) => file.endsWith('.svelte'))
      .map((file) => path.join(root, 'src', file))
      .filter((file) => fs.readFileSync(file, 'utf8').includes('@ts-nocheck'));
    expect(opted.map((file) => path.relative(root, file).replaceAll('\\', '/'))).toContain('src/routes/+page.svelte');
    for (const file of opted) {
      expect(findUndeclaredIdentifiers(fs.readFileSync(file, 'utf8'), path.basename(file)), file).toEqual([]);
    }
  }, 120_000);
});
