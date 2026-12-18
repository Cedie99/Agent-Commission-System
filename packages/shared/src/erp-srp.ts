/**
 * SRP from ERIC6's brand price lists (the Price Lists page): a channel's rules can name the end of a list name
 * (`srpFromErpList`, e.g. DR → "DISTRIBUTOR"), and the line's SRP is then the product's price in that brand list
 * (PLATINUM DISTRIBUTOR, COMET DISTRIBUTOR, CHEMICAL PRICELIST DISTRIBUTOR…) in force on the invoice date, ÷ the
 * liters in the unit priced. Found on Finance's September 2026 sheet for SS JOYZ: every DR line's SRP is PLATINUM
 * DISTRIBUTOR's on its invoice date (a box of ATF DX III at ₱2,208 ÷ 12 L = 184), every DL line's PLATINUM DEALER's.
 *
 * Pure. Only brand lists count: not the DRO copies ("DRO PLATINUM DISTRIBUTOR"), the percentage lists ("6% DRO …")
 * nor a customer's own list. A product found in two brand lists at different prices is ambiguous: no ERIC6 SRP (the
 * channel pricelist's applies).
 */
import { D } from './money';
import { reportItemNumber } from './collection-report';

export interface ErpPriceRow {
  priceList: string;
  itemCode: string;
  unit: string;
  /** 'YYYY-MM-DD' */
  effectiveFrom: string;
  unitPrice: string;
}

/** "PLATINUM DISTRIBUTOR" → "DISTRIBUTOR" if it is a brand list ending with one of these, else null. */
export function brandListSuffix(priceList: string, suffixes: readonly string[]): string | null {
  const name = priceList.trim().toUpperCase().replace(/\s+/g, ' ');
  if (/^(DRO |\d)/.test(name)) return null;
  for (const s of suffixes) if (name.endsWith(` ${s}`) && name.length > s.length + 1) return s;
  return null;
}

/**
 * The ERIC6 unit (U/M) a packaging is priced in. Either a channel pricelist packaging ("BOX (12X1L)" → BOX,
 * "LITER (1L)" → LT) or the deposit report's packaging token, read from the item description ("12X1" → BOX,
 * "P18" → PAIL, "D200" → DRUM, "LITER" → LT). null: no unit (the line gets no ERIC6 SRP).
 */
export function erpUnitOf(packaging: string | null | undefined): string | null {
  const p = packaging?.trim().toUpperCase() ?? '';
  if (/^\d+X/.test(p)) return 'BOX';
  if (/^P\d/.test(p)) return 'PAIL';
  if (/^(D\d|BND\d)/.test(p)) return 'DRUM';
  const word = p.match(/^[A-Z]+/)?.[0];
  if (!word) return null;
  return ({ LITER: 'LT', GALLON: 'GAL', PCS: 'PC' } as Record<string, string>)[word] ?? word;
}

/** The product key a price list item number matches in the deposit report ("FP0189-O" → FP0189, "0000000708-O" → 708). */
export const erpItemKey = (itemCode: string) => reportItemNumber(itemCode.trim().toUpperCase()).value;

/**
 * The key an item is priced by: erpItemKey without ERIC6's "-N" / "-N2" suffix as well. Invoices from Feb to Oct 2025 bill
 * items as "FGE0456-N2", the same product ERIC6's price lists have only as "FGE0456-O" (647 of 667 such pairs have the
 * same description; no list prices a "-N2" code). Found 2026-12-18.
 */
export const erpPriceKey = (itemCode: string) => erpItemKey(itemCode.trim().toUpperCase().replace(/-N\d?$/, ''));

/**
 * Indexes brand list rows by product key, for `erpSrpFor`. Rows of other lists are dropped.
 */
export function indexErpPrices(rows: readonly ErpPriceRow[], suffixes: readonly string[]): Map<string, (ErpPriceRow & { suffix: string })[]> {
  const out = new Map<string, (ErpPriceRow & { suffix: string })[]>();
  for (const r of rows) {
    const suffix = brandListSuffix(r.priceList, suffixes);
    if (!suffix) continue;
    const k = erpPriceKey(r.itemCode);
    (out.get(k) ?? out.set(k, []).get(k)!).push({ ...r, suffix, unit: r.unit.trim().toUpperCase() });
  }
  return out;
}

/**
 * A product's price per liter by list suffix on a date: for each brand list, its latest price on or before the date in
 * the packaging's unit, ÷ liters per package. Leaves out a suffix whose brand lists disagree.
 */
export function erpSrpFor(
  rows: readonly (ErpPriceRow & { suffix: string })[] | undefined,
  date: string,
  packaging: string | null | undefined,
  litersPerPackage: string | null | undefined,
): Record<string, { perLiter: string; list: string; from: string }> {
  const unit = erpUnitOf(packaging);
  if (!rows?.length || !unit || !litersPerPackage || !D(litersPerPackage).gt(0)) return {};
  const latest = new Map<string, ErpPriceRow & { suffix: string }>(); // per list
  for (const r of rows) {
    if (r.unit !== unit || r.effectiveFrom > date) continue;
    const had = latest.get(r.priceList);
    if (!had || r.effectiveFrom > had.effectiveFrom) latest.set(r.priceList, r);
  }
  const out: Record<string, { perLiter: string; list: string; from: string }> = {};
  const bySuffix = new Map<string, (ErpPriceRow & { suffix: string })[]>();
  for (const r of latest.values()) (bySuffix.get(r.suffix) ?? bySuffix.set(r.suffix, []).get(r.suffix)!).push(r);
  for (const [suffix, list] of bySuffix) {
    if (new Set(list.map((r) => D(r.unitPrice).toFixed())).size > 1) continue; // two brands, two prices: ambiguous
    const r = list[0]!;
    out[suffix] = { perLiter: D(r.unitPrice).div(D(litersPerPackage)).toFixed(), list: r.priceList.trim(), from: r.effectiveFrom };
  }
  return out;
}

/** A price list name compared loosely: upper case, single spaces. */
export const erpListKey = (name: string) => name.trim().toUpperCase().replace(/\s+/g, ' ');

/**
 * The lists to read an invoice's own SRP from, in order: its Price List without the copy prefix ERIC6 puts on
 * derived lists ("6% DRO PLATINUM DISTRIBUTOR" → PLATINUM DISTRIBUTOR, "DRO TYREPHIL" → TYREPHIL, "30D DRO TAN GROUP
 * OF CO." → TAN GROUP OF CO.), then the list as written (some exist only as a DRO list). Keys (`erpListKey`).
 */
export function invoiceListNames(priceList: string | null | undefined): string[] {
  const exact = erpListKey(priceList ?? '');
  if (!exact) return [];
  const base = exact.replace(/^(\d+(\.\d+)?%?D?\s+)?(DRO\s+)?/, '');
  return [...new Set([base, exact].filter(Boolean))];
}

/**
 * A product's SRP per liter from the first of `lists` (keys, `invoiceListNames`) that prices it in the line's unit on
 * the invoice date: its latest price on or before the date ÷ liters per unit. null: none does.
 */
export function erpListSrp(
  rows: readonly ErpPriceRow[] | undefined,
  lists: readonly string[],
  date: string,
  packaging: string | null | undefined,
  litersPerPackage: string | null | undefined,
): { perLiter: string; list: string; from: string } | null {
  const unit = erpUnitOf(packaging);
  if (!rows?.length || !unit || !litersPerPackage || !D(litersPerPackage).gt(0)) return null;
  for (const list of lists) {
    let best: ErpPriceRow | undefined;
    for (const r of rows) {
      if (r.unit !== unit || r.effectiveFrom > date || erpListKey(r.priceList) !== list) continue;
      if (!best || r.effectiveFrom > best.effectiveFrom) best = r;
    }
    if (best) return { perLiter: D(best.unitPrice).div(D(litersPerPackage)).toFixed(), list: best.priceList.trim(), from: best.effectiveFrom };
  }
  return null;
}
