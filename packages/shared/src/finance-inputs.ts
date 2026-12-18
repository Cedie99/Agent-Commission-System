/**
 * Finance's manual columns, read from the `Commission Computation` sheet of their commission workbook and matched to
 * the lines of a deposit collection upload, so months Finance already computed in Excel get the same inputs in the
 * app: TPF NO., SC CODE, CREDIT APPROVAL, the four discount flags, and a PRICE EXCESS Finance blanked (no price
 * commission). Pure: sheet rows and report lines in, a plan of changes out.
 *
 * Not imported (no column in the app, or an open question): pricing compliance Finance typed over the formula
 * (#69), a total sales that differs from the report (credit memos, VAT: #72). They are counted so Finance can see them.
 */
import { z } from 'zod';
import { DISCOUNT_KEYS, type DiscountKey } from './commission-rules';
import { reportItemNumber } from './collection-report';
import { D } from './money';
import { cellText, findHeader, type Cells, type SheetRows } from './master-data';

export const FINANCE_INPUTS_SHEET = 'Commission Computation';

/** A Finance cell: its value, or `unknown` when it is a formula Excel never saved a value for. */
const UNKNOWN = Symbol('unknown');
type Cell = unknown;
const read = (cells: Cells, i: number): Cell => {
  if (i < 0) return null;
  const v = cells[i];
  if (v !== null && typeof v === 'object' && !(v instanceof Date)) {
    const o = v as Record<string, unknown>;
    if ('formula' in o || 'sharedFormula' in o) return 'result' in o && o.result !== undefined ? o.result : UNKNOWN;
  }
  return v ?? null;
};
const text = (v: Cell) => (v === UNKNOWN ? '' : cellText(v).trim());
const yesNo = (v: Cell): boolean | null => {
  const t = text(v).toUpperCase();
  return t === 'YES' ? true : t === 'NO' ? false : null;
};
const decimal = (v: Cell): string | null => {
  if (v === UNKNOWN || v === null || v === '') return null;
  try {
    const d = D.fromExcel(v);
    return d === null ? null : d.toFixed();
  } catch {
    return null;
  }
};

/** One line of Finance's sheet: how to find it, and Finance's manual columns on it. */
export interface FinanceInputRow {
  sheetRow: number;
  invoiceNo: string;
  itemNumber: string;
  orNo: string;
  liters: string | null;
  totalSales: string | null;
  tpfNo: string | null;
  scCode: string | null;
  /** CREDIT APPROVAL: YES / NO; null when blank. */
  creditApproved: boolean | null;
  /** The four discount flags (YES / NO); a blank flag is left out. */
  discounts: Partial<Record<DiscountKey, boolean>>;
  /** PRICING COMPLIANCE (AS) as Finance's sheet shows it. */
  pricing: 'STANDARD' | 'NON_STANDARD' | null;
  /**
   * true: STANDARD pricing with PRICE EXCESS left blank (Finance gives no price commission); false: Finance's sheet has
   * a price excess; null: can't tell (Non-Standard, or a formula Excel saved no value for).
   */
  noPriceCommission: boolean | null;
}

const DISCOUNT_HEADERS: Record<DiscountKey, string> = { DR_ONLY: 'DR ONLY - 6%', PREPAID: 'PREPAID - 3%', FCL: 'FCL - 1.5%', REGULAR_FCL: 'REGULAR FCL - 3%' };

/** Reads Finance's sheet. `found: false` when its header row (INVOICE REFERENCE … TPF NO. … SC CODE) isn't there. */
export function parseFinanceInputs(rows: SheetRows): { found: boolean; rows: FinanceInputRow[] } {
  const h = findHeader(rows, ['INVOICE REFERENCE', 'PRODUCT CODE', 'COLLECTION REFERENCE', 'TPF NO', 'SC CODE']);
  if (!h) return { found: false, rows: [] };
  const c = {
    invoice: h.col('INVOICE REFERENCE'),
    item: h.col('PRODUCT CODE'),
    or: h.col('COLLECTION REFERENCE'),
    liters: h.col('VOLUME'),
    sales: h.col('TOTAL SALES'),
    credit: h.col('CREDIT APPROVAL'),
    pricing: h.col('PRICING COMPLIANCE (AS)'),
    excess: h.col('PRICE EXCESS (AS)'),
    tpf: h.col('TPF NO'),
    sc: h.col('SC CODE'),
  };
  const out: FinanceInputRow[] = [];
  for (const [rowNo, cells] of rows) {
    if (rowNo <= h.rowNo) continue;
    const invoiceNo = text(read(cells, c.invoice));
    const orNo = text(read(cells, c.or));
    if (!invoiceNo || !orNo) continue;
    const pricingText = text(read(cells, c.pricing)).toUpperCase().replace(/[^A-Z]/g, '');
    const pricing = pricingText === 'STANDARD' ? 'STANDARD' : pricingText === 'NONSTANDARD' ? 'NON_STANDARD' : null;
    const excess = read(cells, c.excess);
    const discounts: Partial<Record<DiscountKey, boolean>> = {};
    for (const k of DISCOUNT_KEYS) {
      const v = yesNo(read(cells, h.col(DISCOUNT_HEADERS[k])));
      if (v !== null) discounts[k] = v;
    }
    out.push({
      sheetRow: rowNo,
      invoiceNo: invoiceNo.toUpperCase(),
      itemNumber: text(read(cells, c.item)).toUpperCase(),
      orNo: orNo.toUpperCase(),
      liters: decimal(read(cells, c.liters)),
      totalSales: decimal(read(cells, c.sales)),
      tpfNo: text(read(cells, c.tpf)).toUpperCase() || null,
      scCode: text(read(cells, c.sc)).toUpperCase() || null,
      creditApproved: yesNo(read(cells, c.credit)),
      discounts,
      pricing,
      noPriceCommission: pricing !== 'STANDARD' || excess === UNKNOWN ? null : excess === null || excess === '',
    });
  }
  return { found: true, rows: out };
}

/** A line of the upload, as the plan needs it. */
export interface FinanceInputsLine {
  id: string;
  invoiceNo: string;
  /** As stored (ERIC6's code, e.g. "FF0011-O" or "000000002350"). */
  itemNumber: string;
  orNo: string;
  liters: string;
  totalSales: string;
  pricing: 'STANDARD' | 'NON_STANDARD' | null;
  /** The discount flags the app applies on its own (before any override). */
  automaticDiscounts: Record<DiscountKey, boolean>;
  current: {
    tpfNo: string | null;
    scCode: string | null;
    creditApproved: boolean | null;
    discounts: Partial<Record<DiscountKey, boolean>> | null;
    noPriceCommission: boolean;
  };
}

/** What changes on one line (only the fields that differ from what it has now). */
export interface FinanceInputsChange {
  lineId: string;
  sheetRow: number;
  invoiceNo: string;
  itemNumber: string;
  tpfNo?: string | null;
  scCode?: string | null;
  creditApproved?: boolean | null;
  /** The line's discount overrides after the change (null = all automatic). */
  discounts?: Partial<Record<DiscountKey, boolean>> | null;
  noPriceCommission?: boolean;
}

export interface FinanceInputsPlan {
  financeRows: number;
  matched: number;
  /** Matched on invoice and item although the OR no. differs (one line each way). */
  matchedOtherOr: number;
  unmatched: { sheetRow: number; invoiceNo: string; itemNumber: string; orNo: string }[];
  changes: FinanceInputsChange[];
  /** Matched lines already as Finance has them. */
  unchanged: number;
  /** Counts of each kind of change. */
  counts: { tpfNo: number; scCode: number; creditApproved: number; discounts: number; noPriceCommission: number };
  /** TPF nos. / SC codes Finance used that aren't saved in the app: those lines keep theirs. */
  unknownTpf: string[];
  unknownSc: string[];
  /** Not imported (see the file comment): matched lines where Finance's sheet differs. */
  notImported: { pricingTyped: number; totalSalesDiffers: number };
}

const itemKey = (s: string) => reportItemNumber(s.trim().toUpperCase()).value;
const sameDecimal = (a: string | null, b: string | null) => a !== null && b !== null && D(a).minus(D(b)).abs().lte(D('0.01'));

/** The discount overrides that make the line's flags equal Finance's (flags Finance left blank keep the line's own). */
function discountsAfter(line: FinanceInputsLine, finance: Partial<Record<DiscountKey, boolean>>): Partial<Record<DiscountKey, boolean>> | null {
  const out: Partial<Record<DiscountKey, boolean>> = { ...(line.current.discounts ?? {}) };
  for (const k of DISCOUNT_KEYS) {
    const f = finance[k];
    if (f === undefined) continue;
    if (f === line.automaticDiscounts[k]) delete out[k];
    else out[k] = f;
  }
  return Object.keys(out).length ? out : null;
}
const sameDiscounts = (a: Partial<Record<DiscountKey, boolean>> | null, b: Partial<Record<DiscountKey, boolean>> | null) =>
  DISCOUNT_KEYS.every((k) => (a ?? {})[k] === (b ?? {})[k]);

/**
 * Matches Finance's rows to the upload's lines (invoice + item + OR no., the closest liters first; then invoice + item
 * alone for an OR no. that differs) and lists what would change. Known TPF / SC keys are given upper case.
 */
export function planFinanceInputs(
  finance: readonly FinanceInputRow[],
  lines: readonly FinanceInputsLine[],
  known: { tpf: ReadonlySet<string>; sc: ReadonlySet<string> },
): FinanceInputsPlan {
  const byFull = new Map<string, FinanceInputsLine[]>();
  const byItem = new Map<string, FinanceInputsLine[]>();
  for (const l of lines) {
    const inv = l.invoiceNo.trim().toUpperCase();
    const item = itemKey(l.itemNumber);
    const full = `${inv}|${item}|${l.orNo.trim().toUpperCase()}`;
    (byFull.get(full) ?? byFull.set(full, []).get(full)!).push(l);
    (byItem.get(`${inv}|${item}`) ?? byItem.set(`${inv}|${item}`, []).get(`${inv}|${item}`)!).push(l);
  }
  const used = new Set<string>();
  const pick = (cands: FinanceInputsLine[] | undefined, liters: string | null) => {
    const free = (cands ?? []).filter((l) => !used.has(l.id));
    return free.find((l) => sameDecimal(l.liters, liters)) ?? free[0];
  };

  const plan: FinanceInputsPlan = {
    financeRows: finance.length,
    matched: 0,
    matchedOtherOr: 0,
    unmatched: [],
    changes: [],
    unchanged: 0,
    counts: { tpfNo: 0, scCode: 0, creditApproved: 0, discounts: 0, noPriceCommission: 0 },
    unknownTpf: [],
    unknownSc: [],
    notImported: { pricingTyped: 0, totalSalesDiffers: 0 },
  };
  const unknownTpf = new Set<string>();
  const unknownSc = new Set<string>();
  const pairs: [FinanceInputRow, FinanceInputsLine][] = [];
  const second: FinanceInputRow[] = [];
  for (const f of finance) {
    const l = pick(byFull.get(`${f.invoiceNo}|${itemKey(f.itemNumber)}|${f.orNo}`), f.liters);
    if (l) {
      used.add(l.id);
      pairs.push([f, l]);
    } else second.push(f);
  }
  for (const f of second) {
    const l = pick(byItem.get(`${f.invoiceNo}|${itemKey(f.itemNumber)}`), f.liters);
    if (l) {
      used.add(l.id);
      pairs.push([f, l]);
      plan.matchedOtherOr++;
    } else plan.unmatched.push({ sheetRow: f.sheetRow, invoiceNo: f.invoiceNo, itemNumber: f.itemNumber, orNo: f.orNo });
  }
  plan.matched = pairs.length;

  for (const [f, l] of pairs) {
    const ch: FinanceInputsChange = { lineId: l.id, sheetRow: f.sheetRow, invoiceNo: l.invoiceNo, itemNumber: l.itemNumber };
    if (f.tpfNo !== (l.current.tpfNo?.toUpperCase() ?? null)) {
      if (f.tpfNo && !known.tpf.has(f.tpfNo)) unknownTpf.add(f.tpfNo);
      else ch.tpfNo = f.tpfNo;
    }
    if (f.scCode !== (l.current.scCode?.toUpperCase() ?? null)) {
      if (f.scCode && !known.sc.has(f.scCode)) unknownSc.add(f.scCode);
      else ch.scCode = f.scCode;
    }
    // YES is the app's automatic value: only a NO is kept as an override.
    const credit = f.creditApproved === false ? false : null;
    if (f.creditApproved !== null && credit !== l.current.creditApproved) ch.creditApproved = credit;
    const discounts = discountsAfter(l, f.discounts);
    if (!sameDiscounts(discounts, l.current.discounts)) ch.discounts = discounts;
    if (f.noPriceCommission !== null && f.noPriceCommission !== l.current.noPriceCommission) ch.noPriceCommission = f.noPriceCommission;

    const keys = (['tpfNo', 'scCode', 'creditApproved', 'discounts', 'noPriceCommission'] as const).filter((k) => k in ch);
    for (const k of keys) plan.counts[k]++;
    if (keys.length) plan.changes.push(ch);
    else plan.unchanged++;

    if (f.totalSales !== null && !sameDecimal(f.totalSales, l.totalSales)) plan.notImported.totalSalesDiffers++;
    // Pricing compares fairly only when the discounts (which move the SRP less discounts) stay as they are.
    else if (!('discounts' in ch) && f.pricing && l.pricing && f.pricing !== l.pricing) plan.notImported.pricingTyped++;
  }
  plan.unknownTpf = [...unknownTpf].sort();
  plan.unknownSc = [...unknownSc].sort();
  return plan;
}

// ───────────── API (Commission worksheet → Import Finance's inputs) ─────────────

/** A master data upload holding Finance's per-line inputs. */
export interface FinanceInputsSource {
  id: string;
  fileName: string;
  createdAt: string;
  rows: number;
}

/** Which deposit upload to change, from which master data upload. */
export const FinanceInputsBody = z.object({ batchId: z.string().uuid(), sourceId: z.string().uuid() });
export type FinanceInputsBody = z.infer<typeof FinanceInputsBody>;

/** The plan, shortened for the screen, plus the lines left alone because they hold commission already paid. */
export interface FinanceInputsPreview extends Omit<FinanceInputsPlan, 'changes' | 'unmatched'> {
  source: FinanceInputsSource;
  /** Lines that would change (all of them are counted; `sample` shows the first ones). */
  changing: number;
  sample: FinanceInputsChange[];
  unmatchedCount: number;
  unmatched: FinanceInputsPlan['unmatched'];
  /** Lines not changed because that would alter commission already paid (reopen the payout batch first). */
  paidSkipped: { invoiceNo: string; itemNumber: string; reason: string }[];
}

export interface FinanceInputsResult {
  updated: number;
  paidSkipped: number;
}
