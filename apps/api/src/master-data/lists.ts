/** Pricelists, TP agreements (TPF), special commissions (SC) and the agent codes they and the customers use. */
import { Body, ConflictException, Controller, Delete, Get, HttpCode, Injectable, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  agentCode,
  CHANNELS,
  CreatePricelistDto,
  IN_HOUSE_CODE,
  ListQuery,
  perLiterTypedOf,
  PricelistItemDto,
  pricelistItemFromInput,
  pricePerLiter,
  ScDto,
  TpfDto,
  type AgentCodeUse,
  type Channel,
  type ChannelPricelistItemView,
  type ChannelPricelistView,
  type PricelistItemInput,
  type PricelistItemRecord,
  type ScView,
  type TpfView,
} from '@ocs/shared';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, RequirePermission, type RequestUser } from '../common/auth';
import { dateFromIso, dateFromIsoOrNull, isoDate, isoDateOrNull, toPrismaOrNull, wire } from '../common/convert';
import { PrismaService } from '../common/prisma.service';
import { ZodPipe } from '../common/zod.pipe';
import { MasterImportService } from './import';
import { RulesService } from './rules';

const ItemsQuery = z.object({
  q: z.string().trim().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(500).default(100),
});

/** A pricelist item (as pricelistItemFromInput makes it) as the row saved for it, without its version. */
export function pricelistItemRow(key: string, record: PricelistItemRecord) {
  const price = (ch: Channel) => toPrismaOrNull(record.prices[ch]);
  const typed = record.perLiterTyped && CHANNELS.some((ch) => record.perLiterTyped![ch]) ? record.perLiterTyped : null;
  return {
    productCode: record.productCode,
    productKey: key,
    description: record.description,
    packaging: record.packaging,
    litersPerPackage: toPrismaOrNull(record.litersPerPackage),
    priceEU: price('EU'),
    priceDL: price('DL'),
    priceDR: price('DR'),
    priceTB: price('TB'),
    pricePL: price('PL'),
    priceRM: price('RM'),
    srp: toPrismaOrNull(record.srp),
    perLiterTyped: typed ?? Prisma.DbNull,
  };
}

/** A saved pricelist item as the input that would save it again (wire decimals). */
export function pricelistItemInput(i: Prisma.ChannelPricelistItemGetPayload<object>): PricelistItemInput {
  return {
    productCode: i.productCode,
    description: i.description,
    packaging: i.packaging,
    prices: { EU: wire(i.priceEU), DL: wire(i.priceDL), DR: wire(i.priceDR), TB: wire(i.priceTB), PL: wire(i.pricePL), RM: wire(i.priceRM) },
    perLiterTyped: perLiterTypedOf(i.perLiterTyped),
    srp: wire(i.srp),
  };
}

@Injectable()
export class ListsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly imports: MasterImportService,
    private readonly rules: RulesService,
  ) {}

  // ───────────── pricelists ─────────────

  async pricelists(): Promise<ChannelPricelistView[]> {
    const rows = await this.prisma.channelPricelist.findMany({ orderBy: { effectiveFrom: 'desc' }, include: { _count: { select: { items: true } } } });
    const users = await this.prisma.user.findMany({ where: { id: { in: rows.flatMap((r) => (r.createdById ? [r.createdById] : [])) } }, select: { id: true, email: true } });
    const email = new Map(users.map((u) => [u.id, u.email]));
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      effectiveFrom: isoDate(r.effectiveFrom),
      note: r.note,
      itemCount: r._count.items,
      imported: r.batchId !== null,
      createdAt: r.createdAt.toISOString(),
      createdBy: r.createdById ? (email.get(r.createdById) ?? null) : null,
    }));
  }

  async pricelistItems(id: string, q: z.infer<typeof ItemsQuery>) {
    if (!(await this.prisma.channelPricelist.findUnique({ where: { id } }))) throw new NotFoundException();
    const where: Prisma.ChannelPricelistItemWhereInput = {
      pricelistId: id,
      ...(q.q ? { OR: [{ productKey: { contains: q.q.toUpperCase() } }, { description: { contains: q.q, mode: 'insensitive' } }] } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.channelPricelistItem.findMany({ where, orderBy: { productKey: 'asc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.channelPricelistItem.count({ where }),
    ]);
    return { items: items.map((i) => this.itemView(i)), total, page: q.page, pageSize: q.pageSize };
  }

  private itemView(i: Prisma.ChannelPricelistItemGetPayload<object>): ChannelPricelistItemView {
    const prices = { EU: wire(i.priceEU), DL: wire(i.priceDL), DR: wire(i.priceDR), TB: wire(i.priceTB), PL: wire(i.pricePL), RM: wire(i.priceRM) } as Record<Channel, string | null>;
    const litersPerPackage = wire(i.litersPerPackage);
    const perLiterTyped = perLiterTypedOf(i.perLiterTyped);
    return {
      id: i.id,
      productCode: i.productCode,
      description: i.description,
      packaging: i.packaging,
      litersPerPackage,
      prices,
      perLiter: Object.fromEntries(CHANNELS.map((ch) => [ch, pricePerLiter({ prices, litersPerPackage, perLiterTyped }, ch)])) as Record<Channel, string | null>,
      perLiterTyped,
      srp: wire(i.srp),
    };
  }

  /**
   * A new version from a date, starting as a copy of another version's items (or empty). Finance then changes the
   * prices that change. Months before the date keep using the earlier version.
   */
  async createPricelist(dto: CreatePricelistDto, user: RequestUser): Promise<ChannelPricelistView> {
    const effectiveFrom = dateFromIso(dto.effectiveFrom);
    if (await this.prisma.channelPricelist.findUnique({ where: { effectiveFrom } })) {
      throw new ConflictException(`There is already a pricelist from ${dto.effectiveFrom}. Pick another date, or change that version.`);
    }
    const source = dto.copyFromId ? await this.prisma.channelPricelist.findUnique({ where: { id: dto.copyFromId }, include: { items: true } }) : null;
    if (dto.copyFromId && !source) throw new NotFoundException('The pricelist to copy no longer exists');
    const pl = await this.prisma.$transaction(
      async (tx) => {
        const pl = await tx.channelPricelist.create({ data: { name: dto.name, effectiveFrom, note: dto.note ?? null, createdById: user.id } });
        const items = source?.items ?? [];
        for (let i = 0; i < items.length; i += 1000) {
          await tx.channelPricelistItem.createMany({
            data: items.slice(i, i + 1000).map(({ id: _id, pricelistId: _p, perLiterTyped, ...rest }) => ({ ...rest, pricelistId: pl.id, perLiterTyped: perLiterTyped ?? Prisma.DbNull })),
          });
        }
        return pl;
      },
      { timeout: 60_000 },
    );
    await this.audit.log({
      userId: user.id,
      action: 'pricelist.create',
      entity: 'ChannelPricelist',
      entityId: pl.id,
      after: { name: dto.name, effectiveFrom: dto.effectiveFrom, note: dto.note ?? null, copiedFrom: source ? { id: source.id, name: source.name, effectiveFrom: isoDate(source.effectiveFrom) } : null, items: source?.items.length ?? 0 },
    });
    return (await this.pricelists()).find((p) => p.id === pl.id)!;
  }

  private async itemData(pricelistId: string, dto: PricelistItemDto, exceptItemId: string | null) {
    const pl = await this.prisma.channelPricelist.findUnique({ where: { id: pricelistId } });
    if (!pl) throw new NotFoundException('Pricelist not found');
    // Liters per package from the packaging table of the rules in force when this version starts, as the import does.
    const { rules } = await this.rules.rulesFor(isoDate(pl.effectiveFrom));
    const { key, record, issues } = pricelistItemFromInput(dto, rules);
    const clash = await this.prisma.channelPricelistItem.findUnique({ where: { pricelistId_productKey: { pricelistId, productKey: key } } });
    if (clash && clash.id !== exceptItemId) throw new ConflictException(`Product ${record.productCode} is already in "${pl.name}"`);
    return { issues, data: pricelistItemRow(key, record) };
  }

  async addPricelistItem(pricelistId: string, dto: PricelistItemDto, user: RequestUser) {
    const { data, issues } = await this.itemData(pricelistId, dto, null);
    const item = await this.prisma.channelPricelistItem.create({ data: { ...data, pricelistId } });
    await this.audit.log({ userId: user.id, action: 'pricelist.item.create', entity: 'ChannelPricelistItem', entityId: item.id, after: { pricelistId, ...dto } });
    return { item: this.itemView(item), issues };
  }

  async updatePricelistItem(pricelistId: string, itemId: string, dto: PricelistItemDto, user: RequestUser) {
    const before = await this.prisma.channelPricelistItem.findFirst({ where: { id: itemId, pricelistId } });
    if (!before) throw new NotFoundException('Item not found');
    const { data, issues } = await this.itemData(pricelistId, dto, itemId);
    const after = await this.prisma.channelPricelistItem.update({ where: { id: itemId }, data });
    await this.audit.log({ userId: user.id, action: 'pricelist.item.update', entity: 'ChannelPricelistItem', entityId: itemId, before: this.itemView(before), after: this.itemView(after) });
    return { item: this.itemView(after), issues };
  }

  async deletePricelistItem(pricelistId: string, itemId: string, user: RequestUser) {
    const before = await this.prisma.channelPricelistItem.findFirst({ where: { id: itemId, pricelistId } });
    if (!before) throw new NotFoundException('Item not found');
    await this.prisma.channelPricelistItem.delete({ where: { id: itemId } });
    await this.audit.log({ userId: user.id, action: 'pricelist.item.delete', entity: 'ChannelPricelistItem', entityId: itemId, before: { pricelistId, ...this.itemView(before) } });
  }

  async deletePricelist(id: string, user: RequestUser) {
    const pl = await this.prisma.channelPricelist.findUnique({ where: { id }, include: { _count: { select: { items: true } } } });
    if (!pl) throw new NotFoundException();
    await this.prisma.channelPricelist.delete({ where: { id } });
    await this.audit.log({ userId: user.id, action: 'pricelist.delete', entity: 'ChannelPricelist', entityId: id, before: { name: pl.name, effectiveFrom: isoDate(pl.effectiveFrom), items: pl._count.items } });
  }

  // ───────────── TP agreements ─────────────

  private tpfView(t: Prisma.TpfAgreementGetPayload<object>): TpfView {
    return {
      id: t.id,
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
      active: t.active,
      updatedAt: t.updatedAt.toISOString(),
    };
  }

  async tpfs(q: ListQuery) {
    const s = q.q?.trim();
    const where: Prisma.TpfAgreementWhereInput = {
      ...(q.active ? { active: q.active === 'true' } : {}),
      ...(s
        ? {
            OR: [
              { tpfKey: { contains: s.toUpperCase() } },
              { customerName: { contains: s, mode: 'insensitive' } },
              { invoiceNo: { contains: s, mode: 'insensitive' } },
              { tpCode: { contains: s.toUpperCase() } },
              { tpName: { contains: s, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.tpfAgreement.findMany({ where, orderBy: { tpfKey: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.tpfAgreement.count({ where }),
    ]);
    return { items: items.map((t) => this.tpfView(t)), total, page: q.page, pageSize: q.pageSize };
  }

  private tpfData(dto: TpfDto) {
    return {
      tpfNo: dto.tpfNo,
      tpfKey: dto.tpfNo.toUpperCase(),
      entryDate: dateFromIsoOrNull(dto.entryDate),
      type: dto.type,
      invoiceNo: dto.invoiceNo ?? null,
      invoiceDate: dateFromIsoOrNull(dto.invoiceDate),
      invoiceAmount: toPrismaOrNull(dto.invoiceAmount),
      customerName: dto.customerName ?? null,
      customerKey: dto.customerName ? agentCode(dto.customerName) : null,
      notes: dto.notes ?? null,
      tpName: dto.tpName ?? null,
      tpCode: dto.tpCode,
      amountPerLiter: toPrismaOrNull(dto.amountPerLiter),
      active: dto.active,
    };
  }

  async saveTpf(id: string | null, dto: TpfDto, user: RequestUser) {
    const data = this.tpfData(dto);
    const clash = await this.prisma.tpfAgreement.findUnique({ where: { tpfKey: data.tpfKey } });
    if (clash && clash.id !== id) throw new ConflictException(`TPF ${dto.tpfNo} already exists`);
    if (id) {
      const before = await this.prisma.tpfAgreement.findUnique({ where: { id } });
      if (!before) throw new NotFoundException();
      const after = await this.prisma.tpfAgreement.update({ where: { id }, data: { ...data, batchId: null } });
      await this.audit.log({ userId: user.id, action: 'tpf.update', entity: 'TpfAgreement', entityId: id, before, after });
      return this.tpfView(after);
    }
    const t = await this.prisma.tpfAgreement.create({ data });
    await this.audit.log({ userId: user.id, action: 'tpf.create', entity: 'TpfAgreement', entityId: t.id, after: t });
    return this.tpfView(t);
  }

  // ───────────── special commissions ─────────────

  private scView(c: Prisma.SpecialCommissionGetPayload<object>): ScView {
    return {
      id: c.id,
      scCode: c.scCode,
      entryDate: isoDateOrNull(c.entryDate),
      kind: c.kind,
      description: c.description,
      personName: c.personName,
      personCode: c.personCode,
      amountPerLiter: wire(c.amountPerLiter),
      active: c.active,
      updatedAt: c.updatedAt.toISOString(),
    };
  }

  async scs(q: ListQuery) {
    const s = q.q?.trim();
    const where: Prisma.SpecialCommissionWhereInput = {
      ...(q.active ? { active: q.active === 'true' } : {}),
      ...(s
        ? {
            OR: [
              { scKey: { contains: s.toUpperCase() } },
              { kind: { contains: s, mode: 'insensitive' } },
              { personCode: { contains: s.toUpperCase() } },
              { personName: { contains: s, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.specialCommission.findMany({ where, orderBy: { scKey: 'asc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.specialCommission.count({ where }),
    ]);
    return { items: items.map((c) => this.scView(c)), total, page: q.page, pageSize: q.pageSize };
  }

  async saveSc(id: string | null, dto: ScDto, user: RequestUser) {
    const data = {
      scCode: dto.scCode,
      scKey: dto.scCode.toUpperCase(),
      entryDate: dateFromIsoOrNull(dto.entryDate),
      kind: dto.kind ?? null,
      description: dto.description ?? null,
      personName: dto.personName ?? null,
      personCode: dto.personCode,
      amountPerLiter: toPrismaOrNull(dto.amountPerLiter),
      active: dto.active,
    };
    const clash = await this.prisma.specialCommission.findUnique({ where: { scKey: data.scKey } });
    if (clash && clash.id !== id) throw new ConflictException(`SC code ${dto.scCode} already exists`);
    if (id) {
      const before = await this.prisma.specialCommission.findUnique({ where: { id } });
      if (!before) throw new NotFoundException();
      const after = await this.prisma.specialCommission.update({ where: { id }, data: { ...data, batchId: null } });
      await this.audit.log({ userId: user.id, action: 'sc.update', entity: 'SpecialCommission', entityId: id, before, after });
      return this.scView(after);
    }
    const c = await this.prisma.specialCommission.create({ data });
    await this.audit.log({ userId: user.id, action: 'sc.create', entity: 'SpecialCommission', entityId: c.id, after: c });
    return this.scView(c);
  }

  // ───────────── agent codes ─────────────

  /**
   * Every agent code in use (customers' current AS / SS / SM, active TPF and SC payees) that matches no person's
   * code or alias. Finance adds the person, or the code as an alias of an existing person, on the People page.
   */
  async unknownAgentCodes(): Promise<AgentCodeUse[]> {
    const known = new Set<string>([IN_HOUSE_CODE, '']);
    for (const p of await this.prisma.person.findMany({ select: { code: true, aliases: true } })) for (const c of [p.code, ...p.aliases]) known.add(agentCode(c));
    const uses = new Map<string, AgentCodeUse>();
    const use = (code: string, k: 'customers' | 'tpf' | 'sc') => {
      if (known.has(code)) return;
      const u = uses.get(code) ?? { code, customers: 0, tpf: 0, sc: 0 };
      u[k]++;
      uses.set(code, u);
    };
    for (const v of (await this.imports.currentVersions()).values()) [v.asCode, v.ssCode, v.smCode].forEach((c) => use(c, 'customers'));
    for (const t of await this.prisma.tpfAgreement.findMany({ where: { active: true }, select: { tpCode: true } })) use(t.tpCode, 'tpf');
    for (const s of await this.prisma.specialCommission.findMany({ where: { active: true }, select: { personCode: true } })) use(s.personCode, 'sc');
    return [...uses.values()].sort((a, b) => b.customers + b.tpf + b.sc - (a.customers + a.tpf + a.sc) || a.code.localeCompare(b.code));
  }
}

@Controller()
export class ListsController {
  constructor(private readonly svc: ListsService) {}

  @Get('channel-pricelists')
  @RequirePermission('masterdata:read')
  pricelists() {
    return this.svc.pricelists();
  }

  @Get('channel-pricelists/:id/items')
  @RequirePermission('masterdata:read')
  items(@Param('id', ParseUUIDPipe) id: string, @Query(new ZodPipe(ItemsQuery)) q: z.infer<typeof ItemsQuery>) {
    return this.svc.pricelistItems(id, q);
  }

  @Post('channel-pricelists')
  @RequirePermission('masterdata:write')
  createPricelist(@Body(new ZodPipe(CreatePricelistDto)) dto: CreatePricelistDto, @CurrentUser() u: RequestUser) {
    return this.svc.createPricelist(dto, u);
  }

  @Delete('channel-pricelists/:id')
  @HttpCode(204)
  @RequirePermission('masterdata:write')
  deletePricelist(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: RequestUser) {
    return this.svc.deletePricelist(id, u);
  }

  @Post('channel-pricelists/:id/items')
  @RequirePermission('masterdata:write')
  addItem(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(PricelistItemDto)) dto: PricelistItemDto, @CurrentUser() u: RequestUser) {
    return this.svc.addPricelistItem(id, dto, u);
  }

  @Put('channel-pricelists/:id/items/:itemId')
  @RequirePermission('masterdata:write')
  updateItem(@Param('id', ParseUUIDPipe) id: string, @Param('itemId', ParseUUIDPipe) itemId: string, @Body(new ZodPipe(PricelistItemDto)) dto: PricelistItemDto, @CurrentUser() u: RequestUser) {
    return this.svc.updatePricelistItem(id, itemId, dto, u);
  }

  @Delete('channel-pricelists/:id/items/:itemId')
  @HttpCode(204)
  @RequirePermission('masterdata:write')
  deleteItem(@Param('id', ParseUUIDPipe) id: string, @Param('itemId', ParseUUIDPipe) itemId: string, @CurrentUser() u: RequestUser) {
    return this.svc.deletePricelistItem(id, itemId, u);
  }

  @Get('tpf-agreements')
  @RequirePermission('masterdata:read')
  tpfs(@Query(new ZodPipe(ListQuery)) q: ListQuery) {
    return this.svc.tpfs(q);
  }

  @Post('tpf-agreements')
  @RequirePermission('masterdata:write')
  createTpf(@Body(new ZodPipe(TpfDto)) dto: TpfDto, @CurrentUser() u: RequestUser) {
    return this.svc.saveTpf(null, dto, u);
  }

  @Put('tpf-agreements/:id')
  @RequirePermission('masterdata:write')
  updateTpf(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(TpfDto)) dto: TpfDto, @CurrentUser() u: RequestUser) {
    return this.svc.saveTpf(id, dto, u);
  }

  @Get('special-commissions')
  @RequirePermission('masterdata:read')
  scs(@Query(new ZodPipe(ListQuery)) q: ListQuery) {
    return this.svc.scs(q);
  }

  @Post('special-commissions')
  @RequirePermission('masterdata:write')
  createSc(@Body(new ZodPipe(ScDto)) dto: ScDto, @CurrentUser() u: RequestUser) {
    return this.svc.saveSc(null, dto, u);
  }

  @Put('special-commissions/:id')
  @RequirePermission('masterdata:write')
  updateSc(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(ScDto)) dto: ScDto, @CurrentUser() u: RequestUser) {
    return this.svc.saveSc(id, dto, u);
  }

  @Get('agent-codes/unknown')
  @RequirePermission('masterdata:read')
  unknownAgentCodes() {
    return this.svc.unknownAgentCodes();
  }
}
