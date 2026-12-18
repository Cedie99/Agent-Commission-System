/**
 * ERIC6's sales register by invoice (report CU010): one row per invoice (Document No.) line, with the Sales Order it
 * was billed from (SO Number, Order Date). The SRP is looked up on the SO's order date, not the invoice date
 * (decided 2026-12-11; rules setting `srpDate`), so the worksheet finds each deposit report line's SO here by its
 * invoice no. (= Document No.).
 *
 * The export (`Page 1`, legacy .xls; ERIC6 splits more than 65,534 rows into "Page 1 part1", "part2"…) has merged
 * cells: a value can sit a column or two right of its header, so a header's value is the first filled cell from the
 * header's column up to the next header's. Rows that aren't lines ("SALES OFFICE :HEAD OFFICE") are skipped.
 *
 * Pure: no IO.
 */
import { D } from './money';
import { cellToIsoDate } from './zod';

/** CU010 headers the import needs, then the ones it keeps if present. Matched ignoring case, spaces and punctuation. */
export const SALES_ORDER_HEADERS = ['Document No.', 'Document Date', 'SO Number', 'Order Date', 'Item Number'] as const;
export const SALES_ORDER_OPTIONAL_HEADERS = ['T.C.', 'SALES COM CUSTOMER', 'ERP CUSTOMER', 'Item Description', 'Quantity', 'Liters', 'U/M', 'UNIT PRICE'] as const;
export type SalesOrderHeader = (typeof SALES_ORDER_HEADERS)[number] | (typeof SALES_ORDER_OPTIONAL_HEADERS)[number];

const norm = (s: unknown) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

export interface SalesOrderColumns {
  /** Header → [first column, first column of the next header) */
  span: Partial<Record<SalesOrderHeader, [number, number]>>;
  missing: (typeof SALES_ORDER_HEADERS)[number][];
}

/** Where each header's values are: from its column up to (not including) the next filled header cell. */
export function mapSalesOrderHeaders(headers: readonly unknown[]): SalesOrderColumns {
  const filled = headers.map((h, i) => [i, norm(h)] as const).filter(([, h]) => h);
  const span: SalesOrderColumns['span'] = {};
  for (const h of [...SALES_ORDER_HEADERS, ...SALES_ORDER_OPTIONAL_HEADERS]) {
    const at = filled.findIndex(([, x]) => x === norm(h));
    if (at < 0) continue;
    span[h] = [filled[at]![0], filled[at + 1]?.[0] ?? filled[at]![0] + 4];
  }
  return { span, missing: SALES_ORDER_HEADERS.filter((h) => !span[h]) };
}

/** One CU010 line. Text trimmed; dates 'YYYY-MM-DD'; quantity a decimal string (negative on a CM). */
export interface SalesOrderLine {
  rowNo: number;
  /** T.C. (transaction code): DI, IN, CM, CI… */
  transactionCode: string;
  documentNo: string;
  documentDate: string;
  soNo: string;
  orderDate: string;
  customerName: string;
  itemNumber: string;
  itemDescription: string;
  quantity: string | null;
  unit: string;
  /** UNIT PRICE: the price of one unit (box, pail, drum) on the SO, before discount; the PL channel's SRP (rules SO_PRICE). */
  unitPrice: string | null;
  /** Liters: liters in one unit (BOX-12X1L → 12). */
  litersPerUnit: string | null;
}

const text = (v: unknown): string => {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).trim();
};

/** A row's value under each header found (the first filled cell of the header's columns); null where blank. */
export function salesOrderCells(cells: readonly unknown[], cols: SalesOrderColumns): Partial<Record<SalesOrderHeader, unknown>> {
  const out: Partial<Record<SalesOrderHeader, unknown>> = {};
  for (const [h, s] of Object.entries(cols.span) as [SalesOrderHeader, [number, number]][]) {
    out[h] = null;
    for (let i = s[0]; i < s[1]; i++) {
      const v = cells[i];
      if (v !== null && v !== undefined && text(v) !== '') {
        out[h] = v;
        break;
      }
    }
  }
  return out;
}

/**
 * Reads one row. `null` = not a line: blank, a group row like "SALES OFFICE :HEAD OFFICE", or a subtotal ("Subtotal for
 * DC0000006670" and its amounts): no SO Number, Item Number, Document Date or Order Date. (In a PDF a subtotal's label
 * sits under Document No., so Document No. alone doesn't make a line.) Otherwise the line, or what is wrong with it.
 */
export function parseSalesOrderRow(rowNo: number, cells: readonly unknown[], cols: SalesOrderColumns): { line: SalesOrderLine | null; errors: string[] } | null {
  const byHeader = salesOrderCells(cells, cols);
  const cell = (h: SalesOrderHeader): unknown => byHeader[h] ?? null;
  const documentNo = text(cell('Document No.'));
  const soNo = text(cell('SO Number'));
  if (!soNo && !text(cell('Item Number')) && !text(cell('Document Date')) && !text(cell('Order Date'))) return null;
  const errors: string[] = [];
  const required = (h: SalesOrderHeader, v: string) => {
    if (!v) errors.push(`${h} is required`);
    return v;
  };
  const date = (h: SalesOrderHeader) => {
    const v = cell(h);
    const iso = cellToIsoDate(typeof v === 'string' ? v.trim() : v);
    if (iso === null) errors.push(text(v) ? `${h}: unrecognised date "${text(v)}"` : `${h} is required`);
    return iso ?? '';
  };
  const num = (h: SalesOrderHeader) => {
    const v = cell(h);
    try {
      // The export can show amounts as text with the peso sign: " ₱2900.00", "- ₱ 22900.00".
      const c = typeof v === 'string' ? v.replace(/[₱,\s]/g, '') : v;
      return D.fromExcel(c === '' ? null : c)?.toFixed(4) ?? null;
    } catch {
      errors.push(`${h}: not a number "${text(v)}"`);
      return null;
    }
  };
  const quantity = num('Quantity');
  const unitPrice = num('UNIT PRICE');
  const litersPerUnit = num('Liters');
  const line: SalesOrderLine = {
    rowNo,
    transactionCode: text(cell('T.C.')),
    documentNo: required('Document No.', documentNo),
    documentDate: date('Document Date'),
    soNo: required('SO Number', soNo),
    orderDate: date('Order Date'),
    customerName: text(cell('SALES COM CUSTOMER')) || text(cell('ERP CUSTOMER')),
    itemNumber: required('Item Number', text(cell('Item Number'))),
    itemDescription: text(cell('Item Description')),
    quantity,
    unit: text(cell('U/M')),
    unitPrice,
    litersPerUnit,
  };
  return errors.length ? { line: null, errors } : { line, errors };
}

/** An invoice no. as matched: trimmed, upper case. */
export const documentKey = (s: string) => s.trim().toUpperCase();
/** An item as matched: ERIC6's "-O" suffix and leading zeros of all-digit codes dropped (as on the deposit report). */
export const soItemKey = (s: string) => {
  const t = s.trim().toUpperCase().replace(/-O$/, '');
  return /^\d+$/.test(t) ? t.replace(/^0+(?=\d)/, '') : t;
};

/** A saved SO line, as the lookup needs it. Later uploads win over earlier ones. */
export interface SalesOrderRef {
  documentNo: string;
  itemNumber: string;
  soNo: string;
  orderDate: string;
  /** Upload time (ISO): the latest upload of an invoice is the one used. */
  uploadedAt: string;
  /** Absent in tests that don't need the SO price. */
  transactionCode?: string;
  unitPrice?: string | null;
  litersPerUnit?: string | null;
}

/**
 * The SO's price of the invoice line's item: per unit, liters in the unit, and per liter; or why there is none.
 * `noLiters`: ERIC6's Liters is 0 for the item (seen on ~4,500 rows of a 2025–26 export); the caller divides by the liters
 * of the deposit line's own packaging (`withPackagingLiters`), as for ERIC6 price list SRPs. `litersFrom` says which.
 */
export type SalesOrderPrice =
  | { unitPrice: string; litersPerUnit: string; perLiter: string; litersFrom: 'SO' | 'PACKAGING' }
  | { unitPrice: string; noLiters: true }
  | { notFound: string };

/** A `noLiters` SO price divided by the liters in the deposit line's packaging (12X1 → 12); none: not found. */
export function withPackagingLiters(price: SalesOrderPrice, packagingLiters: string | null | undefined, item: string): SalesOrderPrice {
  if (!('noLiters' in price)) return price;
  if (!packagingLiters || !D(packagingLiters).gt(0))
    return { notFound: `the Sales Register has no Liters for ${item.trim()}, and the deposit line’s packaging doesn’t give them` };
  return { unitPrice: price.unitPrice, litersPerUnit: D(packagingLiters).toFixed(), perLiter: D(price.unitPrice).div(D(packagingLiters)).toFixed(), litersFrom: 'PACKAGING' };
}

export type SalesOrderMatch =
  | { found: true; soNo: string; orderDate: string; price: SalesOrderPrice }
  | { found: false; reason: string };

/**
 * The SO of each invoice line: the latest upload that has the invoice; in it, the row with the same item, else the
 * invoice's only SO date (CU010: one SO per invoice). Several SO dates and no row for the item: not found (never a guess).
 */
export function indexSalesOrders(refs: readonly SalesOrderRef[]): (invoiceNo: string, itemNumber: string) => SalesOrderMatch {
  const byDoc = new Map<string, SalesOrderRef[]>();
  for (const r of refs) {
    const k = documentKey(r.documentNo);
    const list = byDoc.get(k) ?? byDoc.set(k, []).get(k)!;
    list.push(r);
  }
  return (invoiceNo, itemNumber) => {
    const all = byDoc.get(documentKey(invoiceNo));
    if (!all?.length) return { found: false, reason: `invoice ${invoiceNo.trim()} isn’t in any Sales Register (CU010) upload` };
    const latest = all.reduce((a, b) => (b.uploadedAt > a.uploadedAt ? b : a)).uploadedAt;
    const rows = all.filter((r) => r.uploadedAt === latest);
    const item = soItemKey(itemNumber);
    const forItem = rows.filter((r) => soItemKey(r.itemNumber) === item);
    const pool = forItem.length ? forItem : rows;
    const sos = [...new Map(pool.map((r) => [`${r.soNo}|${r.orderDate}`, r])).values()];
    if (sos.length === 1) return { found: true, soNo: sos[0]!.soNo, orderDate: sos[0]!.orderDate, price: soPrice(invoiceNo, itemNumber, forItem) };
    const list = sos.map((s) => `${s.soNo} (${s.orderDate})`).join(', ');
    return { found: false, reason: `invoice ${invoiceNo.trim()} has several SOs${forItem.length ? ` for ${itemNumber.trim()}` : ''}: ${list}` };
  };
}

/**
 * The SO unit price of an invoice's item (rules SO_PRICE, the PL channel's SRP): its rows in the Sales Register, credit
 * memos left out. One price and liters per unit: the price ÷ the liters. None, or several different ones: not found
 * (never a guess).
 */
function soPrice(invoiceNo: string, itemNumber: string, rows: readonly SalesOrderRef[]): SalesOrderPrice {
  const where = `${itemNumber.trim()} on invoice ${invoiceNo.trim()}`;
  const sold = rows.filter((r) => r.transactionCode?.toUpperCase() !== 'CM');
  if (!sold.length) return { notFound: `${where} isn’t in the Sales Register` };
  if (sold.some((r) => !r.unitPrice)) return { notFound: `no UNIT PRICE for ${where} in the Sales Register (upload it again)` };
  const liters = (r: SalesOrderRef) => (r.litersPerUnit && D(r.litersPerUnit).gt(0) ? D(r.litersPerUnit).toFixed() : '0');
  const prices = [...new Map(sold.map((r) => [`${D(r.unitPrice!).toFixed()}|${liters(r)}`, r])).values()];
  if (prices.length > 1)
    return { notFound: `${where} has several SO prices: ${prices.map((r) => `₱${D(r.unitPrice!).toFixed(2)} / ${liters(r)} L`).join(', ')}` };
  const r = prices[0]!;
  const unitPrice = D(r.unitPrice!).toFixed();
  if (liters(r) === '0') return { unitPrice, noLiters: true };
  return { unitPrice, litersPerUnit: liters(r), perLiter: D(unitPrice).div(D(liters(r))).toFixed(), litersFrom: 'SO' };
}
