import { describe, expect, it } from 'vitest';
import { mapSalesOrderHeaders, parseSalesOrderRow } from '@ocs/shared';
import { PdfTableBuilder, pdfLines, type PdfTextItem } from '../src/imports/pdf-table';
import { readSalesRegister } from '../src/imports/parse';
import { renderPdf } from '../src/common/pdf';

const isHeader = (texts: readonly string[]) => texts.includes('Document No.') && texts.includes('SO Number');
const item = (str: string, x: number, y: number, width = str.length * 4): PdfTextItem => ({ str, x, y, width });

/** CU010's PDF layout, cut down: header x positions as in ERIC6's export (2026-12-17). */
const HEADER: [string, number][] = [
  ['T.C.', 8],
  ['Document No.', 37],
  ['Document Date', 109],
  ['SO Number', 174],
  ['Order Date', 246],
  ['Item Number', 1182],
  ['Item Description', 1254],
  ['Quantity', 1961],
  ['Liters', 2008],
  ['U/M', 2045],
  ['UNIT PRICE', 2155],
  ['Gross Sales', 2229],
];
const headerLine = (y: number) => HEADER.map(([s, x]) => item(s, x, y));
const record = (y: number, doc: string, item_: string, liters = '200.00', price = '₱28000.00') => [
  item('DI', 8, y),
  item(doc, 37, y),
  item('2026/02/05', 109, y),
  item('SO0000020389', 174, y),
  item('2026/01/26', 246, y),
  item(item_, 1182, y),
  item('CONTOUR 220 D200', 1254, y),
  item('1.00', 1975, y),
  item(liters, 2003, y, 25), // right-aligned: starts left of its header
  item('DRUM', 2041, y, 20),
  item(price, 2159, y),
  item('₱ 28000.00', 2229, y),
];

describe('reading a report printed to PDF', () => {
  it('groups text into lines by baseline, top to bottom, a point of difference allowed', () => {
    const lines = pdfLines([item('b', 50, 962), item('a', 10, 963), item('c', 10, 900), item(' ', 5, 900)]);
    expect(lines.map((l) => l.map((i) => i.str))).toEqual([['a', 'b'], ['c']]);
  });

  it('reads records under their headers, skips the title and repeats the columns on pages without a header', () => {
    const t = new PdfTableBuilder(isHeader);
    t.addPage([item('SALES VOLUME REPORT', 10, 987, 200), ...headerLine(962), item('SALES OFFICE :HEAD OFFICE', 9, 951, 120), ...record(923, 'DC0000000514', 'FC0101-O')], 1);
    t.addPage([...record(940, 'DC0000000515', 'FP0621', '0.00', '₱1658.16')], 2);
    const { headers, rows, pageOfRow } = t.result();
    expect(headers).toEqual(HEADER.map(([s]) => s));
    expect(rows.map(([n]) => n)).toEqual([2, 3, 4]);
    expect(pageOfRow.get(4)).toBe(2);

    const cols = mapSalesOrderHeaders(headers);
    expect(cols.missing).toEqual([]);
    const parsed = rows.map(([n, cells]) => parseSalesOrderRow(n, cells, cols));
    expect(parsed[0]).toBeNull(); // SALES OFFICE: a group row
    expect(parsed[1]!.errors).toEqual([]);
    expect(parsed[1]!.line).toMatchObject({
      transactionCode: 'DI',
      documentNo: 'DC0000000514',
      documentDate: '2026-02-05',
      soNo: 'SO0000020389',
      orderDate: '2026-01-26',
      itemNumber: 'FC0101-O',
      quantity: '1.0000',
      litersPerUnit: '200.0000',
      unit: 'DRUM',
      unitPrice: '28000.0000',
    });
    expect(parsed[2]!.line).toMatchObject({ documentNo: 'DC0000000515', litersPerUnit: '0.0000', unitPrice: '1658.1600' });
  });

  it('skips subtotal lines (label under Document No., amounts a point apart)', () => {
    const t = new PdfTableBuilder(isHeader);
    t.addPage([...headerLine(962), ...record(923, 'DC0000006670', 'FC0101-O'), item('Subtotal for DC0000006670', 8, 910, 110), item('200.00', 2104, 911), item('₱28,000.00', 2223, 911)], 1);
    const { headers, rows } = t.result();
    const cols = mapSalesOrderHeaders(headers);
    expect(rows.map(([n, c]) => parseSalesOrderRow(n, c, cols)).filter(Boolean)).toHaveLength(1);
  });

  it('reads nothing before the first header (a scan has no text at all)', () => {
    const t = new PdfTableBuilder(isHeader);
    t.addPage([item('some text', 10, 900)], 1);
    expect(t.result()).toMatchObject({ headers: [], rows: [] });
  });

  it('reads a real PDF file end to end', async () => {
    // Text placed where ERIC6 puts it, on a landscape page as wide as its export (2592 × 1008 pt).
    const at = (text: string, x: number, top: number) => ({ text, absolutePosition: { x, y: top }, fontSize: 7 });
    const content = [
      at('SALES VOLUME REPORT', 10, 20),
      ...HEADER.map(([s, x]) => at(s, x, 45)),
      ...record(0, 'DC0000000514', 'FC0101-O').map((i) => at(i.str, i.x, 80)),
      at('Subtotal for DC0000000514', 8, 95),
    ];
    const pdf = await renderPdf({ pageSize: { width: 2592, height: 1008 }, pageMargins: [0, 0, 0, 0], content });
    const sheet = await readSalesRegister(pdf, 'CU010.pdf');
    const cols = mapSalesOrderHeaders(sheet.headers);
    expect(cols.missing).toEqual([]);
    const lines = sheet.rows.map(([n, c]) => parseSalesOrderRow(n, c, cols)).filter((r) => r !== null);
    expect(lines).toHaveLength(1);
    expect(lines[0]!.line).toMatchObject({ documentNo: 'DC0000000514', soNo: 'SO0000020389', orderDate: '2026-01-26', itemNumber: 'FC0101-O', unitPrice: '28000.0000', litersPerUnit: '200.0000' });
    expect(sheet.pageOfRow?.get(sheet.rows[0]![0])).toBe(1);
  });
});
