import { describe, expect, it } from 'vitest';
import {
  applyPayoutRegister,
  computeWorksheetLine,
  invoiceLineKey,
  paidSharesAltered,
  monthPayoutStatus,
  weekOf,
  weeklyPayees,
  weeklyFileAgents,
  D,
  LockWeeklyDto,
  LockPayoutDto,
  registerCounts,
  sharesToLock,
  summarizeWorksheet,
  WORKBOOK_COMMISSION_RULES,
  type PaidShare,
  type WorksheetContext,
  type WorksheetLineInput,
} from '../src';

const ctx: WorksheetContext = {
  rules: WORKBOOK_COMMISSION_RULES,
  terms: {
    graceDays: 12,
    buckets: [
      { bucket: 'COD', days: 0 },
      { bucket: 'D30', days: 30 },
      { bucket: 'D60', days: 60 },
      { bucket: 'D90', days: 90 },
      { bucket: 'D120', days: 120 },
      { bucket: 'D120_PLUS', days: null },
    ],
  },
  customer: { channel: 'EU', asCode: 'AGENT A', ssCode: 'SPEC B', smCode: 'MGR C', structure: 'AS_SS_SM', commissionType: 'STANDARD' },
  srpPerLiter: { EU: '100', DL: null, DR: null, TB: null, PL: null, RM: null },
  tpf: null,
  sc: null,
};

const input = (over: Partial<WorksheetLineInput> = {}): WorksheetLineInput => ({
  // The SRP date (rules srpDate = SO_DATE): an SO dated on the invoice date.
  salesOrder: { soNo: 'SO0000000001', orderDate: over.invoiceDate ?? '2026-06-01' },
  id: 'l1',
  lineKey: 'K1',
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

describe('invoiceLineKey', () => {
  const base = { customerName: 'Mesco  Inc.', invoiceNo: ' opc000005306 ', invoiceDate: '2026-10-07', itemNumber: 'fme0003-o', quantity: '10', amount: '27142.86' };
  it('is the same invoice line in every upload, whatever the spacing or case', () => {
    expect(invoiceLineKey(base)).toBe(invoiceLineKey({ ...base, customerName: 'MESCO INC.', invoiceNo: 'OPC000005306', itemNumber: 'FME0003-O', quantity: '10.0000', amount: '27142.8600' }));
  });
  it('tells apart two lines of the same invoice', () => {
    expect(invoiceLineKey(base)).not.toBe(invoiceLineKey({ ...base, itemNumber: 'FME0005-O' }));
    expect(invoiceLineKey(base)).not.toBe(invoiceLineKey({ ...base, quantity: '5' }));
  });
});

const paidBy = (month: string) => ({ payoutId: 'P1', month, lockedAt: '2026-12-05T00:00:00.000Z' });

describe('applyPayoutRegister', () => {
  const computed = computeWorksheetLine(input(), ctx);
  const as = computed.payouts.find((p) => p.role === 'AS')!;
  const ss = computed.payouts.find((p) => p.role === 'SS')!;

  it('nothing paid yet: the line pays AS and SS, unmarked', () => {
    expect(computed.payouts.map((p) => p.role)).toEqual(['AS', 'SS']);
    const r = applyPayoutRegister(computed, [], '2026-06');
    expect(r.payouts).toEqual(computed.payouts);
    expect(r.register).toEqual({ paid: [], possiblyPaid: [], possiblyPaidCleared: false });
  });

  it('an agent paid from this month shows as paid; the other agent is still to pay', () => {
    const paid: PaidShare[] = [{ ...paidBy('2026-06'), role: 'AS', code: as.code, amount: as.amount, components: as.components }];
    const r = applyPayoutRegister(computed, paid, '2026-06');
    expect(r.payouts.find((p) => p.role === 'AS')!.paid).toEqual(paidBy('2026-06'));
    expect(r.payouts.find((p) => p.role === 'SS')!.paid).toBeUndefined();
    expect(r.total).toBe(computed.total);
    const s = summarizeWorksheet([r]);
    expect(s.paid).toBe(as.amount);
    expect(s.payees.find((p) => p.role === 'AS')).toMatchObject({ paidAmount: as.amount, paidLines: 1 });
    expect(s.payees.find((p) => p.role === 'SS')).toMatchObject({ paidAmount: '0.00', paidLines: 0 });
  });

  it('a share paid from this month shows what was paid, even if computed differently now or the line is now on hold', () => {
    const paid: PaidShare[] = [{ ...paidBy('2026-06'), role: 'AS', code: 'OLD AGENT', amount: '123.45', components: { VOLUME: '123.45' } }];
    const r = applyPayoutRegister(computed, paid, '2026-06');
    expect(r.payouts.find((p) => p.role === 'AS')).toMatchObject({ code: 'OLD AGENT', amount: '123.45' });
    expect(registerCounts([r])).toMatchObject({ paidElsewhereLines: 0, changedSincePaidLines: 1 });
    const held = computeWorksheetLine(input(), { ...ctx, customer: null });
    expect(applyPayoutRegister(held, paid, '2026-06').payouts.map((p) => [p.role, p.amount])).toEqual([['AS', '123.45']]);
  });

  it('a share paid from another month is not paid again', () => {
    const paid: PaidShare[] = [{ ...paidBy('2026-05'), role: 'AS', code: as.code, amount: as.amount, components: as.components }];
    const r = applyPayoutRegister(computed, paid, '2026-06');
    expect(r.payouts.map((p) => p.role)).toEqual(['SS']);
    expect(r.as.payout).toBe('0.00');
    expect(r.total).toBe(ss.amount);
    expect(r.register!.paid[0]).toMatchObject({ here: false, computedNow: as.amount });
    expect(registerCounts([r])).toMatchObject({ paidElsewhereLines: 1, changedSincePaidLines: 0 });
    expect(summarizeWorksheet([r]).total).toBe(ss.amount);
  });

  it('a different amount computed now is counted as changed, and the difference is not paid', () => {
    const paid: PaidShare[] = [{ ...paidBy('2026-05'), role: 'AS', code: as.code, amount: '1.00', components: { VOLUME: '1.00' } }];
    const r = applyPayoutRegister(computed, paid, '2026-06');
    expect(r.as.payout).toBe('0.00');
    expect(registerCounts([r])).toMatchObject({ paidElsewhereLines: 1, changedSincePaidLines: 1 });
  });
});

describe('sharesToLock', () => {
  const l = applyPayoutRegister(computeWorksheetLine(input(), ctx), [], '2026-06');
  const as = l.payouts.find((p) => p.role === 'AS')!;

  it('saves only the chosen agents', () => {
    expect(sharesToLock([l], [{ role: 'AS', code: as.code }]).map((s) => [s.lineKey, s.payout.role])).toEqual([['K1', 'AS']]);
    expect(sharesToLock([l], [{ role: 'SS', code: as.code }])).toEqual([]); // right code, wrong role
  });
  it('never saves a share already paid', () => {
    const paid = applyPayoutRegister(computeWorksheetLine(input(), ctx), [{ ...paidBy('2026-06'), role: 'AS', code: as.code, amount: as.amount, components: as.components }], '2026-06');
    expect(sharesToLock([paid], [{ role: 'AS', code: as.code }])).toEqual([]);
  });
  it('a line on hold saves nothing', () => {
    const held = computeWorksheetLine(input({ id: 'l2', lineKey: 'K2' }), { ...ctx, customer: null });
    expect(sharesToLock([held], [{ role: 'AS', code: 'AGENT A' }])).toEqual([]);
  });
  it('refuses a line without an invoice line key', () => {
    const noKey = computeWorksheetLine(input({ lineKey: undefined }), ctx);
    expect(() => sharesToLock([noKey], [{ role: 'AS', code: 'AGENT A' }])).toThrow(/invoice line key/);
  });
});

describe('paidSharesAltered', () => {
  const before = computeWorksheetLine(input(), ctx);
  const as = before.payouts.find((p) => p.role === 'AS')!;
  const paid: PaidShare[] = [{ ...paidBy('2026-06'), role: 'AS', code: as.code, amount: as.amount, components: as.components }];

  it('a change that leaves the paid AS share as it was is safe', () => {
    expect(paidSharesAltered(before, paid)).toEqual([]);
  });
  it('a TPF that lowers the paid AS share is refused', () => {
    const withTp = computeWorksheetLine(input({ tpfNo: 'TP1' }), { ...ctx, tpf: { tpfNo: 'TP1', tpCode: 'TPX', amountPerLiter: '1', active: true } });
    expect(paidSharesAltered(withTp, paid).map((s) => s.role)).toEqual(['AS']);
  });
  it('a change that puts the line on hold alters the paid share', () => {
    const held = computeWorksheetLine(input(), { ...ctx, customer: null });
    expect(paidSharesAltered(held, paid).map((s) => s.role)).toEqual(['AS']);
  });
});

describe('possibly paid before (same invoice, item and role; different details)', () => {
  const computed = computeWorksheetLine(input(), ctx);
  const as = computed.payouts.find((p) => p.role === 'AS')!;
  const ss = computed.payouts.find((p) => p.role === 'SS')!;
  const maybe: PaidShare[] = [{ ...paidBy('2026-05'), role: 'AS', code: as.code, amount: '999.00', components: { VOLUME: '999.00' } }];

  it('holds that role until Finance confirms; other roles still pay', () => {
    const r = applyPayoutRegister(computed, [], '2026-06', maybe);
    expect(r.payouts.map((p) => p.role)).toEqual(['SS']);
    expect(r.total).toBe(ss.amount);
    expect(r.register!.possiblyPaid.map((s) => s.role)).toEqual(['AS']);
    expect(registerCounts([r])).toMatchObject({ possiblyPaidLines: 1 });
    expect(sharesToLock([r], [{ role: 'AS', code: as.code }])).toEqual([]);
  });
  it('pays it once Finance confirms it is not the same line', () => {
    const r = applyPayoutRegister({ ...computed, paidBeforeCleared: true }, [], '2026-06', maybe);
    expect(r.payouts.map((p) => p.role)).toEqual(['AS', 'SS']);
    expect(registerCounts([r])).toMatchObject({ possiblyPaidLines: 0 });
  });
  it('a role paid exactly on this line is not also "possibly paid"', () => {
    const exact: PaidShare[] = [{ ...paidBy('2026-06'), role: 'AS', code: as.code, amount: as.amount, components: as.components }];
    const r = applyPayoutRegister(computed, exact, '2026-06', maybe);
    expect(r.register!.possiblyPaid).toEqual([]);
    expect(r.payouts.find((p) => p.role === 'AS')!.paid).toBeDefined();
  });
});

describe('monthPayoutStatus', () => {
  it('splits the month into paid and to pay, by agent', () => {
    const computed = computeWorksheetLine(input(), ctx);
    const as = computed.payouts.find((p) => p.role === 'AS')!;
    const ss = computed.payouts.find((p) => p.role === 'SS')!;
    const paidLine = applyPayoutRegister(computed, [{ ...paidBy('2026-06'), role: 'AS', code: as.code, amount: as.amount, components: as.components }], '2026-06');
    const held = applyPayoutRegister(computeWorksheetLine(input({ id: 'l2', lineKey: 'K2' }), { ...ctx, customer: null }), [], '2026-06');
    const s = monthPayoutStatus('2026-06', [paidLine, held]);
    expect(s).toMatchObject({ month: '2026-06', lines: 2, total: computed.total, paid: as.amount, toPay: ss.amount, agentsToPay: 1, agentsPaid: 1, heldLines: 1, possiblyPaidLines: 0 });
  });
});

describe('weekly AS payouts (Monday to Sunday, by collection date)', () => {
  it('weekOf: the Monday-to-Sunday week, across months and years', () => {
    expect(weekOf('2026-11-18')).toEqual({ start: '2026-11-16', end: '2026-11-22', label: 'Nov 16 to 22, 2026' });
    expect(weekOf('2026-11-16').start).toBe('2026-11-16');
    expect(weekOf('2026-11-22').start).toBe('2026-11-16');
    expect(weekOf('2026-08-01').label).toBe('Jul 27 to Aug 2, 2026');
    expect(weekOf('2027-01-01').label).toBe('Dec 28, 2026 to Jan 3, 2027');
  });
  it('LockWeeklyDto: the week starts on a Monday; earlier collections start on or before it', () => {
    const base = { batchId: '00000000-0000-4000-8000-000000000000', codes: ['JKOS'] };
    expect(LockWeeklyDto.safeParse({ ...base, weekStart: '2026-11-16' }).success).toBe(true);
    expect(LockWeeklyDto.safeParse({ ...base, weekStart: '2026-11-17' }).success).toBe(false);
    expect(LockWeeklyDto.safeParse({ ...base, weekStart: '2026-11-16', collectedFrom: '2026-11-01' }).success).toBe(true);
    expect(LockWeeklyDto.safeParse({ ...base, weekStart: '2026-11-16', collectedFrom: '2026-11-20' }).success).toBe(false);
  });
  it('only lines collected in the range; the week and earlier collections apart; never what is paid', () => {
    const week = weekOf('2026-06-17'); // Jun 15 to 21
    const mk = (id: string, collectionDate: string) => applyPayoutRegister(computeWorksheetLine(input({ id, lineKey: id, collectionDate }), ctx), [], '2026-06');
    const inWeek = mk('a', '2026-06-21');
    const before = mk('b', '2026-06-10');
    const after = mk('c', '2026-06-22');
    const as = inWeek.payouts.find((p) => p.role === 'AS')!;
    const paid = applyPayoutRegister(computeWorksheetLine(input({ id: 'd', lineKey: 'd', collectionDate: '2026-06-16' }), ctx), [{ ...paidBy('2026-06'), role: 'AS', code: as.code, amount: as.amount, components: as.components }], '2026-06');
    const lines = [inWeek, before, after, paid];

    const onlyWeek = weeklyPayees(lines, week, week.start);
    expect(onlyWeek.payees).toEqual([{ code: as.code, lines: 1, thisWeek: as.amount, earlier: '0.00', total: as.amount }]);
    const withEarlier = weeklyPayees(lines, week, '2026-06-01');
    expect(withEarlier.payees[0]).toMatchObject({ lines: 2, thisWeek: as.amount, earlier: before.payouts.find((p) => p.role === 'AS')!.amount });

    expect(sharesToLock(lines, [{ role: 'AS', code: as.code }], { from: week.start, to: week.end }).map((s) => s.lineId)).toEqual(['a']);
    expect(sharesToLock(lines, [{ role: 'AS', code: as.code }], { from: '2026-06-01', to: week.end }).map((s) => s.lineId)).toEqual(['a', 'b']);
  });
  it('weeklyFileAgents: the week to pay and already paid, by Account Specialist; nothing on hold', () => {
    const week = weekOf('2026-06-17'); // Jun 15 to 21
    const mk = (id: string, collectionDate: string, over: Partial<WorksheetLineInput> = {}) =>
      applyPayoutRegister(computeWorksheetLine(input({ id, lineKey: id, collectionDate, ...over }), ctx), [], '2026-06');
    const toPay = mk('a', '2026-06-21');
    const as = toPay.payouts.find((p) => p.role === 'AS')!;
    const paid = applyPayoutRegister(
      computeWorksheetLine(input({ id: 'd', lineKey: 'd', collectionDate: '2026-06-16' }), ctx),
      [{ ...paidBy('2026-06'), role: 'AS', code: as.code, amount: as.amount, components: as.components }],
      '2026-06',
    );
    const held = applyPayoutRegister(computeWorksheetLine(input({ id: 'h', lineKey: 'h', collectionDate: '2026-06-17' }), { ...ctx, customer: null }), [], '2026-06');
    const lines = [toPay, mk('b', '2026-06-10'), mk('c', '2026-06-22'), paid, held];

    const [agent, ...others] = weeklyFileAgents(lines, week, week.start);
    expect(others).toEqual([]);
    expect(agent!.code).toBe(as.code);
    expect(agent!.rows.map((r) => [r.line.id, !!r.payout.paid])).toEqual([
      ['d', true],
      ['a', false],
    ]);
    expect(agent).toMatchObject({ toPay: as.amount, paid: as.amount, total: D(as.amount).times(2).toFixed(2) });
    // Earlier collections, and one Account Specialist only.
    expect(weeklyFileAgents(lines, week, '2026-06-01')[0]!.rows.map((r) => r.line.id)).toEqual(['b', 'd', 'a']);
    expect(weeklyFileAgents(lines, week, week.start, 'NOBODY')).toEqual([]);
  });
});

describe('Account Specialists are paid weekly only', () => {
  const base = { batchId: '00000000-0000-4000-8000-000000000000', month: '2026-11' };
  it('a month lock refuses AS, alone or with others', () => {
    expect(LockPayoutDto.safeParse({ ...base, payees: [{ role: 'AS', code: 'JKOS' }] }).success).toBe(false);
    expect(LockPayoutDto.safeParse({ ...base, payees: [{ role: 'SS', code: 'JOYZ' }, { role: 'AS', code: 'JKOS' }] }).success).toBe(false);
  });
  it('a month lock takes SS, SM, TP and SC', () => {
    expect(LockPayoutDto.safeParse({ ...base, payees: [{ role: 'SS', code: 'JOYZ' }, { role: 'SM', code: 'MIKE' }, { role: 'TP', code: 'TP1' }, { role: 'SC', code: 'SC1' }] }).success).toBe(true);
  });
});
