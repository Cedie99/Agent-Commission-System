/**
 * The weekly payout of Account Specialists as Excel and PDF files (commission worksheet → Weekly (AS) → Download Excel /
 * Download PDF, and an Account Specialist's lines panel → Excel / PDF). Same helpers as the worksheet files
 * (worksheet-export.ts, worksheet-pdf.ts), in Finance's WEEKLY COMMISSION layout: one block per Account Specialist
 * with the lines collected (OR/CR date) in the week, and earlier collections when asked, to pay and already paid,
 * then the totals.
 * Like the worksheet files they leave out actual days (they reveal the confidential grace period), and end with
 * "Prepared by" and "Approved by" lines to sign, with the names from Settings (settings/file-signatures.ts). Lines on hold pay nothing: not listed.
 */
import { D, formatDecimal, formatPHP, sum, type WeekPeriod, type WeeklyFileAgent, type WeeklyFileRow } from '@ocs/shared';
import ExcelJS from 'exceljs';
import { dateFromIso } from '../common/convert';
import { GREY, pdfDocument, pdfTable, renderPdf, signatures, type PdfContent } from '../common/pdf';
import { ACCOUNTING, addSignatures, centerAcross, DATE, excelNumber } from '../common/xlsx';
import { amount, prepared, shortDate, tile, tiles } from './worksheet-pdf';
import { nameOf, withName, type FileFormat } from './worksheet-export';
import type { SignatureNames } from '../common/signature-names';

/** What a weekly file is made from. */
export interface WeeklyFile {
  week: WeekPeriod;
  /** The earliest collection date included (the week's Monday unless earlier collections were asked for). */
  collectedFrom: string;
  fileName: string;
  agents: WeeklyFileAgent[];
  /** Set for one Account Specialist's file. */
  code?: string;
  /** Agent code → the person's name (People, by code or alias), printed next to the code. */
  agentNames?: Record<string, string>;
}

/** 2026-11-16 to 2026-11-22 → "WEEKLY COMMISSION 2026-11-16 to 2026-11-22.xlsx"; with a code, "… - JKOS (AS).pdf". */
export const weeklyFileName = (week: WeekPeriod, format: FileFormat, code?: string) =>
  `WEEKLY COMMISSION ${week.start} to ${week.end}${code ? ` - ${code} (AS)` : ''}.${format}`;

const status = (r: WeeklyFileRow) => (r.payout.paid ? `Paid ${r.payout.paid.lockedAt.slice(0, 10)}` : 'To pay');
const comp = (r: WeeklyFileRow, c: 'VOLUME' | 'PRICE' | 'LESS_TP' | 'FLOOR') => r.payout.components[c] ?? null;
const totalOf = (rows: readonly WeeklyFileRow[], pick: (r: WeeklyFileRow) => string | null | undefined, dp = 2) =>
  sum(rows.map((r) => D(pick(r) ?? '0'))).toFixed(dp);
const grand = (f: WeeklyFile) => {
  const add = (k: 'toPay' | 'paid' | 'total') => sum(f.agents.map((a) => D(a[k]))).toFixed(2);
  return { toPay: add('toPay'), paid: add('paid'), total: add('total'), lines: f.agents.reduce((n, a) => n + a.rows.length, 0) };
};
const range = (f: WeeklyFile) =>
  f.collectedFrom < f.week.start ? `Collected ${f.week.label}, and earlier collections from ${f.collectedFrom}` : `Collected ${f.week.label} (OR/CR date, Monday to Sunday)`;

// ---------- Excel ----------
const FONT: Partial<ExcelJS.Font> = { name: 'Arial', size: 10 };
type XKind = 'text' | 'date' | 'money' | 'liters' | 'rate';
interface XColumn {
  header: string;
  width: number;
  kind: XKind;
  value: (r: WeeklyFileRow) => string | null;
  /** The block's Total row (blank if absent). */
  total?: (rows: readonly WeeklyFileRow[]) => string;
}
const X_COLUMNS: XColumn[] = [
  { header: 'INVOICE DATE', width: 12, kind: 'date', value: (r) => r.line.invoiceDate },
  { header: 'INVOICE', width: 15, kind: 'text', value: (r) => r.line.invoiceNo },
  { header: 'CUSTOMER NAME', width: 34, kind: 'text', value: (r) => r.line.customerName },
  { header: 'CLASS', width: 8, kind: 'text', value: (r) => r.line.channel },
  { header: 'PRODUCT DESCRIPTION', width: 34, kind: 'text', value: (r) => r.line.itemDescription },
  { header: 'OR NO.', width: 13, kind: 'text', value: (r) => r.line.orNo },
  { header: 'COLLECTED', width: 12, kind: 'date', value: (r) => r.line.collectionDate },
  { header: 'VOLUME (L)', width: 12, kind: 'liters', value: (r) => r.line.liters, total: (rows) => totalOf(rows, (r) => r.line.liters, 4) },
  { header: 'SELLING PRICE', width: 13, kind: 'money', value: (r) => r.line.sellingPricePerLiter },
  { header: 'TOTAL SALES', width: 14, kind: 'money', value: (r) => r.line.totalSales, total: (rows) => totalOf(rows, (r) => r.line.totalSales) },
  { header: 'VOLUME RATE', width: 11, kind: 'rate', value: (r) => r.line.as.volumeRate },
  { header: 'VOLUME COMMISSION', width: 14, kind: 'money', value: (r) => comp(r, 'VOLUME'), total: (rows) => totalOf(rows, (r) => comp(r, 'VOLUME')) },
  { header: 'SRP PER LITER', width: 12, kind: 'money', value: (r) => r.line.srpPerLiter },
  { header: 'OVER PRICE', width: 12, kind: 'money', value: (r) => r.line.as.priceExcess },
  { header: 'PRICE RATE', width: 11, kind: 'rate', value: (r) => r.line.as.priceRate },
  { header: 'PRICE COMMISSION', width: 14, kind: 'money', value: (r) => comp(r, 'PRICE'), total: (rows) => totalOf(rows, (r) => comp(r, 'PRICE')) },
  { header: 'LESS: TP COMMISSIONS', width: 14, kind: 'money', value: (r) => comp(r, 'LESS_TP'), total: (rows) => totalOf(rows, (r) => comp(r, 'LESS_TP')) },
  { header: 'FLOOR TOP-UP', width: 12, kind: 'money', value: (r) => comp(r, 'FLOOR'), total: (rows) => totalOf(rows, (r) => comp(r, 'FLOOR')) },
  { header: 'NET COMMISSION', width: 15, kind: 'money', value: (r) => r.payout.amount, total: (rows) => totalOf(rows, (r) => r.payout.amount) },
  { header: 'STATUS', width: 16, kind: 'text', value: status },
];
const X_FORMATS: Partial<Record<XKind, string>> = { date: DATE, money: ACCOUNTING, liters: '#,##0.00', rate: '0.00##' };
const xCell = (kind: XKind, v: string | null): ExcelJS.CellValue => {
  if (v === null || v === '') return null;
  if (kind === 'date') return dateFromIso(v);
  if (kind === 'text') return v;
  return excelNumber(v);
};

/** The week (or one Account Specialist's week) as an .xlsx: one sheet in Finance's WEEKLY COMMISSION layout. */
export async function weeklyWorkbook(f: WeeklyFile, names?: SignatureNames): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(f.code ? `${f.code} (AS)`.replace(/[\\/?*[\]:]/g, '-').slice(0, 31) : 'Weekly commission');
  ws.columns = X_COLUMNS.map((c) => ({ width: c.width }));
  const text = (value: string, font: Partial<ExcelJS.Font> = {}) => (ws.addRow([value]).getCell(1).font = { ...FONT, ...font });
  const values = (row: ExcelJS.Row, bold = false) => {
    row.font = { ...FONT, bold };
    X_COLUMNS.forEach((c, i) => {
      const fmt = X_FORMATS[c.kind];
      if (fmt) row.getCell(i + 1).numFmt = fmt;
    });
  };

  // The heading, centered over the table's columns.
  text(`WEEKLY COMMISSION FOR ${f.week.label.toUpperCase()}${f.code ? ` · ${withName(f.agentNames, f.code)}` : ''}`, { bold: true, size: 14 });
  text(range(f));
  text(`From ${f.fileName}. Prepared ${prepared(new Date())}: shares not paid yet can still change until they are locked.`, { color: { argb: 'FF666666' } });
  for (let r = 1; r <= 3; r++) centerAcross(ws, r, 1, X_COLUMNS.length);
  ws.addRow([]);

  for (const a of f.agents) {
    text(`ACCOUNT SPECIALIST: ${withName(f.agentNames, a.code)}`, { bold: true, size: 12 });
    const head = ws.addRow(X_COLUMNS.map((c) => c.header));
    head.eachCell((c) => {
      c.font = { ...FONT, bold: true };
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } };
      c.border = { bottom: { style: 'thin' } };
    });
    for (const r of a.rows) values(ws.addRow(X_COLUMNS.map((c) => xCell(c.kind, c.value(r)))));
    const t = X_COLUMNS.map((c, i) => (i === 0 ? 'Total' : c.total ? xCell(c.kind, c.total(a.rows)) : null));
    t[X_COLUMNS.length - 1] = `To pay ${formatDecimal(a.toPay, 2)}`;
    values(ws.addRow(t), true);
    ws.addRow([]);
  }

  const g = grand(f);
  const net = X_COLUMNS.findIndex((c) => c.header === 'NET COMMISSION');
  for (const [label, v] of [
    ['TO PAY', g.toPay],
    ['ALREADY PAID', g.paid],
    ['GRAND TOTAL', g.total],
  ] as const) {
    const row = ws.addRow([label]);
    row.getCell(net + 1).value = excelNumber(v);
    row.getCell(net + 1).numFmt = ACCOUNTING;
    row.font = { ...FONT, bold: true };
  }
  if (!f.agents.length) text('Nothing paid or to pay to Account Specialists for this week.');
  addSignatures(ws, FONT, names);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ---------- PDF ----------
const P_HEADERS = ['Invoice date', 'Invoice no.', 'Customer', 'Class', 'Product', 'Collected', 'Liters', 'Price / L', 'Total sales', 'Vol. rate', 'Volume', 'SRP / L', 'Over price', 'Price rate', 'Price', 'Less TP', 'Floor', 'Net', 'Status'];
const P_WIDTHS: (number | '*')[] = [34, 52, '*', 22, '*', 34, 38, 36, 46, 28, 42, 36, 34, 28, 42, 38, 34, 46, 44];
const P_NUMERIC = [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
const rate = (v: string | null) => (v === null ? '-' : formatDecimal(v, 4));

function agentBlock(a: WeeklyFileAgent, heading: boolean, names?: Record<string, string>): PdfContent[] {
  const rows = a.rows;
  return [
    ...(heading ? [{ text: `Account Specialist: ${withName(names, a.code)}`, style: 'h2' }] : [{ text: 'Lines', style: 'h2' }]),
    pdfTable({
      headers: P_HEADERS,
      widths: P_WIDTHS,
      numeric: P_NUMERIC,
      rows: rows.map((r) => [
        shortDate(r.line.invoiceDate),
        r.line.invoiceNo,
        r.line.customerName,
        r.line.channel ?? '',
        r.line.itemDescription,
        shortDate(r.line.collectionDate),
        formatDecimal(r.line.liters, 2),
        amount(r.line.sellingPricePerLiter),
        amount(r.line.totalSales),
        rate(r.line.as.volumeRate),
        amount(comp(r, 'VOLUME')),
        amount(r.line.srpPerLiter),
        amount(r.line.as.priceExcess),
        rate(r.line.as.priceRate),
        amount(comp(r, 'PRICE')),
        amount(comp(r, 'LESS_TP')),
        amount(comp(r, 'FLOOR')),
        amount(r.payout.amount),
        { text: status(r), color: r.payout.paid ? GREY : undefined },
      ]),
      total: [
        'Total',
        '',
        '',
        '',
        '',
        '',
        formatDecimal(totalOf(rows, (r) => r.line.liters, 4), 2),
        '',
        amount(totalOf(rows, (r) => r.line.totalSales)),
        '',
        amount(totalOf(rows, (r) => comp(r, 'VOLUME'))),
        '',
        '',
        '',
        amount(totalOf(rows, (r) => comp(r, 'PRICE'))),
        amount(totalOf(rows, (r) => comp(r, 'LESS_TP'))),
        amount(totalOf(rows, (r) => comp(r, 'FLOOR'))),
        amount(a.total),
        `To pay ${amount(a.toPay)}`,
      ],
    }),
  ];
}

/** The week, or one Account Specialist's week, as a pdfmake definition. */
export function weeklyPdfDefinition(f: WeeklyFile, { by, at = new Date() }: { by?: SignatureNames; at?: Date } = {}) {
  const g = grand(f);
  const one = f.code ? f.agents[0] : undefined;
  const content: PdfContent[] = [
    { text: f.code ? `Weekly commission · ${withName(f.agentNames, f.code)}` : 'Weekly commission · Account Specialists', style: 'title' },
    { text: `${f.week.label} · ${range(f)}`, style: 'sub' },
    {
      text: `Prepared ${prepared(at)}, from the deposit collection upload ${f.fileName}. Shares not paid yet can still change until they are locked. Lines on hold pay nothing and aren't listed.`,
      style: 'note',
    },
    tiles([
      tile('To pay', formatPHP(g.toPay), 110),
      tile('Already paid', formatPHP(g.paid), 110),
      tile('Total', formatPHP(g.total), 110),
      ...(f.code ? [] : [tile('Account Specialists', String(f.agents.length), 90)]),
      tile('Lines', g.lines.toLocaleString('en-US'), 60),
      { width: '*', text: '' },
    ]),
  ];
  if (!f.code && f.agents.length) {
    content.push(
      { text: 'By Account Specialist', style: 'h2' },
      pdfTable({
        headers: ['Account Specialist', 'Name', 'Lines', 'To pay', 'Already paid', 'Total'],
        widths: [90, '*', 50, 90, 90, 90],
        numeric: [2, 3, 4, 5],
        rows: f.agents.map((a) => [a.code, nameOf(f.agentNames, a.code) ?? '', String(a.rows.length), amount(a.toPay), amount(a.paid), amount(a.total)]),
        total: ['Total', '', String(g.lines), amount(g.toPay), amount(g.paid), amount(g.total)],
      }),
    );
  }
  if (one) content.push(...agentBlock(one, false));
  else f.agents.forEach((a, i) => content.push(...agentBlock(a, true, f.agentNames).map((c, j) => (i === 0 && j === 0 ? { ...(c as object), pageBreak: 'before' } : c))));
  if (!f.agents.length) content.push({ text: 'Nothing paid or to pay to Account Specialists for this week.', margin: [0, 10, 0, 0] });
  content.push(signatures(by));
  const title = `Weekly commission ${f.week.start} to ${f.week.end}${f.code ? ` ${f.code}` : ''}`;
  return pdfDocument({ title, footer: `Weekly commission · ${f.week.label}${f.code ? ` · ${withName(f.agentNames, f.code)} (AS)` : ''}`, content });
}

export const weeklyPdf = (f: WeeklyFile, names?: SignatureNames) => renderPdf(weeklyPdfDefinition(f, { by: names }));
