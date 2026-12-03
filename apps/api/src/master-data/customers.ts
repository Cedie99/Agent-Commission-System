import { Body, ConflictException, Controller, Get, Injectable, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  CreateCustomerDto,
  CustomerInfoDto,
  CustomersQuery,
  CustomerVersionDto,
  nameKey,
  type CustomerAccountDetail,
  type CustomerAccountView,
  type CustomerVersionView,
} from '@ocs/shared';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, RequirePermission, type RequestUser } from '../common/auth';
import { dateFromIso, isoDate } from '../common/convert';
import { PrismaService } from '../common/prisma.service';
import { ZodPipe } from '../common/zod.pipe';
import { MasterImportService } from './import';

type VersionRow = Prisma.CustomerAccountVersionGetPayload<{ include: { batch: { select: { fileName: true } } } }>;

/** Finance's Customer List in the app: customers and the history of who sells them (versions). */
@Injectable()
export class CustomersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly imports: MasterImportService,
  ) {}

  private async emails(ids: (string | null)[]) {
    const users = await this.prisma.user.findMany({ where: { id: { in: ids.filter((x): x is string => !!x) } }, select: { id: true, email: true } });
    return new Map(users.map((u) => [u.id, u.email]));
  }

  private versionView(v: Prisma.CustomerAccountVersionGetPayload<object> & { batch?: { fileName: string } | null }, emails: Map<string, string>): CustomerVersionView {
    return {
      id: v.id,
      effectiveFrom: isoDate(v.effectiveFrom),
      channel: v.channel,
      asCode: v.asCode,
      ssCode: v.ssCode,
      smCode: v.smCode,
      structure: v.structure,
      commissionType: v.commissionType,
      withTp: v.withTp,
      note: v.note,
      source: v.batchId ? `Import${v.batch ? `: ${v.batch.fileName}` : ''}` : (v.createdById && emails.get(v.createdById)) || 'Entered in the app',
      createdAt: v.createdAt.toISOString(),
    };
  }

  async list(q: CustomersQuery) {
    const [accounts, current, counts] = await Promise.all([
      this.prisma.customerAccount.findMany({ orderBy: { nameKey: 'asc' } }),
      this.imports.currentVersions(),
      this.prisma.customerAccountVersion.groupBy({ by: ['customerId'], _count: { _all: true } }),
    ]);
    const versionCount = new Map(counts.map((c) => [c.customerId, c._count._all]));
    const emails = await this.emails([...current.values()].map((v) => v.createdById));
    const needle = q.q ? nameKey(q.q) : '';
    const agent = q.agent ? nameKey(q.agent) : '';
    const rows: CustomerAccountView[] = [];
    for (const a of accounts) {
      const v = current.get(a.id) ?? null;
      if (needle && !a.nameKey.includes(needle) && !(a.customerNo ?? '').toUpperCase().includes(needle)) continue;
      if (q.channel && v?.channel !== q.channel) continue;
      if (q.structure && v?.structure !== q.structure) continue;
      if (agent && !(v && [v.asCode, v.ssCode, v.smCode].includes(agent))) continue;
      if (q.incomplete === 'true' && v && v.channel && v.structure && v.commissionType) continue;
      rows.push({
        id: a.id,
        name: a.name,
        customerNo: a.customerNo,
        sinceYear: a.sinceYear,
        active: a.active,
        current: v ? this.versionView(v, emails) : null,
        versionCount: versionCount.get(a.id) ?? 0,
      });
    }
    return { items: rows.slice((q.page - 1) * q.pageSize, q.page * q.pageSize), total: rows.length, page: q.page, pageSize: q.pageSize };
  }

  async get(id: string): Promise<CustomerAccountDetail> {
    const a = await this.prisma.customerAccount.findUnique({
      where: { id },
      include: { versions: { orderBy: { effectiveFrom: 'desc' }, include: { batch: { select: { fileName: true } } } } },
    });
    if (!a) throw new NotFoundException();
    const emails = await this.emails(a.versions.map((v) => v.createdById));
    const versions = a.versions.map((v: VersionRow) => this.versionView(v, emails));
    return { id: a.id, name: a.name, customerNo: a.customerNo, sinceYear: a.sinceYear, active: a.active, current: versions[0] ?? null, versionCount: versions.length, versions };
  }

  async create(dto: CreateCustomerDto, user: RequestUser) {
    const key = nameKey(dto.name);
    if (await this.prisma.customerAccount.findUnique({ where: { nameKey: key } })) throw new ConflictException(`"${dto.name}" is already a customer`);
    const { assignment, ...info } = dto;
    const a = await this.prisma.customerAccount.create({
      data: {
        name: info.name,
        nameKey: key,
        customerNo: info.customerNo ?? null,
        sinceYear: info.sinceYear ?? null,
        active: info.active,
        versions: { create: { ...this.versionData(assignment), createdById: user.id } },
      },
    });
    await this.audit.log({ userId: user.id, action: 'customer.create', entity: 'CustomerAccount', entityId: a.id, after: dto });
    return this.get(a.id);
  }

  async updateInfo(id: string, dto: CustomerInfoDto, user: RequestUser) {
    const before = await this.prisma.customerAccount.findUnique({ where: { id } });
    if (!before) throw new NotFoundException();
    const key = nameKey(dto.name);
    const clash = await this.prisma.customerAccount.findUnique({ where: { nameKey: key } });
    if (clash && clash.id !== id) throw new ConflictException(`"${dto.name}" is already another customer`);
    const after = await this.prisma.customerAccount.update({
      where: { id },
      data: { name: dto.name, nameKey: key, customerNo: dto.customerNo ?? null, sinceYear: dto.sinceYear ?? null, active: dto.active },
    });
    await this.audit.log({ userId: user.id, action: 'customer.update', entity: 'CustomerAccount', entityId: id, before, after });
    return this.get(id);
  }

  private versionData(v: CustomerVersionDto) {
    return {
      effectiveFrom: dateFromIso(v.effectiveFrom),
      channel: v.channel,
      asCode: v.asCode,
      ssCode: v.ssCode,
      smCode: v.smCode,
      structure: v.structure,
      commissionType: v.commissionType,
      withTp: v.withTp,
      note: v.note ?? null,
    };
  }

  /**
   * A new assignment from a date. Only the latest version can be replaced (same date); an earlier date than
   * the latest version would rewrite history that later versions already follow, so it is refused.
   */
  async addVersion(id: string, dto: CustomerVersionDto, user: RequestUser) {
    const a = await this.prisma.customerAccount.findUnique({ where: { id }, include: { versions: { orderBy: { effectiveFrom: 'desc' }, take: 1 } } });
    if (!a) throw new NotFoundException();
    const latest = a.versions[0];
    if (latest && dto.effectiveFrom < isoDate(latest.effectiveFrom)) {
      throw new ConflictException(`The latest assignment starts ${isoDate(latest.effectiveFrom)}. A change must start on or after that date.`);
    }
    const data = this.versionData(dto);
    const v = await this.prisma.customerAccountVersion.upsert({
      where: { customerId_effectiveFrom: { customerId: id, effectiveFrom: data.effectiveFrom } },
      update: { ...data, batchId: null, createdById: user.id },
      create: { customerId: id, ...data, createdById: user.id },
    });
    await this.audit.log({ userId: user.id, action: 'customer.assignment', entity: 'CustomerAccountVersion', entityId: v.id, before: latest ?? null, after: dto });
    return this.get(id);
  }
}

@Controller('customer-accounts')
export class CustomersController {
  constructor(private readonly svc: CustomersService) {}

  @Get()
  @RequirePermission('masterdata:read')
  list(@Query(new ZodPipe(CustomersQuery)) q: CustomersQuery) {
    return this.svc.list(q);
  }

  @Get(':id')
  @RequirePermission('masterdata:read')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.get(id);
  }

  @Post()
  @RequirePermission('masterdata:write')
  create(@Body(new ZodPipe(CreateCustomerDto)) dto: CreateCustomerDto, @CurrentUser() u: RequestUser) {
    return this.svc.create(dto, u);
  }

  @Put(':id')
  @RequirePermission('masterdata:write')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CustomerInfoDto)) dto: CustomerInfoDto, @CurrentUser() u: RequestUser) {
    return this.svc.updateInfo(id, dto, u);
  }

  @Post(':id/versions')
  @RequirePermission('masterdata:write')
  addVersion(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CustomerVersionDto)) dto: CustomerVersionDto, @CurrentUser() u: RequestUser) {
    return this.svc.addVersion(id, dto, u);
  }
}
