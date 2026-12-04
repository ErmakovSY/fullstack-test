/**
 * A tiny external store persisted in sessionStorage (per tab, cleared when the tab closes), for
 * useSyncExternalStore. Stored values are re-validated on load; anything invalid is dropped.
 * Falls back to memory when storage is unavailable (private mode, blocked storage).
 */
export interface StorageStore<T> {
  getSnapshot: () => T;
  subscribe: (listener: () => void) => () => void;
  set: (next: T | ((current: T) => T)) => void;
}

export function defaultSessionStorage(): Storage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.sessionStorage;
  } catch {
    return undefined;
  }
}

function usableStorage(storage: Storage | undefined, key: string): Storage | undefined {
  try {
    if (!storage) return undefined;
    storage.setItem(`${key}.probe`, '1');
    storage.removeItem(`${key}.probe`);
    return storage;
  } catch {
    return undefined;
  }
}

export function createStorageStore<T>(options: {
  key: string;
  storage: Storage | undefined;
  initial: T;
  /** Returns the value, or null when the stored data is invalid. */
  parse: (raw: unknown) => T | null;
  /** Values equal to this are removed from storage instead of written. */
  isEmpty?: (value: T) => boolean;
}): StorageStore<T> {
  const backing = usableStorage(options.storage, options.key);
  const listeners = new Set<() => void>();

  function read(): T {
    try {
      const raw = backing?.getItem(options.key);
      if (!raw) return options.initial;
      return options.parse(JSON.parse(raw)) ?? options.initial;
    } catch {
      return options.initial;
    }
  }

  let current = read();

  return {
    getSnapshot: () => current,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set: (next) => {
      current = typeof next === 'function' ? (next as (c: T) => T)(current) : next;
      try {
        if (options.isEmpty?.(current)) backing?.removeItem(options.key);
        else backing?.setItem(options.key, JSON.stringify(current));
      } catch {
        // Storage full or blocked: the in-memory value still serves this tab.
      }
      for (const listener of listeners) listener();
    },
  };
}
