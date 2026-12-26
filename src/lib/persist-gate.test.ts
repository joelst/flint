import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { parsePersistedState } from './chat-persistence';
import {
  captureLegacyThread,
  writeSettingsBlob,
  writeThemeToBlob,
  type PersistStorage
} from './persist-gate';

const KEY = 'flint-chat-persist';

/** Storage holding one value that records every call, so "never touched" is observable. */
function recordingStorage(initial: string | null = null) {
  const calls: string[] = [];
  let value = initial;
  const storage: PersistStorage = {
    getItem(key) {
      calls.push(`get ${key}`);
      return value;
    },
    setItem(key, next) {
      calls.push(`set ${key}`);
      value = next;
    }
  };
  return { storage, resolve: () => storage, calls, stored: () => value };
}

const settings = () => ({ theme: 'dark', networkPort: 6123 });

describe('writeSettingsBlob', () => {
  it('writes nothing, and reads no settings, until hydration has finished', () => {
    const store = recordingStorage('{"theme":"light"}');
    const read = vi.fn(settings);

    expect(writeSettingsBlob(store.resolve, KEY, false, undefined, read)).toBe(false);

    expect(read).not.toHaveBeenCalled();
    expect(store.calls).toEqual([]);
    expect(store.stored()).toBe('{"theme":"light"}');
  });

  it('writes the settings once hydration has finished', () => {
    const store = recordingStorage('{"theme":"light"}');
    const read = vi.fn(settings);

    expect(writeSettingsBlob(store.resolve, KEY, true, undefined, read)).toBe(true);

    expect(read).toHaveBeenCalledTimes(1);
    expect(store.calls).toEqual([`set ${KEY}`]);
    expect(JSON.parse(store.stored()!)).toEqual({ theme: 'dark', networkPort: 6123 });
  });

  it.each([
    ['a populated thread', [{ id: 'm1', role: 'user', content: 'hello', extra: { n: [1, null, 'x'] } }]],
    ['an empty thread', []],
    ['a stored null', null]
  ])('writes the thread captured at launch back verbatim (%s)', (_label, thread) => {
    const store = recordingStorage();

    writeSettingsBlob(store.resolve, KEY, true, thread, settings);

    expect(JSON.parse(store.stored()!).chatMessages).toEqual(thread);
  });

  it('never lets live messages in the settings replace or stand in for the launch thread', () => {
    const live = [{ role: 'user', content: 'typed this session' }];
    const launch = [{ role: 'user', content: 'from the old build' }];

    const withLaunch = recordingStorage();
    writeSettingsBlob(withLaunch.resolve, KEY, true, launch, () => ({ theme: 'dark', chatMessages: live }));
    expect(JSON.parse(withLaunch.stored()!).chatMessages).toEqual(launch);

    const without = recordingStorage();
    writeSettingsBlob(without.resolve, KEY, true, undefined, () => ({ theme: 'dark', chatMessages: live }));
    expect(JSON.parse(without.stored()!)).toEqual({ theme: 'dark' });
  });

  it('lets a storage failure reach the caller and does not retry the write', () => {
    const setItem = vi.fn(() => {
      throw new Error('QuotaExceededError');
    });

    const storage = () => ({ getItem: () => null, setItem });

    expect(() => writeSettingsBlob(storage, KEY, true, undefined, settings)).toThrow('QuotaExceededError');
    expect(setItem).toHaveBeenCalledTimes(1);
  });

  it('writes nothing when the settings cannot be read', () => {
    const store = recordingStorage('{"theme":"light"}');

    expect(() =>
      writeSettingsBlob(store.resolve, KEY, true, undefined, () => {
        throw new Error('unreadable state');
      })
    ).toThrow('unreadable state');

    expect(store.calls).toEqual([]);
  });
});

describe('writeThemeToBlob', () => {
  it('neither reads nor writes storage until hydration has finished', () => {
    const store = recordingStorage('{"theme":"light"}');

    expect(writeThemeToBlob(store.resolve, KEY, false, 'dark')).toBe(false);

    expect(store.calls).toEqual([]);
    expect(store.stored()).toBe('{"theme":"light"}');
  });

  it('changes only the theme once hydrated, keeping every other field and the legacy thread', () => {
    const thread = [{ role: 'user', content: 'old', images: ['data:image/png;base64,AAAA'] }];
    const store = recordingStorage(
      JSON.stringify({ selectedModelAlias: 'qwen3-0.6b', theme: 'light', chatMessages: thread, networkPort: 6123 })
    );

    expect(writeThemeToBlob(store.resolve, KEY, true, 'dark')).toBe(true);

    expect(store.calls).toEqual([`get ${KEY}`, `set ${KEY}`]);
    expect(JSON.parse(store.stored()!)).toEqual({
      selectedModelAlias: 'qwen3-0.6b',
      theme: 'dark',
      chatMessages: thread,
      networkPort: 6123
    });
  });

  it.each([[null], ['']])('treats an absent blob (%j) as empty', (absent) => {
    const store = recordingStorage(absent);

    expect(writeThemeToBlob(store.resolve, KEY, true, 'dark')).toBe(true);

    expect(store.stored()).toBe('{"theme":"dark"}');
  });

  it.each([
    ['unparseable', '{not json'],
    ['a null literal', 'null'],
    ['an array root', '[1,2,3]'],
    ['a string root', '"text"'],
    ['a number root', '42']
  ])('leaves a stored value that is not a usable object untouched (%s)', (_label, raw) => {
    const store = recordingStorage(raw);

    expect(writeThemeToBlob(store.resolve, KEY, true, 'dark')).toBe(false);

    expect(store.stored()).toBe(raw);
    expect(store.calls).toEqual([`get ${KEY}`]);
  });

  it('lets a read failure reach the caller without writing', () => {
    const setItem = vi.fn();
    const getItem = vi.fn(() => {
      throw new Error('SecurityError');
    });

    expect(() => writeThemeToBlob(() => ({ getItem, setItem }), KEY, true, 'dark')).toThrow('SecurityError');
    expect(setItem).not.toHaveBeenCalled();
  });

  it('lets a write failure reach the caller and does not retry it', () => {
    const setItem = vi.fn(() => {
      throw new Error('QuotaExceededError');
    });

    const storage = () => ({ getItem: () => '{}', setItem });

    expect(() => writeThemeToBlob(storage, KEY, true, 'dark')).toThrow('QuotaExceededError');
    expect(setItem).toHaveBeenCalledTimes(1);
  });
});

describe('storage resolution', () => {
  const unavailable = (): PersistStorage => {
    throw new Error('SecurityError');
  };

  it.each([
    ['writeSettingsBlob', (hydrated: boolean) => writeSettingsBlob(unavailable, KEY, hydrated, undefined, settings)],
    ['writeThemeToBlob', (hydrated: boolean) => writeThemeToBlob(unavailable, KEY, hydrated, 'dark')]
  ])('%s does not resolve storage before hydration, so unavailable storage stays a silent no-op', (_name, write) => {
    expect(write(false)).toBe(false);
    expect(() => write(true)).toThrow('SecurityError');
  });
});

describe('captureLegacyThread', () => {
  const thread = [{ role: 'user', content: 'from the old build' }];

  it('captures the stored thread as found, including an empty one and a null', () => {
    expect(captureLegacyThread(undefined, { chatMessages: thread })).toBe(thread);
    expect(captureLegacyThread(undefined, { chatMessages: [] })).toEqual([]);
    expect(captureLegacyThread(thread, { chatMessages: null })).toBeNull();
  });

  it('keeps the previous capture when the stored blob carries no thread', () => {
    expect(captureLegacyThread(thread, { theme: 'dark' })).toBe(thread);
    expect(captureLegacyThread(undefined, { theme: 'dark' })).toBeUndefined();
  });

  it('survives launch and every later write: what restore captures is what the blob still holds', () => {
    const legacy = [{ id: 'm1', role: 'user', content: 'from the old build', attachments: [{ name: 'a.txt' }] }];
    const store = recordingStorage(JSON.stringify({ theme: 'light', chatMessages: legacy }));

    const captured = captureLegacyThread(undefined, parsePersistedState(store.storage.getItem(KEY)).data!);
    writeSettingsBlob(store.resolve, KEY, true, captured, () => ({ theme: 'dark' }));
    expect(JSON.parse(store.stored()!)).toEqual({ theme: 'dark', chatMessages: legacy });

    writeThemeToBlob(store.resolve, KEY, true, 'light');
    expect(JSON.parse(store.stored()!)).toEqual({ theme: 'light', chatMessages: legacy });
  });
});

// The page is `@ts-nocheck` and cannot be mounted in a unit test, so the compiler cannot see a
// stale or removed gate there. These read the source and fail when a write bypasses the gate.
describe('+page.svelte persistence wiring', () => {
  const page = readFileSync(join(process.cwd(), 'src', 'routes', '+page.svelte'), 'utf8').replace(/\r\n/g, '\n');
  const saveCall = /\b(?:persistChat|saveConversations)\(\)/;

  /** Bodies of the top-level `$effect(() => { … })` blocks, without their comment lines. */
  function effectBodies(source: string): string[] {
    return source
      .split('\n  $effect(() => {\n')
      .slice(1)
      .map((chunk) => chunk.slice(0, chunk.indexOf('\n  });\n')).replace(/^\s*\/\/.*$/gm, ''));
  }

  function restoreChatBody(): string {
    const start = page.indexOf('function restoreChat(): boolean {');
    expect(start).toBeGreaterThan(-1);
    return page.slice(start, page.indexOf('\n  }\n', start));
  }

  it('writes the settings blob only through the hydration-gated writers', () => {
    const writers = [
      /writeSettingsBlob\(\s*\(\)\s*=>\s*localStorage,\s*PERSIST_KEY,\s*hydrated,\s*legacyThreadAtLaunch,/g,
      /writeThemeToBlob\(\s*\(\)\s*=>\s*localStorage,\s*PERSIST_KEY,\s*hydrated,\s*theme\)/g
    ];
    for (const writer of writers) expect(page.match(writer)).toHaveLength(1);

    let rest = page
      .replace(/const PERSIST_KEY = ["']flint-chat-persist["'];/, '')
      .replace(/localStorage\.getItem\(PERSIST_KEY\)/g, '');
    for (const writer of writers) rest = rest.replace(writer, '');
    expect(rest.split('\n').filter((line) => line.includes('PERSIST_KEY'))).toEqual([]);
  });

  it('captures the launch thread once, in restoreChat(), and assigns it nowhere else', () => {
    const assignments = page.match(/\blegacyThreadAtLaunch\s*=(?!=)[^;]*;/g) ?? [];
    expect(assignments).toHaveLength(1);
    expect(assignments[0]).toMatch(
      /^legacyThreadAtLaunch\s*=\s*captureLegacyThread\(\s*legacyThreadAtLaunch,\s*data\s*\);$/
    );
    expect(restoreChatBody()).toContain(assignments[0]);
  });

  it('enables autosave only from the verdict of restoreChat(), after it ran', () => {
    const assignments = (page.match(/\bhydrated\s*=(?!=)[^;]*;/g) ?? []).map((text) => text.replace(/\s+/g, ' '));
    expect(assignments).toEqual(['hydrated = $state(false);', 'hydrated = mayPersist;']);

    const verdict = page.indexOf('mayPersist = restoreChat();');
    expect(verdict).toBeGreaterThan(-1);
    expect(page.indexOf('hydrated = mayPersist;')).toBeGreaterThan(verdict);
  });

  it('starts without an autosave verdict, so a throw before restoreChat() leaves autosave off', () => {
    expect(page).toMatch(
      /\n {4}let mayPersist = false;\n {4}try \{\n {6}loadConversations\(\);\n {6}mayPersist = restoreChat\(\);/
    );
    expect(page).not.toMatch(/let mayPersist = true;/);
  });

  it('keeps autosave off when the stored settings cannot be read or backed up', () => {
    const body = restoreChatBody();
    const readFailure = body.slice(body.indexOf('} catch (e: any) {'), body.indexOf('\n    }\n'));
    expect(readFailure).toContain('settingsUnreadable = true;');
    expect(readFailure).toContain('return false;');
    expect(body).toMatch(/return mayEnableAutosave\(parsed,\s*preserved\);/);
  });

  it('gates both autosave effects on hydration before they save anything', () => {
    const saving = effectBodies(page).filter((body) => saveCall.test(body));
    expect(saving).toHaveLength(2);
    for (const body of saving) {
      const gate = body.indexOf('if (!hydrated) return;');
      expect(gate).toBeGreaterThanOrEqual(0);
      expect(gate).toBeLessThan(body.search(saveCall));
    }
  });
});
