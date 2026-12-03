import { describe, expect, it } from 'vitest';
import { parseListPrice } from '../src/dto/imports';

describe('a price typed by a person', () => {
  it('accepts plain numbers, thousands commas and the peso sign, to 5 decimals', () => {
    expect(parseListPrice('1800').toFixed(5)).toBe('1800.00000');
    expect(parseListPrice(' 1,800.50 ').toFixed(5)).toBe('1800.50000');
    expect(parseListPrice('₱ 1,234,567.12345').toFixed(5)).toBe('1234567.12345');
    expect(parseListPrice('12.34567').toFixed(5)).toBe('12.34567');
    expect(parseListPrice('0').toFixed(5)).toBe('0.00000');
  });

  it('never rounds: more than 5 decimals is refused, trailing zeros are fine', () => {
    expect(() => parseListPrice('1.123456')).toThrow('at most 5 decimal places');
    expect(parseListPrice('1.5000000').toFixed(5)).toBe('1.50000');
  });

  it('refuses anything that is not clearly a price', () => {
    expect(() => parseListPrice('  ')).toThrow('Enter a price');
    expect(() => parseListPrice('-5')).toThrow('cannot be negative');
    // A comma that isn't a thousands comma could mean 1.8 or 18: ask again instead of guessing.
    for (const bad of ['1,8', '18,00', '1,80,000', '1.800,50', 'abc', '1e5', '1 800', '.5', '5.']) {
      expect(() => parseListPrice(bad), bad).toThrow('Enter a number like');
    }
    expect(() => parseListPrice('10000000000000')).toThrow('too large');
    expect(parseListPrice('9999999999999.99999').toFixed(5)).toBe('9999999999999.99999');
  });
});
