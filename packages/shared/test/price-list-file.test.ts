import { describe, expect, it } from 'vitest';
import { planPriceFile, priceFileDate, type Channel, type PriceFileNoteKind, type PriceFilePlan, type PriceFileSheet, type PricelistItemInput, type SheetRows } from '../src';

/**
 * A made-up price list file in the layout of the company's monthly one (print-style sheets, a header row with ITEM CODE
 * and a row of units under it). Made-up product names, codes and prices only: never copy the real file's.
 */
const RULES = {
  packaging: [
    { name: 'DRUM (200L)', liters: '200' },
    { name: 'DRUM (180KG)', liters: '180' },
    { name: 'PAIL (20L)', liters: '20' },
    { name: 'PAIL (18L)', liters: '18' },
    { name: 'PAIL (15KG)', liters: '15' },
    { name: 'BOX (12X1L)', liters: '12' },
    { name: 'GALLON (4X4L)', liters: '16' },
  ],
};

/** Rows numbered from 1; null = an empty row (a reader skips it). */
const rowsOf = (...rows: (readonly unknown[] | null)[]): SheetRows => rows.flatMap((cells, i) => (cells ? [[i + 1, cells] as const] : []));
const sheet = (name: string, head: readonly (readonly unknown[])[], data: readonly (readonly unknown[])[]): PriceFileSheet => ({
  name,
  rows: rowsOf([`${name} PRICELIST`], ['1 Sample Road, Sample City'], ['Trunk line'], null, ...head, ...data),
});

/** A Commercial & Industrial sheet: Distributor and Dealer per package and per liter, and the suggested End-User price. */
const CI_HEAD = [
  ['PRODUCT', 'DESCRIPTION', 'ITEM CODE', 'PKG', 'VOLUME', 'DISTRIBUTOR', 'DISTRIBUTOR', 'DEALER', 'DEALER', 'SUGGESTED PRICE'],
  ['PRODUCT', 'DESCRIPTION', 'ITEM CODE', 'PKG', 'VOLUME', '(₱/PKG)', '(₱/Liter)', '(₱/PKG)', '(₱/Liter)', 'SUGGESTED PRICE'],
  ['AUTOMOTIVE'],
];
const ci = (product: string, code: string, pkg: string | null, dr: unknown, dl: unknown, eu: unknown, perLiter: { dr?: unknown; dl?: unknown } = {}) => [
  product,
  'ENGINE OIL',
  code,
  pkg,
  null,
  dr,
  perLiter.dr ?? null,
  dl,
  perLiter.dl ?? null,
  eu,
];
/** A small-packs sheet: per package and per piece, and the SRP per piece. */
const SP_HEAD = [
  ['ITEM', 'PRODUCT', 'DESCRIPTION', 'ITEM CODE', 'PKG', 'DISTRIBUTOR', 'DISTRIBUTOR', 'DEALER', 'DEALER', 'SRP'],
  ['ITEM', 'PRODUCT', 'DESCRIPTION', 'ITEM CODE', 'PKG', '(₱/PKG)', '(₱/PC)', '(₱/PKG)', '(₱/PC)', '(₱/PC)'],
  ['AUTOMOTIVE PRODUCTS'],
];
const sp = (product: string, code: string, pkg: string, dr: unknown, drPc: unknown, dl: unknown, dlPc: unknown, srpPc: unknown) => [null, product, 'SMALL PACK', code, pkg, dr, drPc, dl, dlPc, srpPc];

const NONE: Record<Channel, string | null> = { EU: null, DL: null, DR: null, TB: null, PL: null, RM: null };
const saved = (productCode: string, packaging: string, prices: Partial<Record<Channel, string>>, more: Partial<PricelistItemInput> = {}): PricelistItemInput => ({
  productCode,
  description: null,
  packaging,
  prices: { ...NONE, ...prices },
  perLiterTyped: null,
  srp: null,
  ...more,
});
const plan = (sheets: PriceFileSheet[], items: PricelistItemInput[] = [], invoices: Record<string, string> = {}) =>
  planPriceFile({ sheets, saved: items, invoiceDescriptions: new Map(Object.entries(invoices)), rules: RULES });
const change = (p: PriceFilePlan, code: string) => p.changes.find((c) => c.code === code);
const notes = (p: PriceFilePlan, kind: PriceFileNoteKind) => p.notes.filter((n) => n.kind === kind).map((n) => n.text);

describe('planPriceFile: columns', () => {
  it('reads Distributor (DR), Dealer (DL) and Suggested price (EU) by their headers; the rest of a saved item is kept', () => {
    const p = plan(
      [sheet('PLAT DR-C&I', CI_HEAD, [ci('ZENITH', 'FP9001', 'DRUM (200L)', 50000, 54000, 60000), ci('ZENITH', 'FP9002', 'PAIL (20L)', '5,100.00', '5,500.00', '6,100.00')])],
      [saved('FP9001', 'DRUM (200L)', { EU: '58000.0000', DL: '52000.0000', DR: '48000.0000', TB: '45000.0000' }, { description: 'ZENITH 0W20 D200', srp: '65000.0000', perLiterTyped: { RM: '250' } })],
    );
    expect(p.sheets).toEqual([{ name: 'PLAT DR-C&I', read: true, detail: 'EU, DL, DR', rows: 2 }]);
    expect(change(p, 'FP9001')).toMatchObject({
      kind: 'UPDATED',
      description: 'ZENITH 0W20 D200',
      before: { packaging: 'DRUM (200L)', prices: { EU: '58000', DL: '52000', DR: '48000' } },
      item: { productCode: 'FP9001', packaging: 'DRUM (200L)', prices: { EU: '60000', DL: '54000', DR: '50000', TB: '45000', PL: null, RM: null }, srp: '65000', perLiterTyped: { RM: '250' } },
    });
    expect(change(p, 'FP9002')).toMatchObject({
      kind: 'NEW',
      before: null,
      description: 'ZENITH ENGINE OIL',
      item: { packaging: 'PAIL (20L)', prices: { EU: '6100', DL: '5500', DR: '5100', TB: null, PL: null, RM: null } },
      from: ['PLAT DR-C&I row 9'],
    });
  });

  it('reads a header merged over several columns from its first column, and lists a row one column off its header', () => {
    const head = [
      ['PRODUCT', 'PRODUCT', 'DESCRIPTION', 'ITEM CODE', 'ITEM CODE', 'PKG', 'PKG', 'DEALER', 'DEALER', 'DEALER', 'SUGGESTED PRICE', 'SUGGESTED PRICE'],
      ['PRODUCT', 'PRODUCT', 'DESCRIPTION', 'ITEM CODE', 'ITEM CODE', 'PKG', 'PKG', '(₱/PKG)', '(₱/Liter)', '(₱/Liter)', 'SUGGESTED PRICE', 'SUGGESTED PRICE'],
    ];
    const p = plan([
      sheet('PLAT DL-C&I', head, [
        ['ORBIT', 'ORBIT', 'GREASE', 'FP0001', 'FP0001', 'DRUM (200L)', 'DRUM (200L)', 40000, 200, 200, 45000, 45000],
        [null, 'ORBIT', 'GREASE', null, 'FP0002', 'PAIL (20L)', 'PAIL (20L)', 4000, 4000, 200, 200, 4500],
      ]),
    ]);
    expect(change(p, 'FP0001')?.item.prices).toMatchObject({ EU: '45000', DL: '40000', DR: null });
    expect(change(p, 'FP0002')).toBeUndefined();
    expect(notes(p, 'SHIFTED_ROW')).toEqual(['PLAT DL-C&I row 8: "FP0002" (one column off its header)']);
  });

  it('reads a merged header written only in its first column (a streaming reader)', () => {
    const head = [
      ['PRODUCT', 'ITEM CODE', 'PKG', 'DISTRIBUTOR', null, 'DEALER', null],
      [null, null, null, '(₱/PKG)', '(₱/Liter)', '(₱/PKG)', '(₱/Liter)'],
    ];
    const p = plan([sheet('COMET DR-C&I', head, [['ORBIT', 'FC0001', 'DRUM (200L)', 60000, 300, 64000, 320]])]);
    expect(change(p, 'FC0001')?.item.prices).toMatchObject({ DR: '60000', DL: '64000', EU: null });
    expect(p.notes).toEqual([]);
  });

  it('reads an End-User sheet with a one-row header ("EU SRP")', () => {
    const p = plan([sheet('COMET EU-C&I', [['PRODUCT', 'DESCRIPTION', 'ITEM CODE', 'PKG', 'EU SRP', 'EU SRP'], ['AUTOMOTIVE']], [['ORBIT', 'OIL', 'FC9010', 'DRUM (200L)', 61000, 61000]])]);
    expect(p.sheets[0]).toMatchObject({ read: true, detail: 'EU' });
    expect(change(p, 'FC9010')?.item.prices).toMatchObject({ EU: '61000', DL: null, DR: null });
  });

  it('skips a sheet with no Distributor, Dealer or End-User columns (one priced by volume)', () => {
    const byVolume: PriceFileSheet = {
      name: 'BY VOLUME',
      rows: rowsOf(
        [null, null, null, null, null, null, null, null, 'SEPTEMBER 1, 2026'],
        ['PRODUCT', 'SPECIFICATIONS', 'ITEM CODE', 'PKG', 'VOLUME', '3000L AND ABOVE', '3000L AND ABOVE', '1000L AND ABOVE', '1000L AND ABOVE'],
        ['PRODUCT', 'SPECIFICATIONS', 'ITEM CODE', 'PKG', 'VOLUME', '(₱/PKG)', '(₱/Liter)', '(₱/PKG)', '(₱/Liter)'],
        ['ORBIT', 'SAE 0W-20', 'FC9010', 'DRUM (200L)', 200, 50000, 250, 52000, 260],
      ),
    };
    const p = plan([byVolume]);
    expect(p.sheets).toEqual([{ name: 'BY VOLUME', read: false, rows: 0, detail: 'no Distributor, Dealer or End-User price columns (its price columns: 3000L AND ABOVE, 1000L AND ABOVE)' }]);
    expect(p.changes).toEqual([]);
    expect(plan([{ name: 'Cover', rows: rowsOf(['Price list'], ['Prices are VAT inclusive']) }]).sheets[0]).toMatchObject({ read: false, detail: 'no ITEM CODE header in its first 20 rows' });
  });
});

describe('planPriceFile: rows', () => {
  it('splits a cell with several codes, leaves out a code with a typo, and skips shifted rows', () => {
    const p = plan([
      sheet('PLAT DR-C&I', CI_HEAD, [
        ci('ORBIT GREASE', 'FC9011, FC9012 FC9013/FC9014', 'DRUM (180kg)', 30000, 31000, 33000),
        ci('ZENITH', 'FP90011, FP9011', 'DRUM (180KG)', 20000, 21000, 23000),
        ci('ZENITH MARINE', 'ZENITH MARINE SAE 15W-40 FP9020 DRUM (200L) 40,000.00', null, null, null, null),
        ['FP9021, FP9022,'],
      ]),
    ]);
    expect(p.changes.map((c) => c.code)).toEqual(['FC9011', 'FC9012', 'FC9013', 'FC9014', 'FP9011']);
    expect(change(p, 'FC9013')?.item).toMatchObject({ packaging: 'DRUM (180KG)', prices: { DR: '30000', DL: '31000', EU: '33000' } });
    expect(notes(p, 'CODE_TYPO')).toEqual(['PLAT DR-C&I row 9: "FP90011" beside FP9011']);
    expect(notes(p, 'SHIFTED_ROW')).toEqual(['PLAT DR-C&I row 10: "ZENITH MARINE SAE 15W-40 FP9020 DRUM (200L) 40,000.00"']);
  });

  it('keeps the saved price where the file has blank, TBA, "-" or 0, and lists a product with no usable price', () => {
    const p = plan(
      [sheet('COMET DR-C&I', CI_HEAD, [ci('ORBIT', 'FC9030', 'DRUM (200L)', 'TBA', '-', null), ci('ORBIT', 'FC9031', 'DRUM (200L)', 85, 'TBA', 0)])],
      [saved('FC9030', 'DRUM (200L)', { EU: '100', DL: '90', DR: '80' }), saved('FC9031', 'DRUM (200L)', { EU: '100.0000', DL: '90.0000', DR: '80.0000' })],
    );
    expect(change(p, 'FC9030')).toBeUndefined();
    expect(notes(p, 'NO_PRICE')).toEqual(['FC9030: COMET DR-C&I row 8']);
    expect(change(p, 'FC9031')?.item.prices).toMatchObject({ EU: '100', DL: '90', DR: '85' });
    expect(notes(p, 'KEPT_BLANK')).toEqual(['FC9031 EU, DL: kept ₱100, ₱90']);
  });

  it("takes an FC code's prices from the Comet sheets and an FP code's from the Platinum sheets", () => {
    const p = plan([
      sheet('COMET DR-C&I', CI_HEAD, [ci('ORBIT', 'FC0010', 'DRUM (200L)', 1000, 1100, 1200)]),
      sheet('PLAT DR-C&I', CI_HEAD, [ci('ZENITH', 'FP0001', 'DRUM (200L)', 1, 2, 3), ci('ZENITH', 'FP0002', 'DRUM (200L)', 1, 2, 3), ci('ORBIT', 'FC0010', 'DRUM (200L)', 900, 950, 990)]),
    ]);
    expect(change(p, 'FC0010')?.item.prices).toMatchObject({ DR: '1000', DL: '1100', EU: '1200' });
    expect(change(p, 'FC0010')?.from).toEqual(['COMET DR-C&I row 8']);
    expect(notes(p, 'PRICES_DIFFER')).toEqual([]);
  });

  it('uses the row whose product name matches the saved or invoice description; else leaves the product out', () => {
    const p = plan(
      [
        sheet('COMET DR-C&I', CI_HEAD, [
          ci('ORBIT AUTO', 'FC9040', 'DRUM (200L)', 50000, 53000, 56000),
          ci('GEAR OIL', 'FC9040', 'PAIL (18L)', 3000, 3200, 3500),
          ci('HELIX', 'FC9041', 'DRUM (200L)', 50000, 52000, 56000),
          ci('HELIX', 'FC9041', 'PAIL (18L)', 5000, 5200, 5600),
        ]),
      ],
      [saved('FC9040', 'DRUM (200L)', { DR: '45000' }, { description: 'ORBIT AUTO G3 D200' })],
    );
    expect(change(p, 'FC9040')?.item.prices).toMatchObject({ DR: '50000', DL: '53000', EU: '56000' });
    expect(change(p, 'FC9041')).toBeUndefined();
    expect(notes(p, 'TWO_PACKAGINGS')).toHaveLength(1);
    expect(notes(p, 'TWO_PACKAGINGS')[0]).toMatch(/^FC9041: COMET DR-C&I row 10 DRUM \(200L\) "HELIX ENGINE OIL"; COMET DR-C&I row 11 PAIL \(18L\)/);
  });

  it('lists a channel priced differently on two rows, unless the product name settles it', () => {
    const p = plan(
      [
        sheet('PLAT DR-C&I', CI_HEAD, [ci('ZENITH COOLANT', 'FP9050', 'PAIL (20L)', 2000, 2100, 2200), ci('AQUA BLUE', 'FP9051', 'PAIL (20L)', 2000, 2100, 2200)]),
        sheet('PLAT DR-SP', SP_HEAD, [sp('ZENITH COOLANT', 'FP9050', 'PAIL (20L)', 1900, 95, 2000, 100, 2100), sp('OTHER THING', 'FP9051', 'PAIL (20L)', 1900, 95, 2000, 100, 2100)]),
      ],
      [saved('FP9050', 'PAIL (20L)', { EU: '1800', DL: '1700', DR: '1600' }), saved('FP9051', 'PAIL (20L)', { DR: '1600' }, { description: 'AQUA BLUE P20' })],
    );
    expect(change(p, 'FP9050')).toBeUndefined();
    expect(notes(p, 'PRICES_DIFFER')).toEqual([
      'FP9050 EU: PLAT DR-C&I row 8 ₱2200, PLAT DR-SP row 8 ₱2100',
      'FP9050 DL: PLAT DR-C&I row 8 ₱2100, PLAT DR-SP row 8 ₱2000',
      'FP9050 DR: PLAT DR-C&I row 8 ₱2000, PLAT DR-SP row 8 ₱1900',
    ]);
    expect(notes(p, 'NO_PRICE')).toEqual([]);
    expect(change(p, 'FP9051')?.item.prices).toMatchObject({ EU: '2200', DL: '2100', DR: '2000' });
  });
});

describe('planPriceFile: packaging', () => {
  it('closes a missing ")", reads a bare DRUM as the saved DRUM (180KG), and a BOX (4X4L) as the table\'s GALLON (4X4L)', () => {
    const p = plan(
      [
        sheet('PLAT DR-C&I', CI_HEAD, [
          ci('X', 'FP0030', 'DRUM (200L', 60000, 64000, 70000),
          ci('X', 'FP0031', 'DRUM', 20000, 21000, 23000),
          ci('X', 'FP0032', 'BOX (4x4L)', 2500, 2700, 2900),
          ci('X', 'FP0033', 'BOX (24X450ML)', 1000, 1100, 1200),
        ]),
      ],
      [saved('FP0031', 'DRUM (180KG)', { DR: '18000' })],
    );
    expect(change(p, 'FP0030')?.item.packaging).toBe('DRUM (200L)');
    expect(change(p, 'FP0031')).toMatchObject({ kind: 'UPDATED', item: { packaging: 'DRUM (180KG)', prices: { DR: '20000' } } });
    expect(change(p, 'FP0032')?.item.packaging).toBe('GALLON (4X4L)');
    expect(notes(p, 'PACKAGE_SIZE')).toEqual([]);
    expect(notes(p, 'NOT_IN_TABLE')).toEqual(['FP0033: BOX (24X450ML)']);
  });

  it("leaves out a product whose package size differs from the saved one, unless the invoices name the file's size", () => {
    const p = plan(
      [sheet('COMET DR-C&I', CI_HEAD, [ci('VEGA', 'FC9060', 'PAIL (18L)', 3000, 3100, 3300), ci('NOVA', 'FC9061', 'DRUM (200L)', 60000, 64000, 70000), ci('X', 'FC9062', 'BOX (12x1L)', 3000, 3300, 3600)])],
      [saved('FC9060', 'PAIL (20L)', { DR: '2400' }), saved('FC9061', 'PAIL (20L)', { DR: '6000' }), saved('FC9062', 'BOX (12X1L)', { DR: '2800' })],
      { FC9060: 'VEGA AC 32 P18', FC9061: 'NOVA GL1 90 P20' },
    );
    expect(change(p, 'FC9060')?.item).toMatchObject({ packaging: 'PAIL (18L)', prices: { DR: '3000' } });
    expect(notes(p, 'PACKAGING_CORRECTED')).toEqual(['FC9060: PAIL (20L) → PAIL (18L) (invoices say "VEGA AC 32 P18")']);
    expect(change(p, 'FC9061')).toBeUndefined();
    expect(notes(p, 'PACKAGE_SIZE')).toEqual(['FC9061: file DRUM (200L) (COMET DR-C&I row 9), saved PAIL (20L), invoices say "NOVA GL1 90 P20"']);
    expect(change(p, 'FC9062')?.item.packaging).toBe('BOX (12X1L)');
  });
});

describe('planPriceFile: prices', () => {
  it("drops a package price that doesn't match its own ₱/Liter column", () => {
    const p = plan([sheet('COMET DR-C&I', CI_HEAD, [ci('X', 'FC0040', 'DRUM (200L)', 60000, 64000, 70000, { dr: 300, dl: 999 })])], [saved('FC0040', 'DRUM (200L)', { DL: '65000' })]);
    expect(change(p, 'FC0040')?.item.prices).toMatchObject({ DR: '60000', DL: '65000', EU: '70000' });
    expect(notes(p, 'PER_LITER')).toEqual(['COMET DR-C&I row 8 FC0040 DL: ₱64000 for DRUM (200L), but ₱999/L beside it']);
  });

  it('leaves out prices out of order in the file: End-User below Dealer, Distributor above Dealer', () => {
    const p = plan(
      [sheet('COMET DR-C&I', CI_HEAD, [ci('ORBIT GREASE', 'FC0060', 'DRUM (180KG)', 30000, 31000, 28000), ci('X', 'FC0061', 'DRUM (200L)', 5000, 4000, 6000)])],
      [saved('FC0060', 'DRUM (180KG)', { EU: '32000' }), saved('FC0061', 'DRUM (200L)', { EU: '5500', DL: '3900', DR: '3800' })],
    );
    expect(change(p, 'FC0060')?.item.prices).toMatchObject({ EU: '32000', DL: '31000', DR: '30000' });
    expect(notes(p, 'EU_BELOW')).toEqual(['FC0060: EU ₱28000, DL ₱31000, DR ₱30000 (COMET DR-C&I row 8)']);
    expect(change(p, 'FC0061')?.item.prices).toMatchObject({ EU: '6000', DL: '3900', DR: '3800' });
    expect(notes(p, 'DR_ABOVE_DL')).toEqual(['FC0061: DL ₱4000, DR ₱5000']);
  });

  it('small packs: End-User = SRP per piece × pieces per box; a pail is one piece; an unclear piece count is listed', () => {
    const p = plan([
      sheet('COMET DR-SP', SP_HEAD, [
        sp('ORBIT AUTO', 'FC9070', 'BOX (12x1L)', '3,000.00', '250.00', '3,600.00', '300.00', '400.00'),
        sp('AQUA', 'FC9071', 'PAIL (20L)', 5000, 250, 5400, 270, 5800),
        sp('X', 'FC9072', 'BOX (12X1L)', 3000, 260, 3600, 300, 400),
      ]),
    ]);
    expect(p.sheets[0]?.detail).toBe('DL, DR; EU: SRP per piece × pieces per box');
    expect(change(p, 'FC9070')?.item).toMatchObject({ packaging: 'BOX (12X1L)', prices: { EU: '4800', DL: '3600', DR: '3000' } });
    expect(change(p, 'FC9071')?.item.prices).toMatchObject({ EU: '5800', DL: '5400', DR: '5000' });
    expect(change(p, 'FC9072')?.item.prices).toMatchObject({ EU: null, DL: '3600', DR: '3000' });
    expect(notes(p, 'SMALL_PACK_EU')).toEqual(['COMET DR-SP row 10 FC9072: BOX (12X1L), SRP ₱400/pc, ₱3000 per package, ₱260 per piece']);
  });

  it('counts a saved product priced the same as unchanged, and names a new one from the invoices', () => {
    const p = plan(
      [sheet('COMET DR-C&I', CI_HEAD, [ci('ORBIT', 'FC0001', 'DRUM (200L)', 60000, 64000, 70000), ci('ORBIT', 'FC0002', 'DRUM (200L)', 61000, 65000, 71000)])],
      [saved('FC0001', 'DRUM (200L)', { EU: '70000.0000', DL: '64000.0000', DR: '60000.0000', PL: '58000' })],
      { FC0002: 'ORBIT D3 15W40 D200' },
    );
    expect(p).toMatchObject({ products: 2, unchanged: 1 });
    expect(p.changes.map((c) => [c.kind, c.code, c.description])).toEqual([['NEW', 'FC0002', 'ORBIT D3 15W40 D200']]);
  });
});

describe('priceFileDate', () => {
  const dated = (text: string): PriceFileSheet => ({ name: 'COVER', rows: rowsOf([null, null, '1 Sample Road'], [null, text]) });
  it('reads the date written in the first rows, else the month in the file name', () => {
    expect(priceFileDate([dated('SEPTEMBER 1, 2026')], 'anything.xlsx')).toBe('2026-09-01');
    expect(priceFileDate([dated('Effective October 15 2026')], 'anything.xlsx')).toBe('2026-10-15');
    expect(priceFileDate([dated('FEBRUARY 30, 2026')], 'SEPT 2026 PRICELIST.xlsx')).toBe('2026-09-01');
    expect(priceFileDate([], 'Price list Oct. 2026.xlsx')).toBe('2026-10-01');
    expect(priceFileDate([], 'PRICELIST.xlsx')).toBeNull();
  });
});
