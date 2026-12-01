/**
 * Generates /samples/collection-template.{xlsx,csv} — the one Collection import (sales lines +
 * collection fields on the same row) — and /samples/pricelist-template.{xlsx,csv} (the ERIC6
 * "Price List Item" export layout). Codes match the dev seed. Designed for an AS_WEEKLY run of
 * Mon 2026-10-05 .. Sun 2026-10-11.
 *
 *   pnpm samples
 *
 * Expected results of that run (developer-computed; see samples/README.md):
 *   AS-001 ₱11,400.00 · AS-002 ₱3,200.00 · grand total ₱14,600.00
 *
 * Liters is given explicitly (qty × the seeded Product.litersPerUnit) so these totals stay exact
 * — Item Description here is just a label, not used to derive volume (an explicit Liters column
 * always wins over the packaging lookup). Invoices with no OR No / OR-CR Date are PENDING_COLLECTION
 * (not yet collected); every other invoice is collected in full by its one row (the raw report has
 * no notion of partial/bounced/PDC payments — see docs/open-questions.md).
 */
import ExcelJS from 'exceljs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const OUT = resolve(__dirname, '../../../samples');

type Cell = string | number | boolean | Date | null;
const d = (s: string) => new Date(`${s}T00:00:00.000Z`);

const HEADERS = ['Invoice No', 'Line No', 'Invoice Date', 'Customer Code', 'Item Code', 'Item Description', 'Qty', 'Unit Price', 'Liters', 'Terms', 'Approved Std Discount', 'OR No', 'OR/CR Date'];

const ROWS: Cell[][] = [
  // SI-1001: EU, 30d; recognized on the completing check's date, 10-06 (35 days → 30-day bucket). L1 above SRP (price comm), L2 below SRP (non-std).
  ['SI-1001', 1, d('2026-09-01'), 'C-EU-0001', 'LUB-0018', 'Hydraulic Oil AW68 18L Pail', 50, 2000, 900, 30, 'N', 'OR-5001', d('2026-10-06')],
  ['SI-1001', 2, d('2026-09-01'), 'C-EU-0001', 'LUB-0004', 'Engine Oil SAE 40 4L', 100, 800, 400, 30, 'N', 'OR-5001', d('2026-10-06')],
  // SI-1002: DL, 60d, collected day 67 → 60-day bucket.
  ['SI-1002', 1, d('2026-08-01'), 'C-DL-0001', 'LUB-0200', 'Gear Oil 85W-140 200L Drum', 5, 24000, 1000, 60, 'N', 'OR-5003', d('2026-10-07')],
  // SI-1003: DR, stated 30d but collected day 99 → 90-day bucket. AS-002.
  ['SI-1003', 1, d('2026-07-01'), 'C-DR-0001', 'LUB-0200', 'Gear Oil 85W-140 200L Drum', 10, 24000, 2000, 30, 'N', 'OR-5004', d('2026-10-08')],
  // SI-1004: RM, COD, below SRP anyway; RM always Non-Standard.
  ['SI-1004', 1, d('2026-10-01'), 'C-RM-0001', 'CHM-0020', 'Base Oil SN150 20L', 100, 1400, 2000, 0, 'N', 'OR-5005', d('2026-10-05')],
  // SI-1005: EU Standard, 120d, collected day 161 → beyond 120: Standard rate undefined → EXCEPTION.
  ['SI-1005', 1, d('2026-05-01'), 'C-EU-0001', 'LUB-0018', 'Hydraulic Oil AW68 18L Pail', 20, 1950, 360, 120, 'N', 'OR-5006', d('2026-10-09')],
  // SI-1006: no OR No / OR-CR Date → PENDING_COLLECTION.
  ['SI-1006', 1, d('2026-09-15'), 'C-EU-0001', 'LUB-0001', 'Engine Oil SAE 40 1L', 200, 260, 200, 30, 'N', null, null],
  // SI-1007: TB, recognized on the completing check's date, 10-10 (39 days). No price commission (EU only). AS-002.
  ['SI-1007', 1, d('2026-09-01'), 'C-TB-0001', 'LUB-0200', 'Gear Oil 85W-140 200L Drum', 2, 24500, 400, 30, 'N', 'OR-5009', d('2026-10-10')],
  // SI-1008 / SI-1009: grace edge — stated 30d collected on day 42 vs day 43.
  ['SI-1008', 1, d('2026-08-25'), 'C-EU-0001', 'LUB-0004', 'Engine Oil SAE 40 4L', 25, 850, 100, 30, 'N', 'OR-5010', d('2026-10-06')],
  ['SI-1009', 1, d('2026-08-25'), 'C-EU-0001', 'LUB-0004', 'Engine Oil SAE 40 4L', 25, 850, 100, 30, 'N', 'OR-5011', d('2026-10-07')],
  // SI-1010: product has no SRP → EXCEPTION (MISSING_PRICELIST_PRICE).
  ['SI-1010', 1, d('2026-09-10'), 'C-EU-0001', 'LUB-0999', 'New Product (no SRP yet)', 10, 300, 10, 30, 'N', 'OR-5012', d('2026-10-08')],
  // SI-1011: no OR No / OR-CR Date → PENDING_COLLECTION (was a not-yet-cleared PDC).
  ['SI-1011', 1, d('2026-10-02'), 'C-DL-0001', 'LUB-0018', 'Hydraulic Oil AW68 18L Pail', 10, 1950, 180, 30, 'N', null, null],
  // SI-1012: no OR No / OR-CR Date → PENDING_COLLECTION (was a bounced check).
  ['SI-1012', 1, d('2026-09-20'), 'C-DL-0001', 'LUB-0001', 'Engine Oil SAE 40 1L', 40, 250, 40, 30, 'N', null, null],
];

// ERIC6 "Price List Item" layout: row 1 = field IDs, row 2 = labels (the default PRICELIST mapping reads row 2).
// Invented price lists; item codes match the dev seed. LUB-0001 has a price history (two effective dates).
const PRICELIST_IDS = ['PriceListId', 'ItemId', 'ItemDescription', 'EffectiveFrom', 'UmId', 'UnitPrice', 'Discount1', 'Discount2', 'Discount3', 'PriceBreak', 'Remarks'];
const PRICELIST_HEADERS = ['Price List Description', 'Item Number', 'Item Description', 'Effective From', 'U/M', 'Unit Price', 'Discount 1', 'Discount 2', 'Discount 3', 'Price Break', 'Remarks'];
const PRICELIST: Cell[][] = [
  ['SAMPLE SRP', 'LUB-0001', 'Engine Oil SAE 40 1L', d('2026-01-01'), 'BOTTLE', 240, 0, 0, 0, false, null],
  ['SAMPLE SRP', 'LUB-0001', 'Engine Oil SAE 40 1L', d('2026-09-01'), 'BOTTLE', 250, 0, 0, 0, false, null],
  ['SAMPLE SRP', 'LUB-0004', 'Engine Oil SAE 40 4L', d('2026-01-01'), 'BOTTLE', 850, 0, 0, 0, false, null],
  ['SAMPLE SRP', 'LUB-0018', 'Hydraulic Oil AW68 18L Pail', d('2026-01-01'), 'PAIL', 1950, 0, 0, 0, false, null],
  ['SAMPLE SRP', 'LUB-0200', 'Gear Oil 85W-140 200L Drum', d('2026-01-01'), 'DRUM', 24000, 0, 0, 0, false, null],
  ['SAMPLE DEALER', 'LUB-0001', 'Engine Oil SAE 40 1L', d('2026-01-01'), 'BOTTLE', 212.5, 0, 0, 0, false, null],
  ['SAMPLE DEALER', 'LUB-0001', 'Engine Oil SAE 40 1L', d('2026-01-01'), 'BOX', 2549.95833, 0, 0, 0, false, null],
];

async function writeXlsx(file: string, sheet: string, headers: string[], rows: Cell[][], idRow?: string[]) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheet);
  if (idRow) ws.addRow(idRow);
  ws.addRow(headers).font = { bold: true };
  for (const r of rows) ws.addRow(r);
  ws.columns.forEach((c, i) => {
    c.width = Math.max(12, headers[i]!.length + 4);
    const sample = rows[0]?.[i];
    if (sample instanceof Date) c.numFmt = 'mm/dd/yyyy';
    else if (typeof sample === 'number' && /Price|Amount/.test(headers[i]!)) c.numFmt = idRow ? '#,##0.00000' : '#,##0.00';
  });
  await wb.xlsx.writeFile(join(OUT, file));
}

function writeCsv(file: string, headers: string[], rows: Cell[][], idRow?: string[]) {
  const fmt = (v: Cell) => {
    if (v === null) return '';
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  writeFileSync(join(OUT, file), [...(idRow ? [idRow] : []), headers, ...rows].map((r) => r.map(fmt).join(',')).join('\n') + '\n');
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  await writeXlsx('collection-template.xlsx', 'Collection', HEADERS, ROWS);
  writeCsv('collection-template.csv', HEADERS, ROWS);
  await writeXlsx('pricelist-template.xlsx', 'Price List Item', PRICELIST_HEADERS, PRICELIST, PRICELIST_IDS);
  writeCsv('pricelist-template.csv', PRICELIST_HEADERS, PRICELIST, PRICELIST_IDS);
  console.log(`Samples written to ${OUT}`);
}

void main();
