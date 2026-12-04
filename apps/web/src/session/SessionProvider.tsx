import { type ReactNode } from 'react';
import { type SessionStore } from './sessionStore';
import { SessionContext } from './useSession';

export function SessionProvider({ store, children }: { store: SessionStore; children: ReactNode }) {
  return <SessionContext.Provider value={store}>{children}</SessionContext.Provider>;
}
