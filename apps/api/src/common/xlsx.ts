/** Shared by the .xlsx files the API sends: the deposit report sheet, import error reports and the commission worksheet. */
import type ExcelJS from 'exceljs';
import type { Response } from 'express';
import { sendFile } from './send-file';

/** Excel's accounting format: thousands separators, 2 decimals, negatives in brackets, zero as "-". */
export const ACCOUNTING = '_(* #,##0.00_);_(* (#,##0.00);_(* "-"??_);_(@_)';
export const DATE = 'mm-dd-yy';

/**
 * The one place values leave Decimal: an Excel number cell IS a double, so the decimal string is handed over as one at
 * the very last step (the inverse of D.fromExcel on the way in).
 */
export const excelNumber = (decimalString: string): number => Number(decimalString);

/**
 * "Prepared by" (columns A–C) and "Approved by" (E–G) under a sheet's table, each with a line to sign on (signature over
 * printed name) and a date. `preparedBy` (the name of the account that downloaded the file) is printed on the Prepared
 * by line; the approver writes their own. Two blank rows keep them out of the table's filter and sort.
 */
export function addSignatures(ws: ExcelJS.Worksheet, font: Partial<ExcelJS.Font>, preparedBy?: string) {
  const top = ws.rowCount + 3;
  const line: Partial<ExcelJS.Borders> = { bottom: { style: 'thin' } };
  for (const [label, from, name] of [
    ['Prepared by:', 1, preparedBy],
    ['Approved by:', 5, undefined],
  ] as const) {
    const put = (row: number, col: number, value: string, extra: Partial<ExcelJS.Font> = {}) => {
      const c = ws.getCell(row, col);
      c.value = value;
      c.font = { ...font, ...extra };
    };
    put(top, from, label, { bold: true });
    for (let col = from; col <= from + 2; col++) ws.getCell(top + 2, col).border = line;
    if (name) {
      put(top + 2, from, name, { bold: true });
      ws.getCell(top + 2, from).alignment = { vertical: 'bottom' };
    }
    put(top + 3, from, 'Signature over printed name', { color: { argb: 'FF666666' } });
    put(top + 5, from, 'Date:');
    for (let col = from + 1; col <= from + 2; col++) ws.getCell(top + 5, col).border = line;
  }
  ws.getRow(top + 2).height = 30; // room to sign
}

export function sendXlsx(res: Response, fileName: string, buffer: Buffer) {
  sendFile(res, fileName, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer);
}
