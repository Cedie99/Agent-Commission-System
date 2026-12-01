/**
 * Pure import helpers (no DB): read a sheet, map headers via config, validate rows with Zod,
 * resolve references from pre-loaded lookup maps, detect duplicates.
 */
import ExcelJS from 'exceljs';
import { Readable } from 'node:stream';
import {
  collectionImportRowSchema,
  D,
  deriveLiters,
  FIELDS_BY_TYPE,
  formatDecimal,
  priceDecimals,
  priceListRowSchema,
  salesRowSchema,
  splitSalesman,
  type CollectionImportRow,
  type Decimal,
  type ImportMappingConfig,
  type ImportRowError,
  type ImportType,
  type PriceListRow,
  type SalesRow,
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

function cellValue(v: ExcelJS.CellValue): unknown {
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
  const matrix: [number, unknown[]][] = /\.csv$/i.test(fileName) ? parseCsv(buffer.toString('utf8')).map((r, i) => [i + 1, r]) : await readWorkbookRows(buffer, cfg.sheet);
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

export function validateRows(type: 'SALES', sheet: Sheet, index: Record<string, number>, cfg: ImportMappingConfig): ValidatedRow<SalesRow>[];
export function validateRows(type: 'COLLECTIONS', sheet: Sheet, index: Record<string, number>, cfg: ImportMappingConfig): ValidatedRow<CollectionImportRow>[];
export function validateRows(type: 'PRICELIST', sheet: Sheet, index: Record<string, number>, cfg: ImportMappingConfig): ValidatedRow<PriceListRow>[];
export function validateRows(type: ImportType, sheet: Sheet, index: Record<string, number>, cfg: ImportMappingConfig): ValidatedRow<SalesRow | CollectionImportRow | PriceListRow>[] {
  const schema = type === 'SALES' ? salesRowSchema(cfg.trueValues) : type === 'COLLECTIONS' ? collectionImportRowSchema(cfg.trueValues) : priceListRowSchema(cfg.trueValues);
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

// ───────────── reference resolution ─────────────

type CustomerRef = { id: string; code: string; channel: string; accountType: string; asId: string | null; ssId: string | null; smId: string | null };
export interface SalesRefs {
  customers: Map<string, CustomerRef>;
  /** Normalized (trimmed, lowercased) customer name → ref, or 'AMBIGUOUS' if more than one customer shares the name. */
  customersByName: Map<string, CustomerRef | 'AMBIGUOUS'>;
  products: Map<string, { id: string; litersPerUnit: string }>;
  people: Map<string, string>; // code → id
  /** Normalized Person.fullName or alias → person id, or 'AMBIGUOUS' if more than one Person shares it. */
  peopleByName: Map<string, string | 'AMBIGUOUS'>;
  /** (productId, invoiceDate) → SRP or null */
  srp: (productId: string, invoiceDate: string) => string | null;
}

export const normalizeCustomerName = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

/** Fills in missing Line No values in file order, per invoice, without colliding with any explicit ones. */
export function assignMissingLineNos<T extends { lineNo: number | null; invoiceNo: string | null }>(rows: { rowNo: number; parsed: T | null }[]): void {
  const used = new Map<string, Set<number>>();
  for (const { parsed } of rows) {
    if (parsed?.invoiceNo && parsed.lineNo !== null) {
      (used.get(parsed.invoiceNo) ?? used.set(parsed.invoiceNo, new Set()).get(parsed.invoiceNo)!).add(parsed.lineNo);
    }
  }
  const next = new Map<string, number>();
  for (const { parsed } of rows) {
    if (!parsed?.invoiceNo || parsed.lineNo !== null) continue;
    const taken = used.get(parsed.invoiceNo) ?? used.set(parsed.invoiceNo, new Set()).get(parsed.invoiceNo)!;
    let seq = next.get(parsed.invoiceNo) ?? 1;
    while (taken.has(seq)) seq++;
    taken.add(seq);
    next.set(parsed.invoiceNo, seq + 1);
    (parsed as { lineNo: number }).lineNo = seq;
  }
}

export interface ResolvedSalesLine {
  invoiceNo: string;
  lineNo: number;
  invoiceDate: string;
  customerId: string;
  customerCode: string;
  productId: string;
  productCode: string;
  channel: string;
  accountType: string;
  statedTermDays: number | null;
  qty: string;
  liters: string;
  litersSource: 'FILE' | 'PRODUCT' | 'PACKAGING';
  unitPrice: string;
  pricelistPrice: string | null;
  pricelistSource: 'FILE' | 'PRICELIST' | 'NONE';
  approvedStandardDiscount: boolean;
  invoiceTotal: string | null;
  asId: string | null;
  ssId: string | null;
  smId: string | null;
  /** OR / CR No. and OR / CR Date, when mapped — used to derive this invoice's Collection at commit time. */
  reference: string | null;
  collectionDate: string | null;
  warnings: string[];
}

export function resolveSalesRow(r: SalesRow, rowNo: number, refs: SalesRefs): { line?: ResolvedSalesLine; errors: ImportRowError[] } {
  const errors: ImportRowError[] = [];
  let cust: CustomerRef | undefined;
  if (r.customerCode) {
    cust = refs.customers.get(r.customerCode);
    if (!cust) errors.push({ rowNo, field: 'customerCode', message: `Unknown customer code "${r.customerCode}"` });
  } else if (r.customerName) {
    const byName = refs.customersByName.get(normalizeCustomerName(r.customerName));
    if (!byName) errors.push({ rowNo, field: 'customerName', message: `No customer named "${r.customerName}"` });
    else if (byName === 'AMBIGUOUS') errors.push({ rowNo, field: 'customerName', message: `Multiple customers are named "${r.customerName}" — map Customer Code instead` });
    else cust = byName;
  }
  const prod = refs.products.get(r.productCode!);
  if (!prod) errors.push({ rowNo, field: 'productCode', message: `Unknown product code "${r.productCode}"` });
  const person = (code: string | null, field: string) => {
    if (!code) return undefined;
    const id = refs.people.get(code);
    if (!id) errors.push({ rowNo, field, message: `Unknown person code "${code}"` });
    return id ?? null;
  };
  const asOverride = person(r.asCode, 'asCode');
  const ssOverride = person(r.ssCode, 'ssCode');
  const smOverride = person(r.smCode, 'smCode');
  if (errors.length || !cust || !prod) return { errors };

  const warnings: string[] = [];
  const liters = r.liters ?? D(r.qty!).times(D(prod.litersPerUnit)).toFixed(4);
  let pricelistPrice = r.pricelistPrice;
  let pricelistSource: ResolvedSalesLine['pricelistSource'] = 'FILE';
  if (pricelistPrice === null) {
    pricelistPrice = refs.srp(prod.id, r.invoiceDate!);
    pricelistSource = pricelistPrice === null ? 'NONE' : 'PRICELIST';
    if (pricelistPrice === null) warnings.push('No pricelist price found for the invoice date (will be an exception unless the channel is RM)');
  }
  if (D(r.qty!).isNegative()) warnings.push('Negative quantity (return/credit memo) — will be held as an exception');
  return {
    errors: [],
    line: {
      invoiceNo: r.invoiceNo!,
      lineNo: r.lineNo!,
      invoiceDate: r.invoiceDate!,
      customerId: cust.id,
      customerCode: cust.code,
      productId: prod.id,
      productCode: r.productCode!,
      channel: r.channel ?? cust.channel,
      accountType: cust.accountType,
      statedTermDays: r.statedTermDays,
      qty: r.qty!,
      liters,
      litersSource: r.liters ? 'FILE' : 'PRODUCT',
      unitPrice: r.unitPrice!,
      pricelistPrice,
      pricelistSource,
      approvedStandardDiscount: r.approvedStandardDiscount,
      invoiceTotal: r.invoiceTotal,
      asId: asOverride !== undefined ? asOverride : cust.asId,
      ssId: ssOverride !== undefined ? ssOverride : cust.ssId,
      smId: smOverride !== undefined ? smOverride : cust.smId,
      reference: null,
      collectionDate: null,
      warnings,
    },
  };
}

/**
 * Resolves a unified Collection-import row: same customer/product/pricelist resolution as
 * resolveSalesRow, plus packaging-derived liters (Item Description → PACKAGING_MULTIPLIERS) and
 * AS/SS/SM resolved from the split Salesman column when no explicit code is mapped. An explicit
 * AS/SS/SM Code column still wins; an unmatched Salesman segment (e.g. "In House") is treated as
 * not provided and falls through to the Customer master, same as an absent Code column.
 */
export function resolveCollectionImportRow(r: CollectionImportRow, rowNo: number, refs: SalesRefs): { line?: ResolvedSalesLine; errors: ImportRowError[] } {
  const errors: ImportRowError[] = [];
  let cust: CustomerRef | undefined;
  if (r.customerCode) {
    cust = refs.customers.get(r.customerCode);
    if (!cust) errors.push({ rowNo, field: 'customerCode', message: `Unknown customer code "${r.customerCode}"` });
  } else if (r.customerName) {
    const byName = refs.customersByName.get(normalizeCustomerName(r.customerName));
    if (!byName) errors.push({ rowNo, field: 'customerName', message: `No customer named "${r.customerName}"` });
    else if (byName === 'AMBIGUOUS') errors.push({ rowNo, field: 'customerName', message: `Multiple customers are named "${r.customerName}" — map Customer Code instead` });
    else cust = byName;
  }
  const prod = refs.products.get(r.productCode!);
  if (!prod) errors.push({ rowNo, field: 'productCode', message: `Unknown product code "${r.productCode}"` });

  const personByCode = (code: string | null, field: string) => {
    if (!code) return undefined;
    const id = refs.people.get(code);
    if (!id) errors.push({ rowNo, field, message: `Unknown person code "${code}"` });
    return id ?? null;
  };
  const personByName = (name: string | null, field: string) => {
    if (!name) return undefined;
    const match = refs.peopleByName.get(normalizeCustomerName(name));
    if (match === 'AMBIGUOUS') {
      errors.push({ rowNo, field, message: `Multiple people match Salesman name "${name}" — map AS/SS/SM Code instead` });
      return undefined;
    }
    return match; // undefined (unmatched, e.g. "In House") falls through to the Customer master
  };
  const { as: asName, ss: ssName, sm: smName } = splitSalesman(r.salesman);
  const asOverride = personByCode(r.asCode, 'asCode') ?? personByName(asName, 'salesman');
  const ssOverride = personByCode(r.ssCode, 'ssCode') ?? personByName(ssName, 'salesman');
  const smOverride = personByCode(r.smCode, 'smCode') ?? personByName(smName, 'salesman');
  if (errors.length || !cust || !prod) return { errors };

  const warnings: string[] = [];
  let liters = r.liters;
  let litersSource: ResolvedSalesLine['litersSource'] = 'FILE';
  if (liters === null) {
    liters = deriveLiters(r.itemDescription!, r.qty!);
    litersSource = 'PACKAGING';
    if (liters === null) {
      errors.push({ rowNo, field: 'itemDescription', message: `Could not determine packaging/volume from Item Description "${r.itemDescription}"` });
      return { errors };
    }
  }
  let pricelistPrice = r.pricelistPrice;
  let pricelistSource: ResolvedSalesLine['pricelistSource'] = 'FILE';
  if (pricelistPrice === null) {
    pricelistPrice = refs.srp(prod.id, r.invoiceDate!);
    pricelistSource = pricelistPrice === null ? 'NONE' : 'PRICELIST';
    if (pricelistPrice === null) warnings.push('No pricelist price found for the invoice date (will be an exception unless the channel is RM)');
  }
  if (D(r.qty!).isNegative()) warnings.push('Negative quantity (return/credit memo) — will be held as an exception');
  return {
    errors: [],
    line: {
      invoiceNo: r.invoiceNo!,
      lineNo: r.lineNo!,
      invoiceDate: r.invoiceDate!,
      customerId: cust.id,
      customerCode: cust.code,
      productId: prod.id,
      productCode: r.productCode!,
      channel: r.channel ?? cust.channel,
      accountType: cust.accountType,
      statedTermDays: r.statedTermDays,
      qty: r.qty!,
      liters,
      litersSource,
      unitPrice: r.unitPrice!,
      pricelistPrice,
      pricelistSource,
      approvedStandardDiscount: r.approvedStandardDiscount,
      invoiceTotal: r.invoiceTotal,
      asId: asOverride !== undefined ? asOverride : cust.asId,
      ssId: ssOverride !== undefined ? ssOverride : cust.ssId,
      smId: smOverride !== undefined ? smOverride : cust.smId,
      reference: r.reference,
      collectionDate: r.collectionDate,
      warnings,
    },
  };
}

/**
 * Groups resolved Collection-import lines by invoice: one derived Collection per invoice that has
 * both a reference (OR / CR No.) and a collectionDate (OR / CR Date) present, amount = sum of
 * qty × unitPrice over that invoice's lines in this batch. First-seen reference/date wins if a
 * file inconsistently repeats different values for the same invoice (flagged as a warning, not an
 * error). checkNo is always '' — this source has no check number. clearedDate and paymentDate are
 * both set to collectionDate: the source has one date, not two separate ones.
 */
export function groupCollectionsByInvoice(
  lines: Pick<ResolvedSalesLine, 'invoiceNo' | 'qty' | 'unitPrice' | 'reference' | 'collectionDate'>[],
): { invoiceNo: string; reference: string; checkNo: string; amount: string; clearedDate: string; paymentDate: string; warning?: string }[] {
  const byInvoice = new Map<string, { reference: string; collectionDate: string; amount: Decimal; warning?: string }>();
  for (const l of lines) {
    if (!l.reference || !l.collectionDate) continue;
    const amount = D(l.qty).times(D(l.unitPrice));
    const existing = byInvoice.get(l.invoiceNo);
    if (!existing) {
      byInvoice.set(l.invoiceNo, { reference: l.reference, collectionDate: l.collectionDate, amount });
      continue;
    }
    existing.amount = existing.amount.plus(amount);
    if (existing.reference !== l.reference || existing.collectionDate !== l.collectionDate) {
      existing.warning = `Invoice ${l.invoiceNo} has inconsistent OR/CR No. or Date across its lines — used the first seen (${existing.reference}, ${existing.collectionDate})`;
    }
  }
  return [...byInvoice.entries()].map(([invoiceNo, v]) => ({
    invoiceNo,
    reference: v.reference,
    checkNo: '',
    amount: v.amount.toFixed(4),
    clearedDate: v.collectionDate,
    paymentDate: v.collectionDate,
    ...(v.warning ? { warning: v.warning } : {}),
  }));
}

// ───────────── duplicates ─────────────

export function salesKey(r: { invoiceNo: string | null; lineNo: number | null }) {
  return `${r.invoiceNo}#${r.lineNo}`;
}
export function collectionKey(r: { invoiceNo: string | null; reference: string | null; checkNo: string | null }) {
  return `${r.invoiceNo}#${r.reference}#${r.checkNo ?? ''}`;
}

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
