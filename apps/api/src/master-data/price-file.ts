/**
 * The company's monthly price list file (e.g. "SEPT 2026 PRICELIST.xlsx") → a new Channel pricelist version. Finance
 * uploads it for a preview (what changes, what is new, what is left out and why), then sends the same file again to
 * create the version. Nothing is saved by a preview. The rules are in packages/shared/src/price-list-file.ts.
 *
 * The file is ~3 MB, read in memory (merged cells then hold their merge's value, which the sheets' layout relies on)
 * in about 2 seconds, so both steps run in the request rather than as a job.
 */
import { BadRequestException, Body, ConflictException, Controller, HttpCode, Injectable, NotFoundException, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Prisma } from '@prisma/client';
import ExcelJS from 'exceljs';
import { createHash } from 'node:crypto';
import {
  planPriceFile,
  PRICE_FILE_CHANNELS,
  PRICE_FILE_NOTES,
  priceFileDate,
  PriceFileImportDto,
  PriceFilePreviewDto,
  pricelistItemFromInput,
  type PriceFileChange,
  type PriceFileImportResult,
  type PriceFilePreview,
  type PriceFileSheet,
} from '@ocs/shared';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, RequirePermission, type RequestUser } from '../common/auth';
import { dateFromIso, isoDate } from '../common/convert';
import { PrismaService } from '../common/prisma.service';
import { ZodPipe } from '../common/zod.pipe';
import { ListsService, pricelistItemInput, pricelistItemRow } from './lists';
import { toCells } from './reader';
import { RulesService } from './rules';

const MAX_MB = 20;
/** AuditService keeps only the length of a list longer than this. */
const AUDIT_LIST_MAX = 200;

/** Every sheet's rows ([row number, cells from column A]), merged cells holding their merge's value. */
export async function readPriceFile(buffer: Buffer): Promise<PriceFileSheet[]> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  return wb.worksheets.map((ws) => {
    const rows: [number, unknown[]][] = [];
    ws.eachRow({ includeEmpty: false }, (row, n) => rows.push([n, toCells(row.values as unknown[])]));
    return { name: ws.name, rows };
  });
}

const filePrices = (c: PriceFileChange) => Object.fromEntries(PRICE_FILE_CHANNELS.map((ch) => [ch, c.item.prices[ch]]));

@Injectable()
export class PriceFileService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly rules: RulesService,
    private readonly lists: ListsService,
  ) {}

  /** Item code → one of its item descriptions on the deposit reports ("CRONUS AC 32 P18"). */
  private async invoiceDescriptions(): Promise<Map<string, string>> {
    const rows = await this.prisma.collectionReportLine.groupBy({ by: ['itemNumber'], _min: { itemDescription: true } });
    const out = new Map<string, string>();
    for (const r of rows) {
      const key = r.itemNumber.trim().toUpperCase();
      const d = r._min.itemDescription;
      const had = out.get(key);
      if (d && (had === undefined || d < had)) out.set(key, d);
    }
    return out;
  }

  private async compute(file: Express.Multer.File | undefined, copyFromId: string | undefined, effectiveFrom: string | undefined) {
    if (!file?.buffer?.length) throw new BadRequestException('Choose the price list file (.xlsx)');
    let sheets: PriceFileSheet[];
    try {
      sheets = await readPriceFile(file.buffer);
    } catch {
      throw new BadRequestException(`"${file.originalname}" can't be read as an Excel workbook (.xlsx)`);
    }
    const base = copyFromId
      ? await this.prisma.channelPricelist.findUnique({ where: { id: copyFromId }, include: { items: true } })
      : await this.prisma.channelPricelist.findFirst({ orderBy: { effectiveFrom: 'desc' }, include: { items: true } });
    if (copyFromId && !base) throw new NotFoundException('The pricelist to start from no longer exists');
    const fileDate = priceFileDate(sheets, file.originalname);
    const date = effectiveFrom ?? fileDate ?? isoDate(new Date());
    const { rules } = await this.rules.rulesFor(date);
    const plan = planPriceFile({ sheets, saved: (base?.items ?? []).map(pricelistItemInput), invoiceDescriptions: await this.invoiceDescriptions(), rules });
    if (!plan.sheets.some((s) => s.read)) {
      throw new BadRequestException(`No sheet in "${file.originalname}" has ITEM CODE, PKG and Distributor, Dealer or End-User price columns. Is it the monthly price list?`);
    }
    // What the preview showed, so the import can refuse to save anything else.
    const planHash = createHash('sha256').update(JSON.stringify({ base: base?.id ?? null, changes: plan.changes })).digest('hex');
    return { base, fileDate, date, rules, plan, planHash };
  }

  async preview(file: Express.Multer.File | undefined, dto: PriceFilePreviewDto): Promise<PriceFilePreview> {
    const r = await this.compute(file, dto.copyFromId, dto.effectiveFrom);
    const views = await this.lists.pricelists();
    return {
      fileName: file!.originalname,
      base: r.base ? (views.find((v) => v.id === r.base!.id) ?? null) : null,
      effectiveFrom: r.date,
      fileDate: r.fileDate,
      suggestedName: file!.originalname.replace(/\.[^.]+$/, '').trim().slice(0, 120),
      existing: views.find((v) => v.effectiveFrom === r.date) ?? null,
      plan: r.plan,
      planHash: r.planHash,
    };
  }

  /** The new version: a copy of the base version, with the file's changed and new products. */
  async importFile(file: Express.Multer.File | undefined, dto: PriceFileImportDto, user: RequestUser): Promise<PriceFileImportResult> {
    const effectiveFrom = dateFromIso(dto.effectiveFrom);
    if (await this.prisma.channelPricelist.findUnique({ where: { effectiveFrom } })) {
      throw new ConflictException(`There is already a pricelist from ${dto.effectiveFrom}. Pick another date, or delete that version first.`);
    }
    const r = await this.compute(file, dto.copyFromId, dto.effectiveFrom);
    if (r.planHash !== dto.planHash) {
      throw new ConflictException('The result is no longer what the preview showed: the saved prices, the packaging table or the file changed. Preview the file again.');
    }
    const fresh = r.plan.changes.map((c) => {
      const { key, record } = pricelistItemFromInput(c.item, r.rules);
      return pricelistItemRow(key, record);
    });
    const replaced = new Set(fresh.map((f) => f.productKey));
    const kept = (r.base?.items ?? []).filter((i) => !replaced.has(i.productKey));
    const updated = r.plan.changes.filter((c) => c.kind === 'UPDATED');
    const added = r.plan.changes.filter((c) => c.kind === 'NEW');
    const leftOut = Object.fromEntries(
      Object.entries(PRICE_FILE_NOTES).flatMap(([kind, n]) => {
        const count = r.plan.notes.filter((x) => x.kind === kind).length;
        return count ? [[n.label, count]] : [];
      }),
    );
    const pl = await this.prisma.$transaction(
      async (tx) => {
        const pl = await tx.channelPricelist.create({ data: { name: dto.name, effectiveFrom, note: dto.note || null, createdById: user.id } });
        const data: Prisma.ChannelPricelistItemCreateManyInput[] = [
          ...kept.map(({ id: _id, pricelistId: _p, perLiterTyped, ...rest }) => ({ ...rest, pricelistId: pl.id, perLiterTyped: perLiterTyped ?? Prisma.DbNull })),
          ...fresh.map((row) => ({ ...row, pricelistId: pl.id })),
        ];
        for (let i = 0; i < data.length; i += 1000) await tx.channelPricelistItem.createMany({ data: data.slice(i, i + 1000) });
        const entry = { userId: user.id, entity: 'ChannelPricelist', entityId: pl.id };
        await this.audit.log(
          {
            ...entry,
            action: 'pricelist.import',
            after: {
              name: dto.name,
              effectiveFrom: dto.effectiveFrom,
              note: dto.note || null,
              file: file!.originalname,
              copiedFrom: r.base ? { id: r.base.id, name: r.base.name, effectiveFrom: isoDate(r.base.effectiveFrom) } : null,
              items: data.length,
              updated: updated.length,
              added: added.length,
              leftOut,
              notes: r.plan.notes.slice(0, AUDIT_LIST_MAX),
            },
          },
          tx,
        );
        // Every product's before and after, in entries of at most 200 (the audit log keeps only the count of a longer list).
        const changes = r.plan.changes.map((c) =>
          c.kind === 'UPDATED'
            ? { code: c.code, change: c.kind, before: c.before, after: { packaging: c.item.packaging, prices: filePrices(c) }, from: c.from }
            : { code: c.code, change: c.kind, description: c.description, after: { packaging: c.item.packaging, prices: filePrices(c) }, from: c.from },
        );
        const parts = Math.ceil(changes.length / AUDIT_LIST_MAX);
        for (let i = 0; i < parts; i++) {
          await this.audit.log({ ...entry, action: 'pricelist.import.changes', after: { part: `${i + 1} of ${parts}`, changes: changes.slice(i * AUDIT_LIST_MAX, (i + 1) * AUDIT_LIST_MAX) } }, tx);
        }
        return pl;
      },
      { timeout: 60_000 },
    );
    const view = (await this.lists.pricelists()).find((p) => p.id === pl.id)!;
    return { pricelist: view, updated: updated.length, added: added.length };
  }
}

@Controller('channel-pricelists/import')
export class PriceFileController {
  constructor(private readonly svc: PriceFileService) {}

  /** What the file would change (nothing is saved). */
  @Post('preview')
  @HttpCode(200)
  @RequirePermission('masterdata:write')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_MB * 1024 * 1024 } }))
  preview(@UploadedFile() file: Express.Multer.File | undefined, @Body(new ZodPipe(PriceFilePreviewDto)) dto: PriceFilePreviewDto) {
    return this.svc.preview(file, dto);
  }

  /** Creates the version the preview showed. */
  @Post()
  @RequirePermission('masterdata:write')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_MB * 1024 * 1024 } }))
  importFile(@UploadedFile() file: Express.Multer.File | undefined, @Body(new ZodPipe(PriceFileImportDto)) dto: PriceFileImportDto, @CurrentUser() u: RequestUser) {
    return this.svc.importFile(file, dto, u);
  }
}
