import { type ReactNode } from 'react';
import { type CartStore } from './cartStore';
import { CartContext } from './useCart';

export function CartProvider({ store, children }: { store: CartStore; children: ReactNode }) {
  return <CartContext.Provider value={store}>{children}</CartContext.Provider>;
}
