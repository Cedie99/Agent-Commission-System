import { BadRequestException, Body, Controller, Get, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  canSeeConfidential,
  engineSettingProblem,
  FIELDS_BY_TYPE,
  FILE_SIGNATURES_KEY,
  FileSignaturesDto,
  IMPORT_TYPES,
  ImportMappingConfig,
  ReportAgentsDto,
  zIsoDate,
  type FileSignatures,
  type ImportType,
  type ReportAgent,
} from '@ocs/shared';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, RequirePermission, type RequestUser } from '../common/auth';
import { dateFromIso, isoDate } from '../common/convert';
import { PrismaService } from '../common/prisma.service';
import { ZodPipe } from '../common/zod.pipe';
import { FILE_SIGNATURES_FROM, readFileSignatures } from './file-signatures';

const SetSettingDto = z.object({ value: z.unknown(), effectiveFrom: zIsoDate, description: z.string().max(1000).optional() });
type SetSettingDto = z.infer<typeof SetSettingDto>;

const MappingDto = z.object({ importType: z.enum(IMPORT_TYPES), name: z.string().trim().min(1).max(200), isDefault: z.boolean().default(false), config: ImportMappingConfig });
type MappingDto = z.infer<typeof MappingDto>;

@Injectable()
export class SettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(user: RequestUser) {
    const rows = await this.prisma.engineSetting.findMany({
      // The names on downloaded files have their own card (file-signatures), not the engine's list.
      where: { key: { not: FILE_SIGNATURES_KEY }, ...(canSeeConfidential(user.roles) ? {} : { isConfidential: false }) },
      orderBy: [{ key: 'asc' }, { effectiveFrom: 'desc' }],
    });
    return rows.map((r) => ({ id: r.id, key: r.key, value: r.value, effectiveFrom: isoDate(r.effectiveFrom), isConfidential: r.isConfidential, description: r.description }));
  }

  /** Settings are versioned: a change is a new row with its own effectiveFrom. */
  async set(key: string, dto: SetSettingDto, user: RequestUser) {
    const prev = key === FILE_SIGNATURES_KEY ? null : await this.prisma.engineSetting.findFirst({ where: { key }, orderBy: { effectiveFrom: 'desc' } });
    if (!prev) throw new NotFoundException(`Unknown setting ${key}`);
    // Same checks as the engine's, so a bad value is refused now instead of failing the next run.
    const problem = engineSettingProblem(key, dto.value);
    if (problem) throw new BadRequestException(problem);
    const row = await this.prisma.engineSetting.upsert({
      where: { key_effectiveFrom: { key, effectiveFrom: dateFromIso(dto.effectiveFrom) } },
      update: { value: dto.value as Prisma.InputJsonValue, description: dto.description ?? prev.description },
      create: {
        key,
        value: dto.value as Prisma.InputJsonValue,
        effectiveFrom: dateFromIso(dto.effectiveFrom),
        isConfidential: prev.isConfidential,
        description: dto.description ?? prev.description,
      },
    });
    await this.audit.log({ userId: user.id, action: 'setting.set', entity: 'EngineSetting', entityId: row.id, before: prev, after: row });
    return { id: row.id, key: row.key, value: row.value, effectiveFrom: isoDate(row.effectiveFrom), isConfidential: row.isConfidential };
  }

  /** The names printed on Prepared by / Approved by in the commission worksheet's downloaded files. */
  fileSignatures(): Promise<FileSignatures> {
    return readFileSignatures(this.prisma);
  }

  async setFileSignatures(dto: FileSignatures, user: RequestUser): Promise<FileSignatures> {
    const where = { key_effectiveFrom: { key: FILE_SIGNATURES_KEY, effectiveFrom: FILE_SIGNATURES_FROM } };
    const before = await this.prisma.engineSetting.findUnique({ where });
    const description = 'Names printed on Prepared by / Approved by in the commission worksheet’s downloaded files';
    const row = await this.prisma.engineSetting.upsert({
      where,
      update: { value: dto },
      create: { key: FILE_SIGNATURES_KEY, value: dto, effectiveFrom: FILE_SIGNATURES_FROM, description },
    });
    await this.audit.log({ userId: user.id, action: 'setting.set', entity: 'EngineSetting', entityId: row.id, before: before?.value ?? null, after: dto });
    return dto;
  }

  listMappings(type?: ImportType) {
    return this.prisma.importMapping.findMany({ where: type ? { importType: type } : {}, orderBy: [{ importType: 'asc' }, { name: 'asc' }] });
  }

  fields() {
    return FIELDS_BY_TYPE;
  }

  async upsertMapping(id: string | null, dto: MappingDto, user: RequestUser) {
    const required = FIELDS_BY_TYPE[dto.importType].filter((f) => f.required).map((f) => f.field);
    const missing = required.filter((f) => !dto.config.columns[f]?.length);
    if (missing.length) throw new BadRequestException(`Mapping is missing required fields: ${missing.join(', ')}`);
    const before = id ? await this.prisma.importMapping.findUnique({ where: { id } }) : null;
    const row = await this.prisma.$transaction(async (tx) => {
      if (dto.isDefault) await tx.importMapping.updateMany({ where: { importType: dto.importType }, data: { isDefault: false } });
      const data = { importType: dto.importType, name: dto.name, isDefault: dto.isDefault, config: dto.config as Prisma.InputJsonValue };
      return id ? tx.importMapping.update({ where: { id }, data }) : tx.importMapping.create({ data });
    });
    await this.audit.log({ userId: user.id, action: id ? 'importMapping.update' : 'importMapping.create', entity: 'ImportMapping', entityId: row.id, before, after: row });
    return row;
  }

  /** The AGENT / TYPE list beside the deposit collection report (TP looks customers up in it), in order. */
  async reportAgents(): Promise<ReportAgent[]> {
    const rows = await this.prisma.reportAgent.findMany({ orderBy: { position: 'asc' } });
    return rows.map((r) => ({ name: r.name, type: r.type }));
  }

  /** Replaces the whole list (it's edited as one table, like the sheet's columns R–S). */
  async setReportAgents(dto: ReportAgentsDto, user: RequestUser): Promise<ReportAgent[]> {
    const before = await this.reportAgents();
    await this.prisma.$transaction(async (tx) => {
      await tx.reportAgent.deleteMany({});
      if (dto.agents.length) await tx.reportAgent.createMany({ data: dto.agents.map((a, position) => ({ position, name: a.name, type: a.type })) });
      await this.audit.log({ userId: user.id, action: 'reportAgents.set', entity: 'ReportAgent', before: { count: before.length, agents: before }, after: { count: dto.agents.length, agents: dto.agents } }, tx);
    });
    return this.reportAgents();
  }
}

@Controller('settings')
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get('engine')
  @RequirePermission('settings:read')
  list(@CurrentUser() u: RequestUser) {
    return this.settings.list(u);
  }

  @Put('engine/:key')
  @RequirePermission('settings:confidential')
  set(@Param('key') key: string, @Body(new ZodPipe(SetSettingDto)) dto: SetSettingDto, @CurrentUser() u: RequestUser) {
    return this.settings.set(key, dto, u);
  }

  @Get('file-signatures')
  @RequirePermission('settings:read')
  fileSignatures() {
    return this.settings.fileSignatures();
  }

  @Put('file-signatures')
  @RequirePermission('commission:write')
  setFileSignatures(@Body(new ZodPipe(FileSignaturesDto)) dto: FileSignatures, @CurrentUser() u: RequestUser) {
    return this.settings.setFileSignatures(dto, u);
  }

  @Get('import-mappings')
  @RequirePermission('imports:read')
  mappings(@Query('type') type?: ImportType) {
    return this.settings.listMappings(type);
  }

  @Get('import-fields')
  @RequirePermission('imports:read')
  fields() {
    return this.settings.fields();
  }

  @Post('import-mappings')
  @RequirePermission('settings:read')
  createMapping(@Body(new ZodPipe(MappingDto)) dto: MappingDto, @CurrentUser() u: RequestUser) {
    return this.settings.upsertMapping(null, dto, u);
  }

  @Put('import-mappings/:id')
  @RequirePermission('settings:read')
  updateMapping(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(MappingDto)) dto: MappingDto, @CurrentUser() u: RequestUser) {
    return this.settings.upsertMapping(id, dto, u);
  }

  @Get('report-agents')
  @RequirePermission('imports:read')
  reportAgents() {
    return this.settings.reportAgents();
  }

  @Put('report-agents')
  @RequirePermission('imports:write')
  setReportAgents(@Body(new ZodPipe(ReportAgentsDto)) dto: ReportAgentsDto, @CurrentUser() u: RequestUser) {
    return this.settings.setReportAgents(dto, u);
  }
}

@Module({ controllers: [SettingsController], providers: [SettingsService] })
export class SettingsModule {}
