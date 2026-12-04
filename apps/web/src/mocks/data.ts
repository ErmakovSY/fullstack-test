/**
 * Seed data for the mock backend (development on mocks and component tests). Shaped like the
 * provided customer and product data: prices per currency (optional), stock with a backorder flag,
 * coupons nested in customers. The first customer and products match the @fena/shared examples.
 */
import {
  type Country,
  type Coupon,
  type Currency,
  type Customer,
  exampleCustomerLookup,
  type ProductCategory,
  type TaxCategory,
} from '@fena/shared';

export interface MockProduct {
  id: string;
  name: string;
  shortDescription: string;
  category: ProductCategory;
  taxCategory: TaxCategory;
  prices: Partial<Record<Currency, number>>;
  inStock: number;
  stockReserved: number;
  allowSellingWhenOutOfStock: boolean;
}

/** A coupon as stored: the lookup fields minus the computed ones, plus uses taken. */
export type MockCoupon = Omit<Coupon, 'usesRemaining' | 'unavailableReason'> & { used: number };

export interface MockCustomer {
  customer: Customer;
  coupons: MockCoupon[];
}

export const VAT_RATES_BPS: Record<Country, Record<TaxCategory, number>> = {
  GB: { standard: 2000, reduced: 500, zero: 0 },
  IE: { standard: 2300, reduced: 1350, zero: 0 },
};

function coupon(partial: Partial<MockCoupon> & Pick<MockCoupon, 'code' | 'discountPercentage'>) {
  return {
    category: null,
    expired: false,
    validFrom: null,
    validUntil: null,
    minSubtotalMinor: null,
    maxDiscountMinor: null,
    maxUses: 1,
    used: 0,
    ...partial,
  } satisfies MockCoupon;
}

export function seedCustomers(): MockCustomer[] {
  const [furn10, old20] = exampleCustomerLookup.coupons;
  return [
    {
      customer: { ...exampleCustomerLookup.customer },
      coupons: [
        coupon({ ...furn10!, used: 0 }),
        coupon({ ...old20!, used: 0 }),
        coupon({ code: 'BIG15', discountPercentage: 15, minSubtotalMinor: 30_000 }),
        coupon({
          code: 'TECH20',
          discountPercentage: 20,
          category: 'electronics',
          maxDiscountMinor: 1_500,
        }),
        coupon({ code: 'FREE100', discountPercentage: 100 }),
      ],
    },
    {
      customer: {
        id: 'cust-ie',
        name: 'Seán Murphy',
        email: 'Sean.Murphy@example.ie',
        deliveryCountry: 'IE',
        orderCurrency: 'EUR',
      },
      coupons: [
        coupon({ code: 'WELCOME5', discountPercentage: 5 }),
        coupon({ code: 'USED10', discountPercentage: 10, used: 1 }),
      ],
    },
  ];
}

export function seedProducts(): MockProduct[] {
  const product = (p: Omit<MockProduct, 'stockReserved'>): MockProduct => ({
    ...p,
    stockReserved: 0,
  });
  return [
    product({
      id: 'prod-desk',
      name: 'Oak desk',
      shortDescription: 'Solid oak writing desk',
      category: 'furniture',
      taxCategory: 'standard',
      prices: { GBP: 10_000, EUR: 11_500 },
      inStock: 20,
      allowSellingWhenOutOfStock: false,
    }),
    product({
      id: 'prod-headphones',
      name: 'Headphones',
      shortDescription: 'Over-ear wireless headphones',
      category: 'electronics',
      taxCategory: 'standard',
      prices: { GBP: 4_999, EUR: 5_799 },
      inStock: 4,
      allowSellingWhenOutOfStock: false,
    }),
    product({
      id: 'prod-eur-only',
      name: 'Lamp (IE only)',
      shortDescription: 'Sold in EUR only',
      category: null,
      taxCategory: 'standard',
      prices: { EUR: 2_500 },
      inStock: 30,
      allowSellingWhenOutOfStock: false,
    }),
    product({
      id: 'prod-chair',
      name: 'Desk chair',
      shortDescription: 'Ergonomic chair, ships in 3 weeks when out of stock',
      category: 'furniture',
      taxCategory: 'standard',
      prices: { GBP: 6_500, EUR: 7_500 },
      inStock: 0,
      allowSellingWhenOutOfStock: true,
    }),
    product({
      id: 'prod-monitor',
      name: '27" monitor',
      shortDescription: '4K IPS monitor',
      category: 'electronics',
      taxCategory: 'standard',
      prices: { GBP: 18_999, EUR: 21_999 },
      inStock: 0,
      allowSellingWhenOutOfStock: false,
    }),
    product({
      id: 'prod-guide',
      name: 'Printed assembly guide',
      shortDescription: 'Zero-rated printed book',
      category: null,
      taxCategory: 'zero',
      prices: { GBP: 1_200, EUR: 1_400 },
      inStock: 50,
      allowSellingWhenOutOfStock: false,
    }),
  ];
}
