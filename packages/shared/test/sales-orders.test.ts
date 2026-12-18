import { describe, expect, it } from 'vitest';
import { cellToIsoDate, indexSalesOrders, mapSalesOrderHeaders, parseSalesOrderRow, soItemKey, withPackagingLiters, type SalesOrderRef } from '../src';

/** CU010's header row, with the spacer columns ERIC6's merged cells leave (as read from the sample, 2026-12-14). */
const HEADERS = [
  'T.C.', null, 'Document No.', null, 'Document Date', null, 'SO Number', null, 'Order Date', null, 'ERP CUSTOMER', null, null, 'SALES COM CUSTOMER', null, null,
  'Customer Year', null, 'Customer Type', null, 'Account Specialist', null, 'Sales Specialist', null, 'Sales Manager', null, 'Brand', null, 'Item Number', null,
  'Item Description', null, 'Picking Site', null, 'Product Category', null, 'Product Family', null, 'Grade', null, 'Product Type', null, 'Industry', null,
  'Packaging', null, 'Packaging Size', null, 'Quantity', null, 'Liters', null, 'U/M', null, null, 'VOLUME', null, null, 'UNIT PRICE', null, null, 'Gross Sales',
];
/** A CU010 line: ERP CUSTOMER's value sits one column right of its header. */
const ROW = [
  'DI', null, 'DMY000009234', null, '2026/12/10', null, 'SO0000027857', null, '2026/10/16', null, null, 'SAMPLE MOTORS INC.', null, 'SAMPLE MOTORS INC.', null, null,
  '2025', null, 'DEALER', null, 'Agent One', null, 'Agent One', null, 'Manager One', null, 'COMET', null, 'FC0266-O', null,
  'LUNAR AUTO D2 CF4 15W40 P20', null, 'MEYCAUAYAN FG', null, 'LUBES', null, 'LUNAR AUTO D2', null, 'SAE 15W-40', null, 'DEO', null, 'AUTOMOTIVE', null,
  'PA-20L', null, 'C&I', null, '150.00', null, '20.00', null, 'PAIL', null, null, null, '3000.00', null, null, ' ₱2900.00', null, ' ₱ 435000.00',
];

describe('reading CU010', () => {
  const cols = mapSalesOrderHeaders(HEADERS);

  it('finds every column it needs', () => {
    expect(cols.missing).toEqual([]);
    expect(mapSalesOrderHeaders(['Invoice No.', 'Order Date']).missing).toEqual(['Document No.', 'Document Date', 'SO Number', 'Item Number']);
  });

  it('reads a line, including values a column right of their header', () => {
    const r = parseSalesOrderRow(3, ROW, cols)!;
    expect(r.errors).toEqual([]);
    expect(r.line).toEqual({
      rowNo: 3,
      transactionCode: 'DI',
      documentNo: 'DMY000009234',
      documentDate: '2026-12-10',
      soNo: 'SO0000027857',
      orderDate: '2026-10-16',
      customerName: 'SAMPLE MOTORS INC.',
      itemNumber: 'FC0266-O',
      itemDescription: 'LUNAR AUTO D2 CF4 15W40 P20',
      quantity: '150.0000',
      unit: 'PAIL',
      unitPrice: '2900.0000',
      litersPerUnit: '20.0000',
    });
  });

  it('skips rows that aren’t lines, and reports a bad one', () => {
    expect(parseSalesOrderRow(2, ['SALES OFFICE :HEAD OFFICE'], cols)).toBeNull();
    expect(parseSalesOrderRow(2, [], cols)).toBeNull();
    // A PDF puts a subtotal's label under Document No. and its amounts under Quantity / UNIT PRICE: not a line either.
    const subtotal: unknown[] = HEADERS.map(() => null);
    subtotal[2] = 'Subtotal for DC0000006670';
    subtotal[HEADERS.indexOf('Quantity')] = '-200.00';
    subtotal[HEADERS.indexOf('UNIT PRICE')] = '₱-22,900.00';
    expect(parseSalesOrderRow(2, subtotal, cols)).toBeNull();
    const bad = ROW.slice();
    bad[8] = '16 Oct';
    bad[28] = null;
    bad[59] = 'n/a';
    expect(parseSalesOrderRow(9, bad, cols)!.errors).toEqual(['UNIT PRICE: not a number "n/a"', 'Order Date: unrecognised date "16 Oct"', 'Item Number is required']);
  });

  it('reads ERIC6’s year-first dates', () => {
    expect(cellToIsoDate('2026/12/10')).toBe('2026-12-10');
    expect(cellToIsoDate('2026/2/3')).toBe('2026-02-03');
    expect(cellToIsoDate('2026/02/30')).toBeNull();
  });
});

describe('finding an invoice line’s SO', () => {
  const ref = (over: Partial<SalesOrderRef>): SalesOrderRef => ({ documentNo: 'DC0000001', itemNumber: 'FC0266-O', soNo: 'SO1', orderDate: '2026-10-01', uploadedAt: '2026-12-14T00:00:00Z', ...over });

  it('matches the invoice no. ignoring case and spaces, and the item as on the deposit report', () => {
    const find = indexSalesOrders([ref({ itemNumber: '000000002350' })]);
    expect(find(' dc0000001 ', '2350')).toEqual(expect.objectContaining({ found: true, soNo: 'SO1', orderDate: '2026-10-01' }));
    expect(soItemKey('FC0266-O')).toBe('FC0266');
  });

  it('uses the invoice’s SO for an item not listed under it (one SO per invoice)', () => {
    expect(indexSalesOrders([ref({})])('DC0000001', 'OTHER')).toEqual(expect.objectContaining({ found: true, soNo: 'SO1', orderDate: '2026-10-01' }));
  });

  it('never guesses between several SOs', () => {
    const find = indexSalesOrders([ref({}), ref({ itemNumber: 'FP0001', soNo: 'SO2', orderDate: '2026-10-05' })]);
    expect(find('DC0000001', 'FP0001')).toEqual(expect.objectContaining({ found: true, soNo: 'SO2', orderDate: '2026-10-05' }));
    const other = find('DC0000001', 'OTHER');
    expect(other.found).toBe(false);
    expect(!other.found && other.reason).toBe('invoice DC0000001 has several SOs: SO1 (2026-10-01), SO2 (2026-10-05)');
  });

  it('takes the latest upload of an invoice', () => {
    const find = indexSalesOrders([ref({ soNo: 'OLD', orderDate: '2026-09-01', uploadedAt: '2026-12-01T00:00:00Z' }), ref({})]);
    expect(find('DC0000001', 'FC0266')).toEqual(expect.objectContaining({ found: true, soNo: 'SO1', orderDate: '2026-10-01' }));
  });

  it('says when the invoice isn’t in any upload', () => {
    expect(indexSalesOrders([])('DMY1', 'X')).toEqual({ found: false, reason: 'invoice DMY1 isn’t in any Sales Register (CU010) upload' });
  });
});

describe('the SO unit price (rules SO_PRICE: the PL channel’s SRP)', () => {
  const ref = (over: Partial<SalesOrderRef>): SalesOrderRef => ({
    documentNo: 'IN0000001', itemNumber: '000000003473', soNo: 'SO7', orderDate: '2026-09-25', uploadedAt: '2026-12-14T00:00:00Z',
    transactionCode: 'IN', unitPrice: '4752.0000', litersPerUnit: '24.0000', ...over,
  });

  it('is the item’s UNIT PRICE ÷ the liters in the unit', () => {
    const m = indexSalesOrders([ref({}), ref({ itemNumber: '000000002908', unitPrice: '2436.0000', litersPerUnit: '12.0000' })])('IN0000001', '3473');
    expect(m).toEqual({ found: true, soNo: 'SO7', orderDate: '2026-09-25', price: { unitPrice: '4752', litersPerUnit: '24', perLiter: '198', litersFrom: 'SO' } });
  });

  it('keeps every digit of a price that doesn’t divide evenly', () => {
    const m = indexSalesOrders([ref({ unitPrice: '2250.0000', litersPerUnit: '9.6000' })])('IN0000001', '3473');
    expect(m.found && m.price).toEqual({ unitPrice: '2250', litersPerUnit: '9.6', perLiter: '234.375', litersFrom: 'SO' });
  });

  it('is the same price on several rows of the item, and never a guess between different ones', () => {
    expect(indexSalesOrders([ref({}), ref({})])('IN0000001', '3473')).toMatchObject({ price: { perLiter: '198' } });
    const m = indexSalesOrders([ref({}), ref({ unitPrice: '4500.0000' })])('IN0000001', '3473');
    expect(m.found && m.price).toEqual({ notFound: '3473 on invoice IN0000001 has several SO prices: ₱4752.00 / 24 L, ₱4500.00 / 24 L' });
  });

  it('isn’t found for an item the invoice doesn’t list, or a row without a price (an upload before prices were read)', () => {
    expect(indexSalesOrders([ref({})])('IN0000001', 'FC0001')).toMatchObject({ found: true, price: { notFound: 'FC0001 on invoice IN0000001 isn’t in the Sales Register' } });
    expect(indexSalesOrders([ref({ unitPrice: null })])('IN0000001', '3473')).toMatchObject({
      price: { notFound: 'no UNIT PRICE for 3473 on invoice IN0000001 in the Sales Register (upload it again)' },
    });
  });

  it('divides by the liters of the deposit line’s packaging when ERIC6’s Liters is 0', () => {
    const m = indexSalesOrders([ref({ unitPrice: '2148.0000', litersPerUnit: '0.0000' })])('IN0000001', '3473');
    expect(m.found && m.price).toEqual({ unitPrice: '2148', noLiters: true });
    const price = m.found ? m.price : { notFound: '' };
    expect(withPackagingLiters(price, '12', '3473')).toEqual({ unitPrice: '2148', litersPerUnit: '12', perLiter: '179', litersFrom: 'PACKAGING' });
    expect(withPackagingLiters(price, undefined, '3473')).toEqual({ notFound: 'the Sales Register has no Liters for 3473, and the deposit line’s packaging doesn’t give them' });
    const sold = { unitPrice: '4752', litersPerUnit: '24', perLiter: '198', litersFrom: 'SO' as const };
    expect(withPackagingLiters(sold, '12', '3473')).toBe(sold);
  });

  it('leaves credit memo rows out', () => {
    expect(indexSalesOrders([ref({ transactionCode: 'CM', unitPrice: '1.0000' }), ref({})])('IN0000001', '3473')).toMatchObject({ price: { perLiter: '198' } });
  });
});
