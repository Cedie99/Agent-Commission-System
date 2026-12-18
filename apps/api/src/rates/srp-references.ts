/**
 * Similar items (SRP references), kept by Sales Support: an item with no Platinum / Comet price takes a similar
 * Platinum / Comet item's SRP. Rules: packages/shared/src/srp-references.ts; used by the worksheet (worksheet.module.ts).
 */
import { BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import ExcelJS from 'exceljs';
import type { Response } from 'express';
import { Prisma } from '@prisma/client';
import {
  brandListSuffix,
  ListQuery,
  packageKindClash,
  parseSimilarItemsSheet,
  SIMILAR_ITEMS_COLUMNS,
  SIMILAR_ITEMS_SHEET,
  SimilarItemsUploadDto,
  SrpReferenceDto,
  SRP_REFERENCE_FROM_START,
  srpReferenceKey,
  suggestSimilarItem,
  type SimilarItemsUploadPlanRow,
  type SimilarItemsUploadResult,
  type SrpReferenceCandidate,
  type SrpReferenceView,
} from '@ocs/shared';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, RequirePermission, type RequestUser } from '../common/auth';
import { dateFromIso, isoDate } from '../common/convert';
import { PrismaService } from '../common/prisma.service';
import { sendXlsx } from '../common/xlsx';
import { ZodPipe } from '../common/zod.pipe';
import { readSheet } from '../imports/parse';

/** Upload limit for the Similar items sheet. */
const MAX_MB = 10;

/** The ends of ERIC6 brand list names a similar item must be priced in (PLATINUM DISTRIBUTOR, COMET SRP…). */
const BRAND_SUFFIXES = ['DISTRIBUTOR', 'DEALER', 'SRP'] as const;
/** A similar item is a Platinum or Comet item (decided 2026-12-14): priced in a PLATINUM … or COMET … list. */
const SIMILAR_BRANDS = /^(PLATINUM|COMET)\b/i;
const notPlatinumComet = (code: string) =>
  `${code} has no price in an ERIC6 Platinum / Comet list (PLATINUM / COMET … DISTRIBUTOR, DEALER or SRP). Name a Platinum / Comet item, or import the price lists first.`;

@Injectable()
export class SrpReferencesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Every item priced in an ERIC6 brand list, by key, with its description. `platinumComet`: only the PLATINUM … and
   * COMET … lists (the items a similar item can be).
   */
  private async brandItems(platinumComet = false): Promise<Map<string, { code: string; description: string | null }>> {
    const rows = await this.prisma.erpPriceListItem.findMany({
      where: { OR: BRAND_SUFFIXES.map((s) => ({ priceList: { endsWith: ` ${s}`, mode: 'insensitive' as const } })) },
      distinct: ['priceList', 'itemCode'],
      select: { priceList: true, itemCode: true, itemDescription: true },
    });
    const out = new Map<string, { code: string; description: string | null }>();
    for (const r of rows) if (brandListSuffix(r.priceList, BRAND_SUFFIXES) && (!platinumComet || SIMILAR_BRANDS.test(r.priceList.trim()))) out.set(srpReferenceKey(r.itemCode), { code: r.itemCode, description: r.itemDescription });
    return out;
  }

  private async view(rows: Prisma.SrpReferenceGetPayload<object>[]): Promise<SrpReferenceView[]> {
    const ids = [...new Set(rows.flatMap((r) => (r.updatedById ?? r.createdById ? [(r.updatedById ?? r.createdById)!] : [])))];
    const email = new Map((await this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, email: true } })).map((u) => [u.id, u.email]));
    return rows.map((r) => ({
      id: r.id,
      itemCode: r.itemCode,
      itemDescription: r.itemDescription,
      referenceCode: r.referenceCode,
      referenceDescription: r.referenceDescription,
      effectiveFrom: isoDate(r.effectiveFrom),
      note: r.note,
      updatedAt: r.updatedAt.toISOString(),
      updatedBy: email.get((r.updatedById ?? r.createdById)!) ?? null,
    }));
  }

  async list(q: ListQuery) {
    const s = q.q?.trim();
    const where: Prisma.SrpReferenceWhereInput = s
      ? {
          OR: [
            { itemKey: { contains: s.toUpperCase() } },
            { referenceKey: { contains: s.toUpperCase() } },
            { itemDescription: { contains: s, mode: 'insensitive' } },
            { referenceDescription: { contains: s, mode: 'insensitive' } },
          ],
        }
      : {};
    const [rows, total] = await Promise.all([
      this.prisma.srpReference.findMany({ where, orderBy: [{ itemKey: 'asc' }, { effectiveFrom: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.srpReference.count({ where }),
    ]);
    return { items: await this.view(rows), total, page: q.page, pageSize: q.pageSize };
  }

  /**
   * The item's description: its latest Sales Register row, else any ERIC6 price list. Matched by key, as ERIC6 writes the
   * same item several ways (FGE1196, FGE1196-O; 1486, 000000001486, 0000001486-O).
   */
  private async itemDescription(code: string, key: string): Promise<string | null> {
    const search = code.trim().toUpperCase().replace(/-O$/, '').replace(/^0+(?=\d)/, '');
    const so = await this.prisma.salesOrderLine.findMany({ where: { itemNumber: { contains: search } }, orderBy: { orderDate: 'desc' }, select: { itemNumber: true, itemDescription: true }, take: 200 });
    const hit = so.find((r) => srpReferenceKey(r.itemNumber) === key && r.itemDescription);
    if (hit) return hit.itemDescription;
    const erp = await this.prisma.erpPriceListItem.findMany({ where: { itemCode: { contains: search }, itemDescription: { not: null } }, select: { itemCode: true, itemDescription: true }, take: 200 });
    return erp.find((r) => srpReferenceKey(r.itemCode) === key)?.itemDescription ?? null;
  }

  async save(id: string | null, dto: SrpReferenceDto, user: RequestUser): Promise<SrpReferenceView> {
    const itemKey = srpReferenceKey(dto.itemCode);
    const referenceKey = srpReferenceKey(dto.referenceCode);
    if (itemKey === referenceKey) throw new ConflictException('An item can’t be its own similar item');
    const ref = (await this.brandItems(true)).get(referenceKey);
    if (!ref) throw new ConflictException(notPlatinumComet(dto.referenceCode));
    const itemDescription = await this.itemDescription(dto.itemCode, itemKey);
    const clash = packageKindClash({ code: dto.itemCode.toUpperCase(), description: itemDescription }, { code: dto.referenceCode.toUpperCase(), description: ref.description });
    if (clash) throw new ConflictException(clash);
    const effectiveFrom = dateFromIso(dto.effectiveFrom);
    const taken = await this.prisma.srpReference.findUnique({ where: { itemKey_effectiveFrom: { itemKey, effectiveFrom } } });
    if (taken && taken.id !== id) throw new ConflictException(`${dto.itemCode} already has a similar item from ${dto.effectiveFrom}: change that one, or pick another date`);
    const data = {
      itemCode: dto.itemCode.toUpperCase(),
      itemKey,
      itemDescription,
      referenceCode: dto.referenceCode.toUpperCase(),
      referenceKey,
      referenceDescription: ref.description,
      effectiveFrom,
      note: dto.note ?? null,
      updatedById: user.id,
    };
    if (id) {
      const before = await this.prisma.srpReference.findUnique({ where: { id } });
      if (!before) throw new NotFoundException();
      const after = await this.prisma.srpReference.update({ where: { id }, data });
      await this.audit.log({ userId: user.id, action: 'srpReference.update', entity: 'SrpReference', entityId: id, before, after });
      return (await this.view([after]))[0]!;
    }
    const created = await this.prisma.srpReference.create({ data: { ...data, createdById: user.id } });
    await this.audit.log({ userId: user.id, action: 'srpReference.create', entity: 'SrpReference', entityId: created.id, after: created });
    return (await this.view([created]))[0]!;
  }

  async remove(id: string, user: RequestUser) {
    const before = await this.prisma.srpReference.findUnique({ where: { id } });
    if (!before) throw new NotFoundException();
    await this.prisma.srpReference.delete({ where: { id } });
    await this.audit.log({ userId: user.id, action: 'srpReference.delete', entity: 'SrpReference', entityId: id, before });
  }

  /**
   * Items sold (Sales Register uploads in use, credit memos left out) that no ERIC6 brand list prices and that have no
   * similar item yet, most sold first. Some may not need one (RM lines, items paid on the SO price or the invoice's list).
   */
  async candidates(limit: number | null = 300): Promise<SrpReferenceCandidate[]> {
    const groups = await this.prisma.salesOrderLine.groupBy({
      by: ['itemNumber'],
      where: { transactionCode: { not: 'CM' }, batch: { type: 'SALES_ORDERS', status: 'VALIDATED' } },
      _count: { _all: true },
      _max: { orderDate: true, itemDescription: true },
    });
    const [brand, mapped] = await Promise.all([this.brandItems(), this.prisma.srpReference.findMany({ select: { itemKey: true }, distinct: ['itemKey'] })]);
    const skip = new Set([...brand.keys(), ...mapped.map((m) => m.itemKey)]);
    const byKey = new Map<string, SrpReferenceCandidate>();
    for (const g of groups) {
      const key = srpReferenceKey(g.itemNumber);
      if (!key || skip.has(key)) continue;
      const had = byKey.get(key);
      const last = g._max.orderDate ? isoDate(g._max.orderDate) : '';
      if (had) {
        had.salesLines += g._count._all;
        if (last > had.lastOrderDate) had.lastOrderDate = last;
      } else byKey.set(key, { itemCode: key, itemDescription: g._max.itemDescription ?? '', salesLines: g._count._all, lastOrderDate: last });
    }
    return [...byKey.values()].sort((a, b) => b.salesLines - a.salesLines || a.itemCode.localeCompare(b.itemCode)).slice(0, limit ?? undefined);
  }

  /**
   * The sheet for Sales Support: every sold item with no Platinum / Comet price and no similar item yet (most sold first),
   * each with a suggested similar item (a GUESS from the descriptions). They fill ONE column: Y to use the suggestion,
   * another item code, or nothing (the item stays held). Upload it back on the Similar items page.
   */
  async template(): Promise<Buffer> {
    const [todo, platCom] = await Promise.all([this.candidates(null), this.brandItems(true)]);
    const pool = [...platCom.values()].filter((b): b is { code: string; description: string } => !!b.description);
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet(SIMILAR_ITEMS_SHEET, { views: [{ state: 'frozen', ySplit: 1 }] });
    const widths = [16, 50, 22, 44, 26];
    ws.columns = SIMILAR_ITEMS_COLUMNS.map((header, i) => ({ header, width: widths[i] }));
    const head = ws.getRow(1);
    head.font = { bold: true };
    head.eachCell((c, n) => {
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: n === 5 ? 'FFFFE699' : 'FFF2F2F2' } };
    });
    ws.getCell(1, 5).note = 'Y = use the suggestion.\nOr type another Platinum / Comet item code.\nBlank = not sure: the item stays held.';
    for (const c of todo) {
      const s = suggestSimilarItem(c.itemDescription, pool, c.itemCode);
      const row = ws.addRow([c.itemCode, c.itemDescription, s?.code ?? '(none found)', s ? s.description : 'type the similar item’s code, or leave blank', null]);
      if (s) row.getCell(3).note = `Why: ${s.why}${s.alsoPossible.length ? `\nAlso possible: ${s.alsoPossible.join(', ')}` : ''}`;
      row.getCell(5).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' } };
    }
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: SIMILAR_ITEMS_COLUMNS.length } };

    const how = wb.addWorksheet('How to fill');
    how.columns = [{ width: 16 }, { width: 40 }, { width: 22 }, { width: 34 }, { width: 26 }, { width: 60 }];
    const say = (line = '', bold = false) => {
      const r = how.addRow([line]);
      if (bold) r.font = { bold: true };
    };
    say('Fill ONE column: the yellow “Similar item (Y or code)”.', true);
    say('Y = the suggestion is right (same kind of oil, same grade).');
    say('A code = the suggestion is wrong: type the Platinum / Comet item that IS the same product.');
    say('Blank = you’re not sure: the item’s commission stays on hold until someone names it. Nothing is guessed.');
    say();
    say('Example', true);
    const ex = how.addRow([...SIMILAR_ITEMS_COLUMNS, 'What happens']);
    ex.font = { bold: true };
    for (const r of [
      ['X0001', 'SAMPLE BRAND 4T 20W50 12X1', 'FP0624', '4T X-RACE 20W50 12X1', 'Y', 'Priced like FP0624 (the suggestion)'],
      ['X0002', 'SAMPLE BRAND GEO 20W50 SL D200', 'FP0462', 'ROADTEK 20W50 D200', 'FC0238', 'Priced like FC0238 LUNAR AUTO G2 SL 20W50 D200 (you corrected it)'],
      ['X0003', 'SAMPLE BRAND SPECIAL OIL P20', '(none found)', '', '', 'Left out: stays on hold'],
    ])
      how.addRow(r);
    say();
    say('You don’t need prices, dates or channels: the app takes the similar item’s ERIC6 price for each order’s channel,', true);
    say('on the order’s SO date, and per liter of its own package (a drum: its drum price ÷ 200 L).');
    say('The similar item must be sold in the same kind of package (a box for a box, a pail for a pail, a drum for a drum).');
    say('A similar item applies to every order. Change one later on the Similar items page.');
    say('Hover over a suggestion to see why it was suggested.');
    say('Upload this file on the Similar items page: it is checked first, and nothing is saved while a row has an error.');
    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  /** Checks an uploaded fill-in sheet row by row; with apply, saves it (all or nothing, refused while a row has an error). */
  async upload(file: Express.Multer.File | undefined, dto: SimilarItemsUploadDto, user: RequestUser): Promise<SimilarItemsUploadResult> {
    if (!file) throw new BadRequestException('Choose the filled-in Similar items file (.xlsx or .csv)');
    if (!/\.(xlsx|xlsm|csv)$/i.test(file.originalname)) throw new BadRequestException('Upload an .xlsx or .csv file');
    let sheet;
    try {
      sheet = await readSheet(file.buffer, file.originalname, { sheet: SIMILAR_ITEMS_SHEET, headerRow: 1 }).catch(() => readSheet(file.buffer, file.originalname, { sheet: undefined, headerRow: 1 }));
    } catch (e) {
      throw new BadRequestException(`Can’t read the file: ${(e as Error).message}`);
    }
    const parsed = parseSimilarItemsSheet(sheet.headers, sheet.rows, dto.effectiveFrom ?? SRP_REFERENCE_FROM_START);
    if (parsed.missing.length) throw new BadRequestException(`The sheet has no ${parsed.missing.join(' / ')} column: download the sheet from this page and fill that in`);

    const platCom = await this.brandItems(true);
    const existing = await this.prisma.srpReference.findMany({ where: { itemKey: { in: [...new Set(parsed.rows.map((r) => srpReferenceKey(r.itemCode)))] } } });
    const byKeyDate = new Map(existing.map((e) => [`${e.itemKey}|${isoDate(e.effectiveFrom)}`, e]));
    const rows: SimilarItemsUploadPlanRow[] = [];
    for (const r of parsed.rows) {
      const errors = [...r.errors];
      const ref = platCom.get(srpReferenceKey(r.referenceCode));
      if (!ref) errors.push(notPlatinumComet(r.referenceCode));
      const itemDescription = r.itemDescription ?? (await this.itemDescription(r.itemCode, srpReferenceKey(r.itemCode)));
      const clash = ref ? packageKindClash({ code: r.itemCode, description: itemDescription }, { code: r.referenceCode, description: ref.description }) : null;
      if (clash) errors.push(clash);
      const had = r.effectiveFrom ? byKeyDate.get(`${srpReferenceKey(r.itemCode)}|${r.effectiveFrom}`) : undefined;
      const same = had && had.referenceKey === srpReferenceKey(r.referenceCode) && (had.note ?? null) === (r.note ?? had.note ?? null);
      rows.push({
        ...r,
        itemDescription,
        errors,
        referenceDescription: ref?.description ?? null,
        before: had && !same ? had.referenceCode : null,
        action: errors.length ? 'ERROR' : !had ? 'NEW' : same ? 'SAME' : 'UPDATE',
      });
    }
    const counts = { NEW: 0, UPDATE: 0, SAME: 0, ERROR: 0 };
    for (const r of rows) counts[r.action]++;
    const result: SimilarItemsUploadResult = { applied: false, counts, skipped: parsed.skipped, rows };
    if (dto.apply !== 'true') return result;
    if (counts.ERROR) throw new BadRequestException({ message: `Nothing saved: ${counts.ERROR} row(s) have an error`, result });

    const saved = await this.prisma.$transaction(async (tx) => {
      const out: { action: 'create' | 'update'; before?: unknown; after: { id: string } }[] = [];
      for (const r of rows) {
        if (r.action !== 'NEW' && r.action !== 'UPDATE') continue;
        const itemKey = srpReferenceKey(r.itemCode);
        const data = {
          itemCode: r.itemCode,
          itemKey,
          itemDescription: r.itemDescription,
          referenceCode: r.referenceCode,
          referenceKey: srpReferenceKey(r.referenceCode),
          referenceDescription: r.referenceDescription,
          effectiveFrom: dateFromIso(r.effectiveFrom!),
          note: r.note ?? byKeyDate.get(`${itemKey}|${r.effectiveFrom}`)?.note ?? null, // a blank Note keeps the saved one
          updatedById: user.id,
        };
        const had = byKeyDate.get(`${itemKey}|${r.effectiveFrom}`);
        if (had) out.push({ action: 'update', before: had, after: await tx.srpReference.update({ where: { id: had.id }, data }) });
        else out.push({ action: 'create', after: await tx.srpReference.create({ data: { ...data, createdById: user.id } }) });
      }
      return out;
    });
    for (const s of saved)
      await this.audit.log({ userId: user.id, action: `srpReference.${s.action}`, entity: 'SrpReference', entityId: s.after.id, before: s.before, after: { ...s.after, source: file.originalname } });
    return { ...result, applied: true };
  }
}

@Controller('srp-references')
export class SrpReferencesController {
  constructor(private readonly svc: SrpReferencesService) {}

  @Get()
  @RequirePermission('pricelists:read')
  list(@Query(new ZodPipe(ListQuery)) q: ListQuery) {
    return this.svc.list(q);
  }

  @Get('candidates')
  @RequirePermission('pricelists:read')
  candidates() {
    return this.svc.candidates();
  }

  @Get('template.xlsx')
  @RequirePermission('pricelists:read')
  async template(@Res() res: Response) {
    sendXlsx(res, 'similar-items.xlsx', await this.svc.template());
  }

  @Post('import')
  @RequirePermission('pricelists:write')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_MB * 1024 * 1024 } }))
  upload(@UploadedFile() file: Express.Multer.File | undefined, @Body(new ZodPipe(SimilarItemsUploadDto)) dto: SimilarItemsUploadDto, @CurrentUser() u: RequestUser) {
    return this.svc.upload(file, dto, u);
  }

  @Post()
  @RequirePermission('pricelists:write')
  create(@Body(new ZodPipe(SrpReferenceDto)) dto: SrpReferenceDto, @CurrentUser() u: RequestUser) {
    return this.svc.save(null, dto, u);
  }

  @Put(':id')
  @RequirePermission('pricelists:write')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(SrpReferenceDto)) dto: SrpReferenceDto, @CurrentUser() u: RequestUser) {
    return this.svc.save(id, dto, u);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('pricelists:write')
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: RequestUser) {
    return this.svc.remove(id, u);
  }
}

@Module({ controllers: [SrpReferencesController], providers: [SrpReferencesService] })
export class SrpReferencesModule {}
