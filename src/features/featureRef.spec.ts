import { describe, expect, it } from 'vitest';
import { parseFeatureRef } from './featureRef.js';

describe('parseFeatureRef', () => {
  it('parses a qualified reference', () => {
    expect(parseFeatureRef('storefront:cart/totals')).toEqual({
      project: 'storefront',
      id: 'cart/totals',
    });
  });

  it('parses a local reference', () => {
    expect(parseFeatureRef('cart/totals')).toEqual({ project: null, id: 'cart/totals' });
  });

  it.each([
    '',
    'cart',
    ':cart/totals',
    'storefront:cart',
    'Storefront:cart/totals',
    'storefront:billing:cart/totals',
    'storefront:cart/totals/extra',
    'cart/Totals',
  ])('rejects %j', (reference) => {
    expect(parseFeatureRef(reference)).toBeNull();
  });
});
