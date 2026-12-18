import { describe, expect, it } from 'vitest';
import { brandListSuffix, erpPriceKey, erpListSrp, erpSrpFor, erpUnitOf, indexErpPrices, invoiceListNames, type ErpPriceRow } from '../src';

const S = ['DISTRIBUTOR', 'DEALER'];
const row = (priceList: string, unitPrice: string, effectiveFrom: string, unit = 'BOX', itemCode = 'FP0189-O'): ErpPriceRow => ({ priceList, itemCode, unit, effectiveFrom, unitPrice });

describe('ERIC6 brand list SRP', () => {
  it('only brand lists count', () => {
    expect(brandListSuffix('PLATINUM DISTRIBUTOR', S)).toBe('DISTRIBUTOR');
    expect(brandListSuffix('CHEMICAL PRICELIST DEALER', S)).toBe('DEALER');
    expect(brandListSuffix('DRO PLATINUM DISTRIBUTOR', S)).toBeNull();
    expect(brandListSuffix('6% DRO PLATINUM DISTRIBUTOR', S)).toBeNull();
    expect(brandListSuffix('PARTS CITY CAR PARTS', S)).toBeNull();
    expect(brandListSuffix('PLATINUM SRP', S)).toBeNull();
  });

  it('units', () => {
    expect(erpUnitOf('BOX (12X1L)')).toBe('BOX');
    expect(erpUnitOf('LITER (1L)')).toBe('LT');
    expect(erpUnitOf('GALLON (4X4L)')).toBe('GAL');
    expect(erpUnitOf('')).toBeNull();
    // The deposit report's packaging tokens.
    expect(erpUnitOf('12X1')).toBe('BOX');
    expect(erpUnitOf('60X200ML')).toBe('BOX');
    expect(erpUnitOf('P18')).toBe('PAIL');
    expect(erpUnitOf('P15KG')).toBe('PAIL');
    expect(erpUnitOf('D200')).toBe('DRUM');
    expect(erpUnitOf('BND200')).toBe('DRUM');
    expect(erpUnitOf('LITER')).toBe('LT');
    expect(erpUnitOf('1KG')).toBeNull();
  });

  // ERIC6's ATF DX III (FP0189-O), as on the Price Lists page; Finance's September SRP 184 on a June 27 invoice.
  const idx = indexErpPrices(
    [
      row('PLATINUM DISTRIBUTOR', '2088', '2026-05-01'),
      row('PLATINUM DISTRIBUTOR', '2208', '2026-06-01'),
      row('PLATINUM DISTRIBUTOR', '2328', '2026-09-01'),
      row('PLATINUM DISTRIBUTOR', '184', '2026-06-01', 'BOTTLE'),
      row('DRO PLATINUM DISTRIBUTOR', '9999', '2026-06-01'),
      row('PLATINUM DEALER', '2448', '2026-06-01'),
    ],
    S,
  );

  it('the price in force on the invoice date, per liter of the packaging', () => {
    expect(erpSrpFor(idx.get('FP0189'), '2026-06-27', 'BOX (12X1L)', '12')).toEqual({
      DISTRIBUTOR: { perLiter: '184', list: 'PLATINUM DISTRIBUTOR', from: '2026-06-01' },
      DEALER: { perLiter: '204', list: 'PLATINUM DEALER', from: '2026-06-01' },
    });
    expect(erpSrpFor(idx.get('FP0189'), '2026-05-29', 'BOX (12X1L)', '12').DISTRIBUTOR?.perLiter).toBe('174');
    expect(erpSrpFor(idx.get('FP0189'), '2026-04-01', 'BOX (12X1L)', '12')).toEqual({});
  });

  it('works from the deposit report packaging alone (no channel pricelist)', () => {
    expect(erpSrpFor(idx.get('FP0189'), '2026-06-27', '12X1', '12').DISTRIBUTOR?.perLiter).toBe('184');
  });

  it('no ERIC6 SRP when the packaging is unknown or two brands disagree', () => {
    expect(erpSrpFor(idx.get('FP0189'), '2026-06-27', null, '12')).toEqual({});
    const two = indexErpPrices([row('PLATINUM DISTRIBUTOR', '2208', '2026-06-01'), row('COMET DISTRIBUTOR', '2100', '2026-06-01')], S);
    expect(erpSrpFor(two.get('FP0189'), '2026-06-27', 'BOX (12X1L)', '12')).toEqual({});
  });

  it("reads an invoice's own list without its copy prefix, then as written", () => {
    expect(invoiceListNames('6% DRO PLATINUM DISTRIBUTOR')).toEqual(['PLATINUM DISTRIBUTOR', '6% DRO PLATINUM DISTRIBUTOR']);
    expect(invoiceListNames('DRO  Tyrephil ')).toEqual(['TYREPHIL', 'DRO TYREPHIL']);
    expect(invoiceListNames('30D DRO TAN GROUP OF CO.')).toEqual(['TAN GROUP OF CO.', '30D DRO TAN GROUP OF CO.']);
    expect(invoiceListNames('KINGMARK')).toEqual(['KINGMARK']);
    expect(invoiceListNames('')).toEqual([]);
    const rows: ErpPriceRow[] = [
      { priceList: 'DRO SILVESTRE MTRSPORT CORP.', itemCode: 'FGE1400-O', unit: 'BOX', effectiveFrom: '2026-01-01', unitPrice: '2400' },
      { priceList: 'TYREPHIL', itemCode: 'FGE1400-O', unit: 'BOX', effectiveFrom: '2026-01-01', unitPrice: '1200' },
      { priceList: 'TYREPHIL', itemCode: 'FGE1400-O', unit: 'BOX', effectiveFrom: '2026-07-01', unitPrice: '1440' },
    ];
    expect(erpListSrp(rows, invoiceListNames('DRO TYREPHIL'), '2026-06-30', '12X1', '12')).toEqual({ perLiter: '100', list: 'TYREPHIL', from: '2026-01-01' });
    expect(erpListSrp(rows, invoiceListNames('DRO SILVESTRE MTRSPORT CORP.'), '2026-06-30', '12X1', '12')?.perLiter).toBe('200');
    expect(erpListSrp(rows, invoiceListNames('DRO TYREPHIL'), '2026-06-30', 'P18', '18')).toBeNull();
  });
});

describe('erpPriceKey (2025 "-N2" item codes, 2026-12-18)', () => {
  it('prices an "-N2" invoice item by its "-O" list code', () => {
    expect(erpPriceKey('FGE0456-N2')).toBe('FGE0456');
    expect(erpPriceKey('FGE0456-O')).toBe('FGE0456');
    expect(erpPriceKey('0000001958-N2')).toBe('1958');
    expect(erpPriceKey('FP0189')).toBe('FP0189');
  });
  it('an "-N2" line finds the brand list price of the "-O" item', () => {
    const idx = indexErpPrices([{ priceList: 'PLATINUM DISTRIBUTOR', itemCode: 'FGE0456-O', unit: 'DRUM', effectiveFrom: '2025-01-01', unitPrice: '20000' }], ['DISTRIBUTOR']);
    expect(idx.get(erpPriceKey('FGE0456-N2'))?.[0]?.itemCode).toBe('FGE0456-O');
  });
});
