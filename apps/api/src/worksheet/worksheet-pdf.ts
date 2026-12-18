/**
 * The commission worksheet as PDFs, to print or send (Commission worksheet → Download PDF, and an agent code's lines
 * panel → PDF). A4 landscape, amounts in pesos.
 *  - The month: the totals by role, the totals by agent code, then every line with what each agent code is paid on it
 *    and why a line is on hold (fewer columns than the Excel file, so it fits the page).
 *  - One agent code: its total by commission type, then the lines that pay it and its share of each.
 * Like the Excel files, they leave out actual days (they reveal the confidential grace period); the term is there.
 * Both end with "Prepared by" and "Approved by" lines to sign, with the names from Settings (signatures in common/pdf.ts).
 */
import {
  COMMISSION_COMPONENTS,
  COMMISSION_TERM_LABELS,
  D,
  formatDecimal,
  formatPHP,
  PAYEE_ROLES_IN_WORKSHEET,
  ROLE_COMPONENTS,
  sum,
  type CommissionComponent,
  type FinanceColumn,
  type FinanceSheetRow,
  financeSheetColumns,
  financeSheetTotals,
  type WorksheetLine,
  type WorksheetView,
} from '@ocs/shared';
import { GREY, pdfDocument, pdfTable, renderPdf, signatures, type PdfCell, type PdfContent } from '../common/pdf';
import { extraName, monthTitle, nameOf, payeeLines, ROLE_LABELS, withName, type PayeeKey } from './worksheet-export';
import type { SignatureNames } from '../common/signature-names';

const SHORT: Record<CommissionComponent, string> = { VOLUME: 'Volume', PRICE: 'Price', LESS_TP: 'Less TP', FLOOR: 'Floor', SASI: 'SASI', AMSI: 'AMSI', TP: 'TP', SC: 'SC' };

/** 1,234.50; zero and blank as "-". */
export const amount = (v: string | null | undefined) => (v == null || D(v).isZero() ? '-' : formatDecimal(v, 2));
/** '2026-06-21' → '06-21-26' (Finance's date format). */
/** A cell of Finance's sheet: "-" for nothing, as Finance's. */
const finCell = (c: FinanceColumn, v: string | null): string =>
  c.kind === 'text' ? (v ?? '') : v === null ? '' : c.kind === 'pct' ? `${v}%` : c.kind === 'int' ? v : c.kind === 'rate' ? formatDecimal(v, 3) : c.kind === 'qty' ? formatDecimal(v, 2) : amount(v);

export const shortDate = (iso: string) => `${iso.slice(5, 7)}-${iso.slice(8, 10)}-${iso.slice(2, 4)}`;
/** Manila time, as Finance reads it, wherever the server runs. */
export const prepared = (at: Date) => new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' }).format(at);

/** A summary figure: its label over its value, both centered in the tile. */
export const tile = (label: string, value: string, width: number = 95) => ({
  width,
  stack: [
    { text: label, color: GREY, alignment: 'center' },
    { text: value, fontSize: 11, bold: true, alignment: 'center' },
  ],
});
/** The row of summary figures, centered on the page: the '*' columns on both sides share the room left. */
export const tiles = (items: PdfContent[]) => ({ columns: [{ width: '*', text: '' }, ...items, { width: '*', text: '' }], columnGap: 10, margin: [0, 10, 0, 0] });

/** The code paid on a line, the person's name under it when known, then the amount (blank when nobody is). */
function paid(code: string | null, payout: string, names?: Record<string, string>): PdfCell {
  if (!code) return '';
  const name = extraName(names, code);
  return { stack: [code, ...(name ? [{ text: name, color: GREY, fontSize: 6 }] : []), { text: amount(payout), alignment: 'right' }] };
}

/** Why a line pays nothing, and Finance's reason when it was resolved. */
function onHold(l: WorksheetLine): string {
  const parts = l.exceptions.map((e) => e.message);
  if (l.resolution) parts.push(`Resolved: ${l.resolution.reason}`);
  return parts.join('\n');
}

/** The names on Prepared by / Approved by (settings/file-signatures.ts), and when the file was made. */
export interface Prepared {
  by?: SignatureNames;
  at?: Date;
}

/** The month: Commission worksheet → Download PDF. */
export function worksheetPdfDefinition(v: WorksheetView, { by, at = new Date() }: Prepared = {}) {
  const month = monthTitle(v.month ?? '');
  const s = v.summary;
  const content: PdfContent[] = [
    { text: 'Commission worksheet', style: 'title' },
    { text: `${month} · from the deposit collection upload ${v.batch?.fileName ?? ''}`, style: 'sub' },
    {
      text: `Prepared ${prepared(at)}. The worksheet is computed from the data when it's read: changes made after this time aren't in this file. Lines on hold pay nothing until the data is fixed.`,
      style: 'note',
    },
    tiles([
      tile('Total commission', formatPHP(s.total), 90),
      ...PAYEE_ROLES_IN_WORKSHEET.map((r) => tile(ROLE_LABELS[r], formatPHP(s.byRole[r]))),
      tile('Lines', s.lines.toLocaleString('en-US'), 50),
      tile('On hold', `${s.exceptionLines.toLocaleString('en-US')}${s.resolvedLines ? ` · ${s.resolvedLines} resolved` : ''}`, 70),
    ]),
    { text: `By agent code (${s.payees.length})`, style: 'h2' },
    pdfTable({
      headers: ['Agent code', 'Name', 'Paid as', 'Lines', ...COMMISSION_COMPONENTS.map((c) => SHORT[c]), 'Total'],
      widths: [70, 90, 90, 30, ...COMMISSION_COMPONENTS.map(() => '*' as const), 62],
      numeric: [3, ...COMMISSION_COMPONENTS.map((_, i) => i + 4), COMMISSION_COMPONENTS.length + 4],
      rows: s.payees.map((p) => [p.code, nameOf(v.agentNames, p.code) ?? '', `${p.role} · ${ROLE_LABELS[p.role]}`, String(p.lines), ...COMMISSION_COMPONENTS.map((c) => amount(p.components[c])), amount(p.amount)]),
      total: ['Total', '', '', '', ...COMMISSION_COMPONENTS.map((c) => amount(s.byComponent[c])), amount(s.total)],
    }),
    { text: `Lines (${s.lines.toLocaleString('en-US')})`, style: 'h2', pageBreak: 'before' },
    pdfTable({
      headers: ['Collected', 'Invoice no.', 'Customer', 'Item', 'Liters', 'Total sales', 'Term', 'AS', 'SS', 'SM', 'TP', 'SC', 'Commission', 'On hold (pays nothing)'],
      widths: [32, 50, '*', 34, 38, 46, 30, 48, 48, 48, 48, 48, 46, '*'],
      numeric: [4, 5, 12],
      rows: v.lines.map((l) => [
        shortDate(l.collectionDate),
        l.invoiceNo,
        l.customerName,
        l.itemNumber,
        formatDecimal(l.liters, 2),
        formatDecimal(l.totalSales, 2),
        COMMISSION_TERM_LABELS[l.term],
        paid(l.asCode, l.as.payout, v.agentNames),
        paid(l.ssCode, l.ss.payout, v.agentNames),
        paid(l.smCode, l.sm.payout, v.agentNames),
        paid(l.tp.code, l.tp.payout, v.agentNames),
        paid(l.sc.code, l.sc.payout, v.agentNames),
        amount(l.total),
        { text: onHold(l), color: l.resolution ? GREY : '#B45309' },
      ]),
      total: ['Total', '', '', '', '', '', '', amount(s.byRole.AS), amount(s.byRole.SS), amount(s.byRole.SM), amount(s.byRole.TP), amount(s.byRole.SC), amount(s.total), ''],
    }),
    signatures(by),
  ];
  return pdfDocument({ title: `Commission worksheet ${month}`, footer: `Commission worksheet · ${month}`, content });
}

/** One agent code: its lines panel → PDF. */
export function agentPdfDefinition(v: WorksheetView, p: PayeeKey, { by, at = new Date() }: Prepared = {}) {
  const month = monthTitle(v.month ?? '');
  const lines = payeeLines(v, p);
  const comps = ROLE_COMPONENTS[p.role];
  const compTotal = (c: CommissionComponent) => sum(lines.map((l) => D(l.payout.components[c] ?? '0'))).toFixed(2);
  const total = sum(lines.map((l) => D(l.payout.amount))).toFixed(2);
  const finRows: FinanceSheetRow[] = lines.map(({ line, payout }) => ({ line, amount: payout.amount, components: payout.components }));
  const fin = financeSheetColumns(p.role, finRows, { confidential: false });
  const finTotals = financeSheetTotals(fin, finRows);
  const content: PdfContent[] = [
    { text: `Commission · ${withName(v.agentNames, p.code)}`, style: 'title' },
    { text: `${ROLE_LABELS[p.role]} (${p.role}) · ${month}`, style: 'sub' },
    {
      text: `Prepared ${prepared(at)}, from the deposit collection upload ${v.batch?.fileName ?? ''}. Only lines that pay this agent code are listed.`,
      style: 'note',
    },
    tiles([
      tile('Total commission', formatPHP(total), 110),
      tile('Lines', lines.length.toLocaleString('en-US'), 60),
      ...(comps.length > 1 ? comps.map((c) => tile(SHORT[c], formatPHP(compTotal(c)), 90)) : []),
      { width: '*', text: '' },
    ]),
    { text: 'Lines', style: 'h2' },
    // Finance's per-agent sheet (financeSheetColumns), then the term in place of COLLECTION PERIOD (actual days stay out).
    { ...(pdfTable({
      headers: [...fin.map((c) => c.title), 'TERMS'],
      widths: [...fin.map((c) => (c.key === 'customer' || c.key === 'product' ? '*' : c.key === 'invoice' ? 50 : c.key === 'channel' ? 22 : 34)), 30],
      numeric: fin.flatMap((c, i) => (c.kind === 'text' ? [] : [i])),
      rows: finRows.map((r) => [...fin.map((c) => finCell(c, c.value(r))), COMMISSION_TERM_LABELS[r.line.term]]),
      total: [...fin.map((c, i) => (i === 0 ? 'TOTAL' : finCell(c, finTotals[c.key] ?? null))), ''],
    }) as Record<string, unknown>), fontSize: 6 },
    signatures(by),
  ];
  return pdfDocument({ title: `Commission ${p.code} ${month}`, footer: `${withName(v.agentNames, p.code)} (${p.role}) · ${month}`, content });
}

export const worksheetPdf = (v: WorksheetView, names?: SignatureNames) => renderPdf(worksheetPdfDefinition(v, { by: names }));
export const agentPdf = (v: WorksheetView, p: PayeeKey, names?: SignatureNames) => renderPdf(agentPdfDefinition(v, p, { by: names }));
