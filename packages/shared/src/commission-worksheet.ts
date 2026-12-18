/**
 * The commission worksheet: Finance's `Commission Computation` sheet, computed from the deposit collection
 * report (one worksheet line per report line) and the commission master data. Every step below follows a
 * formula of that sheet (column letters in brackets), traced from Finance's workbook on 2026-12-02.
 *
 *  - Customer [F–M]: channel and comm type from the customer's version in force on the invoice date; AS / SS / SM
 *    and the sales structure from the salesman team on the invoice (the team at the time of the sale, `saleTeam`),
 *    else the customer's. The structure's commission code [M] says who is paid: P&V (the AS), SASI and/or
 *    AMSI (the SS, and the SM for AMSI). Comm type SPECIAL pays only TP and SC.
 *  - Term [AL–AM]: days from invoice to collection (the line's OR/CR date). Before the invoice date is
 *    PREPAID; otherwise the first term whose day limit + grace covers it, else beyond 120 days.
 *  - Discounts [S–AD]: credit approval is always YES. DR ONLY (6%) applies to invoices whose number doesn't
 *    start with "O"; PREPAID (3%) when the term is PREPAID. FCL and REGULAR FCL are ticked by hand
 *    (open question 36; MOQ was dropped). A discount is SRP per liter × liters × its percent (RM: none).
 *  - Total sales [Q]: the report's Official (Amount × 1.12, rounded) for OPC invoices, else its Amount, less the
 *    credit memo deduction Finance enters (Finance types TOTAL SALES net of the CM; ERIC6's CM rows don't carry it).
 *  - Pricing [AP]: RM is always Non-Standard; otherwise Standard when total sales ≥ SRP × liters − discounts.
 *    Term compliance [AQ]: Standard when the term is Prepaid to 120 days.
 *  - AS [AR–BC]: liters (0 for SPECIAL and IH-IH-SM) × the volume rate (the Standard table only when both
 *    pricing and term are Standard), plus price commission on Standard pricing: liters × (selling price
 *    per liter − SRP per liter) × the term's price rate, never below 0. Less TP. The AS is paid the larger of
 *    that and the Non-Standard floor (Non-Standard rate × liters), only on P&V structures.
 *  - SS [BD–BP]: SASI = liters × ₱/L for the channel (P&V and SASI, SASI and AMSI). AMSI is paid only when
 *    the AS isn't: its base is what the AS would have netted (the larger of net and floor); the SS gets
 *    `amsi.ss` of it and the SM `amsi.sm` of the same base. On a line with an SC code the SS and SM get nothing.
 *  - TP [BZ–CD] and SC [CE–CH]: ₱ per liter × liters, from the TPF no. and SC code Finance picks per line.
 *
 * Finance's sheet doesn't round; here each payout is rounded to centavos (half-up) and the line total is
 * their sum. "IH" (in-house) is nobody: a share owed to IH isn't paid. A line with any exception pays nothing.
 *
 * CONFIDENTIAL: `actualDays` reveals the grace period. Only Finance and Admin may see a worksheet.
 */
import { z } from 'zod';
import { DISCOUNT_KEYS, SRP_INVOICE_LIST, SRP_SO_PRICE, type CommissionCode, type CommissionRules, type CommissionTerm, type DiscountKey } from './commission-rules';
import type { Channel, CommissionType, SalesStructure, TermBucket, TpType } from './enums';
import { nameKey } from './master-data';
import { officialOf } from './collection-report';
import { D, isDecimalString, roundMoney, sum, ZERO, type Decimal } from './money';
import type { PaidBy, PayoutBatch, WorksheetLineRegister } from './commission-payouts';
import type { SalesOrderPrice } from './sales-orders';

/** One report line, as the worksheet reads it. */
export interface WorksheetLineInput {
  id: string;
  /** The invoice line, the same in every upload (invoiceLineKey in commission-payouts.ts): the payout register's key. */
  lineKey?: string;
  invoiceDate: string;
  invoiceNo: string;
  customerName: string;
  /** The report's Item Number (no "-O", leading zeros dropped). */
  itemNumber: string;
  itemDescription: string;
  /** The report's Volume (liters). Decimal string. */
  liters: string;
  /** The report's Amount (as ERIC6 exports it). Decimal string. */
  amount: string;
  /** The OR/CR date of the payment that completed the line. */
  collectionDate: string;
  orNo: string;
  /** The upload's credit memos (CM rows) on this invoice line, for Finance to check; they deduct nothing by themselves. */
  creditMemos?: { cmNo: string; cmDate: string }[];
  /** Picked by Finance per line; null = none. */
  tpfNo: string | null;
  scCode: string | null;
  /** Finance's manual columns (the workbook's dropdowns and hand-typed cells). Absent = the automatic rules. */
  overrides?: WorksheetOverrides;
  /** An exception Finance resolved: the line still pays nothing, with this reason. */
  resolution?: { reason: string; by: string | null; at: string } | null;
  /** The earlier upload (file name) Finance's manual columns and adjustments were carried from; null = none carried. */
  carriedFrom?: string | null;
  /** Finance confirmed this isn't the invoice line a "possibly paid before" share was paid on: pay it. */
  paidBeforeCleared?: boolean;
  /** TPF nos. the app suggests for a line without one (tpfSuggestions); Finance confirms them. */
  tpfSuggested?: string[];
  /**
   * The Sales Order the invoice was billed from (Sales Register upload, sales-orders.ts): its no. and order date, or why
   * it wasn't found. Absent = not looked up. The SRP is looked up on the order date when the rules say so (`srpDate`).
   */
  salesOrder?: { soNo: string; orderDate: string; price?: SalesOrderPrice } | { notFound: string } | null;
}

/** Per-line overrides Finance sets on the worksheet. null / absent = automatic. */
export interface WorksheetOverrides {
  /** Credit approval (Finance Dept). Automatic: YES. NO makes the term Non-Standard. */
  creditApproved?: boolean | null;
  /** A discount flag set by hand. Automatic: DR ONLY unless the invoice starts with "O", PREPAID when paid before the invoice date, others NO. */
  discounts?: Partial<Record<DiscountKey, boolean>> | null;
  /** SRP per liter typed by Finance (e.g. a MEMO deal's price), instead of the pricelist's. Decimal string. */
  srpPerLiter?: string | null;
  /** No price commission on this line (Finance blanks the PRICE EXCESS cell, e.g. "No Overprice" MEMO deals). */
  noPriceCommission?: boolean | null;
  /** Peso amount a credit memo deducts from the line's total sales, entered by Finance. Decimal string. */
  cmDeduction?: string | null;
}

/**
 * The customer's version in force on the invoice date: channel and comm type; AS / SS / SM and structure from the
 * sale's own salesman team (`saleTeam`, the deposit report's Salesman column) unless that column is blank.
 */
export interface WorksheetCustomer {
  channel: Channel | null;
  asCode: string;
  ssCode: string;
  smCode: string;
  structure: SalesStructure | null;
  commissionType: CommissionType | null;
  /** Where AS / SS / SM came from: the invoice's Salesman column (the team at the time of the sale) or the customer's team. */
  teamFrom?: 'SALE' | 'CUSTOMER';
  /** Salesman names on the invoice with no agent code yet: the line is held. */
  unlinkedSalesmen?: string[];
}

/** From the confidential engine settings. */
export interface WorksheetTerms {
  graceDays: number;
  buckets: readonly { bucket: TermBucket; days: number | null }[];
}

export interface WorksheetTpf {
  tpfNo: string;
  tpCode: string;
  amountPerLiter: string | null;
  active: boolean;
}

export interface WorksheetSc {
  scCode: string;
  personCode: string;
  amountPerLiter: string | null;
  active: boolean;
}

export interface WorksheetContext {
  rules: CommissionRules;
  terms: WorksheetTerms;
  /** null: the customer isn't in the Customer List. */
  customer: WorksheetCustomer | null;
  /** SRP per liter per channel from the pricelist in force on the SRP date; null: the product isn't in it. */
  srpPerLiter: Record<Channel, string | null> | null;
  /**
   * The product's price per liter in ERIC6 price lists in force on the SRP date (`srpLookupDate`), by the end of the list name
   * ("DISTRIBUTOR" → PLATINUM DISTRIBUTOR's price). Used for a channel whose rules say so (`srpFromErpList`).
   */
  erpSrp?: Record<string, { perLiter: string; list: string; from: string }>;
  /** The product's price per liter in the list the invoice was billed on (`invoiceListNames`), on the SRP date. */
  invoiceListSrp?: { perLiter: string; list: string; from: string } | null;
  /**
   * The similar Platinum / Comet item Sales Support named for this product (`srp-references.ts`), in force on the SRP
   * date, with its ERIC6 brand list prices per liter for the line's packaging, by list suffix like `erpSrp`. Used when
   * the product itself has no price in the channel's ERIC6 list.
   */
  similarItem?: { itemNumber: string; description: string | null; from: string; erpSrp: Record<string, { perLiter: string; list: string; from: string }> } | null;
  /** The line's TPF / SC; null when the code Finance picked isn't in the listing (ignored when none was picked). */
  tpf: WorksheetTpf | null;
  sc: WorksheetSc | null;
}

export const WORKSHEET_EXCEPTIONS = {
  CUSTOMER_NOT_IN_LIST: 'Customer not in the Customer List',
  CUSTOMER_INCOMPLETE: 'Customer has no valid channel, sales structure or comm type',
  MISSING_VOLUME: 'No liters (the packaging isn’t recognised)',
  MISSING_PRICELIST_PRICE: 'No SRP for this product and channel',
  UNDEFINED_RATE: 'No rate in the commission rules',
  UNKNOWN_TPF: 'TPF no. not in the TPF Listing, inactive or without an amount',
  UNKNOWN_SC: 'SC code not in the Special Comm Listing, inactive or without an amount',
  MISSING_PAYEE: 'Commission with no agent code to pay it to',
  CM_WHOLE_SALE: 'The credit memo deduction is the whole sale or more: exclude the line on the deposit report instead',
  MISSING_SO_DATE: 'No SO date for the SRP (upload the Sales Register that has the invoice, or type the SRP)',
  SALESMAN_NOT_LINKED: 'A salesman on the invoice has no agent code (link the name to one)',
} as const;
export type WorksheetExceptionCode = keyof typeof WORKSHEET_EXCEPTIONS;

export const PAYEE_ROLES_IN_WORKSHEET = ['AS', 'SS', 'SM', 'TP', 'SC'] as const;
export type WorksheetPayeeRole = (typeof PAYEE_ROLES_IN_WORKSHEET)[number];

/**
 * The commission types a payout is made of. They foot to the payout:
 * AS = VOLUME + PRICE + LESS_TP (≤ 0, the TP taken from the AS) + FLOOR (the top-up to the Non-Standard floor);
 * SS = SASI + AMSI; SM = AMSI; TP = TP; SC = SC.
 */
export const COMMISSION_COMPONENTS = ['VOLUME', 'PRICE', 'LESS_TP', 'FLOOR', 'SASI', 'AMSI', 'TP', 'SC'] as const;
export type CommissionComponent = (typeof COMMISSION_COMPONENTS)[number];
export const COMMISSION_COMPONENT_LABELS: Record<CommissionComponent, string> = {
  VOLUME: 'Volume commission',
  PRICE: 'Price commission',
  LESS_TP: 'Less TP',
  FLOOR: 'Non-Standard floor top-up',
  SASI: 'SASI',
  AMSI: 'AMSI',
  TP: 'TP commission',
  SC: 'Special commission',
};
/** Which commission types each role can be paid. */
export const ROLE_COMPONENTS: Record<WorksheetPayeeRole, readonly CommissionComponent[]> = {
  AS: ['VOLUME', 'PRICE', 'LESS_TP', 'FLOOR'],
  SS: ['SASI', 'AMSI'],
  SM: ['AMSI'],
  TP: ['TP'],
  SC: ['SC'],
};
export type ComponentAmounts = Partial<Record<CommissionComponent, string>>;

export interface WorksheetPayout {
  role: WorksheetPayeeRole;
  /** Finance's agent code (AS / SS / SM), TP codename or SC person. */
  code: string;
  /** Decimal string, 2 dp. */
  amount: string;
  /** The payout by commission type (2 dp); they add up to `amount`. */
  components: ComponentAmounts;
  /** Set when this share was paid by a payout batch (the amount is then what was paid). */
  paid?: PaidBy;
}

/** Decimal strings; null where the sheet would be blank or the value couldn't be computed. */
export interface WorksheetLine extends WorksheetLineInput {
  channel: Channel | null;
  structure: SalesStructure | null;
  commissionType: CommissionType | null;
  /** The structure's commission code, or SPECIAL for comm type SPECIAL. */
  commissionCode: CommissionCode | 'SPECIAL' | null;
  asCode: string | null;
  ssCode: string | null;
  smCode: string | null;
  /** Where AS / SS / SM came from: the invoice's Salesman column (SALE, the team at the time of the sale) or the customer's team. */
  teamFrom: 'SALE' | 'CUSTOMER' | null;
  /** CONFIDENTIAL (reveals the grace period). */
  actualDays: number;
  term: CommissionTerm;
  /**
   * TOTAL SALES the commission is computed on [Q]: the report's Official (Amount × 1.12, rounded to the peso) for OPC
   * invoices, whose ERIC6 amount is before VAT; the Amount for every other invoice.
   */
  totalSales: string;
  /** Total sales before the credit memo deduction (the Official for OPC invoices, else the Amount). */
  grossSales: string;
  /** The credit memo deduction Finance entered, 2 dp; null = none. */
  cmDeduction: string | null;
  sellingPricePerLiter: string | null;
  srpPerLiter: string | null;
  /** The date the SRP was looked up on (the SO date or the invoice date: rules `srpDate`); null when there is none. */
  srpDate: string | null;
  /** Where the SRP came from: Finance's typed SRP, an ERIC6 price list (its name and date), or the channel pricelist. */
  srpSource:
    | { kind: 'TYPED' }
    /** `similarTo`: the price is the similar item's (Sales Support's SRP reference), the product having none. */
    | { kind: 'ERIC6'; list: string; from: string; similarTo?: { itemNumber: string; description: string | null } }
    | { kind: 'SO'; soNo: string; from: string; unitPrice: string; litersPerUnit: string; litersFrom: 'SO' | 'PACKAGING' }
    | { kind: 'PRICELIST' }
    | null;
  creditApproved: boolean;
  discounts: Record<DiscountKey, boolean>;
  discountAmount: string | null;
  srpLessDiscounts: string | null;
  pricing: 'STANDARD' | 'NON_STANDARD' | null;
  termCompliance: 'STANDARD' | 'NON_STANDARD';
  as: {
    eligible: boolean;
    liters: string;
    volumeRate: string | null;
    volumeAmount: string | null;
    priceExcess: string | null;
    priceRate: string | null;
    priceAmount: string | null;
    total: string | null;
    lessTp: string;
    net: string | null;
    nonStandardFloor: string | null;
    payout: string;
  };
  ss: { sasi: boolean; amsi: boolean; sasiRate: string | null; sasiAmount: string; amsiBase: string | null; amsiRate: string; amsiAmount: string; payout: string };
  sm: { amsi: boolean; amsiRate: string; payout: string };
  tp: { code: string | null; perLiter: string | null; payout: string };
  sc: { code: string | null; perLiter: string | null; payout: string };
  total: string;
  payouts: WorksheetPayout[];
  exceptions: { code: WorksheetExceptionCode; message: string }[];
  /** Set by applyPayoutRegister: shares of this invoice line paid in another locked month (not paid again here). */
  register?: WorksheetLineRegister;
}

/** Calendar days from `from` to `to` ('YYYY-MM-DD'); no time zones involved. */
export function daysFromTo(from: string, to: string): number {
  const utc = (iso: string) => {
    const [y, m, d] = iso.split('-').map((p) => Number.parseInt(p, 10));
    return Date.UTC(y!, m! - 1, d!);
  };
  // Both are UTC midnights, so the difference is a whole number of days.
  return (utc(to) - utc(from)) / 86_400_000;
}

/** The worksheet's TERMS lookup: before the invoice date is PREPAID, else the first term whose limit + grace covers the days. */
export function commissionTermFor(days: number, terms: WorksheetTerms): CommissionTerm {
  if (days < 0) return 'PREPAID';
  for (const b of terms.buckets) {
    if (b.days === null || days <= b.days + terms.graceDays) return b.bucket;
  }
  return 'D120_PLUS';
}

/** A TP agreement, as tpfSuggestions needs it. */
export interface TpfForSuggestion {
  tpfNo: string;
  type: TpType | null;
  /** nameKey of the customer it is for. */
  customerKey: string | null;
  invoiceNo: string | null;
  active: boolean;
}

/**
 * The TPF nos. the app suggests for a line without one: an active TPF written for its invoice first, then its
 * customer's active RECURRING TPFs. Finance confirms them (a recurring TPF doesn't apply to every line: question 75).
 */
export function tpfSuggestions(line: Pick<WorksheetLineInput, 'customerName' | 'invoiceNo' | 'tpfNo'>, tpfs: readonly TpfForSuggestion[]): string[] {
  if (line.tpfNo?.trim()) return [];
  const inv = line.invoiceNo.trim().toUpperCase();
  const cust = nameKey(line.customerName);
  const live = tpfs.filter((t) => t.active);
  const forInvoice = live.filter((t) => t.invoiceNo?.trim().toUpperCase() === inv);
  const recurring = live.filter((t) => t.type === 'RECURRING' && t.customerKey === cust && !forInvoice.includes(t));
  return [...forInvoice, ...recurring].map((t) => t.tpfNo);
}

/**
 * The date a line's SRP is looked up on (rules `srpDate`): the order date of its Sales Order, or the invoice date.
 * null: the rules want the SO date and the line's SO wasn't found.
 */
export function srpLookupDate(line: Pick<WorksheetLineInput, 'invoiceDate' | 'salesOrder'>, rules: Pick<CommissionRules, 'srpDate'>): string | null {
  if (rules.srpDate === 'INVOICE_DATE') return line.invoiceDate;
  return line.salesOrder && 'orderDate' in line.salesOrder ? line.salesOrder.orderDate : null;
}

/** DR ONLY: every invoice whose number doesn't start with "O" (Finance, 2026-12-02). */
export const drOnlyApplies = (invoiceNo: string) => !invoiceNo.trim().toUpperCase().startsWith('O');

const COMPLIANT_TERMS: readonly CommissionTerm[] = ['PREPAID', 'COD', 'D30', 'D60', 'D90', 'D120'];
const isInHouse = (code: string | null | undefined) => code?.trim().toUpperCase() === 'IH';
const str = (d: Decimal) => d.toFixed();
const money = (d: Decimal) => roundMoney(d).toFixed(2);
const maxD = (a: Decimal, b: Decimal) => (a.gte(b) ? a : b);

export function computeWorksheetLine(line: WorksheetLineInput, ctx: WorksheetContext): WorksheetLine {
  const { rules } = ctx;
  // IH / IH / SM customer of an SM who also takes the SS share (rules inHouseSmTakesSs): computed as IH / SM / SM.
  const smTakesSs =
    ctx.customer?.structure === 'IH_IH_SM' && !!ctx.customer.smCode && rules.inHouseSmTakesSs.includes(ctx.customer.smCode.trim().toUpperCase());
  const customer = smTakesSs ? { ...ctx.customer!, ssCode: ctx.customer!.smCode, structure: 'IH_SS_SM' as const } : ctx.customer;
  const exceptions: WorksheetLine['exceptions'] = [];
  const raise = (code: WorksheetExceptionCode, detail?: string) => {
    if (!exceptions.some((e) => e.code === code)) exceptions.push({ code, message: detail ? `${WORKSHEET_EXCEPTIONS[code]}: ${detail}` : WORKSHEET_EXCEPTIONS[code] });
  };

  const liters = D(line.liters);
  // TOTAL SALES [Q]: OPC invoices are exported before VAT, so Finance uses the report's Official column for them.
  const official = officialOf(line.invoiceNo, D(line.amount));
  const gross = official ?? D(line.amount);
  const ov = line.overrides ?? {};
  // Credit memo: Finance's deduction from total sales (the CM rows in ERIC6's report don't say how much).
  const cm = ov.cmDeduction ? D(ov.cmDeduction) : null;
  const amount = cm ? gross.minus(cm) : gross;
  const actualDays = daysFromTo(line.invoiceDate, line.collectionDate);
  const term = commissionTermFor(actualDays, ctx.terms);
  const creditApproved = ov.creditApproved ?? true;
  const termCompliance = creditApproved && COMPLIANT_TERMS.includes(term) ? 'STANDARD' : 'NON_STANDARD';
  const discounts: Record<DiscountKey, boolean> = {
    DR_ONLY: drOnlyApplies(line.invoiceNo),
    PREPAID: term === 'PREPAID',
    FCL: false,
    REGULAR_FCL: false,
  };
  // Only the known flags: a stored flag for a dropped discount (MOQ) is ignored.
  for (const k of DISCOUNT_KEYS) if (typeof ov.discounts?.[k] === 'boolean') discounts[k] = ov.discounts[k]!;

  if (!customer) raise('CUSTOMER_NOT_IN_LIST');
  else if (customer.unlinkedSalesmen?.length) raise('SALESMAN_NOT_LINKED', customer.unlinkedSalesmen.join(', '));
  else if (!customer.channel || !customer.structure || !customer.commissionType)
    raise(
      'CUSTOMER_INCOMPLETE',
      customer.teamFrom === 'SALE' && !customer.structure ? `no sales structure fits AS ${customer.asCode} / SS ${customer.ssCode} / SM ${customer.smCode} on the invoice` : undefined,
    );
  if (!liters.gt(0)) raise('MISSING_VOLUME');
  if (cm && !amount.gt(0)) raise('CM_WHOLE_SALE', `₱${money(cm!)} on ₱${money(gross)}`);

  const channel = customer?.channel ?? null;
  const special = customer?.commissionType === 'SPECIAL';
  const commissionCode: WorksheetLine['commissionCode'] = special ? 'SPECIAL' : customer?.structure ? rules.structures[customer.structure].code : null;

  // SRP and pricing, looked up on the SO date (or the invoice date: rules srpDate). No SO date: held, unless Finance typed the SRP.
  const typedSrp = !!ov.srpPerLiter;
  const srpDate = srpLookupDate(line, rules);
  const noSoDate = !!channel && channel !== 'RM' && !typedSrp && srpDate === null;
  if (noSoDate) raise('MISSING_SO_DATE', line.salesOrder && 'notFound' in line.salesOrder ? line.salesOrder.notFound : `invoice ${line.invoiceNo.trim()}`);
  const erpList = channel ? rules.srpFromErpList[channel] : null;
  const fromInvoice = noSoDate ? undefined : (ctx.invoiceListSrp ?? undefined);
  // SO_PRICE: the unit price on the line's own Sales Order.
  const so = line.salesOrder && 'soNo' in line.salesOrder ? line.salesOrder : null;
  const soPrice = erpList === SRP_SO_PRICE && so?.price && 'perLiter' in so.price ? so.price : null;
  // A brand list channel (DISTRIBUTOR, DEALER, SRP…): the product's own price, else its similar item's (Sales Support).
  const brandList = !!erpList && erpList !== SRP_SO_PRICE && erpList !== SRP_INVOICE_LIST;
  const ownErp = brandList && !noSoDate ? ctx.erpSrp?.[erpList!] : undefined;
  const similar = brandList && !noSoDate && !ownErp ? (ctx.similarItem ?? null) : null;
  const similarErp = similar?.erpSrp[erpList!];
  const erp = noSoDate
    ? undefined
    : erpList === SRP_SO_PRICE
      ? soPrice
        ? { perLiter: soPrice.perLiter, list: '', from: so!.orderDate }
        : undefined
      : erpList === SRP_INVOICE_LIST
        ? fromInvoice
        : (ownErp ?? similarErp ?? (erpList && rules.srpInvoiceListFallback ? fromInvoice : undefined));
  const pricelistSrp = !noSoDate && channel && ctx.srpPerLiter ? ctx.srpPerLiter[channel] : null;
  const onDate = `${srpDate}${rules.srpDate === 'SO_DATE' ? ' (SO date)' : ''}`;
  const srpText = ov.srpPerLiter ?? erp?.perLiter ?? pricelistSrp;
  const srp = srpText === null ? null : D(srpText);
  const srpSource: WorksheetLine['srpSource'] = ov.srpPerLiter
    ? { kind: 'TYPED' }
    : soPrice
      ? { kind: 'SO', soNo: so!.soNo, from: so!.orderDate, unitPrice: soPrice.unitPrice, litersPerUnit: soPrice.litersPerUnit, litersFrom: soPrice.litersFrom }
      : erp
        ? { kind: 'ERIC6', list: erp.list, from: erp.from, ...(similarErp && erp === similarErp ? { similarTo: { itemNumber: similar!.itemNumber, description: similar!.description } } : {}) }
        : pricelistSrp !== null
          ? { kind: 'PRICELIST' }
          : null;
  if (channel && channel !== 'RM' && srp === null && !noSoDate)
    raise(
      'MISSING_PRICELIST_PRICE',
      erpList === SRP_SO_PRICE
        ? `${line.itemNumber}, ${channel}: no SO unit price (${so?.price && 'notFound' in so.price ? so.price.notFound : so?.price && 'noLiters' in so.price ? 'the Sales Register has no Liters for the item' : line.salesOrder && 'notFound' in line.salesOrder ? line.salesOrder.notFound : `invoice ${line.invoiceNo.trim()}`})${ctx.srpPerLiter ? '' : ' and not in the channel pricelist'}`
        : erpList
        ? `${line.itemNumber}, ${channel}: no price in ${erpList === SRP_INVOICE_LIST ? 'the invoice’s own price list' : `the ERIC6 … ${erpList} lists${similar ? `, nor for its similar item ${similar.itemNumber} in the line’s kind of package` : ''}${rules.srpInvoiceListFallback ? ' or the invoice’s own list' : ''}`} on ${onDate}${ctx.srpPerLiter ? '' : ' and not in the channel pricelist'}${brandList && !similar ? ' (no similar item: Sales Support can name one on the Similar items page)' : ''}`
        : ctx.srpPerLiter
          ? `${line.itemNumber}, ${channel}`
          : `${line.itemNumber} isn’t in the channel pricelist (${channel} takes its SRP from it: Commission rules → Where the SRP comes from)`,
    );
  const discountAmount =
    srp && channel !== 'RM' ? sum((Object.keys(discounts) as DiscountKey[]).filter((k) => discounts[k]).map((k) => srp.times(liters).times(D(rules.discounts[k].percent)))) : ZERO;
  const srpLessDiscounts = srp ? srp.times(liters).minus(discountAmount) : null;
  // Compared in centavos: a per-liter SRP that repeats (pack price ÷ liters) is stored rounded, so SRP × liters can land
  // a hair above a sale made at exactly the SRP.
  const pricing: WorksheetLine['pricing'] =
    channel === 'RM' ? 'NON_STANDARD' : srpLessDiscounts ? (amount.gte(roundMoney(srpLessDiscounts)) ? 'STANDARD' : 'NON_STANDARD') : null;
  const sellingPricePerLiter = liters.gt(0) ? amount.div(liters) : null;

  // TP and SC.
  const tpfPicked = !!line.tpfNo?.trim();
  const scPicked = !!line.scCode?.trim();
  const tpfOk = tpfPicked && ctx.tpf && ctx.tpf.active && ctx.tpf.amountPerLiter !== null;
  const scOk = scPicked && ctx.sc && ctx.sc.active && ctx.sc.amountPerLiter !== null;
  if (tpfPicked && !tpfOk) raise('UNKNOWN_TPF', line.tpfNo!);
  if (scPicked && !scOk) raise('UNKNOWN_SC', line.scCode!);
  const tpPerLiter = tpfOk ? D(ctx.tpf!.amountPerLiter!) : null;
  const scPerLiter = scOk ? D(ctx.sc!.amountPerLiter!) : null;
  const tpAmount = tpPerLiter && tpPerLiter.gt(0) ? tpPerLiter.times(liters) : ZERO;
  const scAmount = scPerLiter && scPerLiter.gt(0) ? scPerLiter.times(liters) : ZERO;

  // AS: P&V.
  const forPv = commissionCode === 'PV_SASI' || commissionCode === 'PV';
  const asLiters = special || customer?.structure === 'IH_IH_SM' ? ZERO : liters;
  let volumeRate: Decimal | null = null;
  let nonStandardRate: Decimal | null = null;
  if (channel) {
    const ns = rules.volume.nonStandard[channel][term];
    nonStandardRate = D(ns);
    if (pricing === 'STANDARD' && termCompliance === 'STANDARD') {
      const st = rules.volume.standard[channel][term];
      if (st === null) raise('UNDEFINED_RATE', `Standard volume rate, ${channel}, ${term}`);
      else volumeRate = D(st);
    } else if (pricing !== null) volumeRate = nonStandardRate;
  }
  const volumeAmount = volumeRate ? asLiters.times(volumeRate) : null;
  // Price excess only on the rules' priceExcessChannels (END USER). Per liter, rounded to 2 dp (half-up) before × liters × rate, as Finance's sheet does (decided 2026-12-15).
  const priceExcess = pricing === null ? null : pricing === 'STANDARD' && !!channel && rules.priceExcessChannels.includes(channel) && !ov.noPriceCommission && sellingPricePerLiter && srp ? roundMoney(sellingPricePerLiter.minus(srp)) : ZERO;
  const priceRate = pricing === null ? null : pricing === 'STANDARD' ? D(rules.priceRate[term]) : ZERO;
  const priceAmount = priceExcess && priceRate ? (priceExcess.lt(0) ? ZERO : asLiters.times(priceExcess).times(priceRate)) : null;
  const asTotal = volumeAmount && priceAmount ? volumeAmount.plus(priceAmount) : null;
  const net = asTotal ? maxD(asTotal.minus(tpAmount), ZERO) : null;
  const floor = nonStandardRate ? nonStandardRate.times(asLiters) : null;
  const asOwed = forPv && net && floor ? maxD(net, floor) : ZERO;
  const base = net && floor ? maxD(net, floor) : null;

  // SS and SM.
  const forSasi = commissionCode === 'PV_SASI' || commissionCode === 'SASI_AMSI';
  const forAmsi = commissionCode === 'SASI_AMSI' || commissionCode === 'AMSI';
  const sasiRate = forSasi && channel ? D(rules.sasiPerLiter[channel]) : null;
  const sasi = sasiRate ? liters.times(sasiRate) : ZERO;
  const amsiBase = asOwed.isZero() && base ? base : ZERO;
  const amsiSsRate = forAmsi ? D(rules.amsi.ss) : ZERO;
  const amsiSmRate = forAmsi ? D(rules.amsi.sm) : ZERO;
  const amsiSs = amsiBase.times(amsiSsRate);
  const amsiSm = amsiBase.times(amsiSmRate);

  // Who is owed what. "IH" (in-house) is nobody: that share isn't paid. A blank code is an exception.
  // The AS's payout by type, footing to the rounded payout: volume + price − the TP taken + the floor top-up.
  const asPaid = roundMoney(asOwed);
  const vol = roundMoney(volumeAmount ?? ZERO);
  const prc = roundMoney(priceAmount ?? ZERO);
  const netR = roundMoney(net ?? ZERO);
  const asParts: [CommissionComponent, Decimal][] = [
    ['VOLUME', vol],
    ['PRICE', prc],
    ['LESS_TP', netR.minus(vol.plus(prc))],
    ['FLOOR', asPaid.minus(netR)],
  ];
  const sasiR = scPicked ? ZERO : roundMoney(sasi);
  const amsiSsR = scPicked ? ZERO : roundMoney(amsiSs);
  // The SM who is also the SS gets the SS share only (rules noSmShareWhenSs).
  const smIsSs = rules.noSmShareWhenSs && !!customer?.smCode?.trim() && !isInHouse(customer.smCode) && customer.smCode.trim().toUpperCase() === customer.ssCode?.trim().toUpperCase();
  const amsiSmR = scPicked || smIsSs ? ZERO : roundMoney(amsiSm);
  const owed: [WorksheetPayeeRole, string | null | undefined, [CommissionComponent, Decimal][]][] = [
    ['AS', customer?.asCode, asParts],
    ['SS', customer?.ssCode, [['SASI', sasiR], ['AMSI', amsiSsR]]],
    ['SM', customer?.smCode, [['AMSI', amsiSmR]]],
    ['TP', ctx.tpf?.tpCode, [['TP', roundMoney(tpAmount)]]],
    ['SC', ctx.sc?.personCode, [['SC', roundMoney(scAmount)]]],
  ];
  const payouts: WorksheetPayout[] = [];
  const paid = Object.fromEntries(PAYEE_ROLES_IN_WORKSHEET.map((r) => [r, ZERO])) as Record<WorksheetPayeeRole, Decimal>;
  for (const [role, code, parts] of owed) {
    const amt = sum(parts.map(([, d]) => d));
    if (!amt.gt(0) || isInHouse(code)) continue;
    if (!code?.trim()) {
      raise('MISSING_PAYEE', role);
      continue;
    }
    paid[role] = amt;
    const components = Object.fromEntries(parts.filter(([, d]) => !d.isZero()).map(([k, d]) => [k, d.toFixed(2)])) as ComponentAmounts;
    payouts.push({ role, code: code.trim().toUpperCase(), amount: amt.toFixed(2), components });
  }
  // A line with any exception pays nothing.
  const held = exceptions.length > 0;
  const final = held ? [] : payouts;
  const out = (role: WorksheetPayeeRole) => (held ? '0.00' : paid[role].toFixed(2));

  return {
    ...line,
    channel,
    structure: customer?.structure ?? null,
    commissionType: customer?.commissionType ?? null,
    commissionCode,
    asCode: customer?.asCode ?? null,
    ssCode: customer?.ssCode ?? null,
    smCode: customer?.smCode ?? null,
    teamFrom: customer?.teamFrom ?? null,
    actualDays,
    term,
    totalSales: amount.toFixed(2),
    grossSales: gross.toFixed(2),
    cmDeduction: cm ? money(cm) : null,
    sellingPricePerLiter: sellingPricePerLiter ? str(sellingPricePerLiter) : null,
    srpPerLiter: srp ? str(srp) : null,
    srpDate: typedSrp ? null : srpDate,
    srpSource,
    creditApproved,
    discounts,
    discountAmount: srp ? money(discountAmount) : null,
    srpLessDiscounts: srpLessDiscounts ? money(srpLessDiscounts) : null,
    pricing,
    termCompliance,
    as: {
      eligible: forPv,
      liters: str(asLiters),
      volumeRate: volumeRate ? str(volumeRate) : null,
      volumeAmount: volumeAmount ? money(volumeAmount) : null,
      priceExcess: priceExcess ? str(priceExcess) : null,
      priceRate: priceRate ? str(priceRate) : null,
      priceAmount: priceAmount ? money(priceAmount) : null,
      total: asTotal ? money(asTotal) : null,
      lessTp: money(tpAmount),
      net: net ? money(net) : null,
      nonStandardFloor: floor ? money(floor) : null,
      payout: out('AS'),
    },
    ss: {
      sasi: forSasi,
      amsi: forAmsi,
      sasiRate: sasiRate ? str(sasiRate) : null,
      sasiAmount: money(sasi),
      amsiBase: base ? money(amsiBase) : null,
      amsiRate: str(amsiSsRate),
      amsiAmount: money(amsiSs),
      payout: out('SS'),
    },
    sm: { amsi: forAmsi, amsiRate: str(amsiSmRate), payout: out('SM') },
    tp: { code: ctx.tpf?.tpCode ?? null, perLiter: tpPerLiter ? str(tpPerLiter) : null, payout: out('TP') },
    sc: { code: ctx.sc?.personCode ?? null, perLiter: scPerLiter ? str(scPerLiter) : null, payout: out('SC') },
    total: sum(final.map((x) => D(x.amount))).toFixed(2),
    payouts: final,
    exceptions,
  };
}

export interface WorksheetPayeeTotal {
  code: string;
  role: WorksheetPayeeRole;
  lines: number;
  amount: string;
  /** The total by commission type; they add up to `amount`. */
  components: ComponentAmounts;
  /** Of `amount`, what payout batches already paid, and on how many lines. The rest is still to pay. */
  paidAmount: string;
  paidLines: number;
}

export interface WorksheetSummary {
  lines: number;
  /** Of `total`, what payout batches already paid. */
  paid: string;
  /** Lines on hold that Finance hasn't resolved. */
  exceptionLines: number;
  /** Lines on hold that Finance resolved with a reason (they still pay nothing). */
  resolvedLines: number;
  total: string;
  byRole: Record<WorksheetPayeeRole, string>;
  /** The month's total by commission type (LESS_TP is negative: TP taken from the AS). */
  byComponent: Record<CommissionComponent, string>;
  /** Per payee code and role, largest first. Commission is totalled by code: a People record isn't needed. */
  payees: WorksheetPayeeTotal[];
  exceptions: { code: WorksheetExceptionCode; lines: number }[];
}

export function summarizeWorksheet(lines: readonly WorksheetLine[]): WorksheetSummary {
  const byRole = Object.fromEntries(PAYEE_ROLES_IN_WORKSHEET.map((r) => [r, ZERO])) as Record<WorksheetPayeeRole, Decimal>;
  const payees = new Map<string, { code: string; role: WorksheetPayeeRole; lines: number; amount: Decimal; paidAmount: Decimal; paidLines: number; components: Partial<Record<CommissionComponent, Decimal>> }>();
  const byComponent = Object.fromEntries(COMMISSION_COMPONENTS.map((c) => [c, ZERO])) as Record<CommissionComponent, Decimal>;
  const exceptions = new Map<WorksheetExceptionCode, number>();
  let paidTotal = ZERO;
  for (const l of lines) {
    for (const p of l.payouts) {
      byRole[p.role] = byRole[p.role].plus(D(p.amount));
      const key = `${p.role}\u0001${p.code}`;
      const t = payees.get(key) ?? payees.set(key, { code: p.code, role: p.role, lines: 0, amount: ZERO, paidAmount: ZERO, paidLines: 0, components: {} }).get(key)!;
      t.lines++;
      t.amount = t.amount.plus(D(p.amount));
      if (p.paid) {
        t.paidLines++;
        t.paidAmount = t.paidAmount.plus(D(p.amount));
        paidTotal = paidTotal.plus(D(p.amount));
      }
      for (const [c, v] of Object.entries(p.components) as [CommissionComponent, string][]) {
        t.components[c] = (t.components[c] ?? ZERO).plus(D(v));
        byComponent[c] = byComponent[c].plus(D(v));
      }
    }
    for (const e of l.exceptions) exceptions.set(e.code, (exceptions.get(e.code) ?? 0) + 1);
  }
  return {
    lines: lines.length,
    paid: paidTotal.toFixed(2),
    exceptionLines: lines.filter((l) => l.exceptions.length > 0 && !l.resolution).length,
    resolvedLines: lines.filter((l) => l.exceptions.length > 0 && !!l.resolution).length,
    total: sum(lines.map((l) => D(l.total))).toFixed(2),
    byRole: Object.fromEntries(PAYEE_ROLES_IN_WORKSHEET.map((r) => [r, byRole[r].toFixed(2)])) as Record<WorksheetPayeeRole, string>,
    payees: [...payees.values()]
      .sort((a, b) => b.amount.comparedTo(a.amount) || a.code.localeCompare(b.code))
      .map((t) => ({
        code: t.code,
        role: t.role,
        lines: t.lines,
        amount: t.amount.toFixed(2),
        components: Object.fromEntries(Object.entries(t.components).map(([c, d]) => [c, d.toFixed(2)])) as ComponentAmounts,
        paidAmount: t.paidAmount.toFixed(2),
        paidLines: t.paidLines,
      })),
    byComponent: Object.fromEntries(COMMISSION_COMPONENTS.map((c) => [c, byComponent[c].toFixed(2)])) as Record<CommissionComponent, string>,
    exceptions: [...exceptions.entries()].map(([code, n]) => ({ code, lines: n })).sort((a, b) => b.lines - a.lines),
  };
}

// ---------- API ----------
export const WorksheetQuery = z.object({
  /** A deposit collection upload; default: the latest with report lines. */
  batchId: z.string().uuid().optional(),
  /** 'YYYY-MM'; default: the month the upload is named for, else its latest. */
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
    .optional(),
});
export type WorksheetQuery = z.infer<typeof WorksheetQuery>;

/** Download Excel / PDF: the month, or only one agent code's lines and total (`role` and `code` together). */
export const WorksheetExportQuery = WorksheetQuery.extend({
  role: z.enum(PAYEE_ROLES_IN_WORKSHEET).optional(),
  code: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .transform((s) => s.toUpperCase())
    .optional(),
}).refine((q) => !q.role === !q.code, { message: 'Give the agent code and what it is paid as (AS, SS, SM, TP or SC), or neither' });
export type WorksheetExportQuery = z.infer<typeof WorksheetExportQuery>;

const zPickedCode = z
  .string()
  .trim()
  .max(60)
  .nullable()
  .transform((s) => (s ? s.toUpperCase() : null));

/** Sets the TPF no. and/or SC code of many lines at once; null clears it, a missing key leaves it. */
/**
 * Sets Finance's manual columns on many lines at once. A missing key leaves the field as it is; null puts it back to
 * automatic (or clears it). `discounts` sets only the flags it names.
 */
export const SetWorksheetInputsDto = z
  .object({
    lineIds: z.array(z.string().uuid()).min(1).max(5000),
    tpfNo: zPickedCode.optional(),
    scCode: zPickedCode.optional(),
    creditApproved: z.boolean().nullable().optional(),
    discounts: z.object(Object.fromEntries(DISCOUNT_KEYS.map((k) => [k, z.boolean().nullable().optional()])) as { [K in DiscountKey]: z.ZodOptional<z.ZodNullable<z.ZodBoolean>> }).optional(),
    srpPerLiter: z
      .string()
      .trim()
      .refine((v) => isDecimalString(v) && D(v).gt(0), { message: 'SRP per liter must be a number above 0, e.g. "110"' })
      .transform((v) => D(v).toFixed())
      .nullable()
      .optional(),
    noPriceCommission: z.boolean().nullable().optional(),
    /** The credit memo deduction from total sales (pesos); null removes it. */
    cmDeduction: z
      .string()
      .trim()
      .refine((v) => isDecimalString(v) && D(v).gt(0), { message: 'The credit memo deduction must be an amount above 0, e.g. "1000"' })
      .transform((v) => D(v).toFixed())
      .nullable()
      .optional(),
    /** Resolve the line's exception with a reason (it still pays nothing); null un-resolves it. */
    resolveReason: z.string().trim().min(3, 'Give a reason').max(500).nullable().optional(),
    /** true: this isn't the invoice line a "possibly paid before" share was paid on, so pay it; null / false: hold it again. */
    clearPaidBefore: z.boolean().nullable().optional(),
  })
  .refine((d) => Object.keys(d).some((k) => k !== 'lineIds' && (d as Record<string, unknown>)[k] !== undefined), { message: 'Nothing to change' });
export type SetWorksheetInputsDto = z.infer<typeof SetWorksheetInputsDto>;

export interface WorksheetUpload {
  id: string;
  fileName: string;
  createdAt: string;
}

export interface WorksheetView {
  uploads: WorksheetUpload[];
  batch: WorksheetUpload | null;
  months: { month: string; lines: number }[];
  month: string | null;
  /** What the worksheet was computed from. */
  setup: {
    customers: number;
    pricelists: number;
    ruleVersions: number;
    /** Saved ERIC6 price list rows (Price Lists page). */
    erpPrices: number;
    /** Channels whose SRP comes from an ERIC6 list in the latest rules (`srpFromErpList`). */
    erpSrpChannels: string[];
  };
  lines: WorksheetLine[];
  summary: WorksheetSummary;
  /** The payout batches locked from this month, newest first. */
  payouts: PayoutBatch[];
  /** Lines with a share paid from another month (not paid again here), and lines with a paid share that changed since. */
  register: { paidElsewhereLines: number; changedSincePaidLines: number; possiblyPaidLines: number };
  /** Agent code → the name of the person in People with that code or alias (codes matching nobody are left out). */
  agentNames: Record<string, string>;
  /** Salesman names on this month's invoices with no agent code yet (their lines are held), with how many lines. */
  unlinkedSalesmen: { name: string; lines: number }[];
  /**
   * Item numbers on this month's lines that are Bagani products: items on an ERIC6 price list named BAGANI
   * (highlighted on the Lines tab). Not every line sold on a Bagani list: those lists also carry other brands' items.
   */
  baganiItems?: string[];
  /** Choices for the per-line TPF no. and SC code (active ones). */
  options: {
    tpfs: { tpfNo: string; tpCode: string; amountPerLiter: string | null; type: string | null; customerName: string | null; invoiceNo: string | null }[];
    scs: { scCode: string; personCode: string; amountPerLiter: string | null; description: string | null }[];
  };
}
