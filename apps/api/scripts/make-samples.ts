/**
 * Generates /samples/DEPOSIT COLLECTION FOR OCTOBER 2026 (SAMPLE).{xlsx,csv}: a made-up ERIC6 raw deposit
 * collection report in the exact `Page 1` format (same 12 columns, text invoice dates, text amounts,
 * real OR/CR dates). Every row exercises one of the report rules; samples/README.md lists the expected
 * OCTOBER 2026 report. The smoke test (scripts/smoke.ts) checks the API against it.
 *
 * Also generates /samples/COMMISSION MASTER DATA (SAMPLE).xlsx (scripts/master-sample.ts): a made-up commission
 * workbook for the Master data import.
 *
 * And /samples/pricelist-template.{xlsx,csv}: the ERIC6 "Price List Item" export layout for the
 * Price List Items page (row 1 = ERIC6 field IDs, row 2 = labels, data from row 3).
 *
 *   pnpm samples
 */
import ExcelJS from 'exceljs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { MASTER_SAMPLE_NAME, masterSampleWorkbook } from './master-sample';

const OUT = resolve(__dirname, '../../../samples');
export const SAMPLE_NAME = 'DEPOSIT COLLECTION FOR OCTOBER 2026 (SAMPLE)';

type Cell = string | number | boolean | Date | null;
const d = (s: string) => new Date(`${s}T00:00:00.000Z`);

const HEADERS = ['Customer Name', 'Invoice No.', 'Invoice Date', 'Item Number', 'Item Description', 'Quantity', 'Unit Conversion', 'Amount', 'OR/CR Date', 'OR No.', 'Salesman', 'Price List'];

const ROWS: Cell[][] = [
  // Repeated under a second price list → one report row, the first one (DRO PLATINUM DEALER).
  ['ALPHA MOTORSHOP', 'DC0000009001', '9/5/2026', 'FP0621-O', '4T SPEED SAE 40 12X1', 2, 0, '3528.00', d('2026-10-06'), 'AR0000020001', 'In House/ Juan Dela Cruz/ M. Reyes', 'DRO PLATINUM DEALER'],
  ['ALPHA MOTORSHOP', 'DC0000009001', '9/5/2026', 'FP0621-O', '4T SPEED SAE 40 12X1', 2, 0, '3528.00', d('2026-10-06'), 'AR0000020001', 'In House/ Juan Dela Cruz/ M. Reyes', '6% DRO PLATINUM DEALER'],
  // Part-paid in September, finished in October → only the October payment, in October's report.
  ['BETA INDUSTRIAL CORP.', 'OPC000009002', '8/20/2026', 'FR0146-O', 'LUBERITE RPO 150 D200', 2, 0, '40400.00', d('2026-09-30'), 'CR0000020000', 'In House/ In House/ M. Reyes', 'DRO BETA INDUSTRIAL'],
  ['BETA INDUSTRIAL CORP.', 'OPC000009002', '8/20/2026', 'FR0146-O', 'LUBERITE RPO 150 D200', 2, 0, '40400.00', d('2026-10-12'), 'CR0000020002', 'In House/ In House/ M. Reyes', 'DRO BETA INDUSTRIAL'],
  // All-digit item code → number 2350. Its credit memo (CM row) is kept apart, on the Credit memos tab, not in the sheet.
  ['GAMMA TRADING', 'DC0000009003', '9/28/2026', '000000002350', 'PLATINUM RADIATOR COOLANT (P) 12X1.1L', 10, 0, '10750.00', d('2026-10-20'), 'AR0000020003', 'Pedro Santos/ Juan Dela Cruz/ M. Reyes', 'DRO PLATINUM DISTRIBUTOR'],
  ['GAMMA TRADING', 'DC0000009003', '9/28/2026', '000000002350', 'PLATINUM RADIATOR COOLANT (P) 12X1.1L', 10, 0, '10750.00', d('2026-10-15'), 'CM0000020001', 'Pedro Santos/ Juan Dela Cruz/ M. Reyes', 'DRO PLATINUM DISTRIBUTOR'],
  // Paid in October, but finished in November → November's report, not October's.
  ['DELTA AUTO SUPPLY', 'DC0000009004', '10/1/2026', 'FP0255-O', '4T BLAST 10W40 12X800ML', 3, 0, '6390.00', d('2026-10-28'), 'AR0000020004', 'In House/ Ana Lim/ M. Reyes', 'DRO PLATINUM DEALER'],
  ['DELTA AUTO SUPPLY', 'DC0000009004', '10/1/2026', 'FP0255-O', '4T BLAST 10W40 12X800ML', 3, 0, '6390.00', d('2026-11-03'), 'AR0000020010', 'In House/ Ana Lim/ M. Reyes', 'DRO PLATINUM DEALER'],
  // Quantity 0 (price-adjustment debit memo) → dropped.
  ['EPSILON PARTS', 'DM0000009005', '10/2/2026', '000000002352', 'TUFFLUBE MP ANTI-RUST SPRAY 12X180ML (ORANGE)', 0, 0, '20.00', d('2026-10-02'), 'CR0000020005', 'In House/ Ana Lim/ M. Reyes', 'SPECIAL PRICELIST'],
  // 24X650ML has no Volume formula branch; Finance's hand-entered 15.6 per unit → 296.40.
  ['EPSILON PARTS', 'DMY000009006', '9/14/2026', '000000002474-O', 'MP FOAM CLEANER 24X650ML', 19, 0, '44688.00', d('2026-10-02'), 'CR0000020005', 'In House/ Ana Lim/ M. Reyes/', 'DRO EPSILON PARTS'],
  // No packaging → blank Packaging, Volume 0. OPC invoice → Official. Customer is on the AGENT list as TP.
  ['ZETA HAULERS INC.', 'OPC000009007', '10/5/2026', '000000000105', 'PRINTING FEE', 3, 0, '1500.00', d('2026-10-20'), 'CR0000020007', 'In House/ In House/ In House', 'SPECIAL PRICELIST'],
  // September only → September's report.
  ['ALPHA MOTORSHOP', 'DC0000008990', '8/30/2026', 'FP0624-O', '4T X-RACE 20W50 12X1', 1, 0, '1908.00', d('2026-09-15'), 'AR0000019990', 'In House/ Juan Dela Cruz/ M. Reyes', 'DRO PLATINUM DEALER'],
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

async function writeXlsx(file: string) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Page 1');
  ws.addRow(HEADERS);
  for (const r of ROWS) ws.addRow(r);
  ws.getColumn(9).numFmt = 'mm-dd-yy';
  ws.columns.forEach((c, i) => (c.width = Math.max(12, HEADERS[i]!.length + 4)));
  await wb.xlsx.writeFile(join(OUT, file));
}

function writeCsv(file: string) {
  const fmt = (v: Cell) => {
    if (v === null) return '';
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  writeFileSync(join(OUT, file), [HEADERS, ...ROWS].map((r) => r.map(fmt).join(',')).join('\n') + '\n');
}

async function writePriceListXlsx(file: string) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Price List Item');
  ws.addRow(PRICELIST_IDS);
  ws.addRow(PRICELIST_HEADERS).font = { bold: true };
  for (const r of PRICELIST) ws.addRow(r);
  ws.columns.forEach((c, i) => {
    c.width = Math.max(12, PRICELIST_HEADERS[i]!.length + 4);
    const sample = PRICELIST[0]?.[i];
    if (sample instanceof Date) c.numFmt = 'mm/dd/yyyy';
    else if (typeof sample === 'number' && /Price/.test(PRICELIST_HEADERS[i]!)) c.numFmt = '#,##0.00000';
  });
  await wb.xlsx.writeFile(join(OUT, file));
}

function writePriceListCsv(file: string) {
  const fmt = (v: Cell) => {
    if (v === null) return '';
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  writeFileSync(join(OUT, file), [PRICELIST_IDS, PRICELIST_HEADERS, ...PRICELIST].map((r) => r.map(fmt).join(',')).join('\n') + '\n');
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  await writeXlsx(`${SAMPLE_NAME}.xlsx`);
  writeCsv(`${SAMPLE_NAME}.csv`);
  await writePriceListXlsx('pricelist-template.xlsx');
  writePriceListCsv('pricelist-template.csv');
  writeFileSync(join(OUT, `${MASTER_SAMPLE_NAME}.xlsx`), await masterSampleWorkbook());
  console.log(`Samples written to ${OUT}`);
}

if (require.main === module) void main();
