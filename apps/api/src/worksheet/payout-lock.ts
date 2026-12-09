/** Payout register reads used by the worksheet, the Payouts page and imports (so none of them imports another). */
import type { Prisma } from '@prisma/client';
import { D, weekOf, ZERO, type ComponentAmounts, type Decimal, type PaidShare, type PayoutBatch, type WorksheetPayeeRole } from '@ocs/shared';
import { isoDate, toD } from '../common/convert';
import type { PrismaService } from '../common/prisma.service';

export const PAYOUT_INCLUDE = { _count: { select: { shares: true } } } as const;
export type PayoutRecord = Prisma.CommissionPayoutGetPayload<{ include: typeof PAYOUT_INCLUDE }>;

/** Payout batches as the Payouts page and the worksheet show them, with their agents. */
export async function payoutBatchViews(prisma: PrismaService, batches: readonly PayoutRecord[]): Promise<PayoutBatch[]> {
  if (!batches.length) return [];
  const ids = batches.map((b) => b.id);
  const [agentRows, users] = await Promise.all([
    prisma.commissionPayoutShare.groupBy({ by: ['payoutId', 'role', 'code'], where: { payoutId: { in: ids } }, _sum: { amount: true } }),
    prisma.user.findMany({ where: { id: { in: [...new Set(batches.map((b) => b.lockedById))] } }, select: { id: true, email: true } }),
  ]);
  const email = new Map(users.map((u) => [u.id, u.email]));
  return batches.map((p) => {
    const agents = agentRows
      .filter((a) => a.payoutId === p.id)
      .map((a) => ({ label: `${a.role} ${a.code}`, amount: a._sum.amount ? toD(a._sum.amount) : ZERO }))
      .sort((a, b) => b.amount.comparedTo(a.amount) || a.label.localeCompare(b.label));
    return {
      id: p.id,
      month: p.month,
      batchId: p.batchId,
      fileName: p.fileName,
      total: toD(p.total).toFixed(2),
      agentCount: p.agentCount,
      lineCount: p.lineCount,
      shares: p._count.shares,
      agents: agents.map((a) => a.label),
      note: p.note,
      lockedBy: email.get(p.lockedById) ?? null,
      lockedAt: p.lockedAt.toISOString(),
      period: p.periodStart ? { ...weekOf(isoDate(p.periodStart)), collectedFrom: isoDate(p.collectedFrom ?? p.periodStart) } : null,
    };
  });
}

/** Every saved share of these invoice lines, by line key. */
export async function paidSharesOf(prisma: PrismaService, lineKeys: readonly string[]): Promise<Map<string, PaidShare[]>> {
  const out = new Map<string, PaidShare[]>();
  const keys = [...new Set(lineKeys)];
  for (let i = 0; i < keys.length; i += 5000) {
    const rows = await prisma.commissionPayoutShare.findMany({
      where: { lineKey: { in: keys.slice(i, i + 5000) } },
      select: { lineKey: true, month: true, role: true, code: true, amount: true, components: true, payout: { select: { id: true, lockedAt: true } } },
    });
    for (const r of rows) {
      const list = out.get(r.lineKey) ?? out.set(r.lineKey, []).get(r.lineKey)!;
      list.push({
        payoutId: r.payout.id,
        // The line's month when it was paid (a weekly batch pays lines of several months).
        month: r.month,
        lockedAt: r.payout.lockedAt.toISOString(),
        role: r.role as WorksheetPayeeRole,
        code: r.code,
        amount: toD(r.amount).toFixed(2),
        components: r.components as ComponentAmounts,
      });
    }
  }
  return out;
}

/** "AS JKOS (December 2026 batch, locked 2026-12-05)" for refusal messages. */
export const describeShare = (s: PaidShare) => `${s.role} ${s.code} (paid from ${s.month}, locked ${s.lockedAt.slice(0, 10)})`;

export const sumAmounts = (amounts: readonly string[]): Decimal => amounts.reduce((t, a) => t.plus(D(a)), ZERO);
