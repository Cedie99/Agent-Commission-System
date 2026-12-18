/**
 * Finance's per-agent commission sheet, column for column (e.g. SS JOYZ's September 2026 sheet: INVOICE REFERENCE …
 * TOTAL OVERRIDE COMMI, COLLECTION PERIOD), so the worksheet's agent panel and its Excel / PDF files read like
 * Finance's own. Pure: titles, values and totals; the screen and the files format them.
 *
 * COLLECTION PERIOD is the line's actual days, which reveal the grace period: `confidential`, left out of files.
 */
import { D } from './money';
import type { WorksheetLine, WorksheetPayeeRole } from './commission-worksheet';
import type { ComponentAmounts } from './commission-worksheet';

export type FinanceColumnKind = 'text' | 'qty' | 'money' | 'rate' | 'pct' | 'int';

/** One line of an agent: the line and what this agent code is paid on it. */
export interface FinanceSheetRow {
  line: WorksheetLine;
  amount: string;
  components: Partial<ComponentAmounts>;
}

export interface FinanceColumn {
  key: string;
  title: string;
  kind: FinanceColumnKind;
  /** A decimal string, text, or null (blank, as Finance's "-"). */
  value: (r: FinanceSheetRow) => string | null;
  /** Summed in the totals row. */
  total?: boolean;
  /** Reveals the grace period: on screen for Finance and Admin only, never in a file. */
  confidential?: boolean;
}

const pctOf = (rate: string | null | undefined) => (rate ? D(rate).times(100).toFixed() : null);

/** The columns every role's sheet starts with: the sale and its P&V computation (the AS's columns). */
const SALE: FinanceColumn[] = [
  { key: 'invoice', title: 'INVOICE REFERENCE', kind: 'text', value: (r) => r.line.invoiceNo },
  { key: 'customer', title: 'CUSTOMER NAME', kind: 'text', value: (r) => r.line.customerName },
  { key: 'channel', title: 'SALES CHANNEL', kind: 'text', value: (r) => r.line.channel },
  { key: 'product', title: 'PRODUCT DESCRIPTION', kind: 'text', value: (r) => r.line.itemDescription },
  { key: 'volume', title: 'VOLUME', kind: 'qty', value: (r) => r.line.liters, total: true },
  { key: 'selling', title: 'SELLING PRICE', kind: 'money', value: (r) => r.line.sellingPricePerLiter },
  { key: 'sales', title: 'TOTAL SALES', kind: 'money', value: (r) => r.line.totalSales, total: true },
  { key: 'volRate', title: 'VOLUME RATE', kind: 'rate', value: (r) => r.line.as.volumeRate },
  { key: 'volAmount', title: 'VOLUME AMOUNT', kind: 'money', value: (r) => r.line.as.volumeAmount, total: true },
  { key: 'srp', title: 'SRP PER LITER', kind: 'money', value: (r) => r.line.srpPerLiter },
  { key: 'excess', title: 'PRICE EXCESS', kind: 'money', value: (r) => (r.line.as.priceExcess && D(r.line.as.priceExcess).gt(0) ? r.line.as.priceExcess : null) },
  { key: 'priceRate', title: 'PRICE COMMISSION RATE', kind: 'pct', value: (r) => pctOf(r.line.as.priceRate) },
  { key: 'priceAmount', title: 'PRICE COMMISSION AMOUNT', kind: 'money', value: (r) => r.line.as.priceAmount, total: true },
  { key: 'pv', title: 'TOTAL P&V COMMISSIONS', kind: 'money', value: (r) => r.line.as.total, total: true },
  { key: 'lessTp', title: 'LESS TP COMMISSION', kind: 'money', value: (r) => r.line.as.lessTp, total: true },
  { key: 'pvNet', title: 'TOTAL P&V COMMI', kind: 'money', value: (r) => r.line.as.net, total: true },
];

const PERIOD: FinanceColumn = { key: 'period', title: 'COLLECTION PERIOD', kind: 'int', value: (r) => String(r.line.actualDays), confidential: true };

/** What the agent code is paid on each line, by role, in Finance's words. */
function paidColumns(role: WorksheetPayeeRole, amsiPct: string | null): FinanceColumn[] {
  const part = (c: keyof ComponentAmounts) => (r: FinanceSheetRow) => r.components[c] ?? null;
  switch (role) {
    case 'AS':
      return [{ key: 'paid', title: 'NET P&V COMM RECEIVABLE', kind: 'money', value: (r) => r.amount, total: true }];
    case 'SS':
      return [
        { key: 'amsi', title: `AMSI AMOUNT${amsiPct ? ` (${amsiPct}%)` : ''}`, kind: 'money', value: part('AMSI'), total: true },
        { key: 'sasi', title: 'SASI AMOUNT', kind: 'money', value: part('SASI'), total: true },
        { key: 'paid', title: 'TOTAL OVERRIDE COMMI', kind: 'money', value: (r) => r.amount, total: true },
      ];
    case 'SM':
      return [
        { key: 'amsi', title: `AMSI AMOUNT${amsiPct ? ` (${amsiPct}%)` : ''}`, kind: 'money', value: part('AMSI'), total: true },
        { key: 'paid', title: 'TOTAL OVERRIDE COMMI', kind: 'money', value: (r) => r.amount, total: true },
      ];
    case 'TP':
      return [
        { key: 'tpf', title: 'TPF NO.', kind: 'text', value: (r) => r.line.tpfNo },
        { key: 'tpRate', title: 'TP RATE PER LITER', kind: 'money', value: (r) => r.line.tp.perLiter },
        { key: 'paid', title: 'TP COMMISSION', kind: 'money', value: (r) => r.amount, total: true },
      ];
    case 'SC':
      return [
        { key: 'sc', title: 'SC CODE', kind: 'text', value: (r) => r.line.scCode },
        { key: 'scRate', title: 'SC RATE PER LITER', kind: 'money', value: (r) => r.line.sc.perLiter },
        { key: 'paid', title: 'SPECIAL COMMISSION', kind: 'money', value: (r) => r.amount, total: true },
      ];
  }
}

/**
 * The columns of an agent code's sheet for a role. The AMSI title carries the rate ("AMSI AMOUNT (50%)") when every
 * line has the same one.
 */
export function financeSheetColumns(role: WorksheetPayeeRole, rows: readonly FinanceSheetRow[], opts: { confidential: boolean }): FinanceColumn[] {
  const rates = new Set(rows.map((r) => (role === 'SM' ? r.line.sm.amsiRate : r.line.ss.amsiRate)).filter((x) => x && D(x).gt(0)));
  const amsiPct = rates.size === 1 ? pctOf([...rates][0]) : null;
  return [...SALE, ...paidColumns(role, amsiPct), ...(opts.confidential ? [PERIOD] : [])];
}

/** The totals row: each `total` column summed (2 dp; volume as is), others null. */
export function financeSheetTotals(columns: readonly FinanceColumn[], rows: readonly FinanceSheetRow[]): Record<string, string | null> {
  return Object.fromEntries(
    columns.map((c) => {
      if (!c.total) return [c.key, null];
      const sum = rows.reduce((t, r) => {
        const v = c.value(r);
        return v ? t.plus(D(v)) : t;
      }, D('0'));
      return [c.key, c.kind === 'qty' ? sum.toFixed() : sum.toFixed(2)];
    }),
  );
}
