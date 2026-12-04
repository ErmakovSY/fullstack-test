/**
 * Customer session: the email the customer entered and the result of the customer lookup.
 *
 * Kept in sessionStorage (per tab, cleared when the tab closes) and never in a URL, so personal
 * data does not end up in browser history, logs or caches (tab 4, sections 12 and 14). Falls back
 * to memory when storage is unavailable (private mode, blocked storage).
 */

/**
 * Lookup result kept for the session. Local placeholder: replaced by the customer lookup response
 * type from @fena/shared at gate B.
 */
export interface CustomerProfile {
  currency: string;
  deliveryCountry: string;
  [key: string]: unknown;
}

export interface Session {
  email: string;
  customer: CustomerProfile | null;
}

/** Methods are plain functions (no `this`), so they can be passed around unbound. */
export interface SessionStore {
  getSnapshot: () => Session | null;
  subscribe: (listener: () => void) => () => void;
  setSession: (session: Session) => void;
  /** Updates the lookup result of the current session (no-op without a session). */
  setCustomer: (customer: CustomerProfile | null) => void;
  clear: () => void;
}

export const SESSION_STORAGE_KEY = 'fena.session.v1';

function isSession(value: unknown): value is Session {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as { email?: unknown; customer?: unknown };
  return (
    typeof v.email === 'string' &&
    v.email.length > 0 &&
    (v.customer === null || (typeof v.customer === 'object' && v.customer !== undefined))
  );
}

function safeStorage(storage: Storage | undefined): Storage | undefined {
  try {
    if (!storage) return undefined;
    const probe = `${SESSION_STORAGE_KEY}.probe`;
    storage.setItem(probe, '1');
    storage.removeItem(probe);
    return storage;
  } catch {
    return undefined;
  }
}

function defaultStorage(): Storage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.sessionStorage;
  } catch {
    return undefined;
  }
}

export function createSessionStore(storage: Storage | undefined = defaultStorage()): SessionStore {
  const backing = safeStorage(storage);
  const listeners = new Set<() => void>();

  function read(): Session | null {
    if (!backing) return null;
    try {
      const raw = backing.getItem(SESSION_STORAGE_KEY);
      if (!raw) return null;
      const parsed: unknown = JSON.parse(raw);
      return isSession(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  // The snapshot is cached so useSyncExternalStore sees a stable reference between changes.
  let current: Session | null = read();

  function write(next: Session | null) {
    current = next;
    try {
      if (next) backing?.setItem(SESSION_STORAGE_KEY, JSON.stringify(next));
      else backing?.removeItem(SESSION_STORAGE_KEY);
    } catch {
      // Storage full or blocked: the in-memory value still serves this tab.
    }
    for (const listener of listeners) listener();
  }

  return {
    getSnapshot: () => current,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setSession: (session) => {
      write({ email: session.email.trim(), customer: session.customer });
    },
    setCustomer: (customer) => {
      if (current) write({ ...current, customer });
    },
    clear: () => {
      write(null);
    },
  };
}
