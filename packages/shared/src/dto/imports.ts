import { z } from 'zod';
import type { ReportAgent, ReportCells, ReportSelectionStats } from '../collection-report';
import { IMPORT_TYPES, type ImportType } from '../enums';
import { D, isDecimalString, type Decimal } from '../money';
import { cellToIsoDate, zYearMonth } from '../zod';

/**
 * Two kinds of upload:
 *  - COLLECTIONS: ERIC6's raw deposit collection report (the `Page 1` sheet, headers in RAW_REPORT_HEADERS),
 *    exactly as exported. Fixed format, no column mapping. The system builds Finance's monthly sheet from it
 *    (packages/shared/src/collection-report.ts).
 *  - PRICELIST: the ERIC6 "Price List Item" export (Price Lists page). Read through a column mapping
 *    (ImportMapping.config), previewed, then committed into ErpPriceListItem.
 *  - SALES_ORDERS: ERIC6's Sales Register by invoice (CU010, legacy .xls), fixed format: each invoice line's Sales
 *    Order and SO date, for the SRP date (packages/shared/src/sales-orders.ts). In use as soon as it is read.
 * SALES is retired: no new uploads; older batches stay listed.
 */

/** A logical field of a mapped import; ImportMapping.columns maps it to header aliases in the export. */
export interface ImportFieldDef {
  field: string;
  label: string;
  required: boolean;
  kind: 'string' | 'int' | 'decimal' | 'date' | 'bool' | 'enum';
  help?: string;
}

/** ERIC6 "Price List Item" export: one price per price list + item + unit of measure + effective date. */
export const PRICELIST_FIELDS: ImportFieldDef[] = [
  { field: 'priceList', label: 'Price List', required: true, kind: 'string', help: 'ERIC6 price list description, e.g. SAMPLE SRP' },
  { field: 'itemCode', label: 'Item Number', required: true, kind: 'string', help: 'ERIC6 item number' },
  { field: 'itemDescription', label: 'Item Description', required: false, kind: 'string' },
  { field: 'effectiveFrom', label: 'Effective From', required: true, kind: 'date' },
  { field: 'unit', label: 'U/M', required: true, kind: 'string', help: 'Unit of measure the price is for (BOX, PAIL, DRUM…)' },
  { field: 'unitPrice', label: 'Unit Price', required: true, kind: 'decimal', help: 'Kept to 5 decimal places, as in ERIC6' },
  { field: 'discount1', label: 'Discount 1', required: false, kind: 'decimal' },
  { field: 'discount2', label: 'Discount 2', required: false, kind: 'decimal' },
  { field: 'discount3', label: 'Discount 3', required: false, kind: 'decimal' },
  { field: 'priceBreak', label: 'Price Break', required: false, kind: 'bool' },
  { field: 'remarks', label: 'Remarks', required: false, kind: 'string' },
];

/** Mapped fields per import type. COLLECTIONS and MASTER_DATA have fixed formats (no mapping); SALES is retired. */
export const FIELDS_BY_TYPE: Record<ImportType, ImportFieldDef[]> = {
  SALES: [],
  COLLECTIONS: [],
  PRICELIST: PRICELIST_FIELDS,
  MASTER_DATA: [],
  SALES_ORDERS: [],
};

/** Decimal places kept for ERIC6 price list prices and discounts (ERIC6 shows 5, e.g. 12.34567). */
export const PRICELIST_DP = 5;

export const ImportMappingConfig = z.object({
  /** Worksheet name or 1-based index. Default: first sheet. */
  sheet: z.union([z.string(), z.number().int().min(1)]).optional(),
  /** 1-based header row. */
  headerRow: z.number().int().min(1).default(1),
  /** field → header aliases (case/space-insensitive match). */
  columns: z.record(z.string(), z.array(z.string()).min(1)),
  /** Values like 'Y', 'YES', 'TRUE', '1' count as true for bool fields. */
  trueValues: z.array(z.string()).default(['Y', 'YES', 'TRUE', '1', 'X']),
});
export type ImportMappingConfig = z.infer<typeof ImportMappingConfig>;

/** POST /imports form fields. Without a type, the upload is the deposit collection report. */
export const CreateImportDto = z.object({
  type: z.enum(IMPORT_TYPES).default('COLLECTIONS'),
  mappingId: z.string().uuid().optional(),
});

// ---------- price list row validation ----------
const decimalCell = (label: string, dp = 4) =>
  z.unknown().transform((v, ctx) => {
    try {
      const d = D.fromExcel(v, dp);
      if (d === null) return null;
      return d.toFixed(dp);
    } catch {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${label}: not a number (${String(v)})` });
      return z.NEVER;
    }
  });

const requiredDecimal = (label: string, dp = 4) => decimalCell(label, dp).refine((v) => v !== null, { message: `${label} is required` });

const dateCell = (label: string, required: boolean) =>
  z.unknown().transform((v, ctx) => {
    const iso = cellToIsoDate(v);
    if (iso === null && v !== null && v !== undefined && v !== '') {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${label}: unrecognised date "${String(v)}"` });
      return z.NEVER;
    }
    if (iso === null && required) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${label} is required` });
      return z.NEVER;
    }
    return iso;
  });

const stringCell = (label: string, required: boolean) =>
  z.unknown().transform((v, ctx) => {
    const s = v === null || v === undefined ? '' : String(typeof v === 'object' && 'result' in (v as object) ? (v as { result: unknown }).result : v).trim();
    if (!s && required) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${label} is required` });
      return z.NEVER;
    }
    return s || null;
  });

export function boolCell(trueValues: string[]) {
  return z.unknown().transform((v) => {
    if (v === true) return true;
    if (v === null || v === undefined || v === false) return false;
    return trueValues.map((t) => t.toUpperCase()).includes(String(v).trim().toUpperCase());
  });
}

export function priceListRowSchema(trueValues: string[]) {
  return z
    .object({
      priceList: stringCell('Price List', true),
      itemCode: stringCell('Item Number', true),
      itemDescription: stringCell('Item Description', false),
      effectiveFrom: dateCell('Effective From', true),
      unit: stringCell('U/M', true),
      unitPrice: requiredDecimal('Unit Price', PRICELIST_DP),
      discount1: decimalCell('Discount 1', PRICELIST_DP),
      discount2: decimalCell('Discount 2', PRICELIST_DP),
      discount3: decimalCell('Discount 3', PRICELIST_DP),
      priceBreak: boolCell(trueValues),
      remarks: stringCell('Remarks', false),
    })
    .superRefine((r, ctx) => {
      for (const k of ['unitPrice', 'discount1', 'discount2', 'discount3'] as const) {
        const v = r[k];
        if (v !== null && D(v).isNegative()) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [k], message: `${k === 'unitPrice' ? 'Unit Price' : `Discount ${k.slice(-1)}`} cannot be negative` });
      }
    });
}
export type PriceListRow = z.infer<ReturnType<typeof priceListRowSchema>>;

/** A stored ERIC6 price list row (Price Lists → Saved prices). Prices are 5 dp strings. */
export interface ErpPriceListItemView {
  id: string;
  priceList: string;
  itemCode: string;
  itemDescription: string | null;
  unit: string;
  effectiveFrom: string;
  unitPrice: string;
  discount1: string;
  discount2: string;
  discount3: string;
  priceBreak: boolean;
  remarks: string | null;
  /** Set when the unit price was last changed by hand in the app (Saved prices → Edit). */
  edited: ErpPriceEdit | null;
}

/** A unit price changed by hand: what it was before, who changed it and when. */
export interface ErpPriceEdit {
  from: string;
  by: string;
  at: string;
}

const TYPED_PRICE_RE = /^(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/;
const PRICE_LIMIT = D('10000000000000'); // Decimal(18,5): 13 digits before the point

/** A price typed by a person: "1800", "1,800.50" or "₱12.34567". Throws a message to show when it isn't one. */
export function parseListPrice(text: string): Decimal {
  const s = text.trim().replace(/^₱\s*/, '');
  if (s === '') throw new Error('Enter a price');
  if (s.startsWith('-')) throw new Error('A price cannot be negative');
  if (!TYPED_PRICE_RE.test(s)) throw new Error('Enter a number like 1800 or 1,800.50');
  const d = D(s.replace(/,/g, ''));
  if (d.decimalPlaces() > PRICELIST_DP) throw new Error(`Use at most ${PRICELIST_DP} decimal places`);
  if (d.gte(PRICE_LIMIT)) throw new Error('The price is too large');
  return d;
}

const zListPrice = z.string().transform((v, ctx) => {
  try {
    return parseListPrice(v).toFixed(PRICELIST_DP);
  } catch (e) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: e instanceof Error ? e.message : 'Not a price' });
    return z.NEVER;
  }
});

/** PUT /rates/erp-price-lists/items/:id/price. `was` is the price on screen; a newer saved price is not overwritten. */
export const UpdateListPriceDto = z.object({ unitPrice: zListPrice, was: zListPrice });
export type UpdateListPriceDto = z.infer<typeof UpdateListPriceDto>;

/** Price lists that belong together, read from their names: a product line (every PLATINUM list) or a list and its DRO copy. */
export interface PriceListGroup {
  key: string;
  label: string;
  /** Lists in several versions: a product line (e.g. PLATINUM) or a customer with 30D, 5%… copies. Otherwise a list with its DRO copy, or on its own. */
  productLine: boolean;
}

export interface ErpPriceListSummary {
  name: string;
  /** Every price list is in exactly one group. */
  group: PriceListGroup;
  rowCount: number;
  latestEffectiveFrom: string;
}

// ---------- batches ----------
export interface ImportRowError {
  rowNo: number;
  field?: string;
  message: string;
}

export interface ImportBatchView {
  id: string;
  type: ImportType;
  fileName: string;
  status: string;
  rowCount: number;
  validCount: number;
  errorCount: number;
  duplicateCount: number;
  uploadedBy: string;
  createdAt: string;
  committedAt: string | null;
  errors: ImportRowError[];
  /** Deposit collection uploads: how the report lines were selected. null for every other upload. */
  reportStats: ReportSelectionStats | null;
  /** Price list imports (single-batch view only): rows that add a new item / change an item already saved. */
  newCount?: number;
  updatedCount?: number;
}

// ---------- the deposit collection report ----------
export const ReportQuery = z.object({ month: zYearMonth.optional() });

/** One row of the generated sheet as the API returns it. */
export interface ReportRowView extends ReportCells {
  id: string;
  sourceRowNo: number;
  excluded: boolean;
  note: string | null;
  /** Quantity / Amount as exported, before Finance's adjustments. */
  originalQuantity: string;
  originalAmount: string;
  adjusted: boolean;
  adjustedAt: string | null;
}

/** One credit memo (deduction) as the API returns it: the CM row as exported, never part of the sheet. */
export interface CreditMemoView {
  id: string;
  sourceRowNo: number;
  invoiceDate: string;
  invoiceNo: string;
  customerName: string;
  itemNumber: string;
  itemDescription: string;
  /** Decimal strings, as exported (positive). */
  quantity: string;
  packaging: string;
  volume: string;
  amount: string;
  /** 'YYYY-MM-DD': the row's OR/CR Date. */
  cmDate: string;
  /** The row's OR No. (starts with "CM"). */
  cmNo: string;
  as: string;
  ss: string;
  sm: string;
  priceList: string;
}

export interface ReportView {
  batchId: string;
  fileName: string;
  /** 'YYYY-MM' shown. */
  month: string | null;
  /** Finance's sheet name for the month, e.g. 'JUNE 2026'. */
  sheetName: string;
  /** Every month with sheet rows or credit memos. */
  months: { month: string; rows: number; creditMemos: number }[];
  rows: ReportRowView[];
  /** The AGENT / TYPE side list (columns R–S of the sheet). */
  agents: ReportAgent[];
  totals: { rows: number; quantity: string; volume: string; amount: string; official: string; adjustedRows: number; excludedRows: number };
  /** The month's credit memos (by CM date), kept apart from the sheet. */
  creditMemos: CreditMemoView[];
  creditMemoTotals: { rows: number; quantity: string; volume: string; amount: string };
}

const optDecimal = z
  .union([z.string().trim(), z.null()])
  .refine((v) => v === null || v === '' || isDecimalString(v), { message: 'Must be a number, e.g. "1234.50"' })
  .transform((v) => (v === null || v === '' ? null : v));

/** Finance's manual adjustment of one report line. null / '' clears an adjustment (back to the export's value). */
export const AdjustReportLineDto = z.object({
  quantity: optDecimal.optional(),
  amount: optDecimal.optional(),
  excluded: z.boolean().optional(),
  note: z.string().trim().max(1000).nullable().optional(),
});
export type AdjustReportLineDto = z.infer<typeof AdjustReportLineDto>;

/** Replaces the whole AGENT / TYPE list, in order. */
export const ReportAgentsDto = z.object({
  agents: z
    .array(z.object({ name: z.string().min(1).max(300), type: z.string().trim().min(1).max(50) }))
    .max(5000)
    .refine((a) => a.every((x) => x.name.trim() !== ''), { message: 'AGENT names cannot be blank' }),
});
export type ReportAgentsDto = z.infer<typeof ReportAgentsDto>;
