import { describe, expect, it } from 'vitest';
import { deriveLiters, ImportMappingConfig, matchPackaging, splitSalesman } from '@ocs/shared';
import {
  duplicatesWithinFile,
  groupCollectionsByInvoice,
  mapHeaders,
  normalizeCustomerName,
  parseCsv,
  resolveCollectionImportRow,
  resolveSalesRow,
  salesKey,
  validateRows,
  type SalesRefs,
  type Sheet,
} from '../src/imports/parse';

const salesCfg = ImportMappingConfig.parse({
  columns: {
    invoiceNo: ['Invoice No', 'SI No'],
    lineNo: ['Line No'],
    invoiceDate: ['Invoice Date'],
    customerCode: ['Customer Code'],
    productCode: ['Item Code'],
    qty: ['Qty'],
    unitPrice: ['Unit Price'],
    statedTermDays: ['Terms'],
    pricelistPrice: ['SRP'],
  },
});

function sheetFromCsv(text: string): Sheet {
  const [header, ...rows] = parseCsv(text);
  return { headers: header!, rows: rows.map((r, i) => [i + 2, r]) };
}

const custC001 = { id: 'cust-1', code: 'C-001', channel: 'EU', accountType: 'AS_GENERATED', asId: 'as-1', ssId: null, smId: null };
const refs: SalesRefs = {
  customers: new Map([['C-001', custC001]]),
  customersByName: new Map([[normalizeCustomerName('Acme Corp'), custC001]]),
  products: new Map([['P-018', { id: 'prod-1', litersPerUnit: '18.0000' }]]),
  people: new Map([['AS-002', 'as-2']]),
  peopleByName: new Map([
    [normalizeCustomerName('M. Santos'), 'as-2'],
    [normalizeCustomerName('Ambiguous Name'), 'AMBIGUOUS'],
  ]),
  srp: (productId, date) => (productId === 'prod-1' && date >= '2026-01-01' ? '1950.0000' : null),
};

describe('import parsing', () => {
  it('maps headers case/space-insensitively and reports missing required columns', () => {
    const m = mapHeaders('SALES', ['SI no', 'LINE NO', 'invoice date', 'Customer  Code', 'Qty', 'Unit Price', 'Remarks'], salesCfg);
    expect(m.index).toMatchObject({ invoiceNo: 0, lineNo: 1, invoiceDate: 2, customerCode: 3, qty: 4, unitPrice: 5 });
    expect(m.missing).toEqual(['Product Code']);
    expect(m.unmapped).toEqual(['Remarks']);
  });

  it('keeps leading zeros in codes (CSV is not type-coerced)', () => {
    expect(parseCsv('a,b\n"007","x, y"\n')).toEqual([
      ['a', 'b'],
      ['007', 'x, y'],
    ]);
  });

  const csv = [
    'Invoice No,Line No,Invoice Date,Customer Code,Item Code,Qty,Unit Price,Terms,SRP',
    'SI-1,1,09/01/2026,C-001,P-018,50,"2,000.00",30,',
    'SI-1,2,2026-09-01,C-001,P-018,abc,100,30 days,',
    'SI-1,1,2026-09-01,C-001,P-018,1,100,COD,',
    'SI-2,1,2026-02-30,C-999,P-018,1,100,45,',
  ].join('\n');

  it('validates rows with readable errors', () => {
    const sheet = sheetFromCsv(csv);
    const { index } = mapHeaders('SALES', sheet.headers, salesCfg);
    const rows = validateRows('SALES', sheet, index, salesCfg);
    expect(rows[0]!.errors).toEqual([]);
    expect(rows[0]!.parsed).toMatchObject({ invoiceDate: '2026-09-01', qty: '50.0000', unitPrice: '2000.0000', statedTermDays: 30 });
    expect(rows[1]!.errors.map((e) => e.message)).toEqual(['Quantity: not a number (abc)']);
    expect(rows[2]!.parsed?.statedTermDays).toBe(0); // "COD"
    expect(rows[3]!.errors[0]!.message).toMatch(/unrecognised date/);
  });

  it('flags duplicates within the file by invoiceNo + lineNo', () => {
    const sheet = sheetFromCsv(csv);
    const { index } = mapHeaders('SALES', sheet.headers, salesCfg);
    const dup = duplicatesWithinFile(validateRows('SALES', sheet, index, salesCfg), (p) => salesKey(p));
    expect([...dup.entries()]).toEqual([[4, 2]]);
  });

  it('resolves references, derives liters and looks up SRP by invoice date', () => {
    const sheet = sheetFromCsv(csv);
    const { index } = mapHeaders('SALES', sheet.headers, salesCfg);
    const [row] = validateRows('SALES', sheet, index, salesCfg);
    const res = resolveSalesRow(row!.parsed!, 2, refs);
    expect(res.errors).toEqual([]);
    expect(res.line).toMatchObject({
      customerId: 'cust-1',
      channel: 'EU',
      asId: 'as-1',
      liters: '900.0000',
      litersSource: 'PRODUCT',
      pricelistPrice: '1950.0000',
      pricelistSource: 'PRICELIST',
    });
  });

  it('unknown customer is a row error', () => {
    const res = resolveSalesRow(
      {
        invoiceNo: 'X',
        lineNo: 1,
        invoiceDate: '2026-01-01',
        customerCode: 'NOPE',
        customerName: null,
        productCode: 'P-018',
        qty: '1',
        unitPrice: '1',
        lineAmount: null,
        statedTermDays: 30,
        liters: null,
        pricelistPrice: null,
        approvedStandardDiscount: false,
        invoiceTotal: null,
        channel: null,
        asCode: null,
        ssCode: null,
        smCode: null,
      },
      7,
      refs,
    );
    expect(res.errors).toEqual([{ rowNo: 7, field: 'customerCode', message: 'Unknown customer code "NOPE"' }]);
  });

  it('resolves a customer by name when no customer code is given', () => {
    const res = resolveSalesRow(
      {
        invoiceNo: 'X',
        lineNo: 1,
        invoiceDate: '2026-01-01',
        customerCode: null,
        customerName: 'Acme Corp',
        productCode: 'P-018',
        qty: '1',
        unitPrice: '1',
        lineAmount: null,
        statedTermDays: 30,
        liters: null,
        pricelistPrice: null,
        approvedStandardDiscount: false,
        invoiceTotal: null,
        channel: null,
        asCode: null,
        ssCode: null,
        smCode: null,
      },
      8,
      refs,
    );
    expect(res.errors).toEqual([]);
    expect(res.line).toMatchObject({ customerId: 'cust-1', customerCode: 'C-001' });
  });

  it('derives Unit Price from Amount ÷ Quantity when Unit Price is absent', () => {
    const sheet = sheetFromCsv(['Invoice No,Line No,Invoice Date,Customer Code,Item Code,Qty,Amount', 'SI-9,1,2026-09-01,C-001,P-018,4,400'].join('\n'));
    const cfg = ImportMappingConfig.parse({ columns: { ...salesCfg.columns, lineAmount: ['Amount'] } });
    const { index } = mapHeaders('SALES', sheet.headers, cfg);
    const rows = validateRows('SALES', sheet, index, cfg);
    expect(rows[0]!.errors).toEqual([]);
    expect(rows[0]!.parsed).toMatchObject({ unitPrice: '100.0000' });
  });

  it('a missing stated term is held, not guessed, with no Unit Price/Amount column error', () => {
    const sheet = sheetFromCsv(['Invoice No,Line No,Invoice Date,Customer Code,Item Code,Qty,Unit Price', 'SI-9,1,2026-09-01,C-001,P-018,4,100'].join('\n'));
    const cfg = ImportMappingConfig.parse({ columns: { invoiceNo: ['Invoice No'], lineNo: ['Line No'], invoiceDate: ['Invoice Date'], customerCode: ['Customer Code'], productCode: ['Item Code'], qty: ['Qty'], unitPrice: ['Unit Price'] } });
    const { index } = mapHeaders('SALES', sheet.headers, cfg);
    const rows = validateRows('SALES', sheet, index, cfg);
    expect(rows[0]!.errors).toEqual([]);
    expect(rows[0]!.parsed).toMatchObject({ statedTermDays: null });
  });
});

describe('packaging/volume lookup (transcribed from Finance\'s workbook)', () => {
  it('matches a packaging token as a whole word inside the Item Description', () => {
    expect(matchPackaging('FAMOUS GEAR OIL 90 24X1')).toBe('24X1');
    expect(matchPackaging('4T SPEED SAE 40 60X200ML')).toBe('60X200ML');
    expect(matchPackaging('something with no known packaging')).toBeNull();
  });

  it('derives liters as qty × the matched token\'s multiplier', () => {
    expect(deriveLiters('FAMOUS GEAR OIL 90 24X1', '59')).toBe('1416.0000');
    expect(deriveLiters('LUBERITE RPO 150 D200', '2')).toBe('400.0000');
  });

  it('returns null (held as an exception upstream) when no token matches', () => {
    expect(deriveLiters('totally unknown packaging', '10')).toBeNull();
  });

  it('returns null for a Sheet1 token that has no Volume multiplier in Finance\'s own sheet (known gap, not guessed)', () => {
    expect(matchPackaging('GREASE 24X650ML')).toBe('24X650ML');
    expect(deriveLiters('GREASE 24X650ML', '10')).toBeNull();
  });
});

describe('splitSalesman', () => {
  it('splits "AS / SS / SM" on "/", trimming each segment', () => {
    expect(splitSalesman('In House/ In House/ M. Santos')).toEqual({ as: 'In House', ss: 'In House', sm: 'M. Santos' });
  });

  it('blank segments and a null input become null', () => {
    expect(splitSalesman('In House//')).toEqual({ as: 'In House', ss: null, sm: null });
    expect(splitSalesman(null)).toEqual({ as: null, ss: null, sm: null });
  });
});

describe('resolveCollectionImportRow', () => {
  const base = {
    invoiceNo: 'DMY-1',
    lineNo: 1,
    invoiceDate: '2026-06-30',
    customerCode: 'C-001',
    customerName: null,
    productCode: 'P-018',
    itemDescription: 'FAMOUS GEAR OIL 90 24X1',
    qty: '59',
    unitPrice: '100',
    lineAmount: null,
    statedTermDays: null,
    liters: null,
    pricelistPrice: null,
    approvedStandardDiscount: false,
    invoiceTotal: null,
    channel: null,
    salesman: null,
    asCode: null,
    ssCode: null,
    smCode: null,
    reference: 'AR-1',
    collectionDate: '2026-06-30',
  };

  it('derives liters from Item Description when no Liters column is mapped', () => {
    const res = resolveCollectionImportRow(base, 1, refs);
    expect(res.errors).toEqual([]);
    expect(res.line).toMatchObject({ liters: '1416.0000', litersSource: 'PACKAGING', reference: 'AR-1', collectionDate: '2026-06-30' });
  });

  it('holds the line (does not guess) when Item Description has no known packaging', () => {
    const res = resolveCollectionImportRow({ ...base, itemDescription: 'no packaging here' }, 1, refs);
    expect(res.errors).toEqual([{ rowNo: 1, field: 'itemDescription', message: 'Could not determine packaging/volume from Item Description "no packaging here"' }]);
  });

  it('resolves AS/SS/SM from the split Salesman column by Person name/alias when no Code column is given', () => {
    const res = resolveCollectionImportRow({ ...base, salesman: 'In House/In House/M. Santos' }, 1, refs);
    expect(res.errors).toEqual([]);
    // "In House" matches no Person — falls through to the Customer master (asId: 'as-1', ssId: null), not forced to null.
    expect(res.line).toMatchObject({ asId: 'as-1', ssId: null, smId: 'as-2' });
  });

  it('an explicit AS/SS/SM Code column still wins over the Salesman split', () => {
    const res = resolveCollectionImportRow({ ...base, salesman: 'In House/In House/M. Santos', smCode: null, asCode: 'AS-002' }, 1, refs);
    expect(res.errors).toEqual([]);
    expect(res.line?.asId).toBe('as-2');
  });

  it('an ambiguous Salesman name is a row error, not a guess', () => {
    const res = resolveCollectionImportRow({ ...base, salesman: 'In House/In House/Ambiguous Name' }, 1, refs);
    expect(res.errors).toEqual([{ rowNo: 1, field: 'salesman', message: 'Multiple people match Salesman name "Ambiguous Name" — map AS/SS/SM Code instead' }]);
  });
});

describe('groupCollectionsByInvoice', () => {
  it('sums qty × unitPrice per invoice and uses the first-seen reference/date', () => {
    const grouped = groupCollectionsByInvoice([
      { invoiceNo: 'INV-1', qty: '2', unitPrice: '100', reference: 'AR-1', collectionDate: '2026-06-30' },
      { invoiceNo: 'INV-1', qty: '3', unitPrice: '100', reference: 'AR-1', collectionDate: '2026-06-30' },
    ]);
    expect(grouped).toEqual([{ invoiceNo: 'INV-1', reference: 'AR-1', checkNo: '', amount: '500.0000', clearedDate: '2026-06-30', paymentDate: '2026-06-30' }]);
  });

  it('skips lines with no reference or collection date (not yet collected)', () => {
    expect(groupCollectionsByInvoice([{ invoiceNo: 'INV-2', qty: '1', unitPrice: '100', reference: null, collectionDate: null }])).toEqual([]);
  });

  it('warns, but still uses the first-seen value, when an invoice has inconsistent OR/CR data across its lines', () => {
    const grouped = groupCollectionsByInvoice([
      { invoiceNo: 'INV-3', qty: '1', unitPrice: '100', reference: 'AR-1', collectionDate: '2026-06-30' },
      { invoiceNo: 'INV-3', qty: '1', unitPrice: '100', reference: 'AR-2', collectionDate: '2026-06-30' },
    ]);
    expect(grouped).toHaveLength(1);
    expect(grouped[0]!.reference).toBe('AR-1');
    expect(grouped[0]!.warning).toMatch(/inconsistent OR\/CR/);
  });
});
