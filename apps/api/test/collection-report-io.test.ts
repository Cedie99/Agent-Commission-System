import { REPORT_HEADERS, reportCells } from '@ocs/shared';
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { readRawReportSheet } from '../src/imports/parse';
import { reportWorkbook } from '../src/imports/report-export';

describe('readRawReportSheet', () => {
  it('reads the "Page 1" sheet when the workbook has one (e.g. Finance\'s own workbook), else the first sheet', async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('JUNE 2026').addRow(['Invoice Date']);
    const p1 = wb.addWorksheet('Page 1');
    p1.addRow(['Customer Name', 'Invoice No.']);
    p1.addRow(['IVAN MOTORSHOP', 'DC0000002025']);
    p1.addRow([null, '   ']);
    const sheet = await readRawReportSheet(Buffer.from(await wb.xlsx.writeBuffer()), 'deposit.xlsx');
    expect(sheet.sheetName).toBe('Page 1');
    expect(sheet.headers).toEqual(['Customer Name', 'Invoice No.']);
    expect(sheet.rows).toEqual([[2, ['IVAN MOTORSHOP', 'DC0000002025']]]);
  });

  it('reads CSV without coercing codes', async () => {
    const sheet = await readRawReportSheet(Buffer.from('Item Number,Amount\n000000002350,"3,528.00"\n'), 'page1.csv');
    expect(sheet.rows[0]![1]).toEqual(['000000002350', '3,528.00']);
  });
});

describe('reportWorkbook', () => {
  it("writes Finance's sheet: 19 headers, typed cells, \" \" Official, #N/A TP and the AGENT / TYPE list", async () => {
    const base = {
      invoiceDate: '2026-03-13',
      customerName: 'WINPLUS SALES CENTER INC.',
      itemDescription: '4T BLAST 10W40 12X1',
      quantity: '8.0000',
      amount: '15171.4300',
      orDate: '2026-06-30',
      orNo: 'CR0000006717',
      salesman: 'In House/ Joyce Mejarito/ J. Mejarito',
      priceList: 'WINPLUS SALES CENTER INC.',
    };
    const agents = [
      { name: 'ALICANTE, ARIEL', type: 'N/A' },
      { name: 'WINPLUS SALES CENTER INC.', type: 'TP' },
      { name: 'IH', type: 'N/A' },
    ];
    const rows = [
      reportCells({ ...base, invoiceNo: 'OPC000003761', itemNumber: 'FP0361-O' }, agents),
      reportCells({ ...base, invoiceNo: 'DC0000007107', itemNumber: '000000002350', customerName: 'SPEEDLINE' }, agents),
    ];
    const buffer = await reportWorkbook('JUNE 2026', rows, agents);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
    const ws = wb.getWorksheet('JUNE 2026')!;
    expect((ws.getRow(1).values as unknown[]).slice(1)).toEqual([...REPORT_HEADERS]);
    const r2 = ws.getRow(2);
    expect(r2.getCell(1).value).toEqual(new Date('2026-03-13T00:00:00Z'));
    expect(r2.getCell(1).numFmt).toBe('mm-dd-yy');
    expect(r2.getCell(4).value).toBe('FP0361');
    expect(r2.getCell(7).value).toBe('12X1');
    expect(r2.getCell(8).value).toBe(96);
    expect(r2.getCell(10).value).toBe(16992);
    expect([r2.getCell(13).value, r2.getCell(14).value, r2.getCell(15).value]).toEqual(['In House', ' Joyce Mejarito', ' J. Mejarito']);
    expect(r2.getCell(17).value).toBe('TP');
    const r3 = ws.getRow(3);
    expect(r3.getCell(4).value).toBe(2350);
    expect(r3.getCell(10).value).toBe(' ');
    expect(r3.getCell(17).value).toEqual({ error: '#N/A' });
    // AGENT / TYPE run down R–S independently of the data rows.
    expect([ws.getRow(4).getCell(18).value, ws.getRow(4).getCell(19).value]).toEqual(['IH', 'N/A']);
    expect(ws.getRow(4).getCell(2).value).toBeNull();
  });
});
