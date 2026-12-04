import { describe, expect, it } from 'vitest';
import {
  CommissionRules,
  fieldChanges,
  litersPerPackage,
  nameKey,
  parseCustomerList,
  parsePricelist,
  pricelistItemFromInput,
  parseSpecialCommListing,
  parseTpfListing,
  pricePerLiter,
  WORKBOOK_COMMISSION_RULES,
  type SheetRows,
} from '../src';

/** Rows as a sheet reader returns them: [row number, cells from column A]. Fake names only. */
const sheet = (...rows: (readonly unknown[])[]): SheetRows => rows.map((cells, i) => [i + 1, cells] as const);

describe('parseCustomerList', () => {
  const rows = sheet(
    ['UPDATES CUSTOMER LIST'],
    [],
    [null, null, null, null, 'DROPDOWN MENU'],
    [null, 'NO#', 'CUSTOMER', 'YEAR', 'CHANNEL', 'AS', 'SS', 'SM', 'SALES STRUCTURE', 'COMM TYPE', 'WITH TP?', null, 'AGENTS', 'NAME', 'STATUS'],
    [null, 'CS0001', 'Alpha  Motorshop ', 2019, 'dl', ' IH', 'juan', 'RSR. MLA', 'ih-SS-SM', 'STANDARD', 'YES', null, 'JUAN', 'JUAN DELA CRUZ', 'ACTIVE', 'SS'],
    [null, 'CS0002', 'BETA TRADING', '2021', 'eu', 'ana r.', 'JUAN', 'MIKE', 'AS-SS-SM', 'STANDARD', null, null, 'ANA R.', 'ANA REYES', 'RESIGNED'],
    [null, 'CS0003', 'ALPHA MOTORSHOP', 2020, 'EU', 'IH', 'PEDRO', 'MIKE', 'SS-SS-SM', 'STANDARD'],
    [null, null, 'GAMMA CORP', null, null, 'IH', 'JUAN', 'MIKE', 'X-Y-Z', null],
  );
  const { customers, people } = parseCustomerList(rows);

  it('finds the header and reads each customer, cleaning up channel, structure and agent codes', () => {
    expect(customers.found).toBe(true);
    expect(customers.headerRow).toBe(4);
    expect(customers.rows[0]).toMatchObject({
      sheetRow: 5,
      key: 'ALPHA MOTORSHOP',
      issues: [],
      record: { customerNo: 'CS0001', name: 'Alpha  Motorshop', sinceYear: 2019, channel: 'DL', asCode: 'IH', ssCode: 'JUAN', smCode: 'RSR. MLA', structure: 'IH_SS_SM', commissionType: 'STANDARD', withTp: true },
    });
    expect(customers.rows[1]!.record).toMatchObject({ sinceYear: 2021, channel: 'EU', asCode: 'ANA R.', structure: 'AS_SS_SM', withTp: false });
  });

  it('keeps the first row of a name listed twice (as Excel MATCH does) and marks the later one', () => {
    expect(customers.rows[2]).toMatchObject({ key: 'ALPHA MOTORSHOP', duplicateOf: 5 });
  });

  it('reports what is missing or not recognised instead of guessing', () => {
    expect(customers.rows[3]!.record).toMatchObject({ channel: null, structure: null, commissionType: null });
    expect(customers.rows[3]!.issues).toEqual(['No channel', 'Sales structure "X-Y-Z" is not one of the six structures', 'No comm type']);
  });

  it('reads the AGENTS / NAME / STATUS list beside it as people', () => {
    expect(people.rows.map((p) => p.record)).toEqual([
      { code: 'JUAN', fullName: 'JUAN DELA CRUZ', status: 'ACTIVE', role: 'SS' },
      { code: 'ANA R.', fullName: 'ANA REYES', status: 'RESIGNED', role: null },
    ]);
  });

  it('reads sparse rows (empty cells left out), as the streaming workbook reader returns them', () => {
    // eslint-disable-next-line no-sparse-arrays
    const sparse = sheet([, 'NO#', 'CUSTOMER', , 'CHANNEL', 'AS', 'SS', 'SM', 'SALES STRUCTURE', 'COMM TYPE'], [, 'CS1', 'SPARSE CO', , 'EU', 'IH', 'JUAN', 'MIKE', 'IH-SS-SM', 'STANDARD']);
    expect(parseCustomerList(sparse).customers.rows[0]!.record).toMatchObject({ name: 'SPARSE CO', channel: 'EU', ssCode: 'JUAN', sinceYear: null });
  });

  it('says so when the sheet has no Customer List header', () => {
    expect(parseCustomerList(sheet(['nothing here'])).customers.found).toBe(false);
  });
});

describe('parsePricelist', () => {
  const rows = sheet(
    ['ORACLE PETROLEUM CORPORATION'],
    ['PRICE LIST'],
    [null, null, null, null, null, null, null, null, 'END USER', null, 'DISTRIBUTOR', null, 'DEALER', null, 'TOLL BLENDING', null, 'PRIVATE LABEL', null, 'RAW MATERIAL', null, 'SRP'],
    [null, null, 'PRODUCT CODE', 'PRODUCT DESCRIPTION', null, null, null, 'PACKAGING', 'PER PKG', 'PER LITER'],
    [null, null, null, null, 'ITEM CODE', null, 'SPECIFICATIONS', 'PACKAGING', 'A', 'EU', 'B', 'DR', 'C', 'DL', 'D', 'TB', 'E', 'PL', 'F', 'RM', 'G'],
    [null, null, 'FC0001', 'SAMPLE OIL 15W40 D200 ', null, null, null, 'DRUM (200L)', 27000, 135, 23800, 119, 25400, 127],
    [null, null, 1385, 'SAMPLE SCOOTER OIL 12X1', null, null, null, 'box (12x1l)', null, null, null, null, null, null, null, null, 3120],
    [null, null, 'FC0002', 'NO PACKAGING ITEM', null, null, null, 'SACHET', 100],
    [null, null, 'fc0001', 'SAME CODE AGAIN', null, null, null, 'PAIL (20L)', 3000],
    // Finance typed prices per liter with no package price (EU 145, PL 139); DR's formula gives 0 there.
    [null, null, 953, 'SAMPLE 4T 24X1', null, null, null, 'BOX (24X1L)', null, 145, null, 0, null, null, null, null, null, 139],
  );
  const p = parsePricelist(rows, WORKBOOK_COMMISSION_RULES);

  it('reads per-package prices from the column before each channel code and works out the price per liter', () => {
    expect(p.found).toBe(true);
    const a = p.rows[0]!.record;
    expect(a).toMatchObject({ productCode: 'FC0001', description: 'SAMPLE OIL 15W40 D200', packaging: 'DRUM (200L)', litersPerPackage: '200' });
    expect(a.prices).toEqual({ EU: '27000', DL: '25400', DR: '23800', TB: null, PL: null, RM: null });
    expect(pricePerLiter(a, 'EU')).toBe('135');
    expect(pricePerLiter(a, 'TB')).toBeNull();
  });

  it('matches packaging ignoring case, and keeps all-digit codes as the sheet shows them', () => {
    const b = p.rows[1]!.record;
    expect(b).toMatchObject({ productCode: '1385', litersPerPackage: '12' });
    expect(pricePerLiter(b, 'PL')).toBe('260');
  });

  it('uses a price per liter Finance typed where the package price is blank (not a formula giving 0)', () => {
    const t = p.rows[4]!.record;
    expect(t.prices.EU).toBeNull();
    expect(t.perLiterTyped).toMatchObject({ EU: '145', PL: '139', DR: null, DL: null });
    expect(pricePerLiter(t, 'EU')).toBe('145');
    expect(pricePerLiter(t, 'PL')).toBe('139');
    expect(pricePerLiter(t, 'DR')).toBeNull();
    expect(p.rows[4]!.issues).toEqual([
      'EU: no package price; the price per liter typed in the sheet (145) is used',
      'PL: no package price; the price per liter typed in the sheet (139) is used',
    ]);
    // A package price wins over anything in the PER LITER column.
    expect(p.rows[0]!.record.perLiterTyped).toMatchObject({ EU: null, DR: null, DL: null });
  });

  it('flags a packaging missing from the packaging table, and a code listed twice', () => {
    expect(p.rows[2]!.issues).toEqual(['Packaging "SACHET" isn\'t in the packaging table, so there is no price per liter']);
    expect(p.rows[3]).toMatchObject({ key: 'FC0001', duplicateOf: 6 });
  });
});

describe('pricelistItemFromInput (an item entered in the app)', () => {
  const none = { EU: null, DL: null, DR: null, TB: null, PL: null, RM: null };

  it('works out liters per package from the packaging table, as the import does', () => {
    const r = pricelistItemFromInput({ productCode: ' fc0009 ', description: ' NEW OIL ', packaging: 'drum (200l)', prices: { ...none, EU: '27000' }, srp: '' }, WORKBOOK_COMMISSION_RULES);
    expect(r.key).toBe('FC0009');
    expect(r.record).toMatchObject({ productCode: 'fc0009', description: 'NEW OIL', litersPerPackage: '200', srp: null });
    expect(pricePerLiter(r.record, 'EU')).toBe('135');
    expect(r.issues).toEqual([]);
  });

  it('keeps a typed price per liter only for a channel with no package price', () => {
    const r = pricelistItemFromInput({ productCode: '953', packaging: 'BOX (24X1L)', prices: { ...none, EU: '3480' }, perLiterTyped: { EU: '999', PL: '139' } }, WORKBOOK_COMMISSION_RULES);
    expect(r.record.perLiterTyped).toMatchObject({ EU: null, PL: '139' });
    expect(pricePerLiter(r.record, 'EU')).toBe('145');
    expect(pricePerLiter(r.record, 'PL')).toBe('139');
  });

  it('warns (and saves no price per liter) for a packaging not in the table; a blank price stays blank, never 0', () => {
    const r = pricelistItemFromInput({ productCode: 'X1', packaging: 'SACHET', prices: { ...none, DL: '100', DR: '  ' } }, WORKBOOK_COMMISSION_RULES);
    expect(r.record.litersPerPackage).toBeNull();
    expect(r.record.prices.DR).toBeNull();
    expect(pricePerLiter(r.record, 'DL')).toBeNull();
    expect(r.issues).toEqual([`Packaging "SACHET" isn't in the packaging table, so there is no price per liter`]);
  });
});

describe('parseTpfListing', () => {
  const rows = sheet(
    [],
    [null, 'THIRD PARTY FORM (TPF) LISTING'],
    [],
    [],
    [null, null, null, 'DROPDOWN', 'FOR ONE TIME TYPE TP', null, null, 'FOR RECURRING TYPE TP'],
    [null, 'DATE', 'TPF NO.', 'TP TYPE', 'INVOICE NUMBER', 'INVOICE DATE', 'INVOICE AMOUNT', 'CUSTOMER', 'NOTES', 'TP NAME', 'TP CODENAME', 'TP AMOUNT\n(PXXX/L)'],
    [null, 46286, 'TP000001', 'RECURRING', null, null, null, 'ZETA HAULERS INC.', '8 PESOS PER LTR', 'JUAN TP', 'juan tp', 8],
    [null, 'HOLD', 'TP000002', 'ONE TIME', 'CI-100000001', new Date('2026-07-01T00:00:00Z'), 'HYFLO', null, null, 'ANA TP', 'ANA', 2.5],
    [null, null, 'TP000003', 'MONTHLY', null, null, null, 'ZETA', null, null, 'ANA', null],
  );
  const t = parseTpfListing(rows);

  it('reads recurring and one-time agreements', () => {
    expect(t.rows[0]!.record).toEqual({
      tpfNo: 'TP000001',
      entryDate: '2026-09-21',
      type: 'RECURRING',
      invoiceNo: null,
      invoiceDate: null,
      invoiceAmount: null,
      customerName: 'ZETA HAULERS INC.',
      notes: '8 PESOS PER LTR',
      tpName: 'JUAN TP',
      tpCode: 'JUAN TP',
      amountPerLiter: '8',
    });
    expect(t.rows[1]!.record).toMatchObject({ type: 'ONE_TIME', invoiceNo: 'CI-100000001', invoiceDate: '2026-07-01', amountPerLiter: '2.5' });
  });

  it('keeps remarks typed into date or amount cells as notes, and flags them for review', () => {
    expect(t.rows[1]!.record).toMatchObject({ entryDate: null, invoiceAmount: null, notes: 'HOLD · HYFLO' });
    expect(t.rows[1]!.issues).toEqual(['Date: "HOLD" is not a date; kept as a note', 'Invoice amount: "HYFLO" is not a number; kept as a note']);
  });

  it('flags an unknown TP type and a missing amount', () => {
    expect(t.rows[2]!.issues).toEqual(['TP type "MONTHLY" is not RECURRING or ONE TIME', 'No TP amount']);
  });
});

describe('parseSpecialCommListing', () => {
  const rows = sheet(
    [null, 'SPECIAL COMMISSION LISTING'],
    [null, null, null, null, null, null, null, 'PER LITER'],
    [null, 'DATE', 'SC CODE', 'SPECIAL COMMISSION', 'DESCRIPTION', 'SC NAME', 'SC CODENAME', 'SC AMOUNT\n(PXXX/L)'],
    [null, null, 'MIKE1P', 'SALES MANAGER SPECIAL RATE - IN HOUSE', 'SAMPLE DIRECTIVE', 'MIKE SAMPLE', 'mike', 1],
    [null, null, 'mike1p', 'AGAIN', null, 'MIKE SAMPLE', 'MIKE', 2],
  );
  const s = parseSpecialCommListing(rows);
  it('reads each code and keeps the first of a code listed twice', () => {
    expect(s.rows[0]!.record).toEqual({ scCode: 'MIKE1P', entryDate: null, kind: 'SALES MANAGER SPECIAL RATE - IN HOUSE', description: 'SAMPLE DIRECTIVE', personName: 'MIKE SAMPLE', personCode: 'MIKE', amountPerLiter: '1' });
    expect(s.rows[1]).toMatchObject({ key: 'MIKE1P', duplicateOf: 4 });
  });
});

describe('commission rules', () => {
  it("accepts Finance's Commission Reference values", () => {
    expect(CommissionRules.safeParse(WORKBOOK_COMMISSION_RULES).success).toBe(true);
  });
  it('rejects a negative rate or a packaging listed twice', () => {
    const neg = structuredClone(WORKBOOK_COMMISSION_RULES);
    neg.sasiPerLiter.EU = '-1';
    expect(CommissionRules.safeParse(neg).success).toBe(false);
    const twice = structuredClone(WORKBOOK_COMMISSION_RULES);
    twice.packaging.push({ name: 'drum (200l)', liters: '200' });
    expect(CommissionRules.safeParse(twice).success).toBe(false);
  });
  it('looks packaging up ignoring case and spaces', () => {
    expect(litersPerPackage(WORKBOOK_COMMISSION_RULES, ' box (24x1l) ')?.toFixed()).toBe('24');
    expect(litersPerPackage(WORKBOOK_COMMISSION_RULES, 'NOPE')).toBeNull();
  });
});

describe('fieldChanges / nameKey', () => {
  it('lists changed fields, comparing amounts as numbers', () => {
    expect(fieldChanges({ a: 'DL', b: '8.0', c: true }, { a: 'EU', b: '8', c: false }, { a: 'Channel', b: 'Amount', c: 'With TP' })).toEqual(['Channel: DL → EU', 'With TP: Yes → No']);
  });
  it('normalises names like Excel MATCH (case) plus spacing', () => {
    expect(nameKey('  Alpha   motorshop ')).toBe('ALPHA MOTORSHOP');
  });
});
