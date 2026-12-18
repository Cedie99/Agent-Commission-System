/**
 * Pure import helpers (no DB): read a sheet (streamed when the file allows), map headers via config,
 * validate price list rows with Zod, plan price list changes, detect duplicates. The deposit collection
 * report's rules live in packages/shared/src/collection-report.ts.
 */
import ExcelJS from 'exceljs';
import * as XLSX from 'xlsx';
import { Readable } from 'node:stream';
import { PdfTableBuilder, type PdfTable, type PdfTextItem } from './pdf-table';
import {
  D,
  FIELDS_BY_TYPE,
  SALES_ORDER_HEADERS,
  SALES_ORDER_OPTIONAL_HEADERS,
  formatDecimal,
  priceDecimals,
  priceListRowSchema,
  type ImportMappingConfig,
  type ImportRowError,
  type ImportType,
  type PriceListRow,
} from '@ocs/shared';

export interface Sheet {
  headers: string[];
  /** [excelRowNo, cells] */
  rows: [number, unknown[]][];
}

export const normalizeHeader = (s: unknown) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

/** CSV without type coercion (keeps leading zeros in codes). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const t = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i]!;
    if (quoted) {
      if (ch === '"' && t[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && t[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export function cellValue(v: ExcelJS.CellValue): unknown {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v;
  if (typeof v === 'object') {
    if ('result' in v) return (v as ExcelJS.CellFormulaValue).result ?? null;
    if ('richText' in v) return (v as ExcelJS.CellRichTextValue).richText.map((r) => r.text).join('');
    if ('text' in v) return (v as ExcelJS.CellHyperlinkValue).text;
    if ('error' in v) return null;
  }
  return v;
}

class SheetNotFound extends Error {}

/** Whole workbook in memory. Slow and memory-hungry on big files, but reads any .xlsx ExcelJS can open. */
async function loadWorkbookRows(buffer: Buffer, sheet: string | number | undefined): Promise<[number, unknown[]][]> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  const ws = typeof sheet === 'string' ? wb.getWorksheet(sheet) : wb.worksheets[(sheet ?? 1) - 1];
  if (!ws) throw new SheetNotFound(`Worksheet ${String(sheet ?? 1)} not found`);
  const matrix: [number, unknown[]][] = [];
  const width = ws.columnCount; // computed by scanning every row: read it once, not once per cell
  ws.eachRow({ includeEmpty: false }, (row, rowNo) => {
    const cells: unknown[] = [];
    for (let c = 1; c <= width; c++) cells.push(cellValue(row.getCell(c).value));
    matrix.push([rowNo, cells]);
  });
  return matrix;
}

class NotStreamable extends Error {}

/**
 * Excel writes some characters in text as _xHHHH_ (e.g. a tab is _x0009_, a literal "_x" is _x005F_x).
 * The in-memory reader decodes them; the streaming reader doesn't, so decode them here.
 */
export function decodeXmlEscapes(s: string): string {
  return s.includes('_x') ? s.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16))) : s;
}

/**
 * Streams the wanted sheet row by row (an ERIC6 price list of ~46,000 rows: ~2 s and <100 MB instead of
 * minutes and ~800 MB in memory). ERIC6 writes workbook.xml (the sheet names) before the sheets. When a file
 * puts it after them, as ExcelJS's own writers can, the sheet names aren't known yet while streaming, so this
 * throws NotStreamable and readWorkbookRows falls back to loadWorkbookRows.
 */
export async function streamWorkbookRows(buffer: Buffer, sheet: string | number | undefined): Promise<[number, unknown[]][]> {
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from(buffer), {
    sharedStrings: 'cache',
    styles: 'cache', // needed to tell dates from numbers
    hyperlinks: 'ignore',
    worksheets: 'emit',
    entries: 'ignore',
  });
  const state = reader as unknown as { model?: { sheets?: { name: string }[] }; workbookRels?: unknown[] };
  let found: { rowNo: number; values: unknown[] }[] | null = null;
  let namesKnown = true;
  // Sheets arrive in file order, not workbook order. Read every sheet to the end (skipped ones too) so the
  // reader finishes and removes its temp files.
  for await (const ws of reader) {
    const name = (ws as unknown as { name: string }).name;
    const sheets = state.model?.sheets;
    if (!sheets || !state.workbookRels || !sheets.some((s) => s.name === name)) namesKnown = false;
    const wanted = typeof sheet === 'string' ? sheet : sheets?.[(sheet ?? 1) - 1]?.name;
    if (found || !namesKnown || name !== wanted) {
      for await (const row of ws) void row; // drain
      continue;
    }
    found = [];
    for await (const row of ws) found.push({ rowNo: row.number, values: row.values as unknown[] });
  }
  if (!namesKnown) throw new NotStreamable('Sheet names come after the sheets in this file');
  if (!found) throw new SheetNotFound(`Worksheet ${String(sheet ?? 1)} not found`);
  const width = found.reduce((w, r) => (r.values.length - 1 > w ? r.values.length - 1 : w), 0);
  return found.map(({ rowNo, values }) => [
    rowNo,
    Array.from({ length: width }, (_, i) => {
      const v = values[i + 1] ?? null;
      // A text cell the reader couldn't look up (it stopped before sharedStrings.xml): don't trust this read.
      if (v !== null && typeof v === 'object' && 'sharedString' in v) throw new NotStreamable('Shared strings were not read');
      const out = cellValue(v as ExcelJS.CellValue);
      return typeof out === 'string' ? decodeXmlEscapes(out) : out;
    }),
  ]);
}

/** Streams when it can; otherwise, or when streaming finds no such sheet, the in-memory reader decides. */
export async function readWorkbookRows(buffer: Buffer, sheet: string | number | undefined): Promise<[number, unknown[]][]> {
  try {
    return await streamWorkbookRows(buffer, sheet);
  } catch {
    return loadWorkbookRows(buffer, sheet);
  }
}

export async function readSheet(buffer: Buffer, fileName: string, cfg: Pick<ImportMappingConfig, 'sheet' | 'headerRow'>): Promise<Sheet> {
  const headerRow = cfg.headerRow ?? 1;
  const matrix: [number, unknown[]][] = /\.csv$/i.test(fileName)
    ? parseCsv(buffer.toString('utf8')).map((r, i) => [i + 1, r])
    : /\.xls$/i.test(fileName)
      ? xlsSheetRows(buffer, cfg.sheet)
      : await readWorkbookRows(buffer, cfg.sheet);
  const header = matrix.find(([n]) => n === headerRow);
  if (!header) throw new Error(`Header row ${headerRow} not found`);
  const rows = matrix.filter(([n, cells]) => n > headerRow && cells.some((c) => c !== null && c !== undefined && String(c).trim() !== ''));
  return { headers: header[1].map((h) => String(h ?? '').trim()), rows };
}

export function mapHeaders(type: ImportType, headers: string[], cfg: ImportMappingConfig) {
  const norm = headers.map(normalizeHeader);
  const index: Record<string, number> = {};
  for (const [field, aliases] of Object.entries(cfg.columns)) {
    const i = norm.findIndex((h) => aliases.some((a) => normalizeHeader(a) === h));
    if (i >= 0) index[field] = i;
  }
  const missing = FIELDS_BY_TYPE[type].filter((f) => f.required && index[f.field] === undefined).map((f) => f.label);
  const used = new Set(Object.values(index));
  const unmapped = headers.filter((h, i) => h && !used.has(i));
  return { index, missing, unmapped };
}

export interface ValidatedRow<T> {
  rowNo: number;
  raw: Record<string, unknown>;
  parsed: T | null;
  errors: ImportRowError[];
}

export function validateRows(type: 'PRICELIST', sheet: Sheet, index: Record<string, number>, cfg: ImportMappingConfig): ValidatedRow<PriceListRow>[];
export function validateRows(type: ImportType, sheet: Sheet, index: Record<string, number>, cfg: ImportMappingConfig): ValidatedRow<PriceListRow>[] {
  if (type !== 'PRICELIST') throw new Error(`No mapped row validation for ${type} imports`);
  const schema = priceListRowSchema(cfg.trueValues);
  return sheet.rows.map(([rowNo, cells]) => {
    const raw: Record<string, unknown> = {};
    for (const [field, i] of Object.entries(index)) raw[field] = cells[i] ?? null;
    const r = schema.safeParse(raw);
    const rawForStore = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, v instanceof Date ? v.toISOString().slice(0, 10) : v]));
    if (r.success) return { rowNo, raw: rawForStore, parsed: r.data, errors: [] };
    return {
      rowNo,
      raw: rawForStore,
      parsed: null,
      errors: r.error.issues.map((i) => ({ rowNo, field: i.path.join('.') || undefined, message: i.message })),
    };
  });
}

// ───────────── duplicates ─────────────

export function priceListKey(r: { priceList: string | null; itemCode: string | null; unit: string | null; effectiveFrom: string | null }) {
  return `${r.priceList}#${r.itemCode}#${r.unit}#${r.effectiveFrom}`;
}

// ───────────── ERIC6 price list ─────────────

/** A validated price list row as staged for commit (blank discounts become 0). */
export interface StagedPriceListRow {
  priceList: string;
  itemCode: string;
  itemDescription: string | null;
  effectiveFrom: string;
  unit: string;
  unitPrice: string;
  discount1: string;
  discount2: string;
  discount3: string;
  priceBreak: boolean;
  remarks: string | null;
  warnings: string[];
  /** Set by planPriceListRows: NEW = item not saved yet; UPDATED = an item already saved gets a change. */
  change?: 'NEW' | 'UPDATED';
  /** For UPDATED rows: what changes, e.g. "New price from 2026-12-01: 2,884.50 → 2,900.00". */
  changeText?: string | null;
}

/** The stored values a re-import is compared with (decimals as strings). */
export type StoredPriceListRow = Pick<StagedPriceListRow, 'itemDescription' | 'unitPrice' | 'discount1' | 'discount2' | 'discount3' | 'priceBreak' | 'remarks'>;

/** A saved ErpPriceListItem row, as planPriceListRows needs it. */
export type SavedPriceListRow = StoredPriceListRow & Pick<StagedPriceListRow, 'priceList' | 'itemCode' | 'unit' | 'effectiveFrom'> & { id: string };

/** An item in a price list: price list + item + U/M, without the effective date. */
export function priceListItemKey(r: { priceList: string; itemCode: string; unit: string }) {
  return `${r.priceList}#${r.itemCode}#${r.unit}`;
}

export type PriceListPlan =
  | { change: 'UNCHANGED' }
  | { change: 'NEW' }
  | { change: 'UPDATED'; changeText: string; replaceId?: string /** set: overwrite that saved row; unset: add a new version */ };

const price = (v: string) => formatDecimal(v, priceDecimals(v));

/**
 * What importing each row does, compared with what is saved:
 *  - same price list + item + U/M + effective date with the same values → UNCHANGED (already imported, skipped)
 *  - same key with different values (ERIC6 corrected the row) → UPDATED, replaces that saved row
 *  - an item that is already saved, with a new effective date → UPDATED, added as a new version. Earlier
 *    versions stay, so invoices dated before the change keep the price they had.
 *  - an item not saved yet → NEW (every version of it in the file)
 * Rows must be valid and free of in-file duplicates. The "previous price" for a new version is the latest
 * earlier version, counting this file's own rows.
 */
export function planPriceListRows(rows: StagedPriceListRow[], saved: SavedPriceListRow[]): PriceListPlan[] {
  const savedByKey = new Map(saved.map((s) => [priceListKey(s), s]));
  const savedItems = new Set(saved.map(priceListItemKey));
  // Versions per item after this import: saved ones, overlaid by this file's rows (the file wins on the same date).
  const versions = new Map<string, Map<string, string>>();
  for (const v of [...saved, ...rows]) {
    const k = priceListItemKey(v);
    if (!versions.has(k)) versions.set(k, new Map());
    versions.get(k)!.set(v.effectiveFrom, v.unitPrice);
  }
  return rows.map((r) => {
    const same = savedByKey.get(priceListKey(r));
    if (same) {
      const changes = priceListChanges(same, r);
      return changes.length ? { change: 'UPDATED', changeText: `Corrects the saved price from ${r.effectiveFrom}: ${changes.join('; ')}`, replaceId: same.id } : { change: 'UNCHANGED' };
    }
    if (!savedItems.has(priceListItemKey(r))) return { change: 'NEW' };
    const earlier = [...versions.get(priceListItemKey(r))!.entries()].filter(([d]) => d < r.effectiveFrom).sort(([a], [b]) => (a < b ? 1 : -1))[0];
    if (!earlier) return { change: 'UPDATED', changeText: `Adds an earlier price from ${r.effectiveFrom}: ${price(r.unitPrice)}` };
    const [prevDate, prevPrice] = earlier;
    return {
      change: 'UPDATED',
      changeText: D(prevPrice).eq(D(r.unitPrice))
        ? `New effective date ${r.effectiveFrom}, same price ${price(r.unitPrice)} (saved from ${prevDate})`
        : `New price from ${r.effectiveFrom}: ${price(prevPrice)} → ${price(r.unitPrice)} (was from ${prevDate})`,
    };
  });
}

export function stagePriceListRow(r: PriceListRow): StagedPriceListRow {
  const warnings: string[] = [];
  if (!D(r.unitPrice!).gt(0)) warnings.push('Unit price is 0');
  return {
    priceList: r.priceList!,
    itemCode: r.itemCode!,
    itemDescription: r.itemDescription,
    effectiveFrom: r.effectiveFrom!,
    unit: r.unit!,
    unitPrice: r.unitPrice!,
    discount1: r.discount1 ?? '0',
    discount2: r.discount2 ?? '0',
    discount3: r.discount3 ?? '0',
    priceBreak: r.priceBreak,
    remarks: r.remarks,
    warnings,
  };
}

/**
 * What a re-imported row changes on the stored one (same price list + item + U/M + effective date).
 * Empty = identical, so the row is a duplicate and skipped.
 */
export function priceListChanges(stored: StoredPriceListRow, row: StagedPriceListRow): string[] {
  const out: string[] = [];
  const num = (label: string, a: string, b: string) => {
    if (!D(a).eq(D(b))) out.push(`${label} ${formatDecimal(a, priceDecimals(a))} → ${formatDecimal(b, priceDecimals(b))}`);
  };
  num('unit price', stored.unitPrice, row.unitPrice);
  num('discount 1', stored.discount1, row.discount1);
  num('discount 2', stored.discount2, row.discount2);
  num('discount 3', stored.discount3, row.discount3);
  if (stored.priceBreak !== row.priceBreak) out.push(`price break ${stored.priceBreak ? 'Yes' : 'No'} → ${row.priceBreak ? 'Yes' : 'No'}`);
  if ((stored.itemDescription ?? '') !== (row.itemDescription ?? '')) out.push('item description');
  if ((stored.remarks ?? '') !== (row.remarks ?? '')) out.push('remarks');
  return out;
}

/** Returns the set of row numbers that repeat an earlier row's key within the same file. */
export function duplicatesWithinFile<T>(rows: { rowNo: number; parsed: T | null }[], key: (p: T) => string): Map<number, number> {
  const first = new Map<string, number>();
  const dup = new Map<number, number>();
  for (const r of rows) {
    if (!r.parsed) continue;
    const k = key(r.parsed);
    const f = first.get(k);
    if (f !== undefined) dup.set(r.rowNo, f);
    else first.set(k, r.rowNo);
  }
  return dup;
}

// ───────────── ERIC6 deposit collection report ─────────────

/** The raw ERIC6 report's sheet name. A workbook that has it (e.g. Finance's own workbook) is read from that sheet, any other from its first sheet. */
export const RAW_SHEET_NAME = 'Page 1';

/** The deposit collection report: header row 1 of "Page 1" (or the first sheet / the CSV), streamed when the file allows; a .xls through SheetJS. */
export async function readRawReportSheet(buffer: Buffer, fileName: string): Promise<Sheet & { sheetName: string }> {
  if (/\.csv$/i.test(fileName)) return { ...(await readSheet(buffer, fileName, { headerRow: 1 })), sheetName: '' };
  try {
    return { ...(await readSheet(buffer, fileName, { sheet: RAW_SHEET_NAME, headerRow: 1 })), sheetName: RAW_SHEET_NAME };
  } catch (e) {
    if (!(e instanceof SheetNotFound)) throw e;
    return { ...(await readSheet(buffer, fileName, { sheet: 1, headerRow: 1 })), sheetName: 'the first sheet' };
  }
}

// ───────────── legacy .xls (ERIC6's own export format) ─────────────

/** One sheet of a .xls: its name and rows ([row number, cells from column A]). */
export interface XlsSheet {
  name: string;
  rows: [number, unknown[]][];
}

/** A cell's value as the ExcelJS readers give it: text, number, boolean, a Date (UTC midnight-based) for a date cell, else null. */
function xlsCell(c: XLSX.CellObject | undefined, date1904: boolean): unknown {
  if (!c || c.t === 'e' || c.t === 'z' || c.v === undefined || c.v === null) return null;
  if (c.t === 'n' && typeof c.v === 'number' && c.z !== undefined && XLSX.SSF.is_date(c.z)) {
    // Excel serial days as calendar days, never through the local time zone (UTC+8 would turn 06/01 into 05/31).
    return new Date(Date.UTC(date1904 ? 1904 : 1899, date1904 ? 0 : 11, date1904 ? 1 : 30) + c.v * 86_400_000);
  }
  return c.v;
}

/**
 * Every sheet of a legacy .xls (BIFF), read with SheetJS (ExcelJS can't read .xls). A .xls holds at most 65,536 rows a
 * sheet, so ERIC6 splits a long report into "Page 1 part1", "Page 1 part2"…: those are joined into one sheet named
 * "Page 1", rows numbered on across the parts, with a part's repeat of the first part's header rows dropped.
 * Empty rows are left out.
 */
export function readXlsSheets(buffer: Buffer): XlsSheet[] {
  const wb = XLSX.read(buffer, { type: 'buffer', dense: true, cellNF: true, cellDates: false });
  const date1904 = !!wb.Workbook?.WBProps?.date1904;
  const parts = new Map<string, { part: number; name: string }[]>();
  const order: string[] = [];
  for (const name of wb.SheetNames) {
    const m = /^(.*\S)\s+part\s*(\d+)$/i.exec(name.trim());
    const base = m ? m[1]! : name;
    if (!parts.has(base)) {
      parts.set(base, []);
      order.push(base);
    }
    parts.get(base)!.push({ part: m ? Number(m[2]) : 0, name });
  }
  return order.map((base) => {
    const rows: [number, unknown[]][] = [];
    let offset = 0;
    const head: string[] = [];
    const key = (cells: unknown[]) => cells.map((c) => (c === null || c === undefined ? '' : String(c).trim())).join('\u0001');
    parts.get(base)!.sort((a, b) => a.part - b.part).forEach(({ name }, i) => {
      const data = (wb.Sheets[name]?.['!data'] ?? []) as (XLSX.CellObject[] | undefined)[];
      for (let r = 0; r < data.length; r++) {
        const cells = Array.from(data[r] ?? [], (c) => xlsCell(c, date1904));
        if (cells.every((c) => c === null || String(c).trim() === '')) continue;
        if (i === 0 && head.length < 3) head.push(key(cells));
        else if (i > 0 && head.includes(key(cells))) continue; // a later part repeating the header
        rows.push([offset + r + 1, cells]);
      }
      offset += data.length;
    });
    return { name: base, rows };
  });
}

/** One sheet of a .xls, by name (ignoring case; a split "name part1…" sheet counts as one) or 1-based position. */
function xlsSheetRows(buffer: Buffer, sheet: string | number | undefined): [number, unknown[]][] {
  const sheets = readXlsSheets(buffer);
  const hit = typeof sheet === 'string' ? sheets.find((s) => s.name.trim().toLowerCase() === sheet.trim().toLowerCase()) : sheets[(sheet ?? 1) - 1];
  if (!hit) throw new SheetNotFound(`Worksheet ${String(sheet ?? 1)} not found`);
  return hit.rows;
}

// ───────────── ERIC6 sales register by invoice (CU010) ─────────────

/**
 * The Sales Register (CU010) as a header row and data rows: "Page 1" (its parts joined, see readXlsSheets) or the first
 * sheet, header row 1. ERIC6 exports it as a legacy .xls; .xlsx and .csv copies are read too, and the report printed
 * to PDF (ERIC6's own PDF export, with text: not a scan). A PDF's rows also say which page they are on.
 */
export async function readSalesRegister(buffer: Buffer, fileName: string): Promise<Sheet & { pageOfRow?: Map<number, number> }> {
  if (/\.pdf$/i.test(fileName)) {
    const wanted = new Set([...SALES_ORDER_HEADERS, ...SALES_ORDER_OPTIONAL_HEADERS].map(normalizeHeader));
    const t = await readPdfTable(
      buffer,
      (texts) => {
        const h = new Set(texts.map(normalizeHeader));
        return h.has('documentno') && h.has('sonumber');
      },
      (name) => wanted.has(normalizeHeader(name)),
    );
    return { headers: t.headers, rows: t.rows, pageOfRow: t.pageOfRow };
  }
  const sheet = /\.csv$/i.test(fileName) ? await readSheet(buffer, fileName, { headerRow: 1 }) : await readRawReportSheet(buffer, fileName);
  return { headers: sheet.headers, rows: sheet.rows };
}

// ───────────── PDF reports ─────────────

/**
 * A report printed to PDF as a table (see pdf-table.ts), read page by page with pdf.js. Only the text is read: no
 * script, font loading or network (the file is untrusted). A PDF with no text (a scan) gives no header.
 */
export async function readPdfTable(buffer: Buffer, isHeader: (texts: readonly string[]) => boolean, keep?: (name: string) => boolean): Promise<PdfTable> {
  // pdf.js is an ES module; this app is CommonJS, so this import() becomes require(), which loads an ES module on
  // Node 20.19+ / 22.12+ (root package.json engines).
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(buffer),
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    stopAtErrors: true,
    verbosity: 0,
  }).promise;
  try {
    const table = new PdfTableBuilder(isHeader, keep);
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const items: PdfTextItem[] = [];
      for (const it of content.items) {
        if ('str' in it && it.str.trim()) items.push({ str: it.str, x: it.transform[4], y: it.transform[5], width: it.width, height: it.height });
      }
      table.addPage(items, p);
      page.cleanup();
    }
    return table.result();
  } finally {
    await doc.destroy();
  }
}
