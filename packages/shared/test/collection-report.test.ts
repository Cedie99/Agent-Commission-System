import { describe, expect, it } from 'vitest';
import {
  D,
  joinSplitReportRows,
  mapRawReportHeaders,
  packagingOf,
  parseRawReportRow,
  RAW_REPORT_HEADERS,
  reportCells,
  reportItemNumber,
  reportMonthFromFileName,
  reportSheetName,
  selectReportLines,
  sortReportLines,
  splitReportSalesman,
  tpOf,
  volumeOf,
  type RawReportHeader,
  type RawReportLine,
} from '../src';

let seq = 1;
/** A Page 1 line; defaults are a real June 2026 row. */
const line = (o: Partial<RawReportLine> = {}): RawReportLine => ({
  rowNo: seq++,
  customerName: 'FAMOUS PARTS & AUTO SUPPLY',
  invoiceNo: 'DMY000006329',
  invoiceDate: '2026-02-24',
  itemNumber: 'FF0011-O',
  itemDescription: 'FAMOUS GEAR OIL 90 24X1',
  quantity: '59.0000',
  amount: '157176.0000',
  orDate: '2026-06-30',
  orNo: 'AR0000011184',
  salesman: 'In House/ In House/ M. Santos',
  priceList: 'DRO FAMOUS PARTS & AUTO SUPPLY',
  ...o,
});

const cells = (o: Partial<Record<RawReportHeader, unknown>>): Record<RawReportHeader, unknown> => ({
  'Customer Name': 'IVAN MOTORSHOP',
  'Invoice No.': 'DC0000002025',
  'Invoice Date': '1/2/2025',
  'Item Number': 'FP0621',
  'Item Description': '4T SPEED SAE 40 12X1',
  Quantity: 2,
  'Unit Conversion': 0,
  Amount: '3528.00',
  'OR/CR Date': new Date('2025-02-04T00:00:00Z'),
  'OR No.': 'AR0000003518',
  Salesman: 'In House/ Jonathan Cos/ L. Donato',
  'Price List': 'DRO PLATINUM DEALER',
  ...o,
});

describe('raw report headers', () => {
  it('finds every Page 1 column, ignoring case/spacing, and reports the missing ones', () => {
    const { index, missing } = mapRawReportHeaders([...RAW_REPORT_HEADERS].reverse());
    expect(missing).toEqual([]);
    expect(index['Customer Name']).toBe(11);
    expect(mapRawReportHeaders(['customer name', 'INVOICE NO', 'Invoice Date']).missing).toContain('OR/CR Date');
  });
});

describe('parseRawReportRow', () => {
  it('reads ERIC6 text dates (M/D/YYYY) and text amounts, keeping text verbatim', () => {
    const { line: l, errors } = parseRawReportRow(2, cells({ Salesman: 'In House/ In House/ Mdos' }));
    expect(errors).toEqual([]);
    expect(l).toMatchObject({ invoiceDate: '2025-01-02', orDate: '2025-02-04', quantity: '2.0000', amount: '3528.0000', salesman: 'In House/ In House/ Mdos' });
  });

  it('rejects rows without a usable invoice no, dates or numbers', () => {
    const { line: l, errors } = parseRawReportRow(3, cells({ 'Invoice No.': ' ', 'Invoice Date': '31/31/2025', Amount: 'abc', 'OR/CR Date': null }));
    expect(l).toBeNull();
    expect(errors).toEqual(['Invoice No. is required', 'Invoice Date: unrecognised date "31/31/2025"', 'Amount: not a number "abc"', 'OR/CR Date is required']);
  });
});

describe('selectReportLines', () => {
  it('keeps credit memo rows out of the sheet, as their own list dated by the CM date', () => {
    const paid = line({ orDate: '2026-06-01', orNo: 'AR0000010773' });
    const cm = line({ orDate: '2026-01-29', orNo: 'CM0000002476' });
    const { lines, creditMemos, stats } = selectReportLines([paid, cm]);
    expect(lines).toHaveLength(1);
    expect(lines[0]!.orNo).toBe('AR0000010773');
    expect(lines[0]).not.toHaveProperty('creditMemos');
    expect(creditMemos).toEqual([{ ...cm, month: '2026-01' }]);
    expect(stats.creditMemoRows).toBe(1);
    expect(stats.supersededRows).toBe(0);
  });

  it('keeps a credit memo even when its line has no payment, and lists each CM once per line', () => {
    const cm = line({ invoiceNo: 'DMY000001810', orDate: '2026-06-02', orNo: ' cm0000000556' });
    const repeat = { ...cm, rowNo: seq++, priceList: 'ANOTHER PRICE LIST' };
    const other = line({ invoiceNo: 'DMY000001810', orDate: '2026-06-09', orNo: 'CM0000000600' });
    const { lines, creditMemos, stats } = selectReportLines([cm, repeat, other]);
    expect(lines).toEqual([]);
    expect(creditMemos.map((c) => [c.rowNo, c.orNo])).toEqual([
      [cm.rowNo, ' cm0000000556'],
      [other.rowNo, 'CM0000000600'],
    ]);
    expect(stats.creditMemoRows).toBe(3);
  });

  it('drops zero-quantity lines (price-adjustment debit memos)', () => {
    const { lines, stats } = selectReportLines([line({ invoiceNo: 'DM0000000291', quantity: '0', amount: '20' })]);
    expect(lines).toEqual([]);
    expect(stats.zeroQuantityRows).toBe(1);
  });

  it("keeps only a line's latest payment, so a line finished in July is July's, not June's", () => {
    const june = line({ invoiceNo: 'DC0000007473', orDate: '2026-06-15', orNo: 'AR0000010946' });
    const july = line({ invoiceNo: 'DC0000007473', orDate: '2026-07-02', orNo: 'AR0000011200' });
    const { lines, stats } = selectReportLines([june, july]);
    expect(lines.map((l) => [l.orNo, l.month])).toEqual([['AR0000011200', '2026-07']]);
    expect(stats.supersededRows).toBe(1);
  });

  it('collects on the CR/AR receipt, not on an earlier or later TR (temporary receipt)', () => {
    const tr = line({ invoiceNo: '31384', orDate: '2024-08-08', orNo: 'TR0000000265' });
    const cr = line({ invoiceNo: '31384', orDate: '2024-10-11', orNo: 'CR0000000807' });
    const ar = line({ invoiceNo: 'DC0000008000', orDate: '2026-06-03', orNo: 'AR0000011000' });
    const laterTr = line({ invoiceNo: 'DC0000008000', orDate: '2026-06-20', orNo: ' tr0000005580' });
    const { lines, stats } = selectReportLines([tr, cr, ar, laterTr]);
    expect(lines.map((l) => [l.orNo, l.month])).toEqual([
      ['CR0000000807', '2024-10'],
      ['AR0000011000', '2026-06'],
    ]);
    expect(stats.temporaryReceiptRows).toBe(2);
    expect(stats.notYetCollectedLines).toBe(0);
    expect(stats.supersededRows).toBe(0);
  });

  it('leaves out a line with only TR receipts: not collected yet', () => {
    const { lines, stats } = selectReportLines([line({ orNo: 'TR0000005918' }), line({ orNo: 'TR0000005919', orDate: '2026-07-01' })]);
    expect(lines).toEqual([]);
    expect(stats.temporaryReceiptRows).toBe(2);
    expect(stats.notYetCollectedLines).toBe(1);
  });

  it('on a same-day tie, and for the same line repeated per price list, keeps the first in file order', () => {
    const a = line({ orNo: 'CR0000006697', priceList: 'WINPLUS SALES CENTER INC.' });
    const b = line({ orNo: 'CR0000006698', priceList: 'PLATINUM DISTRIBUTOR' });
    expect(selectReportLines([a, b]).lines.map((l) => l.priceList)).toEqual(['WINPLUS SALES CENTER INC.']);
  });

  it('keeps genuinely different lines of the same invoice', () => {
    const { lines } = selectReportLines([line(), line({ itemNumber: 'FF0061-O', itemDescription: 'FAMOUS PMO 30 24X1', quantity: '6', amount: '16416' })]);
    expect(lines).toHaveLength(2);
  });
});

describe('sortReportLines', () => {
  it('orders by OR/CR Date, newest first, file order within a date', () => {
    const rows = [
      { orDate: '2026-06-01', rowNo: 1 },
      { orDate: '2026-06-30', rowNo: 3 },
      { orDate: '2026-06-30', rowNo: 2 },
    ];
    expect(sortReportLines(rows).map((r) => r.rowNo)).toEqual([2, 3, 1]);
  });
});

describe('report cells', () => {
  it('strips "-O" from item numbers; all-digit codes become numbers without leading zeros', () => {
    expect(reportItemNumber('FP0621-O')).toEqual({ value: 'FP0621', numeric: false });
    expect(reportItemNumber('000000002350')).toEqual({ value: '2350', numeric: true });
    expect(reportItemNumber('0000001667-O')).toEqual({ value: '1667', numeric: true });
    expect(reportItemNumber('FGE1203-OX')).toEqual({ value: 'FGE1203-OX', numeric: false });
  });

  it('splits Salesman into AS / SS / SM untrimmed, like Text to Columns', () => {
    expect(splitReportSalesman('In House/ In House/ M. Santos')).toEqual({ as: 'In House', ss: ' In House', sm: ' M. Santos' });
    expect(splitReportSalesman('In House/ Fs/ In House/')).toEqual({ as: 'In House', ss: ' Fs', sm: ' In House' });
    expect(splitReportSalesman('In House')).toEqual({ as: 'In House', ss: '', sm: '' });
  });

  it('derives Packaging and Volume like the sheet formulas', () => {
    expect(packagingOf('FAMOUS GEAR OIL 90 24X1')).toBe('24X1');
    expect(packagingOf('PLATINUM RADIATOR COOLANT (P) 12X1.1L')).toBe('12X1.1L');
    expect(packagingOf('luberite aw 22 d200')).toBe('D200');
    expect(packagingOf('STICKER - TAN PACKAGING (NV & DC) PIECE')).toBe('PACKAGING');
    expect(packagingOf('DELIVERY CHARGES')).toBe('');
    expect(packagingOf('DELIVERY  CHARGES')).toBe('0');
    expect(volumeOf('24X1', D('59')).toFixed(2)).toBe('1416.00');
    expect(volumeOf('24X270ML', D('5')).toFixed(2)).toBe('32.40');
    expect(volumeOf('24X650ML', D('19')).toFixed(2)).toBe('296.40');
    expect(volumeOf('24X250ML', D('300')).toFixed(2)).toBe('1800.00');
    expect(volumeOf('6X2KG', D('5')).toFixed(2)).toBe('60.00');
    expect(volumeOf('PACKAGING', D('1000')).toFixed(2)).toBe('0.00');
    expect(volumeOf('', D('3')).toFixed(2)).toBe('0.00');
  });

  it('computes Official (OPC invoices: Amount × 1.12, rounded to the peso) and TP from the AGENT list', () => {
    const agents = [{ name: 'WINPLUS SALES CENTER INC.', type: 'TP' }];
    const opc = reportCells(line({ invoiceNo: 'OPC000003761', customerName: 'Winplus Sales Center Inc.', amount: '15171.43' }), agents);
    expect(opc.official).toBe('16992.0000');
    expect(opc.tp).toBe('TP');
    const dc = reportCells(line(), agents);
    expect(dc.official).toBeNull();
    expect(dc.tp).toBe('#N/A');
    expect(tpOf('agent', agents)).toBe('TYPE');
  });

  it("uses Finance's adjusted Quantity and Amount, and recomputes Volume and Official from them", () => {
    const c = reportCells({ ...line({ invoiceNo: 'OPC000004121', itemDescription: 'CELESTA CARE COOL-G (G) 80% CONC. P20', quantity: '70', amount: '295625' }), adjAmount: '286165' }, []);
    expect(c.amount).toBe('286165.0000');
    expect(c.official).toBe('320505.0000');
    const q = reportCells({ ...line({ itemDescription: 'MAKOTO SJ 20W50 24X1', quantity: '100' }), adjQuantity: '98' }, []);
    expect(q.quantity).toBe('98.0000');
    expect(q.volume).toBe('2352.0000');
  });
});

describe('report month', () => {
  it("reads the month from Finance's file names", () => {
    expect(reportMonthFromFileName('06. DEPOSIT COLLECTION FOR JUNE 2026.xlsx')).toBe('2026-06');
    expect(reportMonthFromFileName('deposit collection sept_2026.xlsx')).toBe(null);
    expect(reportMonthFromFileName('DEPOSIT COLLECTION SEP 2026.xlsx')).toBe('2026-09');
    expect(reportMonthFromFileName('export.xlsx')).toBeNull();
    expect(reportSheetName('2026-06')).toBe('JUNE 2026');
  });
});

describe('joinSplitReportRows (ERIC6 .xls: each line on two rows)', () => {
  const headers = [...RAW_REPORT_HEADERS];
  const { index } = mapRawReportHeaders(headers);
  const pay = (qty: number, amount: string, orDate: string, orNo: string, priceList: string): unknown[] => [null, null, null, null, null, qty, 0, amount, orDate, orNo, 'In House/ Sample SS/ Sample SM', priceList];
  const inv = (customer: string, invoiceNo: string, invoiceDate: string, item: string, desc: string): unknown[] => [customer, invoiceNo, invoiceDate, item, desc, null, null, null, null, null, null, null];

  it('joins each payment row with the invoice row below it, numbered as the pair’s first row', () => {
    const rows: [number, unknown[]][] = [
      [2, pay(4, '15340.80', '12/4/2026', 'AR0000000001', '6% DRO PLATINUM DEALER')],
      [3, inv('SAMPLE AUTO CARE', 'DC0000000001', '11/3/2026', 'FP1211-O', 'SAMPLE OIL 4X4')],
      [4, pay(1, '2498.52', '12/4/2026', 'AR0000000002', 'DRO BAGANI DEALER (TERMS)')],
      [5, inv('SAMPLE MOTOR PARTS', 'DC0000000002', '11/3/2026', 'FP0255-O', 'SAMPLE 4T 12X800ML')],
    ];
    const out = joinSplitReportRows(rows, index);
    expect(out.joined).toBe(2);
    expect(out.rows).toEqual([
      [2, ['SAMPLE AUTO CARE', 'DC0000000001', '11/3/2026', 'FP1211-O', 'SAMPLE OIL 4X4', 4, 0, '15340.80', '12/4/2026', 'AR0000000001', 'In House/ Sample SS/ Sample SM', '6% DRO PLATINUM DEALER']],
      [4, ['SAMPLE MOTOR PARTS', 'DC0000000002', '11/3/2026', 'FP0255-O', 'SAMPLE 4T 12X800ML', 1, 0, '2498.52', '12/4/2026', 'AR0000000002', 'In House/ Sample SS/ Sample SM', 'DRO BAGANI DEALER (TERMS)']],
    ]);
    const parsed = parseRawReportRow(2, Object.fromEntries(RAW_REPORT_HEADERS.map((h) => [h, out.rows[0]![1][index[h]]])) as never);
    expect(parsed.errors).toEqual([]);
    expect(parsed.line).toMatchObject({ invoiceNo: 'DC0000000001', invoiceDate: '2026-11-03', orDate: '2026-12-04', quantity: '4.0000', amount: '15340.8000' });
  });

  it('leaves a report whose lines are already one row each as it is', () => {
    const whole: [number, unknown[]][] = [[2, ['SAMPLE', 'DC1', '11/3/2026', 'P1', 'OIL 12X1', 1, 0, '100', '12/4/2026', 'AR1', 'A/ B/ C', 'LIST']]];
    expect(joinSplitReportRows(whole, index)).toEqual({ rows: whole, joined: 0 });
  });
});
