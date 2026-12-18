import { describe, expect, it } from 'vitest';
import { parseFinanceInputs, planFinanceInputs, type FinanceInputsLine, type SheetRows } from '../src';

// Finance's Commission Computation header (row 8), only the columns that matter, at their real positions.
const HEAD: Record<number, string> = {
  2: 'INVOICE REFERENCE',
  13: 'PRODUCT CODE',
  15: 'VOLUME',
  16: 'TOTAL SALES',
  18: 'CREDIT APPROVAL\nFINANCE DEPT',
  19: 'DR ONLY - 6%',
  20: 'PREPAID - 3%',
  21: 'MOQ - 1.5%',
  22: 'FCL - 1.5%',
  23: 'REGULAR FCL - 3%',
  24: 'DR ONLY',
  27: 'FCL - 1.5%', // the discount amounts repeat the flag headers: the flags come first
  28: 'REGULAR FCL - 3%',
  33: 'COLLECTION REFERENCE',
  41: 'PRICING COMPLIANCE (AS)',
  47: 'PRICE EXCESS (AS)',
  77: 'TPF NO.',
  82: 'SC CODE',
};
const row = (v: Record<string, unknown>): unknown[] => {
  const cells: unknown[] = [];
  for (const [i, h] of Object.entries(HEAD)) if (h in v) cells[Number(i)] = v[h];
  return cells;
};
const header = Object.assign([], HEAD) as unknown[];
const base = {
  'INVOICE REFERENCE': 'DMY000005601',
  'PRODUCT CODE': 'FGE1196',
  VOLUME: 400,
  'TOTAL SALES': 43000,
  'CREDIT APPROVAL\nFINANCE DEPT': 'YES',
  'DR ONLY - 6%': 'YES',
  'PREPAID - 3%': 'NO',
  'FCL - 1.5%': 'NO',
  'REGULAR FCL - 3%': 'NO',
  'COLLECTION REFERENCE': 'CR0000006663',
  'PRICING COMPLIANCE (AS)': 'STANDARD',
  'PRICE EXCESS (AS)': 12.5,
  'TPF NO.': 'TP0084',
  'SC CODE': 'MIKE50C',
};
const sheet = (...data: Record<string, unknown>[]): SheetRows => [
  [3, ['SEPTEMBER 2023']],
  [8, header],
  ...data.map((d, i) => [9 + i, row({ ...base, ...d })] as const),
];

const line = (o: Partial<FinanceInputsLine> = {}): FinanceInputsLine => ({
  id: 'l1',
  invoiceNo: 'DMY000005601',
  itemNumber: 'FGE1196-O',
  orNo: 'CR0000006663',
  liters: '400.0000',
  totalSales: '43000.00',
  pricing: 'STANDARD',
  automaticDiscounts: { DR_ONLY: true, PREPAID: false, FCL: false, REGULAR_FCL: false },
  current: { tpfNo: null, scCode: null, creditApproved: null, discounts: null, noPriceCommission: false },
  ...o,
});
const known = { tpf: new Set(['TP0084']), sc: new Set(['MIKE50C']) };

describe('parseFinanceInputs', () => {
  it("reads Finance's manual columns, the discount flags (not the amounts) and a blanked price excess", () => {
    const { found, rows } = parseFinanceInputs(sheet({}, { 'PRICE EXCESS (AS)': null, 'CREDIT APPROVAL\nFINANCE DEPT': 'NO', 'TPF NO.': null, 'SC CODE': ' ' }));
    expect(found).toBe(true);
    expect(rows[0]).toMatchObject({ sheetRow: 9, invoiceNo: 'DMY000005601', itemNumber: 'FGE1196', orNo: 'CR0000006663', liters: '400', tpfNo: 'TP0084', scCode: 'MIKE50C', creditApproved: true, pricing: 'STANDARD', noPriceCommission: false });
    expect(rows[0]!.discounts).toEqual({ DR_ONLY: true, PREPAID: false, FCL: false, REGULAR_FCL: false });
    expect(rows[1]).toMatchObject({ tpfNo: null, scCode: null, creditApproved: false, noPriceCommission: true });
  });

  it("can't tell from a formula Excel saved no value for, or on Non-Standard pricing", () => {
    const { rows } = parseFinanceInputs(sheet({ 'PRICE EXCESS (AS)': { formula: 'IF(AR9="","",…)' } }, { 'PRICING COMPLIANCE (AS)': 'NON-STANDARD', 'PRICE EXCESS (AS)': null }));
    expect(rows.map((r) => [r.pricing, r.noPriceCommission])).toEqual([
      ['STANDARD', null],
      ['NON_STANDARD', null],
    ]);
  });

  it('skips rows without an invoice or a collection reference, and a sheet without the header', () => {
    expect(parseFinanceInputs(sheet({ 'COLLECTION REFERENCE': '' }, { 'INVOICE REFERENCE': null })).rows).toEqual([]);
    expect(parseFinanceInputs([[1, ['NOT IT']]]).found).toBe(false);
  });
});

describe('planFinanceInputs', () => {
  it('sets what differs: TPF, SC, credit NO, discount flags against the automatic ones, no price commission', () => {
    const [f] = parseFinanceInputs(sheet({ 'CREDIT APPROVAL\nFINANCE DEPT': 'NO', 'DR ONLY - 6%': 'NO', 'PRICE EXCESS (AS)': null })).rows;
    const plan = planFinanceInputs([f!], [line()], known);
    expect(plan.changes).toEqual([
      { lineId: 'l1', sheetRow: 9, invoiceNo: 'DMY000005601', itemNumber: 'FGE1196-O', tpfNo: 'TP0084', scCode: 'MIKE50C', creditApproved: false, discounts: { DR_ONLY: false }, noPriceCommission: true },
    ]);
    expect(plan.counts).toEqual({ tpfNo: 1, scCode: 1, creditApproved: 1, discounts: 1, noPriceCommission: 1 });
  });

  it('changes nothing on a line already as Finance has it (YES credit and automatic flags stay automatic)', () => {
    const [f] = parseFinanceInputs(sheet({})).rows;
    const plan = planFinanceInputs([f!], [line({ current: { tpfNo: 'TP0084', scCode: 'MIKE50C', creditApproved: null, discounts: null, noPriceCommission: false } })], known);
    expect(plan).toMatchObject({ matched: 1, unchanged: 1, changes: [] });
  });

  it('puts a hand-set flag back to automatic when Finance has the automatic value', () => {
    const [f] = parseFinanceInputs(sheet({ 'TPF NO.': null, 'SC CODE': null })).rows;
    const plan = planFinanceInputs([f!], [line({ current: { tpfNo: null, scCode: null, creditApproved: false, discounts: { DR_ONLY: false, FCL: true }, noPriceCommission: false } })], known);
    expect(plan.changes[0]).toMatchObject({ creditApproved: null, discounts: null });
  });

  it('matches on invoice + item + OR no. (closest liters), then on invoice + item for an OR no. that differs', () => {
    const rows = parseFinanceInputs(sheet({ 'PRODUCT CODE': 2350, 'INVOICE REFERENCE': 'IN0000001115', VOLUME: 132 }, { 'COLLECTION REFERENCE': 'CR0000006469' }, { 'INVOICE REFERENCE': 'NOPE' })).rows;
    const lines = [
      line({ id: 'a', invoiceNo: 'IN0000001115', itemNumber: '000000002350', liters: '66' }),
      line({ id: 'b', invoiceNo: 'IN0000001115', itemNumber: '000000002350', liters: '132' }),
      line({ id: 'c', orNo: 'TR0000005580' }),
    ];
    const plan = planFinanceInputs(rows, lines, known);
    expect(plan.changes.map((c) => c.lineId)).toEqual(['b', 'c']);
    expect(plan).toMatchObject({ matched: 2, matchedOtherOr: 1, unmatched: [{ sheetRow: 11, invoiceNo: 'NOPE' }] });
  });

  it("keeps a line's own TPF / SC when Finance's isn't saved in the app, and lists it", () => {
    const [f] = parseFinanceInputs(sheet({ 'TPF NO.': 'TP9999', 'SC CODE': 'NOSUCH' })).rows;
    const plan = planFinanceInputs([f!], [line()], known);
    expect(plan.changes).toEqual([]);
    expect([plan.unknownTpf, plan.unknownSc]).toEqual([['TP9999'], ['NOSUCH']]);
  });

  it('counts what it does not import: typed pricing, a total sales that differs', () => {
    const rows = parseFinanceInputs(sheet({ 'PRICING COMPLIANCE (AS)': 'NON-STANDARD' }, { 'COLLECTION REFERENCE': 'CR2', 'TOTAL SALES': 40000 })).rows;
    const plan = planFinanceInputs(rows, [line(), line({ id: 'l2', orNo: 'CR2' })], known);
    expect(plan.notImported).toEqual({ pricingTyped: 1, totalSalesDiffers: 1 });
  });
});
