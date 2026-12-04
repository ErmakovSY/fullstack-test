// Stock rules. Available = on hand − reserved. With backorder allowed, on hand may go below zero.
import type { ProductUnavailableReason, StockLevel } from '@fena/shared';

/** Available quantity at or below this shows as "low" in the catalogue. */
export const LOW_STOCK_THRESHOLD = 5;

export interface StockState {
  inStock: number;
  stockReserved: number;
  allowSellingWhenOutOfStock: boolean;
}

export function availableQuantity(stock: StockState): number {
  return stock.inStock - stock.stockReserved;
}

/**
 * Whether `quantity` more units can be reserved. The API enforces the same rule atomically:
 * UPDATE products SET stock_reserved = stock_reserved + q
 * WHERE id = $1 AND (allow_selling_when_out_of_stock OR in_stock - stock_reserved >= q).
 */
export function canReserve(stock: StockState, quantity: number): boolean {
  return stock.allowSellingWhenOutOfStock || availableQuantity(stock) >= quantity;
}

/** Approximate availability for display; never used to decide an order. */
export function stockLevel(stock: StockState): StockLevel {
  const available = availableQuantity(stock);
  if (available <= 0) return stock.allowSellingWhenOutOfStock ? 'backorder' : 'out_of_stock';
  return available <= LOW_STOCK_THRESHOLD ? 'low' : 'in_stock';
}

/** Catalogue flag: a price in the currency is required, then stock (or backorder). */
export function productAvailability(
  unitNetMinor: number | null,
  stock: StockState,
): { purchasable: boolean; unavailableReason: ProductUnavailableReason | null } {
  if (unitNetMinor === null) {
    return { purchasable: false, unavailableReason: 'NO_PRICE_IN_CURRENCY' };
  }
  if (!canReserve(stock, 1)) return { purchasable: false, unavailableReason: 'OUT_OF_STOCK' };
  return { purchasable: true, unavailableReason: null };
}
