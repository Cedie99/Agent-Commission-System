import { z } from 'zod';
import { CHANNELS, COMMISSION_TYPES, SALES_STRUCTURES, TP_TYPES, type Channel, type CommissionType, type SalesStructure, type TpType } from '../enums';
import { MASTER_LISTS, type MasterChange, type MasterList } from '../master-data';
import { isDecimalString } from '../money';
import type { PriceFilePlan } from '../price-list-file';
import { zIsoDate } from '../zod';
import type { ImportBatchView } from './imports';

// ───────────── the master data import ─────────────

export const CommitMasterDataDto = z.object({
  lists: z.array(z.enum(MASTER_LISTS)).min(1, 'Choose at least one list'),
  /** Customers' new and changed assignments apply from this date. */
  customersEffectiveFrom: zIsoDate,
  pricelistEffectiveFrom: zIsoDate,
  pricelistName: z.string().trim().min(1).max(120),
});
export type CommitMasterDataDto = z.infer<typeof CommitMasterDataDto>;

export type MasterRowChange = MasterChange | 'DUPLICATE';

export interface MasterListSummary {
  list: MasterList;
  sheet: string;
  /** false: the sheet isn't in the file. */
  found: boolean;
  rows: number;
  NEW: number;
  UPDATED: number;
  UNCHANGED: number;
  DUPLICATE: number;
  /** Rows (not duplicates) with at least one issue. */
  withIssues: number;
}

export interface MasterImportCommit {
  lists: MasterList[];
  customersEffectiveFrom: string;
  pricelistEffectiveFrom: string;
  pricelistName: string;
  /** Records added / changed per list. */
  added: Partial<Record<MasterList, number>>;
  updated: Partial<Record<MasterList, number>>;
}

export interface MasterImportView {
  batch: ImportBatchView;
  lists: MasterListSummary[];
  /** Agent codes the file uses (AS / SS / SM, TP and SC codenames) that match no person's code or alias. */
  unknownAgentCodes: { code: string; uses: number }[];
  commit: MasterImportCommit | null;
}

export const MasterRowsQuery = z.object({
  list: z.enum(MASTER_LISTS),
  filter: z.enum(['all', 'NEW', 'UPDATED', 'UNCHANGED', 'DUPLICATE', 'issues']).default('all'),
  q: z.string().trim().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(500).default(100),
});
export type MasterRowsQuery = z.infer<typeof MasterRowsQuery>;

export interface MasterRowView {
  id: string;
  list: MasterList;
  sheetRow: number;
  key: string;
  change: MasterRowChange;
  /** For UPDATED: "Channel: DL → EU". For DUPLICATE: which row is used instead. */
  changes: string[];
  issues: string[];
  /** The parsed record (CustomerRecord, PersonRecord, PricelistItemRecord, TpfRecord or ScRecord). */
  record: Record<string, unknown>;
}

// ───────────── customers ─────────────

const zCode = z
  .string()
  .trim()
  .min(1, 'Required ("IH" for in-house)')
  .max(60)
  .transform((s) => s.toUpperCase().replace(/\s+/g, ' '));
const zAmount = z
  .string()
  .trim()
  .refine((s) => isDecimalString(s), { message: 'Must be a number, e.g. "2.50"' });

export const CustomerVersionDto = z.object({
  effectiveFrom: zIsoDate,
  channel: z.enum(CHANNELS),
  asCode: zCode,
  ssCode: zCode,
  smCode: zCode,
  structure: z.enum(SALES_STRUCTURES),
  commissionType: z.enum(COMMISSION_TYPES),
  withTp: z.boolean().default(false),
  note: z.string().trim().max(500).nullable().optional(),
});
export type CustomerVersionDto = z.infer<typeof CustomerVersionDto>;

export const CustomerInfoDto = z.object({
  name: z.string().trim().min(1).max(300),
  customerNo: z.string().trim().max(40).nullable().optional(),
  sinceYear: z.number().int().min(1900).max(2100).nullable().optional(),
  active: z.boolean().default(true),
});
export type CustomerInfoDto = z.infer<typeof CustomerInfoDto>;

export const CreateCustomerDto = CustomerInfoDto.extend({ assignment: CustomerVersionDto });
export type CreateCustomerDto = z.infer<typeof CreateCustomerDto>;

export const CustomersQuery = z.object({
  q: z.string().trim().optional(),
  channel: z.enum(CHANNELS).optional(),
  structure: z.enum(SALES_STRUCTURES).optional(),
  /** An agent code in any of AS / SS / SM. */
  agent: z.string().trim().optional(),
  /** Customers whose current assignment is missing a channel, structure or comm type. */
  incomplete: z.enum(['true', 'false']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(500).default(100),
});
export type CustomersQuery = z.infer<typeof CustomersQuery>;

export interface CustomerVersionView {
  id: string;
  effectiveFrom: string;
  channel: Channel | null;
  asCode: string;
  ssCode: string;
  smCode: string;
  structure: SalesStructure | null;
  commissionType: CommissionType | null;
  withTp: boolean;
  note: string | null;
  /** 'Import' (with the file name) or the user who entered it. */
  source: string;
  createdAt: string;
}

export interface CustomerAccountView {
  id: string;
  name: string;
  customerNo: string | null;
  sinceYear: number | null;
  active: boolean;
  /** The latest version (today's assignment). */
  current: CustomerVersionView | null;
  versionCount: number;
}

export interface CustomerAccountDetail extends CustomerAccountView {
  versions: CustomerVersionView[];
}

// ───────────── people (agent codes) ─────────────

export interface AgentCodeUse {
  code: string;
  /** Where it's used: customers' AS / SS / SM, TP agreements, special commissions. */
  customers: number;
  tpf: number;
  sc: number;
}

// ───────────── pricelists ─────────────

export interface ChannelPricelistView {
  id: string;
  name: string;
  effectiveFrom: string;
  note: string | null;
  itemCount: number;
  /** true: saved by a master data import (deleting that upload deletes it too); false: created in the app. */
  imported: boolean;
  createdAt: string;
  createdBy: string | null;
}

/** A new pricelist version from a date, starting as a copy of another version (or empty). */
export const CreatePricelistDto = z.object({
  name: z.string().trim().min(1, 'Required').max(120),
  effectiveFrom: zIsoDate,
  /** The version whose items are copied; null = start empty. */
  copyFromId: z.string().uuid().nullable(),
  note: z.string().trim().max(500).nullable().optional(),
});
export type CreatePricelistDto = z.infer<typeof CreatePricelistDto>;

const zPrice = zAmount.refine((s) => !s.startsWith('-'), { message: "A price can't be negative" }).nullable();
const zChannelPrices = z.object({ EU: zPrice, DL: zPrice, DR: zPrice, TB: zPrice, PL: zPrice, RM: zPrice } satisfies Record<Channel, typeof zPrice>);

/** A pricelist item entered or changed in the app. A blank price is null (never ₱0). */
export const PricelistItemDto = z.object({
  productCode: z.string().trim().min(1, 'Required').max(60),
  description: z.string().trim().max(300).nullable().optional(),
  packaging: z.string().trim().max(120).nullable().optional(),
  /** Per package. */
  prices: zChannelPrices,
  /** A price per liter, used only for a channel with no package price. */
  perLiterTyped: zChannelPrices.partial().nullable().optional(),
  srp: zPrice.optional(),
});
export type PricelistItemDto = z.infer<typeof PricelistItemDto>;

export interface ChannelPricelistItemView {
  id: string;
  productCode: string;
  description: string | null;
  packaging: string | null;
  litersPerPackage: string | null;
  /** Per package. */
  prices: Record<Channel, string | null>;
  /** Per liter (price ÷ liters per package, or the price per liter Finance typed where the package price is blank). */
  perLiter: Record<Channel, string | null>;
  /** The prices per liter Finance typed (used only for a channel with no package price). */
  perLiterTyped: Record<Channel, string | null>;
  srp: string | null;
}

// ───────────── the monthly price list file (price-list-file.ts) ─────────────

/** Form fields sent with the price list file for a preview. */
export const PriceFilePreviewDto = z.object({
  /** The version the new one starts as a copy of; default: the latest. */
  copyFromId: z.string().uuid().optional(),
  /** The new version's date (the packaging table of the rules in force then is used); default: the file's date. */
  effectiveFrom: zIsoDate.optional(),
});
export type PriceFilePreviewDto = z.infer<typeof PriceFilePreviewDto>;

/** Form fields sent with the price list file to create the version the preview showed. */
export const PriceFileImportDto = z.object({
  copyFromId: z.string().uuid().optional(),
  effectiveFrom: zIsoDate,
  name: z.string().trim().min(1, 'Required').max(120),
  note: z.string().trim().max(500).optional(),
  /** From the preview: refused if the file or the saved prices give a different result now. */
  planHash: z.string().regex(/^[0-9a-f]{64}$/),
});
export type PriceFileImportDto = z.infer<typeof PriceFileImportDto>;

export interface PriceFilePreview {
  fileName: string;
  /** The version the new one starts as a copy of (null: there is none yet, so it starts empty). */
  base: ChannelPricelistView | null;
  /** The date the preview was made for. */
  effectiveFrom: string;
  /** The date written in the file (or its name), if any. */
  fileDate: string | null;
  /** The file's name without its extension. */
  suggestedName: string;
  /** A version already saved from effectiveFrom (a new one can't be added on the same date). */
  existing: ChannelPricelistView | null;
  plan: PriceFilePlan;
  planHash: string;
}

export interface PriceFileImportResult {
  pricelist: ChannelPricelistView;
  updated: number;
  added: number;
}

// ───────────── TP agreements and special commissions ─────────────

export const TpfDto = z.object({
  tpfNo: z.string().trim().min(1).max(40),
  entryDate: zIsoDate.nullable().optional(),
  type: z.enum(TP_TYPES),
  invoiceNo: z.string().trim().max(60).nullable().optional(),
  invoiceDate: zIsoDate.nullable().optional(),
  invoiceAmount: zAmount.nullable().optional(),
  customerName: z.string().trim().max(300).nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
  tpName: z.string().trim().max(200).nullable().optional(),
  tpCode: zCode,
  amountPerLiter: zAmount,
  active: z.boolean().default(true),
});
export type TpfDto = z.infer<typeof TpfDto>;

export interface TpfView {
  id: string;
  tpfNo: string;
  entryDate: string | null;
  type: TpType | null;
  invoiceNo: string | null;
  invoiceDate: string | null;
  invoiceAmount: string | null;
  customerName: string | null;
  notes: string | null;
  tpName: string | null;
  tpCode: string;
  amountPerLiter: string | null;
  active: boolean;
  updatedAt: string;
}

export const ScDto = z.object({
  scCode: z.string().trim().min(1).max(40),
  entryDate: zIsoDate.nullable().optional(),
  kind: z.string().trim().max(200).nullable().optional(),
  description: z.string().trim().max(500).nullable().optional(),
  personName: z.string().trim().max(200).nullable().optional(),
  personCode: zCode,
  amountPerLiter: zAmount,
  active: z.boolean().default(true),
});
export type ScDto = z.infer<typeof ScDto>;

export interface ScView {
  id: string;
  scCode: string;
  entryDate: string | null;
  kind: string | null;
  description: string | null;
  personName: string | null;
  personCode: string;
  amountPerLiter: string | null;
  active: boolean;
  updatedAt: string;
}

export const ListQuery = z.object({
  q: z.string().trim().optional(),
  active: z.enum(['true', 'false']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(500).default(100),
});
export type ListQuery = z.infer<typeof ListQuery>;
