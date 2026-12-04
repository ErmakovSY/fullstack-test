import { createContext, useContext, useSyncExternalStore } from 'react';
import { type Session, type SessionStore } from './sessionStore';

export const SessionContext = createContext<SessionStore | null>(null);

export function useSessionStore(): SessionStore {
  const store = useContext(SessionContext);
  if (!store) throw new Error('useSessionStore must be used inside <SessionProvider>');
  return store;
}

/** The current customer session, or null before the customer has entered an email. */
export function useSession(): Session | null {
  const store = useSessionStore();
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

export interface CustomerSession {
  email: string;
  customer: NonNullable<Session['customer']>;
}

/**
 * The checked customer. Only for screens under <RequireCustomer>, which guarantees a lookup
 * result is present.
 */
export function useCustomer(): CustomerSession {
  const session = useSession();
  if (!session?.customer) throw new Error('useCustomer must be used under <RequireCustomer>');
  return { email: session.email, customer: session.customer };
}
