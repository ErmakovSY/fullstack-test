import { describe, expect, it, vi } from 'vitest';
import { createSessionStore, SESSION_STORAGE_KEY } from './sessionStore';

describe('createSessionStore', () => {
  it('persists the session in sessionStorage and restores it in a new store', () => {
    const store = createSessionStore(window.sessionStorage);
    expect(store.getSnapshot()).toBeNull();

    store.setSession({ email: '  Ada@Example.com ', customer: null });
    expect(store.getSnapshot()).toEqual({ email: 'Ada@Example.com', customer: null });
    expect(window.localStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();

    store.setCustomer({ currency: 'GBP', deliveryCountry: 'GB' });
    const reloaded = createSessionStore(window.sessionStorage);
    expect(reloaded.getSnapshot()).toEqual({
      email: 'Ada@Example.com',
      customer: { currency: 'GBP', deliveryCountry: 'GB' },
    });
  });

  it('notifies subscribers and returns a stable snapshot between changes', () => {
    const store = createSessionStore(window.sessionStorage);
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    store.setSession({ email: 'a@b.c', customer: null });
    expect(store.getSnapshot()).toBe(store.getSnapshot());
    store.clear();
    expect(listener).toHaveBeenCalledTimes(2);
    expect(store.getSnapshot()).toBeNull();
    expect(window.sessionStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();

    unsubscribe();
    store.setSession({ email: 'a@b.c', customer: null });
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('ignores corrupt stored data', () => {
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, '{not json');
    expect(createSessionStore(window.sessionStorage).getSnapshot()).toBeNull();
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify({ email: 42 }));
    expect(createSessionStore(window.sessionStorage).getSnapshot()).toBeNull();
  });

  it('keeps working in memory when storage is blocked', () => {
    const blocked = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    } as unknown as Storage;
    const store = createSessionStore(blocked);
    store.setSession({ email: 'a@b.c', customer: null });
    expect(store.getSnapshot()?.email).toBe('a@b.c');
  });
});
