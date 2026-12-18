/**
 * The names on the commission worksheet's downloaded files (FILE_SIGNATURES_KEY in @ocs/shared): one EngineSetting row,
 * set on the Settings page. Its history is in AuditLog.
 */
import { FILE_SIGNATURES_KEY, FileSignaturesDto, type FileSignatures } from '@ocs/shared';
import { dateFromIso } from '../common/convert';
import type { PrismaService } from '../common/prisma.service';
import type { SignatureNames } from '../common/signature-names';
import { accountName } from '../users/rules';

/** The names don't depend on the month, so the one row has a fixed date. */
export const FILE_SIGNATURES_FROM = dateFromIso('2000-01-01');

export async function readFileSignatures(prisma: PrismaService): Promise<FileSignatures> {
  const row = await prisma.engineSetting.findFirst({ where: { key: FILE_SIGNATURES_KEY }, orderBy: { effectiveFrom: 'desc' } });
  const saved = FileSignaturesDto.safeParse(row?.value ?? {});
  return saved.success ? saved.data : { preparedBy: null, approvedBy: null };
}

/** The saved names; with no Prepared by saved, the downloading account's own name (never its email). */
export function pickSignatureNames(saved: FileSignatures, account: string | null): SignatureNames {
  return { preparedBy: saved.preparedBy ?? account ?? undefined, approvedBy: saved.approvedBy ?? undefined };
}

/** The names for a file downloaded by `userId`. */
export async function signatureNames(prisma: PrismaService, userId: string): Promise<SignatureNames> {
  const [saved, account] = await Promise.all([readFileSignatures(prisma), prisma.user.findUnique({ where: { id: userId }, include: { person: true } })]);
  return pickSignatureNames(saved, account ? accountName(account) : null);
}
