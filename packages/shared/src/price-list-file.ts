/**
 * The company's monthly price list file (e.g. "SEPT 2026 PRICELIST.xlsx"), read into a new Channel pricelist version.
 * It is not Finance's commission workbook: it is the price list sent to customers, a workbook of print-style sheets
 * (COMET EU-C&I, COMET DR-C&I, COMET DR-SP, PLAT DL-C&I, …) with merged cells, several item codes in one cell, rows
 * shifted at page breaks and prices written "TBA" or "-". Pure: sheets in, a plan of changes and notes out.
 *
 * Rules (Finance, 2026-12-11; "Import: the monthly price list file" in docs/commission-rules.md):
 *  - DL = the Dealer (₱/PKG) columns, DR = the Distributor (₱/PKG) columns.
 *  - EU = "EU SRP" / "Suggested price"; in small-pack sheets, SRP per piece × pieces per box (a pail or drum is one
 *    piece: its SRP is already per package).
 *  - A sheet with no Distributor / Dealer / End-User columns (e.g. one priced by volume) is skipped.
 *  - The new version starts as a copy of a saved version: products and channels the file doesn't price (TB, PL, RM)
 *    keep their prices, and a blank, "TBA" or "-" keeps the saved price.
 * Anything the rules can't settle is left out and listed (a note), never guessed.
 */
import { litersPerPackage, type CommissionRules } from './commission-rules';
import type { Channel } from './enums';
import { cellText, type PricelistItemInput, type SheetRows } from './master-data';
import { D, type Decimal } from './money';

/** The channels the file prices. */
export const PRICE_FILE_CHANNELS = ['EU', 'DL', 'DR'] as const satisfies readonly Channel[];
export type PriceFileChannel = (typeof PRICE_FILE_CHANNELS)[number];

export interface PriceFileSheet {
  name: string;
  /** [row number, cells from column A], merged cells holding the merge's value (ExcelJS's in-memory reader). */
  rows: SheetRows;
}

export const PRICE_FILE_NOTE_KINDS = [
  'TWO_PACKAGINGS',
  'PACKAGE_SIZE',
  'NO_PRICE',
  'PRICES_DIFFER',
  'EU_BELOW',
  'DR_ABOVE_DL',
  'PER_LITER',
  'SMALL_PACK_EU',
  'NOT_IN_TABLE',
  'PACKAGING_CORRECTED',
  'WORTH_A_LOOK',
  'KEPT_BLANK',
  'CODE_TYPO',
  'SHIFTED_ROW',
] as const;
export type PriceFileNoteKind = (typeof PRICE_FILE_NOTE_KINDS)[number];

/** What each note means. fixByHand: something the file had was not saved, or saved without a price per liter. */
export const PRICE_FILE_NOTES: Record<PriceFileNoteKind, { label: string; fixByHand: boolean }> = {
  TWO_PACKAGINGS: { label: 'Listed twice with different packaging (not changed)', fixByHand: true },
  PACKAGE_SIZE: { label: 'Package size differs from the saved one (not changed)', fixByHand: true },
  NO_PRICE: { label: 'No usable price in the file: TBA, "-" or blank (not changed)', fixByHand: true },
  PRICES_DIFFER: { label: 'Different prices on different rows (that channel not changed)', fixByHand: true },
  EU_BELOW: { label: 'End-User price below Dealer or Distributor in the file (EU not changed)', fixByHand: true },
  DR_ABOVE_DL: { label: 'Distributor price above Dealer in the file (DL and DR not changed)', fixByHand: true },
  PER_LITER: { label: "Price doesn't match its own ₱/Liter column (that price not used)", fixByHand: true },
  SMALL_PACK_EU: { label: "Small-pack End-User price not set: the pieces per box aren't clear", fixByHand: true },
  NOT_IN_TABLE: { label: "New product whose packaging isn't in the packaging table (no price per liter)", fixByHand: true },
  PACKAGING_CORRECTED: { label: "Saved packaging corrected to the file's (the invoices name the file's size)", fixByHand: false },
  WORTH_A_LOOK: { label: 'Saved, but worth a look: Distributor above Dealer, or Dealer above End-User', fixByHand: false },
  KEPT_BLANK: { label: 'Blank, TBA or "-" in the file (saved price kept)', fixByHand: false },
  CODE_TYPO: { label: "Item code with a typo in the file (left out; the row's other codes are used)", fixByHand: false },
  SHIFTED_ROW: { label: 'Rows skipped: cells shifted at a page break or in a text box (their products are read from the other sheets)', fixByHand: false },
};

export interface PriceFileNote {
  kind: PriceFileNoteKind;
  /** The product code, when the note is about one product. */
  code: string | null;
  text: string;
}

export interface PriceFileSheetResult {
  name: string;
  read: boolean;
  /** Why a sheet was skipped, or what was read from it ("DR, DL" / "EU: SRP per piece × pieces"). */
  detail: string;
  /** Rows with an item code. */
  rows: number;
}

export interface PriceFileChange {
  kind: 'UPDATED' | 'NEW';
  code: string;
  /** The saved description, else the invoices', else the file's product name. */
  description: string | null;
  /** The saved packaging and prices of the file's channels; null for a new product. */
  before: { packaging: string | null; prices: Record<PriceFileChannel, string | null> } | null;
  /** The item as it is saved in the new version (every channel; TB / PL / RM as saved). */
  item: PricelistItemInput;
  /** Sheet rows the prices came from ("PLAT DR-C&I row 92"). */
  from: string[];
}

export interface PriceFilePlan {
  sheets: PriceFileSheetResult[];
  /** Distinct item codes read from the file. */
  products: number;
  changes: PriceFileChange[];
  /** Saved products the file prices the same. */
  unchanged: number;
  notes: PriceFileNote[];
}

export interface PriceFileInput {
  sheets: readonly PriceFileSheet[];
  /** The items of the version the new one starts from. */
  saved: readonly PricelistItemInput[];
  /** Item code (upper case) → an invoice's item description, from the deposit reports (e.g. "CRONUS AC 32 P18"). */
  invoiceDescriptions: ReadonlyMap<string, string>;
  /** The packaging table of the rules in force on the new version's date. */
  rules: Pick<CommissionRules, 'packaging'>;
}

// ───────────── cells ─────────────

const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
const label = (v: unknown) => clean(cellText(v)).toUpperCase();
/** An item code: Comet / Platinum style (FC0001, FP0001, FGE0001) or all digits. */
const CODE = /^(F[A-Z]{0,3}\d{4}|\d{2,5})$/;
const HAS_CODE = /F[A-Z]{0,3}\d{4}/;

/** A price cell: a plain positive number (commas and ₱ allowed); anything else (TBA, "-", shifted text, 0) is no price. */
function priceOf(v: unknown): Decimal | null {
  const t = cellText(v).replace(/[₱,\s]/g, '');
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  const d = D(t).toDecimalPlaces(4);
  return d.gt(0) ? d : null;
}

/** Packaging as written, upper case, a missing ")" closed ("DRUM (200L" → "DRUM (200L)"). */
export function priceFilePackaging(s: string | null | undefined): string {
  const k = clean(s ?? '').toUpperCase();
  return k.includes('(') && !k.includes(')') ? `${k})` : k;
}

/** Liters in a package from the size written in it ("PAIL (18L)" → 18, "BOX (12X250ML)" → 3); null for kg or none. */
function litersFromSize(pkg: string): Decimal | null {
  const m = /\((?:(\d+)\s*X\s*)?(\d+(?:\.\d+)?)\s*(L|ML)\)/.exec(pkg);
  if (!m) return null;
  const one = D(m[2]!).div(m[3] === 'ML' ? D('1000') : D('1'));
  return m[1] ? one.times(D(m[1])) : one;
}

/** The size in parentheses ("GALLON (4X4L)" → "4X4L"). */
const sizeOf = (pkg: string) => /\(([^)]*)\)/.exec(pkg)?.[1] ?? null;

/** How invoices write a size: "P18" for PAIL (18L), "D200" for DRUM (200L), "P15KG", "12X1L". */
function invoiceSizeToken(pkg: string): string | null {
  const m = /^(PAIL|DRUM)\s*\((\d+(?:\.\d+)?)\s*(L|KG)\)$/.exec(pkg);
  if (m) return `${m[1]![0]}${m[2]}${m[3] === 'KG' ? 'KG' : ''}`;
  return /\((\d+X\d+(?:\.\d+)?(?:L|ML|G))\)$/.exec(pkg)?.[1] ?? null;
}
const namesSize = (description: string, token: string | null) => !!token && new RegExp(`(^|\\s)${token.replace('.', '\\.')}(\\s|$|\\()`).test(description.toUpperCase());

const wire = (d: Decimal | null) => (d === null ? null : d.toFixed());
const savedPrice = (s: string | null | undefined) => (s && s.trim() ? D(s.trim()) : null);
const peso = (d: Decimal | null | undefined) => (d ? `₱${d.toFixed()}` : '-');

// ───────────── sheet layout ─────────────

type Unit = 'PKG' | 'LITER' | 'PC';
const UNIT = /\(\s*(?:₱|PHP|P)?\s*\/\s*(PKG|PACK|LITER|LITRE|L|PC|PCS|PIECE)\s*\)/;
function unitOf(text: string): Unit | null {
  const u = UNIT.exec(text)?.[1];
  if (!u) return null;
  return u === 'PKG' || u === 'PACK' ? 'PKG' : u.startsWith('P') ? 'PC' : 'LITER';
}
/** Which channel a price column's group header names; SRP alone is the End-User price (per piece in small packs). */
function channelOf(group: string): PriceFileChannel | 'SRP' | null {
  if (group.includes('DISTRIBUTOR')) return 'DR';
  if (group.includes('DEALER')) return 'DL';
  if (/EU SRP|END[- ]?USER|SUGGESTED (RETAIL )?PRICE/.test(group)) return 'EU';
  if (/^SRP\b/.test(group)) return 'SRP';
  return null;
}

/** Column indexes (0 = column A). A header merged over several columns is read from its first column, as the rows are. */
interface Layout {
  /** Data rows start after this row number. */
  after: number;
  code: number;
  /** The ITEM CODE header's other columns: a code there means the row is shifted. */
  codeElsewhere: number[];
  pkg: number;
  /** Every PRODUCT and DESCRIPTION column: the product's name is their distinct values. */
  name: number[];
  price: Partial<Record<PriceFileChannel, number>>;
  perLiter: Partial<Record<PriceFileChannel, number>>;
  /** Small packs: SRP per piece, and the per-package / per-piece columns of the first channel that has both. */
  srpPc: number | null;
  pcPkg: number | null;
  pc: number | null;
}

/**
 * Columns found by their headers: a row with ITEM CODE (within the sheet's first 20 rows), and under it, when it
 * has them, a row of units ((₱/PKG), (₱/Liter), (₱/PC)). A header merged over several columns names all of them.
 */
function layoutOf(rows: SheetRows): { layout: Layout } | { skip: string } {
  const hi = rows.slice(0, 20).findIndex(([, cells]) => Array.from(cells, label).some((l) => l.includes('ITEM CODE')));
  if (hi < 0) return { skip: 'no ITEM CODE header in its first 20 rows' };
  const [headRow, top] = rows[hi]!;
  const next = rows[hi + 1];
  const units = next && next[0] === headRow + 1 && Array.from(next[1], label).some((l) => unitOf(l)) ? next[1] : null;
  const width = Math.max(top.length, units?.length ?? 0);
  const cols: { group: string; unit: Unit | null }[] = [];
  let last = '';
  for (let c = 0; c < width; c++) {
    const unit = units ? unitOf(label(units[c])) : null;
    // A merged group header read without its merge (a streaming reader) is blank over its later columns.
    const group = label(top[c]) || (unit ? last : '');
    if (label(top[c])) last = group;
    cols.push({ group, unit: unit ?? unitOf(group) });
  }
  const where = (test: (g: string, u: Unit | null) => boolean) => cols.flatMap((col, i) => (test(col.group, col.unit) ? [i] : []));
  const first = (test: (g: string, u: Unit | null) => boolean) => where(test)[0] ?? null;
  const byChannel = (unit: (u: Unit | null) => boolean) =>
    Object.fromEntries(PRICE_FILE_CHANNELS.flatMap((ch) => {
      const col = first((g, u) => (channelOf(g) === ch || (ch === 'EU' && channelOf(g) === 'SRP' && u !== 'PC')) && unit(u));
      return col === null ? [] : [[ch, col]];
    })) as Partial<Record<PriceFileChannel, number>>;
  const price = byChannel((u) => u === 'PKG' || u === null);
  const srpPc = first((g, u) => channelOf(g) === 'SRP' && u === 'PC');
  const code = first((g) => g.includes('ITEM CODE'))!;
  const pkg = first((g) => /^(PKG|PACKAGING|PACKAGE)$/.test(g));
  if (pkg === null) return { skip: 'no PKG header' };
  if (!Object.keys(price).length && srpPc === null) {
    const groups = [...new Set(cols.filter((c) => c.unit && c.group).map((c) => c.group))];
    return { skip: `no Distributor, Dealer or End-User price columns${groups.length ? ` (its price columns: ${groups.join(', ')})` : ''}` };
  }
  // The per-piece check for small packs uses the first channel (in column order) with both a ₱/PKG and a ₱/PC column.
  const pcChannel = PRICE_FILE_CHANNELS.flatMap((ch) => {
    const pc = first((g, u) => channelOf(g) === ch && u === 'PC');
    return pc !== null && price[ch] !== undefined ? [{ ch, pkgCol: price[ch], pc }] : [];
  }).sort((a, b) => a.pkgCol - b.pkgCol)[0];
  return {
    layout: {
      after: units ? headRow + 1 : headRow,
      code,
      codeElsewhere: where((g) => g.includes('ITEM CODE')).slice(1),
      pkg,
      name: [...where((g) => /^(ITEM )?PRODUCT( NAME)?$/.test(g)), ...where((g) => g === 'DESCRIPTION')],
      price,
      perLiter: byChannel((u) => u === 'LITER'),
      srpPc,
      pcPkg: srpPc !== null && pcChannel ? pcChannel.pkgCol : null,
      pc: srpPc !== null && pcChannel ? pcChannel.pc : null,
    },
  };
}

const cellAt = (cells: readonly unknown[], col: number | null | undefined): unknown => (col === null || col === undefined ? null : cells[col]);

interface FileRow {
  sheet: string;
  brand: string | null;
  code: string;
  name: string;
  pkg: string;
  /** A channel the sheet has: its price, or null when blank / TBA / "-" / not used. A channel the sheet lacks is absent. */
  prices: Partial<Record<PriceFileChannel, Decimal | null>>;
  where: string;
}

// ───────────── the plan ─────────────

export function planPriceFile(input: PriceFileInput): PriceFilePlan {
  const notes: PriceFileNote[] = [];
  const note = (kind: PriceFileNoteKind, code: string | null, text: string) => notes.push({ kind, code, text });
  const sheets: PriceFileSheetResult[] = [];
  const rows: FileRow[] = [];

  for (const sheet of input.sheets) {
    const found = layoutOf(sheet.rows);
    if ('skip' in found) {
      sheets.push({ name: sheet.name, read: false, detail: found.skip, rows: 0 });
      continue;
    }
    const m = found.layout;
    const read: FileRow[] = [];
    let withCode = 0;
    for (const [n, cells] of sheet.rows) {
      if (n <= m.after) continue;
      const rawCode = clean(cellText(cellAt(cells, m.code)));
      if (!HAS_CODE.test(rawCode)) {
        const shifted = m.codeElsewhere.map((c) => clean(cellText(cells[c]))).find((t) => HAS_CODE.test(t));
        if (shifted) note('SHIFTED_ROW', null, `${sheet.name} row ${n}: "${shifted.slice(0, 90)}" (one column off its header)`);
        continue;
      }
      withCode++;
      const all = rawCode.split(/[,/&\s]+/).map((s) => s.trim().toUpperCase()).filter(Boolean);
      const pkg = priceFilePackaging(cellText(cellAt(cells, m.pkg)));
      const where = `${sheet.name} row ${n}`;
      const hasPrice = PRICE_FILE_CHANNELS.some((ch) => priceOf(cellAt(cells, m.price[ch])));
      // A text box or page-break leftover: words that aren't codes, no packaging, or codes in the packaging cell.
      const notCodeLike = (t: string) => !/^F[A-Z]{0,3}\d+$/.test(t) && !CODE.test(t);
      if (all.some(notCodeLike) || HAS_CODE.test(pkg) || !pkg) {
        if (hasPrice || all.some((t) => !/^F[A-Z]{0,3}\d+$/.test(t))) note('SHIFTED_ROW', null, `${where}: "${rawCode.slice(0, 90)}"`);
        continue;
      }
      const tokens = all.filter((t) => CODE.test(t));
      for (const t of all.filter((t) => !CODE.test(t))) note('CODE_TYPO', null, `${where}: "${t}" beside ${tokens.join(', ')}`);
      const name = clean([...new Set(m.name.map((c) => clean(cellText(cells[c]))).filter(Boolean))].join(' '));
      const prices: FileRow['prices'] = {};
      for (const ch of PRICE_FILE_CHANNELS) if (m.price[ch] !== undefined) prices[ch] = priceOf(cellAt(cells, m.price[ch]));
      // A package price must match its own ₱/Liter column, or the row is shifted: that price isn't used.
      const liters = litersFromSize(pkg);
      for (const ch of PRICE_FILE_CHANNELS) {
        const perL = priceOf(cellAt(cells, m.perLiter[ch]));
        const p = prices[ch];
        if (!p || !perL || !liters) continue;
        if (p.div(liters).minus(perL).abs().gt(perL.times(D('0.02')))) {
          note('PER_LITER', tokens[0] ?? null, `${where} ${tokens.join(', ')} ${ch}: ${peso(p)} for ${pkg}, but ${peso(perL)}/L beside it`);
          prices[ch] = null;
        }
      }
      if (m.srpPc !== null) {
        // Small packs: EU per box = SRP per piece × pieces per box, when the box's piece count ("(12X1L)") agrees with
        // the sheet's own per-package ÷ per-piece prices. A pail or drum is one piece: its SRP is per package.
        const srpPc = priceOf(cellAt(cells, m.srpPc));
        const inPkg = /\((\d+)\s*X/.exec(pkg)?.[1] ?? null;
        const perPkg = priceOf(cellAt(cells, m.pcPkg));
        const perPc = priceOf(cellAt(cells, m.pc));
        const pieces = perPkg && perPc ? perPkg.div(perPc) : null;
        if (!srpPc) prices.EU = null;
        else if (!inPkg && srpPc.gte(perPkg ?? D('0'))) prices.EU = srpPc;
        else if (inPkg && pieces && pieces.isInteger() && pieces.eq(D(inPkg))) prices.EU = srpPc.times(D(inPkg));
        else {
          prices.EU = null;
          note('SMALL_PACK_EU', tokens[0] ?? null, `${where} ${tokens.join(', ')}: ${pkg}, SRP ${peso(srpPc)}/pc, ${peso(perPkg)} per package, ${peso(perPc)} per piece`);
        }
      }
      for (const code of tokens) read.push({ sheet: sheet.name, brand: null, code, name, pkg, prices, where });
    }
    // The sheet's brand: the code prefix most of its products have (FC = Comet, FP = Platinum).
    const prefixes = new Map<string, number>();
    for (const r of read) {
      const p = /^F[A-Z]/.exec(r.code)?.[0];
      if (p) prefixes.set(p, (prefixes.get(p) ?? 0) + 1);
    }
    const brand = [...prefixes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    for (const r of read) rows.push({ ...r, brand });
    const channels = PRICE_FILE_CHANNELS.filter((ch) => m.price[ch] !== undefined);
    sheets.push({
      name: sheet.name,
      read: true,
      detail: [channels.join(', '), m.srpPc !== null ? 'EU: SRP per piece × pieces per box' : ''].filter(Boolean).join('; '),
      rows: withCode,
    });
  }

  const saved = new Map(input.saved.map((s) => [s.productCode.trim().toUpperCase(), s]));
  const literOf = (pkg: string | null | undefined) => litersPerPackage(input.rules, pkg);
  const byCode = new Map<string, FileRow[]>();
  for (const r of rows) byCode.set(r.code, [...(byCode.get(r.code) ?? []), r]);
  const changes: PriceFileChange[] = [];
  let unchanged = 0;
  const nameIn = (r: FileRow, desc: string | null) => !!desc && clean(desc).toUpperCase().includes(r.name.split(' ').slice(0, 2).join(' ').toUpperCase());

  for (const [code, all] of byCode) {
    // A product's prices come from its own brand's sheets (FC = Comet, FP = Platinum) when those list it.
    const prefix = /^F[A-Z]/.exec(code)?.[0];
    let cand = prefix && all.some((r) => r.brand === prefix) ? all.filter((r) => r.brand === prefix) : all;
    cand = cand.map((r) => ({ ...r }));
    const s = saved.get(code);
    const invoice = input.invoiceDescriptions.get(code) ?? null;
    const desc = s?.description || invoice || null;
    const about = `${code}${desc ? ` (${desc})` : ''}`;
    // "DRUM" on one row and "DRUM (180KG)" on another (or saved) are the same package: use the full name.
    const full = [...cand.map((r) => r.pkg), priceFilePackaging(s?.packaging)].filter((p) => p.includes('('));
    for (const r of cand) {
      if (r.pkg.includes('(')) continue;
      const fuller = [...new Set(full.filter((p) => p.startsWith(`${r.pkg} (`)))];
      if (fuller.length === 1) r.pkg = fuller[0]!;
    }
    // The same code on rows with different packaging: keep the rows whose product name matches what the code is.
    if (new Set(cand.map((r) => r.pkg)).size > 1) {
      const byName = cand.filter((r) => nameIn(r, desc));
      if (byName.length && new Set(byName.map((r) => r.pkg)).size === 1) cand = byName;
      else {
        note('TWO_PACKAGINGS', code, `${about}: ${cand.map((r) => `${r.where} ${r.pkg} "${r.name.slice(0, 40)}"`).join('; ')}`);
        continue;
      }
    }
    let pkg = cand[0]!.pkg;
    // A packaging the table doesn't list, when the table has the same size under the name Finance uses ("BOX (4X4L)"
    // → "GALLON (4X4L)").
    if (!literOf(pkg) && pkg.startsWith('BOX (') && literOf(pkg.replace('BOX (', 'GALLON ('))) pkg = pkg.replace('BOX (', 'GALLON (');
    // The file's package must be the same size as the saved one, or its prices would be for another package. Where the
    // invoices' item description names the file's size (P18 = 18 L pail) and not the saved one, the file is right.
    let packaging = s?.packaging ?? pkg;
    if (s?.packaging && priceFilePackaging(s.packaging) !== pkg) {
      const a = literOf(s.packaging);
      const b = literOf(pkg);
      const same = a && b ? a.eq(b) : !!sizeOf(priceFilePackaging(s.packaging)) && sizeOf(priceFilePackaging(s.packaging)) === sizeOf(pkg);
      if (!same) {
        if (invoice && namesSize(invoice, invoiceSizeToken(pkg)) && !namesSize(invoice, invoiceSizeToken(priceFilePackaging(s.packaging)))) {
          note('PACKAGING_CORRECTED', code, `${code}: ${s.packaging} → ${pkg} (invoices say "${invoice}")`);
          packaging = pkg;
        } else {
          note('PACKAGE_SIZE', code, `${code}: file ${pkg} (${cand[0]!.where}), saved ${s.packaging}${invoice ? `, invoices say "${invoice}"` : ''}`);
          continue;
        }
      }
    }
    const prices: Partial<Record<PriceFileChannel, Decimal>> = {};
    let conflicted = false;
    for (const ch of PRICE_FILE_CHANNELS) {
      let vals = cand.filter((r) => r.prices[ch]);
      if (new Set(vals.map((r) => r.prices[ch]!.toFixed())).size > 1) {
        const byName = vals.filter((r) => nameIn(r, desc));
        if (byName.length && new Set(byName.map((r) => r.prices[ch]!.toFixed())).size === 1) vals = byName;
        else {
          note('PRICES_DIFFER', code, `${code} ${ch}${desc ? ` (${desc})` : ''}: ${vals.map((r) => `${r.where} ${peso(r.prices[ch])}`).join(', ')}`);
          conflicted = true;
          continue;
        }
      }
      if (vals.length) prices[ch] = vals[0]!.prices[ch]!;
    }
    // The file's own prices out of order (End-User below Dealer or Distributor; Distributor above Dealer): a typo in the
    // file, so those prices aren't used.
    const top = [prices.DL, prices.DR].filter((p): p is Decimal => !!p);
    if (prices.EU && top.some((p) => p.gt(prices.EU!))) {
      note('EU_BELOW', code, `${about}: EU ${peso(prices.EU)}, DL ${peso(prices.DL)}, DR ${peso(prices.DR)} (${cand.map((r) => r.where).join(', ')})`);
      delete prices.EU;
    }
    if (prices.DR && prices.DL && prices.DR.gt(prices.DL)) {
      note('DR_ABOVE_DL', code, `${about}: DL ${peso(prices.DL)}, DR ${peso(prices.DR)}`);
      delete prices.DL;
      delete prices.DR;
    }
    if (!Object.keys(prices).length) {
      if (!conflicted) note('NO_PRICE', code, `${about}: ${cand.map((r) => r.where).join(', ')}`);
      continue;
    }
    const keptBlank = PRICE_FILE_CHANNELS.filter((ch) => !prices[ch] && cand.some((r) => ch in r.prices));
    // Distributor ≤ Dealer ≤ End-User, as everywhere else in the file: anything else is worth a look.
    const fin = Object.fromEntries(PRICE_FILE_CHANNELS.map((ch) => [ch, prices[ch] ?? savedPrice(s?.prices[ch])])) as Record<PriceFileChannel, Decimal | null>;
    if ((fin.DR && fin.DL && fin.DR.gt(fin.DL)) || (fin.DL && fin.EU && fin.DL.gt(fin.EU)) || (fin.DR && fin.EU && fin.DR.gt(fin.EU))) {
      note('WORTH_A_LOOK', code, `${about}: DR ${peso(fin.DR)}, DL ${peso(fin.DL)}, EU ${peso(fin.EU)}`);
    }
    const from = [...new Set(cand.map((r) => r.where))];
    if (s) {
      const next = Object.fromEntries((['EU', 'DL', 'DR', 'TB', 'PL', 'RM'] as const).map((ch) => [ch, wire(savedPrice(s.prices[ch]))])) as Record<Channel, string | null>;
      for (const ch of PRICE_FILE_CHANNELS) if (prices[ch]) next[ch] = prices[ch].toFixed();
      if (keptBlank.length) note('KEPT_BLANK', code, `${code} ${keptBlank.join(', ')}: kept ${keptBlank.map((ch) => (s.prices[ch] ? peso(savedPrice(s.prices[ch])) : 'blank')).join(', ')}`);
      const differs = PRICE_FILE_CHANNELS.some((ch) => next[ch] !== wire(savedPrice(s.prices[ch]))) || packaging !== s.packaging;
      if (!differs) {
        unchanged++;
        continue;
      }
      changes.push({
        kind: 'UPDATED',
        code,
        description: s.description ?? null,
        before: { packaging: s.packaging ?? null, prices: Object.fromEntries(PRICE_FILE_CHANNELS.map((ch) => [ch, wire(savedPrice(s.prices[ch]))])) as Record<PriceFileChannel, string | null> },
        item: { productCode: s.productCode, description: s.description ?? null, packaging, prices: next, perLiterTyped: s.perLiterTyped ?? null, srp: s.srp ? wire(savedPrice(s.srp)) : null },
        from,
      });
    } else {
      if (!literOf(pkg)) note('NOT_IN_TABLE', code, `${code}: ${pkg}`);
      const description = (invoice || cand[0]!.name || '').slice(0, 300) || null;
      changes.push({
        kind: 'NEW',
        code,
        description,
        before: null,
        item: {
          productCode: code,
          description,
          packaging: pkg,
          prices: { EU: wire(prices.EU ?? null), DL: wire(prices.DL ?? null), DR: wire(prices.DR ?? null), TB: null, PL: null, RM: null },
          perLiterTyped: null,
          srp: null,
        },
        from,
      });
    }
  }
  return { sheets, products: byCode.size, changes, unchanged, notes };
}

// ───────────── the file's date ─────────────

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const iso = (y: number, m: number, d: number) => {
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : null;
};

/**
 * The date the prices apply from, as the file writes it: "SEPTEMBER 1, 2026" in a sheet's first rows, else the month
 * in the file name ("SEPT 2026 PRICELIST.xlsx" → 2026-09-01). Null when neither says. Finance confirms it.
 */
export function priceFileDate(sheets: readonly PriceFileSheet[], fileName: string): string | null {
  const written = /\b(JANUARY|FEBRUARY|MARCH|APRIL|MAY|JUNE|JULY|AUGUST|SEPTEMBER|OCTOBER|NOVEMBER|DECEMBER)\s+(\d{1,2}),?\s+(\d{4})\b/;
  for (const s of sheets) {
    for (const [, cells] of s.rows.slice(0, 10)) {
      for (const v of cells) {
        const m = written.exec(label(v));
        const d = m && iso(Number.parseInt(m[3]!, 10), MONTHS.indexOf(m[1]!.slice(0, 3)) + 1, Number.parseInt(m[2]!, 10));
        if (d) return d;
      }
    }
  }
  const m = /\b(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*\.?[\s_-]*(\d{4})\b/.exec(fileName.toUpperCase());
  return m ? iso(Number.parseInt(m[2]!, 10), MONTHS.indexOf(m[1]!) + 1, 1) : null;
}
