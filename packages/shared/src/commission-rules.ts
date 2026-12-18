/**
 * Finance's commission rules (the workbook's `Commission Reference` sheet) as one versioned document:
 * volume rates, price commission rates, SASI, AMSI, the six sales structures, the four approved discounts
 * and the packaging → liters table the pricelist uses. Stored as JSON (decimal STRINGS, never numbers) in
 * CommissionRuleVersion; a change is a new version from a date, never an edit of a version in use.
 *
 * The grace period / day limits of each term are NOT here: they stay in the confidential engine settings.
 */
import { z } from 'zod';
import { CHANNELS, SALES_STRUCTURES, type Channel } from './enums';
import { D, isDecimalString, type Decimal } from './money';
import { zIsoDate } from './zod';

/** Terms as Finance's TERMS table names them. PREPAID = paid before the invoice date. */
export const COMMISSION_TERMS = ['PREPAID', 'COD', 'D30', 'D60', 'D90', 'D120', 'D120_PLUS'] as const;
export type CommissionTerm = (typeof COMMISSION_TERMS)[number];
export const COMMISSION_TERM_LABELS: Record<CommissionTerm, string> = {
  PREPAID: 'Prepaid',
  COD: 'COD',
  D30: '30 days',
  D60: '60 days',
  D90: '90 days',
  D120: '120 days',
  D120_PLUS: '>120 days',
};

/** What a sales structure pays (Commission Reference column T, "COMM CODE"). */
export const COMMISSION_CODES = ['PV_SASI', 'SASI_AMSI', 'AMSI', 'PV', 'NONE'] as const;
export type CommissionCode = (typeof COMMISSION_CODES)[number];
export const COMMISSION_CODE_LABELS: Record<CommissionCode, string> = {
  PV_SASI: 'P&V and SASI',
  SASI_AMSI: 'SASI and AMSI',
  AMSI: 'AMSI',
  PV: 'P&V',
  NONE: 'None',
};

/**
 * The approved standard discounts (the sheet's dropdown columns T–X). Finance's sheet also had MOQ (1.5%); it was
 * dropped in the 2026-12 commission meeting (Finance doesn't use it). A stored MOQ flag or rate is ignored.
 */
export const DISCOUNT_KEYS = ['DR_ONLY', 'PREPAID', 'FCL', 'REGULAR_FCL'] as const;
export type DiscountKey = (typeof DISCOUNT_KEYS)[number];

const zRate = z
  .string()
  .trim()
  .refine((s) => isDecimalString(s) && !D(s).isNegative(), { message: 'Must be a number ≥ 0, e.g. "3.50"' })
  .transform((s) => D(s).toFixed());
/** A rate cell, or null where Finance's table is intentionally blank. */
const zRateCell = zRate.nullable();
/** An object schema with the same schema under each of these keys. */
const keyed = <K extends string, T extends z.ZodTypeAny>(keys: readonly K[], cell: T) => z.object(Object.fromEntries(keys.map((k) => [k, cell])) as { [P in K]: T });

/** `srpFromErpList` value: the SRP is the price in the list the invoice was billed on. */
export const SRP_INVOICE_LIST = 'INVOICE';
/**
 * `srpFromErpList` value: the SRP is the UNIT PRICE of the line's item on its Sales Order (Sales Register upload) ÷ the
 * liters in the unit. PL (private label): "PL = amount in SO, that is the SRP price" (decided 2026-12-14).
 */
export const SRP_SO_PRICE = 'SO_PRICE';

/** `srpDate`: which date an SRP is looked up on. */
export const SRP_DATES = ['SO_DATE', 'INVOICE_DATE'] as const;
export type SrpDate = (typeof SRP_DATES)[number];

export const CommissionRules = z.object({
  /** ₱ per liter. `standard` cells left null by Finance: RM (always Non-Standard) and beyond 120 days. */
  volume: z.object({ standard: keyed(CHANNELS, keyed(COMMISSION_TERMS, zRateCell)), nonStandard: keyed(CHANNELS, keyed(COMMISSION_TERMS, zRate)) }),
  /** Share of the price excess paid as Price Commission, per term (0.8 = 80%). */
  priceRate: keyed(COMMISSION_TERMS, zRate),
  /** SASI: ₱ per liter, per channel. */
  sasiPerLiter: keyed(CHANNELS, zRate),
  /** AMSI: share of the commission base paid to the SS and to the SM (0.5 = 50%). */
  amsi: z.object({ ss: zRate, sm: zRate }),
  /**
   * Where a channel's SRP comes from: the end of an ERIC6 price list name ("DISTRIBUTOR" = the brand lists PLATINUM
   * DISTRIBUTOR, COMET DISTRIBUTOR…), its price in force on the invoice date; null = the channel pricelist. A product
   * that isn't in such a list keeps the channel pricelist's SRP. Missing in older versions: every channel null.
   * `INVOICE` (SRP_INVOICE_LIST): the list the invoice was billed on (the deposit report's Price List column, without its
   * DRO / 6% copy prefix), e.g. a private label customer's own list. `SO_PRICE` (SRP_SO_PRICE): the unit price on the
   * line's Sales Order.
   */
  srpFromErpList: keyed(CHANNELS, z.string().trim().toUpperCase().max(60).nullable().transform((s) => s || null))
    .optional()
    .transform((v) => v ?? (Object.fromEntries(CHANNELS.map((c) => [c, null])) as Record<Channel, string | null>)),
  /** A product that isn't in the channel's ERIC6 list takes its SRP from the invoice's own list. Missing in older versions: false. */
  srpInvoiceListFallback: z
    .boolean()
    .optional()
    .transform((v) => v ?? false),
  /**
   * The date every SRP is looked up on (ERIC6 brand lists, the invoice's own list, the channel pricelist): SO_DATE = the
   * order date of the Sales Order the invoice was billed from (Sales Register upload, CU010), INVOICE_DATE = the invoice
   * date. With SO_DATE, a line whose SO isn't found is held (MISSING_SO_DATE). Missing in saved versions: SO_DATE
   * (decided 2026-12-11).
   */
  srpDate: z
    .enum(SRP_DATES)
    .optional()
    .transform((v) => v ?? 'SO_DATE'),
  /**
   * The channels whose lines can earn a price excess (selling price per liter − SRP per liter); every other channel's
   * price excess is 0 (volume commission only). Missing in saved versions: END USER only (decided 2026-12-16).
   */
  priceExcessChannels: z
    .array(z.enum(CHANNELS))
    .optional()
    .transform((v) => v ?? (['EU'] as Channel[])),
  /**
   * Sales Managers (agent codes) who also take the SS share on their in-house customers: an IH / IH / SM customer of
   * theirs is computed as IH / SM / SM (IH-SS-SM, AMSI). Missing in saved versions: MIKE (M. Santos) and ERIC (E. Onnagan)
   * (decided 2026-12-16; MDOS, JKOS and other IH / IH / SM customers stay unpaid).
   */
  inHouseSmTakesSs: z
    .array(z.string().trim().toUpperCase().min(1).max(60))
    .optional()
    .transform((v) => v ?? ['MIKE', 'ERIC']),
  /**
   * When the SM is also the line's SS (same agent code, e.g. IH / ERIC / ERIC), the SM share isn't paid: that agent gets
   * the SS share only. Finance's workbook does this on every such line (found 2026-12-18). Missing in saved versions: true.
   */
  noSmShareWhenSs: z
    .boolean()
    .optional()
    .transform((v) => v ?? true),
  structures: keyed(SALES_STRUCTURES, z.object({ code: z.enum(COMMISSION_CODES), description: z.string().max(300) })),
  /** Approved discounts: share of the channel SRP × liters (0.06 = 6%). */
  discounts: keyed(DISCOUNT_KEYS, z.object({ label: z.string().trim().min(1).max(60), percent: zRate })),
  /** Packaging → liters per package (Commission Reference "UNIT / CONVERSION"); the pricelist's per-liter prices use it. */
  packaging: z
    .array(z.object({ name: z.string().trim().min(1).max(60), liters: zRate.refine((s) => D(s).gt(0), { message: 'Must be more than 0' }) }))
    .refine((a) => new Set(a.map((p) => packagingKey(p.name))).size === a.length, { message: 'A packaging is listed twice' }),
});
export type CommissionRules = z.infer<typeof CommissionRules>;

/** Packaging names are matched like Excel's VLOOKUP: ignoring case (and here, spacing). */
export const packagingKey = (s: string) => s.trim().toUpperCase().replace(/\s+/g, ' ');

/** Liters in one package of this packaging, or null if the rules don't list it. */
export function litersPerPackage(rules: Pick<CommissionRules, 'packaging'>, packaging: string | null | undefined): Decimal | null {
  if (!packaging?.trim()) return null;
  const key = packagingKey(packaging);
  const hit = rules.packaging.find((p) => packagingKey(p.name) === key);
  return hit ? D(hit.liters) : null;
}

const terms = <P extends string | null>(prepaid: string, cod: string, d30: string, d60: string, d90: string, d120: string, plus: P) => ({
  PREPAID: prepaid,
  COD: cod,
  D30: d30,
  D60: d60,
  D90: d90,
  D120: d120,
  D120_PLUS: plus,
});
const blank = { PREPAID: null, COD: null, D30: null, D60: null, D90: null, D120: null, D120_PLUS: null };

/**
 * Finance's `Commission Reference` sheet (2026_SEPT_OPC_Commissionv.2.xlsx), value for value. The seed
 * stores it as the first version. Two packaging rows look like typos in Finance's table ("BOX (30X60ML)" = 18 L,
 * "CUP (36X50G)" = 0.05) and are kept as Finance has them, because the workbook computes with them.
 */
export const WORKBOOK_COMMISSION_RULES: CommissionRules = {
  volume: {
    standard: {
      EU: terms('4', '4', '3.5', '3', '2.5', '2', null),
      DL: terms('4', '4', '3.5', '3', '2.5', '2', null),
      DR: terms('2', '2', '1.75', '1.5', '1.25', '1', null),
      TB: terms('2', '2', '1.75', '1.5', '1.25', '1', null),
      PL: terms('2', '2', '1.75', '1.5', '1.25', '1', null),
      RM: blank,
    },
    nonStandard: {
      EU: terms('2', '2', '1.5', '1', '0.5', '0.25', '0.25'),
      DL: terms('2', '2', '1.5', '1', '0.5', '0.25', '0.25'),
      DR: terms('1', '1', '0.75', '0.5', '0.25', '0.125', '0.125'),
      TB: terms('1', '1', '0.75', '0.5', '0.25', '0.125', '0.125'),
      PL: terms('1', '1', '0.75', '0.5', '0.25', '0.125', '0.125'),
      RM: terms('1', '1', '0.75', '0.5', '0.25', '0.125', '0.125'),
    },
  },
  priceRate: terms('0.8', '0.8', '0.8', '0.6', '0.4', '0.2', '0'),
  sasiPerLiter: { EU: '0.5', DL: '0.5', DR: '0.25', TB: '0.25', PL: '0.25', RM: '0.1' },
  amsi: { ss: '0.5', sm: '0.1' },
  // The workbook's Pricelist sheet for every channel.
  srpFromErpList: { EU: null, DL: null, DR: null, TB: null, PL: null, RM: null },
  srpInvoiceListFallback: false,
  // Finance's workbook prices on the invoice date; the app's rules versions use the SO date (decided 2026-12-11).
  srpDate: 'SO_DATE',
  priceExcessChannels: ['EU'],
  inHouseSmTakesSs: ['MIKE', 'ERIC'],
  noSmShareWhenSs: true,
  structures: {
    AS_SS_SM: { code: 'PV_SASI', description: 'Account Specialist acquired customer (regular freelance sales)' },
    SS_SS_SM: { code: 'SASI_AMSI', description: 'Sales Specialist acquired customer (regular SS or SM generated sales)' },
    IH_SS_SM: { code: 'AMSI', description: 'Customer of OPC assigned to a Sales Specialist (regular in-house sales)' },
    AS_IH_SM: { code: 'PV', description: 'Account Specialist directly managed by the Sales Manager (set-up for experienced AS)' },
    IH_IH_SM: { code: 'NONE', description: 'Customer of OPC directly managed by the Sales Manager (special circumstances)' },
    IH_IH_IH: { code: 'NONE', description: 'Customer of OPC not assigned to any sales team (sales from sister companies)' },
  },
  discounts: {
    DR_ONLY: { label: 'DR ONLY', percent: '0.06' },
    PREPAID: { label: 'PREPAID', percent: '0.03' },
    FCL: { label: 'FCL', percent: '0.015' },
    REGULAR_FCL: { label: 'REGULAR FCL', percent: '0.03' },
  },
  packaging: (
    [
      ['BOTTLE (150ML)', '0.15'],
      ['BOTTLE (180ML)', '0.18'],
      ['BOTTLE (1L)', '1'],
      ['BOTTLE (200ML)', '0.2'],
      ['BOTTLE (250ML)', '0.25'],
      ['BOTTLE (300ML)', '0.3'],
      ['BOTTLE (270ML)', '0.27'],
      ['BOTTLE (450ML)', '0.45'],
      ['BOTTLE (500ML)', '0.5'],
      ['BOTTLE (650ML)', '0.65'],
      ['BOTTLE (60ML)', '0.06'],
      ['BOTTLE (800ML)', '0.8'],
      ['BOTTLE (900ML)', '0.9'],
      ['BOX (12X1.1L)', '13.2'],
      ['BOX (12X16OZ)', '5.68'],
      ['BOX (12X180ML)', '2.16'],
      ['BOX (12X1L)', '12'],
      ['BOX (12X250ML)', '3'],
      ['BOX (12X400ML)', '4.8'],
      ['BOX (12X450ML)', '5.4'],
      ['BOX (12X500ML)', '6'],
      ['BOX (12X650ML)', '7.8'],
      ['BOX (12X800ML)', '9.6'],
      ['BOX (12X900ML)', '10.8'],
      ['BOX (144X50G)', '7.2'],
      ['BOX (24X180ML)', '4.32'],
      ['BOX (24X1L)', '24'],
      ['BOX (24X250ML)', '6'],
      ['BOX (24X270ML)', '6.48'],
      ['BOX (24X300ML)', '7.2'],
      ['BOX (24X330ML)', '7.92'],
      ['BOX (24X400ML)', '9.6'],
      ['BOX (24X450ML)', '10.8'],
      ['BOX (24X500G)', '12'],
      ['BOX (24X600ML)', '14.4'],
      ['BOX (24X800ML)', '19.2'],
      ['BOX (30X60ML)', '18'],
      ['BOX (36X150ML)', '5.4'],
      ['BOX (50X250ML)', '12.5'],
      ['BOX (60X100ML)', '6'],
      ['BOX (60X120ML)', '7.2'],
      ['BOX (60X200ML)', '12'],
      ['BOX (60X60ML)', '3.6'],
      ['BOX (6X4L)', '24'],
      ['BOX (24X175G)', '4.2'],
      ['BOX (24X650G)', '15.6'],
      ['BOX (20X1L)', '20'],
      ['BOX (20X800ML)', '16'],
      ['BOX (100X10G)', '1'],
      ['CAN (500G)', '0.5'],
      ['CAN 160Z', '0.47'],
      ['CUP (36X50G)', '0.05'],
      ['CUP (50G)', '0.05'],
      ['DRUM', '50'],
      ['DRUM (180KG)', '180'],
      ['DRUM (200L)', '200'],
      ['DRUM (25KG)', '25'],
      ['D50KG', '50'],
      ['GALLON (4L)', '4'],
      ['GALLON (4X4L)', '16'],
      ['LITER (1.1L)', '1.1'],
      ['LITER (1L)', '1'],
      ['PAIL (15.4KG)', '15.4'],
      ['PAIL (15KG)', '15'],
      ['PAIL (16KG)', '16'],
      ['PAIL (18L)', '18'],
      ['PAIL (20L)', '20'],
      ['PAIL (40L)', '40'],
      ['TUBE (390 G)', '0.39'],
      ['TUBE 10X390G', '3.9'],
      ['NP (AUTOMOTIVE)', '323.4'],
      ['NP (MOTORCYCLE)', '338.4'],
      ['BOX (6X2)', '12'],
      ['NP (STANDARD)', '342.6'],
    ] as const
  ).map(([name, liters]) => ({ name, liters })),
};

// ---------- API ----------
export const CreateRuleVersionDto = z.object({
  effectiveFrom: zIsoDate,
  note: z.string().trim().max(500).nullable().optional(),
  rules: CommissionRules,
});
export type CreateRuleVersionDto = z.infer<typeof CreateRuleVersionDto>;

export interface RuleVersionView {
  id: string;
  effectiveFrom: string;
  note: string | null;
  createdBy: string | null;
  createdAt: string;
  rules: CommissionRules;
}
