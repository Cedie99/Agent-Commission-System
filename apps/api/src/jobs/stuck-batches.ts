/**
 * Inline jobs (Vercel) die with their function: an upload whose reading was cut off at maxDuration (800 s) would stay
 * UPLOADED / VALIDATING for ever. Listing or opening uploads marks those FAILED, so Finance sees it and can upload again.
 * pg-boss (a long-running server) expires its own jobs, so this only runs with inline jobs.
 */
import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../common/prisma.service';
import { INLINE_JOBS } from './jobs.service';

/** Longer than the function's maxDuration (vercel.json), so a job still running is never touched. */
const STUCK_AFTER_MS = 15 * 60_000;
const CHECK_EVERY_MS = 30_000;
let lastCheck = 0;

export async function failStuckBatches(prisma: PrismaService): Promise<void> {
  if (!INLINE_JOBS || Date.now() - lastCheck < CHECK_EVERY_MS) return;
  lastCheck = Date.now();
  const errors = [
    { rowNo: 0, message: 'Reading this file was cut off: it took longer than the server allows (about 13 minutes). Upload it again; if it keeps happening, split the file.' },
  ] as unknown as Prisma.InputJsonValue;
  await prisma.importBatch.updateMany({
    where: { status: { in: ['UPLOADED', 'VALIDATING'] }, updatedAt: { lt: new Date(Date.now() - STUCK_AFTER_MS) } },
    data: { status: 'FAILED', errors },
  });
}
