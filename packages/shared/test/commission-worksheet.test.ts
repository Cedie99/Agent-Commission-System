import { describe, expect, it } from 'vitest';
import {
  commissionTermFor,
  computeWorksheetLine,
  daysFromTo,
  drOnlyApplies,
  srpLookupDate,
  srpReferenceOn,
  summarizeWorksheet,
  tpfSuggestions,
  WORKBOOK_COMMISSION_RULES,
  type WorksheetContext,
  type WorksheetLineInput,
  type WorksheetTerms,
} from '../src';

const terms: WorksheetTerms = {
  graceDays: 12,
  buckets: [
    { bucket: 'COD', days: 0 },
    { bucket: 'D30', days: 30 },
    { bucket: 'D60', days: 60 },
    { bucket: 'D90', days: 90 },
    { bucket: 'D120', days: 120 },
    { bucket: 'D120_PLUS', days: null },
  ],
};

const srp = (channel: string, perLiter: string) => ({ EU: null, DL: null, DR: null, TB: null, PL: null, RM: null, [channel]: perLiter });

/** A report line; its SO (the SRP date) is dated on its invoice date unless the test says otherwise. */
const line = (over: Partial<WorksheetLineInput> = {}): WorksheetLineInput => ({
  salesOrder: { soNo: 'SO0000000001', orderDate: over.invoiceDate ?? '2026-06-01' },
  id: 'l1',
  invoiceDate: '2026-06-01',
  invoiceNo: 'ORX000000001',
  customerName: 'SAMPLE CUSTOMER',
  itemNumber: 'P1',
  itemDescription: 'SAMPLE OIL D200',
  liters: '100',
  amount: '11000',
  collectionDate: '2026-06-21',
  orNo: 'OR1',
  tpfNo: null,
  scCode: null,
  ...over,
});

const ctx = (over: Partial<WorksheetContext> = {}): WorksheetContext => ({
  rules: WORKBOOK_COMMISSION_RULES,
  terms,
  customer: { channel: 'EU', asCode: 'AGENT A', ssCode: 'SPEC B', smCode: 'MGR C', structure: 'AS_SS_SM', commissionType: 'STANDARD' },
  srpPerLiter: srp('EU', '100'),
  tpf: null,
  sc: null,
  ...over,
});

describe('terms', () => {
  it('counts calendar days', () => {
    expect(daysFromTo('2025-12-19', '2026-06-24')).toBe(187);
    expect(daysFromTo('2026-03-01', '2026-02-27')).toBe(-2);
  });
  it('follows the workbook TERMS table (limits -1, 0, 12, 42, 72, 102, 132)', () => {
    const t = (d: number) => commissionTermFor(d, terms);
    expect([t(-5), t(-1), t(0), t(12), t(13), t(42), t(43), t(72), t(102), t(132), t(133)]).toEqual([
      'PREPAID',
      'PREPAID',
      'COD',
      'COD',
      'D30',
      'D30',
      'D60',
      'D60',
      'D90',
      'D120',
      'D120_PLUS',
    ]);
  });
  it('DR ONLY applies unless the invoice number starts with O', () => {
    expect(drOnlyApplies('DMY000005601')).toBe(true);
    expect(drOnlyApplies('IN0001')).toBe(true);
    expect(drOnlyApplies('OPC000004418')).toBe(false);
    expect(drOnlyApplies(' opc1')).toBe(false);
  });
});

describe('computeWorksheetLine', () => {
  it('reproduces Finance’s Commission Computation row 9 (IH-SS-SM, TP and SC): total 2,200', () => {
    const r = computeWorksheetLine(
      line({ invoiceNo: 'DMY000005601', invoiceDate: '2025-12-19', collectionDate: '2026-06-24', liters: '400', amount: '43000', tpfNo: 'TP0084', scCode: 'MIKE50C' }),
      ctx({
        customer: { channel: 'PL', asCode: 'IH', ssCode: 'MIKE', smCode: 'MIKE', structure: 'IH_SS_SM', commissionType: 'STANDARD' },
        srpPerLiter: srp('PL', '122'),
        tpf: { tpfNo: 'TP0084', tpCode: 'RIZALDO', amountPerLiter: '5', active: true },
        sc: { scCode: 'MIKE50C', personCode: 'MIKE', amountPerLiter: '0.5', active: true },
      }),
    );
    expect(r.actualDays).toBe(187);
    expect(r.term).toBe('D120_PLUS');
    expect(r.commissionCode).toBe('AMSI');
    expect(r.discounts.DR_ONLY).toBe(true);
    expect(r.discountAmount).toBe('2928.00');
    expect(r.srpLessDiscounts).toBe('45872.00');
    expect(r.pricing).toBe('NON_STANDARD');
    expect(r.termCompliance).toBe('NON_STANDARD');
    expect(r.as).toMatchObject({ eligible: false, volumeRate: '0.125', volumeAmount: '50.00', total: '50.00', lessTp: '2000.00', net: '0.00', nonStandardFloor: '50.00', payout: '0.00' });
    // AMSI base 50: SS 50% = 25, SM 10% = 5, but the line has an SC code, so neither is paid.
    expect(r.ss).toMatchObject({ amsiBase: '50.00', amsiAmount: '25.00', payout: '0.00' });
    expect(r.sm.payout).toBe('0.00');
    expect(r.tp).toEqual({ code: 'RIZALDO', perLiter: '5', payout: '2000.00' });
    expect(r.sc).toEqual({ code: 'MIKE', perLiter: '0.5', payout: '200.00' });
    expect(r.total).toBe('2200.00');
    expect(r.payouts).toEqual([
      { role: 'TP', code: 'RIZALDO', amount: '2000.00', components: { TP: '2000.00' } },
      { role: 'SC', code: 'MIKE', amount: '200.00', components: { SC: '200.00' } },
    ]);
    expect(r.exceptions).toEqual([]);
  });

  it('without the SC, the same line pays AMSI to the SS (50%) and SM (10%) of the same base', () => {
    const r = computeWorksheetLine(
      line({ invoiceNo: 'DMY1', invoiceDate: '2025-12-19', collectionDate: '2026-06-24', liters: '400', amount: '43000' }),
      ctx({ customer: { channel: 'PL', asCode: 'IH', ssCode: 'MIKE', smCode: 'BOSS', structure: 'IH_SS_SM', commissionType: 'STANDARD' }, srpPerLiter: srp('PL', '122') }),
    );
    expect(r.payouts).toEqual([
      { role: 'SS', code: 'MIKE', amount: '25.00', components: { AMSI: '25.00' } },
      { role: 'SM', code: 'BOSS', amount: '5.00', components: { AMSI: '5.00' } },
    ]);
  });

  it('price excess only on END USER lines: other channels earn volume commission only (decided 2026-12-16)', () => {
    const dl = { channel: 'DL' as const, asCode: 'AGENT A', ssCode: 'SPEC B', smCode: 'MGR C', structure: 'AS_SS_SM' as const, commissionType: 'STANDARD' as const };
    const r = computeWorksheetLine(line(), ctx({ customer: dl, srpPerLiter: srp('DL', '100') }));
    expect(r.pricing).toBe('STANDARD');
    expect(r.as).toMatchObject({ volumeAmount: '350.00', priceExcess: '0', priceAmount: '0.00', payout: '350.00' });
    const eu = computeWorksheetLine(line(), ctx());
    expect(eu.as).toMatchObject({ priceExcess: '10', priceAmount: '800.00' });
  });

  it('IH / IH / MIKE and IH / IH / ERIC: the SM also takes the SS share (IH-SS-SM, AMSI); other IH / IH / SM pay nothing', () => {
    const ih = (smCode: string) => ({ channel: 'EU' as const, asCode: 'IH', ssCode: 'IH', smCode, structure: 'IH_IH_SM' as const, commissionType: 'STANDARD' as const });
    const r = computeWorksheetLine(line(), ctx({ customer: ih('MIKE') }));
    expect(r).toMatchObject({ structure: 'IH_SS_SM', commissionCode: 'AMSI', asCode: 'IH', ssCode: 'MIKE', smCode: 'MIKE' });
    // Base 350 volume + 800 price = 1,150: SS 50%; no SM share, MIKE is the SS too (noSmShareWhenSs).
    expect(r.payouts).toEqual([{ role: 'SS', code: 'MIKE', amount: '575.00', components: { AMSI: '575.00' } }]);
    expect(computeWorksheetLine(line(), ctx({ customer: ih('ERIC') })).ssCode).toBe('ERIC');
    const other = computeWorksheetLine(line(), ctx({ customer: ih('MDOS') }));
    expect(other).toMatchObject({ structure: 'IH_IH_SM', commissionCode: 'NONE', payouts: [] });
  });

  it('rounds the price excess per liter to 2 dp before × liters × rate, as Finance does (MICO PORTE, Oct 2026)', () => {
    // 215,200 / 360 L = 597.7777… − 372.50 = 225.2777… → 225.28; 360 × 225.28 × 80% = 64,880.64 (Finance's sheet).
    const r = computeWorksheetLine(line({ liters: '360', amount: '215200' }), ctx({ srpPerLiter: srp('EU', '372.5') }));
    expect(r.pricing).toBe('STANDARD');
    expect(r.as).toMatchObject({ priceExcess: '225.28', priceAmount: '64880.64' });
  });

  it('AS-SS-SM, Standard: volume + price commission to the AS, SASI to the SS', () => {
    const r = computeWorksheetLine(line(), ctx());
    expect(r.term).toBe('D30');
    expect(r.discounts.DR_ONLY).toBe(false);
    expect(r.pricing).toBe('STANDARD');
    expect(r.as).toMatchObject({ volumeRate: '3.5', volumeAmount: '350.00', priceExcess: '10', priceRate: '0.8', priceAmount: '800.00', net: '1150.00', nonStandardFloor: '150.00', payout: '1150.00' });
    expect(r.ss).toMatchObject({ sasiRate: '0.5', sasiAmount: '50.00', amsiBase: '0.00', payout: '50.00' });
    expect(r.payouts).toEqual([
      { role: 'AS', code: 'AGENT A', amount: '1150.00', components: { VOLUME: '350.00', PRICE: '800.00' } },
      { role: 'SS', code: 'SPEC B', amount: '50.00', components: { SASI: '50.00' } },
    ]);
    expect(r.total).toBe('1200.00');
  });

  it('OPC invoices are computed on the Official amount (Amount × 1.12, rounded), as Finance’s TOTAL SALES', () => {
    // Finance's row 18: OPC000004418, PL, 960 L, ERIC6 Amount 149,142.86 → TOTAL SALES 167,040 (SRP 154/L).
    const r = computeWorksheetLine(
      line({ invoiceNo: 'OPC000004418', liters: '960', amount: '149142.86', invoiceDate: '2026-05-28', collectionDate: '2026-06-29' }),
      ctx({ customer: { channel: 'PL', asCode: 'IH', ssCode: 'SS', smCode: 'SM', structure: 'SS_SS_SM', commissionType: 'STANDARD' }, srpPerLiter: srp('PL', '154') }),
    );
    expect(r.totalSales).toBe('167040.00');
    expect(r.sellingPricePerLiter).toBe('174');
    expect(r.pricing).toBe('STANDARD'); // 167,040 ≥ 147,840 (SRP × liters, no DR ONLY on O invoices)
    // A non-OPC invoice is computed on its Amount as exported.
    const nonOpc = computeWorksheetLine(line({ invoiceNo: 'DMY1', liters: '960', amount: '149142.86' }), ctx({ srpPerLiter: srp('EU', '154') }));
    expect(nonOpc.totalSales).toBe('149142.86');
  });

  it('only invoices containing OPC get the VAT (as the report’s Official column)', () => {
    expect(computeWorksheetLine(line({ invoiceNo: 'ORX1', amount: '1000' }), ctx()).totalSales).toBe('1000.00');
    expect(computeWorksheetLine(line({ invoiceNo: 'OPC1', amount: '1000.40' }), ctx()).totalSales).toBe('1120.00'); // 1,120.448 → 1,120
  });

  it('a discount can make a line sold below SRP Standard (DR ONLY on non-O invoices)', () => {
    // SRP 100/L × 100 L = 10,000; DR ONLY 6% → 9,400. Sold for 9,500.
    const withDr = computeWorksheetLine(line({ invoiceNo: 'DMY1', amount: '9500' }), ctx());
    expect(withDr.pricing).toBe('STANDARD');
    expect(withDr.as.priceAmount).toBe('0.00'); // selling price below SRP: no price excess
    expect(withDr.as.payout).toBe('350.00');
    const opc = computeWorksheetLine(line({ invoiceNo: 'ORX1', amount: '9500' }), ctx());
    expect(opc.pricing).toBe('NON_STANDARD');
    expect(opc.as.payout).toBe('150.00'); // Non-Standard EU 30 days 1.50/L
  });

  it('a line paid at exactly SRP is Standard even when the SRP per liter repeats (pack ₱5,820 ÷ 27 L)', () => {
    // Finance's July row 3033: FGE1385 DR, 32.4 L for ₱6,984.00 = the SRP, 120 days. The per-liter SRP 215.555… is
    // stored rounded up, so SRP × liters came out a hair above ₱6,984 and the line was wrongly Non-Standard.
    const perLiter = '215.5555555555555555555555555555555555556';
    const r = computeWorksheetLine(
      line({ invoiceNo: 'OPC000003772', invoiceDate: '2026-03-13', collectionDate: '2026-07-07', liters: '32.4', amount: '6235.7143' }),
      ctx({ customer: { channel: 'DR', asCode: 'IH', ssCode: 'SPEC B', smCode: 'MGR C', structure: 'IH_SS_SM', commissionType: 'STANDARD' }, srpPerLiter: srp('DR', perLiter) }),
    );
    expect(r.totalSales).toBe('6984.00');
    expect(r.srpLessDiscounts).toBe('6984.00');
    expect(r.pricing).toBe('STANDARD');
    expect(r.ss.payout).toBe('16.20'); // 50% of 32.4 L × ₱1.00, as Finance
    expect(r.sm.payout).toBe('3.24');
  });

  it("takes a channel's SRP from the ERIC6 list the rules name, else the pricelist (Joyce's September sheet)", () => {
    // OPC000004636 KINGMARK ILIGAN, ATF DX III 12X1 DR, invoiced 2026-06-27: Finance's SRP 184 = PLATINUM DISTRIBUTOR
    // ₱2,208 a box of 12 L from 2026-06-01; the workbook's pricelist has 154.
    const rules = { ...WORKBOOK_COMMISSION_RULES, srpFromErpList: { ...WORKBOOK_COMMISSION_RULES.srpFromErpList, DR: 'DISTRIBUTOR' } };
    const kingmark = { channel: 'DR' as const, asCode: 'IH', ssCode: 'JOYZ', smCode: 'MGR', structure: 'IH_SS_SM' as const, commissionType: 'STANDARD' as const };
    const l = line({ invoiceNo: 'OPC000004636', invoiceDate: '2026-06-27', collectionDate: '2026-09-24', liters: '600', amount: '98571.43' }); // OPC: ×1.12 = 110,400;
    const erpSrp = { DISTRIBUTOR: { perLiter: '184', list: 'PLATINUM DISTRIBUTOR', from: '2026-06-01' } };
    const r = computeWorksheetLine(l, ctx({ rules, customer: kingmark, srpPerLiter: srp('DR', '154'), erpSrp }));
    expect(r.srpPerLiter).toBe('184');
    expect(r.srpSource).toEqual({ kind: 'ERIC6', list: 'PLATINUM DISTRIBUTOR', from: '2026-06-01' });
    expect(r.ss.amsiAmount).toBe('375.00'); // 600 L × ₱1.25 = 750, no price excess (184 = 184): AMSI 50%, as Finance
    // Not in an ERIC6 list: the channel pricelist.
    const p = computeWorksheetLine(l, ctx({ rules, customer: kingmark, srpPerLiter: srp('DR', '154'), erpSrp: {} }));
    expect(p.srpPerLiter).toBe('154');
    expect(p.srpSource).toEqual({ kind: 'PRICELIST' });
    // Finance's typed SRP wins.
    const t = computeWorksheetLine(line({ ...l, overrides: { srpPerLiter: '190' } }), ctx({ rules, customer: kingmark, srpPerLiter: srp('DR', '154'), erpSrp }));
    expect(t.srpSource).toEqual({ kind: 'TYPED' });
  });

  it("takes the SRP from the invoice's own list for a channel set so, or as the fallback", () => {
    const own = { perLiter: '285', list: 'KINGMARK', from: '2026-03-01' };
    const pl = { channel: 'PL' as const, asCode: 'IH', ssCode: 'JOYZ', smCode: 'MGR', structure: 'IH_SS_SM' as const, commissionType: 'STANDARD' as const };
    const rules = { ...WORKBOOK_COMMISSION_RULES, srpFromErpList: { ...WORKBOOK_COMMISSION_RULES.srpFromErpList, PL: 'INVOICE', DR: 'DISTRIBUTOR' } };
    const r = computeWorksheetLine(line(), ctx({ rules, customer: pl, srpPerLiter: null, erpSrp: {}, invoiceListSrp: own }));
    expect(r.srpPerLiter).toBe('285');
    expect(r.srpSource).toEqual({ kind: 'ERIC6', list: 'KINGMARK', from: '2026-03-01' });
    const dr = { ...pl, channel: 'DR' as const };
    // Not in the DISTRIBUTOR lists: held, unless the rules fall back to the invoice's own list.
    const held = computeWorksheetLine(line(), ctx({ rules, customer: dr, srpPerLiter: null, erpSrp: {}, invoiceListSrp: own }));
    expect(held.exceptions.map((e) => e.code)).toContain('MISSING_PRICELIST_PRICE');
    const fb = computeWorksheetLine(line(), ctx({ rules: { ...rules, srpInvoiceListFallback: true }, customer: dr, srpPerLiter: null, erpSrp: {}, invoiceListSrp: own }));
    expect(fb.srpPerLiter).toBe('285');
    // The brand list still comes first.
    const brand = computeWorksheetLine(line(), ctx({ rules: { ...rules, srpInvoiceListFallback: true }, customer: dr, srpPerLiter: null, erpSrp: { DISTRIBUTOR: { perLiter: '184', list: 'PLATINUM DISTRIBUTOR', from: '2026-06-01' } }, invoiceListSrp: own }));
    expect(brand.srpPerLiter).toBe('184');
  });

  it('PREPAID discount when paid before the invoice date', () => {
    const r = computeWorksheetLine(line({ collectionDate: '2026-05-30' }), ctx());
    expect(r.term).toBe('PREPAID');
    expect(r.discounts.PREPAID).toBe(true);
    expect(r.as.volumeRate).toBe('4');
  });

  it('TP is deducted from the AS, who still gets at least the Non-Standard floor', () => {
    const r = computeWorksheetLine(line({ tpfNo: 'TP1' }), ctx({ tpf: { tpfNo: 'TP1', tpCode: 'THIRD', amountPerLiter: '11', active: true } }));
    // 1,150 − 1,100 = 50, below the floor 150 → 150.
    expect(r.as.net).toBe('50.00');
    expect(r.as.payout).toBe('150.00');
    expect(r.tp.payout).toBe('1100.00');
    // By type: volume 350 + price 800 − TP 1,100 + floor top-up 100 = 150.
    expect(r.payouts[0]).toEqual({ role: 'AS', code: 'AGENT A', amount: '150.00', components: { VOLUME: '350.00', PRICE: '800.00', LESS_TP: '-1100.00', FLOOR: '100.00' } });
  });

  it('beyond 120 days: Non-Standard rates, no price commission, never forfeited', () => {
    const r = computeWorksheetLine(line({ collectionDate: '2026-12-01' }), ctx());
    expect(r.term).toBe('D120_PLUS');
    expect(r.termCompliance).toBe('NON_STANDARD');
    expect(r.as.volumeRate).toBe('0.25');
    expect(r.as.priceAmount).toBe('0.00');
    expect(r.as.payout).toBe('25.00');
  });

  it('RM is always Non-Standard and needs no SRP', () => {
    const r = computeWorksheetLine(line(), ctx({ customer: { channel: 'RM', asCode: 'A', ssCode: 'B', smCode: 'C', structure: 'AS_SS_SM', commissionType: 'STANDARD' }, srpPerLiter: null }));
    expect(r.exceptions).toEqual([]);
    expect(r.pricing).toBe('NON_STANDARD');
    expect(r.as.payout).toBe('75.00'); // RM 30 days 0.75/L
    expect(r.ss.payout).toBe('10.00'); // SASI RM 0.10/L
  });

  it('comm type SPECIAL pays only TP and SC', () => {
    const r = computeWorksheetLine(
      line({ scCode: 'SC1' }),
      ctx({
        customer: { channel: 'EU', asCode: 'A', ssCode: 'B', smCode: 'C', structure: 'AS_SS_SM', commissionType: 'SPECIAL' },
        sc: { scCode: 'SC1', personCode: 'RSR.MLA', amountPerLiter: '1', active: true },
      }),
    );
    expect(r.commissionCode).toBe('SPECIAL');
    expect(r.payouts).toEqual([{ role: 'SC', code: 'RSR.MLA', amount: '100.00', components: { SC: '100.00' } }]);
  });

  it('IH-IH-SM pays nothing', () => {
    const r = computeWorksheetLine(line(), ctx({ customer: { channel: 'EU', asCode: 'IH', ssCode: 'IH', smCode: 'BOSS', structure: 'IH_IH_SM', commissionType: 'STANDARD' } }));
    expect(r.payouts).toEqual([]);
    expect(r.exceptions).toEqual([]);
  });

  it('IH (in-house) is nobody: its share isn’t paid, the others still are (workbook row 1350)', () => {
    const r = computeWorksheetLine(line({ invoiceNo: 'ORX1' }), ctx({ customer: { channel: 'EU', asCode: 'IH', ssCode: 'EMILY', smCode: 'C', structure: 'AS_SS_SM', commissionType: 'STANDARD' } }));
    expect(r.exceptions).toEqual([]);
    expect(r.as.payout).toBe('0.00');
    expect(r.payouts).toEqual([{ role: 'SS', code: 'EMILY', amount: '50.00', components: { SASI: '50.00' } }]);
  });

  it('pays under any agent code, known person or not', () => {
    const r = computeWorksheetLine(line(), ctx({ customer: { channel: 'EU', asCode: 'JKOS', ssCode: 'EIRC', smCode: 'X', structure: 'AS_SS_SM', commissionType: 'STANDARD' } }));
    expect(r.payouts.map((p) => p.code)).toEqual(['JKOS', 'EIRC']);
  });

  describe('exceptions hold the whole line (₱0), never a guessed number', () => {
    it('customer not in the list', () => {
      const r = computeWorksheetLine(line(), ctx({ customer: null }));
      expect(r.exceptions.map((e) => e.code)).toEqual(['CUSTOMER_NOT_IN_LIST']);
      expect(r.total).toBe('0.00');
      expect(r.payouts).toEqual([]);
    });
    it('incomplete customer', () => {
      const r = computeWorksheetLine(line(), ctx({ customer: { channel: null, asCode: 'A', ssCode: 'B', smCode: 'C', structure: 'AS_SS_SM', commissionType: 'STANDARD' } }));
      expect(r.exceptions.map((e) => e.code)).toEqual(['CUSTOMER_INCOMPLETE']);
    });
    it('product not in the pricelist', () => {
      const r = computeWorksheetLine(line(), ctx({ srpPerLiter: null }));
      expect(r.exceptions.map((e) => e.code)).toEqual(['MISSING_PRICELIST_PRICE']);
      expect(r.total).toBe('0.00');
    });
    it('no liters', () => {
      expect(computeWorksheetLine(line({ liters: '0' }), ctx()).exceptions.map((e) => e.code)).toContain('MISSING_VOLUME');
    });
    it('unknown or inactive TPF / SC', () => {
      expect(computeWorksheetLine(line({ tpfNo: 'TPX' }), ctx({ tpf: null })).exceptions.map((e) => e.code)).toEqual(['UNKNOWN_TPF']);
      const inactive = computeWorksheetLine(line({ scCode: 'S' }), ctx({ sc: { scCode: 'S', personCode: 'P', amountPerLiter: '1', active: false } }));
      expect(inactive.exceptions.map((e) => e.code)).toEqual(['UNKNOWN_SC']);
      expect(inactive.total).toBe('0.00');
    });
    it('commission with no agent code to pay it to', () => {
      const r = computeWorksheetLine(line(), ctx({ customer: { channel: 'EU', asCode: '', ssCode: 'B', smCode: 'C', structure: 'AS_SS_SM', commissionType: 'STANDARD' } }));
      expect(r.exceptions.map((e) => e.code)).toEqual(['MISSING_PAYEE']);
      expect(r.payouts).toEqual([]);
      expect(r.as.payout).toBe('0.00');
      expect(r.total).toBe('0.00');
    });
  });
});

describe('Finance’s manual columns (overrides)', () => {
  it('credit approval NO makes the term Non-Standard', () => {
    const r = computeWorksheetLine(line({ overrides: { creditApproved: false } }), ctx());
    expect(r.creditApproved).toBe(false);
    expect(r.termCompliance).toBe('NON_STANDARD');
    expect(r.as.volumeRate).toBe('1.5'); // Non-Standard EU 30 days
  });
  it('a discount flag set by hand replaces the automatic one', () => {
    const on = computeWorksheetLine(line({ invoiceNo: 'ORX1', amount: '9500', overrides: { discounts: { DR_ONLY: true } } }), ctx());
    expect(on.discounts.DR_ONLY).toBe(true);
    expect(on.pricing).toBe('STANDARD');
    const off = computeWorksheetLine(line({ invoiceNo: 'DMY1', amount: '9500', overrides: { discounts: { DR_ONLY: false, FCL: true } } }), ctx());
    expect(off.discounts).toMatchObject({ DR_ONLY: false, FCL: true });
    expect(off.discountAmount).toBe('150.00'); // FCL 1.5% of 10,000
    expect(off.pricing).toBe('NON_STANDARD'); // 9,500 < 9,850
  });
  it('ignores a stored flag for the dropped MOQ discount', () => {
    const r = computeWorksheetLine(line({ invoiceNo: 'ORX1', overrides: { discounts: { MOQ: true } as never } }), ctx());
    expect(Object.keys(r.discounts)).toEqual(['DR_ONLY', 'PREPAID', 'FCL', 'REGULAR_FCL']);
    expect(r.discountAmount).toBe('0.00');
  });
  it('an SRP typed by Finance (MEMO deal) replaces the pricelist’s, even when the product isn’t in it', () => {
    const r = computeWorksheetLine(line({ overrides: { srpPerLiter: '110' } }), ctx({ srpPerLiter: null }));
    expect(r.exceptions).toEqual([]);
    expect(r.srpPerLiter).toBe('110');
    expect(r.pricing).toBe('STANDARD'); // 11,000 ≥ 110 × 100
    expect(r.as.priceExcess).toBe('0');
    expect(r.as.payout).toBe('350.00');
  });
  it('no price commission blanks the price excess (the AS and the AMSI base)', () => {
    const r = computeWorksheetLine(line({ overrides: { noPriceCommission: true } }), ctx());
    expect(r.pricing).toBe('STANDARD');
    expect(r.as.priceAmount).toBe('0.00');
    expect(r.as.payout).toBe('350.00');
  });
  it('a credit memo deduction lowers total sales before anything is computed (as Finance types TOTAL SALES net of the CM)', () => {
    const base = computeWorksheetLine(line(), ctx());
    expect(base).toMatchObject({ grossSales: '11000.00', totalSales: '11000.00', cmDeduction: null });
    // ₱1,000 off: sold at exactly the SRP, still Standard, but no price excess left.
    const r = computeWorksheetLine(line({ overrides: { cmDeduction: '1000' } }), ctx());
    expect(r).toMatchObject({ grossSales: '11000.00', totalSales: '10000.00', cmDeduction: '1000.00', sellingPricePerLiter: '100', pricing: 'STANDARD' });
    expect(r.as).toMatchObject({ priceExcess: '0', priceAmount: '0.00', payout: '350.00' });
    // ₱2,000 off: below SRP with no discount on an "O" invoice, so Non-Standard (30 days EU: ₱1.50/L).
    const ns = computeWorksheetLine(line({ overrides: { cmDeduction: '2000' } }), ctx());
    expect(ns.pricing).toBe('NON_STANDARD');
    expect(ns.as).toMatchObject({ volumeRate: '1.5', payout: '150.00' });
  });
  it('on an OPC invoice the credit memo comes off the Official amount', () => {
    const r = computeWorksheetLine(line({ invoiceNo: 'OPC1', amount: '1000.40', overrides: { cmDeduction: '120' } }), ctx());
    expect(r).toMatchObject({ grossSales: '1120.00', totalSales: '1000.00', cmDeduction: '120.00' });
  });
  it('a credit memo taking the whole sale holds the line (Finance excludes such a line instead)', () => {
    for (const cm of ['11000', '11000.01']) {
      const r = computeWorksheetLine(line({ overrides: { cmDeduction: cm } }), ctx());
      expect(r.exceptions.map((e) => e.code)).toEqual(['CM_WHOLE_SALE']);
      expect(r.total).toBe('0.00');
    }
  });
});

describe('summarizeWorksheet', () => {
  it('totals by payee code and role; totals foot', () => {
    const a = computeWorksheetLine(line({ id: 'a' }), ctx());
    const b = computeWorksheetLine(line({ id: 'b', liters: '200', amount: '22000' }), ctx());
    const c = computeWorksheetLine(line({ id: 'c' }), ctx({ customer: null }));
    const s = summarizeWorksheet([a, b, c]);
    expect(s.lines).toBe(3);
    expect(s.exceptionLines).toBe(1);
    expect(s.byRole.AS).toBe('3450.00');
    expect(s.byRole.SS).toBe('150.00');
    expect(s.total).toBe('3600.00');
    expect(s.payees[0]).toEqual({ code: 'AGENT A', role: 'AS', lines: 2, amount: '3450.00', components: { VOLUME: '1050.00', PRICE: '2400.00' }, paidAmount: '0.00', paidLines: 0 });
    expect(s.byComponent).toMatchObject({ VOLUME: '1050.00', PRICE: '2400.00', SASI: '150.00', AMSI: '0.00', LESS_TP: '0.00' });
    expect(s.exceptions).toEqual([{ code: 'CUSTOMER_NOT_IN_LIST', lines: 1 }]);
    expect(s.resolvedLines).toBe(0);
  });
  it('a resolved exception leaves the on-hold count (and still pays nothing)', () => {
    const held = computeWorksheetLine(line({ resolution: { reason: 'Sister company sale, no commission', by: 'finance@ocs.local', at: '2026-12-02T00:00:00Z' } }), ctx({ customer: null }));
    const s = summarizeWorksheet([held]);
    expect(held.total).toBe('0.00');
    expect(s.exceptionLines).toBe(0);
    expect(s.resolvedLines).toBe(1);
  });
});

describe('tpfSuggestions', () => {
  const tpfs = [
    { tpfNo: 'TP0084', type: 'RECURRING' as const, customerKey: 'DALEYANCY CORPORATION', invoiceNo: null, active: true },
    { tpfNo: 'TP0090', type: 'RECURRING' as const, customerKey: 'DALEYANCY CORPORATION', invoiceNo: null, active: false },
    { tpfNo: 'TP0100', type: 'ONE_TIME' as const, customerKey: 'DALEYANCY CORPORATION', invoiceNo: null, active: true },
    { tpfNo: 'TP0200', type: 'ONE_TIME' as const, customerKey: null, invoiceNo: 'OPC000004404', active: true },
  ];
  it("suggests the customer's active recurring TPFs, ignoring case and extra spaces", () => {
    expect(tpfSuggestions({ customerName: ' Daleyancy  Corporation', invoiceNo: 'DMY000005601', tpfNo: null }, tpfs)).toEqual(['TP0084']);
  });
  it('a TPF written for the invoice comes first, whatever its type', () => {
    expect(tpfSuggestions({ customerName: 'DALEYANCY CORPORATION', invoiceNo: 'opc000004404', tpfNo: null }, tpfs)).toEqual(['TP0200', 'TP0084']);
  });
  it('nothing for a line that already has a TPF, or a customer without one', () => {
    expect(tpfSuggestions({ customerName: 'DALEYANCY CORPORATION', invoiceNo: 'X', tpfNo: 'TP0084' }, tpfs)).toEqual([]);
    expect(tpfSuggestions({ customerName: 'OTHER', invoiceNo: 'X', tpfNo: null }, tpfs)).toEqual([]);
  });
});

describe('SRP date (rules srpDate)', () => {
  const soDated = { ...WORKBOOK_COMMISSION_RULES, srpDate: 'SO_DATE' as const };
  const invoiceDated = { ...WORKBOOK_COMMISSION_RULES, srpDate: 'INVOICE_DATE' as const };

  it('is the SO’s order date, or the invoice date when the rules say so', () => {
    const l = line({ invoiceDate: '2026-12-10', salesOrder: { soNo: 'SO0000027857', orderDate: '2026-10-16' } });
    expect(srpLookupDate(l, soDated)).toBe('2026-10-16');
    expect(srpLookupDate(l, invoiceDated)).toBe('2026-12-10');
    expect(srpLookupDate(line({ salesOrder: { notFound: 'x' } }), soDated)).toBeNull();
    expect(srpLookupDate(line({ salesOrder: undefined }), soDated)).toBeNull();
  });

  it('shows the date the SRP was looked up on', () => {
    const r = computeWorksheetLine(line({ invoiceDate: '2026-12-10', salesOrder: { soNo: 'SO1', orderDate: '2026-10-16' } }), ctx({ rules: soDated }));
    expect(r.srpDate).toBe('2026-10-16');
    expect(r.exceptions).toEqual([]);
    expect(computeWorksheetLine(line({ invoiceDate: '2026-12-10' }), ctx({ rules: invoiceDated })).srpDate).toBe('2026-12-10');
  });

  it('holds a line whose SO isn’t found, without also calling it a missing price', () => {
    const r = computeWorksheetLine(line({ salesOrder: { notFound: 'invoice DMY1 isn’t in any Sales Register (CU010) upload' } }), ctx({ rules: soDated }));
    expect(r.exceptions.map((e) => e.code)).toEqual(['MISSING_SO_DATE']);
    expect(r.exceptions[0]!.message).toContain('DMY1 isn’t in any Sales Register');
    expect(r.srpPerLiter).toBeNull();
    expect(r.srpDate).toBeNull();
    expect(r.payouts).toEqual([]);
    expect(r.total).toBe('0.00');
  });

  it('needs no SO date when Finance typed the SRP, or on RM (no SRP)', () => {
    const typed = computeWorksheetLine(line({ salesOrder: { notFound: 'x' }, overrides: { srpPerLiter: '100' } }), ctx({ rules: soDated }));
    expect(typed.exceptions).toEqual([]);
    expect(typed.srpSource).toEqual({ kind: 'TYPED' });
    const rm = computeWorksheetLine(
      line({ salesOrder: { notFound: 'x' } }),
      ctx({ rules: soDated, customer: { channel: 'RM', asCode: 'A', ssCode: 'B', smCode: 'C', structure: 'AS_SS_SM', commissionType: 'STANDARD' } }),
    );
    expect(rm.exceptions.map((e) => e.code)).not.toContain('MISSING_SO_DATE');
  });

  it('names the SO date when no price is found on it', () => {
    const rules = { ...soDated, srpFromErpList: { ...soDated.srpFromErpList, EU: 'SRP' } };
    const r = computeWorksheetLine(line({ invoiceDate: '2026-12-10', salesOrder: { soNo: 'SO1', orderDate: '2026-10-16' } }), ctx({ rules, srpPerLiter: null }));
    expect(r.exceptions[0]!.code).toBe('MISSING_PRICELIST_PRICE');
    expect(r.exceptions[0]!.message).toContain('on 2026-10-16 (SO date)');
  });
});

describe('PL: the SRP is the unit price on the SO (rules SO_PRICE)', () => {
  const rules = { ...WORKBOOK_COMMISSION_RULES, srpDate: 'SO_DATE' as const, srpFromErpList: { ...WORKBOOK_COMMISSION_RULES.srpFromErpList, PL: 'SO_PRICE' } };
  const pl = { channel: 'PL' as const, asCode: 'AGENT A', ssCode: 'SPEC B', smCode: 'MGR C', structure: 'AS_SS_SM' as const, commissionType: 'STANDARD' as const };
  const so = (price: { unitPrice: string; litersPerUnit: string; perLiter: string; litersFrom: 'SO' } | { notFound: string }) => ({ soNo: 'SO0000027325', orderDate: '2026-09-25', price });

  it('takes the SO’s price per liter, and says where it came from', () => {
    // 4 boxes of 24 L at ₱4,752 = ₱19,008, sold at the SO price: standard pricing, no price excess.
    const r = computeWorksheetLine(
      line({ liters: '96', amount: '19008', salesOrder: so({ unitPrice: '4752', litersPerUnit: '24', perLiter: '198', litersFrom: 'SO' }) }),
      ctx({ rules, customer: pl, srpPerLiter: null }),
    );
    expect(r.exceptions).toEqual([]);
    expect(r.srpPerLiter).toBe('198');
    expect(r.srpSource).toEqual({ kind: 'SO', soNo: 'SO0000027325', from: '2026-09-25', unitPrice: '4752', litersPerUnit: '24', litersFrom: 'SO' });
    expect(r.srpDate).toBe('2026-09-25');
    expect(r.pricing).toBe('STANDARD');
  });

  it('is used only for the channels set to it', () => {
    const r = computeWorksheetLine(line({ salesOrder: so({ unitPrice: '4752', litersPerUnit: '24', perLiter: '198', litersFrom: 'SO' }) }), ctx({ rules }));
    expect(r.srpPerLiter).toBe('100');
    expect(r.srpSource).toEqual({ kind: 'PRICELIST' });
  });

  it('holds the line, saying why, when the SO has no price for the item', () => {
    const r = computeWorksheetLine(line({ salesOrder: so({ notFound: 'P1 on invoice ORX000000001 isn’t in the Sales Register' }) }), ctx({ rules, customer: pl, srpPerLiter: null }));
    expect(r.exceptions.map((e) => e.code)).toEqual(['MISSING_PRICELIST_PRICE']);
    expect(r.exceptions[0]!.message).toBe('No SRP for this product and channel: P1, PL: no SO unit price (P1 on invoice ORX000000001 isn’t in the Sales Register) and not in the channel pricelist');
    expect(r.total).toBe('0.00');
  });

  it('still holds a line whose SO isn’t found as MISSING_SO_DATE', () => {
    const r = computeWorksheetLine(line({ salesOrder: { notFound: 'invoice X isn’t in any Sales Register (CU010) upload' } }), ctx({ rules, customer: pl, srpPerLiter: null }));
    expect(r.exceptions.map((e) => e.code)).toEqual(['MISSING_SO_DATE']);
  });
});

describe('similar items: an item with no Platinum / Comet price takes a similar item’s SRP (Sales Support)', () => {
  const rules = { ...WORKBOOK_COMMISSION_RULES, srpFromErpList: { ...WORKBOOK_COMMISSION_RULES.srpFromErpList, DR: 'DISTRIBUTOR', PL: 'SO_PRICE' } };
  const dr = { channel: 'DR' as const, asCode: 'AGENT A', ssCode: 'SPEC B', smCode: 'MGR C', structure: 'AS_SS_SM' as const, commissionType: 'STANDARD' as const };
  // A drum of a customer brand's engine oil: the similar item's DRUM price ₱33,600 ÷ the line's 200 L = 168.
  const similarItem = { itemNumber: 'FP0636', description: 'ULTRAX 15W40 D200', from: '2026-01-01', erpSrp: { DISTRIBUTOR: { perLiter: '168', list: 'PLATINUM DISTRIBUTOR', from: '2026-06-01' } } };
  const drum = line({ itemNumber: 'X1', liters: '200', amount: '33600' });

  it('prices the line with the similar item’s ERIC6 price, and says so', () => {
    const r = computeWorksheetLine(drum, ctx({ rules, customer: dr, srpPerLiter: null, erpSrp: {}, similarItem }));
    expect(r.exceptions).toEqual([]);
    expect(r.srpPerLiter).toBe('168');
    expect(r.srpSource).toEqual({ kind: 'ERIC6', list: 'PLATINUM DISTRIBUTOR', from: '2026-06-01', similarTo: { itemNumber: 'FP0636', description: 'ULTRAX 15W40 D200' } });
    // Standard / non-standard as for any line: sold at the SRP less the 6% DR ONLY discount or more.
    expect(r.pricing).toBe('STANDARD');
    const low = computeWorksheetLine(line({ itemNumber: 'X1', liters: '200', amount: '30000' }), ctx({ rules, customer: dr, srpPerLiter: null, erpSrp: {}, similarItem }));
    expect(low.pricing).toBe('NON_STANDARD');
  });

  it('is used only when the item has no price of its own in the channel’s list', () => {
    const own = { DISTRIBUTOR: { perLiter: '150', list: 'PLATINUM DISTRIBUTOR', from: '2026-06-01' } };
    const r = computeWorksheetLine(drum, ctx({ rules, customer: dr, srpPerLiter: null, erpSrp: own, similarItem }));
    expect(r.srpPerLiter).toBe('150');
    expect(r.srpSource).toEqual({ kind: 'ERIC6', list: 'PLATINUM DISTRIBUTOR', from: '2026-06-01' });
    // Finance's typed SRP still wins.
    const t = computeWorksheetLine(line({ ...drum, overrides: { srpPerLiter: '170' } }), ctx({ rules, customer: dr, srpPerLiter: null, erpSrp: {}, similarItem }));
    expect(t.srpSource).toEqual({ kind: 'TYPED' });
  });

  it('holds the line when the similar item has no price in the line’s packaging', () => {
    const r = computeWorksheetLine(drum, ctx({ rules, customer: dr, srpPerLiter: null, erpSrp: {}, similarItem: { ...similarItem, erpSrp: {} } }));
    expect(r.exceptions.map((e) => e.code)).toEqual(['MISSING_PRICELIST_PRICE']);
    expect(r.exceptions[0]!.message).toContain('nor for its similar item FP0636 in the line’s kind of package');
    expect(r.total).toBe('0.00');
  });

  it('points to the Similar items page when the item has none', () => {
    const r = computeWorksheetLine(drum, ctx({ rules, customer: dr, srpPerLiter: null, erpSrp: {}, similarItem: null }));
    expect(r.exceptions[0]!.message).toContain('no similar item: Sales Support can name one on the Similar items page');
  });

  it('isn’t used for a channel priced from the SO or the invoice’s own list', () => {
    const pl = { ...dr, channel: 'PL' as const };
    const r = computeWorksheetLine(drum, ctx({ rules, customer: pl, srpPerLiter: null, erpSrp: {}, similarItem }));
    expect(r.srpSource).toBeNull();
    expect(r.exceptions.map((e) => e.code)).toEqual(['MISSING_PRICELIST_PRICE']);
  });

  it('srpReferenceOn: the similar item in force on the SRP date', () => {
    const refs = [
      { effectiveFrom: '2026-01-01', referenceKey: 'FP0636' },
      { effectiveFrom: '2026-07-01', referenceKey: 'FP0630' },
    ];
    expect(srpReferenceOn(refs, '2025-12-31')).toBeNull();
    expect(srpReferenceOn(refs, '2026-06-30')?.referenceKey).toBe('FP0636');
    expect(srpReferenceOn(refs, '2026-07-01')?.referenceKey).toBe('FP0630');
  });
});

describe('the salesman at the time of the sale (decided 2026-12-17)', () => {
  it('pays the team the API took from the invoice', () => {
    const l = computeWorksheetLine(line(), ctx({ customer: { ...ctx().customer!, asCode: 'OLD AS', ssCode: 'OLD AS', structure: 'SS_SS_SM', teamFrom: 'SALE', unlinkedSalesmen: [] } }));
    expect(l.teamFrom).toBe('SALE');
    expect(l.payouts.map((p) => `${p.role} ${p.code}`)).toContain('SS OLD AS');
    expect(l.exceptions).toEqual([]);
  });

  it('holds a line whose invoice names a salesman with no agent code', () => {
    const l = computeWorksheetLine(line(), ctx({ customer: { ...ctx().customer!, structure: null, teamFrom: 'SALE', unlinkedSalesmen: ['DINA LOPEZ'] } }));
    expect(l.exceptions.map((e) => e.code)).toEqual(['SALESMAN_NOT_LINKED']);
    expect(l.exceptions[0]!.message).toContain('DINA LOPEZ');
    expect(l.payouts).toEqual([]);
  });

  it('says which team has no structure', () => {
    const l = computeWorksheetLine(line(), ctx({ customer: { ...ctx().customer!, smCode: 'IH', structure: null, teamFrom: 'SALE', unlinkedSalesmen: [] } }));
    expect(l.exceptions[0]!.message).toMatch(/no sales structure fits AS AGENT A \/ SS SPEC B \/ SM IH on the invoice/);
  });
});

describe('no SM, no SM commission (open question 87, 2026-12-17)', () => {
  it('a paid SS with an in-house SM is computed; the SM share is paid to nobody', () => {
    const withSm = computeWorksheetLine(line(), ctx({ customer: { ...ctx().customer!, asCode: 'SPEC B', structure: 'SS_SS_SM' } }));
    const noSm = computeWorksheetLine(line(), ctx({ customer: { ...ctx().customer!, asCode: 'SPEC B', smCode: 'IH', structure: 'SS_SS_SM' } }));
    expect(noSm.exceptions).toEqual([]);
    expect(noSm.payouts.map((p) => p.role)).toEqual(['SS']);
    expect(noSm.payouts[0]).toEqual(withSm.payouts.find((p) => p.role === 'SS'));
  });
});

describe('an SM who is also the SS gets the SS share only (noSmShareWhenSs, 2026-12-18)', () => {
  const sameCode = () => ({ ...ctx().customer!, asCode: 'IH', ssCode: 'BOSS', smCode: 'BOSS', structure: 'IH_SS_SM' as const, commissionType: 'STANDARD' as const });
  it('pays the SS share and no SM share', () => {
    const r = computeWorksheetLine(line(), ctx({ customer: sameCode() }));
    expect(r.exceptions).toEqual([]);
    expect(r.payouts.map((p) => `${p.role}:${p.code}`)).toEqual(['SS:BOSS']);
  });
  it('an IH / IH / SM customer of an SM who takes the SS share is paid once too', () => {
    const r = computeWorksheetLine(line(), ctx({ customer: { ...sameCode(), ssCode: 'IH', structure: 'IH_IH_SM' }, rules: { ...ctx().rules, inHouseSmTakesSs: ['BOSS'] } }));
    expect(r.payouts.map((p) => `${p.role}:${p.code}`)).toEqual(['SS:BOSS']);
  });
  it('different SS and SM are both paid; the setting off pays both', () => {
    expect(computeWorksheetLine(line(), ctx({ customer: { ...sameCode(), ssCode: 'ANNE' } })).payouts.map((p) => p.role)).toEqual(['SS', 'SM']);
    expect(computeWorksheetLine(line(), ctx({ customer: sameCode(), rules: { ...ctx().rules, noSmShareWhenSs: false } })).payouts.map((p) => p.role)).toEqual(['SS', 'SM']);
  });
});
