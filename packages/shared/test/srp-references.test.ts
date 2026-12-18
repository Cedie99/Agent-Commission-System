import { describe, expect, it } from 'vitest';
import { packageKindClash, parseSimilarItemsSheet, SIMILAR_ITEMS_COLUMNS, SRP_REFERENCE_FROM_START, similarItemFeatures, similarItemSrp, suggestSimilarItem } from '../src';

// Made-up brand items, in the style of ERIC6's descriptions.
const brand = [
  { code: 'FP0624', description: '4T X-RACE 20W50 12X1' },
  { code: 'FP0625', description: '4T X-RACE 20W50 D200' },
  { code: 'FP0255', description: '4T BLAST 10W40 12X800ML' },
  { code: 'FP0462', description: 'ROADTEK 20W50 12X1' },
  { code: 'FP0193', description: 'GEAR-X GL4 SAE 140 P20' },
  { code: 'FC0335', description: 'CELESTA CARE GL1 140 P20' },
  { code: 'FC0307', description: 'HYFLO AW 68 P20' },
  { code: 'FC0328', description: 'COMET WRL MARINE (ASPHALT BASED) D180KG' },
  { code: 'FP0973', description: 'SYNTHERM EP NLGI 3 P15KG' },
  { code: 'FP1241', description: 'PLATINUM RADIATOR COOLANT (P) P20' },
  { code: 'FP1238', description: 'PLATINUM RADIATOR COOLANT (G) P20' },
];

describe('similarItemFeatures', () => {
  it('reads the package, grade and types', () => {
    expect(similarItemFeatures('SAMPLE 4T TEMPEST 20W50 12X1')).toEqual({ packaging: '12X1', kind: 'BOX', grade: '20W50', types: ['4T'] });
    expect(similarItemFeatures('SAMPLE GEAR OIL GL5/EP80W90 P18').grade).toBe('80W90');
    expect(similarItemFeatures('PRO 100 SAE 40 P20').grade).toBe('40');
    expect(similarItemFeatures('SAMPLE EP GREASE #3 P15KG').grade).toBe('NLGI3');
    expect(similarItemFeatures('SAMPLE HYDRAULIC OIL ISO VG 68 D200')).toMatchObject({ kind: 'DRUM', grade: '68', types: ['HYDRAULIC'] });
  });
});

describe('suggestSimilarItem (a guess for Sales Support to confirm)', () => {
  it('matches the grade, the main type and the package', () => {
    const s = suggestSimilarItem('SAMPLE 4T TEMPEST 20W50 12X1', brand);
    expect(s?.code).toBe('FP0624');
    expect(s?.why).toBe('same grade 20W50 · same type 4T · same pack 12X1');
    expect(suggestSimilarItem('SAMPLE 4T TEMPEST 20W50 D200', brand)?.code).toBe('FP0625');
  });

  it('never crosses main types, GL levels or package kinds', () => {
    // A 20W50 engine oil that isn't a 4T: not the 4T X-RACE.
    expect(suggestSimilarItem('SAMPLE GEO 20W50 12X1', brand)?.code).toBe('FP0462');
    expect(suggestSimilarItem('SAMPLE GEAR OIL GL1 SAE 140 P20', brand)?.code).toBe('FC0335');
    expect(suggestSimilarItem('SAMPLE MARINE ENGINE OIL 2040 D200', brand)).toBeNull();
    expect(suggestSimilarItem('SAMPLE 4T 10W40 P20', brand)).toBeNull(); // only a box of 4T 10W40
  });

  it('keeps the coolant colour, and never suggests the item itself', () => {
    expect(suggestSimilarItem('SAMPLE ANTI-FREEZE COOLANT (P) P20', brand)?.code).toBe('FP1241');
    const self = suggestSimilarItem('4T X-RACE 20W50 12X1', brand, 'FP0624-O');
    expect(self?.code).not.toBe('FP0624');
    expect(self?.why).toMatch(/^DIFFERENT GRADE/);
  });
});

describe('similarItemSrp: per liter of the similar item’s own package', () => {
  const rows = [
    { priceList: 'PLATINUM DEALER', itemCode: 'FP0624', unit: 'BOX', unitPrice: '2388', effectiveFrom: '2026-09-01', suffix: 'DEALER' },
    { priceList: 'PLATINUM DEALER', itemCode: 'FP0255', unit: 'BOX', unitPrice: '1920', effectiveFrom: '2026-09-01', suffix: 'DEALER' },
  ];
  it('divides by its liters, not the line’s', () => {
    // A 12X800ML (9.6 L) line named like a 12X1 item: ₱2,388 ÷ 12 L, not ÷ 9.6 L.
    expect(similarItemSrp([rows[0]!], '2026-10-01', '12X800ML', '4T X-RACE 20W50 12X1').DEALER?.perLiter).toBe('199');
    expect(similarItemSrp([rows[1]!], '2026-10-01', '12X1', '4T BLAST 10W40 12X800ML').DEALER?.perLiter).toBe('200');
  });
  it('has no price for a line in another kind of package', () => {
    expect(similarItemSrp([rows[0]!], '2026-10-01', 'D200', '4T X-RACE 20W50 12X1')).toEqual({});
  });
  it('packageKindClash explains it', () => {
    expect(packageKindClash({ code: 'X1', description: 'SAMPLE 20W50 D200' }, { code: 'FP0624', description: '4T X-RACE 20W50 12X1' })).toBe(
      'X1 is sold in a drum, FP0624 in a box: name a similar item sold in a drum',
    );
    expect(packageKindClash({ code: 'X1', description: null }, { code: 'FP0624', description: '4T X-RACE 20W50 12X1' })).toBeNull();
  });
});

describe('parseSimilarItemsSheet', () => {
  it('reads the downloaded sheet’s one answer column: Y, a code, or blank', () => {
    const r = parseSimilarItemsSheet([...SIMILAR_ITEMS_COLUMNS], [
      [2, ['X1', 'SAMPLE 4T 20W50 12X1', 'FP0624', '4T X-RACE 20W50 12X1', 'y']],
      [3, ['X2', 'SAMPLE GEO 20W50 SL D200', 'FP0462', 'ROADTEK 20W50 D200', 'FC0238']],
      [4, ['X3', 'SAMPLE SPECIAL OIL P20', '(none found)', '', '']],
      [5, ['X4', 'SAMPLE', '', '', 'Y']],
    ]);
    expect(r.rows.map((x) => [x.itemCode, x.referenceCode, x.effectiveFrom, x.errors])).toEqual([
      ['X1', 'FP0624', SRP_REFERENCE_FROM_START, []],
      ['X2', 'FC0238', SRP_REFERENCE_FROM_START, []],
      ['X4', 'Y', SRP_REFERENCE_FROM_START, ['“Y” but there is no suggestion on this row: type the similar item’s code']],
    ]);
    expect(r.skipped).toBe(1); // X3: blank, stays on hold
  });

  const headers = ['Item', 'Description', 'Sales lines', 'Last ordered', 'Suggested similar item', 'Suggested description', 'Why suggested', 'Similar item', 'From', 'Note'];
  it('reads the named rows and leaves out the blank ones', () => {
    const r = parseSimilarItemsSheet(
      headers,
      [
        [2, ['x1-o', 'SAMPLE 4T 20W50 12X1', 9, '', 'FP0624', '', '', ' fp0624 ', new Date('2026-01-01T00:00:00Z'), 'same oil']],
        [3, ['X2', 'SAMPLE', 3, '', 'FP0462', '', '', '', '', '']], // suggestion not confirmed: left out
        [4, ['X3', '', 1, '', '', '', '', 'FP0462', '', '']],
      ],
      '2025-01-01',
    );
    expect(r.missing).toEqual([]);
    expect(r.rows).toEqual([
      { rowNo: 2, itemCode: 'X1-O', itemDescription: 'SAMPLE 4T 20W50 12X1', referenceCode: 'FP0624', effectiveFrom: '2026-01-01', note: 'same oil', errors: [] },
      { rowNo: 4, itemCode: 'X3', itemDescription: null, referenceCode: 'FP0462', effectiveFrom: '2025-01-01', note: null, errors: [] },
    ]);
    expect(r.skipped).toBe(1);
  });

  it('flags bad rows', () => {
    const r = parseSimilarItemsSheet(['Item', 'Similar item', 'From'], [
      [2, ['X1', 'FP0624', 'soon']],
      [3, ['X2', 'FP0624', '']],
      [4, ['FP0624-O', 'FP0624', '2026-01-01']],
      [5, ['X4', 'FP0624', '2026-01-01']],
      [6, ['X4', 'FP0462', '2026-01-01']],
    ], null);
    expect(r.rows.map((x) => x.errors)).toEqual([
      ['From “soon” isn’t a date'],
      ['No From date (fill the From column, or give a date for the upload)'],
      ['An item can’t be its own similar item'],
      [],
      ['X4 is named twice from 2026-01-01 (rows 5 and 6)'],
    ]);
  });

  it('needs the Item and Similar item columns', () => {
    expect(parseSimilarItemsSheet(['Code', 'Similar'], [], null).missing).toEqual(['Item', 'Similar item']);
  });
});

describe('suggestSimilarItem: no item of the same grade', () => {
  const foodGrade = [
    { code: 'FC1204', description: 'COMET FOOD GRADE HYDRAULIC OIL 46 P18' },
    { code: '856', description: 'COMET FOOD GRADE HYDRAULIC OIL ISO VG 68 P18' },
    { code: 'FC0307', description: 'HYFLO AW 68 P20' },
  ];
  it('suggests the closest grade of the same types, marked to check', () => {
    const s = suggestSimilarItem('SAMPLE FOOD GRADE HYD OIL 100 P18', foodGrade);
    expect(s?.code).toBe('856');
    expect(s?.why).toBe('DIFFERENT GRADE (68, not 100): check · same type HYDRAULIC, FOOD GRADE · same pack P18');
  });
  it('still prefers the same grade, and never crosses types', () => {
    expect(suggestSimilarItem('SAMPLE FOOD GRADE HYD OIL 46 P18', foodGrade)?.code).toBe('FC1204');
    expect(suggestSimilarItem('SAMPLE GEO 20W50 12X1', [{ code: 'FP0624', description: '4T X-RACE 20W50 12X1' }])).toBeNull();
  });
});

describe('similarItemSrp: the similar item’s price in force on the SO date', () => {
  const rows = [
    { priceList: 'COMET SRP', itemCode: '415', unit: 'PAIL', unitPrice: '8595', effectiveFrom: '2024-07-01', suffix: 'SRP' },
    { priceList: 'COMET SRP', itemCode: '415', unit: 'PAIL', unitPrice: '9405', effectiveFrom: '2026-07-01', suffix: 'SRP' },
  ];
  const desc = 'COMET FOOD GRADE GEAR OIL 100 P18';
  it('takes the latest price from on or before the SO date', () => {
    expect(similarItemSrp(rows, '2026-03-30', 'P18', desc).SRP).toEqual({ perLiter: '477.5', list: 'COMET SRP', from: '2024-07-01' });
    expect(similarItemSrp(rows, '2026-06-30', 'P18', desc).SRP?.perLiter).toBe('477.5');
    expect(similarItemSrp(rows, '2026-07-01', 'P18', desc).SRP).toEqual({ perLiter: '522.5', list: 'COMET SRP', from: '2026-07-01' });
  });
  it('never uses a price that starts after the SO date', () => {
    expect(similarItemSrp(rows, '2024-06-30', 'P18', desc)).toEqual({});
  });
});
