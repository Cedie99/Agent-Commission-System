import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Injectable,
  Logger,
  Module,
  NotFoundException,
  type OnModuleInit,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Prisma, type ImportType } from '@prisma/client';
import { CreateImportDto, D, ImportMappingConfig, splitSalesman, type Decimal, type ImportBatchView, type ImportRowError } from '@ocs/shared';
import ExcelJS from 'exceljs';
import type { Response } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, RequirePermission, type RequestUser } from '../common/auth';
import { dateFromIso, dateFromIsoOrNull, isoDate, toPrisma, toPrismaOrNull } from '../common/convert';
import { PrismaService } from '../common/prisma.service';
import { ZodPipe } from '../common/zod.pipe';
import { JobsService, QUEUES } from '../jobs/jobs.service';
import {
  assignMissingLineNos,
  collectionKey,
  duplicatesWithinFile,
  groupCollectionsByInvoice,
  mapHeaders,
  normalizeCustomerName,
  planPriceListRows,
  priceListKey,
  readSheet,
  resolveCollectionImportRow,
  resolveSalesRow,
  salesKey,
  stagePriceListRow,
  validateRows,
  type ResolvedSalesLine,
  type SalesRefs,
  type SavedPriceListRow,
  type StagedPriceListRow,
} from './parse';

/** What committing a price list import did: NEW items added, UPDATED rows (new versions or corrections). */
interface PriceListCommit {
  inserted: number;
  updated: number;
  changes: { row: string; change: string }[];
}

const UPLOAD_DIR = resolve(process.env.UPLOAD_DIR ?? './uploads');
const MAX_MB = Number.parseInt(process.env.MAX_UPLOAD_MB ?? '20', 10);

const RowsQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(1000).default(200),
  /** new / updated: price list rows only (see planPriceListRows). */
  filter: z.enum(['all', 'errors', 'duplicates', 'valid', 'new', 'updated']).default('all'),
  /** Only rows where this person is the AS, SS or SM (SALES batches only). */
  personId: z.string().uuid().optional(),
});

@Injectable()
export class ImportsService implements OnModuleInit {
  private readonly log = new Logger(ImportsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jobs: JobsService,
    private readonly audit: AuditService,
  ) {}

  async onModuleInit() {
    await mkdir(UPLOAD_DIR, { recursive: true });
    void this.jobs.work<{ batchId: string }>(QUEUES.IMPORT_VALIDATE, ({ batchId }) => this.validate(batchId));
  }

  async upload(file: Express.Multer.File | undefined, dto: z.infer<typeof CreateImportDto>, user: RequestUser) {
    if (!file) throw new BadRequestException('No file uploaded (field "file")');
    // .xlsm is read as a plain workbook (ERIC6 exports price lists as .xlsm); macros are never run.
    if (!/\.(xlsx|xlsm|csv)$/i.test(file.originalname)) throw new BadRequestException('Only .xlsx, .xlsm and .csv files are supported');
    if (dto.type === 'SALES') throw new BadRequestException('Sales import is retired — use Collection import, which creates both sales lines and collections from one file');
    const mapping = dto.mappingId
      ? await this.prisma.importMapping.findUnique({ where: { id: dto.mappingId } })
      : await this.prisma.importMapping.findFirst({ where: { importType: dto.type, isDefault: true } });
    if (!mapping || mapping.importType !== dto.type) throw new BadRequestException(`No ${dto.type} column mapping configured`);

    const fileHash = createHash('sha256').update(file.buffer).digest('hex');
    const storedPath = join(UPLOAD_DIR, `${randomUUID()}-${basename(file.originalname).replace(/[^\w.-]/g, '_')}`);
    await writeFile(storedPath, file.buffer);
    const batch = await this.prisma.importBatch.create({
      data: { type: dto.type, fileName: file.originalname, fileHash, storedPath, mappingId: mapping.id, uploadedById: user.id },
    });
    await this.jobs.send(QUEUES.IMPORT_VALIDATE, { batchId: batch.id });
    return this.view(batch.id);
  }

  /** Background job: parse, map, validate, resolve references, detect duplicates, stage rows. */
  async validate(batchId: string) {
    const batch = await this.prisma.importBatch.findUniqueOrThrow({ where: { id: batchId }, include: { mapping: true } });
    if (batch.status !== 'UPLOADED') return;
    await this.prisma.importBatch.update({ where: { id: batchId }, data: { status: 'VALIDATING' } });
    const fileErrors: ImportRowError[] = [];
    try {
      const cfg = ImportMappingConfig.parse(batch.mapping?.config ?? {});
      const sheet = await readSheet(await readFile(batch.storedPath), batch.fileName, cfg);
      const { index, missing } = mapHeaders(batch.type, sheet.headers, cfg);
      if (missing.length) {
        fileErrors.push({ rowNo: cfg.headerRow, message: `Missing required columns: ${missing.join(', ')}. Found headers: ${sheet.headers.filter(Boolean).join(', ')}` });
        return await this.finish(batchId, { status: 'FAILED', rowCount: sheet.rows.length, fileErrors });
      }
      const prior = await this.prisma.importBatch.findFirst({ where: { fileHash: batch.fileHash, status: 'COMMITTED', id: { not: batchId } } });
      if (prior) fileErrors.push({ rowNo: 0, message: `Warning: identical file already committed on ${prior.committedAt?.toISOString().slice(0, 10)} (${prior.fileName})` });

      const staged =
        batch.type === 'SALES'
          ? await this.stageSales(sheet, index, cfg)
          : batch.type === 'COLLECTIONS'
            ? await this.stageCollectionImport(sheet, index, cfg)
            : await this.stagePriceList(sheet, index, cfg);
      await this.prisma.$transaction(
        async (tx) => {
          await tx.importRow.deleteMany({ where: { batchId } });
          for (let i = 0; i < staged.length; i += 1000) {
            await tx.importRow.createMany({
              data: staged.slice(i, i + 1000).map((r) => ({
                batchId,
                rowNo: r.rowNo,
                raw: r.raw as Prisma.InputJsonValue,
                parsed: r.parsed === null ? Prisma.DbNull : (r.parsed as unknown as Prisma.InputJsonValue),
                errors: r.errors.length ? (r.errors as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
                isDuplicate: r.isDuplicate,
              })),
            });
          }
        },
        { timeout: 120_000 }, // a full ERIC6 price list is ~46,000 rows
      );
      const validCount = staged.filter((r) => !r.errors.length && !r.isDuplicate).length;
      await this.finish(batchId, {
        status: validCount > 0 ? 'VALIDATED' : 'FAILED',
        rowCount: staged.length,
        validCount,
        errorCount: staged.filter((r) => r.errors.length).length,
        duplicateCount: staged.filter((r) => r.isDuplicate && !r.errors.length).length,
        fileErrors: validCount > 0 ? fileErrors : [...fileErrors, { rowNo: 0, message: 'No valid rows to commit' }],
      });
    } catch (e) {
      this.log.error(e);
      fileErrors.push({ rowNo: 0, message: `Could not read file: ${e instanceof Error ? e.message : String(e)}` });
      await this.finish(batchId, { status: 'FAILED', fileErrors });
    }
  }

  private async finish(
    batchId: string,
    r: { status: 'VALIDATED' | 'FAILED'; rowCount?: number; validCount?: number; errorCount?: number; duplicateCount?: number; fileErrors: ImportRowError[] },
  ) {
    await this.prisma.importBatch.update({
      where: { id: batchId },
      data: {
        status: r.status,
        rowCount: r.rowCount ?? 0,
        validCount: r.validCount ?? 0,
        errorCount: r.errorCount ?? 0,
        duplicateCount: r.duplicateCount ?? 0,
        errors: r.fileErrors as unknown as Prisma.InputJsonValue,
      },
    });
  }

  private async stageSales(sheet: Awaited<ReturnType<typeof readSheet>>, index: Record<string, number>, cfg: ImportMappingConfig) {
    const rows = validateRows('SALES', sheet, index, cfg);
    assignMissingLineNos(rows);
    const valid = rows.filter((r) => r.parsed);
    const refs = await this.buildSalesRefs(
      valid.map((r) => ({ customerCode: r.parsed!.customerCode, customerName: r.parsed!.customerName, productCode: r.parsed!.productCode, asCode: r.parsed!.asCode, ssCode: r.parsed!.ssCode, smCode: r.parsed!.smCode, salesman: null })),
    );
    const inFile = duplicatesWithinFile(rows, (p) => salesKey(p));
    const existing = await this.existingSalesKeys(valid.map((r) => ({ invoiceNo: r.parsed!.invoiceNo!, lineNo: r.parsed!.lineNo! })));
    return rows.map((r) => {
      if (!r.parsed) return { ...r, isDuplicate: false, parsed: null as ResolvedSalesLine | null };
      const res = resolveSalesRow(r.parsed, r.rowNo, refs);
      const errors = [...res.errors];
      let isDuplicate = false;
      if (inFile.has(r.rowNo)) {
        isDuplicate = true;
        errors.push({ rowNo: r.rowNo, field: 'invoiceNo', message: `Duplicate of row ${inFile.get(r.rowNo)} (same invoice no + line no)` });
      } else if (existing.has(salesKey(r.parsed))) {
        isDuplicate = true;
      }
      return { rowNo: r.rowNo, raw: r.raw, parsed: res.line ?? null, errors, isDuplicate };
    });
  }

  /** The one Collection import: resolves sales lines (packaging-derived liters, Salesman-split AS/SS/SM) from the same rows a Collection will also be derived from at commit time. */
  private async stageCollectionImport(sheet: Awaited<ReturnType<typeof readSheet>>, index: Record<string, number>, cfg: ImportMappingConfig) {
    const rows = validateRows('COLLECTIONS', sheet, index, cfg);
    assignMissingLineNos(rows);
    const valid = rows.filter((r) => r.parsed);
    const refs = await this.buildSalesRefs(
      valid.map((r) => ({ customerCode: r.parsed!.customerCode, customerName: r.parsed!.customerName, productCode: r.parsed!.productCode, asCode: r.parsed!.asCode, ssCode: r.parsed!.ssCode, smCode: r.parsed!.smCode, salesman: r.parsed!.salesman })),
    );
    const inFile = duplicatesWithinFile(rows, (p) => salesKey(p));
    const existing = await this.existingSalesKeys(valid.map((r) => ({ invoiceNo: r.parsed!.invoiceNo!, lineNo: r.parsed!.lineNo! })));
    return rows.map((r) => {
      if (!r.parsed) return { ...r, isDuplicate: false, parsed: null as ResolvedSalesLine | null };
      const res = resolveCollectionImportRow(r.parsed, r.rowNo, refs);
      const errors = [...res.errors];
      let isDuplicate = false;
      if (inFile.has(r.rowNo)) {
        isDuplicate = true;
        errors.push({ rowNo: r.rowNo, field: 'invoiceNo', message: `Duplicate of row ${inFile.get(r.rowNo)} (same invoice no + line no)` });
      } else if (existing.has(salesKey(r.parsed))) {
        isDuplicate = true;
      }
      return { rowNo: r.rowNo, raw: r.raw, parsed: res.line ?? null, errors, isDuplicate };
    });
  }

  private async buildSalesRefs(
    rows: { customerCode: string | null; customerName: string | null; productCode: string | null; asCode: string | null; ssCode: string | null; smCode: string | null; salesman: string | null }[],
  ): Promise<SalesRefs> {
    const custCodes = [...new Set(rows.map((r) => r.customerCode).filter((c): c is string => !!c))];
    const custNames = [...new Set(rows.map((r) => r.customerName).filter((c): c is string => !!c))];
    const prodCodes = [...new Set(rows.map((r) => r.productCode!))];
    const personCodes = [...new Set(rows.flatMap((r) => [r.asCode, r.ssCode, r.smCode]).filter((c): c is string => !!c))];
    const salesmanNames = [...new Set(rows.flatMap((r) => Object.values(splitSalesman(r.salesman))).filter((n): n is string => !!n))];
    const [customersByCode, customersByNameRows, products, peopleByCode, peopleByNameRows, pricelists] = await Promise.all([
      this.prisma.customer.findMany({ where: { eric6Code: { in: custCodes } } }),
      custNames.length ? this.prisma.customer.findMany({ where: { name: { in: custNames, mode: 'insensitive' } } }) : Promise.resolve([]),
      this.prisma.product.findMany({ where: { eric6Code: { in: prodCodes } } }),
      this.prisma.person.findMany({ where: { code: { in: personCodes } } }),
      salesmanNames.length ? this.prisma.person.findMany({ where: { OR: [{ fullName: { in: salesmanNames, mode: 'insensitive' } }, { aliases: { hasSome: salesmanNames } }] } }) : Promise.resolve([]),
      this.prisma.pricelist.findMany({ include: { items: true }, orderBy: { effectiveFrom: 'desc' } }),
    ]);
    const toRef = (c: (typeof customersByCode)[number]) => ({ id: c.id, code: c.eric6Code, channel: c.channel, accountType: c.accountType, asId: c.asId, ssId: c.ssId, smId: c.smId });
    const customersByName = new Map<string, ReturnType<typeof toRef> | 'AMBIGUOUS'>();
    for (const c of [...customersByCode, ...customersByNameRows]) {
      const key = normalizeCustomerName(c.name);
      customersByName.set(key, customersByName.has(key) ? 'AMBIGUOUS' : toRef(c));
    }
    const peopleByName = new Map<string, string | 'AMBIGUOUS'>();
    for (const p of peopleByNameRows) {
      const names = [p.fullName, ...p.aliases].map(normalizeCustomerName);
      for (const key of new Set(names)) peopleByName.set(key, peopleByName.has(key) ? 'AMBIGUOUS' : p.id);
    }
    return {
      customers: new Map(customersByCode.map((c) => [c.eric6Code, toRef(c)])),
      customersByName,
      products: new Map(products.map((p) => [p.eric6Code, { id: p.id, litersPerUnit: p.litersPerUnit.toFixed(4) }])),
      people: new Map(peopleByCode.map((p) => [p.code, p.id])),
      peopleByName,
      srp: (productId, invoiceDate) => {
        const pl = pricelists.find((p) => isoDate(p.effectiveFrom) <= invoiceDate && (!p.effectiveTo || isoDate(p.effectiveTo) >= invoiceDate));
        const item = pl?.items.find((i) => i.productId === productId);
        return item ? item.price.toFixed(4) : null;
      },
    };
  }

  private async existingSalesKeys(keys: { invoiceNo: string; lineNo: number }[]): Promise<Set<string>> {
    const existing = new Set<string>();
    for (let i = 0; i < keys.length; i += 500) {
      const found = await this.prisma.salesInvoiceLine.findMany({ where: { OR: keys.slice(i, i + 500) }, select: { invoiceNo: true, lineNo: true } });
      for (const f of found) existing.add(salesKey(f));
    }
    return existing;
  }

  /**
   * ERIC6 price list rows, marked NEW / UPDATED / already imported by planPriceListRows (see there).
   * In-file duplicates (same price list + item + U/M + effective date twice) are errors.
   */
  private async stagePriceList(sheet: Awaited<ReturnType<typeof readSheet>>, index: Record<string, number>, cfg: ImportMappingConfig) {
    const rows = validateRows('PRICELIST', sheet, index, cfg);
    const inFile = duplicatesWithinFile(rows, (p) => priceListKey(p));
    const staged = rows.map((r) => ({ r, parsed: r.parsed ? stagePriceListRow(r.parsed) : null }));
    const planned = staged.filter((s): s is { r: (typeof rows)[number]; parsed: StagedPriceListRow } => !!s.parsed && !inFile.has(s.r.rowNo));
    const saved = await this.savedPriceListRows([...new Set(planned.map((s) => s.parsed.priceList))]);
    const plans = new Map(planPriceListRows(planned.map((s) => s.parsed), saved).map((plan, i) => [planned[i]!.r.rowNo, plan]));
    return staged.map(({ r, parsed }) => {
      if (!parsed) return { rowNo: r.rowNo, raw: r.raw, parsed: null, errors: r.errors, isDuplicate: false };
      if (inFile.has(r.rowNo)) {
        const message = `Duplicate of row ${inFile.get(r.rowNo)} (same price list, item, U/M and effective date)`;
        return { rowNo: r.rowNo, raw: r.raw, parsed, errors: [...r.errors, { rowNo: r.rowNo, field: 'itemCode', message }], isDuplicate: true };
      }
      const plan = plans.get(r.rowNo)!;
      if (plan.change === 'UNCHANGED') return { rowNo: r.rowNo, raw: r.raw, parsed, errors: r.errors, isDuplicate: true };
      const row: StagedPriceListRow = { ...parsed, change: plan.change, changeText: plan.change === 'UPDATED' ? plan.changeText : null };
      return { rowNo: r.rowNo, raw: r.raw, parsed: row, errors: r.errors, isDuplicate: false };
    });
  }

  /** Saved ERIC6 price list rows of these price lists (all versions). */
  private async savedPriceListRows(priceLists: string[], db: Prisma.TransactionClient = this.prisma): Promise<SavedPriceListRow[]> {
    const out: SavedPriceListRow[] = [];
    for (let i = 0; i < priceLists.length; i += 200) {
      const found = await db.erpPriceListItem.findMany({ where: { priceList: { in: priceLists.slice(i, i + 200) } } });
      for (const f of found) {
        out.push({
          id: f.id,
          priceList: f.priceList,
          itemCode: f.itemCode,
          unit: f.unit,
          effectiveFrom: isoDate(f.effectiveFrom),
          itemDescription: f.itemDescription,
          unitPrice: f.unitPrice.toFixed(5),
          discount1: f.discount1.toFixed(5),
          discount2: f.discount2.toFixed(5),
          discount3: f.discount3.toFixed(5),
          priceBreak: f.priceBreak,
          remarks: f.remarks,
        });
      }
    }
    return out;
  }

  /**
   * Saves a price list import (inside the commit transaction). Re-plans against what is saved now, so a batch
   * committed after another one still does the right thing: NEW and new-version UPDATED rows are added,
   * corrected rows replace the saved row, unchanged rows are skipped.
   */
  private async commitPriceList(tx: Prisma.TransactionClient, batchId: string, staged: StagedPriceListRow[]): Promise<PriceListCommit> {
    const saved = await this.savedPriceListRows([...new Set(staged.map((p) => p.priceList))], tx);
    const plans = planPriceListRows(staged, saved);
    const values = (p: StagedPriceListRow) => ({
      itemDescription: p.itemDescription,
      unitPrice: toPrisma(p.unitPrice),
      discount1: toPrisma(p.discount1),
      discount2: toPrisma(p.discount2),
      discount3: toPrisma(p.discount3),
      priceBreak: p.priceBreak,
      remarks: p.remarks,
      batchId,
    });
    const toCreate: StagedPriceListRow[] = [];
    const toReplace: { id: string; row: StagedPriceListRow }[] = [];
    const changes: { row: string; change: string }[] = [];
    let added = 0;
    staged.forEach((p, i) => {
      const plan = plans[i]!;
      if (plan.change === 'UNCHANGED') return;
      if (plan.change === 'NEW') added++;
      else changes.push({ row: priceListKey(p), change: plan.changeText });
      if (plan.change === 'UPDATED' && plan.replaceId) toReplace.push({ id: plan.replaceId, row: p });
      else toCreate.push(p);
    });
    for (let i = 0; i < toCreate.length; i += 1000) {
      await tx.erpPriceListItem.createMany({
        data: toCreate.slice(i, i + 1000).map((p) => ({ priceList: p.priceList, itemCode: p.itemCode, unit: p.unit, effectiveFrom: dateFromIso(p.effectiveFrom), ...values(p) })),
      });
    }
    for (const u of toReplace) await tx.erpPriceListItem.update({ where: { id: u.id }, data: values(u.row) });
    return { inserted: added, updated: changes.length, changes };
  }

  /** Insert valid, non-duplicate rows into SalesInvoiceLine / Collection / ErpPriceListItem. */
  async commit(batchId: string, user: RequestUser) {
    const batch = await this.prisma.importBatch.findUnique({ where: { id: batchId } });
    if (!batch) throw new NotFoundException();
    if (batch.status !== 'VALIDATED') throw new ConflictException(`Batch is ${batch.status}; only VALIDATED batches can be committed`);
    const rows = await this.prisma.importRow.findMany({ where: { batchId, isDuplicate: false, errors: { equals: Prisma.DbNull } }, orderBy: { rowNo: 'asc' } });
    let priceList: PriceListCommit | null = null;
    const count = await this.prisma.$transaction(
      async (tx) => {
        if (batch.type === 'PRICELIST') {
          priceList = await this.commitPriceList(
            tx,
            batchId,
            rows.map((r) => r.parsed as unknown as StagedPriceListRow),
          );
          return priceList.inserted + priceList.updated;
        }
        const lines = rows.map((r) => r.parsed as unknown as ResolvedSalesLine);
        const data = lines.map((p) => ({
          batchId,
          invoiceNo: p.invoiceNo,
          lineNo: p.lineNo,
          invoiceDate: dateFromIso(p.invoiceDate),
          customerId: p.customerId,
          productId: p.productId,
          channel: p.channel as Prisma.SalesInvoiceLineCreateManyInput['channel'],
          accountType: p.accountType as Prisma.SalesInvoiceLineCreateManyInput['accountType'],
          statedTermDays: p.statedTermDays,
          qty: toPrisma(p.qty),
          liters: toPrisma(p.liters),
          unitPrice: toPrisma(p.unitPrice),
          pricelistPrice: toPrismaOrNull(p.pricelistPrice),
          approvedStandardDiscount: p.approvedStandardDiscount,
          invoiceTotal: toPrismaOrNull(p.invoiceTotal),
          asId: p.asId,
          ssId: p.ssId,
          smId: p.smId,
        }));
        let n = (await tx.salesInvoiceLine.createMany({ data })).count;
        if (batch.type === 'COLLECTIONS') {
          const derived = groupCollectionsByInvoice(lines);
          const existing = new Set<string>();
          for (let i = 0; i < derived.length; i += 500) {
            const found = await tx.collection.findMany({
              where: { OR: derived.slice(i, i + 500).map((c) => ({ invoiceNo: c.invoiceNo, reference: c.reference, checkNo: c.checkNo })) },
              select: { invoiceNo: true, reference: true, checkNo: true },
            });
            for (const f of found) existing.add(collectionKey(f));
          }
          const toCreate = derived.filter((c) => !existing.has(collectionKey(c)));
          if (toCreate.length) {
            n += (
              await tx.collection.createMany({
                data: toCreate.map((c) => ({
                  batchId,
                  invoiceNo: c.invoiceNo,
                  reference: c.reference,
                  checkNo: c.checkNo,
                  amount: toPrisma(c.amount),
                  status: 'CLEARED' as const,
                  clearedDate: dateFromIsoOrNull(c.clearedDate),
                  paymentDate: dateFromIsoOrNull(c.paymentDate),
                })),
              })
            ).count;
          }
        }
        return n;
      },
      { timeout: 120_000 },
    );
    await this.prisma.importBatch.update({ where: { id: batchId }, data: { status: 'COMMITTED', committedAt: new Date() } });
    const pl = priceList as PriceListCommit | null;
    await this.audit.log({
      userId: user.id,
      action: 'import.commit',
      entity: 'ImportBatch',
      entityId: batchId,
      // Price list imports record what changed (old → new price) for every updated row.
      after: pl ? { type: batch.type, inserted: pl.inserted, updated: pl.updated, changes: pl.changes } : { type: batch.type, inserted: count },
    });
    return { ...(await this.view(batchId)), inserted: pl ? pl.inserted : count, updated: pl ? pl.updated : 0 };
  }

  async discard(batchId: string, user: RequestUser) {
    const batch = await this.prisma.importBatch.findUnique({ where: { id: batchId } });
    if (!batch) throw new NotFoundException();
    if (batch.status === 'COMMITTED') throw new ConflictException('Committed batches cannot be discarded');
    await this.prisma.importBatch.update({ where: { id: batchId }, data: { status: 'DISCARDED' } });
    await this.audit.log({ userId: user.id, action: 'import.discard', entity: 'ImportBatch', entityId: batchId, before: { status: batch.status } });
    return this.view(batchId);
  }

  /**
   * Removes the batch, its staged rows and its uploaded file. If it was COMMITTED, this also cascades
   * away every SalesInvoiceLine/Collection it created, and in turn every ComputeResultLine (and
   * CommissionComponent) of ANY run — including LOCKED ones — that was computed from those lines.
   * There's no DB-level guard against this (removed on purpose); the audit log records that the
   * delete happened, but not the amounts that existed before it.
   */
  async delete(batchId: string, user: RequestUser) {
    const batch = await this.prisma.importBatch.findUnique({ where: { id: batchId } });
    if (!batch) throw new NotFoundException();
    const [invoiceLines, collections] = await Promise.all([
      this.prisma.salesInvoiceLine.count({ where: { batchId } }),
      this.prisma.collection.count({ where: { batchId } }),
    ]);
    await this.prisma.importBatch.delete({ where: { id: batchId } });
    await unlink(batch.storedPath).catch(() => {});
    await this.audit.log({
      userId: user.id,
      action: 'import.delete',
      entity: 'ImportBatch',
      entityId: batchId,
      before: { type: batch.type, fileName: batch.fileName, status: batch.status, invoiceLines, collections },
    });
  }

  async list(type?: ImportType) {
    const rows = await this.prisma.importBatch.findMany({ where: type ? { type } : {}, orderBy: { createdAt: 'desc' }, take: 200 });
    const users = await this.userEmails(rows.map((r) => r.uploadedById));
    return rows.map((b) => this.batchView(b, users.get(b.uploadedById) ?? b.uploadedById));
  }

  async view(id: string): Promise<ImportBatchView> {
    const b = await this.prisma.importBatch.findUnique({ where: { id } });
    if (!b) throw new NotFoundException();
    const users = await this.userEmails([b.uploadedById]);
    const view = this.batchView(b, users.get(b.uploadedById) ?? b.uploadedById);
    if (b.type !== 'PRICELIST') return view;
    const counts = await this.prisma.$queryRaw<{ change: string | null; n: bigint }[]>`
      SELECT "parsed"->>'change' AS change, count(*) AS n FROM "ImportRow"
      WHERE "batchId" = ${id}::uuid AND "isDuplicate" = false AND "errors" IS NULL
      GROUP BY 1`;
    const n = (c: string) => Number(counts.find((x) => x.change === c)?.n ?? 0);
    return { ...view, newCount: n('NEW'), updatedCount: n('UPDATED') };
  }

  async rows(id: string, q: z.infer<typeof RowsQuery>) {
    const where: Prisma.ImportRowWhereInput = {
      batchId: id,
      ...(q.filter === 'errors' ? { NOT: { errors: { equals: Prisma.DbNull } } } : {}),
      ...(q.filter === 'duplicates' ? { isDuplicate: true } : {}),
      ...(q.filter === 'valid' ? { isDuplicate: false, errors: { equals: Prisma.DbNull } } : {}),
      ...(q.personId
        ? {
            OR: [
              { parsed: { path: ['asId'], equals: q.personId } },
              { parsed: { path: ['ssId'], equals: q.personId } },
              { parsed: { path: ['smId'], equals: q.personId } },
            ],
          }
        : {}),
      ...(q.filter === 'new' || q.filter === 'updated'
        ? { isDuplicate: false, errors: { equals: Prisma.DbNull }, parsed: { path: ['change'], equals: q.filter.toUpperCase() } }
        : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.importRow.findMany({ where, orderBy: { rowNo: 'asc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.importRow.count({ where }),
    ]);
    return { items: items.map((r) => ({ rowNo: r.rowNo, raw: r.raw, parsed: r.parsed, errors: r.errors ?? [], isDuplicate: r.isDuplicate })), total, page: q.page, pageSize: q.pageSize };
  }

  /**
   * Salespeople (AS/SS/SM) appearing anywhere in this batch's valid rows, each with their own
   * totals — picking one here is what drives the Reports view down to just their lines.
   */
  async people(id: string): Promise<{ id: string; code: string; fullName: string; role: string; lineCount: number; qty: string; liters: string; amount: string }[]> {
    const batch = await this.prisma.importBatch.findUnique({ where: { id } });
    if (!batch) throw new NotFoundException();
    const rows = await this.prisma.importRow.findMany({ where: { batchId: id, isDuplicate: false, errors: { equals: Prisma.DbNull } }, select: { parsed: true } });
    const byPerson = new Map<string, { lineCount: number; qty: Decimal; liters: Decimal; amount: Decimal }>();
    for (const r of rows) {
      const p = r.parsed as unknown as ResolvedSalesLine | null;
      if (!p) continue;
      const qty = D(p.qty);
      const amount = qty.times(D(p.unitPrice));
      const liters = D(p.liters);
      for (const personId of [p.asId, p.ssId, p.smId]) {
        if (!personId) continue;
        const a = byPerson.get(personId) ?? { lineCount: 0, qty: D('0'), liters: D('0'), amount: D('0') };
        a.lineCount++;
        a.qty = a.qty.plus(qty);
        a.liters = a.liters.plus(liters);
        a.amount = a.amount.plus(amount);
        byPerson.set(personId, a);
      }
    }
    const people = await this.prisma.person.findMany({ where: { id: { in: [...byPerson.keys()] } } });
    return people
      .map((pp) => {
        const a = byPerson.get(pp.id)!;
        return { id: pp.id, code: pp.code, fullName: pp.fullName, role: pp.role, lineCount: a.lineCount, qty: a.qty.toFixed(4), liters: a.liters.toFixed(4), amount: a.amount.toFixed(2) };
      })
      .sort((a, b) => a.fullName.localeCompare(b.fullName));
  }

  async errorReport(id: string): Promise<{ fileName: string; buffer: Buffer }> {
    const b = await this.prisma.importBatch.findUnique({ where: { id } });
    if (!b) throw new NotFoundException();
    const rows = await this.prisma.importRow.findMany({ where: { batchId: id, OR: [{ NOT: { errors: { equals: Prisma.DbNull } } }, { isDuplicate: true }] }, orderBy: { rowNo: 'asc' } });
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Errors');
    const rawKeys = [...new Set(rows.flatMap((r) => Object.keys((r.raw as object) ?? {})))];
    ws.addRow(['Row No', 'Problem', ...rawKeys]).font = { bold: true };
    for (const fe of (b.errors as unknown as ImportRowError[]) ?? []) ws.addRow([fe.rowNo || '', fe.message]);
    for (const r of rows) {
      const errs = ((r.errors as unknown as ImportRowError[]) ?? []).map((e) => e.message);
      if (r.isDuplicate && !errs.length) errs.push('Already imported (duplicate) — skipped');
      const raw = (r.raw as Record<string, unknown>) ?? {};
      ws.addRow([r.rowNo, errs.join('; '), ...rawKeys.map((k) => (raw[k] === null || raw[k] === undefined ? '' : String(raw[k])))]);
    }
    ws.columns.forEach((c, i) => (c.width = i === 1 ? 70 : 16));
    const buffer = Buffer.from(await wb.xlsx.writeBuffer());
    return { fileName: `${b.fileName.replace(/\.(xlsx|xlsm|csv)$/i, '')}-errors.xlsx`, buffer };
  }

  private async userEmails(ids: string[]) {
    const users = await this.prisma.user.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, email: true } });
    return new Map(users.map((u) => [u.id, u.email]));
  }

  private batchView(b: Prisma.ImportBatchGetPayload<object>, uploadedBy: string): ImportBatchView {
    return {
      id: b.id,
      type: b.type,
      fileName: b.fileName,
      status: b.status,
      rowCount: b.rowCount,
      validCount: b.validCount,
      errorCount: b.errorCount,
      duplicateCount: b.duplicateCount,
      uploadedBy,
      createdAt: b.createdAt.toISOString(),
      committedAt: b.committedAt?.toISOString() ?? null,
      errors: (b.errors as unknown as ImportRowError[]) ?? [],
    };
  }
}

@Controller('imports')
export class ImportsController {
  constructor(private readonly svc: ImportsService) {}

  @Post()
  @RequirePermission('imports:write')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_MB * 1024 * 1024 } }))
  upload(@UploadedFile() file: Express.Multer.File | undefined, @Body(new ZodPipe(CreateImportDto)) dto: z.infer<typeof CreateImportDto>, @CurrentUser() u: RequestUser) {
    return this.svc.upload(file, dto, u);
  }

  @Get()
  @RequirePermission('imports:read')
  list(@Query('type') type?: ImportType) {
    return this.svc.list(type);
  }

  @Get(':id')
  @RequirePermission('imports:read')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.view(id);
  }

  @Get(':id/rows')
  @RequirePermission('imports:read')
  rows(@Param('id', ParseUUIDPipe) id: string, @Query(new ZodPipe(RowsQuery)) q: z.infer<typeof RowsQuery>) {
    return this.svc.rows(id, q);
  }

  @Get(':id/people')
  @RequirePermission('imports:read')
  people(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.people(id);
  }

  @Get(':id/error-report')
  @RequirePermission('imports:read')
  async errorReport(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const { fileName, buffer } = await this.svc.errorReport(id);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(buffer);
  }

  @Post(':id/commit')
  @RequirePermission('imports:write')
  commit(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: RequestUser) {
    return this.svc.commit(id, u);
  }

  @Post(':id/discard')
  @RequirePermission('imports:write')
  discard(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: RequestUser) {
    return this.svc.discard(id, u);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('imports:write')
  delete(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: RequestUser) {
    return this.svc.delete(id, u);
  }
}

@Module({ controllers: [ImportsController], providers: [ImportsService] })
export class ImportsModule {}
