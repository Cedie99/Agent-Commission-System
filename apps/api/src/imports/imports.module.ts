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
  Patch,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Prisma, type ImportType } from '@prisma/client';
import {
  AdjustReportLineDto,
  CreateImportDto,
  D,
  ImportMappingConfig,
  documentKey,
  joinSplitReportRows,
  importPermission,
  mapRawReportHeaders,
  mapSalesOrderHeaders,
  parseSalesOrderRow,
  SALES_ORDER_HEADERS,
  SALES_ORDER_OPTIONAL_HEADERS,
  salesOrderCells,
  type SalesOrderLine as SalesRegisterLine,
  packagingOf,
  parseRawReportRow,
  RAW_REPORT_HEADERS,
  reportCells,
  reportItemNumber,
  reportMonthFromFileName,
  ReportQuery,
  reportSheetName,
  selectReportLines,
  splitReportSalesman,
  sum,
  volumeOf,
  type CreditMemoView,
  type ImportBatchView,
  type ImportRowError,
  type RawReportHeader,
  type RawReportLine,
  type ReportAgent,
  type ReportRowView,
  type ReportSelectionStats,
  type ReportView,
} from '@ocs/shared';
import ExcelJS from 'exceljs';
import type { Response } from 'express';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { assertPermission, CurrentUser, RequirePermission, type RequestUser } from '../common/auth';
import { isoDate, toPrisma, toPrismaOrNull } from '../common/convert';
import { FileStore, receivedFile, type ReceivedFile } from '../common/file-store';
import { PrismaService } from '../common/prisma.service';
import { sendXlsx } from '../common/xlsx';
import { ZodPipe } from '../common/zod.pipe';
import { JobsService, QUEUES } from '../jobs/jobs.service';
import { failStuckBatches } from '../jobs/stuck-batches';
import { describeShare, paidSharesOf } from '../worksheet/payout-lock';
import { lineKeyOf } from '../worksheet/worksheet.module';
import { carryForward } from '../worksheet/carry-forward';
import {
  duplicatesWithinFile,
  mapHeaders,
  planPriceListRows,
  priceListKey,
  readRawReportSheet,
  readSalesRegister,
  readSheet,
  stagePriceListRow,
  validateRows,
  type SavedPriceListRow,
  type StagedPriceListRow,
} from './parse';

/** What committing a price list import did: NEW items added, UPDATED rows (new versions or corrections). */
interface PriceListCommit {
  inserted: number;
  updated: number;
  changes: { row: string; change: string }[];
}
import { reportWorkbook } from './report-export';
import { bulkInsert, type BulkColumn } from '../common/bulk-insert';

/** A staged row (the upload's raw view and error report). Empty errors and a missing parse are stored as NULL. */
interface StagedRow {
  rowNo: number;
  raw: Record<string, unknown>;
  parsed: unknown;
  errors: readonly ImportRowError[];
  isDuplicate: boolean;
}
const importRowColumns = (batchId: string): BulkColumn<StagedRow>[] => [
  { name: 'batchId', type: 'uuid', value: () => batchId },
  { name: 'rowNo', type: 'int', value: (r) => r.rowNo },
  { name: 'raw', type: 'jsonb', value: (r) => r.raw },
  { name: 'parsed', type: 'jsonb', value: (r) => (r.parsed === null || r.parsed === undefined ? null : (r.parsed as object)) },
  { name: 'errors', type: 'jsonb', value: (r) => (r.errors.length ? r.errors : null) },
  { name: 'isDuplicate', type: 'bool', value: (r) => r.isDuplicate },
];
/** A deposit report line or credit memo: its payment (or CM) date and no. go to these columns. */
const reportLineColumns = (batchId: string, dateCol: 'orDate' | 'cmDate', noCol: 'orNo' | 'cmNo'): BulkColumn<RawReportLine & { month: string }>[] => [
  { name: 'batchId', type: 'uuid', value: () => batchId },
  { name: 'sourceRowNo', type: 'int', value: (l) => l.rowNo },
  { name: 'month', type: 'text', value: (l) => l.month },
  { name: 'invoiceDate', type: 'date', value: (l) => l.invoiceDate },
  { name: 'invoiceNo', type: 'text', value: (l) => l.invoiceNo },
  { name: 'customerName', type: 'text', value: (l) => l.customerName },
  { name: 'itemNumber', type: 'text', value: (l) => l.itemNumber },
  { name: 'itemDescription', type: 'text', value: (l) => l.itemDescription },
  { name: 'quantity', type: 'numeric', value: (l) => l.quantity },
  { name: 'amount', type: 'numeric', value: (l) => l.amount },
  { name: dateCol, type: 'date', value: (l) => l.orDate },
  { name: noCol, type: 'text', value: (l) => l.orNo },
  { name: 'salesman', type: 'text', value: (l) => l.salesman },
  { name: 'priceList', type: 'text', value: (l) => l.priceList },
];

// Deposit reports, price lists and Sales Registers (a year of CU010 .xls can pass 20 MB). Master data has its own limit.
const MAX_MB = Number.parseInt(process.env.MAX_UPLOAD_MB ?? '100', 10);

const RowsQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(1000).default(200),
  /** new / updated: price list rows only (see planPriceListRows). */
  filter: z.enum(['all', 'errors', 'duplicates', 'valid', 'new', 'updated']).default('all'),
});

type ReportLineRecord = Prisma.CollectionReportLineGetPayload<object>;

@Injectable()
export class ImportsService implements OnModuleInit {
  private readonly log = new Logger(ImportsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jobs: JobsService,
    private readonly audit: AuditService,
    private readonly files: FileStore,
  ) {}

  async onModuleInit() {
    void this.jobs.work<{ batchId: string }>(QUEUES.IMPORT_VALIDATE, ({ batchId }) => this.validate(batchId));
  }

  /**
   * COLLECTIONS (the default): the raw ERIC6 deposit collection report, fixed format, no mapping.
   * PRICELIST: the ERIC6 "Price List Item" export, read through its column mapping. SALES is retired.
   * SALES_ORDERS: ERIC6's Sales Register by invoice (CU010, a legacy .xls): each invoice line's Sales Order and SO date.
   */
  async upload(file: ReceivedFile | undefined, dto: z.infer<typeof CreateImportDto>, user: RequestUser) {
    if (!file) throw new BadRequestException('No file uploaded (field "file")');
    // .xlsm is read as a plain workbook (ERIC6 exports price lists as .xlsm); macros are never run.
    // A legacy .xls (ERIC6's own export format) is read with SheetJS (readXlsSheets in parse.ts).
    // A Sales Register can also be ERIC6's PDF of it (text, not a scan): readSalesRegister reads it with pdf.js.
    const pdf = /\.pdf$/i.test(file.originalname);
    if (pdf && dto.type !== 'SALES_ORDERS') throw new BadRequestException('Only a Sales Register (Sales orders page) can be uploaded as a PDF');
    if (!pdf && !/\.(xlsx|xlsm|xls|csv)$/i.test(file.originalname)) throw new BadRequestException('Only .xlsx, .xlsm, .xls and .csv files are supported (and .pdf for a Sales Register)');
    if (dto.type === 'SALES') throw new BadRequestException('Sales import is retired — upload the ERIC6 deposit collection report instead');
    let mappingId: string | null = null;
    if (dto.type === 'PRICELIST') {
      const mapping = dto.mappingId
        ? await this.prisma.importMapping.findUnique({ where: { id: dto.mappingId } })
        : await this.prisma.importMapping.findFirst({ where: { importType: dto.type, isDefault: true } });
      if (!mapping || mapping.importType !== dto.type) throw new BadRequestException(`No ${dto.type} column mapping configured`);
      mappingId = mapping.id;
    }
    const fileHash = createHash('sha256').update(file.buffer).digest('hex');
    const storedPath = await this.files.save(file);
    const batch = await this.prisma.importBatch.create({
      data: { type: dto.type, fileName: file.originalname, fileHash, storedPath, mappingId, uploadedById: user.id },
    });
    await this.jobs.send(QUEUES.IMPORT_VALIDATE, { batchId: batch.id });
    return this.view(batch.id);
  }

  /**
   * Background job: read the raw ERIC6 report, stage every row (for the raw view and the error report),
   * then generate the report lines for every month in the file at once (collection-report.ts rules 1–3).
   */
  async validate(batchId: string) {
    const batch = await this.prisma.importBatch.findUniqueOrThrow({ where: { id: batchId }, include: { mapping: true } });
    if (batch.status !== 'UPLOADED') return;
    if (batch.type === 'PRICELIST') return this.validatePriceList(batch);
    if (batch.type === 'SALES_ORDERS') return this.validateSalesOrders(batch);
    await this.prisma.importBatch.update({ where: { id: batchId }, data: { status: 'VALIDATING' } });
    const fileErrors: ImportRowError[] = [];
    try {
      const sheet = await readRawReportSheet(await this.files.read(batch.storedPath), batch.fileName);
      const { index, missing } = mapRawReportHeaders(sheet.headers);
      if (missing.length) {
        fileErrors.push({
          rowNo: 1,
          message: `This isn't the ERIC6 deposit collection report${sheet.sheetName ? ` (read sheet "${sheet.sheetName}")` : ''}. Missing columns: ${missing.join(', ')}. Found: ${sheet.headers.filter(Boolean).join(', ') || 'none'}`,
        });
        return await this.finish(batchId, { status: 'FAILED', rowCount: sheet.rows.length, fileErrors });
      }
      const prior = await this.prisma.importBatch.findFirst({ where: { fileHash: batch.fileHash, status: 'VALIDATED', id: { not: batchId } }, orderBy: { createdAt: 'desc' } });
      if (prior) fileErrors.push({ rowNo: 0, message: `Warning: the same file was already uploaded on ${prior.createdAt.toISOString().slice(0, 10)} (${prior.fileName})` });

      // ERIC6's .xls writes each line over two rows (payment half, then invoice half): join them first.
      const split = joinSplitReportRows(sheet.rows, index);
      if (split.joined) {
        fileErrors.push({ rowNo: 0, message: `Note: this file has each line on two rows (ERIC6's .xls layout); ${split.joined.toLocaleString()} pairs of rows were joined into one line each. Row numbers are the first row of each pair.` });
      }
      const staged = split.rows.map(([rowNo, cells]) => {
        const byHeader = Object.fromEntries(RAW_REPORT_HEADERS.map((h) => [h, cells[index[h]] ?? null])) as Record<RawReportHeader, unknown>;
        const res = parseRawReportRow(rowNo, byHeader);
        const raw = Object.fromEntries(Object.entries(byHeader).map(([k, v]) => [k, v instanceof Date ? v.toISOString().slice(0, 10) : v]));
        return { rowNo, raw, line: res.line, errors: res.errors.map((message) => ({ rowNo, message })) };
      });
      const valid = staged.map((s) => s.line).filter((l): l is RawReportLine => l !== null);
      const { lines, creditMemos, stats } = selectReportLines(valid);
      const paidMonths = (
        await this.prisma.commissionPayout.findMany({ where: { month: { in: [...new Set(lines.map((l) => l.month))] } }, distinct: ['month'], select: { month: true }, orderBy: { month: 'asc' } })
      ).map((p) => p.month);
      if (paidMonths.length) {
        fileErrors.push({
          rowNo: 0,
          message: `Warning: commission was already paid from ${paidMonths.join(', ')} (Payouts page). Shares already paid aren't paid again, whichever upload or month they appear in.`,
        });
      }

      await this.prisma.$transaction(
        async (tx) => {
          await tx.importRow.deleteMany({ where: { batchId } });
          await tx.collectionReportLine.deleteMany({ where: { batchId } });
          await tx.collectionCreditMemo.deleteMany({ where: { batchId } });
          await bulkInsert(tx, 'ImportRow', importRowColumns(batchId), staged.map((r) => ({ rowNo: r.rowNo, raw: r.raw, parsed: null, errors: r.errors, isDuplicate: false })));
          await bulkInsert(tx, 'CollectionReportLine', reportLineColumns(batchId, 'orDate', 'orNo'), lines);
          await bulkInsert(tx, 'CollectionCreditMemo', reportLineColumns(batchId, 'cmDate', 'cmNo'), creditMemos);
        },
        { timeout: 300_000 },
      );
      // Finance's manual columns and adjustments from the latest earlier upload with the same invoice line.
      try {
        const c = await carryForward(this.prisma, batchId);
        if (c.lines) {
          fileErrors.push({
            rowNo: 0,
            message: `Note: Finance's manual columns and adjustments were carried forward to ${c.lines.toLocaleString()} line${c.lines > 1 ? 's' : ''} from ${c.sources.map((x) => `${x.fileName} (${x.lines.toLocaleString()})`).join(', ')}.`,
          });
          await this.audit.log({ userId: batch.uploadedById, action: 'worksheet.carry-forward', entity: 'ImportBatch', entityId: batchId, after: c });
        }
      } catch (e) {
        this.log.error(e);
        fileErrors.push({ rowNo: 0, message: `Warning: Finance's manual columns couldn't be carried forward from earlier uploads (${e instanceof Error ? e.message : String(e)}). Set them again on the worksheet.` });
      }
      const errorCount = staged.filter((r) => r.errors.length).length;
      await this.finish(batchId, {
        status: lines.length > 0 ? 'VALIDATED' : 'FAILED',
        rowCount: staged.length,
        validCount: valid.length,
        errorCount,
        reportStats: stats,
        fileErrors: lines.length > 0 ? fileErrors : [...fileErrors, { rowNo: 0, message: 'No rows could be used for the report' }],
      });
    } catch (e) {
      this.log.error(e);
      fileErrors.push({ rowNo: 0, message: `Could not read file: ${e instanceof Error ? e.message : String(e)}` });
      await this.finish(batchId, { status: 'FAILED', fileErrors });
    }
  }

  /**
   * Background job for a Sales Register (CU010) upload: read every "Page 1" part, stage each row (the raw view and the
   * error report) and save its lines as SalesOrderLine. Like a deposit report, it is in use as soon as it is read
   * (VALIDATED); Discard or Delete takes it out. The worksheet takes each invoice's SO from its latest upload.
   */
  private async validateSalesOrders(batch: Prisma.ImportBatchGetPayload<object>) {
    const batchId = batch.id;
    await this.prisma.importBatch.update({ where: { id: batchId }, data: { status: 'VALIDATING' } });
    const fileErrors: ImportRowError[] = [];
    try {
      const sheet = await readSalesRegister(await this.files.read(batch.storedPath), batch.fileName);
      const cols = mapSalesOrderHeaders(sheet.headers);
      if (cols.missing.length) {
        fileErrors.push({
          rowNo: 1,
          message:
            sheet.pageOfRow && !sheet.headers.length
              ? "No Sales Register header (Document No., SO Number…) was found in this PDF. A scanned or photographed copy has no text to read: export CU010 from ERIC6 as a PDF or .xls"
              : `This isn't ERIC6's Sales Register (CU010). Missing columns: ${cols.missing.join(', ')}. Found: ${sheet.headers.filter(Boolean).join(', ') || 'none'}`,
        });
        return await this.finish(batchId, { status: 'FAILED', rowCount: sheet.rows.length, fileErrors });
      }
      const prior = await this.prisma.importBatch.findFirst({ where: { fileHash: batch.fileHash, type: 'SALES_ORDERS', status: 'VALIDATED', id: { not: batchId } }, orderBy: { createdAt: 'desc' } });
      if (prior) fileErrors.push({ rowNo: 0, message: `Warning: the same file was already uploaded on ${prior.createdAt.toISOString().slice(0, 10)} (${prior.fileName})` });

      const staged = sheet.rows.flatMap(([rowNo, cells]) => {
        const res = parseSalesOrderRow(rowNo, cells, cols);
        if (!res) return []; // a group row ("SALES OFFICE :HEAD OFFICE") or a blank one
        const raw = Object.fromEntries(Object.entries(salesOrderCells(cells, cols)).map(([k, v]) => [k, v instanceof Date ? v.toISOString().slice(0, 10) : v]));
        const page = sheet.pageOfRow?.get(rowNo);
        return [{ rowNo, raw, line: res.line, errors: res.errors.map((message) => ({ rowNo, message: page ? `PDF page ${page}: ${message}` : message })) }];
      });
      const lines = staged.map((s) => s.line).filter((l): l is SalesRegisterLine => l !== null);

      // What the file covers, and invoices billed from several SOs (the worksheet then matches them by item).
      const sosByDoc = new Map<string, Set<string>>();
      for (const l of lines) {
        const k = documentKey(l.documentNo);
        (sosByDoc.get(k) ?? sosByDoc.set(k, new Set()).get(k)!).add(`${l.soNo} (${l.orderDate})`);
      }
      if (lines.length) {
        const range = (ds: string[]) => `${ds.reduce((a, b) => (b < a ? b : a))} to ${ds.reduce((a, b) => (b > a ? b : a))}`;
        fileErrors.push({
          rowNo: 0,
          message: `Note: ${sosByDoc.size.toLocaleString()} invoices dated ${range(lines.map((l) => l.documentDate))}, from SOs dated ${range(lines.map((l) => l.orderDate))}.`,
        });
      }
      const multi = [...sosByDoc.entries()].filter(([, sos]) => sos.size > 1);
      if (multi.length) {
        fileErrors.push({
          rowNo: 0,
          message: `Note: ${multi.length.toLocaleString()} invoice${multi.length > 1 ? 's are' : ' is'} billed from several SOs, matched by item on the worksheet (e.g. ${multi
            .slice(0, 3)
            .map(([d, sos]) => `${d}: ${[...sos].join(', ')}`)
            .join('; ')}).`,
        });
      }

      await this.prisma.$transaction(
        async (tx) => {
          await tx.importRow.deleteMany({ where: { batchId } });
          await tx.salesOrderLine.deleteMany({ where: { batchId } });
          await bulkInsert(tx, 'ImportRow', importRowColumns(batchId), staged.map((r) => ({ rowNo: r.rowNo, raw: r.raw, parsed: r.line, errors: r.errors, isDuplicate: false })));
          await bulkInsert<SalesRegisterLine>(tx, 'SalesOrderLine', [
            { name: 'batchId', type: 'uuid', value: () => batchId },
            { name: 'sourceRowNo', type: 'int', value: (l) => l.rowNo },
            { name: 'transactionCode', type: 'text', value: (l) => l.transactionCode },
            { name: 'documentNo', type: 'text', value: (l) => l.documentNo },
            { name: 'documentKey', type: 'text', value: (l) => documentKey(l.documentNo) },
            { name: 'documentDate', type: 'date', value: (l) => l.documentDate },
            { name: 'soNo', type: 'text', value: (l) => l.soNo },
            { name: 'orderDate', type: 'date', value: (l) => l.orderDate },
            { name: 'customerName', type: 'text', value: (l) => l.customerName },
            { name: 'itemNumber', type: 'text', value: (l) => l.itemNumber },
            { name: 'itemDescription', type: 'text', value: (l) => l.itemDescription },
            { name: 'quantity', type: 'numeric', value: (l) => l.quantity },
            { name: 'unit', type: 'text', value: (l) => l.unit },
            { name: 'unitPrice', type: 'numeric', value: (l) => l.unitPrice },
            { name: 'litersPerUnit', type: 'numeric', value: (l) => l.litersPerUnit },
          ], lines);
        },
        { timeout: 300_000 },
      );
      const errorCount = staged.filter((r) => r.errors.length).length;
      await this.finish(batchId, {
        status: lines.length > 0 ? 'VALIDATED' : 'FAILED',
        rowCount: staged.length,
        validCount: lines.length,
        errorCount,
        fileErrors: lines.length > 0 ? fileErrors : [...fileErrors, { rowNo: 0, message: 'No invoice lines could be read' }],
      });
    } catch (e) {
      this.log.error(e);
      fileErrors.push({ rowNo: 0, message: `Could not read file: ${e instanceof Error ? e.message : String(e)}` });
      await this.finish(batchId, { status: 'FAILED', fileErrors });
    }
  }

/** Background job for a price list upload: map, validate, plan NEW / UPDATED / already imported, stage rows. */
  private async validatePriceList(batch: Prisma.ImportBatchGetPayload<{ include: { mapping: true } }>) {
    const batchId = batch.id;
    await this.prisma.importBatch.update({ where: { id: batchId }, data: { status: 'VALIDATING' } });
    const fileErrors: ImportRowError[] = [];
    try {
      const cfg = ImportMappingConfig.parse(batch.mapping?.config ?? {});
      const sheet = await readSheet(await this.files.read(batch.storedPath), batch.fileName, cfg);
      const { index, missing } = mapHeaders(batch.type, sheet.headers, cfg);
      if (missing.length) {
        fileErrors.push({ rowNo: cfg.headerRow, message: `Missing required columns: ${missing.join(', ')}. Found headers: ${sheet.headers.filter(Boolean).join(', ')}` });
        return await this.finish(batchId, { status: 'FAILED', rowCount: sheet.rows.length, fileErrors });
      }
      const prior = await this.prisma.importBatch.findFirst({ where: { fileHash: batch.fileHash, status: 'COMMITTED', id: { not: batchId } } });
      if (prior) fileErrors.push({ rowNo: 0, message: `Warning: identical file already committed on ${prior.committedAt?.toISOString().slice(0, 10)} (${prior.fileName})` });
      const staged = await this.stagePriceList(sheet, index, cfg);
      await this.prisma.$transaction(
        async (tx) => {
          await tx.importRow.deleteMany({ where: { batchId } });
          await bulkInsert(tx, 'ImportRow', importRowColumns(batchId), staged);
        },
        { timeout: 300_000 }, // a full ERIC6 price list is ~46,000 rows; bigger uploads take longer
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
    // createdAt / updatedAt as Prisma sets them on create: the same moment, in UTC.
    const now = new Date().toISOString();
    await bulkInsert<StagedPriceListRow>(tx, 'ErpPriceListItem', [
      { name: 'priceList', type: 'text', value: (r) => r.priceList },
      { name: 'itemCode', type: 'text', value: (r) => r.itemCode },
      { name: 'itemDescription', type: 'text', value: (r) => r.itemDescription },
      { name: 'unit', type: 'text', value: (r) => r.unit },
      { name: 'effectiveFrom', type: 'date', value: (r) => r.effectiveFrom },
      { name: 'unitPrice', type: 'numeric', value: (r) => r.unitPrice },
      { name: 'discount1', type: 'numeric', value: (r) => r.discount1 },
      { name: 'discount2', type: 'numeric', value: (r) => r.discount2 },
      { name: 'discount3', type: 'numeric', value: (r) => r.discount3 },
      { name: 'priceBreak', type: 'bool', value: (r) => r.priceBreak },
      { name: 'remarks', type: 'text', value: (r) => r.remarks },
      { name: 'batchId', type: 'uuid', value: () => batchId },
      { name: 'createdAt', type: 'timestamp', value: () => now },
      { name: 'updatedAt', type: 'timestamp', value: () => now },
    ], toCreate);
    for (const u of toReplace) await tx.erpPriceListItem.update({ where: { id: u.id }, data: values(u.row) });
    return { inserted: added, updated: changes.length, changes };
  }
  /** Saves a validated price list import into ErpPriceListItem. Deposit collection uploads have nothing to commit: their report is ready once read. */
  async commit(batchId: string, user: RequestUser) {
    const batch = await this.prisma.importBatch.findUnique({ where: { id: batchId } });
    if (!batch) throw new NotFoundException();
    if (batch.type !== 'PRICELIST') throw new ConflictException('Only price list imports are committed; a deposit collection report or Sales Register is in use as soon as it is read');
    if (batch.status !== 'VALIDATED') throw new ConflictException(`Batch is ${batch.status}; only VALIDATED batches can be committed`);
    const rows = await this.prisma.importRow.findMany({ where: { batchId, isDuplicate: false, errors: { equals: Prisma.DbNull } }, orderBy: { rowNo: 'asc' } });
    const result = await this.prisma.$transaction(
      (tx) =>
        this.commitPriceList(
          tx,
          batchId,
          rows.map((r) => r.parsed as unknown as StagedPriceListRow),
        ),
      { timeout: 300_000 },
    );
    await this.prisma.importBatch.update({ where: { id: batchId }, data: { status: 'COMMITTED', committedAt: new Date() } });
    await this.audit.log({
      userId: user.id,
      action: 'import.commit',
      entity: 'ImportBatch',
      entityId: batchId,
      // Price list imports record what changed (old → new price) for every updated row.
      after: { type: batch.type, inserted: result.inserted, updated: result.updated, changes: result.changes },
    });
    return { ...(await this.view(batchId)), inserted: result.inserted, updated: result.updated };
  }

  async discard(batchId: string, user: RequestUser) {
    const batch = await this.prisma.importBatch.findUnique({ where: { id: batchId } });
    if (!batch) throw new NotFoundException();
    if (batch.status === 'COMMITTED') throw new ConflictException('Committed batches cannot be discarded');
    await this.prisma.importBatch.update({ where: { id: batchId }, data: { status: 'DISCARDED' } });
    await this.audit.log({ userId: user.id, action: 'import.discard', entity: 'ImportBatch', entityId: batchId, before: { status: batch.status } });
    return this.view(batchId);
  }

  private async finish(
    batchId: string,
    r: { status: 'VALIDATED' | 'FAILED'; rowCount?: number; validCount?: number; errorCount?: number; duplicateCount?: number; reportStats?: ReportSelectionStats; fileErrors: ImportRowError[] },
  ) {
    await this.prisma.importBatch.update({
      where: { id: batchId },
      data: {
        status: r.status,
        rowCount: r.rowCount ?? 0,
        validCount: r.validCount ?? 0,
        errorCount: r.errorCount ?? 0,
        duplicateCount: r.duplicateCount ?? 0,
        reportStats: r.reportStats ? (r.reportStats as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
        errors: r.fileErrors as unknown as Prisma.InputJsonValue,
      },
    });
  }

  /** Removes the batch, its staged rows, its report lines (with Finance's adjustments) and its uploaded file. */
  async delete(batchId: string, user: RequestUser) {
    const batch = await this.prisma.importBatch.findUnique({ where: { id: batchId } });
    if (!batch) throw new NotFoundException();
    if (await this.prisma.erpPriceListItem.count({ where: { batchId } })) {
      throw new ConflictException('This price list import saved prices that are still in use (Price Lists → Saved prices), so it cannot be deleted');
    }
    const [reportLines, creditMemos, adjustedLines, invoiceLines, collections] = await Promise.all([
      this.prisma.collectionReportLine.count({ where: { batchId } }),
      this.prisma.collectionCreditMemo.count({ where: { batchId } }),
      this.prisma.collectionReportLine.count({ where: { batchId, adjustedAt: { not: null } } }),
      this.prisma.salesInvoiceLine.count({ where: { batchId } }),
      this.prisma.collection.count({ where: { batchId } }),
    ]);
    await this.prisma.importBatch.delete({ where: { id: batchId } });
    await this.files.remove(batch.storedPath);
    await this.audit.log({
      userId: user.id,
      action: 'import.delete',
      entity: 'ImportBatch',
      entityId: batchId,
      before: { type: batch.type, fileName: batch.fileName, status: batch.status, reportLines, creditMemos, adjustedLines, invoiceLines, collections },
    });
  }

  async list(type?: ImportType) {
    await failStuckBatches(this.prisma);
    const rows = await this.prisma.importBatch.findMany({ where: type ? { type } : {}, orderBy: { createdAt: 'desc' }, take: 200 });
    const users = await this.userEmails(rows.map((r) => r.uploadedById));
    return rows.map((b) => this.batchView(b, users.get(b.uploadedById) ?? b.uploadedById));
  }

  /** An import's type, for the permission it needs (price list imports belong to the price list pages). */
  async typeOf(id: string): Promise<ImportType> {
    const b = await this.prisma.importBatch.findUnique({ where: { id }, select: { type: true } });
    if (!b) throw new NotFoundException();
    return b.type;
  }

  async view(id: string): Promise<ImportBatchView> {
    await failStuckBatches(this.prisma);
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

  /** The uploaded rows exactly as read (the raw `Page 1` view). */
  async rows(id: string, q: z.infer<typeof RowsQuery>) {
    const where: Prisma.ImportRowWhereInput = {
      batchId: id,
      ...(q.filter === 'errors' ? { NOT: { errors: { equals: Prisma.DbNull } } } : {}),
      ...(q.filter === 'duplicates' ? { isDuplicate: true } : {}),
      ...(q.filter === 'valid' ? { isDuplicate: false, errors: { equals: Prisma.DbNull } } : {}),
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

  // ───────────── the generated report ─────────────

  async agents(): Promise<ReportAgent[]> {
    const rows = await this.prisma.reportAgent.findMany({ orderBy: { position: 'asc' } });
    return rows.map((a) => ({ name: a.name, type: a.type }));
  }

  /**
   * Months in the batch (with sheet rows or credit memos), and which one to show: the one asked for, else the
   * one named in the file name ("… FOR JUNE 2026"), else the latest month with sheet rows.
   */
  private async months(batchId: string, fileName: string, asked?: string) {
    const [lineGroups, cmGroups] = await Promise.all([
      this.prisma.collectionReportLine.groupBy({ by: ['month'], where: { batchId }, _count: { _all: true } }),
      this.prisma.collectionCreditMemo.groupBy({ by: ['month'], where: { batchId }, _count: { _all: true } }),
    ]);
    const byMonth = new Map<string, { month: string; rows: number; creditMemos: number }>();
    const at = (month: string) => byMonth.get(month) ?? byMonth.set(month, { month, rows: 0, creditMemos: 0 }).get(month)!;
    for (const g of lineGroups) at(g.month).rows = g._count._all;
    for (const g of cmGroups) at(g.month).creditMemos = g._count._all;
    const months = [...byMonth.values()].sort((a, b) => (a.month < b.month ? 1 : -1));
    const fromName = reportMonthFromFileName(fileName);
    const month = asked ?? (fromName && byMonth.has(fromName) ? fromName : (months.find((m) => m.rows > 0) ?? months[0])?.month ?? null);
    return { months, month };
  }

  private creditMemoView(c: Prisma.CollectionCreditMemoGetPayload<object>): CreditMemoView {
    const quantity = c.quantity.toFixed(4);
    const packaging = packagingOf(c.itemDescription);
    const item = reportItemNumber(c.itemNumber);
    return {
      id: c.id,
      sourceRowNo: c.sourceRowNo,
      invoiceDate: isoDate(c.invoiceDate),
      invoiceNo: c.invoiceNo,
      customerName: c.customerName,
      itemNumber: item.value,
      itemDescription: c.itemDescription,
      quantity,
      packaging,
      volume: volumeOf(packaging, D(quantity)).toFixed(4),
      amount: c.amount.toFixed(4),
      cmDate: isoDate(c.cmDate),
      cmNo: c.cmNo,
      ...splitReportSalesman(c.salesman),
      priceList: c.priceList,
    };
  }

  private rowView(l: ReportLineRecord, agents: ReportAgent[]): ReportRowView {
    const quantity = l.quantity.toFixed(4);
    const amount = l.amount.toFixed(4);
    return {
      ...reportCells(
        {
          invoiceDate: isoDate(l.invoiceDate),
          invoiceNo: l.invoiceNo,
          customerName: l.customerName,
          itemNumber: l.itemNumber,
          itemDescription: l.itemDescription,
          quantity,
          amount,
          orDate: isoDate(l.orDate),
          orNo: l.orNo,
          salesman: l.salesman,
          priceList: l.priceList,
          adjQuantity: l.adjQuantity?.toFixed(4) ?? null,
          adjAmount: l.adjAmount?.toFixed(4) ?? null,
        },
        agents,
      ),
      id: l.id,
      sourceRowNo: l.sourceRowNo,
      excluded: l.excluded,
      note: l.note,
      originalQuantity: quantity,
      originalAmount: amount,
      adjusted: l.adjQuantity !== null || l.adjAmount !== null || l.excluded,
      adjustedAt: l.adjustedAt?.toISOString() ?? null,
    };
  }

  async report(id: string, asked?: string): Promise<ReportView> {
    const b = await this.prisma.importBatch.findUnique({ where: { id } });
    if (!b) throw new NotFoundException();
    const { months, month } = await this.months(id, b.fileName, asked);
    const [lines, cms, agents] = await Promise.all([
      month ? this.prisma.collectionReportLine.findMany({ where: { batchId: id, month }, orderBy: [{ orDate: 'desc' }, { sourceRowNo: 'asc' }] }) : Promise.resolve([]),
      month ? this.prisma.collectionCreditMemo.findMany({ where: { batchId: id, month }, orderBy: [{ cmDate: 'desc' }, { sourceRowNo: 'asc' }] }) : Promise.resolve([]),
      this.agents(),
    ]);
    const rows = lines.map((l) => this.rowView(l, agents));
    const kept = rows.filter((r) => !r.excluded);
    const creditMemos = cms.map((c) => this.creditMemoView(c));
    return {
      batchId: id,
      fileName: b.fileName,
      month,
      sheetName: month ? reportSheetName(month) : '',
      months,
      rows,
      agents,
      totals: {
        rows: kept.length,
        quantity: sum(kept.map((r) => D(r.quantity))).toFixed(4),
        volume: sum(kept.map((r) => D(r.volume))).toFixed(4),
        amount: sum(kept.map((r) => D(r.amount))).toFixed(4),
        official: sum(kept.flatMap((r) => (r.official === null ? [] : [D(r.official)]))).toFixed(4),
        adjustedRows: rows.filter((r) => r.adjusted && !r.excluded).length,
        excludedRows: rows.filter((r) => r.excluded).length,
      },
      creditMemos,
      creditMemoTotals: {
        rows: creditMemos.length,
        quantity: sum(creditMemos.map((c) => D(c.quantity))).toFixed(4),
        volume: sum(creditMemos.map((c) => D(c.volume))).toFixed(4),
        amount: sum(creditMemos.map((c) => D(c.amount))).toFixed(4),
      },
    };
  }

  /** The month's sheet as .xlsx, without the rows Finance excluded. */
  async reportFile(id: string, asked?: string): Promise<{ fileName: string; buffer: Buffer }> {
    const r = await this.report(id, asked);
    if (!r.month) throw new NotFoundException('This import has no report rows');
    const buffer = await reportWorkbook(
      r.sheetName,
      r.rows.filter((x) => !x.excluded),
      r.agents,
    );
    return { fileName: `DEPOSIT COLLECTION ${r.sheetName}.xlsx`, buffer };
  }

  /** Finance's manual adjustment of one line: replacement Quantity / Amount, exclusion, note. */
  async adjust(batchId: string, lineId: string, dto: AdjustReportLineDto, user: RequestUser): Promise<ReportRowView> {
    const before = await this.prisma.collectionReportLine.findFirst({ where: { id: lineId, batchId } });
    if (!before) throw new NotFoundException();
    // Commission already paid on this invoice line can't change (quantity, amount or exclusion change it).
    const paid = (await paidSharesOf(this.prisma, [lineKeyOf(before)])).get(lineKeyOf(before)) ?? [];
    if (paid.length && (dto.quantity !== undefined || dto.amount !== undefined || dto.excluded !== undefined)) {
      throw new ConflictException(`Commission on this line was already paid (${paid.map(describeShare).join('; ')}), so its quantity, amount or exclusion can't change. Reopen that payout batch on the Payouts page first.`);
    }
    const data: Prisma.CollectionReportLineUpdateInput = { adjustedById: user.id, adjustedAt: new Date() };
    if (dto.quantity !== undefined) data.adjQuantity = toPrismaOrNull(dto.quantity);
    if (dto.amount !== undefined) data.adjAmount = toPrismaOrNull(dto.amount);
    if (dto.excluded !== undefined) data.excluded = dto.excluded;
    if (dto.note !== undefined) data.note = dto.note || null;
    const after = await this.prisma.collectionReportLine.update({ where: { id: lineId }, data });
    const pick = (l: ReportLineRecord) => ({ invoiceNo: l.invoiceNo, itemNumber: l.itemNumber, orNo: l.orNo, adjQuantity: l.adjQuantity, adjAmount: l.adjAmount, excluded: l.excluded, note: l.note });
    await this.audit.log({ userId: user.id, action: 'report.adjust', entity: 'CollectionReportLine', entityId: lineId, before: pick(before), after: pick(after) });
    return this.rowView(after, await this.agents());
  }

  async errorReport(id: string): Promise<{ fileName: string; buffer: Buffer }> {
    const b = await this.prisma.importBatch.findUnique({ where: { id } });
    if (!b) throw new NotFoundException();
    const rows = await this.prisma.importRow.findMany({ where: { batchId: id, NOT: { errors: { equals: Prisma.DbNull } } }, orderBy: { rowNo: 'asc' } });
    const headers: readonly string[] = b.type === 'SALES_ORDERS' ? [...SALES_ORDER_HEADERS, ...SALES_ORDER_OPTIONAL_HEADERS] : RAW_REPORT_HEADERS;
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Errors');
    ws.addRow(['Row No', 'Problem', ...headers]).font = { bold: true };
    for (const fe of (b.errors as unknown as ImportRowError[]) ?? []) ws.addRow([fe.rowNo || '', fe.message]);
    for (const r of rows) {
      const errs = ((r.errors as unknown as ImportRowError[]) ?? []).map((e) => e.message);
      const raw = (r.raw as Record<string, unknown>) ?? {};
      ws.addRow([r.rowNo, errs.join('; '), ...headers.map((k) => (raw[k] === null || raw[k] === undefined ? '' : String(raw[k])))]);
    }
    ws.columns.forEach((c, i) => (c.width = i === 1 ? 70 : 16));
    const buffer = Buffer.from(await wb.xlsx.writeBuffer());
    return { fileName: `${b.fileName.replace(/\.(xlsx|xlsm|xls|csv|pdf)$/i, '')}-errors.xlsx`, buffer };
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
      reportStats: (b.reportStats as unknown as ReportSelectionStats | null) ?? null,
    };
  }
}

/**
 * Deposit report imports need imports:*; price list imports need pricelists:* (Sales Support), see importPermission.
 * Routes shared by both let either in, then check the one the import's type needs.
 */
const READ = ['imports:read', 'pricelists:read'] as const;
const WRITE = ['imports:write', 'pricelists:write'] as const;

@Controller('imports')
export class ImportsController {
  constructor(
    private readonly svc: ImportsService,
    private readonly files: FileStore,
  ) {}

  private async allow(u: RequestUser, id: string, access: 'read' | 'write') {
    assertPermission(u, importPermission(await this.svc.typeOf(id), access));
  }

  @Post()
  @RequirePermission(WRITE)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_MB * 1024 * 1024 } }))
  async upload(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body(new ZodPipe(CreateImportDto)) dto: z.infer<typeof CreateImportDto>,
    @Body() body: { uploadKey?: unknown; fileName?: unknown },
    @CurrentUser() u: RequestUser,
  ) {
    assertPermission(u, importPermission(dto.type, 'write'));
    return this.svc.upload(await receivedFile(this.files, file, body, MAX_MB), dto, u);
  }

  @Get()
  @RequirePermission(READ)
  list(@CurrentUser() u: RequestUser, @Query('type') type?: ImportType) {
    assertPermission(u, type ? importPermission(type, 'read') : 'imports:read');
    return this.svc.list(type);
  }

  @Get(':id')
  @RequirePermission(READ)
  async get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: RequestUser) {
    await this.allow(u, id, 'read');
    return this.svc.view(id);
  }

  @Get(':id/rows')
  @RequirePermission(READ)
  async rows(@Param('id', ParseUUIDPipe) id: string, @Query(new ZodPipe(RowsQuery)) q: z.infer<typeof RowsQuery>, @CurrentUser() u: RequestUser) {
    await this.allow(u, id, 'read');
    return this.svc.rows(id, q);
  }

  @Get(':id/report')
  @RequirePermission('imports:read')
  report(@Param('id', ParseUUIDPipe) id: string, @Query(new ZodPipe(ReportQuery)) q: z.infer<typeof ReportQuery>) {
    return this.svc.report(id, q.month);
  }

  @Get(':id/report.xlsx')
  @RequirePermission('imports:read')
  async reportFile(@Param('id', ParseUUIDPipe) id: string, @Query(new ZodPipe(ReportQuery)) q: z.infer<typeof ReportQuery>, @Res() res: Response) {
    const { fileName, buffer } = await this.svc.reportFile(id, q.month);
    sendXlsx(res, fileName, buffer);
  }

  @Patch(':id/report/lines/:lineId')
  @RequirePermission('imports:write')
  adjust(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('lineId', ParseUUIDPipe) lineId: string,
    @Body(new ZodPipe(AdjustReportLineDto)) dto: AdjustReportLineDto,
    @CurrentUser() u: RequestUser,
  ) {
    return this.svc.adjust(id, lineId, dto, u);
  }

  @Get(':id/error-report')
  @RequirePermission(READ)
  async errorReport(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: RequestUser, @Res() res: Response) {
    await this.allow(u, id, 'read');
    const { fileName, buffer } = await this.svc.errorReport(id);
    sendXlsx(res, fileName, buffer);
  }

  @Post(':id/commit')
  @RequirePermission(WRITE)
  async commit(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: RequestUser) {
    await this.allow(u, id, 'write');
    return this.svc.commit(id, u);
  }

  @Post(':id/discard')
  @RequirePermission(WRITE)
  async discard(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: RequestUser) {
    await this.allow(u, id, 'write');
    return this.svc.discard(id, u);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission(WRITE)
  async delete(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: RequestUser) {
    await this.allow(u, id, 'write');
    return this.svc.delete(id, u);
  }
}

@Module({ controllers: [ImportsController], providers: [ImportsService], exports: [ImportsService] })
export class ImportsModule {}
