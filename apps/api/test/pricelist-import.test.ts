import ExcelJS from 'exceljs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { ImportMappingConfig } from '@ocs/shared';
import {
  decodeXmlEscapes,
  duplicatesWithinFile,
  mapHeaders,
  planPriceListRows,
  priceListChanges,
  priceListKey,
  readSheet,
  readWorkbookRows,
  stagePriceListRow,
  streamWorkbookRows,
  validateRows,
} from '../src/imports/parse';

/** Same as the seeded default PRICELIST mapping (apps/api/prisma/seed.ts). */
const cfg = ImportMappingConfig.parse({
  headerRow: 2,
  columns: {
    priceList: ['Price List Description', 'PriceListId', 'Price List'],
    itemCode: ['Item Number', 'ItemId', 'Item Code'],
    itemDescription: ['Item Description', 'ItemDescription'],
    effectiveFrom: ['Effective From', 'EffectiveFrom'],
    unit: ['U/M', 'UmId', 'UOM', 'Unit'],
    unitPrice: ['Unit Price', 'UnitPrice'],
    discount1: ['Discount 1', 'Discount1'],
    discount2: ['Discount 2', 'Discount2'],
    discount3: ['Discount 3', 'Discount3'],
    priceBreak: ['Price Break', 'PriceBreak'],
    remarks: ['Remarks'],
  },
});

// ERIC6 layout: row 1 = field IDs, row 2 = labels, data from row 3.
const IDS = ['PriceListId', 'ItemId', 'ItemDescription', 'EffectiveFrom', 'UmId', 'UnitPrice', 'Discount1', 'Discount2', 'Discount3', 'PriceBreak', 'Remarks'];
const LABELS = ['Price List Description', 'Item Number', 'Item Description', 'Effective From', 'U/M', 'Unit Price', 'Discount 1', 'Discount 2', 'Discount 3', 'Price Break', 'Remarks'];
const csv = [
  IDS.join(','),
  LABELS.join(','),
  'SAMPLE SRP ,ITEM-001-O,SAMPLE BRAKE FLUID 12X1L,8/1/2026,BOX,"1,800",0,0,0,FALSE,',
  'SAMPLE CUSTOMER INC.,ITEM-002-O,SAMPLE BOTTLE 1L,2026-05-06,PC,12.34567,,,,,',
  'SAMPLE SPECIAL,ITEM-004-O,SAMPLE PROMO ITEM,2026-09-01,PAIL,0,0,0,0,TRUE,launch',
  'SAMPLE SRP,ITEM-001-O,SAMPLE BRAKE FLUID 12X1L,2026-08-01,BOX,1850,0,0,0,FALSE,',
  'SAMPLE SRP,ITEM-005-O,,2026-02-30,,-5,0,0,0,FALSE,',
].join('\n');

async function sheet() {
  return readSheet(Buffer.from(csv), 'Price List Item.csv', cfg);
}

describe('ERIC6 price list import', () => {
  it('reads the labels on row 2 and maps every column', async () => {
    const s = await sheet();
    expect(s.headers).toEqual(LABELS);
    const m = mapHeaders('PRICELIST', s.headers, cfg);
    expect(m.missing).toEqual([]);
    expect(m.unmapped).toEqual([]);
    expect(s.rows.map(([n]) => n)).toEqual([3, 4, 5, 6, 7]);
  });

  it('validates rows: trims names, keeps 5 decimal places, defaults blank discounts to 0', async () => {
    const s = await sheet();
    const rows = validateRows('PRICELIST', s, mapHeaders('PRICELIST', s.headers, cfg).index, cfg);
    expect(rows[0]!.errors).toEqual([]);
    expect(stagePriceListRow(rows[0]!.parsed!)).toEqual({
      priceList: 'SAMPLE SRP',
      itemCode: 'ITEM-001-O',
      itemDescription: 'SAMPLE BRAKE FLUID 12X1L',
      effectiveFrom: '2026-08-01',
      unit: 'BOX',
      unitPrice: '1800.00000',
      discount1: '0.00000',
      discount2: '0.00000',
      discount3: '0.00000',
      priceBreak: false,
      remarks: null,
      warnings: [],
    });
    const fs = stagePriceListRow(rows[1]!.parsed!);
    expect(fs.unitPrice).toBe('12.34567');
    expect([fs.discount1, fs.discount2, fs.discount3]).toEqual(['0', '0', '0']);
  });

  it('flags a zero price as a warning, not an error', async () => {
    const s = await sheet();
    const rows = validateRows('PRICELIST', s, mapHeaders('PRICELIST', s.headers, cfg).index, cfg);
    expect(rows[2]!.errors).toEqual([]);
    const staged = stagePriceListRow(rows[2]!.parsed!);
    expect(staged).toMatchObject({ unitPrice: '0.00000', priceBreak: true, remarks: 'launch' });
    expect(staged.warnings).toEqual(['Unit price is 0']);
  });

  it('reports bad dates, missing U/M and negative prices', async () => {
    const s = await sheet();
    const rows = validateRows('PRICELIST', s, mapHeaders('PRICELIST', s.headers, cfg).index, cfg);
    expect(rows[4]!.parsed).toBeNull();
    expect(rows[4]!.errors.map((e) => e.message).sort()).toEqual(['Effective From: unrecognised date "2026-02-30"', 'U/M is required', 'Unit Price cannot be negative']);
    const neg = validateRows('PRICELIST', { headers: LABELS, rows: [[3, ['L', 'I', null, '2026-01-01', 'BOX', '-5', null, null, null, null, null]]] }, mapHeaders('PRICELIST', LABELS, cfg).index, cfg);
    expect(neg[0]!.errors.map((e) => e.message)).toEqual(['Unit Price cannot be negative']);
  });

  it('a price list + item + U/M + effective date can appear once per file (names compared after trimming)', async () => {
    const s = await sheet();
    const rows = validateRows('PRICELIST', s, mapHeaders('PRICELIST', s.headers, cfg).index, cfg);
    expect([...duplicatesWithinFile(rows, (p) => priceListKey(p)).entries()]).toEqual([[6, 3]]);
  });

  it('describes what a re-import changes; identical rows change nothing', async () => {
    const s = await sheet();
    const rows = validateRows('PRICELIST', s, mapHeaders('PRICELIST', s.headers, cfg).index, cfg);
    const row = stagePriceListRow(rows[0]!.parsed!);
    const stored = { ...row, unitPrice: '1800.00000' };
    expect(priceListChanges(stored, row)).toEqual([]);
    expect(priceListChanges({ ...stored, unitPrice: '1750.50000' }, row)).toEqual(['unit price 1,750.50 → 1,800.00']);
    expect(priceListChanges({ ...stored, unitPrice: '12.34567', priceBreak: true, remarks: 'old' }, row)).toEqual(['unit price 12.34567 → 1,800.00', 'price break Yes → No', 'remarks']);
  });
});

// ───────────── importing another price list: New, Updated or already imported ─────────────

describe('importing another price list', () => {
  const details = { itemDescription: 'SAMPLE PAIL 18L', discount1: '0.00000', discount2: '0.00000', discount3: '0.00000', priceBreak: false, remarks: null };
  const item = { priceList: 'SAMPLE SRP', itemCode: 'ITEM-003-O', unit: 'PAIL' };
  const saved = [
    { id: 'a', ...item, effectiveFrom: '2023-09-01', unitPrice: '2900.00000', ...details },
    { id: 'b', ...item, effectiveFrom: '2026-04-01', unitPrice: '2950.00000', ...details },
  ];
  const row = (effectiveFrom: string, unitPrice: string, extra: object = {}) => ({ ...item, effectiveFrom, unitPrice, ...details, warnings: [], ...extra });

  it('a row identical to a saved one is already imported (skipped)', () => {
    expect(planPriceListRows([row('2026-04-01', '2950.00000')], saved)).toEqual([{ change: 'UNCHANGED' }]);
  });

  it('a new price for a saved item is Updated: added from its date, compared with the latest earlier price', () => {
    expect(planPriceListRows([row('2026-12-01', '3000.00000')], saved)).toEqual([
      { change: 'UPDATED', changeText: 'New price from 2026-12-01: 2,950.00 → 3,000.00 (was from 2026-04-01)' },
    ]);
  });

  it('a new effective date with the same price is still Updated, and says so', () => {
    expect(planPriceListRows([row('2026-12-01', '2950.00000')], saved)).toEqual([
      { change: 'UPDATED', changeText: 'New effective date 2026-12-01, same price 2,950.00 (saved from 2026-04-01)' },
    ]);
  });

  it('a corrected row (same date, different price or details) is Updated and replaces the saved row', () => {
    expect(planPriceListRows([row('2026-04-01', '2960.00000')], saved)).toEqual([
      { change: 'UPDATED', changeText: 'Corrects the saved price from 2026-04-01: unit price 2,950.00 → 2,960.00', replaceId: 'b' },
    ]);
    expect(planPriceListRows([row('2026-04-01', '2950.00000', { itemDescription: 'SAMPLE PAIL 18L NEW' })], saved)).toEqual([
      { change: 'UPDATED', changeText: 'Corrects the saved price from 2026-04-01: item description', replaceId: 'b' },
    ]);
  });

  it('an item not saved yet is New: another item, another U/M, another price list, every version of it', () => {
    const rows = [
      row('2026-01-01', '100.00000', { itemCode: 'FX-1' }),
      row('2026-06-01', '110.00000', { itemCode: 'FX-1' }),
      row('2026-04-01', '160.00000', { unit: 'BOX' }),
      row('2026-04-01', '2950.00000', { priceList: 'SAMPLE SRP 2' }),
    ];
    expect(planPriceListRows(rows, saved)).toEqual([{ change: 'NEW' }, { change: 'NEW' }, { change: 'NEW' }, { change: 'NEW' }]);
  });

  it('several new prices in one file are each compared with the one before, including a corrected one', () => {
    expect(planPriceListRows([row('2026-04-01', '2960.00000'), row('2026-12-01', '3000.00000'), row('2027-01-01', '3100.00000')], saved).map((p) => p.change === 'UPDATED' && p.changeText)).toEqual([
      'Corrects the saved price from 2026-04-01: unit price 2,950.00 → 2,960.00',
      'New price from 2026-12-01: 2,960.00 → 3,000.00 (was from 2026-04-01)',
      'New price from 2027-01-01: 3,000.00 → 3,100.00 (was from 2026-12-01)',
    ]);
  });

  it('a price dated before everything saved for the item is Updated as an earlier price', () => {
    expect(planPriceListRows([row('2022-01-01', '2500.00000')], saved)).toEqual([{ change: 'UPDATED', changeText: 'Adds an earlier price from 2022-01-01: 2,500.00' }]);
  });

  it('shows ERIC6 5-decimal prices in full', () => {
    expect(planPriceListRows([row('2026-12-01', '2950.12500')], saved)).toEqual([
      { change: 'UPDATED', changeText: 'New price from 2026-12-01: 2,950.00 → 2,950.125 (was from 2026-04-01)' },
    ]);
  });
});

// ───────────── reading .xlsx / .xlsm ─────────────

/**
 * Synthetic workbook laid out like an ERIC6 export: zip entries in ERIC6's order (workbook.xml before the
 * sheets, sharedStrings.xml last), the price sheet first and a hidden lookup sheet "0" after it.
 */
const eric6Like = () => readFileSync(join(__dirname, 'fixtures/eric6-price-list.xlsx'));

const eric6Rows = [
  [1, IDS],
  [2, LABELS],
  [3, ['SAMPLE SRP', 'ITEM-001-O', 'SAMPLE ENGINE OIL 12X1L', new Date(Date.UTC(2026, 7, 1)), 'BOX', 1800, 0, 0, 0, false, null]],
  [4, ['SAMPLE DEALER ', 'ITEM-002-O', 'SAMPLE BOTTLE 1L', new Date(Date.UTC(2026, 4, 6)), 'PC', 12.34567, 0, 0, 0, false, null]],
  [5, ['SAMPLE DEALER', 'ITEM-003-O', 'SAMPLE PAIL 18L', new Date(Date.UTC(2023, 8, 1)), 'PAIL', 2500.125, 0, 0, 0, false, null]],
];

type Row = (string | number | boolean | Date | null)[];
const DATA: Row[] = [IDS, LABELS, ['SAMPLE SRP', 'ITEM-001-O', 'SAMPLE BRAKE FLUID', new Date(Date.UTC(2026, 7, 1)), 'BOX', 12.34567, 0, 0, 0, false, null]];
const dataRows = DATA.map((r, i) => [i + 1, r]);

/** ExcelJS's streaming writer: zip entry order varies from run to run. */
async function writeStreamed(): Promise<Buffer> {
  const out = new PassThrough();
  const chunks: Buffer[] = [];
  out.on('data', (c: Buffer) => chunks.push(c));
  const wb = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: out, useSharedStrings: true, useStyles: true });
  const ws = wb.addWorksheet('Price List Item');
  for (const r of DATA) ws.addRow(r).commit();
  ws.commit();
  const hidden = wb.addWorksheet('0', { state: 'veryHidden' });
  hidden.addRow(['Code', 'Display']).commit();
  hidden.commit();
  await wb.commit();
  return Buffer.concat(chunks);
}

/** ExcelJS's in-memory writer (like /samples): workbook.xml comes after the sheets. */
async function writeInMemory(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Price List Item');
  for (const r of DATA) ws.addRow(r);
  wb.addWorksheet('0', { state: 'veryHidden' }).addRow(['Code', 'Display']);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe('reading workbooks', () => {
  it('reads the first sheet by default, by name or by number, with dates, numbers and booleans intact', async () => {
    expect(await readWorkbookRows(eric6Like(), undefined)).toEqual(eric6Rows);
    expect(await readWorkbookRows(eric6Like(), 'Price List Item')).toEqual(eric6Rows);
    expect(await readWorkbookRows(eric6Like(), 2)).toEqual([
      [1, ['Code', 'Display']],
      [2, ['1', 'SAMPLE SRP']],
    ]);
    expect(await readWorkbookRows(await writeInMemory(), 1)).toEqual(dataRows);
  });

  // ExcelJS's streaming reader sometimes stops early on small files (it does on this fixture), leaving text
  // cells unread. It must then refuse, so readWorkbookRows uses the in-memory reader, never return bad cells.
  it('streaming either returns exactly the right rows or refuses', async () => {
    for (const buf of [eric6Like(), await writeInMemory(), await writeStreamed()]) {
      const want = buf.equals(eric6Like()) ? eric6Rows : dataRows;
      const got = await streamWorkbookRows(buf, 1).catch((e: unknown) => e);
      // Refusals are our own checks or ExcelJS's "Cannot read properties of undefined (reading 'sheets')".
      if (!(got instanceof Error)) expect(got).toEqual(want);
    }
  });

  it('decodes the _xHHHH_ escapes Excel writes in text (ERIC6 has a tab in one item description)', () => {
    expect(decodeXmlEscapes('STICKER 1L_x0009_')).toBe('STICKER 1L	');
    expect(decodeXmlEscapes('A_x005F_x0009_B')).toBe('A_x0009_B');
    expect(decodeXmlEscapes('PLAIN_TEXT x0009')).toBe('PLAIN_TEXT x0009');
  });

  it('reads the right sheet whichever path is taken', async () => {
    for (let i = 0; i < 5; i++) {
      const buf = await writeStreamed();
      expect(await readWorkbookRows(buf, 1)).toEqual(dataRows);
      expect(await readWorkbookRows(buf, '0')).toEqual([[1, ['Code', 'Display']]]);
    }
  });

  it('says which sheet is missing', async () => {
    await expect(readWorkbookRows(eric6Like(), 'Prices')).rejects.toThrow('Worksheet Prices not found');
    await expect(readWorkbookRows(eric6Like(), 3)).rejects.toThrow('Worksheet 3 not found');
    await expect(readWorkbookRows(await writeInMemory(), 3)).rejects.toThrow('Worksheet 3 not found');
  });

  it('reads an ERIC6 price list end to end with its two header rows', async () => {
    const s = await readSheet(eric6Like(), 'Price List Item.xlsm', cfg);
    const rows = validateRows('PRICELIST', s, mapHeaders('PRICELIST', s.headers, cfg).index, cfg);
    expect(rows.map((r) => r.errors)).toEqual([[], [], []]);
    expect(rows.map((r) => stagePriceListRow(r.parsed!)).map((r) => [r.priceList, r.effectiveFrom, r.unit, r.unitPrice])).toEqual([
      ['SAMPLE SRP', '2026-08-01', 'BOX', '1800.00000'],
      ['SAMPLE DEALER', '2026-05-06', 'PC', '12.34567'],
      ['SAMPLE DEALER', '2023-09-01', 'PAIL', '2500.12500'],
    ]);
  });
});
