import { createContext, useContext, useSyncExternalStore } from 'react';
import { type Cart, type CartStore } from './cartStore';

export const CartContext = createContext<CartStore | null>(null);

export function useCartStore(): CartStore {
  const store = useContext(CartContext);
  if (!store) throw new Error('useCartStore must be used inside <CartProvider>');
  return store;
}

export function useCart(): Cart {
  const store = useCartStore();
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}
