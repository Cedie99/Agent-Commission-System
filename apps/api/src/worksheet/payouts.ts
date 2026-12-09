/**
 * The payout register (menu "3 Pay out → Payouts"): Finance locks **agents** for payment from a month of the commission
 * worksheet, as payout batches. Pure rules in packages/shared/src/commission-payouts.ts; docs/commission-rules.md
 * "Paying out: the payout register".
 *
 *  - Lock: the chosen agents' unpaid shares of the month, as the worksheet computes them now, are saved as one batch.
 *    `CommissionPayoutShare` is unique on (invoice line, role), so the database refuses to pay the same share twice,
 *    from another upload, month, batch or a concurrent lock.
 *  - A month can have many batches: other agents later, or shares that became payable since (late collections, lines
 *    fixed after being on hold).
 *  - A change to a line that would alter a paid share is refused (worksheet inputs, deposit report adjustments).
 *  - Reopen: deletes a batch and its shares (they can be paid again), with a reason, audited.
 *
 * Amounts only: no actual days or grace (commission:read is Finance and Admin anyway).
 */
import { Prisma } from '@prisma/client';
import { BadRequestException, Body, ConflictException, Controller, Get, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import {
  COMMISSION_COMPONENTS,
  D,
  LockPayoutDto,
  LockWeeklyDto,
  addDays,
  PAYEE_ROLES_IN_WORKSHEET,
  payeeKey,
  ReopenPayoutDto,
  ROLE_COMPONENTS,
  shareDetailOf,
  sharesToLock,
  sum,
  weekOf,
  weeklyFileAgents,
  weeklyPayees,
  WeeklyExportQuery,
  WeeklyQuery,
  WeeklyLinesQuery,
  ZERO,
  type CommissionComponent,
  type ComponentAmounts,
  type Decimal,
  type PayoutBatch,
  type PayoutDetail,
  type PayoutShareDetail,
  type WeekPeriod,
  type WeeklyView,
  type WorksheetLine,
  type WorksheetPayeeRole,
  type WorksheetPayout,
} from '@ocs/shared';
import ExcelJS from 'exceljs';
import type { Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, RequirePermission, type RequestUser } from '../common/auth';
import { dateFromIso, isoDate, toD } from '../common/convert';
import { PrismaService } from '../common/prisma.service';
import { ZodPipe } from '../common/zod.pipe';
import { sendPdf } from '../common/pdf';
import { sendXlsx } from '../common/xlsx';
import { accountName } from '../users/rules';
import { PAYOUT_INCLUDE, payoutBatchViews } from './payout-lock';
import { weeklyFileName, weeklyPdf, weeklyWorkbook } from './weekly-export';
import type { FileFormat } from './worksheet-export';
import { WorksheetModule, WorksheetService } from './worksheet.module';

/** The latest full week the upload covers: its latest collection's week if that is a Sunday, else the week before. */
function defaultWeek(latestCollection: string | null): WeekPeriod {
  if (!latestCollection) return weekOf(new Date().toISOString().slice(0, 10));
  const w = weekOf(latestCollection);
  return latestCollection === w.end ? w : weekOf(addDays(w.start, -7));
}

const MonthsQuery = z.object({ batchId: z.string().uuid().optional() });

const ACCOUNTING = '_(* #,##0.00_);_(* (#,##0.00);_(* "-"??_);_(@_)';
/** The one place payout amounts leave Decimal: an Excel number cell is a double (as in imports/report-export.ts). */
const excelNumber = (decimalString: string): number => Number(decimalString);

@Injectable()
export class PayoutsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly worksheet: WorksheetService,
  ) {}

  private async one(id: string): Promise<PayoutBatch> {
    const p = await this.prisma.commissionPayout.findUnique({ where: { id }, include: PAYOUT_INCLUDE });
    if (!p) throw new NotFoundException();
    return (await payoutBatchViews(this.prisma, [p]))[0]!;
  }

  months(batchId?: string) {
    return this.worksheet.monthsOverview(batchId);
  }

  async list(): Promise<PayoutBatch[]> {
    const rows = await this.prisma.commissionPayout.findMany({ orderBy: [{ lockedAt: 'desc' }], take: 500, include: PAYOUT_INCLUDE });
    return payoutBatchViews(this.prisma, rows);
  }

  async detail(id: string): Promise<PayoutDetail> {
    const payout = await this.one(id);
    const shares = await this.prisma.commissionPayoutShare.findMany({ where: { payoutId: id }, select: { role: true, code: true, amount: true, components: true } });
    const byRole = Object.fromEntries(PAYEE_ROLES_IN_WORKSHEET.map((r) => [r, ZERO])) as Record<WorksheetPayeeRole, Decimal>;
    const payees = new Map<string, { role: WorksheetPayeeRole; code: string; lines: number; amount: Decimal; components: Partial<Record<CommissionComponent, Decimal>> }>();
    for (const s of shares) {
      const role = s.role as WorksheetPayeeRole;
      const amount = toD(s.amount);
      byRole[role] = byRole[role].plus(amount);
      const key = payeeKey({ role, code: s.code });
      const t = payees.get(key) ?? payees.set(key, { role, code: s.code, lines: 0, amount: ZERO, components: {} }).get(key)!;
      t.lines++;
      t.amount = t.amount.plus(amount);
      for (const [c, v] of Object.entries(s.components as ComponentAmounts) as [CommissionComponent, string][]) t.components[c] = (t.components[c] ?? ZERO).plus(D(v));
    }
    return {
      payout,
      byRole: Object.fromEntries(PAYEE_ROLES_IN_WORKSHEET.map((r) => [r, byRole[r].toFixed(2)])) as Record<WorksheetPayeeRole, string>,
      payees: [...payees.values()]
        .sort((a, b) => b.amount.comparedTo(a.amount) || a.code.localeCompare(b.code))
        .map((t) => ({
          role: t.role,
          code: t.code,
          lines: t.lines,
          amount: t.amount.toFixed(2),
          components: Object.fromEntries(Object.entries(t.components).map(([c, d]) => [c, d.toFixed(2)])) as ComponentAmounts,
        })),
    };
  }

  /** Locks the chosen agents of a month for payment: saves their unpaid shares, as computed now, as one batch. */
  async lock(dto: LockPayoutDto, user: RequestUser): Promise<PayoutBatch> {
    const view = await this.worksheet.view({ batchId: dto.batchId, month: dto.month });
    if (!view.batch || view.month !== dto.month || !view.months.some((m) => m.month === dto.month)) {
      throw new BadRequestException(`That upload has no lines in ${dto.month}`);
    }
    const payees = dto.payees.map((p) => ({ role: p.role, code: p.code.trim().toUpperCase() }));
    const shares = sharesToLock(view.lines, payees);
    if (!shares.length) throw new BadRequestException(`Nothing left to pay in ${dto.month} for ${payees.map((p) => `${p.role} ${p.code}`).join(', ')}: already paid, on hold or not owed.`);
    return this.saveBatch({ month: dto.month, upload: view.batch, lines: view.lines, shares, payees, note: dto.note ?? null, period: null, user });
  }

  /** The weekly payout of Account Specialists: unpaid AS commission of lines collected in the week (Monday to Sunday). */
  async weekly(q: WeeklyQuery): Promise<WeeklyView> {
    return (await this.weekData(q)).view;
  }

  private async weekData(q: WeeklyQuery): Promise<{ view: WeeklyView; lines: WorksheetLine[] }> {
    const uploads = await this.worksheet.uploadsList();
    const upload = q.batchId ? (uploads.find((u) => u.id === q.batchId) ?? null) : (uploads[0] ?? null);
    if (q.batchId && !upload) throw new BadRequestException('That upload has no deposit collection report lines');
    const latest = upload
      ? await this.prisma.collectionReportLine.aggregate({ where: { batchId: upload.id, excluded: false }, _max: { orDate: true } })
      : null;
    const latestCollection = latest?._max.orDate ? isoDate(latest._max.orDate) : null;
    // Default: the latest full week the upload covers (its latest collection's week if that is a Sunday, else the week before).
    const week = q.weekStart ? weekOf(q.weekStart) : defaultWeek(latestCollection);
    const collectedFrom = q.collectedFrom && q.collectedFrom < week.start ? q.collectedFrom : week.start;
    const batches = await payoutBatchViews(
      this.prisma,
      await this.prisma.commissionPayout.findMany({ where: { periodStart: dateFromIso(week.start) }, orderBy: { lockedAt: 'desc' }, include: PAYOUT_INCLUDE }),
    );
    const empty = { uploads, batch: upload, week, collectedFrom, latestCollection, payees: [], thisWeek: '0.00', earlier: '0.00', total: '0.00', heldLines: 0, batches, agentNames: {} };
    if (!upload) return { view: empty, lines: [] };
    const lines = await this.worksheet.linesCollected(upload.id, collectedFrom, week.end);
    const { payees, heldLines } = weeklyPayees(lines, week, collectedFrom);
    const add = (k: 'thisWeek' | 'earlier' | 'total') => sum(payees.map((p) => D(p[k]))).toFixed(2);
    // Every AS code in the range (to pay, paid or on hold), for the tab, the lines panel and the files.
    const agentNames = await this.worksheet.agentNames(lines.flatMap((l) => [l.asCode, ...l.payouts.filter((p) => p.role === 'AS').map((p) => p.code)]).filter((c): c is string => !!c));
    return { view: { ...empty, payees, thisWeek: add('thisWeek'), earlier: add('earlier'), total: add('total'), heldLines, agentNames }, lines };
  }

  /**
   * The week as an Excel or PDF file (weekly-export.ts): each Account Specialist's AS shares of lines collected in the
   * range, to pay and already paid; with `code`, one Account Specialist. "Prepared by" carries the downloading account's
   * name (accountName), else is left blank (never the email).
   */
  async weeklyFile(q: WeeklyExportQuery, format: FileFormat, user: RequestUser): Promise<{ fileName: string; buffer: Buffer }> {
    const [{ view, lines }, account] = await Promise.all([this.weekData(q), this.prisma.user.findUnique({ where: { id: user.id }, include: { person: true } })]);
    if (!view.batch) throw new NotFoundException('No deposit collection report is uploaded yet');
    const code = q.code?.trim().toUpperCase();
    const agents = weeklyFileAgents(lines, view.week, view.collectedFrom, code);
    if (code && !agents.length) throw new NotFoundException(`${code} has no AS commission collected ${view.collectedFrom} to ${view.week.end}`);
    const file = { week: view.week, collectedFrom: view.collectedFrom, fileName: view.batch.fileName, agents, code, agentNames: view.agentNames };
    const by = (account && accountName(account)) ?? undefined;
    return { fileName: weeklyFileName(view.week, format, code), buffer: format === 'pdf' ? await weeklyPdf(file, by) : await weeklyWorkbook(file, by) };
  }

  /** One Account Specialist's lines collected in the range (paid, to pay or on hold), for checking a week before locking. */
  async weeklyLines(q: WeeklyLinesQuery): Promise<WorksheetLine[]> {
    const week = weekOf(q.weekStart);
    const from = q.collectedFrom && q.collectedFrom < week.start ? q.collectedFrom : week.start;
    const code = q.code.trim().toUpperCase();
    const lines = await this.worksheet.linesCollected(q.batchId, from, week.end);
    return lines
      .filter((l) => l.asCode === code || l.payouts.some((p) => p.role === 'AS' && p.code === code) || l.register?.paid.some((p) => p.role === 'AS' && p.code === code))
      .sort((a, b) => (a.collectionDate < b.collectionDate ? -1 : a.collectionDate > b.collectionDate ? 1 : a.invoiceNo.localeCompare(b.invoiceNo)));
  }

  /** Locks Account Specialists for a week's payment: one batch with their unpaid AS shares of lines collected in the range. */
  async lockWeekly(dto: LockWeeklyDto, user: RequestUser): Promise<PayoutBatch> {
    const week = weekOf(dto.weekStart);
    const from = dto.collectedFrom ?? week.start;
    const upload = (await this.worksheet.uploadsList()).find((u) => u.id === dto.batchId);
    if (!upload) throw new BadRequestException('That upload has no deposit collection report lines');
    const lines = await this.worksheet.linesCollected(upload.id, from, week.end);
    const payees = [...new Set(dto.codes.map((c) => c.trim().toUpperCase()))].map((code) => ({ role: 'AS' as const, code }));
    const shares = sharesToLock(lines, payees, { from, to: week.end });
    if (!shares.length) {
      throw new BadRequestException(`Nothing left to pay for the week of ${week.label} for ${payees.map((p) => p.code).join(', ')}: already paid, on hold or not owed.`);
    }
    return this.saveBatch({ month: week.end.slice(0, 7), upload, lines, shares, payees, note: dto.note ?? null, period: { ...week, collectedFrom: from }, user });
  }

  /** Saves a payout batch and its shares in one transaction; the database refuses a share already paid. */
  private async saveBatch(a: {
    month: string;
    upload: { id: string; fileName: string };
    lines: readonly WorksheetLine[];
    shares: { lineId: string; lineKey: string; payout: WorksheetPayout }[];
    payees: { role: WorksheetPayeeRole; code: string }[];
    note: string | null;
    period: (WeekPeriod & { collectedFrom: string }) | null;
    user: RequestUser;
  }): Promise<PayoutBatch> {
    const owing = new Set(a.shares.map((s) => payeeKey(s.payout)));
    const nothing = a.payees.filter((p) => !owing.has(payeeKey(p)));
    const lineById = new Map(a.lines.map((l) => [l.id, l]));
    const total = sum(a.shares.map((s) => D(s.payout.amount)));
    let id: string;
    try {
      id = await this.prisma.$transaction(
        async (tx) => {
          const p = await tx.commissionPayout.create({
            data: {
              month: a.month,
              batchId: a.upload.id,
              fileName: a.upload.fileName,
              total: new Prisma.Decimal(total.toFixed(2)),
              agentCount: owing.size,
              lineCount: new Set(a.shares.map((s) => s.lineKey)).size,
              note: a.note,
              periodStart: a.period ? dateFromIso(a.period.start) : null,
              periodEnd: a.period ? dateFromIso(a.period.end) : null,
              collectedFrom: a.period ? dateFromIso(a.period.collectedFrom) : null,
              lockedById: a.user.id,
            },
          });
          for (let i = 0; i < a.shares.length; i += 2000) {
            await tx.commissionPayoutShare.createMany({
              data: a.shares.slice(i, i + 2000).map((s) => {
                const l = lineById.get(s.lineId)!;
                return {
                  payoutId: p.id,
                  // The line's month (of its OR/CR date): a weekly batch pays lines of several months.
                  month: l.collectionDate.slice(0, 7),
                  lineKey: s.lineKey,
                  invoiceNo: l.invoiceNo,
                  invoiceDate: dateFromIso(l.invoiceDate),
                  customerName: l.customerName,
                  itemNumber: l.itemNumber,
                  orNo: l.orNo,
                  collectionDate: dateFromIso(l.collectionDate),
                  liters: new Prisma.Decimal(l.liters),
                  role: s.payout.role,
                  code: s.payout.code,
                  amount: new Prisma.Decimal(s.payout.amount),
                  components: s.payout.components as Prisma.InputJsonValue,
                  detail: shareDetailOf(l) as unknown as Prisma.InputJsonValue,
                };
              }),
            });
          }
          await this.audit.log(
            {
              userId: a.user.id,
              action: 'payout.lock',
              entity: 'CommissionPayout',
              entityId: p.id,
              after: {
                month: a.month,
                week: a.period ? { start: a.period.start, end: a.period.end, collectedFrom: a.period.collectedFrom } : null,
                fileName: a.upload.fileName,
                total: total.toFixed(2),
                agents: [...owing].map((k) => k.replace('\u0001', ' ')),
                shares: a.shares.length,
                notOwed: nothing.map((p) => `${p.role} ${p.code}`),
                note: a.note,
              },
            },
            tx,
          );
          return p.id;
        },
        { timeout: 120_000 },
      );
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException('Some of these shares were just paid by another batch. Reload and try again.');
      }
      throw e;
    }
    return this.one(id);
  }

  /** Reopens a payout batch: deletes it and its shares (they can be paid again). */
  async reopen(id: string, dto: ReopenPayoutDto, user: RequestUser) {
    const p = await this.one(id);
    await this.prisma.$transaction(async (tx) => {
      await tx.commissionPayout.delete({ where: { id } });
      await this.audit.log(
        {
          userId: user.id,
          action: 'payout.reopen',
          entity: 'CommissionPayout',
          entityId: id,
          before: { month: p.month, fileName: p.fileName, total: p.total, agents: p.agents, shares: p.shares, lockedBy: p.lockedBy, lockedAt: p.lockedAt },
          after: { reason: dto.reason },
        },
        tx,
      );
    });
  }

  /** A payout batch as a workbook: totals by agent, and every share. */
  async workbook(id: string): Promise<{ fileName: string; buffer: Buffer }> {
    const detail = await this.detail(id);
    const shares = await this.prisma.commissionPayoutShare.findMany({ where: { payoutId: id }, orderBy: [{ role: 'asc' }, { code: 'asc' }, { collectionDate: 'asc' }, { invoiceNo: 'asc' }] });
    const wb = new ExcelJS.Workbook();
    const bold = (row: ExcelJS.Row) => row.eachCell((c) => (c.font = { bold: true }));
    if (detail.payout.period) this.weeklySheet(wb, detail, shares);

    const agents = wb.addWorksheet('By agent');
    const comps = COMMISSION_COMPONENTS.filter((c) => detail.payees.some((p) => ROLE_COMPONENTS[p.role].includes(c)));
    bold(agents.addRow(['Agent code', 'Paid as', 'Lines', ...comps, 'Total']));
    for (const p of detail.payees) agents.addRow([p.code, p.role, p.lines, ...comps.map((c) => (p.components[c] ? excelNumber(p.components[c]!) : null)), excelNumber(p.amount)]);
    bold(agents.addRow(['Total', '', detail.payees.reduce((n, p) => n + p.lines, 0), ...comps.map(() => null), excelNumber(detail.payout.total)]));
    agents.columns.forEach((col, i) => {
      col.width = i < 2 ? 18 : 14;
      if (i >= 3) col.numFmt = ACCOUNTING;
    });

    const lines = wb.addWorksheet('Shares');
    bold(lines.addRow(['Agent code', 'Paid as', 'Invoice', 'Invoice date', 'Customer', 'Item', 'OR no.', 'Collected', 'Liters', ...COMMISSION_COMPONENTS, 'Amount']));
    for (const s of shares) {
      const c = s.components as ComponentAmounts;
      lines.addRow([
        s.code,
        s.role,
        s.invoiceNo,
        isoDate(s.invoiceDate),
        s.customerName,
        s.itemNumber,
        s.orNo,
        isoDate(s.collectionDate),
        excelNumber(toD(s.liters).toFixed()),
        ...COMMISSION_COMPONENTS.map((k) => (c[k] ? excelNumber(c[k]!) : null)),
        excelNumber(toD(s.amount).toFixed(2)),
      ]);
    }
    lines.columns.forEach((col, i) => {
      col.width = i === 4 ? 40 : 14;
      if (i >= 9) col.numFmt = ACCOUNTING;
    });

    const day = detail.payout.lockedAt.slice(0, 10);
    const name = detail.payout.period ? `Weekly commission ${detail.payout.period.start} to ${detail.payout.period.end}` : `Commission payout ${detail.payout.month}`;
    return { fileName: `${name} (locked ${day}).xlsx`, buffer: Buffer.from(await wb.xlsx.writeBuffer()) };
  }

  /** Finance's WEEKLY COMMISSION sheet: one block per Account Specialist, then Prepared by / Noted by. */
  private weeklySheet(wb: ExcelJS.Workbook, detail: PayoutDetail, shares: { role: string; code: string; invoiceNo: string; invoiceDate: Date; customerName: string; collectionDate: Date; liters: Prisma.Decimal; amount: Prisma.Decimal; components: Prisma.JsonValue; detail: Prisma.JsonValue }[]) {
    const period = detail.payout.period!;
    const ws = wb.addWorksheet('Weekly commission');
    const title = (text: string, size = 12) => (ws.addRow([text]).getCell(1).font = { bold: true, size });
    title(`WEEKLY COMMISSION FOR ${period.label.toUpperCase()}`, 14);
    ws.addRow([
      period.collectedFrom < period.start
        ? `Collected ${period.label}, and earlier unpaid collections from ${period.collectedFrom}`
        : `Collected ${period.label} (OR/CR date, Monday to Sunday)`,
    ]);
    ws.addRow([`From ${detail.payout.fileName}`]);
    ws.addRow([]);
    const n = (v: string | null | undefined) => (v === null || v === undefined || v === '' ? null : excelNumber(v));
    const head = ['INVOICE DATE', 'INVOICE', 'CUSTOMER NAME', 'CLASS', 'PRODUCT DESCRIPTION', 'COLLECTED', 'VOLUME (L)', 'SELLING PRICE', 'TOTAL SALES', 'VOLUME RATE', 'VOLUME COMMISSION', 'SRP PER LITER', 'OVER PRICE', 'PRICE RATE', 'PRICE COMMISSION', 'TOTAL P&V', 'LESS: TP COMMISSIONS', 'FLOOR TOP-UP', 'NET COMMISSION'];
    const asShares = shares.filter((s) => s.role === 'AS');
    let grand = ZERO;
    for (const code of [...new Set(asShares.map((s) => s.code))].sort()) {
      title(`ACCOUNT SPECIALIST: ${code}`);
      const h = ws.addRow(head);
      h.eachCell((c) => {
        c.font = { bold: true };
        c.border = { bottom: { style: 'thin' } };
      });
      let t = { vol: ZERO, prc: ZERO, tp: ZERO, floor: ZERO, net: ZERO, liters: ZERO, sales: ZERO };
      for (const s of asShares.filter((x) => x.code === code)) {
        const c = s.components as ComponentAmounts;
        const d = (s.detail ?? {}) as Partial<PayoutShareDetail>;
        const vol = D(c.VOLUME ?? '0'), prc = D(c.PRICE ?? '0'), tp = D(c.LESS_TP ?? '0'), floor = D(c.FLOOR ?? '0'), net = toD(s.amount);
        t = { vol: t.vol.plus(vol), prc: t.prc.plus(prc), tp: t.tp.plus(tp), floor: t.floor.plus(floor), net: t.net.plus(net), liters: t.liters.plus(toD(s.liters)), sales: t.sales.plus(D(d.totalSales ?? '0')) };
        ws.addRow([
          isoDate(s.invoiceDate), s.invoiceNo, s.customerName, d.channel ?? '', d.itemDescription ?? '', isoDate(s.collectionDate),
          excelNumber(toD(s.liters).toFixed()), n(d.sellingPricePerLiter), n(d.totalSales), n(d.volumeRate), n(vol.toFixed(2)),
          n(d.srpPerLiter), n(d.priceExcess), n(d.priceRate), n(prc.toFixed(2)), n(vol.plus(prc).toFixed(2)), n(tp.toFixed(2)), floor.isZero() ? null : n(floor.toFixed(2)), n(net.toFixed(2)),
        ]);
      }
      grand = grand.plus(t.net);
      const sub = ws.addRow(['Total', '', '', '', '', '', excelNumber(t.liters.toFixed()), null, n(t.sales.toFixed(2)), null, n(t.vol.toFixed(2)), null, null, null, n(t.prc.toFixed(2)), n(t.vol.plus(t.prc).toFixed(2)), n(t.tp.toFixed(2)), t.floor.isZero() ? null : n(t.floor.toFixed(2)), n(t.net.toFixed(2))]);
      sub.eachCell((c) => (c.font = { bold: true }));
      ws.addRow([]);
    }
    const g = ws.addRow(['GRAND TOTAL', ...Array(17).fill(null), n(grand.toFixed(2))]);
    g.eachCell((c) => (c.font = { bold: true }));
    ws.addRow([]);
    ws.addRow([]);
    ws.addRow(['PREPARED BY:', '', '', 'NOTED BY:']).eachCell((c) => (c.font = { bold: true }));
    ws.addRow([]);
    ws.addRow([detail.payout.lockedBy ?? '', '', '', '______________________']);
    ws.columns.forEach((col, i) => {
      col.width = i === 2 || i === 4 ? 34 : 13;
      if (i >= 7) col.numFmt = ACCOUNTING;
    });
  }
}

@Controller('commission-payouts')
export class PayoutsController {
  constructor(private readonly svc: PayoutsService) {}

  @Get()
  @RequirePermission('commission:read')
  list() {
    return this.svc.list();
  }

  /** Every month of an upload (default: the latest): owed, paid, to pay, on hold. */
  @Get('months')
  @RequirePermission('commission:read')
  months(@Query(new ZodPipe(MonthsQuery)) q: z.infer<typeof MonthsQuery>) {
    return this.svc.months(q.batchId);
  }

  /** The weekly payout of Account Specialists (default: the latest full week of the latest upload). */
  @Get('weekly')
  @RequirePermission('commission:read')
  weekly(@Query(new ZodPipe(WeeklyQuery)) q: WeeklyQuery) {
    return this.svc.weekly(q);
  }

  /** The week as Excel / PDF (Weekly (AS) → Download); with `code`, one Account Specialist's (their lines panel). */
  @Get('weekly/export.xlsx')
  @RequirePermission('commission:read')
  async weeklyXlsx(@Query(new ZodPipe(WeeklyExportQuery)) q: WeeklyExportQuery, @CurrentUser() u: RequestUser, @Res() res: Response) {
    const { fileName, buffer } = await this.svc.weeklyFile(q, 'xlsx', u);
    sendXlsx(res, fileName, buffer);
  }

  @Get('weekly/export.pdf')
  @RequirePermission('commission:read')
  async weeklyPdf(@Query(new ZodPipe(WeeklyExportQuery)) q: WeeklyExportQuery, @CurrentUser() u: RequestUser, @Res() res: Response) {
    const { fileName, buffer } = await this.svc.weeklyFile(q, 'pdf', u);
    sendPdf(res, fileName, buffer);
  }

  @Get('weekly/lines')
  @RequirePermission('commission:read')
  weeklyLines(@Query(new ZodPipe(WeeklyLinesQuery)) q: WeeklyLinesQuery) {
    return this.svc.weeklyLines(q);
  }

  @Post('weekly')
  @RequirePermission('commission:lock')
  lockWeekly(@Body(new ZodPipe(LockWeeklyDto)) dto: LockWeeklyDto, @CurrentUser() u: RequestUser) {
    return this.svc.lockWeekly(dto, u);
  }

  @Get(':id')
  @RequirePermission('commission:read')
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.detail(id);
  }

  @Get(':id/export.xlsx')
  @RequirePermission('commission:read')
  async export(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const { fileName, buffer } = await this.svc.workbook(id);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName.replace(/"/g, '')}"`);
    res.send(buffer);
  }

  @Post()
  @RequirePermission('commission:lock')
  lock(@Body(new ZodPipe(LockPayoutDto)) dto: LockPayoutDto, @CurrentUser() u: RequestUser) {
    return this.svc.lock(dto, u);
  }

  /** Reopen = delete the batch (a reason is required). POST, since it carries a body. */
  @Post(':id/reopen')
  @RequirePermission('commission:lock')
  reopen(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(ReopenPayoutDto)) dto: ReopenPayoutDto, @CurrentUser() u: RequestUser) {
    return this.svc.reopen(id, dto, u);
  }
}

@Module({ imports: [WorksheetModule], controllers: [PayoutsController], providers: [PayoutsService] })
export class PayoutsModule {}
