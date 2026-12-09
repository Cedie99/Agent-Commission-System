/**
 * The commission worksheet: Finance's `Commission Computation` sheet for one month of a deposit collection
 * upload, computed when read from the report lines and the commission master data (customers, channel
 * pricelist, commission rules, TPF / SC listings). The math is in packages/shared/src/commission-worksheet.ts.
 *
 * Each line uses the customer version, pricelist and rules version in force on its invoice date, and the
 * term limits / grace from the confidential engine settings. Finance picks the TPF no. and SC code per line
 * (stored on CollectionReportLine). Commission is totalled by agent code: a People record isn't needed.
 *
 * CONFIDENTIAL: lines carry actualDays (reveals the grace period). commission:* is Finance and Admin only.
 */
import { Prisma } from '@prisma/client';
import { BadRequestException, Body, ConflictException, Controller, Get, Injectable, Module, NotFoundException, Patch, Query, Res } from '@nestjs/common';
import {
  CHANNELS,
  CommissionRules,
  computeWorksheetLine,
  nameKey,
  perLiterTypedOf,
  pricePerLiter,
  reportCells,
  reportMonthFromFileName,
  SetWorksheetInputsDto,
  summarizeWorksheet,
  WORKBOOK_COMMISSION_RULES,
  WorksheetExportQuery,
  WorksheetQuery,
  reportSheetName,
  type Channel,
  type WorksheetContext,
  type WorksheetCustomer,
  type WorksheetOverrides,
  type WorksheetTerms,
  type WorksheetView,
} from '@ocs/shared';
import type { Response } from 'express';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, RequirePermission, type RequestUser } from '../common/auth';
import { isoDate, toD, wire } from '../common/convert';
import { PrismaService } from '../common/prisma.service';
import { sendPdf } from '../common/pdf';
import { sendXlsx } from '../common/xlsx';
import { ZodPipe } from '../common/zod.pipe';
import { accountName } from '../users/rules';
import { agentFileName, agentWorkbook, worksheetFileName, worksheetWorkbook, type FileFormat } from './worksheet-export';
import { agentPdf, worksheetPdf } from './worksheet-pdf';

/** The version in force on `date`: the latest on or before it, else the earliest. `sorted` is oldest first. */
function inForce<T extends { effectiveFrom: Date }>(sorted: readonly T[], date: string): T | null {
  let hit: T | null = null;
  for (const v of sorted) {
    if (isoDate(v.effectiveFrom) <= date) hit = v;
    else break;
  }
  return hit ?? sorted[0] ?? null;
}

const TERM_KEYS = ['graceDays', 'buckets'] as const;

@Injectable()
export class WorksheetService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private async uploads() {
    const batches = await this.prisma.importBatch.findMany({
      where: { type: 'COLLECTIONS', reportLines: { some: {} } },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: { id: true, fileName: true, createdAt: true },
    });
    return batches.map((b) => ({ id: b.id, fileName: b.fileName, createdAt: b.createdAt.toISOString() }));
  }

  async view(q: WorksheetQuery): Promise<WorksheetView> {
    const uploads = await this.uploads();
    const batch = q.batchId ? (uploads.find((u) => u.id === q.batchId) ?? null) : (uploads[0] ?? null);
    if (q.batchId && !batch) throw new BadRequestException('That upload has no deposit collection report lines');
    const empty = { setup: { customers: 0, pricelists: 0, ruleVersions: 0 }, lines: [], summary: summarizeWorksheet([]) };
    const options = await this.options();
    if (!batch) return { uploads, batch: null, months: [], month: null, options, ...empty };

    const groups = await this.prisma.collectionReportLine.groupBy({ by: ['month'], where: { batchId: batch.id, excluded: false }, _count: { _all: true } });
    const months = groups.map((g) => ({ month: g.month, lines: g._count._all })).sort((a, b) => (a.month < b.month ? 1 : -1));
    const named = reportMonthFromFileName(batch.fileName);
    const month = q.month ?? (named && months.some((m) => m.month === named) ? named : (months[0]?.month ?? null));
    if (!month) return { uploads, batch, months, month: null, options, ...empty };

    const rows = await this.prisma.collectionReportLine.findMany({
      where: { batchId: batch.id, month, excluded: false },
      orderBy: [{ orDate: 'desc' }, { sourceRowNo: 'asc' }],
    });
    // The upload's credit memos on these lines (same invoice and item), whatever month their CM date is in.
    const memos = await this.prisma.collectionCreditMemo.findMany({
      where: { batchId: batch.id, invoiceNo: { in: [...new Set(rows.map((r) => r.invoiceNo))] } },
      orderBy: [{ cmDate: 'asc' }, { cmNo: 'asc' }],
      select: { invoiceNo: true, itemNumber: true, cmNo: true, cmDate: true },
    });
    const memosByLine = new Map<string, { cmNo: string; cmDate: string }[]>();
    for (const m of memos) {
      const k = `${m.invoiceNo}${m.itemNumber}`;
      const list = memosByLine.get(k) ?? memosByLine.set(k, []).get(k)!;
      if (!list.some((x) => x.cmNo === m.cmNo)) list.push({ cmNo: m.cmNo, cmDate: isoDate(m.cmDate) });
    }
    const creditMemosOf = (invoiceNo: string, itemNumber: string) => memosByLine.get(`${invoiceNo}${itemNumber}`) ?? [];
    const inputs = rows.map((r) => {
      const cells = reportCells(
        {
          invoiceDate: isoDate(r.invoiceDate),
          invoiceNo: r.invoiceNo,
          customerName: r.customerName,
          itemNumber: r.itemNumber,
          itemDescription: r.itemDescription,
          quantity: r.quantity.toString(),
          amount: r.amount.toString(),
          orDate: isoDate(r.orDate),
          orNo: r.orNo,
          salesman: r.salesman,
          priceList: r.priceList,
          adjQuantity: wire(r.adjQuantity),
          adjAmount: wire(r.adjAmount),
        },
        [],
      );
      return {
        id: r.id,
        invoiceDate: cells.invoiceDate,
        invoiceNo: r.invoiceNo,
        customerName: r.customerName,
        itemNumber: cells.itemNumber,
        itemDescription: r.itemDescription,
        liters: cells.volume,
        amount: cells.amount,
        collectionDate: cells.orDate,
        orNo: r.orNo,
        tpfNo: r.tpfNo,
        scCode: r.scCode,
        overrides: {
          creditApproved: r.creditApproved,
          discounts: (r.discountOverrides ?? null) as WorksheetOverrides['discounts'],
          srpPerLiter: r.srpOverride ? toD(r.srpOverride).toFixed() : null,
          noPriceCommission: r.noPriceCommission,
          cmDeduction: r.cmDeduction ? toD(r.cmDeduction).toFixed() : null,
        },
        creditMemos: creditMemosOf(r.invoiceNo, r.itemNumber),
        resolution: r.resolvedReason ? { reason: r.resolvedReason, by: r.resolvedById, at: r.resolvedAt?.toISOString() ?? '' } : null,
      };
    });
    // Who resolved: their email, not their id.
    const resolverIds = [...new Set(inputs.flatMap((l) => (l.resolution?.by ? [l.resolution.by] : [])))];
    const resolvers = new Map((await this.prisma.user.findMany({ where: { id: { in: resolverIds } }, select: { id: true, email: true } })).map((u) => [u.id, u.email]));
    for (const l of inputs) if (l.resolution?.by) l.resolution.by = resolvers.get(l.resolution.by) ?? null;

    const customerKeys = [...new Set(inputs.map((l) => nameKey(l.customerName)))];
    const productKeys = [...new Set(inputs.map((l) => l.itemNumber.toUpperCase()))];
    const tpfKeys = [...new Set(inputs.flatMap((l) => (l.tpfNo ? [l.tpfNo.toUpperCase()] : [])))];
    const scKeys = [...new Set(inputs.flatMap((l) => (l.scCode ? [l.scCode.toUpperCase()] : [])))];
    const [customers, pricelists, ruleVersions, settings, tpfs, scs] = await Promise.all([
      this.prisma.customerAccount.findMany({ where: { nameKey: { in: customerKeys } }, include: { versions: { orderBy: { effectiveFrom: 'asc' } } } }),
      this.prisma.channelPricelist.findMany({ orderBy: { effectiveFrom: 'asc' }, include: { items: { where: { productKey: { in: productKeys } } } } }),
      this.prisma.commissionRuleVersion.findMany({ orderBy: { effectiveFrom: 'asc' } }),
      this.prisma.engineSetting.findMany({ where: { key: { in: [...TERM_KEYS] } }, orderBy: { effectiveFrom: 'asc' } }),
      this.prisma.tpfAgreement.findMany({ where: { tpfKey: { in: tpfKeys } } }),
      this.prisma.specialCommission.findMany({ where: { scKey: { in: scKeys } } }),
    ]);

    const customerByKey = new Map(customers.map((c) => [c.nameKey, c]));
    const rules = ruleVersions.map((v) => ({ effectiveFrom: v.effectiveFrom, rules: CommissionRules.parse(v.rules) }));
    const settingVersions = (key: (typeof TERM_KEYS)[number]) => settings.filter((s) => s.key === key);
    if (TERM_KEYS.some((k) => settingVersions(k).length === 0)) {
      throw new ConflictException('The term limits and grace period aren’t set up (Settings → engine settings: graceDays, buckets)');
    }
    const termsFor = (date: string): WorksheetTerms => ({
      graceDays: Number(inForce(settingVersions('graceDays'), date)!.value),
      buckets: inForce(settingVersions('buckets'), date)!.value as unknown as WorksheetTerms['buckets'],
    });
    const tpfByKey = new Map(tpfs.map((t) => [t.tpfKey, t]));
    const scByKey = new Map(scs.map((s) => [s.scKey, s]));
    const itemsByPricelist = new Map(pricelists.map((p) => [p.id, new Map(p.items.map((i) => [i.productKey, i]))]));

    const lines = inputs.map((l) => {
      const version = inForce(customerByKey.get(nameKey(l.customerName))?.versions ?? [], l.invoiceDate);
      const customer: WorksheetCustomer | null = version
        ? { channel: version.channel, asCode: version.asCode, ssCode: version.ssCode, smCode: version.smCode, structure: version.structure, commissionType: version.commissionType }
        : null;
      const pricelist = inForce(pricelists, l.invoiceDate);
      const item = pricelist ? itemsByPricelist.get(pricelist.id)?.get(l.itemNumber.toUpperCase()) : undefined;
      const srpPerLiter = item
        ? (Object.fromEntries(
            CHANNELS.map((ch) => {
              const prices = Object.fromEntries(CHANNELS.map((c) => [c, wire(item[`price${c}`])])) as Record<Channel, string | null>;
              return [ch, pricePerLiter({ prices, litersPerPackage: wire(item.litersPerPackage), perLiterTyped: perLiterTypedOf(item.perLiterTyped) }, ch)];
            }),
          ) as Record<Channel, string | null>)
        : null;
      const tpf = l.tpfNo ? tpfByKey.get(l.tpfNo.toUpperCase()) : undefined;
      const sc = l.scCode ? scByKey.get(l.scCode.toUpperCase()) : undefined;
      const ctx: WorksheetContext = {
        rules: inForce(rules, l.invoiceDate)?.rules ?? WORKBOOK_COMMISSION_RULES,
        terms: termsFor(l.invoiceDate),
        customer,
        srpPerLiter,
        tpf: tpf ? { tpfNo: tpf.tpfNo, tpCode: tpf.tpCode, amountPerLiter: wire(tpf.amountPerLiter), active: tpf.active } : null,
        sc: sc ? { scCode: sc.scCode, personCode: sc.personCode, amountPerLiter: wire(sc.amountPerLiter), active: sc.active } : null,
      };
      return computeWorksheetLine(l, ctx);
    });

    return {
      uploads,
      batch,
      months,
      month,
      setup: { customers: await this.prisma.customerAccount.count(), pricelists: pricelists.length, ruleVersions: ruleVersions.length },
      lines,
      summary: summarizeWorksheet(lines),
      options,
    };
  }

  /**
   * The upload and month asked for (the page's) as an Excel or PDF file, or only one agent code's lines and total
   * when `role` and `code` are given: see worksheet-export.ts and worksheet-pdf.ts. "Prepared by" carries the name of
   * the account downloading it (accountName: its name, else its linked person's); with neither, the line is left blank
   * (never the email).
   */
  async exportFile(q: WorksheetExportQuery, format: FileFormat, user: RequestUser): Promise<{ fileName: string; buffer: Buffer }> {
    const [v, account] = await Promise.all([this.view(q), this.prisma.user.findUnique({ where: { id: user.id }, include: { person: true } })]);
    if (!v.month) throw new NotFoundException('There are no commission worksheet lines to download');
    const by = (account && accountName(account)) ?? undefined;
    if (q.role && q.code) {
      const p = v.summary.payees.find((x) => x.role === q.role && x.code === q.code);
      if (!p) throw new NotFoundException(`${q.code} isn't paid as ${q.role} in ${reportSheetName(v.month)}`);
      return { fileName: agentFileName(v.month, p, format), buffer: format === 'pdf' ? await agentPdf(v, p, by) : await agentWorkbook(v, p, by) };
    }
    return { fileName: worksheetFileName(v.month, format), buffer: format === 'pdf' ? await worksheetPdf(v, by) : await worksheetWorkbook(v, by) };
  }

  private async options(): Promise<WorksheetView['options']> {
    const [tpfs, scs] = await Promise.all([
      this.prisma.tpfAgreement.findMany({ where: { active: true }, orderBy: { tpfNo: 'asc' } }),
      this.prisma.specialCommission.findMany({ where: { active: true }, orderBy: { scCode: 'asc' } }),
    ]);
    return {
      tpfs: tpfs.map((t) => ({ tpfNo: t.tpfNo, tpCode: t.tpCode, amountPerLiter: wire(t.amountPerLiter), type: t.type, customerName: t.customerName, invoiceNo: t.invoiceNo })),
      scs: scs.map((s) => ({ scCode: s.scCode, personCode: s.personCode, amountPerLiter: wire(s.amountPerLiter), description: s.description })),
    };
  }

  /** Sets Finance's manual columns on many lines. A TPF no. / SC code must be in its listing. */
  async setInputs(dto: SetWorksheetInputsDto, user: RequestUser) {
    if (dto.tpfNo && !(await this.prisma.tpfAgreement.findUnique({ where: { tpfKey: dto.tpfNo } }))) {
      throw new BadRequestException(`TPF no. ${dto.tpfNo} isn’t in the TPF Listing`);
    }
    if (dto.scCode && !(await this.prisma.specialCommission.findUnique({ where: { scKey: dto.scCode } }))) {
      throw new BadRequestException(`SC code ${dto.scCode} isn’t in the Special Comm Listing`);
    }
    const select = { id: true, tpfNo: true, scCode: true, creditApproved: true, discountOverrides: true, srpOverride: true, noPriceCommission: true, cmDeduction: true, resolvedReason: true } as const;
    const before = await this.prisma.collectionReportLine.findMany({ where: { id: { in: dto.lineIds } }, select });
    if (before.length !== dto.lineIds.length) throw new BadRequestException('Some of those lines no longer exist. Reload the worksheet.');

    const data: Prisma.CollectionReportLineUpdateManyMutationInput = {};
    if (dto.tpfNo !== undefined) data.tpfNo = dto.tpfNo;
    if (dto.scCode !== undefined) data.scCode = dto.scCode;
    if (dto.creditApproved !== undefined) data.creditApproved = dto.creditApproved;
    if (dto.srpPerLiter !== undefined) data.srpOverride = dto.srpPerLiter === null ? null : new Prisma.Decimal(dto.srpPerLiter);
    if (dto.noPriceCommission !== undefined) data.noPriceCommission = dto.noPriceCommission ?? false;
    if (dto.cmDeduction !== undefined) data.cmDeduction = dto.cmDeduction === null ? null : new Prisma.Decimal(dto.cmDeduction);
    if (dto.resolveReason !== undefined) {
      data.resolvedReason = dto.resolveReason;
      data.resolvedById = dto.resolveReason === null ? null : user.id;
      data.resolvedAt = dto.resolveReason === null ? null : new Date();
    }

    await this.prisma.$transaction(async (tx) => {
      if (Object.keys(data).length) await tx.collectionReportLine.updateMany({ where: { id: { in: dto.lineIds } }, data });
      // Discount flags merge into each line's own overrides (null = back to automatic).
      if (dto.discounts && Object.keys(dto.discounts).length) {
        for (const b of before) {
          const merged = { ...((b.discountOverrides ?? {}) as Record<string, boolean>) };
          for (const [k, val] of Object.entries(dto.discounts)) {
            if (val === null) delete merged[k];
            else if (val !== undefined) merged[k] = val;
          }
          await tx.collectionReportLine.update({ where: { id: b.id }, data: { discountOverrides: Object.keys(merged).length ? merged : Prisma.DbNull } });
        }
      }
      await this.audit.log(
        { userId: user.id, action: 'worksheet.inputs', entity: 'CollectionReportLine', entityId: dto.lineIds.length === 1 ? dto.lineIds[0] : null, before, after: { ...dto } },
        tx,
      );
    });
    return { updated: before.length };
  }
}

@Controller('commission-worksheet')
export class WorksheetController {
  constructor(private readonly svc: WorksheetService) {}

  @Get()
  @RequirePermission('commission:read')
  view(@Query(new ZodPipe(WorksheetQuery)) q: WorksheetQuery) {
    return this.svc.view(q);
  }

  /** Download Excel (the month, or one agent code with role + code): Finance and Admin only, like the worksheet. */
  @Get('export.xlsx')
  @RequirePermission('commission:read')
  async exportXlsx(@Query(new ZodPipe(WorksheetExportQuery)) q: WorksheetExportQuery, @CurrentUser() u: RequestUser, @Res() res: Response) {
    const { fileName, buffer } = await this.svc.exportFile(q, 'xlsx', u);
    sendXlsx(res, fileName, buffer);
  }

  /** Download PDF (the month, or one agent code with role + code): Finance and Admin only, like the worksheet. */
  @Get('export.pdf')
  @RequirePermission('commission:read')
  async exportPdf(@Query(new ZodPipe(WorksheetExportQuery)) q: WorksheetExportQuery, @CurrentUser() u: RequestUser, @Res() res: Response) {
    const { fileName, buffer } = await this.svc.exportFile(q, 'pdf', u);
    sendPdf(res, fileName, buffer);
  }

  @Patch('lines')
  @RequirePermission('commission:write')
  setInputs(@Body(new ZodPipe(SetWorksheetInputsDto)) dto: SetWorksheetInputsDto, @CurrentUser() u: RequestUser) {
    return this.svc.setInputs(dto, u);
  }
}

@Module({ controllers: [WorksheetController], providers: [WorksheetService] })
export class WorksheetModule {}
