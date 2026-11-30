/**
 * Packaging → volume lookup, transcribed verbatim from Finance's deposit/collection workbook
 * (the `<MONTH>` sheet's `Packaging` and `Volume` columns, and the `Sheet1` token list they're
 * built from). See docs/commission-rules.md for the citation. Do not "fix" the 3-token gap below —
 * it's a gap in Finance's own sheet (a token `Sheet1` can match that the `Volume` formula never
 * handles), not a bug introduced here; replicate it as a missing multiplier, not a guessed one.
 */
import { D } from './money';

/** `Sheet1` column A, in order (first match wins when searching Item Description). De-duplicated;
 *  the original sheet repeats "6X2" three times and "12X1" twice with no effect on behaviour. */
export const PACKAGING_TOKENS: string[] = [
  '12X180',
  '24X500G',
  '12X1',
  '12X800ML',
  '12X900ML',
  '12X250',
  '36X150',
  '24X175',
  '24X1',
  '24X450ML',
  '6X4',
  '4X4',
  '60X120ML',
  '60X200ML',
  'P18',
  'P20',
  'D200',
  '24X270',
  '12X900',
  '12X500',
  'LITER',
  'P15',
  '24X800',
  'D180',
  'PCS',
  '60X100',
  '12X450',
  '12X650',
  '144X50',
  '24X300',
  '12X500G',
  'P15KG',
  '24X500ML',
  '24X270ML',
  '12X250ML',
  '36X150ML',
  '24X175G',
  'D180KG',
  '100X10G',
  '12X500ML',
  '24X120ML',
  '60X100ML',
  '24X800ML',
  '20X1',
  '1KG',
  'D208',
  '12X1.1L',
  '12X180ML',
  '24X300ML',
  '12X650ML',
  '500 GRAMS',
  'BND200',
  '6X2KG',
  '6X2',
  '24X0.5KG',
  '24X650ML',
  '24X250ML',
  '50X250ML',
];

/**
 * Token → multiplier (qty × multiplier = liters), from the `Volume` column's nested IF chain,
 * first occurrence wins (later duplicate branches for the same token are unreachable in the
 * original formula too). `6X2KG`, `24X650ML` and `24X250ML` are deliberately absent: they're
 * real `Sheet1` tokens the `Volume` formula never has a branch for, so a match on them yields
 * no liters (held as an import exception), the same outcome the original sheet produces.
 */
export const PACKAGING_MULTIPLIERS: Record<string, string> = {
  '12X1.1L': '13.2',
  '12X180': '2.16',
  '24X500G': '12',
  '12X1': '12',
  '12X800ML': '9.6',
  '12X900ML': '10.8',
  '12X250': '3',
  '36X150': '5.4',
  '24X175': '4.2',
  '24X1': '24',
  '24X450ML': '10.8',
  '6X4': '24',
  '4X4': '16',
  '60X120ML': '7.2',
  '60X200ML': '12',
  P18: '18',
  P20: '20',
  D200: '200',
  '24X270': '6.48',
  '12X900': '10.8',
  '12X500': '6',
  LITER: '1',
  P15: '15',
  '24X800': '19.2',
  D180: '180',
  PCS: '0',
  '60X100': '6',
  '12X450': '5.4',
  '12X650': '7.8',
  '144X50': '7.2',
  '24X300': '7.2',
  '12X500G': '6',
  P15KG: '15',
  '24X500ML': '12',
  '24X270ML': '6.48',
  '12X250ML': '3',
  '36X150ML': '5.4',
  '24X175G': '4.2',
  D180KG: '180',
  '100X10G': '1',
  '12X500ML': '6',
  '24X120ML': '2.88',
  '60X100ML': '6',
  '24X800ML': '19.2',
  '20X1': '20',
  '1KG': '1',
  '24X300ML': '7.2',
  D208: '208',
  '12X650ML': '7.8',
  '500 GRAMS': '0.5',
  '12X180ML': '2.16',
  BND200: '200',
  '6X2': '12',
  '24X0.5KG': '12',
  '50X250ML': '12.5',
};

/**
 * Case-insensitive, whole-"word" substring match against PACKAGING_TOKENS, replicating
 * `SEARCH(" "&token&" ", " "&description&" ")` — first token (in Sheet1 order) that appears as a
 * space-delimited phrase inside the description.
 */
export function matchPackaging(description: string): string | null {
  const padded = ` ${description.toUpperCase()} `;
  for (const token of PACKAGING_TOKENS) {
    if (padded.includes(` ${token.toUpperCase()} `)) return token;
  }
  return null;
}

/** qty × the matched token's multiplier, or null if no token matches or the match has no multiplier. */
export function deriveLiters(description: string, qty: string): string | null {
  const token = matchPackaging(description);
  if (token === null) return null;
  const multiplier = PACKAGING_MULTIPLIERS[token];
  if (multiplier === undefined) return null;
  return D(qty).times(D(multiplier)).toFixed(4);
}
