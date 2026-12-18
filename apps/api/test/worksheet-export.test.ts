import { computeWorksheetLine, D, summarizeWorksheet, sum, WORKBOOK_COMMISSION_RULES, type WorksheetContext, type WorksheetLineInput, type WorksheetView } from '@ocs/shared';
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { AGENTS_SHEET, agentFileName, agentWorkbook, LINES_SHEET, payeeLines, worksheetFileName, worksheetWorkbook } from '../src/worksheet/worksheet-export';
import { agentPdf, agentPdfDefinition, worksheetPdf, worksheetPdfDefinition } from '../src/worksheet/worksheet-pdf';

// Invented lines and codes, computed with the real worksheet math.
const input = (over: Partial<WorksheetLineInput>): WorksheetLineInput => ({
  // The SRP date (rules srpDate = SO_DATE): an SO dated on the invoice date.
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

const lines = [
  computeWorksheetLine(input({ id: 'a' }), ctx),
  computeWorksheetLine(input({ id: 'b', invoiceNo: 'ORX000000002', liters: '200', amount: '23000' }), ctx),
  computeWorksheetLine(input({ id: 'held', invoiceNo: 'ORX000000003', customerName: 'UNKNOWN SHOP' }), { ...ctx, customer: null }),
];
const view: WorksheetView = {
  uploads: [],
  batch: { id: '00000000-0000-0000-0000-000000000001', fileName: 'deposit.xlsx', createdAt: '2026-07-01T00:00:00.000Z' },
  months: [{ month: '2026-06', lines: lines.length }],
  month: '2026-06',
  setup: { customers: 1, pricelists: 1, ruleVersions: 1, erpPrices: 0, erpSrpChannels: [] },
  lines,
  summary: summarizeWorksheet(lines),
  options: { tpfs: [], scs: [] },
  payouts: [],
  register: { paidElsewhereLines: 0, changedSincePaidLines: 0, possiblyPaidLines: 0 },
  // An invented name: AGENT A is in People, the other codes aren't.
  agentNames: { 'AGENT A': 'Juana Example' },
  unlinkedSalesmen: [],
};

/** Invented names, as saved on the Settings page (Names on downloaded files). */
const PREPARER = 'Sample Preparer';
const APPROVER = 'Sample Approver';
const NAMES = { preparedBy: PREPARER, approvedBy: APPROVER };

async function read(file?: Buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(file ?? (await worksheetWorkbook(view, NAMES)));
  /** The sheet's rows; the table is those before the first empty row, the signature lines come after. */
  const all = (name: string) => {
    const out: { n: number; values: ExcelJS.CellValue[] }[] = [];
    wb.getWorksheet(name)!.eachRow((r, n) => out.push({ n, values: (r.values as ExcelJS.CellValue[]).slice(1) }));
    return out;
  };
  const tableEnd = (name: string) => {
    const r = all(name);
    const gap = r.findIndex((x, i) => x.n !== i + 1);
    return gap === -1 ? r.length : gap;
  };
  const rows = (name: string) => all(name).slice(0, tableEnd(name)).map((x) => x.values);
  const below = (name: string) => all(name).slice(tableEnd(name)).map((x) => x.values);
  return { wb, rows, below };
}

describe('commission worksheet Excel file', () => {
  it('is named after the month', () => {
    expect(worksheetFileName('2026-06')).toBe('COMMISSION WORKSHEET JUNE 2026.xlsx');
  });

  it('has the page’s two tabs as sheets', async () => {
    const { wb } = await read();
    expect(wb.worksheets.map((w) => w.name)).toEqual([AGENTS_SHEET, LINES_SHEET]);
  });

  it('totals each agent code, then the month, and the totals add up', async () => {
    const { rows } = await read();
    const [header, ...body] = rows(AGENTS_SHEET);
    expect(header!.slice(0, 4)).toEqual(['Agent code', 'Name', 'Paid as', 'Lines']);
    expect(header!.at(-1)).toBe('Total');

    const payees = view.summary.payees;
    expect(payees.length).toBeGreaterThan(0);
    expect(body).toHaveLength(payees.length + 1);
    body.slice(0, -1).forEach((r, i) => {
      expect(r[0]).toBe(payees[i]!.code);
      expect(r[1] ?? null).toBe(payees[i]!.code === 'AGENT A' ? 'Juana Example' : null); // the name, when People has it
      expect(r[3]).toBe(payees[i]!.lines);
      expect(r.at(-1)).toBe(Number(payees[i]!.amount));
    });
    const total = body.at(-1)!;
    expect(total[0]).toBe('Total');
    expect(total.at(-1)).toBe(Number(view.summary.total));
    expect(sum(payees.map((p) => D(p.amount))).toFixed(2)).toBe(view.summary.total);
  });

  it('lists every line with its commission, and why a line is on hold', async () => {
    const { rows } = await read();
    const [header, ...body] = rows(LINES_SHEET);
    expect(body).toHaveLength(lines.length);
    const col = (name: string) => header!.indexOf(name);

    const first = body[0]!;
    expect(first[col('Collected')]).toEqual(new Date('2026-06-21T00:00:00.000Z'));
    expect(first[col('Invoice no.')]).toBe('ORX000000001');
    expect(first[col('Liters')]).toBe(100);
    expect(first[col('AS')]).toBe('AGENT A');
    expect(first[col('AS name')]).toBe('Juana Example');
    expect(first[col('AS commission')]).toBe(Number(lines[0]!.as.payout));
    expect(first[col('Total commission')]).toBe(Number(lines[0]!.total));
    expect(first[col('On hold (pays nothing)')] ?? null).toBeNull(); // an empty cell

    const held = body[2]!;
    expect(held[col('On hold (pays nothing)')]).toContain('Customer not in the Customer List');
    expect(held[col('Total commission')]).toBe(0);
  });

  it('ends every sheet with Prepared by and Approved by, each name on its line to sign; no date lines', async () => {
    const { wb, below } = await read();
    for (const ws of wb.worksheets) {
      const after = below(ws.name).flat().map(String);
      expect(after).toEqual(expect.arrayContaining(['Prepared by:', 'Approved by:', 'Signature over printed name']));
      expect(after.some((t) => /date/i.test(t))).toBe(false);
      // Once each, on its line: column A (Prepared by) and E (Approved by), two rows under the labels.
      expect(after.filter((t) => t === PREPARER)).toHaveLength(1);
      expect(after.filter((t) => t === APPROVER)).toHaveLength(1);
      let label = 0;
      ws.eachRow((r, n) => {
        if (r.getCell(1).value === 'Prepared by:') label = n;
      });
      expect(ws.getCell(label, 5).value).toBe('Approved by:');
      expect(ws.getCell(label + 2, 1).value).toBe(PREPARER);
      expect(ws.getCell(label + 2, 1).border?.bottom?.style).toBe('thin');
      expect(ws.getCell(label + 2, 5).value).toBe(APPROVER);
      expect(ws.getCell(label + 2, 5).border?.bottom?.style).toBe('thin');
      // Each name and its caption centered across its three columns.
      for (const col of [1, 2, 3, 5, 6, 7]) {
        expect(ws.getCell(label + 2, col).alignment?.horizontal).toBe('centerContinuous');
        expect(ws.getCell(label + 3, col).alignment?.horizontal).toBe('centerContinuous');
      }
    }
  });

  it('leaves the lines blank when no names are given', async () => {
    const { wb, below } = await read(await worksheetWorkbook(view));
    for (const ws of wb.worksheets) {
      const after = below(ws.name).flat().map(String);
      expect(after).toEqual(expect.arrayContaining(['Prepared by:', 'Approved by:']));
      expect(after).not.toContain(PREPARER);
      expect(after).not.toContain(APPROVER);
    }
  });

  it('leaves out the actual days (they reveal the grace period)', async () => {
    const { rows } = await read();
    const header = rows(LINES_SHEET)[0]!.map((h) => String(h).toLowerCase());
    expect(header.some((h) => h.includes('day') || h.includes('grace'))).toBe(false);
    expect(header).toContain('term');
  });
});

const agent = { role: 'AS' as const, code: 'AGENT A' };

describe('one agent code’s Excel file', () => {
  it('is named after the month and the agent code', () => {
    expect(agentFileName('2026-06', agent, 'xlsx')).toBe('COMMISSION JUNE 2026 - AGENT A (AS).xlsx');
    expect(agentFileName('2026-06', { role: 'SS', code: 'SPEC B' }, 'pdf')).toBe('COMMISSION JUNE 2026 - SPEC B (SS).pdf');
  });

  it("lists only the lines that pay it, in Finance's per-agent columns, then its total", async () => {
    const mine = payeeLines(view, agent);
    expect(mine.map((m) => m.line.id)).toEqual(['a', 'b']); // the held line pays nobody
    const { wb, rows, below } = await read(await agentWorkbook(view, agent, NAMES));
    expect(wb.worksheets.map((w) => w.name)).toEqual(['AGENT A (AS)']);
    const [title, who, header, ...body] = rows('AGENT A (AS)');
    expect(title![0]).toBe('COMMISSION JUNE 2026');
    expect(who![0]).toBe('AGENT A · Juana Example · Account Specialist (AS)');
    const col = (name: string) => header!.indexOf(name);
    // Finance's per-agent sheet: the sale and its P&V, then what the AS is paid; not SS / SM / TP / SC columns.
    expect(header!.slice(0, 5)).toEqual(['INVOICE REFERENCE', 'CUSTOMER NAME', 'SALES CHANNEL', 'PRODUCT DESCRIPTION', 'VOLUME']);
    expect(header).toContain('VOLUME AMOUNT');
    expect(header).not.toContain('SASI AMOUNT');
    expect(header).not.toContain('COLLECTION PERIOD'); // actual days: never in a file
    expect(body).toHaveLength(mine.length + 1);
    expect(body[0]![col('INVOICE REFERENCE')]).toBe('ORX000000001');
    expect(body[0]![col('NET P&V COMM RECEIVABLE')]).toBe(Number(mine[0]!.payout.amount));
    const total = body.at(-1)!;
    expect(total[col('INVOICE REFERENCE')]).toBe('TOTAL');
    expect(total[col('VOLUME')]).toBe(300);
    const payee = view.summary.payees.find((p) => p.role === 'AS' && p.code === 'AGENT A')!;
    expect(total[col('NET P&V COMM RECEIVABLE')]).toBe(Number(payee.amount));
    expect(header!.some((h) => /day|grace/i.test(String(h)))).toBe(false);
    expect(below('AGENT A (AS)').flat()).toEqual(expect.arrayContaining(['Prepared by:', PREPARER, 'Approved by:', APPROVER]));
    // The two title lines are centered over the table's columns.
    const ws = wb.getWorksheet('AGENT A (AS)')!;
    for (const r of [1, 2]) for (const c of [1, header!.length]) expect(ws.getCell(r, c).alignment?.horizontal).toBe('centerContinuous');
  });
});

/** Every string in a pdfmake definition (texts, cells, stacks), to search it. */
function texts(node: unknown): string[] {
  if (typeof node === 'string') return [node];
  if (Array.isArray(node)) return node.flatMap(texts);
  if (node && typeof node === 'object') return Object.entries(node).flatMap(([k, v]) => (k === 'text' || k === 'stack' || k === 'content' || k === 'columns' || k === 'table' || k === 'body' ? texts(v) : []));
  return [];
}
/** The header row of each table in a definition. */
function tableHeaders(def: { content: unknown[] }): string[][] {
  return def.content.flatMap((n) => {
    const t = (n as { table?: { body: { text: string }[][] } }).table;
    return t ? [t.body[0]!.map((c) => c.text)] : [];
  });
}
const at = new Date('2026-12-07T06:00:00.000Z');

describe('commission worksheet PDF', () => {
  it('has the totals by agent code, then every line, without the actual days', () => {
    const def = worksheetPdfDefinition(view, { at, by: NAMES });
    const all = texts(def);
    expect(all).toContain('Commission worksheet');
    expect(all.some((t) => t.includes('June 2026'))).toBe(true);
    expect(all.some((t) => t.includes('Prepared Dec 7, 2026, 2:00 PM'))).toBe(true); // Manila time
    const [agents, lines] = tableHeaders(def);
    expect(agents!.slice(0, 4)).toEqual(['Agent code', 'Name', 'Paid as', 'Lines']);
    expect(all).toContain('Juana Example');
    expect(lines).toContain('Term');
    for (const h of [...agents!, ...lines!]) expect(h).not.toMatch(/day|grace/i);
    expect(all.some((t) => /grace/i.test(t))).toBe(false);
    expect(all).toContain('AGENT A');
    expect(all.some((t) => t.includes('Customer not in the Customer List'))).toBe(true);
    // The last thing in it: the lines to sign, each name under its own label, and no date lines.
    const sign = texts(def.content.at(-1));
    expect(sign).toEqual(expect.arrayContaining(['Prepared by:', 'Approved by:', 'Signature over printed name']));
    expect(sign.filter((t) => t === PREPARER)).toHaveLength(1);
    expect(sign.indexOf(PREPARER)).toBeGreaterThan(sign.indexOf('Prepared by:'));
    expect(sign.indexOf(PREPARER)).toBeLessThan(sign.indexOf('Approved by:'));
    expect(sign.indexOf(APPROVER)).toBeGreaterThan(sign.indexOf('Approved by:'));
    expect(sign.some((t) => /date/i.test(t))).toBe(false);
    // Centered: the pair between two equal spacers, each name centered on its line; and the heading centered.
    const cols = (def.content.at(-1) as { stack: { columns: { width?: unknown; stack?: { text?: string; alignment?: string }[] }[] }[] }).stack[0]!.columns;
    expect([cols[0]!.width, cols.at(-1)!.width]).toEqual(['*', '*']);
    for (const block of cols.slice(1, -1)) for (const t of block.stack!.filter((x) => x.text === PREPARER || x.text === APPROVER || x.text === 'Signature over printed name')) expect(t.alignment).toBe('center');
    const styles = (def as { styles: Record<string, { alignment?: string }> }).styles;
    expect([styles.title!.alignment, styles.sub!.alignment]).toEqual(['center', 'center']);
    // The summary figures (Total commission and the rest): a centered row of tiles, each centered.
    const row = def.content.find((c) => typeof c === 'object' && c !== null && 'columns' in c && JSON.stringify(c).includes('Total commission')) as {
      columns: { width?: unknown; stack?: { alignment?: string }[] }[];
    };
    expect([row.columns[0]!.width, row.columns.at(-1)!.width]).toEqual(['*', '*']);
    for (const t of row.columns.slice(1, -1)) expect(t.stack!.map((x) => x.alignment)).toEqual(['center', 'center']);
  });

  it('for one agent code lists only the lines that pay it', () => {
    const def = agentPdfDefinition(view, agent, { at, by: NAMES });
    const all = texts(def);
    expect(all).toContain('Commission · AGENT A · Juana Example');
    expect(all).toContain('ORX000000002');
    expect(all).not.toContain('ORX000000003'); // the held line
    const [lines] = tableHeaders(def);
    expect(lines).toEqual([
      'INVOICE REFERENCE',
      'CUSTOMER NAME',
      'SALES CHANNEL',
      'PRODUCT DESCRIPTION',
      'VOLUME',
      'SELLING PRICE',
      'TOTAL SALES',
      'VOLUME RATE',
      'VOLUME AMOUNT',
      'SRP PER LITER',
      'PRICE EXCESS',
      'PRICE COMMISSION RATE',
      'PRICE COMMISSION AMOUNT',
      'TOTAL P&V COMMISSIONS',
      'LESS TP COMMISSION',
      'TOTAL P&V COMMI',
      'NET P&V COMM RECEIVABLE',
      'TERMS',
    ]);
    expect(texts(def.content.at(-1))).toEqual(expect.arrayContaining(['Prepared by:', PREPARER, 'Approved by:', APPROVER]));
    // Without names, the lines are left to write on.
    const blank = texts(agentPdfDefinition(view, agent, { at }).content.at(-1));
    expect(blank).not.toContain(PREPARER);
    expect(blank).not.toContain(APPROVER);
  });

  it('renders as PDF files', async () => {
    for (const file of [await worksheetPdf(view, NAMES), await agentPdf(view, agent, NAMES), await agentPdf(view, agent)]) {
      expect(file.subarray(0, 5).toString('latin1')).toBe('%PDF-');
      expect(file.length).toBeGreaterThan(1000);
    }
  });
});
