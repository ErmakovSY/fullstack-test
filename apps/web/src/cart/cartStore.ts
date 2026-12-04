/**
 * The cart: lines, chosen coupon and delivery country, kept in sessionStorage so a reload keeps
 * the basket. Prices are never stored here: they always come from the preview.
 */
import {
  CountrySchema,
  CouponCodeSchema,
  type Country,
  MAX_LINE_QUANTITY,
  MAX_ORDER_LINES,
  OrderLineRequestSchema,
  type OrderLineRequest,
} from '@fena/shared';
import { createStorageStore, defaultSessionStorage } from '../lib/storageStore';

export interface Cart {
  lines: OrderLineRequest[];
  couponCode: string | null;
  /** null: the customer's profile country. */
  deliveryCountry: Country | null;
}

export interface CartStore {
  getSnapshot: () => Cart;
  subscribe: (listener: () => void) => () => void;
  /** Sets a product's quantity; 0 removes the line. Clamped to 0–99. */
  setQuantity: (productId: string, quantity: number) => void;
  setCouponCode: (code: string | null) => void;
  setDeliveryCountry: (country: Country | null) => void;
  /** Empties the basket and coupon after an order; keeps the delivery country. */
  clearItems: () => void;
  /** Everything back to empty (switching customer). */
  reset: () => void;
}

export const CART_STORAGE_KEY = 'fena.cart.v1';
export const EMPTY_CART: Cart = { lines: [], couponCode: null, deliveryCountry: null };

export function clampQuantity(quantity: number): number {
  if (!Number.isFinite(quantity)) return 0;
  return Math.min(MAX_LINE_QUANTITY, Math.max(0, Math.trunc(quantity)));
}

function parseCart(raw: unknown): Cart | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { lines, couponCode, deliveryCountry } = raw as Record<string, unknown>;
  if (!Array.isArray(lines)) return null;
  const validLines = lines.flatMap((line) => {
    const parsed = OrderLineRequestSchema.safeParse(line);
    return parsed.success ? [parsed.data] : [];
  });
  const code = CouponCodeSchema.safeParse(couponCode);
  const country = CountrySchema.safeParse(deliveryCountry);
  return {
    lines: validLines.slice(0, MAX_ORDER_LINES),
    couponCode: code.success ? code.data : null,
    deliveryCountry: country.success ? country.data : null,
  };
}

export function cartItemCount(cart: Cart): number {
  return cart.lines.reduce((sum, line) => sum + line.quantity, 0);
}

export function createCartStore(storage: Storage | undefined = defaultSessionStorage()): CartStore {
  const store = createStorageStore<Cart>({
    key: CART_STORAGE_KEY,
    storage,
    initial: EMPTY_CART,
    parse: parseCart,
    isEmpty: (cart) =>
      cart.lines.length === 0 && cart.couponCode === null && cart.deliveryCountry === null,
  });

  return {
    getSnapshot: store.getSnapshot,
    subscribe: store.subscribe,
    setQuantity: (productId, quantity) =>
      store.set((cart) => {
        const q = clampQuantity(quantity);
        const exists = cart.lines.some((line) => line.productId === productId);
        let lines: OrderLineRequest[];
        if (q === 0) lines = cart.lines.filter((line) => line.productId !== productId);
        else if (exists)
          lines = cart.lines.map((line) =>
            line.productId === productId ? { ...line, quantity: q } : line,
          );
        else if (cart.lines.length >= MAX_ORDER_LINES) return cart;
        else lines = [...cart.lines, { productId, quantity: q }];
        return { ...cart, lines };
      }),
    setCouponCode: (couponCode) => store.set((cart) => ({ ...cart, couponCode })),
    setDeliveryCountry: (deliveryCountry) => store.set((cart) => ({ ...cart, deliveryCountry })),
    clearItems: () => store.set((cart) => ({ ...cart, lines: [], couponCode: null })),
    reset: () => store.set(EMPTY_CART),
  };
}
