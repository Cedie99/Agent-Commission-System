/**
 * The commission worksheet: Finance's `Commission Computation` sheet for one month of a deposit collection
 * upload, computed when read from the report lines and the commission master data (customers, channel
 * pricelist, commission rules, TPF / SC listings). The math is in packages/shared/src/commission-worksheet.ts.
 *
 * Each line uses the customer version and rules version in force on its invoice date, the SRP (ERIC6 lists, channel
 * pricelist) in force on its SO date (the Sales Register upload; rules `srpDate`), and the term limits / grace from the
 * confidential engine settings. Finance picks the TPF no. and SC code per line
 * (stored on CollectionReportLine). Commission is totalled by agent code: a People record isn't needed.
 *
 * CONFIDENTIAL: lines carry actualDays (reveals the grace period). commission:* is Finance and Admin only.
 */
import { Prisma, type CollectionReportLine } from '@prisma/client';
import { BadRequestException, Body, ConflictException, Controller, Get, Injectable, Module, NotFoundException, Patch, Query, Res } from '@nestjs/common';
import {
  applyPayoutRegister,
  CHANNELS,
  D,
  CommissionRules,
  computeWorksheetLine,
  agentCode,
  invoiceLineKey,
  nameKey,
  monthPayoutStatus,
  paidSharesAltered,
  registerCounts,
  type ComponentAmounts,
  type PaidShare,
  type PayoutMonthsView,
  type WorksheetLine,
  type WorksheetPayeeRole,
  perLiterTypedOf,
  pricePerLiter,
  reportCells,
  erpSrpFor,
  erpPriceKey,
  erpListKey,
  erpListSrp,
  type ErpPriceRow,
  invoiceListNames,
  PACKAGING_MULTIPLIERS,
  SRP_INVOICE_LIST,
  indexErpPrices,
  documentKey,
  indexSalesOrders,
  withPackagingLiters,
  srpLookupDate,
  srpReferenceOn,
  similarItemSrp,
  reportMonthFromFileName,
  SetWorksheetInputsDto,
  summarizeWorksheet,
  tpfSuggestions,
  WORKBOOK_COMMISSION_RULES,
  WorksheetExportQuery,
  WorksheetQuery,
  reportSheetName,
  saleTeam,
  type Channel,
  type WorksheetContext,
  type WorksheetCustomer,
  type WorksheetLineInput,
  type WorksheetOverrides,
  type WorksheetTerms,
  type WorksheetView,
} from '@ocs/shared';
import type { Response } from 'express';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, RequirePermission, type RequestUser } from '../common/auth';
import { dateFromIso, isoDate, toD, wire } from '../common/convert';
import { PrismaService } from '../common/prisma.service';
import { sendPdf } from '../common/pdf';
import { sendXlsx } from '../common/xlsx';
import { ZodPipe } from '../common/zod.pipe';
import { signatureNames } from '../settings/file-signatures';
import { agentFileName, agentWorkbook, worksheetFileName, worksheetWorkbook, type FileFormat } from './worksheet-export';
import { agentPdf, worksheetPdf } from './worksheet-pdf';
import { describeShare, paidSharesOf, PAYOUT_INCLUDE, payoutBatchViews } from './payout-lock';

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
    const empty = { setup: { customers: 0, pricelists: 0, ruleVersions: 0, erpPrices: 0, erpSrpChannels: [] }, lines: [], summary: summarizeWorksheet([]), payouts: [], register: registerCounts([]), agentNames: {}, unlinkedSalesmen: [] };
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
    const { computed, pricelists, ruleVersions, erpSrpChannels, unlinkedSalesmen } = await this.computeLines(rows);
    const lines = await this.withRegister(batch.id, computed, () => month);
    const payouts = await payoutBatchViews(this.prisma, await this.prisma.commissionPayout.findMany({ where: { OR: [{ month }, { shares: { some: { month } } }] }, orderBy: { lockedAt: 'desc' }, include: PAYOUT_INCLUDE }));
    const summary = summarizeWorksheet(lines);

    return {
      uploads,
      batch,
      months,
      month,
      setup: { customers: await this.prisma.customerAccount.count(), pricelists, ruleVersions, erpPrices: await this.prisma.erpPriceListItem.count(), erpSrpChannels },
      lines,
      summary,
      payouts,
      register: registerCounts(lines),
      agentNames: await this.agentNames(lines.flatMap((l) => [l.asCode, l.ssCode, l.smCode, l.tp.code, l.sc.code, ...l.payouts.map((p) => p.code)]).filter((c): c is string => !!c)),
      unlinkedSalesmen,
      baganiItems: await this.baganiItems(lines.map((l) => l.itemNumber)),
      options,
    };
  }

  /** The given item numbers that are on an ERIC6 price list named BAGANI ("-O" codes matched as one product). */
  async baganiItems(itemNumbers: readonly string[]): Promise<string[]> {
    const rows = await this.prisma.erpPriceListItem.findMany({ where: { priceList: { contains: 'BAGANI', mode: 'insensitive' } }, select: { itemCode: true }, distinct: ['itemCode'] });
    const keys = new Set(rows.map((r) => erpPriceKey(r.itemCode)));
    return [...new Set(itemNumbers)].filter((n) => keys.has(erpPriceKey(n)));
  }

  /**
   * Applies the payout register to computed lines of one upload: a share paid from the line's month shows what was
   * paid, one paid from another month isn't paid again, and one "possibly paid before" is held until Finance confirms.
   */
  private async withRegister(batchId: string, computed: readonly WorksheetLine[], monthOf: (l: WorksheetLine) => string): Promise<WorksheetLine[]> {
    const paid = await paidSharesOf(this.prisma, computed.map((l) => l.lineKey!));
    const possibly = await this.possiblyPaid(batchId, computed);
    return computed.map((l) => applyPayoutRegister(l, paid.get(l.lineKey!) ?? [], monthOf(l), possibly.get(l.id) ?? []));
  }

  /**
   * Shares paid on another line with the same invoice no., item and role, whose line isn't in this upload any more:
   * ERIC6 may have changed the line's details (customer name, quantity, amount) between uploads. By line id.
   */
  private async possiblyPaid(batchId: string, lines: readonly WorksheetLine[]): Promise<Map<string, PaidShare[]>> {
    const out = new Map<string, PaidShare[]>();
    const norm = (s: string) => s.trim().toUpperCase();
    const invoiceNos = [...new Set(lines.map((l) => l.invoiceNo))];
    const shares: { lineKey: string; invoiceNo: string; itemNumber: string; share: PaidShare }[] = [];
    for (let i = 0; i < invoiceNos.length; i += 5000) {
      const rows = await this.prisma.commissionPayoutShare.findMany({
        where: { invoiceNo: { in: invoiceNos.slice(i, i + 5000) } },
        select: { lineKey: true, month: true, invoiceNo: true, itemNumber: true, role: true, code: true, amount: true, components: true, payout: { select: { id: true, lockedAt: true } } },
      });
      for (const r of rows) {
        shares.push({
          lineKey: r.lineKey,
          invoiceNo: norm(r.invoiceNo),
          itemNumber: norm(r.itemNumber),
          share: { payoutId: r.payout.id, month: r.month, lockedAt: r.payout.lockedAt.toISOString(), role: r.role as WorksheetPayeeRole, code: r.code, amount: toD(r.amount).toFixed(2), components: r.components as ComponentAmounts },
        });
      }
    }
    const ownKeys = new Set(lines.map((l) => l.lineKey!));
    const others = shares.filter((s) => !ownKeys.has(s.lineKey));
    if (!others.length) return out;
    // A paid line that is still in this upload (any month) is a different invoice line, not a changed one.
    const stillHere = new Set(
      (
        await this.prisma.collectionReportLine.findMany({
          where: { batchId, invoiceNo: { in: [...new Set(others.map((s) => s.invoiceNo))], mode: 'insensitive' } },
          select: { customerName: true, invoiceNo: true, invoiceDate: true, itemNumber: true, quantity: true, amount: true },
        })
      ).map(lineKeyOf),
    );
    const byInvoiceItem = new Map<string, PaidShare[]>();
    for (const s of others) {
      if (stillHere.has(s.lineKey)) continue;
      const k = `${s.invoiceNo}|${s.itemNumber}`;
      (byInvoiceItem.get(k) ?? byInvoiceItem.set(k, []).get(k)!).push(s.share);
    }
    for (const l of lines) {
      const hit = byInvoiceItem.get(`${norm(l.invoiceNo)}|${norm(l.itemNumber)}`);
      if (hit) out.set(l.id, hit);
    }
    return out;
  }

  /**
   * Every month of an upload: what its worksheet owes, what was paid and what is left (the Payouts page's "By month").
   * Computes the whole upload at once.
   */
  async monthsOverview(batchId?: string): Promise<PayoutMonthsView> {
    const uploads = await this.uploads();
    const batch = batchId ? (uploads.find((u) => u.id === batchId) ?? null) : (uploads[0] ?? null);
    if (batchId && !batch) throw new BadRequestException('That upload has no deposit collection report lines');
    if (!batch) return { uploads, batch: null, months: [] };
    const rows = await this.prisma.collectionReportLine.findMany({ where: { batchId: batch.id, excluded: false } });
    const monthById = new Map(rows.map((r) => [r.id, r.month]));
    const { computed } = await this.computeLines(rows);
    const lines = await this.withRegister(batch.id, computed, (l) => monthById.get(l.id)!);
    const byMonth = new Map<string, WorksheetLine[]>();
    for (const l of lines) {
      const m = monthById.get(l.id)!;
      (byMonth.get(m) ?? byMonth.set(m, []).get(m)!).push(l);
    }
    const months = [...byMonth.entries()].sort(([a], [b]) => (a < b ? 1 : -1)).map(([m, ls]) => monthPayoutStatus(m, ls));
    return { uploads, batch, months };
  }

  /**
   * The lines of an upload collected (OR/CR date) from `from` to `to`, every month, computed with the payout register
   * applied (a weekly payout). Lines on hold owe nothing.
   */
  /**
   * Agent code → name: the person in People whose code or one of whose aliases is that code (agent codes are Finance's
   * names for people; a People record is optional, so a code may have no name).
   */
  async agentNames(codes: Iterable<string>): Promise<Record<string, string>> {
    const wanted = new Set([...codes].map(agentCode));
    if (!wanted.size) return {};
    const out: Record<string, string> = {};
    const people = await this.prisma.person.findMany({ select: { code: true, fullName: true, aliases: true }, orderBy: { code: 'asc' } });
    // A person's own code wins over another person's alias.
    for (const pass of [(p: (typeof people)[number]) => [p.code], (p: (typeof people)[number]) => p.aliases])
      for (const p of people) for (const c of pass(p).map(agentCode)) if (wanted.has(c) && !(c in out)) out[c] = p.fullName;
    return out;
  }

  async linesCollected(batchId: string, from: string, to: string): Promise<WorksheetLine[]> {
    const rows = await this.prisma.collectionReportLine.findMany({ where: { batchId, excluded: false, orDate: { gte: dateFromIso(from), lte: dateFromIso(to) } } });
    if (!rows.length) return [];
    const monthById = new Map(rows.map((r) => [r.id, r.month]));
    const { computed } = await this.computeLines(rows);
    return this.withRegister(batchId, computed, (l) => monthById.get(l.id)!);
  }

  /** The uploads with report lines (latest first), for the Payouts page. */
  uploadsList() {
    return this.uploads();
  }

  /** Computes report lines (of any upload) with the master data in force on their invoice dates; the payout register isn't applied. */
  async computeLines(
    rows: readonly CollectionReportLine[],
  ): Promise<{ computed: WorksheetLine[]; pricelists: number; ruleVersions: number; erpSrpChannels: string[]; unlinkedSalesmen: WorksheetView['unlinkedSalesmen'] }> {
    // Each upload's credit memos on these lines (same invoice and item), whatever month their CM date is in.
    const memos = await this.prisma.collectionCreditMemo.findMany({
      where: { batchId: { in: [...new Set(rows.map((r) => r.batchId))] }, invoiceNo: { in: [...new Set(rows.map((r) => r.invoiceNo))] } },
      orderBy: [{ cmDate: 'asc' }, { cmNo: 'asc' }],
      select: { batchId: true, invoiceNo: true, itemNumber: true, cmNo: true, cmDate: true },
    });
    const memosByLine = new Map<string, { cmNo: string; cmDate: string }[]>();
    for (const m of memos) {
      const k = `${m.batchId}${m.invoiceNo}${m.itemNumber}`;
      const list = memosByLine.get(k) ?? memosByLine.set(k, []).get(k)!;
      if (!list.some((x) => x.cmNo === m.cmNo)) list.push({ cmNo: m.cmNo, cmDate: isoDate(m.cmDate) });
    }
    const carriedIds = [...new Set(rows.flatMap((r) => (r.carriedFromBatchId ? [r.carriedFromBatchId] : [])))];
    const carriedNames = new Map(
      carriedIds.length ? (await this.prisma.importBatch.findMany({ where: { id: { in: carriedIds } }, select: { id: true, fileName: true } })).map((b) => [b.id, b.fileName]) : [],
    );
    const creditMemosOf = (r: CollectionReportLine) => memosByLine.get(`${r.batchId}${r.invoiceNo}${r.itemNumber}`) ?? [];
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
        lineKey: lineKeyOf(r),
        packaging: cells.packaging,
        priceList: r.priceList,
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
        creditMemos: creditMemosOf(r),
        resolution: r.resolvedReason ? { reason: r.resolvedReason, by: r.resolvedById, at: r.resolvedAt?.toISOString() ?? '' } : null,
        carriedFrom: r.carriedFromBatchId ? (carriedNames.get(r.carriedFromBatchId) ?? 'an earlier upload (deleted)') : null,
        paidBeforeCleared: r.paidBeforeCleared,
      };
    });
    // Who resolved: their email, not their id.
    const resolverIds = [...new Set(inputs.flatMap((l) => (l.resolution?.by ? [l.resolution.by] : [])))];
    const resolvers = new Map((await this.prisma.user.findMany({ where: { id: { in: resolverIds } }, select: { id: true, email: true } })).map((u) => [u.id, u.email]));
    for (const l of inputs) if (l.resolution?.by) l.resolution.by = resolvers.get(l.resolution.by) ?? null;

    // Each invoice line's Sales Order (the SRP date), from the Sales Register uploads in use; the latest upload of an invoice wins.
    const invoiceKeys = [...new Set(inputs.map((l) => documentKey(l.invoiceNo)))];
    const soRefs: Parameters<typeof indexSalesOrders>[0][number][] = [];
    for (let i = 0; i < invoiceKeys.length; i += 5000) {
      const found = await this.prisma.salesOrderLine.findMany({
        where: { documentKey: { in: invoiceKeys.slice(i, i + 5000) }, batch: { type: 'SALES_ORDERS', status: 'VALIDATED' } },
        select: { documentNo: true, itemNumber: true, soNo: true, orderDate: true, transactionCode: true, unitPrice: true, litersPerUnit: true, batch: { select: { createdAt: true } } },
      });
      for (const f of found)
        soRefs.push({
          documentNo: f.documentNo,
          itemNumber: f.itemNumber,
          soNo: f.soNo,
          orderDate: isoDate(f.orderDate),
          uploadedAt: f.batch.createdAt.toISOString(),
          transactionCode: f.transactionCode,
          unitPrice: wire(f.unitPrice),
          litersPerUnit: wire(f.litersPerUnit),
        });
    }
    const findSo = indexSalesOrders(soRefs);
    for (const l of inputs) {
      const so = findSo(l.invoiceNo, l.itemNumber);
      // ERIC6's Liters is 0 for some items: the price is then divided by the liters of the line's packaging (12X1 → 12 L).
      (l as WorksheetLineInput).salesOrder = so.found
        ? { soNo: so.soNo, orderDate: so.orderDate, price: withPackagingLiters(so.price, PACKAGING_MULTIPLIERS[l.packaging], l.itemNumber) }
        : { notFound: so.reason };
    }

    const customerKeys = [...new Set(inputs.map((l) => nameKey(l.customerName)))];
    const productKeys = [...new Set(inputs.map((l) => l.itemNumber.toUpperCase()))];
    const tpfKeys = [...new Set(inputs.flatMap((l) => (l.tpfNo ? [l.tpfNo.toUpperCase()] : [])))];
    const scKeys = [...new Set(inputs.flatMap((l) => (l.scCode ? [l.scCode.toUpperCase()] : [])))];
    const [customers, pricelists, ruleVersions, settings, tpfs, scs, suggestable, agentNameRows] = await Promise.all([
      this.prisma.customerAccount.findMany({ where: { nameKey: { in: customerKeys } }, include: { versions: { orderBy: { effectiveFrom: 'asc' } } } }),
      this.prisma.channelPricelist.findMany({ orderBy: { effectiveFrom: 'asc' }, include: { items: { where: { productKey: { in: productKeys } } } } }),
      this.prisma.commissionRuleVersion.findMany({ orderBy: { effectiveFrom: 'asc' } }),
      this.prisma.engineSetting.findMany({ where: { key: { in: [...TERM_KEYS] } }, orderBy: { effectiveFrom: 'asc' } }),
      this.prisma.tpfAgreement.findMany({ where: { tpfKey: { in: tpfKeys } } }),
      this.prisma.specialCommission.findMany({ where: { scKey: { in: scKeys } } }),
      this.prisma.tpfAgreement.findMany({ where: { active: true }, select: { tpfNo: true, type: true, customerKey: true, invoiceNo: true, active: true } }),
      this.prisma.erpAgentName.findMany({ select: { name: true, agentCode: true } }),
    ]);
    // ERIC6 salesman name → agent code (Master data). AS / SS / SM come from the invoice's Salesman column (decided 2026-12-17).
    const agentCodeOfName = new Map(agentNameRows.map((n) => [n.name, n.agentCode]));
    const codeOfName = (name: string) => agentCodeOfName.get(name) ?? null;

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
    // ERIC6 brand lists named by any rules version (srpFromErpList), e.g. "DISTRIBUTOR" for DR.
    const suffixes = [...new Set(rules.flatMap((v) => Object.values(v.rules.srpFromErpList).filter((x): x is string => !!x && x !== SRP_INVOICE_LIST)))];
    const erpIndex = indexErpPrices(
      suffixes.length
        ? (
            await this.prisma.erpPriceListItem.findMany({
              where: { OR: suffixes.map((sfx) => ({ priceList: { endsWith: ` ${sfx}`, mode: 'insensitive' as const } })), NOT: { priceList: { startsWith: 'DRO', mode: 'insensitive' } } },
              select: { priceList: true, itemCode: true, unit: true, effectiveFrom: true, unitPrice: true },
            })
          ).map((r) => ({ priceList: r.priceList, itemCode: r.itemCode, unit: r.unit, effectiveFrom: isoDate(r.effectiveFrom), unitPrice: r.unitPrice.toFixed() }))
        : [],
      suffixes,
    );

    // The lists the invoices were billed on (Price List column), for channels whose SRP is the invoice's own list or as the
    // fallback when a product isn't in the channel's list.
    const needInvoiceLists = rules.some((v) => v.rules.srpInvoiceListFallback || Object.values(v.rules.srpFromErpList).includes(SRP_INVOICE_LIST));
    const invoiceIndex = new Map<string, ErpPriceRow[]>();
    if (needInvoiceLists) {
      const wanted = new Set(inputs.flatMap((l) => invoiceListNames(l.priceList)));
      const names = (await this.prisma.erpPriceListItem.findMany({ distinct: ['priceList'], select: { priceList: true } })).map((r) => r.priceList).filter((n) => wanted.has(erpListKey(n)));
      const listRows = names.length
        ? await this.prisma.erpPriceListItem.findMany({ where: { priceList: { in: names } }, select: { priceList: true, itemCode: true, unit: true, effectiveFrom: true, unitPrice: true } })
        : [];
      for (const r of listRows) {
        const k = erpPriceKey(r.itemCode);
        const list = invoiceIndex.get(k) ?? invoiceIndex.set(k, []).get(k)!;
        list.push({ priceList: r.priceList, itemCode: r.itemCode, unit: r.unit, effectiveFrom: isoDate(r.effectiveFrom), unitPrice: r.unitPrice.toFixed() });
      }
    }
    const invoiceListSrpOf = (l: (typeof inputs)[number], date: string) => {
      if (!needInvoiceLists) return undefined;
      const liters = PACKAGING_MULTIPLIERS[l.packaging];
      return erpListSrp(invoiceIndex.get(erpPriceKey(l.itemNumber)), invoiceListNames(l.priceList), date, l.packaging, liters);
    };

    // ERIC6 SRP per liter: the price of the unit the line was sold in (its packaging on the deposit report, e.g. "12X1" →
    // BOX ÷ 12 L), so no channel pricelist is needed; else the unit and liters of the channel pricelist's packaging.
    const erpSrpOf = (l: (typeof inputs)[number], date: string, item: { packaging: string | null; litersPerPackage: Prisma.Decimal | null } | undefined) => {
      const rows = erpIndex.get(erpPriceKey(l.itemNumber));
      const liters = PACKAGING_MULTIPLIERS[l.packaging];
      const fromLine = liters && D(liters).gt(0) ? erpSrpFor(rows, date, l.packaging, liters) : {};
      if (Object.keys(fromLine).length || !item) return fromLine;
      return erpSrpFor(rows, date, item.packaging, wire(item.litersPerPackage));
    };

    // Similar items (Sales Support's SRP references) of these products, and their ERIC6 brand list prices per liter of
    // their own package of the line's kind (a drum line: the similar item's D200 drum price ÷ 200 L).
    const references = suffixes.length
      ? await this.prisma.srpReference.findMany({ where: { itemKey: { in: productKeys } }, select: { itemKey: true, referenceKey: true, referenceCode: true, referenceDescription: true, effectiveFrom: true } })
      : [];
    const referencesByItem = new Map<string, { referenceKey: string; referenceCode: string; referenceDescription: string | null; effectiveFrom: string }[]>();
    for (const r of references) (referencesByItem.get(r.itemKey) ?? referencesByItem.set(r.itemKey, []).get(r.itemKey)!).push({ ...r, effectiveFrom: isoDate(r.effectiveFrom) });
    const similarItemOf = (l: (typeof inputs)[number], date: string): WorksheetContext['similarItem'] => {
      const ref = srpReferenceOn(referencesByItem.get(l.itemNumber.toUpperCase()), date);
      if (!ref) return null;
      const erpSrp = similarItemSrp(erpIndex.get(ref.referenceKey), date, l.packaging, ref.referenceDescription);
      return { itemNumber: ref.referenceCode, description: ref.referenceDescription, from: ref.effectiveFrom, erpSrp };
    };

    for (const l of inputs) {
      const s = tpfSuggestions(l, suggestable);
      if (s.length) (l as { tpfSuggested?: string[] }).tpfSuggested = s;
    }
    const computed = inputs.map((l, i) => {
      const version = inForce(customerByKey.get(nameKey(l.customerName))?.versions ?? [], l.invoiceDate);
      // The salesman team at the time of the sale (the invoice's Salesman column), else the customer's team.
      const team = saleTeam(rows[i]!.salesman, codeOfName);
      const customer: WorksheetCustomer | null = version
        ? {
            channel: version.channel,
            commissionType: version.commissionType,
            ...(team
              ? { asCode: team.asCode, ssCode: team.ssCode, smCode: team.smCode, structure: team.structure, teamFrom: 'SALE' as const, unlinkedSalesmen: team.unlinked }
              : { asCode: version.asCode, ssCode: version.ssCode, smCode: version.smCode, structure: version.structure, teamFrom: 'CUSTOMER' as const }),
          }
        : null;
      const lineRules = inForce(rules, l.invoiceDate)?.rules ?? WORKBOOK_COMMISSION_RULES;
      // Every SRP is looked up on this date (the SO date, or the invoice date: rules srpDate). None: no lookup, the line is held.
      const srpDate = srpLookupDate(l, lineRules);
      const pricelist = srpDate ? inForce(pricelists, srpDate) : null;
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
        rules: lineRules,
        terms: termsFor(l.invoiceDate),
        customer,
        srpPerLiter,
        erpSrp: suffixes.length && srpDate ? erpSrpOf(l, srpDate, item) : undefined,
        invoiceListSrp: srpDate ? invoiceListSrpOf(l, srpDate) : undefined,
        similarItem: srpDate ? similarItemOf(l, srpDate) : undefined,
        tpf: tpf ? { tpfNo: tpf.tpfNo, tpCode: tpf.tpCode, amountPerLiter: wire(tpf.amountPerLiter), active: tpf.active } : null,
        sc: sc ? { scCode: sc.scCode, personCode: sc.personCode, amountPerLiter: wire(sc.amountPerLiter), active: sc.active } : null,
      };
      return computeWorksheetLine(l, ctx);
    });

    const latest = rules.at(-1)?.rules.srpFromErpList ?? {};
    const erpSrpChannels = Object.entries(latest).flatMap(([c, list]) => (list ? [c] : []));
    // Salesman names with no agent code on held lines (the worksheet page links them).
    const unlinked = new Map<string, number>();
    computed.forEach((l, i) => {
      if (!l.exceptions.some((e) => e.code === 'SALESMAN_NOT_LINKED')) return;
      for (const n of saleTeam(rows[i]!.salesman, codeOfName)?.unlinked ?? []) unlinked.set(n, (unlinked.get(n) ?? 0) + 1);
    });
    const unlinkedSalesmen = [...unlinked].map(([name, lines]) => ({ name, lines })).sort((a, b) => b.lines - a.lines || a.name.localeCompare(b.name));
    return { computed, pricelists: pricelists.length, ruleVersions: ruleVersions.length, erpSrpChannels, unlinkedSalesmen };
  }

  /**
   * The upload and month asked for (the page's) as an Excel or PDF file, or only one agent code's lines and total
   * when `role` and `code` are given: see worksheet-export.ts and worksheet-pdf.ts. "Prepared by" and "Approved by"
   * carry the names saved on the Settings page; with no Prepared by saved, the downloading account's name (never the
   * email; signatureNames in settings/file-signatures.ts). A missing name leaves its line blank.
   */
  async exportFile(q: WorksheetExportQuery, format: FileFormat, user: RequestUser): Promise<{ fileName: string; buffer: Buffer }> {
    const [v, by] = await Promise.all([this.view(q), signatureNames(this.prisma, user.id)]);
    if (!v.month) throw new NotFoundException('There are no commission worksheet lines to download');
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

  /**
   * Sets Finance's manual columns on many lines. A TPF no. / SC code must be in its listing. A change that would alter
   * a share already paid by a payout batch (its agent or amount) is refused: the line is computed with the change first.
   */
  async setInputs(dto: SetWorksheetInputsDto, user: RequestUser) {
    if (dto.tpfNo && !(await this.prisma.tpfAgreement.findUnique({ where: { tpfKey: dto.tpfNo } }))) {
      throw new BadRequestException(`TPF no. ${dto.tpfNo} isn’t in the TPF Listing`);
    }
    if (dto.scCode && !(await this.prisma.specialCommission.findUnique({ where: { scKey: dto.scCode } }))) {
      throw new BadRequestException(`SC code ${dto.scCode} isn’t in the Special Comm Listing`);
    }
    const rows = await this.prisma.collectionReportLine.findMany({ where: { id: { in: dto.lineIds } } });
    if (rows.length !== dto.lineIds.length) throw new BadRequestException('Some of those lines no longer exist. Reload the worksheet.');
    const before = rows.map((r) => ({
      id: r.id,
      tpfNo: r.tpfNo,
      scCode: r.scCode,
      creditApproved: r.creditApproved,
      discountOverrides: r.discountOverrides,
      srpOverride: r.srpOverride,
      noPriceCommission: r.noPriceCommission,
      cmDeduction: r.cmDeduction,
      resolvedReason: r.resolvedReason,
      paidBeforeCleared: r.paidBeforeCleared,
    }));

    const data: Prisma.CollectionReportLineUpdateManyMutationInput = {};
    if (dto.tpfNo !== undefined) data.tpfNo = dto.tpfNo;
    if (dto.scCode !== undefined) data.scCode = dto.scCode;
    if (dto.creditApproved !== undefined) data.creditApproved = dto.creditApproved;
    if (dto.srpPerLiter !== undefined) data.srpOverride = dto.srpPerLiter === null ? null : new Prisma.Decimal(dto.srpPerLiter);
    if (dto.noPriceCommission !== undefined) data.noPriceCommission = dto.noPriceCommission ?? false;
    if (dto.cmDeduction !== undefined) data.cmDeduction = dto.cmDeduction === null ? null : new Prisma.Decimal(dto.cmDeduction);
    if (dto.clearPaidBefore !== undefined) data.paidBeforeCleared = !!dto.clearPaidBefore;
    if (dto.resolveReason !== undefined) {
      data.resolvedReason = dto.resolveReason;
      data.resolvedById = dto.resolveReason === null ? null : user.id;
      data.resolvedAt = dto.resolveReason === null ? null : new Date();
    }
    const discountsOf = (r: CollectionReportLine) => (dto.discounts && Object.keys(dto.discounts).length ? mergeDiscounts(r.discountOverrides, dto.discounts) : r.discountOverrides);

    // Commission already paid can't change: compute the lines with a paid share as they would be after the change.
    const paid = await paidSharesOf(this.prisma, rows.map(lineKeyOf));
    const withPaid = rows.filter((r) => paid.has(lineKeyOf(r)));
    if (withPaid.length) {
      const after = withPaid.map((r): CollectionReportLine => ({
        ...r,
        tpfNo: dto.tpfNo !== undefined ? dto.tpfNo : r.tpfNo,
        scCode: dto.scCode !== undefined ? dto.scCode : r.scCode,
        creditApproved: dto.creditApproved !== undefined ? dto.creditApproved : r.creditApproved,
        srpOverride: dto.srpPerLiter !== undefined ? (dto.srpPerLiter === null ? null : new Prisma.Decimal(dto.srpPerLiter)) : r.srpOverride,
        noPriceCommission: dto.noPriceCommission !== undefined ? (dto.noPriceCommission ?? false) : r.noPriceCommission,
        cmDeduction: dto.cmDeduction !== undefined ? (dto.cmDeduction === null ? null : new Prisma.Decimal(dto.cmDeduction)) : r.cmDeduction,
        discountOverrides: (discountsOf(r) ?? null) as CollectionReportLine['discountOverrides'],
      }));
      const { computed } = await this.computeLines(after);
      const altered = computed.flatMap((l) => paidSharesAltered(l, paid.get(l.lineKey!) ?? []).map((s) => `${l.invoiceNo} ${l.itemNumber}: ${describeShare(s)}`));
      if (altered.length) {
        throw new ConflictException(
          `Not saved: this would change commission already paid (${altered.slice(0, 5).join('; ')}${altered.length > 5 ? `; and ${altered.length - 5} more` : ''}). Leave those lines out, or reopen that payout batch on the Payouts page first.`,
        );
      }
    }

    await this.prisma.$transaction(async (tx) => {
      if (Object.keys(data).length) await tx.collectionReportLine.updateMany({ where: { id: { in: dto.lineIds } }, data });
      // Discount flags merge into each line's own overrides (null = back to automatic).
      if (dto.discounts && Object.keys(dto.discounts).length) {
        for (const r of rows) {
          const merged = discountsOf(r);
          await tx.collectionReportLine.update({ where: { id: r.id }, data: { discountOverrides: merged ?? Prisma.DbNull } });
        }
      }
      await this.audit.log(
        { userId: user.id, action: 'worksheet.inputs', entity: 'CollectionReportLine', entityId: dto.lineIds.length === 1 ? dto.lineIds[0] : null, before, after: { ...dto } },
        tx,
      );
    });
    return { updated: rows.length };
  }
}

/** A line's discount overrides with `change` applied (null = back to automatic); null when none are left. */
function mergeDiscounts(current: Prisma.JsonValue | null, change: NonNullable<SetWorksheetInputsDto['discounts']>): Record<string, boolean> | null {
  const merged = { ...((current ?? {}) as Record<string, boolean>) };
  for (const [k, val] of Object.entries(change)) {
    if (val === null) delete merged[k];
    else if (val !== undefined) merged[k] = val;
  }
  return Object.keys(merged).length ? merged : null;
}

/** The payout register's key of a report line (export values, not Finance's adjustments). */
export const lineKeyOf = (r: Pick<CollectionReportLine, 'customerName' | 'invoiceNo' | 'invoiceDate' | 'itemNumber' | 'quantity' | 'amount'>) =>
  invoiceLineKey({ customerName: r.customerName, invoiceNo: r.invoiceNo, invoiceDate: isoDate(r.invoiceDate), itemNumber: r.itemNumber, quantity: r.quantity.toString(), amount: r.amount.toString() });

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

@Module({ controllers: [WorksheetController], providers: [WorksheetService], exports: [WorksheetService] })
export class WorksheetModule {}
