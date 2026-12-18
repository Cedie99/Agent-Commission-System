/**
 * The master data import: Finance's commission workbook (or a file with the same sheets) → customers, people,
 * a pricelist version, TP agreements and special commissions; or ERIC6's Customer Master / Employee Master exports →
 * customers (AS / SS / SM from their salesman team) and salesman teams (packages/shared/src/erp-masters.ts). Upload → read in the background and compared
 * with what is saved (NEW / UPDATED / UNCHANGED / DUPLICATE, with the reasons) → Finance commits the lists
 * they choose. Nothing is saved until then, and nothing already saved is deleted by an import.
 */
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleInit,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Prisma } from '@prisma/client';
import {
  agentCode,
  CHANNELS,
  CommitMasterDataDto,
  CUSTOMER_FIELDS,
  ERP_SALESMAN_FIELDS,
  ERP_SHEETS,
  erpCustomerRecord,
  erpNameKey,
  isErpInHouse,
  parseErpCustomers,
  parseErpSalesmen,
  SaveErpNamesDto,
  type ErpAgentNameView,
  type ErpCustomerRow,
  type ErpNameUse,
  type ErpSalesmanRecord,
  CUSTOMER_INFO_FIELDS,
  D,
  fieldChanges,
  IN_HOUSE_CODE,
  MASTER_LIST_LABELS,
  MASTER_LISTS,
  MASTER_SHEETS,
  MasterRowsQuery,
  FINANCE_INPUTS_SHEET,
  parseCustomerList,
  parseFinanceInputs,
  type FinanceInputRow,
  parsePricelist,
  parseSpecialCommListing,
  parseTpfListing,
  perLiterTypedOf,
  PERSON_FIELDS,
  SC_FIELDS,
  TPF_FIELDS,
  type Channel,
  type CustomerRecord,
  type ImportBatchView,
  type ImportRowError,
  type MasterImportCommit,
  type MasterImportView,
  type MasterList,
  type MasterListSummary,
  type MasterRowChange,
  type MasterRowView,
  type ParsedRow,
  type ParsedSheet,
  type PersonRecord,
  type PricelistItemRecord,
  type RoleCode,
  type ScRecord,
  type TpfRecord,
} from '@ocs/shared';
import { createHash, randomUUID } from 'node:crypto';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, RequirePermission, type RequestUser } from '../common/auth';
import { bulkInsert } from '../common/bulk-insert';
import { dateFromIso, dateFromIsoOrNull, isoDateOrNull, toPrismaOrNull, wire } from '../common/convert';
import { FileStore, receivedFile, type ReceivedFile } from '../common/file-store';
import { PrismaService } from '../common/prisma.service';
import { ZodPipe } from '../common/zod.pipe';
import { JobsService, QUEUES } from '../jobs/jobs.service';
import { failStuckBatches } from '../jobs/stuck-batches';
import { readMasterSheets } from './reader';
import { RulesService } from './rules';

/** Finance's whole commission workbook is ~46 MB, so this upload has its own, larger limit. */
const MAX_MB = Number.parseInt(process.env.MASTER_UPLOAD_MAX_MB ?? '100', 10);

/** Stored on the batch (ImportBatch.masterMeta). Server-side only: views pick what they show. */
export interface MasterImportMeta {
  sheets: Record<MasterList, { sheet: string; found: boolean }>;
  unknownAgentCodes: { code: string; uses: number }[];
  commit: MasterImportCommit | null;
  /** Finance's per-line inputs from the Commission Computation sheet; absent when it wasn't in the file. */
  financeInputs?: FinanceInputRow[];
  /** ERIC6 Customer Master uploads: the salesman names its teams use and their agent codes (when read). */
  erpNames?: ErpNameUse[];
}

type Rec = CustomerRecord | PersonRecord | PricelistItemRecord | TpfRecord | ScRecord | ErpSalesmanRecord;
interface Staged {
  list: MasterList;
  sheetRow: number;
  key: string;
  change: MasterRowChange;
  record: Rec;
  changes: string[];
  issues: string[];
}
type Db = Prisma.TransactionClient;

const assignmentOf = (r: CustomerRecord) => ({
  channel: r.channel,
  asCode: r.asCode,
  ssCode: r.ssCode,
  smCode: r.smCode,
  structure: r.structure,
  commissionType: r.commissionType,
  withTp: r.withTp,
});

/** "EU price: 27000 → 28000" for every per-package price that differs. */
function priceChanges(before: PricelistItemRecord, after: PricelistItemRecord): string[] {
  const out = fieldChanges(before, after, { description: 'Description', packaging: 'Packaging', srp: 'SRP' });
  for (const ch of CHANNELS) {
    const a = before.prices[ch];
    const b = after.prices[ch];
    const same = a === null || b === null ? a === b : D(a).eq(D(b));
    if (!same) out.push(`${ch} price: ${a ?? '(blank)'} → ${b ?? '(blank)'}`);
    const ta = before.perLiterTyped?.[ch] ?? null;
    const tb = after.perLiterTyped?.[ch] ?? null;
    if (!(ta === null || tb === null ? ta === tb : D(ta).eq(D(tb)))) out.push(`${ch} price per liter (typed): ${ta ?? '(blank)'} → ${tb ?? '(blank)'}`);
  }
  return out;
}

@Injectable()
export class MasterImportService implements OnModuleInit {
  private readonly log = new Logger(MasterImportService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jobs: JobsService,
    private readonly audit: AuditService,
    private readonly rules: RulesService,
    private readonly files: FileStore,
  ) {}

  async onModuleInit() {
    void this.jobs.work<{ batchId: string }>(QUEUES.MASTER_VALIDATE, ({ batchId }) => this.validate(batchId));
  }

  async upload(file: ReceivedFile | undefined, user: RequestUser) {
    if (!file) throw new BadRequestException('No file uploaded (field "file")');
    if (!/\.(xlsx|xlsm|xls)$/i.test(file.originalname)) throw new BadRequestException('Upload the workbook as .xlsx, .xlsm or .xls');
    const fileHash = createHash('sha256').update(file.buffer).digest('hex');
    const storedPath = await this.files.save(file);
    const batch = await this.prisma.importBatch.create({ data: { type: 'MASTER_DATA', fileName: file.originalname, fileHash, storedPath, uploadedById: user.id } });
    await this.jobs.send(QUEUES.MASTER_VALIDATE, { batchId: batch.id });
    return this.view(batch.id);
  }

  // ───────────── reading and comparing ─────────────

  /** Background job: read the sheets, compare every row with what is saved, stage the result. */
  async validate(batchId: string) {
    const batch = await this.prisma.importBatch.findUniqueOrThrow({ where: { id: batchId } });
    if (batch.status !== 'UPLOADED') return;
    await this.prisma.importBatch.update({ where: { id: batchId }, data: { status: 'VALIDATING' } });
    const fileErrors: ImportRowError[] = [];
    try {
      const sheets = await readMasterSheets(await this.files.read(batch.storedPath), batch.fileName);
      const today = new Date().toISOString().slice(0, 10);
      const { rules, saved: rulesSaved } = await this.rules.rulesFor(today);
      if (!rulesSaved) fileErrors.push({ rowNo: 0, message: "Warning: no commission rules are saved yet, so Finance's workbook packaging table was used for prices per liter" });

      const cl = sheets.get(MASTER_SHEETS.customers);
      const { customers, people } = cl ? parseCustomerList(cl) : { customers: null, people: null };
      // ERIC6's exports: salesman teams from the Employee Master; customers from the Customer Master when the file
      // has no Finance Customer List.
      const erpFile = sheets.has(ERP_SHEETS.customers) || sheets.has(ERP_SHEETS.employees);
      const salesmen = sheets.has(ERP_SHEETS.employees) ? parseErpSalesmen(sheets.get(ERP_SHEETS.employees)!) : null;
      const erp = !customers?.found && sheets.has(ERP_SHEETS.customers) ? await this.erpCustomers(parseErpCustomers(sheets.get(ERP_SHEETS.customers)!), salesmen) : null;
      const parsed: Record<MasterList, ParsedSheet<Rec> | null> = {
        customers: erp?.customers ?? customers,
        salesmen,
        people,
        pricelist: sheets.has(MASTER_SHEETS.pricelist) ? parsePricelist(sheets.get(MASTER_SHEETS.pricelist)!, rules) : null,
        tpf: sheets.has(MASTER_SHEETS.tpf) ? parseTpfListing(sheets.get(MASTER_SHEETS.tpf)!) : null,
        sc: sheets.has(MASTER_SHEETS.sc) ? parseSpecialCommListing(sheets.get(MASTER_SHEETS.sc)!) : null,
      };
      const meta: MasterImportMeta = {
        sheets: Object.fromEntries(MASTER_LISTS.map((l) => [l, { sheet: l === 'customers' && erp ? ERP_SHEETS.customers : MASTER_SHEETS[l], found: !!parsed[l]?.found }])) as MasterImportMeta['sheets'],
        unknownAgentCodes: [],
        commit: null,
      };
      const fin = sheets.has(FINANCE_INPUTS_SHEET) ? parseFinanceInputs(sheets.get(FINANCE_INPUTS_SHEET)!) : null;
      if (fin?.found) meta.financeInputs = fin.rows;
      if (erp) meta.erpNames = erp.names;
      for (const l of MASTER_LISTS) {
        if (l === 'people') continue; // read from the Customer List sheet
        if (erpFile ? parsed[l] === null : l === 'salesmen') continue; // an ERIC6 export holds only its own sheet
        if (!meta.sheets[l].found) fileErrors.push({ rowNo: 0, message: `No "${MASTER_SHEETS[l]}" sheet (or its header row) in this file: ${MASTER_LIST_LABELS[l]} will not be imported` });
      }

      const staged: Staged[] = [];
      for (const l of MASTER_LISTS) {
        for (const r of parsed[l]?.rows ?? []) staged.push(this.stage(l, r));
      }
      this.inferRoles(staged);
      await this.compare(staged, this.prisma);
      meta.unknownAgentCodes = await this.unknownCodes(staged);

      await this.prisma.$transaction(
        async (tx) => {
          await tx.masterDataRow.deleteMany({ where: { batchId } });
          await bulkInsert<(typeof staged)[number]>(tx, 'MasterDataRow', [
            { name: 'batchId', type: 'uuid', value: () => batchId },
            { name: 'list', type: 'text', value: (s) => s.list },
            { name: 'sheetRow', type: 'int', value: (s) => s.sheetRow },
            { name: 'key', type: 'text', value: (s) => s.key },
            { name: 'change', type: 'text', value: (s) => s.change },
            { name: 'record', type: 'jsonb', value: (s) => s.record as object },
            { name: 'changes', type: 'jsonb', value: (s) => s.changes },
            { name: 'issues', type: 'jsonb', value: (s) => s.issues },
          ], staged);
        },
        { timeout: 300_000 },
      );
      const usable = staged.filter((s) => s.change !== 'DUPLICATE');
      if (!usable.length) fileErrors.push({ rowNo: 0, message: "Nothing to import: none of Finance's master data sheets (or ERIC6's Customer Master / Employee Master) were found" });
      await this.prisma.importBatch.update({
        where: { id: batchId },
        data: {
          status: usable.length ? 'VALIDATED' : 'FAILED',
          rowCount: staged.length,
          validCount: usable.length,
          errorCount: usable.filter((s) => s.issues.length).length,
          duplicateCount: staged.length - usable.length,
          errors: fileErrors as unknown as Prisma.InputJsonValue,
          masterMeta: meta as unknown as Prisma.InputJsonValue,
        },
      });
    } catch (e) {
      this.log.error(e);
      fileErrors.push({ rowNo: 0, message: `Could not read file: ${e instanceof Error ? e.message : String(e)}` });
      await this.prisma.importBatch.update({ where: { id: batchId }, data: { status: 'FAILED', errors: fileErrors as unknown as Prisma.InputJsonValue } });
    }
  }

  private stage(list: MasterList, r: ParsedRow<Rec>): Staged {
    if (r.duplicateOf !== null) {
      return { list, sheetRow: r.sheetRow, key: r.key, change: 'DUPLICATE', record: r.record, changes: [`Listed again: row ${r.duplicateOf} is used, as in Excel's lookups`], issues: r.issues };
    }
    return { list, sheetRow: r.sheetRow, key: r.key, change: 'NEW', record: r.record, changes: [], issues: [...r.issues] };
  }

  /**
   * ERIC6 Customer Master rows → customer records. Each customer's salesman team comes from this file's Employee
   * Master when it has one, else from the saved teams; each team name's agent code from the saved links. Also lists
   * the names the teams use, with suggested codes: a person with that name / alias / code, then the codes Finance's
   * saved assignments give the same customers.
   */
  private async erpCustomers(sheet: ParsedSheet<ErpCustomerRow>, fileTeams: ParsedSheet<ErpSalesmanRecord> | null) {
    const teams = new Map<string, ErpSalesmanRecord>();
    for (const t of await this.prisma.erpSalesman.findMany()) teams.set(t.code.toUpperCase(), { code: t.code, asName: t.asName, ssName: t.ssName, smName: t.smName, active: t.active });
    for (const r of fileTeams?.rows ?? []) if (r.duplicateOf === null) teams.set(r.key, r.record);
    const saved = new Map((await this.prisma.erpAgentName.findMany()).map((n) => [n.name, n.agentCode]));
    const teamOf = (r: ErpCustomerRow) => (r.salesmanCode ? teams.get(r.salesmanCode.toUpperCase()) : undefined);
    const rows: ParsedRow<CustomerRecord>[] = sheet.rows.map((r) => {
      const { record, issues } = erpCustomerRecord(r.record, teamOf(r.record), (n) => saved.get(n) ?? null);
      return { sheetRow: r.sheetRow, key: r.key, duplicateOf: r.duplicateOf, record, issues: [...r.issues, ...issues] };
    });

    const ids = new Map((await this.prisma.customerAccount.findMany({ select: { id: true, nameKey: true } })).map((a) => [a.nameKey, a.id]));
    const current = await this.currentVersions();
    const uses = new Map<string, ErpNameUse['uses']>();
    const finance = new Map<string, Map<string, number>>();
    for (const r of sheet.rows) {
      const team = r.duplicateOf === null ? teamOf(r.record) : undefined;
      if (!team) continue;
      const id = ids.get(r.key);
      const v = id ? current.get(id) : undefined;
      for (const [pos, name, code] of [
        ['AS', team.asName, v?.asCode],
        ['SS', team.ssName, v?.ssCode],
        ['SM', team.smName, v?.smCode],
      ] as const) {
        if (isErpInHouse(name)) continue;
        const u = uses.get(name) ?? { AS: 0, SS: 0, SM: 0 };
        u[pos]++;
        uses.set(name, u);
        if (code && code !== IN_HOUSE_CODE) {
          const m = finance.get(name) ?? new Map<string, number>();
          m.set(code, (m.get(code) ?? 0) + 1);
          finance.set(name, m);
        }
      }
    }
    const personCode = new Map<string, string>();
    for (const p of await this.prisma.person.findMany({ select: { code: true, fullName: true, aliases: true } })) {
      for (const n of [p.fullName, p.code, ...p.aliases]) if (erpNameKey(n) && !personCode.has(erpNameKey(n))) personCode.set(erpNameKey(n), agentCode(p.code));
    }
    const total = (u: ErpNameUse['uses']) => u.AS + u.SS + u.SM;
    const names = [...uses].map(([name, u]): ErpNameUse => {
      const pc = personCode.get(name);
      const counts = finance.get(name) ?? new Map<string, number>();
      const suggestions: ErpNameUse['suggestions'] = [...counts].map(([code, n]) => ({ code, uses: n, from: code === pc ? ('people' as const) : ('customers' as const) }));
      if (pc && !counts.has(pc)) suggestions.push({ code: pc, uses: 0, from: 'people' });
      // Most customers first; a person's own code wins a tie.
      suggestions.sort((a, b) => b.uses - a.uses || Number(b.from === 'people') - Number(a.from === 'people') || a.code.localeCompare(b.code));
      return { name, uses: u, code: saved.get(name) ?? null, suggestions: suggestions.slice(0, 5) };
    });
    names.sort((a, b) => Number(a.code !== null) - Number(b.code !== null) || total(b.uses) - total(a.uses) || a.name.localeCompare(b.name));
    return { customers: { found: true, headerRow: sheet.headerRow, rows } satisfies ParsedSheet<CustomerRecord>, names };
  }

  /**
   * People the list gives no role: the column they appear in most among this file's customers (AS, SS or SM),
   * else AS. A person's role is nominal (anyone can be AS on one customer and SS on another); this only fills the
   * required field, and the preview says so.
   */
  private inferRoles(staged: Staged[]) {
    const counts = new Map<string, Record<'AS' | 'SS' | 'SM', number>>();
    for (const s of staged) {
      if (s.list !== 'customers' || s.change === 'DUPLICATE') continue;
      const c = s.record as CustomerRecord;
      for (const [code, col] of [
        [c.asCode, 'AS'],
        [c.ssCode, 'SS'],
        [c.smCode, 'SM'],
      ] as const) {
        const m = counts.get(code) ?? { AS: 0, SS: 0, SM: 0 };
        m[col]++;
        counts.set(code, m);
      }
    }
    for (const s of staged) {
      if (s.list !== 'people') continue;
      const p = s.record as PersonRecord;
      if (p.role) continue;
      const m = counts.get(p.code);
      const top = m ? (Object.entries(m) as ['AS' | 'SS' | 'SM', number][]).sort((a, b) => b[1] - a[1])[0] : undefined;
      const role: RoleCode = top && top[1] > 0 ? top[0] : 'AS';
      s.record = { ...p, role };
      s.issues.push(`No role in the list: will be saved as ${role} (${m ? 'the column they appear in most' : 'not on any customer'}); change it in People`);
    }
  }

  /** Sets change NEW / UPDATED / UNCHANGED (and the field changes) against what is saved now. */
  private async compare(staged: Staged[], db: Db) {
    const of = (l: MasterList) => staged.filter((s) => s.list === l && s.change !== 'DUPLICATE');
    const mark = (s: Staged, changes: string[] | null) => {
      s.change = changes === null ? 'NEW' : changes.length ? 'UPDATED' : 'UNCHANGED';
      s.changes = changes ?? [];
    };

    const customers = of('customers');
    if (customers.length) {
      const accounts = await db.customerAccount.findMany({ select: { id: true, nameKey: true, name: true, customerNo: true, sinceYear: true, active: true } });
      const current = await this.currentVersions(db);
      const byKey = new Map(accounts.map((a) => [a.nameKey, a]));
      for (const s of customers) {
        const r = s.record as CustomerRecord;
        const a = byKey.get(s.key);
        if (!a) {
          mark(s, null);
          continue;
        }
        const v = current.get(a.id);
        if (r.source === 'ERIC6') {
          // Not in ERIC6: the saved customer keeps its own.
          r.sinceYear = a.sinceYear;
          r.commissionType = v?.commissionType ?? 'STANDARD';
          r.withTp = v?.withTp ?? false;
        }
        const before: CustomerRecord = {
          name: a.name,
          customerNo: a.customerNo,
          sinceYear: a.sinceYear,
          channel: v?.channel ?? null,
          asCode: v?.asCode ?? '',
          ssCode: v?.ssCode ?? '',
          smCode: v?.smCode ?? '',
          structure: v?.structure ?? null,
          commissionType: v?.commissionType ?? null,
          withTp: v?.withTp ?? false,
        };
        const active = r.active !== undefined && r.active !== a.active ? [`Active: ${a.active ? 'yes' : 'no'} → ${r.active ? 'yes' : 'no'}`] : [];
        mark(s, [...fieldChanges(before, r, CUSTOMER_FIELDS), ...fieldChanges(before, r, CUSTOMER_INFO_FIELDS), ...active]);
      }
    }

    const people = of('people');
    if (people.length) {
      const persons = await db.person.findMany({ select: { code: true, fullName: true, status: true, role: true, aliases: true } });
      const byCode = new Map<string, (typeof persons)[number]>();
      for (const p of persons) for (const c of [p.code, ...p.aliases]) if (!byCode.has(agentCode(c))) byCode.set(agentCode(c), p);
      for (const s of people) {
        const p = byCode.get(s.key);
        const r = s.record as PersonRecord;
        if (!p) mark(s, null);
        else {
          // A role the list leaves blank doesn't change a saved person's role.
          const after = { ...r, role: (s.issues.some((i) => i.startsWith('No role')) ? p.role : r.role) ?? p.role };
          s.record = after;
          s.issues = s.issues.filter((i) => !i.startsWith('No role'));
          mark(s, fieldChanges<PersonRecord>({ code: p.code, fullName: p.fullName, status: p.status, role: p.role }, after, PERSON_FIELDS));
        }
      }
    }

    const teams = of('salesmen');
    if (teams.length) {
      const saved = new Map((await db.erpSalesman.findMany()).map((t) => [t.code.toUpperCase(), t]));
      for (const s of teams) {
        const t = saved.get(s.key);
        mark(s, t ? fieldChanges<ErpSalesmanRecord>({ code: t.code, asName: t.asName, ssName: t.ssName, smName: t.smName, active: t.active }, s.record as ErpSalesmanRecord, ERP_SALESMAN_FIELDS) : null);
      }
    }

    const items = of('pricelist');
    if (items.length) {
      const latest = await db.channelPricelist.findFirst({ orderBy: { effectiveFrom: 'desc' }, include: { items: true } });
      const byKey = new Map((latest?.items ?? []).map((i) => [i.productKey, i]));
      for (const s of items) {
        const i = byKey.get(s.key);
        if (!i) mark(s, null);
        else {
          const before: PricelistItemRecord = {
            productCode: i.productCode,
            description: i.description,
            packaging: i.packaging,
            litersPerPackage: wire(i.litersPerPackage),
            prices: { EU: wire(i.priceEU), DL: wire(i.priceDL), DR: wire(i.priceDR), TB: wire(i.priceTB), PL: wire(i.pricePL), RM: wire(i.priceRM) },
            perLiterTyped: perLiterTypedOf(i.perLiterTyped),
            srp: wire(i.srp),
          };
          mark(s, priceChanges(before, s.record as PricelistItemRecord));
        }
      }
    }

    const tpfs = of('tpf');
    if (tpfs.length) {
      const saved = new Map((await db.tpfAgreement.findMany()).map((t) => [t.tpfKey, t]));
      for (const s of tpfs) {
        const t = saved.get(s.key);
        mark(
          s,
          t
            ? fieldChanges(
                {
                  tpfNo: t.tpfNo,
                  entryDate: isoDateOrNull(t.entryDate),
                  type: t.type,
                  invoiceNo: t.invoiceNo,
                  invoiceDate: isoDateOrNull(t.invoiceDate),
                  invoiceAmount: wire(t.invoiceAmount),
                  customerName: t.customerName,
                  notes: t.notes,
                  tpName: t.tpName,
                  tpCode: t.tpCode,
                  amountPerLiter: wire(t.amountPerLiter),
                } satisfies TpfRecord,
                s.record as TpfRecord,
                TPF_FIELDS,
              )
            : null,
        );
      }
    }

    const scs = of('sc');
    if (scs.length) {
      const saved = new Map((await db.specialCommission.findMany()).map((t) => [t.scKey, t]));
      for (const s of scs) {
        const c = saved.get(s.key);
        mark(
          s,
          c
            ? fieldChanges(
                {
                  scCode: c.scCode,
                  entryDate: isoDateOrNull(c.entryDate),
                  kind: c.kind,
                  description: c.description,
                  personName: c.personName,
                  personCode: c.personCode,
                  amountPerLiter: wire(c.amountPerLiter),
                } satisfies ScRecord,
                s.record as ScRecord,
                SC_FIELDS,
              )
            : null,
        );
      }
    }
  }

  /** Each customer's latest assignment version. */
  async currentVersions(db: Db = this.prisma) {
    const rows = await db.$queryRaw<Prisma.CustomerAccountVersionGetPayload<object>[]>`
      SELECT DISTINCT ON ("customerId") "id", "customerId", "effectiveFrom", "channel"::text AS "channel", "asCode", "ssCode", "smCode",
        "structure"::text AS "structure", "commissionType"::text AS "commissionType", "withTp", "note", "batchId", "createdById", "createdAt"
      FROM "CustomerAccountVersion" ORDER BY "customerId", "effectiveFrom" DESC`;
    return new Map(rows.map((r) => [r.customerId, r]));
  }

  /** Agent codes this file uses that match no saved person (code or alias) and no person in this file. */
  private async unknownCodes(staged: Staged[]) {
    const known = new Set<string>([IN_HOUSE_CODE, '']);
    for (const p of await this.prisma.person.findMany({ select: { code: true, aliases: true } })) for (const c of [p.code, ...p.aliases]) known.add(agentCode(c));
    for (const s of staged) if (s.list === 'people' && s.change !== 'DUPLICATE') known.add(s.key);
    const uses = new Map<string, number>();
    const use = (c: string) => !known.has(c) && uses.set(c, (uses.get(c) ?? 0) + 1);
    for (const s of staged) {
      if (s.change === 'DUPLICATE') continue;
      if (s.list === 'customers') {
        const c = s.record as CustomerRecord;
        [c.asCode, c.ssCode, c.smCode].forEach(use);
      } else if (s.list === 'tpf') use((s.record as TpfRecord).tpCode);
      else if (s.list === 'sc') use((s.record as ScRecord).personCode);
    }
    return [...uses.entries()].map(([code, n]) => ({ code, uses: n })).sort((a, b) => b.uses - a.uses || a.code.localeCompare(b.code));
  }

  // ───────────── viewing ─────────────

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
      reportStats: null,
    };
  }

  async list(): Promise<ImportBatchView[]> {
    await failStuckBatches(this.prisma);
    const rows = await this.prisma.importBatch.findMany({ where: { type: 'MASTER_DATA' }, orderBy: { createdAt: 'desc' }, take: 100 });
    const emails = await this.userEmails(rows.map((r) => r.uploadedById));
    return rows.map((b) => this.batchView(b, emails.get(b.uploadedById) ?? b.uploadedById));
  }

  async view(id: string): Promise<MasterImportView> {
    await failStuckBatches(this.prisma);
    const b = await this.prisma.importBatch.findUnique({ where: { id } });
    if (!b || b.type !== 'MASTER_DATA') throw new NotFoundException();
    const emails = await this.userEmails([b.uploadedById]);
    const meta = b.masterMeta as unknown as MasterImportMeta | null;
    const counts = await this.prisma.$queryRaw<{ list: string; change: string; n: bigint; issues: bigint }[]>`
      SELECT "list", "change", count(*) AS n, count(*) FILTER (WHERE jsonb_array_length("issues") > 0) AS issues
      FROM "MasterDataRow" WHERE "batchId" = ${id}::uuid GROUP BY 1, 2`;
    const lists: MasterListSummary[] = MASTER_LISTS.map((list) => {
      const mine = counts.filter((c) => c.list === list);
      const n = (ch: string) => Number(mine.find((c) => c.change === ch)?.n ?? 0);
      return {
        list,
        sheet: meta?.sheets[list]?.sheet ?? MASTER_SHEETS[list],
        found: meta?.sheets[list]?.found ?? false,
        rows: mine.reduce((t, c) => t + Number(c.n), 0),
        NEW: n('NEW'),
        UPDATED: n('UPDATED'),
        UNCHANGED: n('UNCHANGED'),
        DUPLICATE: n('DUPLICATE'),
        withIssues: mine.filter((c) => c.change !== 'DUPLICATE').reduce((t, c) => t + Number(c.issues), 0),
      };
    });
    return { batch: this.batchView(b, emails.get(b.uploadedById) ?? b.uploadedById), lists, unknownAgentCodes: meta?.unknownAgentCodes ?? [], commit: meta?.commit ?? null, financeInputRows: meta?.financeInputs?.length ?? null, erpNames: meta?.erpNames ?? null };
  }

  async rows(id: string, q: MasterRowsQuery) {
    const where: Prisma.MasterDataRowWhereInput = {
      batchId: id,
      list: q.list,
      ...(q.filter === 'issues' ? { NOT: { issues: { equals: [] } }, change: { not: 'DUPLICATE' } } : q.filter !== 'all' ? { change: q.filter } : {}),
      ...(q.q ? { key: { contains: q.q.toUpperCase() } } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.masterDataRow.findMany({ where, orderBy: { sheetRow: 'asc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.masterDataRow.count({ where }),
    ]);
    const view = (r: (typeof items)[number]): MasterRowView => ({
      id: r.id,
      list: r.list as MasterList,
      sheetRow: r.sheetRow,
      key: r.key,
      change: r.change as MasterRowChange,
      changes: r.changes as string[],
      issues: r.issues as string[],
      record: r.record as Record<string, unknown>,
    });
    return { items: items.map(view), total, page: q.page, pageSize: q.pageSize };
  }

  // ───────────── committing ─────────────

  async commit(id: string, dto: CommitMasterDataDto, user: RequestUser): Promise<MasterImportView> {
    const b = await this.prisma.importBatch.findUnique({ where: { id } });
    if (!b || b.type !== 'MASTER_DATA') throw new NotFoundException();
    if (b.status !== 'VALIDATED') throw new ConflictException(`This upload is ${b.status}; only a read, uncommitted upload can be committed`);
    const meta = b.masterMeta as unknown as MasterImportMeta;
    const lists = dto.lists.filter((l) => meta.sheets[l]?.found);
    if (!lists.length) throw new BadRequestException('None of the chosen lists are in this file');
    const rows = await this.prisma.masterDataRow.findMany({ where: { batchId: id, list: { in: lists }, change: { not: 'DUPLICATE' } }, orderBy: { sheetRow: 'asc' } });
    const staged: Staged[] = rows.map((r) => ({
      list: r.list as MasterList,
      sheetRow: r.sheetRow,
      key: r.key,
      change: 'NEW',
      record: r.record as unknown as Rec,
      changes: [],
      issues: r.issues as string[],
    }));
    // Read before names without a code counted as in house: their customers would be saved with no AS / SS / SM.
    if (staged.some((s) => s.list === 'customers' && s.issues.some((i) => i.startsWith('No agent code yet')))) {
      throw new ConflictException('This file was read under an older rule: click "Save codes and read the file again" first');
    }
    if (lists.includes('pricelist') && (await this.prisma.channelPricelist.findUnique({ where: { effectiveFrom: dateFromIso(dto.pricelistEffectiveFrom) } }))) {
      throw new ConflictException(`There is already a pricelist from ${dto.pricelistEffectiveFrom}. Pick another date, or delete that pricelist first.`);
    }
    const result = await this.prisma.$transaction(
      async (tx) => {
        // Compared again now: something may have been saved since the file was read.
        await this.compare(staged, tx);
        return this.apply(tx, id, staged, lists, dto, user);
      },
      { timeout: 600_000 },
    );
    const commit: MasterImportCommit = { ...dto, lists, ...result };
    await this.prisma.importBatch.update({
      where: { id },
      data: { status: 'COMMITTED', committedAt: new Date(), masterMeta: { ...meta, commit } as unknown as Prisma.InputJsonValue },
    });
    await this.audit.log({ userId: user.id, action: 'masterdata.commit', entity: 'ImportBatch', entityId: id, after: commit });
    return this.view(id);
  }

  private async apply(tx: Db, batchId: string, staged: Staged[], lists: MasterList[], dto: CommitMasterDataDto, user: RequestUser) {
    const added: Partial<Record<MasterList, number>> = {};
    const updated: Partial<Record<MasterList, number>> = {};
    const of = (l: MasterList, change: 'NEW' | 'UPDATED') => staged.filter((s) => s.list === l && s.change === change);
    const chunks = async <T>(items: T[], f: (part: T[]) => Promise<unknown>) => {
      for (let i = 0; i < items.length; i += 1000) await f(items.slice(i, i + 1000));
    };

    if (lists.includes('people')) {
      const fresh = of('people', 'NEW').map((s) => s.record as PersonRecord);
      await chunks(fresh, (part) => tx.person.createMany({ data: part.map((p) => ({ code: p.code, fullName: p.fullName, status: p.status, role: p.role ?? 'AS' })) }));
      const persons = await tx.person.findMany({ select: { id: true, code: true, aliases: true } });
      const byCode = new Map<string, string>();
      for (const p of persons) for (const c of [p.code, ...p.aliases]) if (!byCode.has(agentCode(c))) byCode.set(agentCode(c), p.id);
      const changed = of('people', 'UPDATED');
      for (const s of changed) {
        const p = s.record as PersonRecord;
        await tx.person.update({ where: { id: byCode.get(s.key)! }, data: { fullName: p.fullName, status: p.status, ...(p.role ? { role: p.role } : {}) } });
      }
      added.people = fresh.length;
      updated.people = changed.length;
    }

    if (lists.includes('customers')) {
      const effectiveFrom = dateFromIso(dto.customersEffectiveFrom);
      const fresh = of('customers', 'NEW').map((s) => ({ id: randomUUID(), key: s.key, r: s.record as CustomerRecord }));
      await chunks(fresh, (part) => tx.customerAccount.createMany({ data: part.map(({ id, key, r }) => ({ id, name: r.name, nameKey: key, customerNo: r.customerNo, sinceYear: r.sinceYear, active: r.active ?? true })) }));
      await chunks(fresh, (part) =>
        tx.customerAccountVersion.createMany({ data: part.map(({ id, r }) => ({ customerId: id, effectiveFrom, ...assignmentOf(r), batchId, createdById: user.id })) }),
      );
      const changed = of('customers', 'UPDATED');
      if (changed.length) {
        const accounts = new Map((await tx.customerAccount.findMany({ where: { nameKey: { in: changed.map((s) => s.key) } }, select: { id: true, nameKey: true } })).map((a) => [a.nameKey, a.id]));
        const current = await this.currentVersions(tx);
        for (const s of changed) {
          const r = s.record as CustomerRecord;
          const id = accounts.get(s.key)!;
          await tx.customerAccount.update({ where: { id }, data: { name: r.name, customerNo: r.customerNo, sinceYear: r.sinceYear, ...(r.active !== undefined ? { active: r.active } : {}) } });
          const v = current.get(id);
          const before = { channel: v?.channel ?? null, asCode: v?.asCode ?? '', ssCode: v?.ssCode ?? '', smCode: v?.smCode ?? '', structure: v?.structure ?? null, commissionType: v?.commissionType ?? null, withTp: v?.withTp ?? false };
          if (!fieldChanges(before, assignmentOf(r), CUSTOMER_FIELDS).length) continue;
          await tx.customerAccountVersion.upsert({
            where: { customerId_effectiveFrom: { customerId: id, effectiveFrom } },
            update: { ...assignmentOf(r), batchId, createdById: user.id, note: null },
            create: { customerId: id, effectiveFrom, ...assignmentOf(r), batchId, createdById: user.id },
          });
        }
      }
      added.customers = fresh.length;
      updated.customers = changed.length;
    }

    if (lists.includes('salesmen')) {
      const fresh = of('salesmen', 'NEW');
      const changed = of('salesmen', 'UPDATED');
      const data = (r: ErpSalesmanRecord) => ({ asName: r.asName, ssName: r.ssName, smName: r.smName, active: r.active, batchId });
      await chunks(fresh, (part) => tx.erpSalesman.createMany({ data: part.map((s) => ({ code: (s.record as ErpSalesmanRecord).code, ...data(s.record as ErpSalesmanRecord) })) }));
      for (const s of changed) await tx.erpSalesman.update({ where: { code: (s.record as ErpSalesmanRecord).code }, data: data(s.record as ErpSalesmanRecord) });
      added.salesmen = fresh.length;
      updated.salesmen = changed.length;
    }

    if (lists.includes('pricelist')) {
      const items = staged.filter((s) => s.list === 'pricelist');
      const pl = await tx.channelPricelist.create({ data: { name: dto.pricelistName, effectiveFrom: dateFromIso(dto.pricelistEffectiveFrom), batchId, createdById: user.id } });
      const price = (r: PricelistItemRecord, ch: Channel) => toPrismaOrNull(r.prices[ch]);
      await chunks(items, (part) =>
        tx.channelPricelistItem.createMany({
          data: part.map((s) => {
            const r = s.record as PricelistItemRecord;
            return {
              pricelistId: pl.id,
              productCode: r.productCode,
              productKey: s.key,
              description: r.description,
              packaging: r.packaging,
              litersPerPackage: toPrismaOrNull(r.litersPerPackage),
              priceEU: price(r, 'EU'),
              priceDL: price(r, 'DL'),
              priceDR: price(r, 'DR'),
              priceTB: price(r, 'TB'),
              pricePL: price(r, 'PL'),
              priceRM: price(r, 'RM'),
              srp: toPrismaOrNull(r.srp),
              perLiterTyped: r.perLiterTyped && CHANNELS.some((ch) => r.perLiterTyped![ch]) ? r.perLiterTyped : Prisma.DbNull,
            };
          }),
        }),
      );
      added.pricelist = of('pricelist', 'NEW').length;
      updated.pricelist = of('pricelist', 'UPDATED').length;
    }

    if (lists.includes('tpf')) {
      const data = (r: TpfRecord) => ({
        tpfNo: r.tpfNo,
        entryDate: dateFromIsoOrNull(r.entryDate),
        type: r.type,
        invoiceNo: r.invoiceNo,
        invoiceDate: dateFromIsoOrNull(r.invoiceDate),
        invoiceAmount: toPrismaOrNull(r.invoiceAmount),
        customerName: r.customerName,
        customerKey: r.customerName ? agentCode(r.customerName) : null,
        notes: r.notes,
        tpName: r.tpName,
        tpCode: r.tpCode,
        amountPerLiter: toPrismaOrNull(r.amountPerLiter),
        batchId,
      });
      const fresh = of('tpf', 'NEW');
      await chunks(fresh, (part) => tx.tpfAgreement.createMany({ data: part.map((s) => ({ tpfKey: s.key, ...data(s.record as TpfRecord) })) }));
      const changed = of('tpf', 'UPDATED');
      for (const s of changed) await tx.tpfAgreement.update({ where: { tpfKey: s.key }, data: data(s.record as TpfRecord) });
      added.tpf = fresh.length;
      updated.tpf = changed.length;
    }

    if (lists.includes('sc')) {
      const data = (r: ScRecord) => ({
        scCode: r.scCode,
        entryDate: dateFromIsoOrNull(r.entryDate),
        kind: r.kind,
        description: r.description,
        personName: r.personName,
        personCode: r.personCode,
        amountPerLiter: toPrismaOrNull(r.amountPerLiter),
        batchId,
      });
      const fresh = of('sc', 'NEW');
      await chunks(fresh, (part) => tx.specialCommission.createMany({ data: part.map((s) => ({ scKey: s.key, ...data(s.record as ScRecord) })) }));
      const changed = of('sc', 'UPDATED');
      for (const s of changed) await tx.specialCommission.update({ where: { scKey: s.key }, data: data(s.record as ScRecord) });
      added.sc = fresh.length;
      updated.sc = changed.length;
    }
    return { added, updated };
  }

  /**
   * Deletes an upload and everything its commit saved: the customer versions, pricelist, TPF and SC records it wrote,
   * customers left with no version, and the people it added (unless linked to a sign-in or used by other records).
   * Records it changed are removed, not put back to their earlier values. Not reversible; the audit log records it.
   */
  async remove(id: string, user: RequestUser): Promise<MasterDeleteResult> {
    const b = await this.prisma.importBatch.findUnique({ where: { id } });
    if (!b || b.type !== 'MASTER_DATA') throw new NotFoundException();
    if (b.status === 'UPLOADED' || b.status === 'VALIDATING') throw new ConflictException('This upload is still being read. Wait for it to finish, then delete it.');
    const rows = await this.prisma.masterDataRow.findMany({ where: { batchId: id, OR: [{ list: 'people', change: 'NEW' }, { list: 'customers' }] }, select: { list: true, key: true } });
    const newPeople = rows.filter((r) => r.list === 'people').map((r) => r.key);
    const customerKeys = rows.filter((r) => r.list === 'customers').map((r) => r.key);
    const result = await this.prisma.$transaction(
      async (tx) => {
        const committed = b.status === 'COMMITTED';
        const customerVersions = committed ? (await tx.customerAccountVersion.deleteMany({ where: { batchId: id } })).count : 0;
        const customers = committed ? (await tx.customerAccount.deleteMany({ where: { nameKey: { in: customerKeys }, versions: { none: {} } } })).count : 0;
        const pricelists = committed ? (await tx.channelPricelist.deleteMany({ where: { batchId: id } })).count : 0;
        const tpf = committed ? (await tx.tpfAgreement.deleteMany({ where: { batchId: id } })).count : 0;
        const sc = committed ? (await tx.specialCommission.deleteMany({ where: { batchId: id } })).count : 0;
        const salesmen = committed ? (await tx.erpSalesman.deleteMany({ where: { batchId: id } })).count : 0;
        let people = 0;
        if (committed && b.masterMeta && newPeople.length) {
          const commit = (b.masterMeta as { commit?: { lists?: string[] } }).commit;
          if (commit?.lists?.includes('people')) {
            people = (
              await tx.person.deleteMany({
                where: {
                  code: { in: newPeople },
                  user: null,
                  reports: { none: {} },
                  customersAsAS: { none: {} },
                  customersAsSS: { none: {} },
                  customersAsSM: { none: {} },
                  components: { none: {} },
                  salesBonds: { none: {} },
                  penalties: { none: {} },
                  vouchFunds: { none: {} },
                },
              })
            ).count;
          }
        }
        const peopleKept = committed && (b.masterMeta as { commit?: { lists?: string[] } } | null)?.commit?.lists?.includes('people') ? newPeople.length - people : 0;
        await tx.importBatch.delete({ where: { id } });
        return { customerVersions, customers, pricelists, tpf, sc, salesmen, people, peopleKept };
      },
      { timeout: 120_000 },
    );
    await this.files.remove(b.storedPath);
    await this.audit.log({ userId: user.id, action: 'masterdata.delete', entity: 'ImportBatch', entityId: id, before: { fileName: b.fileName, status: b.status }, after: result });
    return result;
  }

  /** Reads an uncommitted upload again, e.g. after linking ERIC6 salesman names to agent codes. */
  async reread(id: string, user: RequestUser): Promise<MasterImportView> {
    const b = await this.prisma.importBatch.findUnique({ where: { id } });
    if (!b || b.type !== 'MASTER_DATA') throw new NotFoundException();
    if (b.status !== 'VALIDATED' && b.status !== 'FAILED') throw new ConflictException(`This upload is ${b.status}; only a read, uncommitted upload can be read again`);
    await this.prisma.importBatch.update({ where: { id }, data: { status: 'UPLOADED' } });
    await this.jobs.send(QUEUES.MASTER_VALIDATE, { batchId: id });
    await this.audit.log({ userId: user.id, action: 'masterdata.reread', entity: 'ImportBatch', entityId: id });
    return this.view(id);
  }

  async erpNames(): Promise<ErpAgentNameView[]> {
    const rows = await this.prisma.erpAgentName.findMany({ orderBy: { name: 'asc' } });
    return rows.map((r) => ({ name: r.name, agentCode: r.agentCode, updatedAt: r.updatedAt.toISOString() }));
  }

  /** Links ERIC6 salesman names to agent codes (in-house names need none). */
  async saveErpNames(dto: SaveErpNamesDto, user: RequestUser) {
    const names = dto.names.map((n) => ({ name: erpNameKey(n.name), agentCode: n.agentCode })).filter((n) => n.name && !isErpInHouse(n.name));
    const before = await this.prisma.erpAgentName.findMany({ where: { name: { in: names.map((n) => n.name) } } });
    const was = new Map(before.map((b) => [b.name, b.agentCode]));
    const changed = names.filter((n) => was.get(n.name) !== n.agentCode);
    await this.prisma.$transaction(
      changed.map((n) => this.prisma.erpAgentName.upsert({ where: { name: n.name }, update: { agentCode: n.agentCode, updatedById: user.id }, create: { ...n, updatedById: user.id } })),
    );
    if (changed.length) {
      await this.audit.log({
        userId: user.id,
        action: 'masterdata.erpNames',
        entity: 'ErpAgentName',
        entityId: null,
        before: Object.fromEntries(changed.map((n) => [n.name, was.get(n.name) ?? null])),
        after: Object.fromEntries(changed.map((n) => [n.name, n.agentCode])),
      });
    }
    return { saved: changed.length };
  }

  async discard(id: string, user: RequestUser) {
    const b = await this.prisma.importBatch.findUnique({ where: { id } });
    if (!b || b.type !== 'MASTER_DATA') throw new NotFoundException();
    if (b.status === 'COMMITTED') throw new ConflictException('A committed upload cannot be discarded; change the records on their own pages');
    await this.prisma.$transaction([this.prisma.masterDataRow.deleteMany({ where: { batchId: id } }), this.prisma.importBatch.update({ where: { id }, data: { status: 'DISCARDED' } })]);
    await this.audit.log({ userId: user.id, action: 'masterdata.discard', entity: 'ImportBatch', entityId: id, before: { status: b.status } });
    return this.view(id);
  }
}

/** What deleting a master data upload removed. */
export interface MasterDeleteResult {
  customerVersions: number;
  customers: number;
  pricelists: number;
  tpf: number;
  sc: number;
  /** ERIC6 salesman teams it saved (or last changed). */
  salesmen: number;
  people: number;
  /** People the upload added that were kept: linked to a sign-in or used by other records. */
  peopleKept: number;
}

@Controller('master-data')
export class MasterImportController {
  constructor(
    private readonly svc: MasterImportService,
    private readonly files: FileStore,
  ) {}

  @Post('imports')
  @RequirePermission('masterdata:write')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_MB * 1024 * 1024 } }))
  async upload(@UploadedFile() file: Express.Multer.File | undefined, @Body() body: { uploadKey?: unknown; fileName?: unknown }, @CurrentUser() u: RequestUser) {
    return this.svc.upload(await receivedFile(this.files, file, body, MAX_MB), u);
  }

  @Get('imports')
  @RequirePermission('masterdata:read')
  list() {
    return this.svc.list();
  }

  @Get('imports/:id')
  @RequirePermission('masterdata:read')
  view(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.view(id);
  }

  @Get('imports/:id/rows')
  @RequirePermission('masterdata:read')
  rows(@Param('id', ParseUUIDPipe) id: string, @Query(new ZodPipe(MasterRowsQuery)) q: MasterRowsQuery) {
    return this.svc.rows(id, q);
  }

  @Post('imports/:id/commit')
  @RequirePermission('masterdata:write')
  commit(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CommitMasterDataDto)) dto: CommitMasterDataDto, @CurrentUser() u: RequestUser) {
    return this.svc.commit(id, dto, u);
  }

  @Post('imports/:id/reread')
  @RequirePermission('masterdata:write')
  reread(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: RequestUser) {
    return this.svc.reread(id, u);
  }

  @Get('erp-names')
  @RequirePermission('masterdata:read')
  erpNames() {
    return this.svc.erpNames();
  }

  @Put('erp-names')
  @RequirePermission('masterdata:write')
  saveErpNames(@Body(new ZodPipe(SaveErpNamesDto)) dto: SaveErpNamesDto, @CurrentUser() u: RequestUser) {
    return this.svc.saveErpNames(dto, u);
  }

  @Post('imports/:id/discard')
  @RequirePermission('masterdata:write')
  discard(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: RequestUser) {
    return this.svc.discard(id, u);
  }

  @Delete('imports/:id')
  @RequirePermission('masterdata:write')
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: RequestUser) {
    return this.svc.remove(id, u);
  }
}
