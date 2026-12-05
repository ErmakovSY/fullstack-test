/**
 * Customer session: the email the customer entered and the result of POST /customers/lookup
 * (profile, currency, default delivery country, coupons).
 *
 * Kept in sessionStorage and never in a URL, so personal data does not end up in browser
 * history, logs or caches (tab 4, sections 12 and 14). The stored lookup is read with the same
 * lenient schema as the API answer (../api/contract), so a session saved with a newer coupon reason
 * code still loads.
 */
import {
  ClientCustomerLookupResponseSchema as CustomerLookupResponseSchema,
  type ClientCustomerLookupResponse as CustomerLookupResponse,
} from '../api/contract';
import { createStorageStore, defaultSessionStorage } from '../lib/storageStore';

export interface Session {
  /** Exactly as entered: the API matches it case-sensitively and never trims it. */
  email: string;
  /** Lookup result; null until the email has been checked. */
  customer: CustomerLookupResponse | null;
}

/** Methods are plain functions (no `this`), so they can be passed around unbound. */
export interface SessionStore {
  getSnapshot: () => Session | null;
  subscribe: (listener: () => void) => () => void;
  setSession: (session: Session) => void;
  /** Updates the lookup result of the current session (no-op without a session). */
  setCustomer: (customer: CustomerLookupResponse | null) => void;
  clear: () => void;
}

export const SESSION_STORAGE_KEY = 'fena.session.v1';

function parseSession(raw: unknown): Session | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { email, customer } = raw as { email?: unknown; customer?: unknown };
  if (typeof email !== 'string' || email.length === 0) return null;
  if (customer === null) return { email, customer: null };
  const parsed = CustomerLookupResponseSchema.safeParse(customer);
  return parsed.success ? { email, customer: parsed.data } : null;
}

export function createSessionStore(
  storage: Storage | undefined = defaultSessionStorage(),
): SessionStore {
  const store = createStorageStore<Session | null>({
    key: SESSION_STORAGE_KEY,
    storage,
    initial: null,
    parse: parseSession,
    isEmpty: (value) => value === null,
  });
  return {
    getSnapshot: store.getSnapshot,
    subscribe: store.subscribe,
    setSession: (session) => store.set({ email: session.email, customer: session.customer }),
    setCustomer: (customer) => store.set((current) => (current ? { ...current, customer } : null)),
    clear: () => store.set(null),
  };
}
