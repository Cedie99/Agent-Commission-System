import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { readMasterSheets } from '../src/master-data/reader';
import { readRawReportSheet, readSalesRegister, readSheet, readXlsSheets } from '../src/imports/parse';

/** A date cell exactly as Excel stores it: serial days with a date format (46174 = 2026-06-01). */
const date = (serial: number): XLSX.CellObject => ({ t: 'n', v: serial, z: 'm/d/yyyy' });
const text = (v: string): XLSX.CellObject => ({ t: 's', v });
const num = (v: number): XLSX.CellObject => ({ t: 'n', v });

/** A legacy .xls (BIFF8) with these sheets, each a list of rows of cells. */
function xls(sheets: Record<string, (XLSX.CellObject | null)[][]>): Buffer {
  const wb = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) {
    const ws: XLSX.WorkSheet = {};
    rows.forEach((row, r) => row.forEach((c, col) => c && (ws[XLSX.utils.encode_cell({ r, c: col })] = c)));
    ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length - 1, c: Math.max(...rows.map((x) => x.length)) - 1 } });
    XLSX.utils.book_append_sheet(wb, ws, name);
  }
  return XLSX.write(wb, { type: 'buffer', bookType: 'biff8' }) as Buffer;
}

const HEAD = [text('Invoice Date'), text('Item Number'), text('Amount')];

describe('legacy .xls uploads', () => {
  it('reads dates as calendar days (no time zone shift), numbers, and text with leading zeros', () => {
    const [sheet] = readXlsSheets(xls({ 'Page 1': [HEAD, [date(46174), text('000000002350'), num(1234.5)]] }));
    expect(sheet!.name).toBe('Page 1');
    const [rowNo, cells] = sheet!.rows[1]!;
    expect(rowNo).toBe(2);
    expect((cells[0] as Date).toISOString().slice(0, 10)).toBe('2026-06-01');
    expect(cells.slice(1)).toEqual(['000000002350', 1234.5]);
  });

  it('joins ERIC6’s "Page 1 part1", "part2"… into one sheet, numbering rows on and dropping a repeated header', () => {
    const buf = xls({
      'Page 1 part1': [HEAD, [date(46174), text('A'), num(1)], [date(46175), text('B'), num(2)]],
      'Page 1 part2': [HEAD, [date(46176), text('C'), num(3)]],
    });
    const sheets = readXlsSheets(buf);
    expect(sheets.map((s) => s.name)).toEqual(['Page 1']);
    expect(sheets[0]!.rows.map(([n, c]) => [n, c[1]])).toEqual([
      [1, 'Item Number'],
      [2, 'A'],
      [3, 'B'],
      [5, 'C'],
    ]);
  });

  it('feeds the deposit report, price list and Sales Register readers', async () => {
    const buf = xls({ 'Page 1 part1': [HEAD, [date(46174), text('A'), num(1)]], 'Page 1 part2': [[date(46175), text('B'), num(2)]] });
    const report = await readRawReportSheet(buf, 'report.xls');
    expect(report.sheetName).toBe('Page 1');
    expect(report.headers).toEqual(['Invoice Date', 'Item Number', 'Amount']);
    expect(report.rows.map(([, c]) => c[1])).toEqual(['A', 'B']);
    expect((await readSalesRegister(buf, 'CU010.xls')).rows).toHaveLength(2);
    const other = xls({ Prices: [[text('title')], HEAD, [date(46174), text('X'), num(9)]] });
    expect((await readSheet(other, 'prices.xls', { sheet: 'prices', headerRow: 2 })).rows.map(([, c]) => c[1])).toEqual(['X']);
    expect((await readRawReportSheet(other, 'other.xls')).sheetName).toBe('the first sheet');
  });

  it('reads master data sheets from a .xls by name', async () => {
    const sheets = await readMasterSheets(xls({ 'Customer List': [[text('CUSTOMER'), text('CHANNEL')], [text('SHOP'), text('DR')]] }), 'master.xls');
    expect(sheets.get('Customer List')?.map(([, c]) => c)).toEqual([
      ['CUSTOMER', 'CHANNEL'],
      ['SHOP', 'DR'],
    ]);
  });
});
