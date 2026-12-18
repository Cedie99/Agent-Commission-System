/**
 * Commission worksheet → Import Finance's inputs: copies Finance's manual columns (TPF NO., SC CODE, credit approval,
 * discount flags, a blanked price excess) from the Commission Computation sheet of a master data upload onto the
 * matching lines of a deposit collection upload, for the months Finance already computed in Excel. The matching and
 * the plan are pure (packages/shared/src/finance-inputs.ts); this reads, guards paid commission, writes and audits.
 */
import { BadRequestException, Body, Controller, Get, Injectable, Module, NotFoundException, Post } from '@nestjs/common';
import { Prisma, type CollectionReportLine } from '@prisma/client';
import {
  drOnlyApplies,
  FinanceInputsBody,
  paidSharesAltered,
  planFinanceInputs,
  type DiscountKey,
  type FinanceInputsChange,
  type FinanceInputsLine,
  type FinanceInputsPreview,
  type FinanceInputsResult,
  type FinanceInputsSource,
} from '@ocs/shared';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, RequirePermission, type RequestUser } from '../common/auth';
import { PrismaService } from '../common/prisma.service';
import { ZodPipe } from '../common/zod.pipe';
import type { MasterImportMeta } from '../master-data/import';
import { describeShare, paidSharesOf } from './payout-lock';
import { lineKeyOf, WorksheetModule, WorksheetService } from './worksheet.module';

const SAMPLE = 200;

/** A line with the change applied (what the paid-commission guard recomputes, and what is written). */
function applied(r: CollectionReportLine, c: FinanceInputsChange): CollectionReportLine {
  return {
    ...r,
    tpfNo: c.tpfNo !== undefined ? c.tpfNo : r.tpfNo,
    scCode: c.scCode !== undefined ? c.scCode : r.scCode,
    creditApproved: c.creditApproved !== undefined ? c.creditApproved : r.creditApproved,
    discountOverrides: (c.discounts !== undefined ? c.discounts : r.discountOverrides) as CollectionReportLine['discountOverrides'],
    noPriceCommission: c.noPriceCommission !== undefined ? c.noPriceCommission : r.noPriceCommission,
  };
}

@Injectable()
export class FinanceInputsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly worksheet: WorksheetService,
    private readonly audit: AuditService,
  ) {}

  /** Master data uploads whose workbook had the Commission Computation sheet, newest first. */
  async sources(): Promise<FinanceInputsSource[]> {
    const batches = await this.prisma.importBatch.findMany({
      where: { type: 'MASTER_DATA', masterMeta: { path: ['financeInputs'], not: Prisma.AnyNull } },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: { id: true, fileName: true, createdAt: true, masterMeta: true },
    });
    return batches.map((b) => ({ id: b.id, fileName: b.fileName, createdAt: b.createdAt.toISOString(), rows: (b.masterMeta as unknown as MasterImportMeta).financeInputs?.length ?? 0 }));
  }

  /** The plan for `batchId` from `sourceId`, with the lines whose paid commission it would alter set apart. */
  private async plan(body: FinanceInputsBody) {
    const src = await this.prisma.importBatch.findUnique({ where: { id: body.sourceId } });
    const finance = src?.type === 'MASTER_DATA' ? (src.masterMeta as unknown as MasterImportMeta | null)?.financeInputs : undefined;
    if (!src || !finance) throw new NotFoundException('That master data upload has no Commission Computation sheet');
    const batch = await this.prisma.importBatch.findUnique({ where: { id: body.batchId }, select: { type: true } });
    if (batch?.type !== 'COLLECTIONS') throw new BadRequestException('Choose a deposit collection upload');

    // Only the upload's lines on Finance's invoices (an upload holds every month).
    const invoices = [...new Set(finance.map((f) => f.invoiceNo))];
    const rows: CollectionReportLine[] = [];
    for (let i = 0; i < invoices.length; i += 5000) {
      rows.push(...(await this.prisma.collectionReportLine.findMany({ where: { batchId: body.batchId, excluded: false, invoiceNo: { in: invoices.slice(i, i + 5000), mode: 'insensitive' } } })));
    }
    const { computed } = await this.worksheet.computeLines(rows);
    const byId = new Map(computed.map((l) => [l.id, l]));
    const lines: FinanceInputsLine[] = rows.map((r) => {
      const l = byId.get(r.id)!;
      return {
        id: r.id,
        invoiceNo: r.invoiceNo,
        itemNumber: r.itemNumber,
        orNo: r.orNo,
        liters: l.liters,
        totalSales: l.totalSales,
        pricing: l.pricing,
        automaticDiscounts: { DR_ONLY: drOnlyApplies(r.invoiceNo), PREPAID: l.term === 'PREPAID', FCL: false, REGULAR_FCL: false },
        current: {
          tpfNo: r.tpfNo,
          scCode: r.scCode,
          creditApproved: r.creditApproved,
          discounts: (r.discountOverrides ?? null) as Partial<Record<DiscountKey, boolean>> | null,
          noPriceCommission: r.noPriceCommission,
        },
      };
    });
    const [tpfs, scs] = await Promise.all([this.prisma.tpfAgreement.findMany({ select: { tpfKey: true } }), this.prisma.specialCommission.findMany({ select: { scKey: true } })]);
    const plan = planFinanceInputs(finance, lines, { tpf: new Set(tpfs.map((t) => t.tpfKey.toUpperCase())), sc: new Set(scs.map((s) => s.scKey.toUpperCase())) });

    // Commission already paid can't change: recompute the changed lines that hold a paid share.
    const rowById = new Map(rows.map((r) => [r.id, r]));
    const paid = await paidSharesOf(this.prisma, plan.changes.map((c) => lineKeyOf(rowById.get(c.lineId)!)));
    const withPaid = plan.changes.filter((c) => paid.has(lineKeyOf(rowById.get(c.lineId)!)));
    const paidSkipped = new Map<string, string>();
    if (withPaid.length) {
      const { computed: after } = await this.worksheet.computeLines(withPaid.map((c) => applied(rowById.get(c.lineId)!, c)));
      for (const l of after) {
        const altered = paidSharesAltered(l, paid.get(l.lineKey!) ?? []);
        if (altered.length) paidSkipped.set(l.id, altered.map(describeShare).join('; '));
      }
    }
    const src2: FinanceInputsSource = { id: src.id, fileName: src.fileName, createdAt: src.createdAt.toISOString(), rows: finance.length };
    return { plan, rowById, paidSkipped, source: src2 };
  }

  async preview(body: FinanceInputsBody): Promise<FinanceInputsPreview> {
    const { plan, paidSkipped, source } = await this.plan(body);
    const { changes, unmatched, ...rest } = plan;
    const changing = changes.filter((c) => !paidSkipped.has(c.lineId));
    return {
      ...rest,
      source,
      changing: changing.length,
      sample: changing.slice(0, SAMPLE),
      unmatchedCount: unmatched.length,
      unmatched: unmatched.slice(0, SAMPLE),
      paidSkipped: changes.filter((c) => paidSkipped.has(c.lineId)).map((c) => ({ invoiceNo: c.invoiceNo, itemNumber: c.itemNumber, reason: paidSkipped.get(c.lineId)! })),
    };
  }

  async apply(body: FinanceInputsBody, user: RequestUser): Promise<FinanceInputsResult> {
    const { plan, rowById, paidSkipped, source } = await this.plan(body);
    const changes = plan.changes.filter((c) => !paidSkipped.has(c.lineId));
    await this.prisma.$transaction(
      async (tx) => {
        for (const c of changes) {
          const data: Prisma.CollectionReportLineUpdateInput = {};
          if (c.tpfNo !== undefined) data.tpfNo = c.tpfNo;
          if (c.scCode !== undefined) data.scCode = c.scCode;
          if (c.creditApproved !== undefined) data.creditApproved = c.creditApproved;
          if (c.discounts !== undefined) data.discountOverrides = c.discounts ?? Prisma.DbNull;
          if (c.noPriceCommission !== undefined) data.noPriceCommission = c.noPriceCommission;
          await tx.collectionReportLine.update({ where: { id: c.lineId }, data });
        }
        await this.audit.log(
          {
            userId: user.id,
            action: 'worksheet.financeInputs',
            entity: 'ImportBatch',
            entityId: body.batchId,
            before: changes.map((c) => {
              const r = rowById.get(c.lineId)!;
              return { id: r.id, tpfNo: r.tpfNo, scCode: r.scCode, creditApproved: r.creditApproved, discountOverrides: r.discountOverrides, noPriceCommission: r.noPriceCommission };
            }),
            after: { source: { id: source.id, fileName: source.fileName }, counts: plan.counts, paidSkipped: paidSkipped.size, changes },
          },
          tx,
        );
      },
      { timeout: 300_000 },
    );
    return { updated: changes.length, paidSkipped: paidSkipped.size };
  }
}

@Controller('commission-worksheet/finance-inputs')
export class FinanceInputsController {
  constructor(private readonly svc: FinanceInputsService) {}

  @Get('sources')
  @RequirePermission('commission:read')
  sources() {
    return this.svc.sources();
  }

  @Post('preview')
  @RequirePermission('commission:write')
  preview(@Body(new ZodPipe(FinanceInputsBody)) body: FinanceInputsBody) {
    return this.svc.preview(body);
  }

  @Post('apply')
  @RequirePermission('commission:write')
  apply(@Body(new ZodPipe(FinanceInputsBody)) body: FinanceInputsBody, @CurrentUser() u: RequestUser) {
    return this.svc.apply(body, u);
  }
}

@Module({ imports: [WorksheetModule], controllers: [FinanceInputsController], providers: [FinanceInputsService] })
export class FinanceInputsModule {}
