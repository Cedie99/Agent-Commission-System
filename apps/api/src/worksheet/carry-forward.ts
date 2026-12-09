/**
 * Carrying Finance's work forward to a new deposit collection upload. Every ERIC6 report repeats the earlier months,
 * so without this a month gives different results depending on the upload it's opened in. When an upload is read,
 * each of its lines takes Finance's manual columns (TPF no., SC code, credit approval, discount flags, SRP override,
 * no price commission, credit memo deduction, resolved exception, "not the same line" confirmation) and deposit report
 * adjustments (quantity, amount, exclusion, note) from the **latest earlier upload with the same invoice line**
 * (`invoiceLineKey`). Only Finance's own entries are copied; the line records where they came from (carriedFromBatchId).
 */
import { Prisma, type CollectionReportLine } from '@prisma/client';
import type { PrismaService } from '../common/prisma.service';
import { lineKeyOf } from './worksheet.module';

/** Lines with anything Finance entered by hand. */
const ENTERED: Prisma.CollectionReportLineWhereInput = {
  OR: [
    { tpfNo: { not: null } },
    { scCode: { not: null } },
    { creditApproved: { not: null } },
    { discountOverrides: { not: Prisma.DbNull } },
    { srpOverride: { not: null } },
    { noPriceCommission: true },
    { cmDeduction: { not: null } },
    { resolvedReason: { not: null } },
    { paidBeforeCleared: true },
    { adjQuantity: { not: null } },
    { adjAmount: { not: null } },
    { excluded: true },
    { note: { not: null } },
  ],
};

/** What is copied from the earlier line. */
const carried = (s: CollectionReportLine): Prisma.CollectionReportLineUpdateInput => ({
  tpfNo: s.tpfNo,
  scCode: s.scCode,
  creditApproved: s.creditApproved,
  discountOverrides: s.discountOverrides === null ? Prisma.DbNull : (s.discountOverrides as Prisma.InputJsonValue),
  srpOverride: s.srpOverride,
  noPriceCommission: s.noPriceCommission,
  cmDeduction: s.cmDeduction,
  resolvedReason: s.resolvedReason,
  resolvedById: s.resolvedById,
  resolvedAt: s.resolvedAt,
  paidBeforeCleared: s.paidBeforeCleared,
  adjQuantity: s.adjQuantity,
  adjAmount: s.adjAmount,
  excluded: s.excluded,
  note: s.note,
  adjustedById: s.adjustedById,
  adjustedAt: s.adjustedAt,
  carriedFromBatchId: s.batchId,
});

export interface CarryForwardResult {
  lines: number;
  sources: { batchId: string; fileName: string; lines: number }[];
}

/** Copies Finance's entries onto the lines of `batchId` from the latest earlier upload with the same invoice line. */
export async function carryForward(prisma: PrismaService, batchId: string): Promise<CarryForwardResult> {
  const batch = await prisma.importBatch.findUniqueOrThrow({ where: { id: batchId }, select: { createdAt: true } });
  const earlier = await prisma.importBatch.findMany({
    where: { type: 'COLLECTIONS', id: { not: batchId }, createdAt: { lt: batch.createdAt } },
    select: { id: true, fileName: true },
    orderBy: { createdAt: 'desc' },
  });
  if (!earlier.length) return { lines: 0, sources: [] };
  const rank = new Map(earlier.map((b, i) => [b.id, i]));

  // The latest earlier entry for each invoice line.
  const entered = await prisma.collectionReportLine.findMany({ where: { batchId: { in: earlier.map((b) => b.id) }, ...ENTERED } });
  const best = new Map<string, CollectionReportLine>();
  for (const r of entered) {
    const k = lineKeyOf(r);
    const cur = best.get(k);
    if (!cur || rank.get(r.batchId)! < rank.get(cur.batchId)!) best.set(k, r);
  }
  if (!best.size) return { lines: 0, sources: [] };

  const targets = await prisma.collectionReportLine.findMany({
    where: { batchId },
    select: { id: true, customerName: true, invoiceNo: true, invoiceDate: true, itemNumber: true, quantity: true, amount: true },
  });
  const updates = targets.flatMap((t) => {
    const s = best.get(lineKeyOf(t));
    return s ? [{ id: t.id, source: s }] : [];
  });
  for (let i = 0; i < updates.length; i += 500) {
    await prisma.$transaction(updates.slice(i, i + 500).map((u) => prisma.collectionReportLine.update({ where: { id: u.id }, data: carried(u.source) })));
  }
  const bySource = new Map<string, number>();
  for (const u of updates) bySource.set(u.source.batchId, (bySource.get(u.source.batchId) ?? 0) + 1);
  return {
    lines: updates.length,
    sources: earlier.filter((b) => bySource.has(b.id)).map((b) => ({ batchId: b.id, fileName: b.fileName, lines: bySource.get(b.id)! })),
  };
}
