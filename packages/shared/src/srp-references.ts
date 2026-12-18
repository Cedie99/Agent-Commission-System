/**
 * Similar items (Sales Support's SRP references, decided 2026-12-14): an item that isn't in the Platinum / Comet price
 * lists (e.g. a customer brand's engine oil) takes the SRP of a similar Platinum / Comet item Sales Support names.
 * The worksheet then prices the line with the similar item's ERIC6 brand list price for the line's channel
 * (`srpFromErpList`), per liter of the similar item’s own package of the same kind as the line’s (box, pail, drum: a
 * drum line takes its D200 drum price ÷ 200 L), on the SRP date; standard / non-standard is decided as for any other line. A reference counts from its date:
 * an earlier SO keeps the reference in force then. Kept by Sales Support (`pricelists:write`).
 *
 * Pure.
 */
import { z } from 'zod';
import { erpItemKey, erpSrpFor, erpUnitOf } from './erp-srp';
import { PACKAGING_MULTIPLIERS, packagingOf } from './packaging';
import { cellToIsoDate, zIsoDate } from './zod';

export const SrpReferenceDto = z.object({
  /** The item without a Platinum / Comet price, as ERIC6 numbers it (FGE1196, FGE1196-O…). */
  itemCode: z.string().trim().min(1).max(40),
  /** The similar Platinum / Comet item whose SRP it takes. */
  referenceCode: z.string().trim().min(1).max(40),
  effectiveFrom: zIsoDate,
  note: z.string().trim().max(500).nullable().optional(),
});
export type SrpReferenceDto = z.infer<typeof SrpReferenceDto>;

export interface SrpReferenceView {
  id: string;
  itemCode: string;
  itemDescription: string | null;
  referenceCode: string;
  referenceDescription: string | null;
  effectiveFrom: string;
  note: string | null;
  updatedAt: string;
  updatedBy: string | null;
}

/** A sold item with no price in any ERIC6 brand list and no similar item yet: a candidate for Sales Support. */
export interface SrpReferenceCandidate {
  itemCode: string;
  itemDescription: string;
  /** Its rows in the Sales Register uploads in use (credit memos left out). */
  salesLines: number;
  lastOrderDate: string;
}

/** The key both codes are stored and matched by (the deposit report's item number: "FP0636-O" → FP0636). */
export const srpReferenceKey = (code: string) => erpItemKey(code);

export interface SrpReferenceRow {
  itemKey: string;
  referenceKey: string;
  referenceCode: string;
  referenceDescription: string | null;
  /** 'YYYY-MM-DD' */
  effectiveFrom: string;
}

/** The item's similar item in force on a date (its latest reference from that date or earlier); null: none. */
export function srpReferenceOn<T extends Pick<SrpReferenceRow, 'effectiveFrom'>>(rows: readonly T[] | undefined, date: string): T | null {
  let best: T | null = null;
  for (const r of rows ?? []) if (r.effectiveFrom <= date && (!best || r.effectiveFrom > best.effectiveFrom)) best = r;
  return best;
}

/** The kind of package a description is sold in (BOX, PAIL, DRUM, LT…), from its packaging token; null: unknown. */
export const packageKindOf = (description: string | null | undefined): string | null => erpUnitOf(packagingOf(description ?? ''));

const KIND_NAME: Record<string, string> = {
  BOX: 'a box',
  PAIL: 'a pail',
  DRUM: 'a drum',
  LT: 'a liter',
};
export const packageKindName = (kind: string) => KIND_NAME[kind] ?? kind.toLowerCase();

/**
 * The similar item's ERIC6 brand list prices per liter, for a line: its price in the line's kind of package (a box for a
 * box…) ÷ the liters of ITS OWN package (read from its description: 12X800ML → 9.6 L, D200 → 200 L). {} when it isn't
 * sold in the line's kind of package, or its liters are unknown: the line is then held.
 */
export function similarItemSrp(
  rows: Parameters<typeof erpSrpFor>[0],
  date: string,
  linePackaging: string | null | undefined,
  referenceDescription: string | null | undefined,
): ReturnType<typeof erpSrpFor> {
  const refPackaging = packagingOf(referenceDescription ?? '');
  const kind = erpUnitOf(refPackaging);
  if (!kind || kind !== erpUnitOf(linePackaging)) return {};
  return erpSrpFor(rows, date, refPackaging, PACKAGING_MULTIPLIERS[refPackaging]);
}

/** Why two items can't be paired: they're sold in different kinds of package. null: they can be (or a kind is unknown). */
export function packageKindClash(item: { code: string; description: string | null }, reference: { code: string; description: string | null }): string | null {
  const a = packageKindOf(item.description);
  const b = packageKindOf(reference.description);
  return a && b && a !== b
    ? `${item.code} is sold in ${packageKindName(a)}, ${reference.code} in ${packageKindName(b)}: name a similar item sold in ${packageKindName(a)}`
    : null;
}

// ---------------------------------------------------------------------------------------------------------------
// Suggestions: a GUESS from the descriptions, for Sales Support to confirm. Never applied on its own.

/** Product types read from a description; an item and its suggestion must share the main ones. */
const TYPES: readonly (readonly [string, RegExp, boolean])[] = [
  // [label, pattern, main type]
  ['4T', /\b4T\b|4-STROKE|\bJASO\b|MOTORCYCLE/, true],
  ['2T', /\b2T\b|2-STROKE/, true],
  ['ATF', /\bATF\b|DEXRON|AUTOMATIC TRANS/, true],
  ['GEAR', /GEAR|\bGL-?\s?[1-6]\b|\bIGO\b/, true],
  ['HYDRAULIC', /HYDRAULIC|\bHYD\b|\bAW\b/, true],
  ['COOLANT', /COOLANT|ANTI-?\s?FREEZE/, true],
  ['BRAKE FLUID', /BRAKE/, true],
  ['GREASE', /GREASE|\bNLGI\b/, true],
  ['UTTF', /\bUTTF\b|TRACTOR|TRANSMISSION FLUID/, true],
  ['FORK OIL', /\bFORK\b/, true],
  ['COMPRESSOR', /COMPRESSOR/, true],
  ['TURBINE', /TURBINE/, true],
  ['SPINDLE', /SPINDLE/, true],
  ['SLIDEWAY', /SLIDEWAY/, true],
  ['QUENCHING', /QUENCH/, true],
  ['CUTTING', /CUTTING|SOLUBLE/, true],
  ['HEAT TRANSFER', /HEAT TRANSFER|THERMAL/, true],
  ['WIRE ROPE', /\bWRL\b|WIRE ROPE/, true],
  ['CHAIN', /\bCHAIN\b/, true],
  ['FOOD GRADE', /FOOD GRADE/, true],
  ['MARINE', /MARINE/, true],
  ['DIESEL', /DIESEL|\bC[DEFHIJK](-?\d)?\b/, false],
  ['SYNTHETIC', /\bSYN\b|SYNTHETIC|FULLY SYN/, false],
  ['EP', /\bEP\b/, false],
];

const COOLANT_COLOR = /\((G|P|B|R|Y)\)|\b(GREEN|PINK|BLUE|RED|YELLOW)\b/;
const GRADE_NUMBERS = new Set([
  '10',
  '15',
  '20',
  '22',
  '30',
  '32',
  '40',
  '46',
  '50',
  '60',
  '68',
  '80',
  '90',
  '100',
  '140',
  '150',
  '220',
  '250',
  '320',
  '460',
  '680',
]);

export interface SimilarItemFeatures {
  packaging: string;
  kind: string | null;
  /** 15W40, 10W, NLGI2, DOT3, GL4 aside, or a bare grade (40, 68, 140); null: none read. */
  grade: string | null;
  types: string[];
}

export function similarItemFeatures(description: string): SimilarItemFeatures {
  const d = ` ${description.toUpperCase().replace(/\s+/g, ' ')} `;
  const packaging = packagingOf(description);
  const types = TYPES.filter(([, re]) => re.test(d)).map(([t]) => t);
  const gl = /\bGL-?\s?([1-6])\b/.exec(d);
  if (gl) types.push(`GL${gl[1]}`);
  const color = types.includes('COOLANT') ? COOLANT_COLOR.exec(d) : null;
  if (color) types.push(`(${color[1] ?? color[2]![0]})`);
  // Packaging tokens (12X1, P20, D200…) are left out before reading a grade.
  const body = packaging ? d.replace(` ${packaging.toUpperCase()} `, ' ') : d;
  const multi = /(?<!\d)(\d{1,2})\s?W\s?-?\s?(\d{2,3})(?!\d)/.exec(body);
  const nlgi = /\bNLGI\s?#?\s?(\d{1,3})\b/.exec(body) ?? (types.includes('GREASE') ? /#\s?(\d)\b/.exec(body) : null);
  const sae = /\bSAE\s?(\d{2,3})\b/.exec(body);
  const dot = /\bDOT\s?-?\s?(\d(\.\d)?)\b/.exec(body);
  const mono = /\b(\d{1,2})W\b/.exec(body);
  const bare = [...body.matchAll(/(?<![\w.-])(\d{2,3})(?![\w.])/g)].map((m) => m[1]!).find((n) => GRADE_NUMBERS.has(n));
  const grade = multi ? `${multi[1]}W${multi[2]}` : nlgi ? `NLGI${nlgi[1]}` : dot ? `DOT${dot[1]}` : mono ? `${mono[1]}W` : sae ? sae[1]! : (bare ?? null);
  return { packaging, kind: erpUnitOf(packaging), grade, types };
}

/** The bottle in a box packaging (24X1 → 1, 12X800ML → 800ML); null: not a box of bottles. */
const bottleOf = (packaging: string) => /^\d+X(.+)$/i.exec(packaging)?.[1]?.toUpperCase() ?? null;

export interface SimilarItemSuggestion {
  code: string;
  description: string;
  /** Why: "same grade 20W50 · same type 4T · same pack 12X1". */
  why: string;
  /** Other brand items that score as well (Sales Support picks). */
  alsoPossible: string[];
}

/**
 * The brand list item that looks most like a description: sold in the same kind of package, with the same grade and
 * exactly the same main product types (4T, gear oil, hydraulic…); with no item of its grade, the closest grade of the same
 * types, marked DIFFERENT GRADE. A guess from the words of two descriptions, for Sales
 * Support to confirm or correct; null when nothing shares its package kind and grade (or, with no grade, its type).
 */
export function suggestSimilarItem(
  description: string,
  brandItems: readonly { code: string; description: string }[],
  itemCode?: string,
): SimilarItemSuggestion | null {
  const me = similarItemFeatures(description);
  const kind = me.kind;
  if (!kind) return null;
  const mainOf = (types: string[]) => types.filter((t) => TYPES.some(([l, , main]) => main && l === t));
  const myMain = mainOf(me.types);
  const myGl = me.types.find((t) => /^GL\d/.test(t));
  const itemKey = itemCode ? srpReferenceKey(itemCode) : null;
  const gradeGap = (g: string | null) => (me.grade && g && /^\d+$/.test(me.grade) && /^\d+$/.test(g) ? Math.abs(Number(me.grade) - Number(g)) : 1e9);
  const pick = (sameGrade: boolean) => {
    let best: {
      score: number;
      items: {
        code: string;
        description: string;
        why: string[];
        gap: number;
      }[];
    } = { score: -Infinity, items: [] };
    for (const b of brandItems) {
      if (itemKey && srpReferenceKey(b.code) === itemKey) continue;
      const f = similarItemFeatures(b.description);
      const theirGl = f.types.find((t) => /^GL\d/.test(t));
      if (myGl && theirGl && myGl !== theirGl) continue; // GL-1 gear oil isn’t GL-4
      if (f.kind !== kind) continue;
      if (sameGrade ? me.grade && f.grade !== me.grade : f.grade === me.grade) continue;
      const theirMain = mainOf(f.types);
      if (myMain.length !== theirMain.length || myMain.some((t) => !theirMain.includes(t))) continue; // the same main types
      if (!me.grade && !myMain.length) continue; // nothing to go by
      const shared = me.types.filter((t) => f.types.includes(t));
      const extra = f.types.filter((t) => !me.types.includes(t)).length + me.types.filter((t) => !f.types.includes(t)).length;
      const samePack = f.packaging === me.packaging;
      // A box of 24 × 1 L is closer to a box of 12 × 1 L than to a box of 4 gallons.
      const sameBottle = !samePack && bottleOf(f.packaging) !== null && bottleOf(f.packaging) === bottleOf(me.packaging);
      const score = (me.grade && sameGrade ? 10 : 0) + shared.length * 3 - extra * 2 + (samePack ? 2 : sameBottle ? 1 : 0);
      const why = [
        ...(me.grade ? [sameGrade ? `same grade ${me.grade}` : `DIFFERENT GRADE (${f.grade ?? 'none'}, not ${me.grade}): check`] : []),
        ...(shared.length ? [`same type ${shared.join(', ')}`] : []),
        samePack ? `same pack ${me.packaging}` : `also ${packageKindName(kind)} (${f.packaging})`,
      ];
      const gap = gradeGap(f.grade);
      if (score > best.score) best = { score, items: [{ ...b, why, gap }] };
      else if (score === best.score) best.items.push({ ...b, why, gap });
    }
    return best.items.sort((a, b) => a.gap - b.gap || a.description.length - b.description.length || a.code.localeCompare(b.code));
  };
  // No item of the same grade: the closest one of the same main type and package, marked DIFFERENT GRADE (Finance prices
  // some families at one SRP whatever the grade, e.g. Comet food grade hydraulic oils). Only for an item with a main type.
  const ranked = pick(true);
  const [top, ...rest] = ranked.length || !me.grade || !myMain.length ? ranked : pick(false);
  return top
    ? {
        code: top.code,
        description: top.description,
        why: top.why.join(' · '),
        alsoPossible: rest.slice(0, 5).map((r) => r.code),
      }
    : null;
}

// ---------------------------------------------------------------------------------------------------------------
// The fill-in sheet: downloaded with the items to name, filled in by Sales Support, uploaded back.

export const SIMILAR_ITEMS_SHEET = 'Similar items';
/** The one column Sales Support fills: Y (use the suggestion), another item code, or blank (skip for now). */
export const SIMILAR_ITEMS_ANSWER = 'Similar item (Y or code)';
export const SIMILAR_ITEMS_COLUMNS = ['Item', 'Description', 'Suggested similar item', 'Suggested description', SIMILAR_ITEMS_ANSWER] as const;

/**
 * The From of a similar item that applies to every order: being alike is a property of the two products, not of a date.
 * A later change is a new row from its own date (earlier orders keep the earlier one).
 */
export const SRP_REFERENCE_FROM_START = '2000-01-01';
const YES = new Set(['Y', 'YES', 'OK', '✓', 'X']);

export interface SimilarItemsUploadRow {
  rowNo: number;
  itemCode: string;
  itemDescription: string | null;
  referenceCode: string;
  effectiveFrom: string | null;
  note: string | null;
  errors: string[];
}

const text = (v: unknown) =>
  (v === null || v === undefined
    ? ''
    : typeof v === 'object' && 'result' in (v as object)
      ? String((v as { result: unknown }).result ?? '')
      : String(v)
  ).trim();

/**
 * Reads the uploaded sheet (header row first): rows with an Item and an answer. The answer is Y (the row's Suggested
 * similar item), or an item code; a row with no answer is left out (not named yet). Optional From and Note columns; a
 * row with no From takes `defaultFrom` (default: every order). Headers are matched case-insensitively.
 */
export function parseSimilarItemsSheet(
  headers: readonly string[],
  rows: readonly [number, unknown[]][],
  defaultFrom: string | null = SRP_REFERENCE_FROM_START,
): { rows: SimilarItemsUploadRow[]; missing: string[]; skipped: number } {
  const col = (name: string) => headers.findIndex((h) => h.trim().toLowerCase() === name.toLowerCase());
  const answer = headers.findIndex((h) => /^similar item\b/i.test(h.trim()));
  const at = {
    item: col('Item'),
    description: col('Description'),
    suggested: col('Suggested similar item'),
    similar: answer,
    from: col('From'),
    note: col('Note'),
  };
  const missing = [at.item < 0 ? 'Item' : null, at.similar < 0 ? 'Similar item' : null].filter((m): m is string => !!m);
  if (missing.length) return { rows: [], missing, skipped: 0 };
  const out: SimilarItemsUploadRow[] = [];
  let skipped = 0;
  const seen = new Map<string, number>();
  for (const [rowNo, cells] of rows) {
    const itemCode = text(cells[at.item]).toUpperCase();
    const typed = text(cells[at.similar]).toUpperCase();
    const suggested = at.suggested >= 0 ? text(cells[at.suggested]).toUpperCase() : '';
    const yes = YES.has(typed);
    const referenceCode = yes ? suggested || typed : typed;
    if (!itemCode || !referenceCode) {
      if (itemCode || referenceCode) skipped++;
      continue;
    }
    const errors: string[] = [];
    if (yes && !suggested) errors.push(`“${typed}” but there is no suggestion on this row: type the similar item’s code`);
    const rawFrom = at.from >= 0 ? cells[at.from] : null;
    const effectiveFrom = text(rawFrom) ? cellToIsoDate(rawFrom) : defaultFrom;
    if (!effectiveFrom)
      errors.push(text(rawFrom) ? `From “${text(rawFrom)}” isn’t a date` : 'No From date (fill the From column, or give a date for the upload)');
    if (itemCode.length > 40 || referenceCode.length > 40) errors.push('Item codes are at most 40 characters');
    if (srpReferenceKey(itemCode) === srpReferenceKey(referenceCode)) errors.push('An item can’t be its own similar item');
    const key = `${srpReferenceKey(itemCode)}|${effectiveFrom}`;
    const dup = seen.get(key);
    if (dup) errors.push(`${itemCode} is named twice from ${effectiveFrom} (rows ${dup} and ${rowNo})`);
    else seen.set(key, rowNo);
    const note = at.note >= 0 ? text(cells[at.note]).slice(0, 500) || null : null;
    const itemDescription = at.description >= 0 ? text(cells[at.description]) || null : null;
    out.push({
      rowNo,
      itemCode,
      itemDescription,
      referenceCode,
      effectiveFrom,
      note,
      errors,
    });
  }
  return { rows: out, missing, skipped };
}

/** What an upload row does: NEW, UPDATE (another similar item or note from that date), SAME (already saved) or ERROR. */
export interface SimilarItemsUploadPlanRow extends SimilarItemsUploadRow {
  action: 'NEW' | 'UPDATE' | 'SAME' | 'ERROR';
  referenceDescription: string | null;
  /** UPDATE: the similar item it replaces. */
  before: string | null;
}

export interface SimilarItemsUploadResult {
  applied: boolean;
  counts: Record<SimilarItemsUploadPlanRow['action'], number>;
  /** Rows with an Item but no Similar item (or the reverse): left out. */
  skipped: number;
  rows: SimilarItemsUploadPlanRow[];
}

export const SimilarItemsUploadDto = z.object({
  /** The From for rows without one. */
  effectiveFrom: zIsoDate.optional(),
  /** 'true': save (refused while a row has an error). Otherwise only checks the file. */
  apply: z.enum(['true', 'false']).default('false'),
});
export type SimilarItemsUploadDto = z.infer<typeof SimilarItemsUploadDto>;
