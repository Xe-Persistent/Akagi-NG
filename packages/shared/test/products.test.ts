import { describe, expect, it } from 'vitest';

import { canStackOnto, getProduct, isDowngrade, isUpgrade, PRODUCTS } from '../src/products.js';

describe('MJOT products', () => {
  it('pairs each Pro term with the matching Max term and price', () => {
    expect(new Set(PRODUCTS.map(({ id }) => id)).size).toBe(8);
    for (const product of PRODUCTS) {
      if (product.plan !== 'pro') continue;
      expect(getProduct(product.id.replace('pro-', 'max-'))).toMatchObject({
        plan: 'max',
        days: product.days,
        price: product.price * 2,
      });
    }
    expect(getProduct('max-lifetime')).toBeUndefined();
  });

  it('allows a known upgrade or the same nonempty plan without guessing future plan order', () => {
    expect(isUpgrade('pro', 'max')).toBe(true);
    expect(canStackOnto('pro', 'max')).toBe(true);
    expect(isDowngrade('max', 'pro')).toBe(true);
    expect(canStackOnto('max', 'pro')).toBe(false);
    expect(canStackOnto('future', 'future')).toBe(true);
    expect(canStackOnto('future', 'max')).toBe(false);
    expect(canStackOnto('', '')).toBe(false);
  });
});
