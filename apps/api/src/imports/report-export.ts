/**
 * Writes the generated Deposit Collection report as Finance's monthly sheet (e.g. `JUNE 2026`):
 * same 19 columns, header row, Arial 10, yellow headers, mm-dd-yy dates, accounting number format,
 * " " in Official for non-OPC invoices, #N/A in TP, and the AGENT / TYPE list down columns R–S.
 * Values are written, not Finance's formulas.
 */
import { REPORT_HEADERS, type ReportAgent, type ReportCells } from '@ocs/shared';
import ExcelJS from 'exceljs';
import { dateFromIso } from '../common/convert';

const ACCOUNTING = '_(* #,##0.00_);_(* (#,##0.00);_(* "-"??_);_(@_)';
const DATE = 'mm-dd-yy';
const FONT: Partial<ExcelJS.Font> = { name: 'Arial', size: 10 };
/** Column widths of Finance's JUNE 2026 sheet. */
const WIDTHS = [10.14, 14.29, 71.57, 13.14, 79.14, 10.29, 17.71, 17.71, 12.86, 12.86, 15.14, 10.14, 13.71, 22.29, 19.14, 44, 5.71, 47.86, 44];

/**
 * The one place report values leave Decimal: an Excel number cell IS a double, so the decimal string
 * is handed over as one at the very last step (the inverse of D.fromExcel on the way in).
 */
const excelNumber = (decimalString: string): number => Number(decimalString);

export async function reportWorkbook(sheetName: string, rows: ReportCells[], agents: ReportAgent[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheetName || 'Report');
  ws.columns = WIDTHS.map((width) => ({ width }));

  const header = ws.addRow([...REPORT_HEADERS]);
  header.eachCell((c) => {
    c.font = FONT;
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } };
    c.alignment = { horizontal: 'left' };
  });

  const lines = Math.max(rows.length, agents.length);
  for (let i = 0; i < lines; i++) {
    const r = rows[i];
    const a = agents[i];
    const values: ExcelJS.CellValue[] = r
      ? [
          dateFromIso(r.invoiceDate),
          r.invoiceNo,
          r.customerName,
          r.itemNumberNumeric ? excelNumber(r.itemNumber) : r.itemNumber,
          r.itemDescription,
          excelNumber(r.quantity),
          r.packaging === '0' ? 0 : r.packaging,
          excelNumber(r.volume),
          excelNumber(r.amount),
          r.official === null ? ' ' : excelNumber(r.official),
          dateFromIso(r.orDate),
          r.orNo,
          r.as,
          r.ss,
          r.sm,
          r.priceList,
          r.tp === '#N/A' ? { error: '#N/A' } : r.tp,
        ]
      : Array<ExcelJS.CellValue>(17).fill(null);
    values.push(a?.name ?? null, a?.type ?? null);
    const row = ws.addRow(values);
    row.font = FONT;
    if (r) {
      row.getCell(1).numFmt = DATE;
      row.getCell(11).numFmt = DATE;
      for (const c of [6, 8, 9, 10]) row.getCell(c).numFmt = ACCOUNTING;
      for (const c of [1, 2, 3, 4, 5, 7, 11, 12, 13, 14, 15, 16]) row.getCell(c).alignment = { horizontal: 'left' };
    }
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
