import {
  applyPayoutRegister,
  computeWorksheetLine,
  D,
  weekOf,
  weeklyFileAgents,
  WORKBOOK_COMMISSION_RULES,
  type WorksheetContext,
  type WorksheetLineInput,
} from '@ocs/shared';
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { weeklyFileName, weeklyPdf, weeklyPdfDefinition, weeklyWorkbook, type WeeklyFile } from '../src/worksheet/weekly-export';

// Invented lines and codes, computed with the real worksheet math and payout register.
const input = (over: Partial<WorksheetLineInput>): WorksheetLineInput => ({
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
  collectionDate: '2026-06-17',
  orNo: 'OR1',
  tpfNo: null,
  scCode: null,
  ...over,
});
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
const other = { ...ctx, customer: { ...ctx.customer!, asCode: 'AGENT Z' } };

const week = weekOf('2026-06-17'); // Jun 15 to 21
const line = (id: string, c: WorksheetContext, over: Partial<WorksheetLineInput> = {}) =>
  computeWorksheetLine(input({ id, lineKey: id, invoiceNo: `ORX${id}`, ...over }), c);
const toPay = applyPayoutRegister(line('a', ctx), [], '2026-06');
const as = toPay.payouts.find((p) => p.role === 'AS')!;
const paid = applyPayoutRegister(
  line('b', ctx, { collectionDate: '2026-06-15' }),
  [{ payoutId: 'P1', month: '2026-06', lockedAt: '2026-06-22T08:00:00.000Z', role: 'AS', code: as.code, amount: as.amount, components: as.components }],
  '2026-06',
);
const z = applyPayoutRegister(line('c', other, { collectionDate: '2026-06-20' }), [], '2026-06');
const held = applyPayoutRegister(line('h', { ...ctx, customer: null }), [], '2026-06');
const lines = [toPay, paid, z, held];

const weekFile = (code?: string): WeeklyFile => ({ week, collectedFrom: week.start, fileName: 'deposit.xlsx', agents: weeklyFileAgents(lines, week, week.start, code), code, agentNames: { 'AGENT A': 'Juana Example' } });
const PREPARER = 'Sample Preparer';
const APPROVER = 'Sample Approver';
const NAMES = { preparedBy: PREPARER, approvedBy: APPROVER };

async function cells(buffer: Buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const ws = wb.worksheets[0]!;
  const rows: unknown[][] = [];
  ws.eachRow({ includeEmpty: true }, (r) => rows.push((r.values as unknown[]).slice(1)));
  return { ws, rows, flat: rows.flat().map((v) => (v instanceof Date ? v.toISOString() : String(v))) };
}
function texts(node: unknown): string[] {
  if (typeof node === 'string') return [node];
  if (Array.isArray(node)) return node.flatMap(texts);
  if (node && typeof node === 'object') return Object.entries(node).flatMap(([k, v]) => (k === 'text' || k === 'stack' || k === 'content' || k === 'columns' || k === 'table' || k === 'body' ? texts(v) : []));
  return [];
}

describe('weekly AS commission files', () => {
  it('are named after the week, and the Account Specialist', () => {
    expect(weeklyFileName(week, 'xlsx')).toBe('WEEKLY COMMISSION 2026-06-15 to 2026-06-21.xlsx');
    expect(weeklyFileName(week, 'pdf', 'AGENT A')).toBe('WEEKLY COMMISSION 2026-06-15 to 2026-06-21 - AGENT A (AS).pdf');
  });

  it('Excel: one block per Account Specialist, to pay and already paid, then the totals; nothing on hold', async () => {
    const { flat } = await cells(await weeklyWorkbook(weekFile(), NAMES));
    expect(flat).toEqual(expect.arrayContaining(['ACCOUNT SPECIALIST: AGENT A · Juana Example', 'ACCOUNT SPECIALIST: AGENT Z', 'To pay', 'Paid 2026-06-22', 'TO PAY', 'ALREADY PAID', 'GRAND TOTAL']));
    expect(flat).toContain('ORXa');
    expect(flat).toContain('ORXb');
    expect(flat).not.toContain('ORXh');
    const zAmount = z.payouts.find((p) => p.role === 'AS')!.amount;
    expect(flat).toContain(String(Number(D(as.amount).plus(zAmount).toFixed(2)))); // to pay: a + c
    expect(flat).toContain(String(Number(D(as.amount).times(2).plus(zAmount).toFixed(2)))); // grand total
  });

  it('Excel: ends with Prepared by and Approved by, with their names and no date lines; no actual days', async () => {
    const { flat, rows } = await cells(await weeklyWorkbook(weekFile(), NAMES));
    expect(flat).toEqual(expect.arrayContaining(['Prepared by:', PREPARER, 'Approved by:', APPROVER]));
    expect(flat).not.toContain('Date:');
    const headers = rows.filter((r) => r.includes('INVOICE DATE')).flat().map(String);
    expect(headers.length).toBeGreaterThan(0);
    expect(headers.some((h) => /day|grace/i.test(h))).toBe(false);
    expect(flat.some((t) => /grace|actual/i.test(t))).toBe(false);
    expect((await cells(await weeklyWorkbook(weekFile()))).flat).not.toContain(PREPARER);
  });

  it('one Account Specialist: only their lines', async () => {
    const { flat } = await cells(await weeklyWorkbook(weekFile('AGENT A'), NAMES));
    expect(flat).toContain('ACCOUNT SPECIALIST: AGENT A · Juana Example');
    expect(flat).not.toContain('ACCOUNT SPECIALIST: AGENT Z');
    expect(flat).not.toContain('ORXc');
  });

  it('PDF: the totals by Account Specialist, each one’s lines, signatures; no actual days', async () => {
    const def = weeklyPdfDefinition(weekFile(), { by: NAMES, at: new Date('2026-06-22T00:00:00Z') });
    const all = texts(def.content);
    expect(all).toEqual(expect.arrayContaining(['By Account Specialist', 'Account Specialist: AGENT A · Juana Example', 'Account Specialist: AGENT Z', 'Juana Example', 'ORXa', 'ORXb', 'Paid 2026-06-22', 'To pay']));
    expect(all).not.toContain('ORXh');
    expect(all.some((t) => /actual|grace|days/i.test(t))).toBe(false);
    expect(texts(def.content.at(-1))).toEqual(expect.arrayContaining(['Prepared by:', PREPARER, 'Approved by:', APPROVER]));
    const one = texts(weeklyPdfDefinition(weekFile('AGENT A'), { by: NAMES }).content);
    expect(one).not.toContain('ORXc');
    expect(one).not.toContain('By Account Specialist');
  });

  it('render as PDF files, also for an empty week', async () => {
    for (const f of [await weeklyPdf(weekFile(), NAMES), await weeklyPdf(weekFile('AGENT A')), await weeklyPdf({ ...weekFile(), agents: [] })]) {
      expect(f.subarray(0, 5).toString()).toBe('%PDF-');
    }
  });
});
