/**
 * The commission worksheet as an Excel file (Commission worksheet → Download Excel): the upload and month shown on the
 * page, in two sheets, like the page's two tabs.
 *  - "By agent code": each agent code's total by commission type, largest first, then the month's total.
 *  - "Lines": every line with what each agent code is paid on it, and why a line is on hold.
 * One agent code's file (its lines panel → Excel) has one sheet: the lines that pay it, its share of each, and its total.
 * Values are written, not formulas. Actual days are left out on purpose: they reveal the confidential grace period, and
 * a file is easily passed on. The term is there. The PDFs (worksheet-pdf.ts) hold the same, in fewer columns.
 * Agent codes carry the person's name (People, by code or alias: `agentNames` of the view) where one matches.
 * Every sheet ends with "Prepared by" and "Approved by" lines to sign (addSignatures), like the end of each PDF.
 */
import {
  agentCode,
  COMMISSION_COMPONENT_LABELS,
  COMMISSION_COMPONENTS,
  COMMISSION_TERM_LABELS,
  D,
  reportSheetName,
  ROLE_COMPONENTS,
  salesStructureLabel,
  sum,
  type ComponentAmounts,
  type WorksheetLine,
  type WorksheetPayeeRole,
  type WorksheetPayout,
  type WorksheetView,
} from '@ocs/shared';
import ExcelJS from 'exceljs';
import { dateFromIso } from '../common/convert';
import { ACCOUNTING, addSignatures, centerAcross, DATE, excelNumber } from '../common/xlsx';
import type { SignatureNames } from '../common/signature-names';

const FONT: Partial<ExcelJS.Font> = { name: 'Arial', size: 10 };
const LITERS = '#,##0.00';
export const ROLE_LABELS: Record<WorksheetPayeeRole, string> = {
  AS: 'Account Specialist',
  SS: 'Sales Specialist',
  SM: 'Sales Manager',
  TP: 'Third party (TP)',
  SC: 'Special commission',
};

export const AGENTS_SHEET = 'By agent code';
export const LINES_SHEET = 'Lines';

export type FileFormat = 'xlsx' | 'pdf';
/** One agent code, as one role (a code paid as AS and as SS has two totals). */
export interface PayeeKey {
  role: WorksheetPayeeRole;
  code: string;
}

/** '2026-06' → "COMMISSION WORKSHEET JUNE 2026.xlsx". */
export const worksheetFileName = (month: string, format: FileFormat = 'xlsx') => `COMMISSION WORKSHEET ${reportSheetName(month)}.${format}`;
/** '2026-06', AGENT A as AS → "COMMISSION JUNE 2026 - AGENT A (AS).xlsx". */
export const agentFileName = (month: string, p: PayeeKey, format: FileFormat) => `COMMISSION ${reportSheetName(month)} - ${p.code} (${p.role}).${format}`;
/** The person's name for an agent code (People, by code or alias), or null. */
export const nameOf = (names: Record<string, string> | undefined, code: string | null | undefined): string | null => (code && names?.[agentCode(code)]) || null;
/** "CODE · Name", or the code when it names nobody or already is the name ("JUAN DELA CRUZ"). */
export const withName = (names: Record<string, string> | undefined, code: string) => {
  const n = extraName(names, code);
  return n ? `${code} · ${n}` : code;
};
/** The name, unless it only repeats the code. */
export const extraName = (names: Record<string, string> | undefined, code: string | null | undefined): string | null => {
  const n = nameOf(names, code);
  return n && agentCode(n) !== agentCode(code) ? n : null;
};

/** '2026-06' → "June 2026". */
export const monthTitle = (month: string) => reportSheetName(month).toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());

/** The lines that pay one agent code, with its share of each (lines on hold pay nobody, so they aren't here). */
export function payeeLines(v: WorksheetView, p: PayeeKey): { line: WorksheetLine; payout: WorksheetPayout }[] {
  return v.lines.flatMap((line) => {
    const payout = line.payouts.find((x) => x.role === p.role && x.code === p.code);
    return payout ? [{ line, payout }] : [];
  });
}

type Kind = 'text' | 'date' | 'money' | 'liters' | 'count';
interface Column<T> {
  header: string;
  width: number;
  kind: Kind;
  value: (row: T) => string | number | null;
}

/** Money and liters arrive as decimal strings; blank stays blank. */
const cell = (kind: Kind, v: string | number | null): ExcelJS.CellValue => {
  if (v === null || v === '') return null;
  // A date column can hold a label (the "Total" row).
  if (kind === 'date') return /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? dateFromIso(String(v)) : v;
  if (kind === 'money' || kind === 'liters') return excelNumber(String(v));
  return v;
};
const FORMATS: Partial<Record<Kind, string>> = { date: DATE, money: ACCOUNTING, liters: LITERS };

/** A sheet: optional title lines (bold, the first larger, centered over the table), then the table with its header frozen and filtered. */
function addSheet<T>(wb: ExcelJS.Workbook, name: string, columns: Column<T>[], rows: readonly T[], title: readonly string[] = []): ExcelJS.Worksheet {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: title.length + 1 }] });
  ws.columns = columns.map((c) => ({ width: c.width }));
  title.forEach((t, i) => {
    const row = ws.addRow([t]);
    row.getCell(1).font = { ...FONT, bold: true, size: i === 0 ? 13 : 11 };
    centerAcross(ws, row.number, 1, columns.length);
  });
  const header = ws.addRow(columns.map((c) => c.header));
  header.eachCell((c) => {
    c.font = { ...FONT, bold: true };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } };
  });
  ws.autoFilter = { from: { row: title.length + 1, column: 1 }, to: { row: title.length + 1, column: columns.length } };
  for (const r of rows) {
    const row = ws.addRow(columns.map((c) => cell(c.kind, c.value(r))));
    row.font = FONT;
    columns.forEach((c, i) => {
      const fmt = FORMATS[c.kind];
      if (fmt) row.getCell(i + 1).numFmt = fmt;
    });
  }
  return ws;
}

const structureOf = (l: WorksheetLine) => (l.commissionType === 'SPECIAL' ? 'SPECIAL' : l.structure ? salesStructureLabel(l.structure) : null);
const pricingOf = (l: WorksheetLine) => (l.pricing === null ? null : l.pricing === 'STANDARD' ? 'Standard' : 'Non-standard');

const lineColumns = (names: Record<string, string> | undefined): Column<WorksheetLine>[] => [
  { header: 'Collected', width: 11, kind: 'date', value: (l) => l.collectionDate },
  { header: 'OR no.', width: 14, kind: 'text', value: (l) => l.orNo },
  { header: 'Invoice date', width: 11, kind: 'date', value: (l) => l.invoiceDate },
  { header: 'Invoice no.', width: 15, kind: 'text', value: (l) => l.invoiceNo },
  { header: 'Customer', width: 40, kind: 'text', value: (l) => l.customerName },
  { header: 'Item', width: 12, kind: 'text', value: (l) => l.itemNumber },
  { header: 'Description', width: 40, kind: 'text', value: (l) => l.itemDescription },
  { header: 'Liters', width: 11, kind: 'liters', value: (l) => l.liters },
  { header: 'Amount', width: 14, kind: 'money', value: (l) => l.amount },
  { header: 'Less credit memo', width: 14, kind: 'money', value: (l) => l.cmDeduction },
  { header: 'Total sales', width: 14, kind: 'money', value: (l) => l.totalSales },
  { header: 'Term', width: 11, kind: 'text', value: (l) => COMMISSION_TERM_LABELS[l.term] },
  { header: 'Channel', width: 8, kind: 'text', value: (l) => l.channel },
  { header: 'Structure', width: 16, kind: 'text', value: structureOf },
  { header: 'Pricing', width: 12, kind: 'text', value: pricingOf },
  { header: 'AS', width: 12, kind: 'text', value: (l) => l.asCode },
  { header: 'AS name', width: 22, kind: 'text', value: (l) => nameOf(names, l.asCode) },
  { header: 'AS commission', width: 14, kind: 'money', value: (l) => l.as.payout },
  { header: 'SS', width: 12, kind: 'text', value: (l) => l.ssCode },
  { header: 'SS name', width: 22, kind: 'text', value: (l) => nameOf(names, l.ssCode) },
  { header: 'SS commission', width: 14, kind: 'money', value: (l) => l.ss.payout },
  { header: 'SM', width: 12, kind: 'text', value: (l) => l.smCode },
  { header: 'SM name', width: 22, kind: 'text', value: (l) => nameOf(names, l.smCode) },
  { header: 'SM commission', width: 14, kind: 'money', value: (l) => l.sm.payout },
  { header: 'TPF no.', width: 12, kind: 'text', value: (l) => l.tpfNo },
  { header: 'TP', width: 12, kind: 'text', value: (l) => l.tp.code },
  { header: 'TP name', width: 22, kind: 'text', value: (l) => nameOf(names, l.tp.code) },
  { header: 'TP commission', width: 14, kind: 'money', value: (l) => l.tp.payout },
  { header: 'SC code', width: 12, kind: 'text', value: (l) => l.scCode },
  { header: 'SC paid to', width: 12, kind: 'text', value: (l) => l.sc.code },
  { header: 'SC name', width: 22, kind: 'text', value: (l) => nameOf(names, l.sc.code) },
  { header: 'SC commission', width: 14, kind: 'money', value: (l) => l.sc.payout },
  { header: 'Total commission', width: 15, kind: 'money', value: (l) => l.total },
  { header: 'On hold (pays nothing)', width: 50, kind: 'text', value: (l) => l.exceptions.map((e) => e.message).join('; ') || null },
  { header: 'Resolved, with reason', width: 40, kind: 'text', value: (l) => l.resolution?.reason ?? null },
];

/** Builds the .xlsx for a computed worksheet month. `names`: printed on Prepared by / Approved by (settings/file-signatures.ts). */
export async function worksheetWorkbook(v: WorksheetView, names?: SignatureNames): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  type AgentRow = { code: string; paidAs: string; lines: number | null; components: Partial<Record<string, string>>; amount: string; total?: true };
  const agentRows: AgentRow[] = [
    ...v.summary.payees.map((p) => ({ code: p.code, paidAs: `${p.role} · ${ROLE_LABELS[p.role]}`, lines: p.lines, components: p.components, amount: p.amount })),
    { code: 'Total', paidAs: '', lines: null, components: v.summary.byComponent, amount: v.summary.total, total: true },
  ];
  const agents = addSheet<AgentRow>(
    wb,
    AGENTS_SHEET,
    [
      { header: 'Agent code', width: 16, kind: 'text', value: (r) => r.code },
      { header: 'Name', width: 26, kind: 'text', value: (r) => (r.total ? null : nameOf(v.agentNames, r.code)) },
      { header: 'Paid as', width: 26, kind: 'text', value: (r) => r.paidAs || null },
      { header: 'Lines', width: 8, kind: 'count', value: (r) => r.lines },
      ...COMMISSION_COMPONENTS.map((c): Column<AgentRow> => ({ header: COMMISSION_COMPONENT_LABELS[c], width: 15, kind: 'money', value: (r) => r.components[c] ?? null })),
      { header: 'Total', width: 16, kind: 'money', value: (r) => r.amount },
    ],
    agentRows,
  );
  agents.lastRow!.font = { ...FONT, bold: true };
  addSignatures(agents, FONT, names);

  addSignatures(addSheet(wb, LINES_SHEET, lineColumns(v.agentNames), v.lines), FONT, names);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** Excel refuses \ / ? * [ ] : and ' at the ends in a sheet name, and more than 31 characters. */
const sheetName = (name: string) => name.replace(/[\\/?*[\]:]/g, '-').replace(/^'+|'+$/g, '').slice(0, 31);

/** One agent code's lines and total for the month (its lines panel → Excel). */
export async function agentWorkbook(v: WorksheetView, p: PayeeKey, names?: SignatureNames): Promise<Buffer> {
  type Row = { line: WorksheetLine | null; liters: string; totalSales: string; components: ComponentAmounts; amount: string };
  const lines = payeeLines(v, p);
  const rows: Row[] = [
    ...lines.map(({ line, payout }) => ({ line, liters: line.liters, totalSales: line.totalSales, components: payout.components, amount: payout.amount })),
    {
      line: null,
      liters: sum(lines.map((l) => D(l.line.liters))).toFixed(),
      totalSales: sum(lines.map((l) => D(l.line.totalSales))).toFixed(2),
      components: Object.fromEntries(ROLE_COMPONENTS[p.role].map((c) => [c, sum(lines.map((l) => D(l.payout.components[c] ?? '0'))).toFixed(2)])),
      amount: sum(lines.map((l) => D(l.payout.amount))).toFixed(2),
    },
  ];
  const wb = new ExcelJS.Workbook();
  const ws = addSheet<Row>(
    wb,
    sheetName(`${p.code} (${p.role})`),
    [
      { header: 'Collected', width: 11, kind: 'date', value: (r) => r.line?.collectionDate ?? 'Total' },
      { header: 'OR no.', width: 14, kind: 'text', value: (r) => r.line?.orNo ?? null },
      { header: 'Invoice date', width: 11, kind: 'date', value: (r) => r.line?.invoiceDate ?? null },
      { header: 'Invoice no.', width: 15, kind: 'text', value: (r) => r.line?.invoiceNo ?? null },
      { header: 'Customer', width: 40, kind: 'text', value: (r) => r.line?.customerName ?? null },
      { header: 'Item', width: 12, kind: 'text', value: (r) => r.line?.itemNumber ?? null },
      { header: 'Description', width: 40, kind: 'text', value: (r) => r.line?.itemDescription ?? null },
      { header: 'Liters', width: 11, kind: 'liters', value: (r) => r.liters },
      { header: 'Total sales', width: 14, kind: 'money', value: (r) => r.totalSales },
      { header: 'Term', width: 11, kind: 'text', value: (r) => (r.line ? COMMISSION_TERM_LABELS[r.line.term] : null) },
      { header: 'Channel', width: 8, kind: 'text', value: (r) => r.line?.channel ?? null },
      ...ROLE_COMPONENTS[p.role].map((c): Column<Row> => ({ header: COMMISSION_COMPONENT_LABELS[c], width: 15, kind: 'money', value: (r) => r.components[c] ?? null })),
      { header: 'Commission', width: 15, kind: 'money', value: (r) => r.amount },
    ],
    rows,
    [`COMMISSION ${reportSheetName(v.month ?? '')}`, `${withName(v.agentNames, p.code)} · ${ROLE_LABELS[p.role]} (${p.role})`],
  );
  ws.lastRow!.font = { ...FONT, bold: true };
  addSignatures(ws, FONT, names);
  return Buffer.from(await wb.xlsx.writeBuffer());
}
