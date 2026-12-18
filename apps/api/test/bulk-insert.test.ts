import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { bulkInsertSql, bulkText } from '../src/common/bulk-insert';

describe('bulkText: every value goes to PostgreSQL as exact text', () => {
  it('keeps decimals digit for digit (never through a JS number)', () => {
    expect(bulkText('numeric', '15340.8000')).toBe('15340.8000');
    expect(bulkText('numeric', new Prisma.Decimal('0.12345678901234567890'))).toBe('0.1234567890123456789');
    expect(bulkText('numeric', null)).toBeNull();
  });
  it('keeps dates as calendar days and times as UTC instants', () => {
    expect(bulkText('date', '2026-06-01')).toBe('2026-06-01');
    expect(() => bulkText('date', '06/01/2026')).toThrow('Not a YYYY-MM-DD date');
    expect(bulkText('timestamp', '2026-12-14T02:08:54.876Z')).toBe('2026-12-14T02:08:54.876Z');
    expect(() => bulkText('timestamp', '2026-12-14 10:08')).toThrow('Not an ISO UTC time');
  });
  it('writes JSON, integers and booleans, and refuses the wrong kind of value', () => {
    expect(bulkText('jsonb', { 'Invoice No.': 'DC1', Quantity: 4 })).toBe('{"Invoice No.":"DC1","Quantity":4}');
    expect(bulkText('int', 12)).toBe('12');
    expect(() => bulkText('int', 1.5)).toThrow('Not an integer');
    expect(bulkText('bool', false)).toBe('false');
    expect(() => bulkText('text', 5)).toThrow('Not text');
  });
});

describe('bulkInsertSql', () => {
  it('is one INSERT … unnest with one text array per column, cast to the column type', () => {
    const sql = bulkInsertSql('ImportRow', [
      { name: 'rowNo', type: 'int', value: (r: { n: number }) => r.n },
      { name: 'raw', type: 'jsonb', value: (r: { n: number }) => ({ n: r.n }) },
    ], [{ n: 2 }, { n: 3 }], ['00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002']);
    expect(sql.text).toBe('INSERT INTO "ImportRow" ("id", "rowNo", "raw") SELECT * FROM unnest($1::text[]::uuid[],$2::text[]::int[],$3::text[]::jsonb[])');
    expect(sql.values).toEqual([['00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002'], ['2', '3'], ['{"n":2}', '{"n":3}']]);
  });
  it('refuses a table or column name that isn’t a plain identifier', () => {
    expect(() => bulkInsertSql('Import"Row', [], [], [])).toThrow('Bad identifier');
  });
});
