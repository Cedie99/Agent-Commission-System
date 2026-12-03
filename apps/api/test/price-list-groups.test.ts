import { describe, expect, it } from 'vitest';
import { priceListGroups } from '../src/rates/price-list-groups';

// Invented names that follow ERIC6's patterns.
const labels = (names: string[]) => Object.fromEntries([...priceListGroups(names)].map(([n, g]) => [n, g.label]));

describe('price list groups', () => {
  it('puts every version of a product line together, with or without DRO', () => {
    const names = ['ZEBRA DEALER', 'ZEBRA DISTRIBUTOR', 'ZEBRA SRP', 'DRO ZEBRA SRP', '6% DRO ZEBRA DEALER', 'ZEBRA DISTRI.(CASH) LAUNCH DAY'];
    expect(labels(names)).toEqual(Object.fromEntries(names.map((n) => [n, 'ZEBRA'])));
  });

  it('reads percentages, days, sizes and months as versions', () => {
    expect(new Set(Object.values(labels(['10 YAK LUBRICANTS', '5 DRO YAK LUBRICANTS', 'DRO YAK LUBRICANTS SEPT 2026'])))).toEqual(new Set(['YAK LUBRICANTS']));
    expect(Object.keys(labels(['30D HERON GROUP', 'COD DRO HERON GROUP']))).toHaveLength(2);
    expect(Object.keys(labels(['OTTER 1KL AND ABOVE', 'OTTER 500L AND ABOVE']))).toHaveLength(2);
  });

  it('keeps a misspelled list in its group and names the group after the usual spelling', () => {
    expect(labels(['10 YAK LUBRICANTS', '5 YAK LUBRICANTS', 'YAK LUBRCANTS SEPT 2026'])['YAK LUBRCANTS SEPT 2026']).toBe('YAK LUBRICANTS');
  });

  it('names a group after the whole name, not only its first word', () => {
    expect(labels(['COD/PREPAID SALE ON AGING', 'TERMS SALE ON AGING'])).toEqual({ 'COD/PREPAID SALE ON AGING': 'SALE ON AGING', 'TERMS SALE ON AGING': 'SALE ON AGING' });
  });

  it('adds a list that has the group in brackets', () => {
    expect(labels(['ZEBRA DEALER', 'ZEBRA SRP', 'CORNER SHOP (ZEBRA)', 'CORNER SHOP'])['CORNER SHOP (ZEBRA)']).toBe('ZEBRA');
  });

  it('does not group customers that only share a first word, or a list with its DRO twin', () => {
    expect(labels(['SILVER DRAGON SHIPPING', 'SILVER ROAD INC.', 'SILVER EVER BUILDERS'])).toEqual({});
    expect(labels(['CORNER SHOP', 'DRO CORNER SHOP', 'OTTER DEALER', 'DRO OTTER DEALER'])).toEqual({});
    expect(labels(['BLUE CHEMICAL INC', 'CHEMICAL PRICELIST DEALER', 'CHEMICAL PRICELIST SRP'])).not.toHaveProperty('BLUE CHEMICAL INC');
  });

  it('copes with odd names', () => {
    expect(labels(['', '   ', '5% ', 'DRO', '(PL)', '#1 SHOP'])).toEqual({});
  });
});
