import { useEffect, useState } from 'react';

type Store = Pick<Storage, 'getItem' | 'setItem'>;

/** Fired on `window` when a save fails (storage full or blocked), and again when saving works. */
export const SAVE_EVENT = 'app:save';

/**
 * Read saved data. If it can't be read, the original text is kept under `<key>.damaged` before the app
 * starts empty, so the next save can't wipe out something that might still be recoverable.
 */
export function readSaved<T>(key: string, validate: (x: unknown) => T, empty: () => T, store: Store = localStorage): T {
  let raw: string | null = null;
  try {
    raw = store.getItem(key);
    if (raw) return validate(JSON.parse(raw));
  } catch {
    try {
      if (raw) store.setItem(`${key}.damaged`, raw);
    } catch {
      /* nowhere to keep it */
    }
  }
  return empty();
}

/** Save, without ever throwing: browsers refuse when storage is full or blocked. */
export function writeSaved(key: string, data: unknown, store: Store = localStorage): boolean {
  try {
    store.setItem(key, JSON.stringify(data));
    return true;
  } catch {
    return false;
  }
}

/** App state saved to this device on every change, and kept in step across open tabs. */
export function usePersisted<T>(key: string, validate: (x: unknown) => T, empty: () => T) {
  const [data, setData] = useState<T>(() => readSaved(key, validate, empty));
  useEffect(() => {
    window.dispatchEvent(new CustomEvent(SAVE_EVENT, { detail: writeSaved(key, data) }));
  }, [key, data]);
  useEffect(() => {
    const on = (e: StorageEvent) => {
      if (e.key !== key || !e.newValue) return;
      try {
        setData(validate(JSON.parse(e.newValue)));
      } catch {
        /* another tab wrote something unreadable: keep what we have */
      }
    };
    window.addEventListener('storage', on);
    return () => window.removeEventListener('storage', on);
  }, [key, validate]);
  return [data, setData] as const;
}
