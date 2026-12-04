import { Body, ConflictException, Controller, Get, Injectable, NotFoundException, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CommissionRules, CreateRuleVersionDto, WORKBOOK_COMMISSION_RULES, zIsoDate, type RuleVersionView } from '@ocs/shared';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, RequirePermission, type RequestUser } from '../common/auth';
import { dateFromIso, isoDate } from '../common/convert';
import { PrismaService } from '../common/prisma.service';
import { ZodPipe } from '../common/zod.pipe';

type RuleRow = Prisma.CommissionRuleVersionGetPayload<object>;

/** Commission rules versions (Finance's Commission Reference). A version is never edited: a change is a new version. */
@Injectable()
export class RulesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private async userEmails(ids: (string | null)[]) {
    const users = await this.prisma.user.findMany({ where: { id: { in: ids.filter((x): x is string => !!x) } }, select: { id: true, email: true } });
    return new Map(users.map((u) => [u.id, u.email]));
  }

  private view(r: RuleRow, emails: Map<string, string>): RuleVersionView {
    return {
      id: r.id,
      effectiveFrom: isoDate(r.effectiveFrom),
      note: r.note,
      createdBy: r.createdById ? (emails.get(r.createdById) ?? null) : 'Seed (Finance workbook)',
      createdAt: r.createdAt.toISOString(),
      rules: CommissionRules.parse(r.rules),
    };
  }

  async list(): Promise<RuleVersionView[]> {
    const rows = await this.prisma.commissionRuleVersion.findMany({ orderBy: { effectiveFrom: 'desc' } });
    const emails = await this.userEmails(rows.map((r) => r.createdById));
    return rows.map((r) => this.view(r, emails));
  }

  /**
   * The rules for a date: the latest version on or before it, else the earliest (a date before every version
   * uses the first one). null only if there are no versions at all (the seed adds the first).
   */
  async forDate(date: string): Promise<RuleVersionView | null> {
    const d = dateFromIso(date);
    const row =
      (await this.prisma.commissionRuleVersion.findFirst({ where: { effectiveFrom: { lte: d } }, orderBy: { effectiveFrom: 'desc' } })) ??
      (await this.prisma.commissionRuleVersion.findFirst({ orderBy: { effectiveFrom: 'asc' } }));
    return row ? this.view(row, await this.userEmails([row.createdById])) : null;
  }

  /** The rules for a date, or Finance's workbook values when no version has been saved yet. */
  async rulesFor(date: string): Promise<{ rules: CommissionRules; saved: boolean }> {
    const v = await this.forDate(date);
    return v ? { rules: v.rules, saved: true } : { rules: WORKBOOK_COMMISSION_RULES, saved: false };
  }

  async create(dto: CreateRuleVersionDto, user: RequestUser): Promise<RuleVersionView> {
    const effectiveFrom = dateFromIso(dto.effectiveFrom);
    if (await this.prisma.commissionRuleVersion.findUnique({ where: { effectiveFrom } })) {
      throw new ConflictException(`There is already a rules version from ${dto.effectiveFrom}. Pick another date.`);
    }
    const before = await this.forDate(dto.effectiveFrom);
    const row = await this.prisma.commissionRuleVersion.create({
      data: { effectiveFrom, rules: dto.rules as unknown as Prisma.InputJsonValue, note: dto.note ?? null, createdById: user.id },
    });
    await this.audit.log({ userId: user.id, action: 'rules.version.create', entity: 'CommissionRuleVersion', entityId: row.id, before: before?.rules ?? null, after: dto });
    return this.view(row, await this.userEmails([user.id]));
  }
}

@Controller('commission-rules')
export class RulesController {
  constructor(private readonly svc: RulesService) {}

  @Get()
  @RequirePermission('masterdata:read')
  list() {
    return this.svc.list();
  }

  /** The version in force on a date (default today). */
  @Get('current')
  @RequirePermission('masterdata:read')
  async current(@Query(new ZodPipe(z.object({ date: zIsoDate.optional() }))) q: { date?: string }) {
    const v = await this.svc.forDate(q.date ?? new Date().toISOString().slice(0, 10));
    if (!v) throw new NotFoundException('No commission rules have been saved yet');
    return v;
  }

  @Get(':id')
  @RequirePermission('masterdata:read')
  async get(@Param('id', ParseUUIDPipe) id: string) {
    const v = (await this.svc.list()).find((x) => x.id === id);
    if (!v) throw new NotFoundException();
    return v;
  }

  @Post()
  @RequirePermission('masterdata:write')
  create(@Body(new ZodPipe(CreateRuleVersionDto)) dto: CreateRuleVersionDto, @CurrentUser() u: RequestUser) {
    return this.svc.create(dto, u);
  }
}
