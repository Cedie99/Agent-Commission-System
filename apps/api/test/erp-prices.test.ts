import { describe, expect, it } from 'vitest';
import { UpdateListPriceDto } from '@ocs/shared';
import { currentEdits, searchWords, type PriceEditLog } from '../src/rates/erp-prices';

describe('searching saved prices', () => {
  it('splits a search into words, ignoring extra spaces and repeats', () => {
    expect(searchWords('  engine   oil 1L oil ')).toEqual(['engine', 'oil', '1L']);
  });

  it('an empty search has no words (shows everything)', () => {
    expect(searchWords(undefined)).toEqual([]);
    expect(searchWords('   ')).toEqual([]);
  });

  it('uses at most 8 words', () => {
    expect(searchWords('a b c d e f g h i j')).toHaveLength(8);
  });
});

describe('prices changed by hand', () => {
  const log = (entityId: string, from: string, to: string, at: string): PriceEditLog => ({
    entityId,
    at: new Date(at),
    userId: 'u1',
    before: { unitPrice: from },
    after: { unitPrice: to },
  });
  const first = log('a', '100.00000', '110.00000', '2026-12-01T01:00:00Z');
  const second = log('a', '110.00000', '120.00000', '2026-12-01T02:00:00Z');

  it('shows the last edit of each price', () => {
    const edits = currentEdits(
      [first, second],
      new Map([
        ['a', '120.00000'],
        ['b', '5.00000'],
      ]),
    );
    expect(edits.get('a')).toEqual({ from: '110.00000', userId: 'u1', at: new Date('2026-12-01T02:00:00Z') });
    expect(edits.has('b')).toBe(false);
  });

  it('an edit that an import has since replaced no longer counts', () => {
    expect(currentEdits([first], new Map([['a', '105.00000']])).size).toBe(0);
    // Edited twice, then an import put back the first edited price: the last edit is what was replaced.
    expect(currentEdits([first, second], new Map([['a', '110.00000']])).size).toBe(0);
  });
});

describe('UpdateListPriceDto', () => {
  it('keeps 5 decimal places', () => {
    expect(UpdateListPriceDto.parse({ unitPrice: '1,800.5', was: '12.34567' })).toEqual({ unitPrice: '1800.50000', was: '12.34567' });
  });

  it('refuses numbers, blanks and negatives', () => {
    for (const unitPrice of [1800, '', '-1', 'abc', null]) expect(UpdateListPriceDto.safeParse({ unitPrice, was: '1' }).success).toBe(false);
  });
});
