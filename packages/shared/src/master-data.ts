/**
 * Finance's commission master data, read from their commission workbook (or any workbook holding the same
 * sheets): `Customer List` (customers, and the AGENTS / NAME / STATUS list beside it = people), `Pricelist`,
 * `TPF Listing` and `Special Comm Listing`. Pure: rows in, records + issues out.
 *
 * Matching follows the workbook's own lookups: customers by name (Excel MATCH: case-insensitive; here also
 * ignoring extra spaces), products / TPF / SC by code. When a key is listed twice, the FIRST row wins, as it
 * does in Excel's VLOOKUP / MATCH; later rows are reported as duplicates and not imported.
 */
import {
  CHANNELS,
  COMMISSION_TYPES,
  PERSON_STATUSES,
  ROLE_CODES,
  SALES_STRUCTURES,
  type Channel,
  type CommissionType,
  type PersonStatus,
  type RoleCode,
  type SalesStructure,
  type TpType,
} from './enums';
import { litersPerPackage, type CommissionRules } from './commission-rules';
import { D } from './money';
import { cellToIsoDate } from './zod';

/** One sheet row: index 0 = column A. */
export type Cells = readonly unknown[];
export type SheetRows = readonly (readonly [number, Cells])[];

export const MASTER_LISTS = ['customers', 'people', 'pricelist', 'tpf', 'sc', 'salesmen'] as const;
export type MasterList = (typeof MASTER_LISTS)[number];
export const MASTER_LIST_LABELS: Record<MasterList, string> = {
  customers: 'Customers',
  people: 'People',
  pricelist: 'Pricelist',
  tpf: 'TP agreements (TPF)',
  sc: 'Special commissions (SC)',
  salesmen: 'Salesman teams (ERIC6)',
};
/** The workbook sheet each list is read from. People are the AGENTS list beside the Customer List. */
export const MASTER_SHEETS: Record<MasterList, string> = {
  customers: 'Customer List',
  people: 'Customer List',
  pricelist: 'Pricelist',
  tpf: 'TPF Listing',
  sc: 'Special Comm Listing',
  salesmen: 'Employee Master',
};

/** Customer names are keys: trimmed, upper case, single spaces (Excel's MATCH ignores case). */
export const nameKey = (s: unknown) => cellText(s).trim().toUpperCase().replace(/\s+/g, ' ');
/** Finance's agent nicknames ("MIKE", "LANZ E.", "IH" = in-house): trimmed, upper case, single spaces. */
export const agentCode = nameKey;
/** "IH" in an AS / SS / SM column: in-house, nobody is paid. */
export const IN_HOUSE_CODE = 'IH';

/** Cell → text as Excel shows it for codes and names (numbers without ".0", dates as YYYY-MM-DD). */
export function cellText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? '' : v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if ('result' in o) return cellText(o.result);
    if ('richText' in o && Array.isArray(o.richText)) return (o.richText as { text: string }[]).map((r) => r.text).join('');
    if ('text' in o) return cellText(o.text);
    return '';
  }
  return String(v);
}
const opt = (v: unknown) => cellText(v).trim() || null;
const normHeader = (v: unknown) => cellText(v).toUpperCase().replace(/[^A-Z0-9]/g, '');

export interface ParsedRow<T> {
  /** Row number in the sheet. */
  sheetRow: number;
  /** The record's key (customer name key, person code, product code, TPF no., SC code). */
  key: string;
  record: T;
  /** Problems with this row. The row is still imported unless `duplicateOf` is set. */
  issues: string[];
  /** Sheet row of the first row with the same key: this one is not imported. */
  duplicateOf: number | null;
}

export interface ParsedSheet<T> {
  /** false: the sheet (or its header row) wasn't in the file. */
  found: boolean;
  headerRow: number | null;
  rows: ParsedRow<T>[];
}

interface Header {
  rowNo: number;
  /** Column index of a header, matched on letters and digits only: exact first, then prefix ("TP AMOUNT (PXXX/L)"). */
  col: (name: string) => number;
}

/** The first row (within the first 40) holding every required header. */
export function findHeader(rows: SheetRows, required: readonly string[]): Header | null {
  for (const [rowNo, cells] of rows.slice(0, 40)) {
    const heads = Array.from(cells, normHeader); // Array.from fills the gaps of a sparse row
    const col = (name: string) => {
      const n = normHeader(name);
      const exact = heads.indexOf(n);
      return exact >= 0 ? exact : heads.findIndex((h) => h !== '' && h.startsWith(n));
    };
    if (required.every((r) => col(r) >= 0)) return { rowNo, col };
  }
  return null;
}

/** Marks every row after the first with the same key as a duplicate. */
function markDuplicates<T>(rows: ParsedRow<T>[]): ParsedRow<T>[] {
  const first = new Map<string, number>();
  for (const r of rows) {
    const seen = first.get(r.key);
    if (seen === undefined) first.set(r.key, r.sheetRow);
    else r.duplicateOf = seen;
  }
  return rows;
}

const at = (cells: Cells, i: number) => (i >= 0 ? cells[i] : null);

/** Decimal string from a cell, or null when empty; a non-number becomes an issue. */
function decimalCell(v: unknown, label: string, issues: string[], dp = 4): string | null {
  try {
    const d = D.fromExcel(v, dp);
    return d === null ? null : d.toFixed();
  } catch {
    issues.push(`${label}: "${cellText(v)}" is not a number`);
    return null;
  }
}

// ───────────── Customer List ─────────────

export interface CustomerRecord {
  /** NO# (e.g. CS1811). Not unique in Finance's list, so not a key. */
  customerNo: string | null;
  /** As written in the list. */
  name: string;
  sinceYear: number | null;
  channel: Channel | null;
  /** Agent codes as Finance writes them (upper case); "IH" = in-house. */
  asCode: string;
  ssCode: string;
  smCode: string;
  structure: SalesStructure | null;
  commissionType: CommissionType | null;
  withTp: boolean;
  /** ERIC6 Customer Master rows only (erp-masters.ts): its Active, Salesman team code, and where the record came from. */
  active?: boolean;
  salesmanCode?: string | null;
  source?: 'ERIC6';
}

export interface PersonRecord {
  code: string;
  fullName: string;
  status: PersonStatus;
  /** null when the list leaves it blank. */
  role: RoleCode | null;
}

export function parseChannel(v: unknown): Channel | null {
  const s = nameKey(v);
  return (CHANNELS as readonly string[]).includes(s) ? (s as Channel) : null;
}
/** "ih-SS-SM", "IH - SS - SM" → IH_SS_SM. */
export function parseSalesStructure(v: unknown): SalesStructure | null {
  const s = nameKey(v).replace(/\s+/g, '').replace(/-/g, '_');
  return (SALES_STRUCTURES as readonly string[]).includes(s) ? (s as SalesStructure) : null;
}

export function parseCustomerList(rows: SheetRows): { customers: ParsedSheet<CustomerRecord>; people: ParsedSheet<PersonRecord> } {
  const h = findHeader(rows, ['CUSTOMER', 'CHANNEL', 'SALES STRUCTURE']);
  if (!h) return { customers: { found: false, headerRow: null, rows: [] }, people: { found: false, headerRow: null, rows: [] } };
  const c = {
    no: h.col('NO'),
    name: h.col('CUSTOMER'),
    year: h.col('YEAR'),
    channel: h.col('CHANNEL'),
    as: h.col('AS'),
    ss: h.col('SS'),
    sm: h.col('SM'),
    structure: h.col('SALES STRUCTURE'),
    commType: h.col('COMM TYPE'),
    withTp: h.col('WITH TP'),
    agent: h.col('AGENTS'),
    fullName: h.col('NAME'),
    status: h.col('STATUS'),
  };
  // The role column beside STATUS has no header in Finance's sheet.
  const roleCol = c.status >= 0 ? c.status + 1 : -1;
  const customers: ParsedRow<CustomerRecord>[] = [];
  const people: ParsedRow<PersonRecord>[] = [];
  for (const [sheetRow, cells] of rows) {
    if (sheetRow <= h.rowNo) continue;
    const name = cellText(at(cells, c.name)).trim();
    if (name) {
      const issues: string[] = [];
      const rawChannel = opt(at(cells, c.channel));
      const channel = parseChannel(rawChannel);
      if (!channel) issues.push(rawChannel ? `Channel "${rawChannel}" is not one of ${CHANNELS.join(', ')}` : 'No channel');
      const rawStructure = opt(at(cells, c.structure));
      const structure = parseSalesStructure(rawStructure);
      if (!structure) issues.push(rawStructure ? `Sales structure "${rawStructure}" is not one of the six structures` : 'No sales structure');
      const rawType = nameKey(at(cells, c.commType));
      const commissionType = (COMMISSION_TYPES as readonly string[]).includes(rawType) ? (rawType as CommissionType) : null;
      if (!commissionType) issues.push(rawType ? `Comm type "${rawType}" is not STANDARD or SPECIAL` : 'No comm type');
      const year = Number.parseInt(cellText(at(cells, c.year)), 10);
      const codes = { asCode: agentCode(at(cells, c.as)), ssCode: agentCode(at(cells, c.ss)), smCode: agentCode(at(cells, c.sm)) };
      for (const [k, label] of [['asCode', 'AS'], ['ssCode', 'SS'], ['smCode', 'SM']] as const) if (!codes[k]) issues.push(`No ${label}`);
      customers.push({
        sheetRow,
        key: nameKey(name),
        issues,
        duplicateOf: null,
        record: {
          customerNo: opt(at(cells, c.no)),
          name,
          sinceYear: Number.isInteger(year) && year >= 1900 && year <= 2100 ? year : null,
          channel,
          ...codes,
          structure,
          commissionType,
          withTp: ['YES', 'Y', 'TP'].includes(nameKey(at(cells, c.withTp))),
        },
      });
    }
    const code = c.agent >= 0 ? agentCode(at(cells, c.agent)) : '';
    if (code) {
      const issues: string[] = [];
      const rawStatus = nameKey(at(cells, c.status));
      const status = (PERSON_STATUSES as readonly string[]).includes(rawStatus) ? (rawStatus as PersonStatus) : 'ACTIVE';
      if (rawStatus && status !== rawStatus) issues.push(`Status "${rawStatus}" is not ${PERSON_STATUSES.join(' / ')}; set to ACTIVE`);
      const rawRole = nameKey(at(cells, roleCol));
      const role = (ROLE_CODES as readonly string[]).includes(rawRole) ? (rawRole as RoleCode) : null;
      if (rawRole && !role) issues.push(`Role "${rawRole}" is not a known role`);
      people.push({ sheetRow, key: code, issues, duplicateOf: null, record: { code, fullName: cellText(at(cells, c.fullName)).trim() || code, status, role } });
    }
  }
  return { customers: { found: true, headerRow: h.rowNo, rows: markDuplicates(customers) }, people: { found: c.agent >= 0, headerRow: h.rowNo, rows: markDuplicates(people) } };
}

// ───────────── Pricelist ─────────────

export interface PricelistItemRecord {
  /** As the sheet has it (an all-digit code is a number there: 1385). */
  productCode: string;
  description: string | null;
  packaging: string | null;
  /** From the rules' packaging table; null if the packaging isn't listed there. */
  litersPerPackage: string | null;
  /** Price per package, per channel (columns "PER PKG"); null where blank. */
  prices: Record<Channel, string | null>;
  /**
   * A price per liter Finance typed in a "PER LITER" column where the package price is blank (e.g. 953 PL: ₱139/L).
   * Used only when there is no package price. Absent in records saved before 2026-12-02.
   */
  perLiterTyped?: Record<Channel, string | null>;
  srp: string | null;
}

/**
 * Price per liter = price per package ÷ liters per package (the sheet's "PER LITER" formula). Where the package price
 * is blank, the price per liter Finance typed in the sheet, if any.
 */
export function pricePerLiter(item: Pick<PricelistItemRecord, 'prices' | 'litersPerPackage' | 'perLiterTyped'>, channel: Channel): string | null {
  const p = item.prices[channel];
  if (p === null) return item.perLiterTyped?.[channel] ?? null;
  if (item.litersPerPackage === null) return null;
  return D(p).div(D(item.litersPerPackage)).toFixed();
}

/** A saved item's typed prices per liter (stored as JSON) as a record with every channel. */
export function perLiterTypedOf(v: unknown): Record<Channel, string | null> {
  const o = (v ?? {}) as Partial<Record<Channel, string | null>>;
  return Object.fromEntries(CHANNELS.map((ch) => [ch, o[ch] ?? null])) as Record<Channel, string | null>;
}

/** A pricelist item as Finance enters or edits it in the app (prices are decimal strings; blank = null). */
export interface PricelistItemInput {
  productCode: string;
  description?: string | null;
  packaging?: string | null;
  prices: Record<Channel, string | null>;
  perLiterTyped?: Partial<Record<Channel, string | null>> | null;
  srp?: string | null;
}

/**
 * An item entered in the app, as the record the import would make from the same cells: liters per package from the
 * rules' packaging table, and a typed price per liter kept only for a channel with no package price. The issues are
 * the import's own warnings; nothing is refused (a packaging not in the table just means no price per liter).
 */
export function pricelistItemFromInput(input: PricelistItemInput, rules: Pick<CommissionRules, 'packaging'>): { key: string; record: PricelistItemRecord; issues: string[] } {
  const blank = (s: string | null | undefined) => (s && s.trim() ? s.trim() : null);
  const productCode = input.productCode.trim();
  const packaging = blank(input.packaging);
  const prices = Object.fromEntries(CHANNELS.map((ch) => [ch, blank(input.prices[ch])])) as Record<Channel, string | null>;
  const perLiterTyped = Object.fromEntries(CHANNELS.map((ch) => [ch, prices[ch] === null ? blank(input.perLiterTyped?.[ch]) : null])) as Record<Channel, string | null>;
  const liters = litersPerPackage(rules, packaging);
  const issues: string[] = [];
  if (!liters && CHANNELS.some((ch) => prices[ch] !== null)) issues.push(packaging ? `Packaging "${packaging}" isn't in the packaging table, so there is no price per liter` : 'No packaging, so there is no price per liter');
  return {
    key: productCode.toUpperCase(),
    issues,
    record: { productCode, description: blank(input.description), packaging, litersPerPackage: liters ? liters.toFixed() : null, prices, perLiterTyped, srp: blank(input.srp) },
  };
}

export function parsePricelist(rows: SheetRows, rules: Pick<CommissionRules, 'packaging'>): ParsedSheet<PricelistItemRecord> {
  const h = findHeader(rows, ['PRODUCT CODE', 'PACKAGING']);
  if (!h) return { found: false, headerRow: null, rows: [] };
  // The channel codes (EU, DR, …) sit over the PER LITER columns; PER PKG is the column before each.
  const codeRow = rows.find(([n, cells]) => Math.abs(n - h.rowNo) <= 3 && CHANNELS.every((ch) => cells.some((v) => nameKey(v) === ch)));
  if (!codeRow) return { found: false, headerRow: h.rowNo, rows: [] };
  const perLiterCol = Object.fromEntries(CHANNELS.map((ch) => [ch, codeRow[1].findIndex((v) => nameKey(v) === ch)])) as Record<Channel, number>;
  const srpCol = rows.filter(([n]) => n <= codeRow[0]).reduce((found, [, cells]) => (found >= 0 ? found : cells.findIndex((v) => nameKey(v) === 'SRP')), -1);
  const c = { code: h.col('PRODUCT CODE'), description: h.col('PRODUCT DESCRIPTION'), packaging: h.col('PACKAGING') };
  const start = Math.max(h.rowNo, codeRow[0]);
  const out: ParsedRow<PricelistItemRecord>[] = [];
  for (const [sheetRow, cells] of rows) {
    if (sheetRow <= start) continue;
    const productCode = cellText(at(cells, c.code)).trim();
    if (!productCode) continue;
    const issues: string[] = [];
    const prices = Object.fromEntries(CHANNELS.map((ch) => [ch, decimalCell(at(cells, perLiterCol[ch] - 1), `${ch} price`, issues)])) as Record<Channel, string | null>;
    // A price per liter typed where the package price is blank (a formula there gives 0 or blank, so only a positive
    // number counts).
    const perLiterTyped = Object.fromEntries(
      CHANNELS.map((ch) => {
        if (prices[ch] !== null) return [ch, null];
        const typed = decimalCell(at(cells, perLiterCol[ch]), `${ch} price per liter`, issues);
        return [ch, typed !== null && D(typed).gt(0) ? typed : null];
      }),
    ) as Record<Channel, string | null>;
    for (const ch of CHANNELS) if (perLiterTyped[ch]) issues.push(`${ch}: no package price; the price per liter typed in the sheet (${perLiterTyped[ch]}) is used`);
    const packaging = opt(at(cells, c.packaging));
    const liters = litersPerPackage(rules, packaging);
    if (!liters && CHANNELS.some((ch) => prices[ch] !== null)) issues.push(packaging ? `Packaging "${packaging}" isn't in the packaging table, so there is no price per liter` : 'No packaging, so there is no price per liter');
    out.push({
      sheetRow,
      key: productCode.toUpperCase(),
      issues,
      duplicateOf: null,
      record: {
        productCode,
        description: opt(at(cells, c.description)),
        packaging,
        litersPerPackage: liters ? liters.toFixed() : null,
        prices,
        perLiterTyped,
        srp: srpCol >= 0 ? decimalCell(at(cells, srpCol), 'SRP', issues) : null,
      },
    });
  }
  return { found: true, headerRow: h.rowNo, rows: markDuplicates(out) };
}

// ───────────── TPF Listing ─────────────

export interface TpfRecord {
  tpfNo: string;
  entryDate: string | null;
  type: TpType | null;
  /** One-time TPs: the invoice they're for. */
  invoiceNo: string | null;
  invoiceDate: string | null;
  invoiceAmount: string | null;
  /** Recurring TPs: the customer they're for (as written). */
  customerName: string | null;
  notes: string | null;
  tpName: string | null;
  /** TP CODENAME, upper case: the payee. */
  tpCode: string;
  /** ₱ per liter. */
  amountPerLiter: string | null;
}

/** A DATE cell: the date, or (Finance sometimes types a remark there, e.g. "NO COMMISSION") a note. */
function dateCell(v: unknown, label: string, issues: string[], notes: string[]): string | null {
  const iso = cellToIsoDate(v);
  if (iso) return iso;
  const t = cellText(v).trim();
  if (t) {
    notes.push(t);
    issues.push(`${label}: "${t}" is not a date; kept as a note`);
  }
  return null;
}

/** An amount cell: the number, or (a remark typed there, e.g. "HYFLO") a note. */
function amountCell(v: unknown, label: string, issues: string[], notes: string[]): string | null {
  const scratch: string[] = [];
  const d = decimalCell(v, label, scratch);
  if (scratch.length) {
    notes.push(cellText(v).trim());
    issues.push(`${label}: "${cellText(v).trim()}" is not a number; kept as a note`);
  }
  return d;
}

export function parseTpType(v: unknown): TpType | null {
  const s = nameKey(v).replace(/[^A-Z]/g, '');
  return s === 'RECURRING' ? 'RECURRING' : s === 'ONETIME' ? 'ONE_TIME' : null;
}

export function parseTpfListing(rows: SheetRows): ParsedSheet<TpfRecord> {
  const h = findHeader(rows, ['TPF NO', 'TP TYPE']);
  if (!h) return { found: false, headerRow: null, rows: [] };
  const c = {
    date: h.col('DATE'),
    no: h.col('TPF NO'),
    type: h.col('TP TYPE'),
    invoiceNo: h.col('INVOICE NUMBER'),
    invoiceDate: h.col('INVOICE DATE'),
    invoiceAmount: h.col('INVOICE AMOUNT'),
    customer: h.col('CUSTOMER'),
    notes: h.col('NOTES'),
    name: h.col('TP NAME'),
    code: h.col('TP CODENAME'),
    amount: h.col('TP AMOUNT'),
  };
  const out: ParsedRow<TpfRecord>[] = [];
  for (const [sheetRow, cells] of rows) {
    if (sheetRow <= h.rowNo) continue;
    const tpfNo = cellText(at(cells, c.no)).trim();
    if (!tpfNo) continue;
    const issues: string[] = [];
    const notes: string[] = [];
    const entryDate = dateCell(at(cells, c.date), 'Date', issues, notes);
    const invoiceDate = dateCell(at(cells, c.invoiceDate), 'Invoice date', issues, notes);
    const rawType = opt(at(cells, c.type));
    const type = parseTpType(rawType);
    if (!type) issues.push(rawType ? `TP type "${rawType}" is not RECURRING or ONE TIME` : 'No TP type');
    const tpCode = agentCode(at(cells, c.code));
    if (!tpCode) issues.push('No TP codename');
    const amountPerLiter = decimalCell(at(cells, c.amount), 'TP amount', issues);
    if (amountPerLiter === null && !issues.some((i) => i.startsWith('TP amount'))) issues.push('No TP amount');
    const invoiceAmount = amountCell(at(cells, c.invoiceAmount), 'Invoice amount', issues, notes);
    const note = opt(at(cells, c.notes));
    if (note) notes.push(note);
    out.push({
      sheetRow,
      key: tpfNo.toUpperCase(),
      issues,
      duplicateOf: null,
      record: {
        tpfNo,
        entryDate,
        type,
        invoiceNo: opt(at(cells, c.invoiceNo)),
        invoiceDate,
        invoiceAmount,
        customerName: opt(at(cells, c.customer)),
        notes: notes.length ? [...new Set(notes)].join(' · ') : null,
        tpName: opt(at(cells, c.name)),
        tpCode,
        amountPerLiter,
      },
    });
  }
  return { found: true, headerRow: h.rowNo, rows: markDuplicates(out) };
}

// ───────────── Special Comm Listing ─────────────

export interface ScRecord {
  scCode: string;
  entryDate: string | null;
  /** SPECIAL COMMISSION column, e.g. "RSR RATE", "SALES MANAGER SPECIAL RATE - EU". */
  kind: string | null;
  description: string | null;
  personName: string | null;
  /** SC CODENAME, upper case: the payee. */
  personCode: string;
  /** ₱ per liter. */
  amountPerLiter: string | null;
}

export function parseSpecialCommListing(rows: SheetRows): ParsedSheet<ScRecord> {
  const h = findHeader(rows, ['SC CODE', 'SC AMOUNT']);
  if (!h) return { found: false, headerRow: null, rows: [] };
  const c = {
    date: h.col('DATE'),
    code: h.col('SC CODE'),
    kind: h.col('SPECIAL COMMISSION'),
    description: h.col('DESCRIPTION'),
    name: h.col('SC NAME'),
    codename: h.col('SC CODENAME'),
    amount: h.col('SC AMOUNT'),
  };
  const out: ParsedRow<ScRecord>[] = [];
  for (const [sheetRow, cells] of rows) {
    if (sheetRow <= h.rowNo) continue;
    const scCode = cellText(at(cells, c.code)).trim();
    if (!scCode) continue;
    const issues: string[] = [];
    const notes: string[] = [];
    const entryDate = dateCell(at(cells, c.date), 'Date', issues, notes);
    const personCode = agentCode(at(cells, c.codename));
    if (!personCode) issues.push('No SC codename');
    const amountPerLiter = decimalCell(at(cells, c.amount), 'SC amount', issues);
    if (amountPerLiter === null && !issues.some((i) => i.startsWith('SC amount'))) issues.push('No SC amount');
    const description = [opt(at(cells, c.description)), ...notes].filter(Boolean).join(' · ') || null;
    out.push({
      sheetRow,
      key: scCode.toUpperCase(),
      issues,
      duplicateOf: null,
      record: { scCode, entryDate, kind: opt(at(cells, c.kind)), description, personName: opt(at(cells, c.name)), personCode, amountPerLiter },
    });
  }
  return { found: true, headerRow: h.rowNo, rows: markDuplicates(out) };
}

// ───────────── comparing with what is saved ─────────────

export type MasterChange = 'NEW' | 'UPDATED' | 'UNCHANGED';

const show = (v: unknown) => (v === null || v === undefined || v === '' ? '(blank)' : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v));
/** "Channel: DL → EU" for every labelled field whose value differs (decimals compared as numbers). */
export function fieldChanges<T extends object>(before: T, after: T, labels: Partial<Record<keyof T, string>>): string[] {
  const out: string[] = [];
  for (const [k, label] of Object.entries(labels) as [keyof T, string][]) {
    const a = before[k];
    const b = after[k];
    const same = typeof a === 'string' && typeof b === 'string' && /^-?\d/.test(a) && /^-?\d/.test(b) ? safeEq(a, b) : JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
    if (!same) out.push(`${label}: ${show(a)} → ${show(b)}`);
  }
  return out;
}
function safeEq(a: string, b: string) {
  try {
    return D(a).eq(D(b));
  } catch {
    return a === b;
  }
}

export const CUSTOMER_FIELDS: Partial<Record<keyof CustomerRecord, string>> = {
  channel: 'Channel',
  asCode: 'AS',
  ssCode: 'SS',
  smCode: 'SM',
  structure: 'Sales structure',
  commissionType: 'Comm type',
  withTp: 'With TP',
};
/** Customer fields that aren't versioned (they don't change who is paid). */
export const CUSTOMER_INFO_FIELDS: Partial<Record<keyof CustomerRecord, string>> = { name: 'Name', customerNo: 'NO#', sinceYear: 'Year' };
export const PERSON_FIELDS: Partial<Record<keyof PersonRecord, string>> = { fullName: 'Name', status: 'Status', role: 'Role' };
export const TPF_FIELDS: Partial<Record<keyof TpfRecord, string>> = {
  entryDate: 'Date',
  type: 'TP type',
  invoiceNo: 'Invoice no.',
  invoiceDate: 'Invoice date',
  invoiceAmount: 'Invoice amount',
  customerName: 'Customer',
  notes: 'Notes',
  tpName: 'TP name',
  tpCode: 'TP codename',
  amountPerLiter: 'TP amount (₱/L)',
};
export const SC_FIELDS: Partial<Record<keyof ScRecord, string>> = {
  entryDate: 'Date',
  kind: 'Special commission',
  description: 'Description',
  personName: 'SC name',
  personCode: 'SC codename',
  amountPerLiter: 'SC amount (₱/L)',
};
export const PRICELIST_ITEM_FIELDS: Partial<Record<keyof PricelistItemRecord, string>> = { description: 'Description', packaging: 'Packaging', prices: 'Prices', srp: 'SRP' };
