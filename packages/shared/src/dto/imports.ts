import { z } from 'zod';
import { CHANNELS, COLLECTION_STATUSES, IMPORT_TYPES, type ImportType } from '../enums';
import { D } from '../money';
import { cellToIsoDate } from '../zod';

/**
 * Logical import fields. A column mapping (ImportMapping.columns) maps each field to one
 * or more header aliases found in the ERIC6 export. The real ERIC6 headers aren't known
 * yet, so this is config-driven: edit the mapping, not the code.
 */
export interface ImportFieldDef {
  field: string;
  label: string;
  required: boolean;
  kind: 'string' | 'int' | 'decimal' | 'date' | 'bool' | 'enum';
  help?: string;
}

export const SALES_FIELDS: ImportFieldDef[] = [
  { field: 'invoiceNo', label: 'Invoice No', required: true, kind: 'string' },
  { field: 'lineNo', label: 'Line No', required: false, kind: 'int', help: "If absent: assigned in the file's row order, per invoice" },
  { field: 'invoiceDate', label: 'Invoice Date', required: true, kind: 'date' },
  { field: 'customerCode', label: 'Customer Code', required: false, kind: 'string', help: 'ERIC6 customer code; must exist in Customers. Required if Customer Name is absent' },
  { field: 'customerName', label: 'Customer Name', required: false, kind: 'string', help: 'Matched by exact name (case-insensitive) if Customer Code is absent' },
  { field: 'productCode', label: 'Product Code', required: true, kind: 'string', help: 'ERIC6 item code; must exist in Products' },
  { field: 'qty', label: 'Quantity', required: true, kind: 'decimal' },
  { field: 'unitPrice', label: 'Unit Price', required: false, kind: 'decimal', help: 'Required if Amount is absent' },
  { field: 'lineAmount', label: 'Amount', required: false, kind: 'decimal', help: 'Line total. If Unit Price is absent: Unit Price = Amount ÷ Quantity' },
  { field: 'statedTermDays', label: 'Terms (days)', required: false, kind: 'int', help: '0 = COD. If absent: the line is held as an exception (UNMAPPED_STATED_TERM) until Finance provides it' },
  { field: 'liters', label: 'Liters', required: false, kind: 'decimal', help: 'If absent: qty × product liters/unit' },
  { field: 'pricelistPrice', label: 'Pricelist Price (SRP)', required: false, kind: 'decimal', help: 'If absent: looked up from Pricelists by invoice date' },
  { field: 'approvedStandardDiscount', label: 'Approved Std Discount', required: false, kind: 'bool' },
  { field: 'invoiceTotal', label: 'Invoice Total', required: false, kind: 'decimal', help: 'Gross invoice amount used for the full-collection test' },
  { field: 'channel', label: 'Channel', required: false, kind: 'enum', help: 'Overrides the customer master' },
  { field: 'asCode', label: 'AS Code', required: false, kind: 'string', help: 'Overrides the customer master' },
  { field: 'ssCode', label: 'SS Code', required: false, kind: 'string' },
  { field: 'smCode', label: 'SM Code', required: false, kind: 'string' },
];

export const COLLECTION_FIELDS: ImportFieldDef[] = [
  { field: 'invoiceNo', label: 'Invoice No', required: true, kind: 'string' },
  { field: 'reference', label: 'OR / CR No', required: true, kind: 'string' },
  { field: 'checkNo', label: 'Check No', required: false, kind: 'string', help: 'Blank for cash' },
  { field: 'amount', label: 'Amount Applied', required: true, kind: 'decimal' },
  { field: 'clearedDate', label: 'Cleared Date', required: false, kind: 'date', help: 'Blank = not yet cleared (PDC / pending)' },
  { field: 'status', label: 'Status', required: false, kind: 'enum', help: 'CLEARED / PENDING / BOUNCED. Default: CLEARED if cleared date present, else PENDING' },
  { field: 'paymentDate', label: 'Payment Date', required: false, kind: 'date' },
];

/**
 * The one "Collection Import": a raw ERP export carries sales fields and collection fields on the
 * same row (Item Description, OR/CR Date, OR No. etc. all alongside the invoice line), so a single
 * upload creates both SalesInvoiceLine and Collection records. Replaces the separate SALES and
 * COLLECTIONS imports (SALES_FIELDS/COLLECTION_FIELDS above are kept only so historical SALES
 * batches and mappings still render; nothing new is created with that shape).
 */
export const COLLECTION_IMPORT_FIELDS: ImportFieldDef[] = [
  { field: 'invoiceNo', label: 'Invoice No', required: true, kind: 'string' },
  { field: 'lineNo', label: 'Line No', required: false, kind: 'int', help: "If absent: assigned in the file's row order, per invoice" },
  { field: 'invoiceDate', label: 'Invoice Date', required: true, kind: 'date' },
  { field: 'customerCode', label: 'Customer Code', required: false, kind: 'string', help: 'ERIC6 customer code; must exist in Customers. Required if Customer Name is absent' },
  { field: 'customerName', label: 'Customer Name', required: false, kind: 'string', help: 'Matched by exact name (case-insensitive) if Customer Code is absent' },
  { field: 'productCode', label: 'Product Code', required: true, kind: 'string', help: 'ERIC6 item code; must exist in Products' },
  { field: 'itemDescription', label: 'Item Description', required: true, kind: 'string', help: 'Used to derive packaging and liters (Quantity × packaging multiplier)' },
  { field: 'qty', label: 'Quantity', required: true, kind: 'decimal' },
  { field: 'unitPrice', label: 'Unit Price', required: false, kind: 'decimal', help: 'Required if Amount is absent' },
  { field: 'lineAmount', label: 'Amount', required: false, kind: 'decimal', help: 'Line total. If Unit Price is absent: Unit Price = Amount ÷ Quantity' },
  { field: 'statedTermDays', label: 'Terms (days)', required: false, kind: 'int', help: '0 = COD. If absent: the line is held as an exception (UNMAPPED_STATED_TERM) until Finance provides it' },
  { field: 'liters', label: 'Liters', required: false, kind: 'decimal', help: 'If absent: derived from Item Description (packaging) × Quantity' },
  { field: 'pricelistPrice', label: 'Pricelist Price (SRP)', required: false, kind: 'decimal', help: 'If absent: looked up from Pricelists by invoice date' },
  { field: 'approvedStandardDiscount', label: 'Approved Std Discount', required: false, kind: 'bool' },
  { field: 'invoiceTotal', label: 'Invoice Total', required: false, kind: 'decimal', help: 'Gross invoice amount used for the full-collection test' },
  { field: 'channel', label: 'Channel', required: false, kind: 'enum', help: 'Overrides the customer master' },
  { field: 'salesman', label: 'Salesman', required: false, kind: 'string', help: '"AS / SS / SM" joined by "/"; each part is matched against People (name or alias). Unmatched text (e.g. "In House") falls through to the Customer master' },
  { field: 'asCode', label: 'AS Code', required: false, kind: 'string', help: 'Overrides both the customer master and the Salesman column' },
  { field: 'ssCode', label: 'SS Code', required: false, kind: 'string' },
  { field: 'smCode', label: 'SM Code', required: false, kind: 'string' },
  { field: 'reference', label: 'OR / CR No', required: false, kind: 'string', help: 'Together with OR / CR Date: creates a Collection for this invoice (full amount of its lines in this file)' },
  { field: 'collectionDate', label: 'OR / CR Date', required: false, kind: 'date' },
];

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

export const FIELDS_BY_TYPE: Record<ImportType, ImportFieldDef[]> = {
  SALES: SALES_FIELDS,
  COLLECTIONS: COLLECTION_IMPORT_FIELDS,
  PRICELIST: PRICELIST_FIELDS,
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

export const CreateImportDto = z.object({
  type: z.enum(IMPORT_TYPES),
  mappingId: z.string().uuid().optional(),
});

// ---------- row validation ----------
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

const requiredDecimal = (label: string, dp = 4) =>
  decimalCell(label, dp).refine((v) => v !== null, { message: `${label} is required` });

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

const intCell = (label: string, required: boolean) =>
  z.unknown().transform((v, ctx) => {
    if (v === null || v === undefined || String(v).trim() === '') {
      if (required) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${label} is required` });
        return z.NEVER;
      }
      return null;
    }
    const s = String(v).trim().replace(/\s*days?$/i, '');
    if (/^COD$/i.test(s)) return 0;
    if (!/^\d+$/.test(s)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${label}: expected a whole number (${String(v)})` });
      return z.NEVER;
    }
    return Number.parseInt(s, 10);
  });

export function boolCell(trueValues: string[]) {
  return z.unknown().transform((v) => {
    if (v === true) return true;
    if (v === null || v === undefined || v === false) return false;
    return trueValues.map((t) => t.toUpperCase()).includes(String(v).trim().toUpperCase());
  });
}

const enumCell = <T extends readonly [string, ...string[]]>(label: string, values: T) =>
  z.unknown().transform((v, ctx) => {
    if (v === null || v === undefined || String(v).trim() === '') return null;
    const s = String(v).trim().toUpperCase();
    if (!(values as readonly string[]).includes(s)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${label}: "${String(v)}" is not one of ${values.join(', ')}` });
      return z.NEVER;
    }
    return s as T[number];
  });

export function salesRowSchema(trueValues: string[]) {
  return z
    .object({
      invoiceNo: stringCell('Invoice No', true),
      lineNo: intCell('Line No', false),
      invoiceDate: dateCell('Invoice Date', true),
      customerCode: stringCell('Customer Code', false),
      customerName: stringCell('Customer Name', false),
      productCode: stringCell('Product Code', true),
      qty: requiredDecimal('Quantity'),
      unitPrice: decimalCell('Unit Price'),
      lineAmount: decimalCell('Amount'),
      statedTermDays: intCell('Terms', false),
      liters: decimalCell('Liters'),
      pricelistPrice: decimalCell('Pricelist Price'),
      approvedStandardDiscount: boolCell(trueValues),
      invoiceTotal: decimalCell('Invoice Total'),
      channel: enumCell('Channel', CHANNELS),
      asCode: stringCell('AS Code', false),
      ssCode: stringCell('SS Code', false),
      smCode: stringCell('SM Code', false),
    })
    .transform((r, ctx) => {
      if (!r.customerCode && !r.customerName) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['customerCode'], message: 'Customer Code or Customer Name is required' });
      }
      let unitPrice = r.unitPrice;
      if (unitPrice === null) {
        if (r.lineAmount === null) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['unitPrice'], message: 'Unit Price or Amount is required' });
        } else if (r.qty !== null && D(r.qty).gt(0)) {
          unitPrice = D(r.lineAmount).div(D(r.qty)).toFixed(4);
        } else {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['unitPrice'], message: 'Cannot derive Unit Price from Amount: Quantity is zero' });
        }
      }
      if (unitPrice !== null && D(unitPrice).isNegative()) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['unitPrice'], message: 'Unit Price cannot be negative' });
      }
      return { ...r, unitPrice };
    });
}
export type SalesRow = z.infer<ReturnType<typeof salesRowSchema>>;

/** Splits a "AS / SS / SM" Salesman column on "/"; blank segments are null. */
export function splitSalesman(raw: string | null): { as: string | null; ss: string | null; sm: string | null } {
  const [as, ss, sm] = (raw ?? '').split('/').map((s) => s.trim() || null);
  return { as: as ?? null, ss: ss ?? null, sm: sm ?? null };
}

export function collectionImportRowSchema(trueValues: string[]) {
  return z
    .object({
      invoiceNo: stringCell('Invoice No', true),
      lineNo: intCell('Line No', false),
      invoiceDate: dateCell('Invoice Date', true),
      customerCode: stringCell('Customer Code', false),
      customerName: stringCell('Customer Name', false),
      productCode: stringCell('Product Code', true),
      itemDescription: stringCell('Item Description', true),
      qty: requiredDecimal('Quantity'),
      unitPrice: decimalCell('Unit Price'),
      lineAmount: decimalCell('Amount'),
      statedTermDays: intCell('Terms', false),
      liters: decimalCell('Liters'),
      pricelistPrice: decimalCell('Pricelist Price'),
      approvedStandardDiscount: boolCell(trueValues),
      invoiceTotal: decimalCell('Invoice Total'),
      channel: enumCell('Channel', CHANNELS),
      salesman: stringCell('Salesman', false),
      asCode: stringCell('AS Code', false),
      ssCode: stringCell('SS Code', false),
      smCode: stringCell('SM Code', false),
      reference: stringCell('OR / CR No', false),
      collectionDate: dateCell('OR / CR Date', false),
    })
    .transform((r, ctx) => {
      if (!r.customerCode && !r.customerName) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['customerCode'], message: 'Customer Code or Customer Name is required' });
      }
      let unitPrice = r.unitPrice;
      if (unitPrice === null) {
        if (r.lineAmount === null) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['unitPrice'], message: 'Unit Price or Amount is required' });
        } else if (r.qty !== null && D(r.qty).gt(0)) {
          unitPrice = D(r.lineAmount).div(D(r.qty)).toFixed(4);
        } else {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['unitPrice'], message: 'Cannot derive Unit Price from Amount: Quantity is zero' });
        }
      }
      if (unitPrice !== null && D(unitPrice).isNegative()) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['unitPrice'], message: 'Unit Price cannot be negative' });
      }
      return { ...r, unitPrice };
    });
}
export type CollectionImportRow = z.infer<ReturnType<typeof collectionImportRowSchema>>;

export function collectionRowSchema() {
  return z
    .object({
      invoiceNo: stringCell('Invoice No', true),
      reference: stringCell('OR / CR No', true),
      checkNo: stringCell('Check No', false),
      amount: requiredDecimal('Amount'),
      clearedDate: dateCell('Cleared Date', false),
      status: enumCell('Status', COLLECTION_STATUSES),
      paymentDate: dateCell('Payment Date', false),
    })
    .transform((r) => ({ ...r, status: r.status ?? (r.clearedDate ? 'CLEARED' : 'PENDING') }))
    .superRefine((r, ctx) => {
      if (r.status === 'CLEARED' && !r.clearedDate) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['clearedDate'], message: 'CLEARED payments need a cleared date' });
      }
      if (r.amount !== null && !D(r.amount).gt(0)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['amount'], message: 'Amount must be > 0' });
      }
    });
}
export type CollectionRow = z.infer<ReturnType<typeof collectionRowSchema>>;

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

/** A stored ERIC6 price list row (Price List Items → Saved prices). Prices are 5 dp strings. */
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
}

export interface ErpPriceListSummary {
  name: string;
  rowCount: number;
  latestEffectiveFrom: string;
}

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
  /** Price list imports (single-batch view only): rows that add a new item / change an item already saved. */
  newCount?: number;
  updatedCount?: number;
}
