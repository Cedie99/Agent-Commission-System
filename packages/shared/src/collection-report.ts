/**
 * The Deposit Collection report.
 *
 * Input: ERIC6's raw deposit/collection export, exactly as Finance downloads it (the `Page 1` sheet):
 * one row per invoice line per payment (OR / CR / CM) applied to it.
 *
 * Output: Finance's monthly sheet (e.g. `JUNE 2026`), cell for cell. The rules below were derived by
 * reproducing Finance's own June 2026 sheet from its Page 1 (2,428 of 2,441 rows identical; the rest
 * are lines Finance adjusted by hand, which Finance can still edit in the app):
 *
 *  1. CM rows (OR No. starting "CM": credit memos, i.e. deductions) are not payments. They are kept out
 *     of the sheet and returned as their own list (CreditMemoLine), dated by their CM date.
 *  2. Lines with Quantity 0 (price-adjustment debit memos) are dropped.
 *  3. ERIC6 repeats an invoice line once per payment applied to it (and once per price list it was
 *     priced under). Only the line's LATEST payment is kept — the one that completes collection — and
 *     on a tie the first in file order. That latest payment's OR/CR Date decides the report month, so
 *     a line part-paid in June and finished in July belongs to July, not June.
 *     Payments are CR and AR receipts. TR rows (temporary receipts, e.g. a check not yet cleared) are not:
 *     Finance's sheets never show them (Finance, 2026-12-10). A line with only TR receipts is not collected
 *     yet and stays out of every month until its CR/AR arrives in a later upload.
 *  4. Rows are ordered by OR/CR Date, newest first, keeping file order within a date.
 *
 * Pure: no IO. Quantities and pesos are Decimal (as strings on the wire).
 */
import { D, Decimal } from './money';
import { packagingOf, volumeOf } from './packaging';
import { cellToIsoDate } from './zod';

/** `Page 1` headers, in ERIC6's order. An upload must have every one of them. */
export const RAW_REPORT_HEADERS = [
  'Customer Name',
  'Invoice No.',
  'Invoice Date',
  'Item Number',
  'Item Description',
  'Quantity',
  'Unit Conversion',
  'Amount',
  'OR/CR Date',
  'OR No.',
  'Salesman',
  'Price List',
] as const;
export type RawReportHeader = (typeof RAW_REPORT_HEADERS)[number];

/** The generated sheet's headers, in Finance's order. */
export const REPORT_HEADERS = [
  'Invoice Date',
  'Invoice No.',
  'Customer Name',
  'Item Number',
  'Item Description',
  'Quantity',
  'Packaging',
  'Volume',
  'Amount',
  'Official',
  'OR/CR Date',
  'OR No.',
  'AS',
  'SS',
  'SM',
  'Price List',
  'TP',
  'AGENT',
  'TYPE',
] as const;

/** Header match ignoring case, spaces and punctuation ("OR / CR Date" = "OR/CR Date"). */
export const normalizeReportHeader = (s: unknown) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

/** Column index for each required header, plus the ones that are missing. */
export function mapRawReportHeaders(headers: readonly unknown[]): { index: Record<RawReportHeader, number>; missing: RawReportHeader[] } {
  const norm = headers.map(normalizeReportHeader);
  const index = {} as Record<RawReportHeader, number>;
  const missing: RawReportHeader[] = [];
  for (const h of RAW_REPORT_HEADERS) {
    const i = norm.indexOf(normalizeReportHeader(h));
    if (i < 0) missing.push(h);
    else index[h] = i;
  }
  return { index, missing };
}

const blankCell = (v: unknown) => v === null || v === undefined || String(v).trim() === '';

/**
 * ERIC6's legacy .xls export of the report (e.g. CU004.xls) writes each line over two rows: first the payment half
 * (Quantity … Price List, no Invoice No.), then the invoice half (Customer Name … Item Description, no OR No.). Checked
 * against the .xlsx export of the same weeks (2026-12-14): the payment row belongs to the invoice row below it.
 * Each such pair is joined into one row (numbered as its first row); rows already whole are kept as they are.
 */
export function joinSplitReportRows(rows: readonly [number, unknown[]][], index: Record<RawReportHeader, number>): { rows: [number, unknown[]][]; joined: number } {
  const isPaymentHalf = (cells: unknown[]) => blankCell(cells[index['Invoice No.']]) && !blankCell(cells[index['OR No.']]);
  const isInvoiceHalf = (cells: unknown[]) => !blankCell(cells[index['Invoice No.']]) && blankCell(cells[index['OR No.']]);
  const out: [number, unknown[]][] = [];
  let joined = 0;
  for (let i = 0; i < rows.length; i++) {
    const [rowNo, cells] = rows[i]!;
    const next = rows[i + 1];
    if (next && isPaymentHalf(cells) && isInvoiceHalf(next[1])) {
      const width = Math.max(cells.length, next[1].length);
      out.push([rowNo, Array.from({ length: width }, (_, c) => (blankCell(next[1][c]) ? (cells[c] ?? null) : next[1][c]))]);
      joined++;
      i++;
    } else out.push([rowNo, cells]);
  }
  return { rows: out, joined };
}

/** One parsed `Page 1` row. Text is kept exactly as exported (no trimming) because the report copies it verbatim. */
export interface RawReportLine {
  rowNo: number;
  customerName: string;
  invoiceNo: string;
  /** 'YYYY-MM-DD' */
  invoiceDate: string;
  itemNumber: string;
  itemDescription: string;
  /** Decimal string */
  quantity: string;
  /** Decimal string */
  amount: string;
  /** 'YYYY-MM-DD' */
  orDate: string;
  orNo: string;
  salesman: string;
  priceList: string;
}

const text = (v: unknown): string => {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object' && 'result' in (v as object)) return text((v as { result: unknown }).result);
  if (typeof v === 'object' && 'richText' in (v as object)) return (v as { richText: { text: string }[] }).richText.map((r) => r.text).join('');
  return String(v);
};

/** Validates one `Page 1` row (cells keyed by header). Returns the line, or the problems that keep it out of the report. */
export function parseRawReportRow(rowNo: number, cells: Record<RawReportHeader, unknown>): { line: RawReportLine | null; errors: string[] } {
  const errors: string[] = [];
  const required = (h: RawReportHeader) => {
    const s = text(cells[h]);
    if (!s.trim()) errors.push(`${h} is required`);
    return s;
  };
  const date = (h: RawReportHeader) => {
    const v = cells[h];
    const iso = cellToIsoDate(typeof v === 'string' ? v.trim() : v);
    if (iso === null) errors.push(text(v).trim() ? `${h}: unrecognised date "${text(v)}"` : `${h} is required`);
    return iso ?? '';
  };
  const decimal = (h: RawReportHeader) => {
    try {
      const d = D.fromExcel(cells[h]);
      if (d === null) {
        errors.push(`${h} is required`);
        return '0';
      }
      return d.toFixed(4);
    } catch {
      errors.push(`${h}: not a number "${text(cells[h])}"`);
      return '0';
    }
  };
  const line: RawReportLine = {
    rowNo,
    customerName: text(cells['Customer Name']),
    invoiceNo: required('Invoice No.'),
    invoiceDate: date('Invoice Date'),
    itemNumber: text(cells['Item Number']),
    itemDescription: text(cells['Item Description']),
    quantity: decimal('Quantity'),
    amount: decimal('Amount'),
    orDate: date('OR/CR Date'),
    orNo: required('OR No.'),
    salesman: text(cells.Salesman),
    priceList: text(cells['Price List']),
  };
  return errors.length ? { line: null, errors } : { line, errors };
}

export const isCreditMemo = (orNo: string) => orNo.trim().toUpperCase().startsWith('CM');
/** A temporary receipt (TR): not a payment; the line is collected on its CR/AR receipt. */
export const isTemporaryReceipt = (orNo: string) => orNo.trim().toUpperCase().startsWith('TR');

/** The same invoice line, whichever payment row it was repeated on. */
const lineKey = (l: RawReportLine) =>
  [l.customerName, l.invoiceNo, l.invoiceDate, l.itemNumber, l.itemDescription, D(l.quantity).toFixed(4), D(l.amount).toFixed(4)].join('\u0001');

export interface SelectedReportLine extends RawReportLine {
  /** 'YYYY-MM' of orDate — the report month this line belongs to. */
  month: string;
}

/**
 * A credit memo (CM, a deduction): a `Page 1` row whose OR No. starts with "CM", kept as exported
 * (its OR No. / OR/CR Date are the CM No. / CM date). Kept apart from the monthly sheet, never in it.
 */
export interface CreditMemoLine extends RawReportLine {
  /** 'YYYY-MM' of the CM date (orDate). */
  month: string;
}

export interface ReportSelectionStats {
  /** CM rows in the upload (repeats of the same CM on the same line included). */
  creditMemoRows: number;
  zeroQuantityRows: number;
  /** TR (temporary receipt) rows: not payments. Missing on uploads read before TR rows were left out. */
  temporaryReceiptRows?: number;
  /** Lines with only TR receipts so far: not collected yet, in no month. Missing on uploads read before then. */
  notYetCollectedLines?: number;
  /** Earlier payments of a line (and repeats of the same line under another price list). */
  supersededRows: number;
  selected: number;
}

/**
 * Rules 1–3 for the whole file at once (every month). Rule 4 (order) is applied per month by sortReportLines.
 * CM rows come back separately as `creditMemos`, one per CM per line: ERIC6 repeats a line once per price
 * list, so the same CM No. + date on the same line is kept once (the first in file order).
 */
export function selectReportLines(lines: readonly RawReportLine[]): { lines: SelectedReportLine[]; creditMemos: CreditMemoLine[]; stats: ReportSelectionStats } {
  const creditMemos = new Map<string, CreditMemoLine>();
  const latest = new Map<string, RawReportLine>();
  const stats = { creditMemoRows: 0, zeroQuantityRows: 0, temporaryReceiptRows: 0, notYetCollectedLines: 0, supersededRows: 0, selected: 0 } satisfies Required<ReportSelectionStats>;
  const onlyTr = new Set<string>();
  for (const l of lines) {
    const key = lineKey(l);
    if (isCreditMemo(l.orNo)) {
      stats.creditMemoRows++;
      const cmKey = [key, l.orNo, l.orDate].join('\u0001');
      if (!creditMemos.has(cmKey)) creditMemos.set(cmKey, { ...l, month: l.orDate.slice(0, 7) });
      continue;
    }
    if (D(l.quantity).isZero()) {
      stats.zeroQuantityRows++;
      continue;
    }
    if (isTemporaryReceipt(l.orNo)) {
      stats.temporaryReceiptRows++;
      onlyTr.add(key);
      continue;
    }
    const prev = latest.get(key);
    if (!prev || l.orDate > prev.orDate) latest.set(key, l);
  }
  for (const key of latest.keys()) onlyTr.delete(key);
  stats.notYetCollectedLines = onlyTr.size;
  const selected = [...latest.values()].map((l) => ({ ...l, month: l.orDate.slice(0, 7) }));
  selected.sort((a, b) => a.rowNo - b.rowNo);
  stats.selected = selected.length;
  stats.supersededRows = lines.length - stats.creditMemoRows - stats.zeroQuantityRows - stats.temporaryReceiptRows - selected.length;
  return { lines: selected, creditMemos: [...creditMemos.values()], stats };
}

/** Rule 4: OR/CR Date newest first; file order within the same date. */
export function sortReportLines<T extends { orDate: string; rowNo: number }>(lines: T[]): T[] {
  return [...lines].sort((a, b) => (a.orDate === b.orDate ? a.rowNo - b.rowNo : a.orDate < b.orDate ? 1 : -1));
}

/** One AGENT / TYPE entry of the side list Finance keeps next to the report (TP looks customers up in it). */
export interface ReportAgent {
  name: string;
  type: string;
}

/**
 * `Item Number`: ERIC6 suffixes item codes with "-O"; the report doesn't. All-digit codes become
 * numbers in the sheet ("000000002350" → 2350), so they lose their leading zeros.
 */
export function reportItemNumber(raw: string): { value: string; numeric: boolean } {
  const t = raw.replace(/-O$/, '');
  if (/^\d+$/.test(t)) return { value: t.replace(/^0+(?=\d)/, ''), numeric: true };
  return { value: t, numeric: false };
}

/**
 * `AS`, `SS`, `SM`: the Salesman column split on "/" (Excel Text to Columns), kept untrimmed — the
 * sheet has " In House", " M. Santos". Anything after a third "/" is ignored.
 */
export function splitReportSalesman(salesman: string): { as: string; ss: string; sm: string } {
  const [as = '', ss = '', sm = ''] = salesman.split('/');
  return { as, ss, sm };
}

/** `Official`: =IF(ISNUMBER(SEARCH("OPC", Invoice No.)), ROUND(Amount * 1.12, 0), " "). null means " ". */
export function officialOf(invoiceNo: string, amount: Decimal): Decimal | null {
  return invoiceNo.toUpperCase().includes('OPC') ? amount.times(D('1.12')).toDecimalPlaces(0, Decimal.ROUND_HALF_UP) : null;
}

/** `TP`: =INDEX(S:S, MATCH(Customer Name, R:R, 0)) — the customer's TYPE in the AGENT list (headers included, case-insensitive), else "#N/A". */
export function tpOf(customerName: string, agents: readonly ReportAgent[]): string {
  const key = customerName.toUpperCase();
  if (key === 'AGENT') return 'TYPE';
  const hit = agents.find((a) => a.name.toUpperCase() === key);
  if (!hit) return '#N/A';
  return hit.type === '' ? '0' : hit.type;
}

/** A report line as stored: the selected line plus Finance's manual adjustments. */
export interface ReportLineInput {
  invoiceDate: string;
  invoiceNo: string;
  customerName: string;
  itemNumber: string;
  itemDescription: string;
  quantity: string;
  amount: string;
  orDate: string;
  orNo: string;
  salesman: string;
  priceList: string;
  /** Finance's replacement Quantity / Amount (credit-memo adjustments), or null to use the export's. */
  adjQuantity?: string | null;
  adjAmount?: string | null;
}

/** The generated sheet's cells for one line, A–Q (AGENT/TYPE are the side list, not per line). */
export interface ReportCells {
  invoiceDate: string;
  invoiceNo: string;
  customerName: string;
  itemNumber: string;
  /** Whether Item Number is a number in the sheet (affects Excel export only). */
  itemNumberNumeric: boolean;
  itemDescription: string;
  quantity: string;
  packaging: string;
  volume: string;
  amount: string;
  /** null = the sheet's " " (not an OPC invoice). */
  official: string | null;
  orDate: string;
  orNo: string;
  as: string;
  ss: string;
  sm: string;
  priceList: string;
  tp: string;
}

export function reportCells(l: ReportLineInput, agents: readonly ReportAgent[]): ReportCells {
  const quantity = D(l.adjQuantity ?? l.quantity);
  const amount = D(l.adjAmount ?? l.amount);
  const packaging = packagingOf(l.itemDescription);
  const item = reportItemNumber(l.itemNumber);
  const official = officialOf(l.invoiceNo, amount);
  return {
    invoiceDate: l.invoiceDate,
    invoiceNo: l.invoiceNo,
    customerName: l.customerName,
    itemNumber: item.value,
    itemNumberNumeric: item.numeric,
    itemDescription: l.itemDescription,
    quantity: quantity.toFixed(4),
    packaging,
    volume: volumeOf(packaging, quantity).toFixed(4),
    amount: amount.toFixed(4),
    official: official === null ? null : official.toFixed(4),
    orDate: l.orDate,
    orNo: l.orNo,
    ...splitReportSalesman(l.salesman),
    priceList: l.priceList,
    tp: tpOf(l.customerName, agents),
  };
}

const MONTHS = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];

/** 'YYYY-MM' → 'JUNE 2026' (Finance's sheet name). */
export function reportSheetName(month: string): string {
  const [y, m] = month.split('-');
  return `${MONTHS[Number.parseInt(m ?? '1', 10) - 1] ?? ''} ${y ?? ''}`.trim();
}

/** "06. DEPOSIT COLLECTION FOR JUNE 2026.xlsx" → '2026-06'; null if the name has no month and year. */
export function reportMonthFromFileName(fileName: string): string | null {
  const s = fileName.toUpperCase();
  for (const [i, name] of MONTHS.entries()) {
    const m = new RegExp(`\\b(?:${name}|${name.slice(0, 3)})\\.?[\\s,_-]*(\\d{4})\\b`).exec(s);
    if (m) return `${m[1]}-${String(i + 1).padStart(2, '0')}`;
  }
  return null;
}
