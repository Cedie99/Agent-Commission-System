/**
 * A made-up commission workbook in Finance's layout (2026_SEPT_OPC_Commissionv.2.xlsx): `Customer List`
 * (header row 4, the AGENTS list beside it), `Pricelist` (headers on rows 8, 10 and 11), `TPF Listing` and
 * `Special Comm Listing` (header row 6), plus an unrelated sheet the import must skip. Names are invented and
 * match the deposit collection sample. `pnpm samples` writes it to /samples; the smoke test also builds a
 * "changed" version to check re-imports.
 */
import ExcelJS from 'exceljs';

export const MASTER_SAMPLE_NAME = 'COMMISSION MASTER DATA (SAMPLE)';

type Cell = string | number | Date | null;
const d = (s: string) => new Date(`${s}T00:00:00.000Z`);

export interface MasterSampleOptions {
  /** The re-import: BETA moves to EU / SS PEDRO, ALPHA's TPF amount changes, a new customer is added. */
  changed?: boolean;
}

export async function masterSampleWorkbook(o: MasterSampleOptions = {}): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();

  const other = wb.addWorksheet('Commission Computation');
  other.addRow(['ORACLE PETROLEUM CORPORATION']);
  other.addRow(['COMMISSION COMPUTATION (unrelated sheet, skipped by the import)']);

  // Customer List: row 4 is the header; AGENTS / NAME / STATUS (+ role) beside the customers.
  const cl = wb.addWorksheet('Customer List');
  cl.addRow(['UPDATES CUSTOMER LIST']);
  cl.addRow(['AS OF SEPTEMBER 30, 2026']);
  cl.addRow([null, null, null, null, 'DROPDOWN MENU', null, null, null, 'DROPDOWN MENU', 'DROPDOWN MENU']);
  cl.addRow([null, 'NO#', 'CUSTOMER', 'YEAR', 'CHANNEL', 'AS', 'SS', 'SM', 'SALES STRUCTURE', 'COMM TYPE', 'WITH TP?', null, 'AGENTS', 'NAME', 'STATUS']);
  const customers: Cell[][] = [
    [null, 'CS9001', 'ALPHA MOTORSHOP', 2019, 'DL', 'IH', 'JUAN', 'MIKE', 'IH-SS-SM', 'STANDARD', 'YES', null, 'JUAN', 'JUAN DELA CRUZ', 'ACTIVE', 'SS'],
    [null, 'CS9002', 'BETA INDUSTRIAL CORP.', 2020, o.changed ? 'EU' : 'dr', 'IH', o.changed ? 'PEDRO' : 'juan', 'MIKE', 'ih-SS-SM', 'STANDARD', null, null, 'PEDRO', 'PEDRO SANTOS', 'ACTIVE', 'AS'],
    [null, 'CS9003', 'GAMMA TRADING', 2021, 'PL', 'PEDRO', 'JUAN', 'MIKE', 'AS-SS-SM', 'STANDARD', null, null, 'MIKE', 'MIKE REYES', 'ACTIVE'],
    [null, 'CS9004', 'DELTA AUTO SUPPLY', 2022, 'DL', 'IH', 'ANA', 'RSR.MLA', 'SS-SS-SM', 'STANDARD', null, null, 'ANA', 'ANA LIM', 'RESIGNED'],
    [null, 'CS9005', 'EPSILON PARTS', 2023, 'EU', 'IH', 'IH', 'MIKE', 'IH-IH-SM', 'STANDARD'],
    [null, 'CS9006', 'ZETA HAULERS INC.', 2024, null, 'IH', 'JUAN', 'MIKE', null, 'STANDARD'],
    // Listed twice: the first ALPHA row is used, as in Excel's MATCH.
    [null, 'CS9007', 'alpha motorshop', 2025, 'EU', 'IH', 'ANA', 'MIKE', 'IH-SS-SM', 'STANDARD'],
  ];
  if (o.changed) customers.push([null, 'CS9008', 'ETA LUBE CENTER', 2026, 'DL', 'IH', 'JUAN', 'MIKE', 'IH-SS-SM', 'STANDARD']);
  for (const r of customers) cl.addRow(r);

  // Pricelist: channel names on row 8, column titles on row 10, channel codes on row 11.
  const pl = wb.addWorksheet('Pricelist');
  pl.addRow(['ORACLE PETROLEUM CORPORATION']);
  pl.addRow(['PRICE LIST']);
  pl.addRow([2026]);
  pl.addRow([]);
  pl.addRow([null, null, 'BIZBOX INFORMATION']);
  pl.addRow([null, 'BRAND / COMPANY']);
  pl.addRow([]);
  pl.addRow([null, null, null, null, null, null, null, null, 'END USER', null, 'DISTRIBUTOR', null, 'DEALER', null, 'TOLL BLENDING', null, 'PRIVATE LABEL', null, 'RAW MATERIAL', null, 'SRP']);
  pl.addRow([]);
  pl.addRow([null, null, 'PRODUCT CODE', 'PRODUCT DESCRIPTION', null, null, null, 'PACKAGING', 'PER PKG', 'PER LITER', 'PER PKG', 'PER LITER', 'PER PKG', 'PER LITER']);
  pl.addRow([null, null, null, null, 'ITEM CODE', null, 'SPECIFICATIONS', 'PACKAGING', 'A', 'EU', 'B', 'DR', 'C', 'DL', 'D', 'TB', 'E', 'PL', 'F', 'RM', 'G']);
  const items: Cell[][] = [
    [null, null, 'FP0621', '4T SPEED SAE 40 12X1', null, null, null, 'BOX (12X1L)', 2160, 180, 1800, 150, 1980, 165],
    [null, null, 'FR0146', 'LUBERITE RPO 150 D200', null, null, null, 'DRUM (200L)', 24000, 120, o.changed ? 21000 : 20000, o.changed ? 105 : 100, 22000, 110],
    [null, null, 2350, 'PLATINUM RADIATOR COOLANT (P) 12X1.1L', null, null, null, 'BOX (12X1.1L)', null, null, 1188, 90, null, null, null, null, 1320, 100],
    [null, null, 'FP0255', '4T BLAST 10W40 12X800ML', null, null, null, 'BOX (12X800ML)', 2208, 230],
    [null, null, 'FP0999', 'SAMPLE SACHET', null, null, null, 'SACHET (5ML)', 10],
    [null, null, 'FP0621', '4T SPEED SAE 40 12X1 (OLD ROW)', null, null, null, 'BOX (12X1L)', 2000],
  ];
  for (const r of items) pl.addRow(r);

  const tpf = wb.addWorksheet('TPF Listing');
  tpf.addRow([]);
  tpf.addRow([null, 'THIRD PARTY FORM (TPF) LISTING']);
  tpf.addRow([]);
  tpf.addRow([null, null, null, null, 'ONLY ONE OR THE OTHER']);
  tpf.addRow([null, null, 'DROPDOWN', null, 'FOR ONE TIME TYPE TP', null, null, 'FOR RECURRING TYPE TP', null, null, null, 'PER LITER']);
  tpf.addRow([null, 'DATE', 'TPF NO.', 'TP TYPE', 'INVOICE NUMBER', 'INVOICE DATE', 'INVOICE AMOUNT', 'CUSTOMER', 'NOTES', 'TP NAME', 'TP CODENAME', 'TP AMOUNT\n(PXXX/L)']);
  tpf.addRow([null, d('2026-09-01'), 'TP900001', 'RECURRING', null, null, null, 'ALPHA MOTORSHOP', '5 PESOS PER LTR', 'ROSA TP', 'ROSA', o.changed ? 6 : 5]);
  tpf.addRow([null, 'HOLD', 'TP900002', 'ONE TIME', 'DC0000009003', d('2026-09-28'), 10750, null, null, 'LITO TP', 'LITO', 2]);

  const sc = wb.addWorksheet('Special Comm Listing');
  sc.addRow([]);
  sc.addRow([null, 'SPECIAL COMMISSION LISTING']);
  sc.addRow([]);
  sc.addRow([]);
  sc.addRow([null, null, null, null, null, null, null, 'PER LITER']);
  sc.addRow([null, 'DATE', 'SC CODE', 'SPECIAL COMMISSION', 'DESCRIPTION', 'SC NAME', 'SC CODENAME', 'SC AMOUNT\n(PXXX/L)']);
  sc.addRow([null, null, 'MIKE1P', 'SALES MANAGER SPECIAL RATE - IN HOUSE', 'SAMPLE DIRECTIVE', 'MIKE REYES', 'MIKE', 1]);
  sc.addRow([null, null, 'LITO5P', 'RSR RATE', null, 'LITO SAMPLE', 'LITO', 5]);
  sc.addRow([null, null, 'mike1p', 'LISTED AGAIN', null, 'MIKE REYES', 'MIKE', 2]);

  return Buffer.from(await wb.xlsx.writeBuffer());
}
