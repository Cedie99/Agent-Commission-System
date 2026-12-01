/**
 * Packaging → Volume, replicating the `Packaging` (G) and `Volume` (H) columns of Finance's monthly
 * deposit-collection sheet (e.g. `JUNE 2026`), which are built from the `Sheet1` token list:
 *
 *   G = IFERROR(INDEX(Sheet1!$A:$A, MATCH(TRUE, ISNUMBER(SEARCH(" "&Sheet1!$A:$A&" ", " "&E&" ")), 0)), "")
 *   H = IF(G="12X1.1L", F*12*1.1, IF(G="12X180", F*12*0.18, … , 0))
 *
 * Do not "clean up" the quirks below — they are what the sheet does, and the generated report has to
 * match it cell for cell.
 */
import { D, type Decimal } from './money';

/**
 * `Sheet1` column A, in sheet order (first match wins). Row 1 is the header "PACKAGING", which the
 * formula searches too, so an Item Description containing the word PACKAGING gets packaging
 * "PACKAGING" (and volume 0). The sheet repeats "6X2" three times and "12X1" twice; the repeats can
 * never be reached by MATCH, so they are left out.
 */
export const PACKAGING_TOKENS: readonly string[] = [
  'PACKAGING',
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
 * Volume per unit of Quantity for each packaging token: the `Volume` formula's nested IF chain,
 * first branch wins (later duplicate branches, e.g. `12X900ML → F*12*900`, are unreachable in the
 * sheet too). A token with no entry here — `PACKAGING`, and blank packaging — has volume 0, as the
 * formula's final `0` does.
 *
 * `24X650ML`, `24X250ML` and `6X2KG` have no branch in the formula. Finance types their volumes in
 * by hand instead (e.g. 19 × MP FOAM CLEANER 24X650ML = 296.4), so they're included here with the
 * per-unit volume those hand-entered values use: 24 × 0.65, 24 × 0.25 and 6 × 2.
 */
export const PACKAGING_MULTIPLIERS: Readonly<Record<string, string>> = {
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
  // Not in the formula; Finance's hand-entered values (see above).
  '24X650ML': '15.6',
  '24X250ML': '6',
  '6X2KG': '12',
};

/**
 * The `Packaging` cell for an Item Description: the first token (in `Sheet1` order) that appears as a
 * space-delimited phrase in the description, case-insensitive, as `SEARCH(" "&token&" ", " "&desc&" ")`.
 *
 * Returns '' when nothing matches (the IFERROR fallback). One more quirk: the formula searches the
 * whole column A:A, whose empty cells below the list make the search string "  " (two spaces). So a
 * description with two spaces in a row, or a leading/trailing space, that matches no real token gets
 * INDEX of an empty cell, which Excel shows as 0 — returned here as '0'.
 */
export function packagingOf(description: string): string {
  const padded = ` ${description.toUpperCase()} `;
  for (const token of PACKAGING_TOKENS) {
    if (padded.includes(` ${token.toUpperCase()} `)) return token;
  }
  return padded.includes('  ') ? '0' : '';
}

/** The `Volume` cell: Quantity × the packaging's per-unit volume, or 0 if the packaging has none. */
export function volumeOf(packaging: string, quantity: Decimal): Decimal {
  const m = PACKAGING_MULTIPLIERS[packaging];
  return m === undefined ? D('0') : quantity.times(D(m));
}
