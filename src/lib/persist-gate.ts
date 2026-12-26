/**
 * Write side of the `flint-chat-persist` settings blob; `chat-persistence.ts` is the read side.
 *
 * Nothing here touches storage until the caller reports that hydration finished. A write made
 * earlier (the autosave effect at mount, an event handler racing startup) would replace the saved
 * blob with in-memory defaults before it was ever read, and a read-modify-write of an unhydrated
 * blob would create or alter it ahead of `restoreChat()`.
 *
 * The caller owns the hydration flag and the error reporting. A storage failure is thrown once and
 * never retried here, so the caller can surface it instead of losing it.
 *
 * Storage is passed as a getter so that not even resolving `localStorage` happens before the gate:
 * where that access throws, a write attempted before hydration stays a silent no-op.
 */

import { parsePersistedState } from './chat-persistence';

/** The part of `Storage` these writers use, so a test can observe every call. */
export interface PersistStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * Write the whole settings blob unless hydration has not finished. Returns whether it wrote.
 *
 * `legacyThread` is the pre-v2 thread exactly as found at launch. It always occupies
 * `chatMessages`, whatever `settings` carries under that name, because it is the only remaining
 * copy of that thread, kept for rollback and as the migration source if the archive commit
 * failed. It is written back verbatim, never extended with live messages (that would double every
 * message against the localStorage budget) and never dropped. `undefined` means there was none,
 * and the key is omitted.
 *
 * `settings` is a thunk so nothing is read before the gate opens, which keeps a reactive caller
 * from depending on that state until then.
 */
export function writeSettingsBlob(
  getStorage: () => PersistStorage,
  key: string,
  hydrated: boolean,
  legacyThread: unknown,
  settings: () => Record<string, unknown>
): boolean {
  if (!hydrated) return false;
  getStorage().setItem(key, JSON.stringify({ ...settings(), chatMessages: legacyThread }));
  return true;
}

/**
 * Set `theme` inside the stored blob, leaving every other field, including the frozen legacy
 * thread, as it was. Returns whether it wrote.
 *
 * Skipped when the stored value is not usable as an object (unparseable, or valid JSON that is
 * not a plain object): rewriting it would destroy data that was never restored. An absent value
 * counts as an empty blob.
 */
export function writeThemeToBlob(
  getStorage: () => PersistStorage,
  key: string,
  hydrated: boolean,
  theme: string
): boolean {
  if (!hydrated) return false;
  const storage = getStorage();
  const stored = parsePersistedState(storage.getItem(key));
  if (stored.corrupt) return false;
  const blob = stored.data ?? {};
  blob.theme = theme;
  storage.setItem(key, JSON.stringify(blob));
  return true;
}

/**
 * The legacy thread to keep for the session: the one stored in the blob, or the previous capture
 * when the blob carries none. A stored `null` is a value, not an absence.
 */
export function captureLegacyThread(captured: unknown, stored: Record<string, unknown>): unknown {
  return stored.chatMessages !== undefined ? stored.chatMessages : captured;
}
