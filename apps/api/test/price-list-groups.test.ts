import { describe, expect, it } from 'vitest';
import { priceListGroups } from '../src/rates/price-list-groups';

// Invented names that follow ERIC6's patterns.
const labels = (names: string[]) => Object.fromEntries([...priceListGroups(names)].map(([n, g]) => [n, g.label]));
const keys = (names: string[]) => new Set([...priceListGroups(names).values()].map((g) => g.key));

describe('product line groups', () => {
  it('puts every version of a product line together, with or without DRO', () => {
    const names = ['ZEBRA DEALER', 'ZEBRA DISTRIBUTOR', 'ZEBRA SRP', 'DRO ZEBRA SRP', '6% DRO ZEBRA DEALER', 'ZEBRA DISTRI.(CASH) LAUNCH DAY'];
    expect(labels(names)).toEqual(Object.fromEntries(names.map((n) => [n, 'ZEBRA'])));
  });

  it('reads percentages, days, sizes and months as versions', () => {
    expect(new Set(Object.values(labels(['10 YAK LUBRICANTS', '5 DRO YAK LUBRICANTS', 'DRO YAK LUBRICANTS SEPT 2026'])))).toEqual(new Set(['YAK LUBRICANTS']));
    expect(keys(['30D HERON GROUP', 'COD DRO HERON GROUP']).size).toBe(1);
    expect(keys(['OTTER 1KL AND ABOVE', 'OTTER 500L AND ABOVE']).size).toBe(1);
  });

  it('keeps a misspelled list in its group and names the group after the usual spelling', () => {
    expect(labels(['10 YAK LUBRICANTS', '5 YAK LUBRICANTS', 'YAK LUBRCANTS SEPT 2026'])['YAK LUBRCANTS SEPT 2026']).toBe('YAK LUBRICANTS');
  });

  it('names a group after the whole name, not only its first word', () => {
    expect(labels(['COD/PREPAID SALE ON AGING', 'TERMS SALE ON AGING'])).toEqual({ 'COD/PREPAID SALE ON AGING': 'SALE ON AGING', 'TERMS SALE ON AGING': 'SALE ON AGING' });
  });

  it('adds a list that has the product line in brackets', () => {
    expect(labels(['ZEBRA DEALER', 'ZEBRA SRP', 'CORNER SHOP (ZEBRA)', 'CORNER SHOP'])['CORNER SHOP (ZEBRA)']).toBe('ZEBRA');
  });

  it('marks product lines, so they can be listed first', () => {
    const groups = priceListGroups(['ZEBRA DEALER', 'ZEBRA SRP', 'CORNER SHOP', 'DRO CORNER SHOP']);
    expect(groups.get('ZEBRA SRP')?.productLine).toBe(true);
    expect(groups.get('DRO CORNER SHOP')?.productLine).toBe(false);
  });

  it('does not take a customer list that only shares a word with a product line', () => {
    expect(labels(['BLUE CHEMICAL INC', 'CHEMICAL PRICELIST DEALER', 'CHEMICAL PRICELIST SRP'])['BLUE CHEMICAL INC']).toBe('BLUE CHEMICAL INC');
  });
});

describe('customer list groups', () => {
  it('puts a list with its DRO copy, named after the list without DRO', () => {
    expect(labels(['CORNER SHOP', 'DRO CORNER SHOP'])).toEqual({ 'CORNER SHOP': 'CORNER SHOP', 'DRO CORNER SHOP': 'CORNER SHOP' });
    // Punctuation, (PL), PRICELIST and company endings may differ between the two.
    expect(keys(['DRO ACME TRADING CORP', 'ACME TRADING CORPORATION']).size).toBe(1);
    expect(keys(['DRO ACME TRADING INC', 'ACME TRADING, INC.']).size).toBe(1);
    expect(keys(['DRO ACME TRADING (PL)', 'ACME TRADING PRICELIST']).size).toBe(1);
  });

  it('puts a DRO copy whose name ERIC6 cut short with the full name', () => {
    expect(labels(['NORTHWIND MOTORCYCLE MAINTENANCE SERVI', 'DRO NORTHWIND MOTORCYCLE MAINTENANCE'])['DRO NORTHWIND MOTORCYCLE MAINTENANCE']).toBe('NORTHWIND MOTORCYCLE MAINTENANCE SERVI');
  });

  it('puts an abbreviated DRO copy with its list when they are the only two with that first word', () => {
    expect(labels(['DRO QUILL MTR PRTS TRNG', 'QUILL MOTOR PARTS TRADING'])['DRO QUILL MTR PRTS TRNG']).toBe('QUILL MOTOR PARTS TRADING');
    // Not when a third list starts with the same word: it can't tell which one it belongs to.
    expect(keys(['DRO QUILL MTR PRTS TRNG', 'QUILL MOTOR PARTS TRADING', 'QUILL BAKERY']).size).toBe(3);
  });

  it('keeps customers that only share a first word apart', () => {
    expect(keys(['SILVER DRAGON SHIPPING', 'SILVER ROAD INC.', 'SILVER EVER BUILDERS']).size).toBe(3);
    expect(keys(['SILVER DRAGON SHIPPING', 'SILVER ROAD INC.']).size).toBe(2);
  });

  it('makes a list that matches nothing a group of its own, without "DRO" in its name', () => {
    expect(labels(['DRO LONE STAR TRADING'])).toEqual({ 'DRO LONE STAR TRADING': 'LONE STAR TRADING' });
  });
});

it('gives every name a group, even odd ones', () => {
  const names = ['', '   ', '5% ', 'DRO', '(PL)', '#1 SHOP', 'ZEBRA DEALER', 'ZEBRA SRP', 'CORNER SHOP'];
  const groups = priceListGroups(names);
  expect(names.every((n) => groups.get(n)?.key && groups.get(n)?.label !== undefined)).toBe(true);
});
