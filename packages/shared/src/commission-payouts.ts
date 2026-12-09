/**
 * The payout register: what Finance has paid, agent by agent, so no share of an invoice line is paid twice
 * (docs/commission-rules.md, "Paying out: the payout register").
 *
 *  - Finance locks **agents** for payment from a month of the commission worksheet: one, several or all of them, as
 *    a payout batch. Each of their unpaid shares is saved (role, agent code, amount and its commission types). A month
 *    can have many batches: agents paid on different dates, and shares that become payable later.
 *  - Each share is keyed by the **invoice line** (`invoiceLineKey`, the same in every upload) and its role, and the
 *    database refuses a second share with the same key: an invoice line's AS, SS, SM, TP or SC share is paid once,
 *    whichever upload, month or batch it turns up in again.
 *  - On the worksheet (`applyPayoutRegister`): a share paid from this month shows the amount paid, marked paid; a
 *    share paid from another month isn't paid again here. If the amount computed now differs from what was paid, the
 *    difference isn't paid (open question 63).
 *
 * Pure: no IO. The API reads the register and passes it in.
 */
import { z } from 'zod';
import { D, sum } from './money';
import { nameKey } from './master-data';
import { PAYEE_ROLES_IN_WORKSHEET, summarizeWorksheet, type ComponentAmounts, type WorksheetLine, type WorksheetPayeeRole, type WorksheetPayout } from './commission-worksheet';

/**
 * One invoice line, the same in every upload: customer, invoice, invoice date, item, quantity and amount as ERIC6
 * exports them (an upload keeps each invoice line once, see selectReportLines in collection-report.ts).
 */
export function invoiceLineKey(l: { customerName: string; invoiceNo: string; invoiceDate: string; itemNumber: string; quantity: string; amount: string }): string {
  return [nameKey(l.customerName), l.invoiceNo.trim().toUpperCase(), l.invoiceDate, l.itemNumber.trim().toUpperCase(), D(l.quantity).toFixed(4), D(l.amount).toFixed(4)].join('|');
}

/** The batch that paid a share. */
export interface PaidBy {
  payoutId: string;
  /** The month the batch was locked from ('YYYY-MM'). */
  month: string;
  lockedAt: string;
}

/** A payee's share of an invoice line, as the register saved it. */
export interface PaidShare extends PaidBy {
  role: WorksheetPayeeRole;
  code: string;
  /** Decimal string, 2 dp. */
  amount: string;
  components: ComponentAmounts;
}

/** A paid share as a worksheet line shows it, with what the worksheet computes for that role now. */
export interface PaidShareView extends PaidShare {
  /** Paid from the month the worksheet shows (else from another month, and not paid again here). */
  here: boolean;
  /** 2 dp, '0.00' if nothing; differs from `amount` when the data changed since it was paid. */
  computedNow: string;
  /** Agent code computed now (null if none); differs from `code` when the customer's agents changed. */
  codeNow: string | null;
}

export interface WorksheetLineRegister {
  /** Every share of this invoice line already paid, by any batch. */
  paid: PaidShareView[];
  /**
   * Shares paid on a line with the same invoice no., item and role but different details (ERIC6 may have changed the
   * line between uploads), whose line isn't in this upload any more. Each such role is held until Finance confirms.
   */
  possiblyPaid: PaidShareView[];
  /** Finance confirmed it isn't the same line: the held roles are paid. */
  possiblyPaidCleared: boolean;
}

/** The line with `payouts`, `total` and each role's payout set to `payouts`. */
function withPayouts(line: WorksheetLine, payouts: WorksheetPayout[]): WorksheetLine {
  const byRole = (role: WorksheetPayeeRole) => payouts.find((p) => p.role === role)?.amount ?? '0.00';
  return {
    ...line,
    as: { ...line.as, payout: byRole('AS') },
    ss: { ...line.ss, payout: byRole('SS') },
    sm: { ...line.sm, payout: byRole('SM') },
    tp: { ...line.tp, payout: byRole('TP') },
    sc: { ...line.sc, payout: byRole('SC') },
    payouts,
    total: sum(payouts.map((p) => D(p.amount))).toFixed(2),
  };
}

/**
 * Applies the payout register to a computed worksheet line of `month`.
 *  - A share paid from this month: the payout is what was paid (marked `paid`), whatever is computed now; it stays
 *    even if the line is now on hold.
 *  - A share paid from another month: no payout here.
 *  - Every other share: as computed (nothing if the line is on hold).
 *
 *  - A share "possibly paid before" (`possiblyPaid`): held, unless Finance cleared the line.
 *
 * @param paid every share of this invoice line in the register.
 * @param possiblyPaid shares paid on another line with the same invoice no., item and role, no longer in the upload.
 */
export function applyPayoutRegister(line: WorksheetLine, paid: readonly PaidShare[], month: string, possiblyPaid: readonly PaidShare[] = []): WorksheetLine {
  const computed = (role: WorksheetPayeeRole) => line.payouts.find((p) => p.role === role);
  const view = (s: PaidShare): PaidShareView => ({ ...s, here: s.month === month, computedNow: computed(s.role)?.amount ?? '0.00', codeNow: computed(s.role)?.code ?? null });
  const views = paid.map(view);
  const paidRoles = new Set(paid.map((s) => s.role));
  const cleared = !!line.paidBeforeCleared;
  const maybe = possiblyPaid.filter((s) => !paidRoles.has(s.role)).map(view);
  const heldRoles = new Set(cleared ? [] : maybe.map((s) => s.role));
  const payouts: WorksheetPayout[] = PAYEE_ROLES_IN_WORKSHEET.flatMap((role): WorksheetPayout[] => {
    const s = views.find((v) => v.role === role);
    if (s) return s.here ? [{ role, code: s.code, amount: s.amount, components: s.components, paid: { payoutId: s.payoutId, month: s.month, lockedAt: s.lockedAt } }] : [];
    const c = computed(role);
    return c && !paidRoles.has(role) && !heldRoles.has(role) ? [c] : [];
  });
  return { ...withPayouts(line, payouts), register: { paid: views, possiblyPaid: maybe, possiblyPaidCleared: cleared } };
}

/** The line holds a share "possibly paid before" that Finance hasn't cleared. */
export const possiblyPaidHeld = (l: WorksheetLine) => !!l.register && l.register.possiblyPaid.length > 0 && !l.register.possiblyPaidCleared;

/** A paid share whose amount or agent computed now differs from what was paid. */
export const paidShareChanged = (s: PaidShareView) => !D(s.amount).eq(D(s.computedNow)) || (s.codeNow !== null && s.codeNow !== s.code);

/**
 * Lines with a share paid from another month (not paid again here), lines with a paid share that changed since, and
 * lines holding a share "possibly paid before" that Finance hasn't cleared.
 */
export function registerCounts(lines: readonly WorksheetLine[]) {
  let paidElsewhere = 0;
  let changed = 0;
  let possiblyPaid = 0;
  for (const l of lines) {
    const p = l.register?.paid ?? [];
    if (p.some((s) => !s.here)) paidElsewhere++;
    if (p.some(paidShareChanged)) changed++;
    if (possiblyPaidHeld(l)) possiblyPaid++;
  }
  return { paidElsewhereLines: paidElsewhere, changedSincePaidLines: changed, possiblyPaidLines: possiblyPaid };
}

/** One month of an upload: what its worksheet owes, what was paid, what is left (the Payouts page's "By month"). */
export interface MonthPayoutStatus {
  month: string;
  lines: number;
  /** Decimal strings, 2 dp. total = paid + toPay. */
  total: string;
  paid: string;
  toPay: string;
  /** Agents with something still to pay; agents with something paid. */
  agentsToPay: number;
  agentsPaid: number;
  /** Lines on hold (exceptions, resolved or not); lines holding a share "possibly paid before". */
  heldLines: number;
  possiblyPaidLines: number;
}

export interface PayoutMonthsView {
  uploads: { id: string; fileName: string; createdAt: string }[];
  batch: { id: string; fileName: string; createdAt: string } | null;
  months: MonthPayoutStatus[];
}

/** An agent as the register knows them: role + code. */
export interface PayeeRef {
  role: WorksheetPayeeRole;
  code: string;
}
export const payeeKey = (p: PayeeRef) => `${p.role}\u0001${p.code}`;

/**
 * The unpaid shares of `payees` the lines owe now: what locking them saves. Lines on hold owe nothing.
 * @param collected only lines collected (OR/CR date) from `from` to `to`, inclusive (a weekly payout).
 */
export function sharesToLock(
  lines: readonly WorksheetLine[],
  payees: readonly PayeeRef[],
  collected?: { from?: string; to?: string },
): { lineId: string; lineKey: string; payout: WorksheetPayout }[] {
  const wanted = new Set(payees.map(payeeKey));
  const inRange = (l: WorksheetLine) => (!collected?.from || l.collectionDate >= collected.from) && (!collected?.to || l.collectionDate <= collected.to);
  return lines.filter(inRange).flatMap((l) =>
    l.payouts
      .filter((p) => !p.paid && D(p.amount).gt(0) && wanted.has(payeeKey(p)))
      .map((payout) => {
        if (!l.lineKey) throw new Error(`Line ${l.id} has no invoice line key`);
        return { lineId: l.id, lineKey: l.lineKey, payout };
      }),
  );
}

/**
 * The paid shares a change to a line would alter: compare the line computed with the change (`after`, before the
 * register is applied) with what was paid. Empty = the change is safe.
 */
export function paidSharesAltered(after: WorksheetLine, paid: readonly PaidShare[]): PaidShare[] {
  return paid.filter((s) => {
    const now = after.payouts.find((p) => p.role === s.role);
    return !now || now.code !== s.code || !D(now.amount).eq(D(s.amount));
  });
}

// ---------- API ----------
const zMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Month must be YYYY-MM');

/** Roles paid weekly (Monday to Sunday, by collection date): never locked from a month (open question 9). */
export const WEEKLY_PAID_ROLES: readonly WorksheetPayeeRole[] = ['AS'];
export const WEEKLY_ONLY_MESSAGE = 'Account Specialists are paid weekly: lock them from the Weekly (AS) tab of the commission worksheet.';

/** Lock agents of a month of a deposit collection upload for payment: one payout batch. Account Specialists can't be. */
export const LockPayoutDto = z.object({
  batchId: z.string().uuid(),
  month: zMonth,
  payees: z
    .array(z.object({ role: z.enum(PAYEE_ROLES_IN_WORKSHEET), code: z.string().trim().min(1).max(120) }))
    .min(1, 'Choose at least one agent')
    .max(2000)
    .refine((ps) => !ps.some((p) => WEEKLY_PAID_ROLES.includes(p.role)), WEEKLY_ONLY_MESSAGE),
  note: z.string().trim().max(500).nullable().optional(),
});
export type LockPayoutDto = z.infer<typeof LockPayoutDto>;

// ---------- Weekly AS payouts: Monday to Sunday, by collection date (open questions 9 and 67) ----------
const utcDay = (iso: string) => {
  const [y, m, d] = iso.split('-').map((p) => Number.parseInt(p, 10));
  return new Date(Date.UTC(y!, m! - 1, d!));
};
const isoOf = (d: Date) => d.toISOString().slice(0, 10);
export const addDays = (iso: string, days: number) => {
  const d = utcDay(iso);
  d.setUTCDate(d.getUTCDate() + days);
  return isoOf(d);
};
export const isMonday = (iso: string) => utcDay(iso).getUTCDay() === 1;
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A payout week: Monday to Sunday. */
export interface WeekPeriod {
  start: string;
  end: string;
  /** "Nov 16 to 22, 2026", "Jul 27 to Aug 2, 2026", "Dec 28, 2026 to Jan 3, 2027". */
  label: string;
}

/** The Monday-to-Sunday week containing `iso`. */
export function weekOf(iso: string): WeekPeriod {
  const back = (utcDay(iso).getUTCDay() + 6) % 7;
  const start = addDays(iso, -back);
  const end = addDays(start, 6);
  const [sy, sm, sd] = start.split('-').map((p) => Number.parseInt(p, 10));
  const [ey, em, ed] = end.split('-').map((p) => Number.parseInt(p, 10));
  const mon = (m: number) => MONTHS_SHORT[m - 1]!;
  const label =
    sy !== ey ? `${mon(sm!)} ${sd}, ${sy} to ${mon(em!)} ${ed}, ${ey}` : sm !== em ? `${mon(sm!)} ${sd} to ${mon(em!)} ${ed}, ${ey}` : `${mon(sm!)} ${sd} to ${ed}, ${ey}`;
  return { start, end, label };
}

const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD');

/**
 * Lock Account Specialists for a week's payment: their unpaid AS shares of lines collected (OR/CR date) from
 * `collectedFrom` (default: the week's Monday) to the week's Sunday, from every month of the upload.
 */
export const LockWeeklyDto = z
  .object({
    batchId: z.string().uuid(),
    weekStart: zDate.refine(isMonday, 'The week starts on a Monday'),
    /** Earlier unpaid collections to include, from this date (e.g. lines fixed after being on hold). Default: the week's Monday. */
    collectedFrom: zDate.nullable().optional(),
    codes: z.array(z.string().trim().min(1).max(120)).min(1, 'Choose at least one Account Specialist').max(2000),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .refine((d) => !d.collectedFrom || d.collectedFrom <= d.weekStart, { message: 'Earlier collections must start on or before the week', path: ['collectedFrom'] });
export type LockWeeklyDto = z.infer<typeof LockWeeklyDto>;

export const WeeklyQuery = z.object({
  batchId: z.string().uuid().optional(),
  weekStart: zDate.refine(isMonday, 'The week starts on a Monday').optional(),
  collectedFrom: zDate.optional(),
});
export type WeeklyQuery = z.infer<typeof WeeklyQuery>;

/** One Account Specialist's lines collected in a week (and from collectedFrom): paid, to pay or on hold. */
export const WeeklyLinesQuery = z.object({
  batchId: z.string().uuid(),
  weekStart: zDate.refine(isMonday, 'The week starts on a Monday'),
  collectedFrom: zDate.optional(),
  code: z.string().trim().min(1).max(120),
});
export type WeeklyLinesQuery = z.infer<typeof WeeklyLinesQuery>;

/** An Account Specialist's unpaid AS commission for a week. Decimal strings, 2 dp. */
export interface WeeklyPayee {
  code: string;
  lines: number;
  /** Lines collected in the week. */
  thisWeek: string;
  /** Unpaid lines collected before the week (from collectedFrom). */
  earlier: string;
  total: string;
}

export interface WeeklyView {
  uploads: { id: string; fileName: string; createdAt: string }[];
  batch: { id: string; fileName: string; createdAt: string } | null;
  week: WeekPeriod;
  collectedFrom: string;
  /** The upload's latest collection date: if before the week's Sunday, the upload doesn't cover the whole week. */
  latestCollection: string | null;
  payees: WeeklyPayee[];
  thisWeek: string;
  earlier: string;
  total: string;
  /** Lines collected in the range whose AS share is held (exceptions, possibly paid before). */
  heldLines: number;
  /** Weekly batches already locked for this week. */
  batches: PayoutBatch[];
  /** Agent code → the name of the person in People with that code or alias. */
  agentNames: Record<string, string>;
}

/** The unpaid AS commission of lines collected from `from` to the week's Sunday, by Account Specialist. */
export function weeklyPayees(lines: readonly WorksheetLine[], week: WeekPeriod, from: string): { payees: WeeklyPayee[]; heldLines: number } {
  const by = new Map<string, { lines: Set<string>; thisWeek: ReturnType<typeof D>; earlier: ReturnType<typeof D> }>();
  let held = 0;
  for (const l of lines) {
    if (l.collectionDate < from || l.collectionDate > week.end) continue;
    const p = l.payouts.find((x) => x.role === 'AS');
    if (!p) {
      if (l.asCode && l.asCode !== 'IH' && (l.exceptions.length > 0 || possiblyPaidHeld(l))) held++;
      continue;
    }
    if (p.paid || !D(p.amount).gt(0)) continue;
    const t = by.get(p.code) ?? by.set(p.code, { lines: new Set(), thisWeek: D('0'), earlier: D('0') }).get(p.code)!;
    t.lines.add(l.id);
    if (l.collectionDate >= week.start) t.thisWeek = t.thisWeek.plus(D(p.amount));
    else t.earlier = t.earlier.plus(D(p.amount));
  }
  const payees = [...by.entries()]
    .map(([code, t]) => ({ code, lines: t.lines.size, thisWeek: t.thisWeek.toFixed(2), earlier: t.earlier.toFixed(2), total: t.thisWeek.plus(t.earlier).toFixed(2) }))
    .sort((a, b) => D(b.total).comparedTo(D(a.total)) || a.code.localeCompare(b.code));
  return { payees, heldLines: held };
}

/** The weekly AS commission as a file (Weekly (AS) tab → Download Excel / PDF; with `code`, one Account Specialist). */
export const WeeklyExportQuery = WeeklyQuery.extend({ code: z.string().trim().min(1).max(120).optional() });
export type WeeklyExportQuery = z.infer<typeof WeeklyExportQuery>;

/** One AS share of a line in a weekly file: to pay, or already paid by a batch. */
export interface WeeklyFileRow {
  line: WorksheetLine;
  payout: WorksheetPayout;
}
/** An Account Specialist's block in a weekly file. Decimal strings, 2 dp. */
export interface WeeklyFileAgent {
  code: string;
  rows: WeeklyFileRow[];
  toPay: string;
  paid: string;
  total: string;
}

/**
 * The weekly file's blocks: each Account Specialist's AS shares of lines collected from `from` to the week's Sunday,
 * to pay and already paid (marked by `payout.paid`), by code, then by collection date and invoice. Lines on hold pay
 * nothing, so they aren't in it. With `code`, only that Account Specialist.
 */
export function weeklyFileAgents(lines: readonly WorksheetLine[], week: WeekPeriod, from: string, code?: string): WeeklyFileAgent[] {
  const by = new Map<string, WeeklyFileRow[]>();
  for (const line of lines) {
    if (line.collectionDate < from || line.collectionDate > week.end) continue;
    const payout = line.payouts.find((p) => p.role === 'AS');
    if (!payout || !D(payout.amount).gt(0) || (code && payout.code !== code)) continue;
    (by.get(payout.code) ?? by.set(payout.code, []).get(payout.code)!).push({ line, payout });
  }
  const order = (a: WeeklyFileRow, b: WeeklyFileRow) =>
    a.line.collectionDate < b.line.collectionDate ? -1 : a.line.collectionDate > b.line.collectionDate ? 1 : a.line.invoiceNo.localeCompare(b.line.invoiceNo);
  return [...by.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([c, rows]) => {
      rows.sort(order);
      const add = (paid: boolean) => sum(rows.filter((r) => !!r.payout.paid === paid).map((r) => D(r.payout.amount)));
      const toPay = add(false);
      const paid = add(true);
      return { code: c, rows, toPay: toPay.toFixed(2), paid: paid.toFixed(2), total: toPay.plus(paid).toFixed(2) };
    });
}

/** What a paid share keeps of its line, for the weekly commission sheet (Finance's WEEKLY COMMISSION layout). */
export interface PayoutShareDetail {
  channel: string | null;
  itemDescription: string;
  totalSales: string;
  sellingPricePerLiter: string | null;
  volumeRate: string | null;
  srpPerLiter: string | null;
  priceExcess: string | null;
  priceRate: string | null;
}
export const shareDetailOf = (l: WorksheetLine): PayoutShareDetail => ({
  channel: l.channel,
  itemDescription: l.itemDescription,
  totalSales: l.totalSales,
  sellingPricePerLiter: l.sellingPricePerLiter,
  volumeRate: l.as.volumeRate,
  srpPerLiter: l.srpPerLiter,
  priceExcess: l.as.priceExcess,
  priceRate: l.as.priceRate,
});

/** Reopen (delete) a payout batch: its shares can be paid again. */
export const ReopenPayoutDto = z.object({ reason: z.string().trim().min(3, 'Give a reason').max(500) });
export type ReopenPayoutDto = z.infer<typeof ReopenPayoutDto>;

/** A payout batch, as the Payouts page shows it. */
export interface PayoutBatch {
  id: string;
  month: string;
  /** The upload it was locked from (null once that upload is deleted; the register stays). */
  batchId: string | null;
  fileName: string;
  total: string;
  agentCount: number;
  lineCount: number;
  shares: number;
  /** "ROLE CODE" of its agents, largest first. */
  agents: string[];
  note: string | null;
  lockedBy: string | null;
  lockedAt: string;
  /** A weekly payout: the week (Monday to Sunday) and the earliest collection date it included. null = from a month. */
  period: (WeekPeriod & { collectedFrom: string }) | null;
}

export interface PayoutPayeeTotal extends PayeeRef {
  lines: number;
  amount: string;
  components: ComponentAmounts;
}

export interface PayoutDetail {
  payout: PayoutBatch;
  byRole: Record<WorksheetPayeeRole, string>;
  payees: PayoutPayeeTotal[];
}

/** A month's payout status from its worksheet lines (the payout register applied). */
export function monthPayoutStatus(month: string, lines: readonly WorksheetLine[]): MonthPayoutStatus {
  const s = summarizeWorksheet(lines);
  const toPay = D(s.total).minus(D(s.paid));
  return {
    month,
    lines: s.lines,
    total: s.total,
    paid: s.paid,
    toPay: toPay.toFixed(2),
    agentsToPay: s.payees.filter((p) => D(p.amount).gt(D(p.paidAmount))).length,
    agentsPaid: s.payees.filter((p) => D(p.paidAmount).gt(0)).length,
    heldLines: s.exceptionLines + s.resolvedLines,
    possiblyPaidLines: registerCounts(lines).possiblyPaidLines,
  };
}
