import { BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CreateUserDto, ResetPasswordDto, UpdateUserDto, type RoleCode, type UserView } from '@ocs/shared';
import bcrypt from 'bcryptjs';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, RequirePermission, type RequestUser } from '../common/auth';
import { PrismaService } from '../common/prisma.service';
import { ZodPipe } from '../common/zod.pipe';
import { accountProblem, deleteProblem, type AccountChange } from './rules';

const include = { roles: true, person: true } satisfies Prisma.UserInclude;
type Row = Prisma.UserGetPayload<{ include: typeof include }>;

function view(u: Row): UserView {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    roles: u.roles.map((r) => r.roleCode as RoleCode),
    personId: u.personId,
    personCode: u.person?.code ?? null,
    personName: u.person?.fullName ?? null,
    isActive: u.isActive,
    lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
    createdAt: u.createdAt.toISOString(),
  };
}

/** What the audit log keeps about an account: never the password hash. */
const auditShape = (u: Row) => ({ email: u.email, name: u.name, roles: u.roles.map((r) => r.roleCode), personId: u.personId, isActive: u.isActive });

/**
 * Sign-in accounts (Admin only). Role changes take effect the next time the person signs in,
 * because roles travel in the sign-in token.
 */
@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(): Promise<UserView[]> {
    return (await this.prisma.user.findMany({ where: { deletedAt: null }, include, orderBy: { email: 'asc' } })).map(view);
  }

  async create(dto: CreateUserDto, actor: RequestUser) {
    this.check(dto, false);
    const deleted = await this.prisma.user.findFirst({ where: { email: dto.email, deletedAt: { not: null } }, include });
    if (deleted) return this.restore(deleted, dto, actor);
    await this.assertFree(dto.email, null);
    const u = await this.prisma.user.create({
      data: {
        email: dto.email,
        name: dto.name,
        passwordHash: await bcrypt.hash(dto.password, 10),
        isActive: dto.isActive,
        roles: { create: dto.roles.map((roleCode) => ({ roleCode })) },
      },
      include,
    });
    await this.audit.log({ userId: actor.id, action: 'user.create', entity: 'User', entityId: u.id, after: auditShape(u) });
    return view(u);
  }

  /** Adding an account with a deleted account's email brings that account back, with the details just entered. */
  private async restore(before: Row, dto: CreateUserDto, actor: RequestUser) {
    const u = await this.prisma.$transaction(async (tx) => {
      await tx.userRole.deleteMany({ where: { userId: before.id } });
      return tx.user.update({
        where: { id: before.id },
        data: {
          name: dto.name,
          passwordHash: await bcrypt.hash(dto.password, 10),
          personId: null,
          isActive: dto.isActive,
          deletedAt: null,
          roles: { create: dto.roles.map((roleCode) => ({ roleCode })) },
        },
        include,
      });
    });
    await this.audit.log({ userId: actor.id, action: 'user.create', entity: 'User', entityId: u.id, before: { ...auditShape(before), deleted: true }, after: auditShape(u) });
    return view(u);
  }

  /**
   * Deletes an account: it leaves the Users list, loses its roles and can't sign in (a session already open stops at
   * its next request, see AuthGuard). The row stays, so the history still shows its email.
   */
  async remove(id: string, actor: RequestUser) {
    const before = await this.prisma.user.findUnique({ where: { id }, include });
    if (!before || before.deletedAt) throw new NotFoundException();
    const problem = deleteProblem({ isSelf: id === actor.id });
    if (problem) throw new BadRequestException(problem);
    await this.prisma.$transaction([
      this.prisma.userRole.deleteMany({ where: { userId: id } }),
      this.prisma.user.update({ where: { id }, data: { deletedAt: new Date(), isActive: false, personId: null } }),
    ]);
    await this.audit.log({ userId: actor.id, action: 'user.delete', entity: 'User', entityId: id, before: auditShape(before) });
  }

  async update(id: string, dto: UpdateUserDto, actor: RequestUser) {
    const before = await this.prisma.user.findUnique({ where: { id }, include });
    if (!before || before.deletedAt) throw new NotFoundException();
    this.check(dto, id === actor.id);
    await this.assertFree(dto.email, id);
    const u = await this.prisma.$transaction(async (tx) => {
      await tx.userRole.deleteMany({ where: { userId: id } });
      return tx.user.update({
        where: { id },
        // Accounts aren't linked to People any more: saving an older linked account unlinks it.
        data: { email: dto.email, name: dto.name, personId: null, isActive: dto.isActive, roles: { create: dto.roles.map((roleCode) => ({ roleCode })) } },
        include,
      });
    });
    await this.audit.log({ userId: actor.id, action: 'user.update', entity: 'User', entityId: id, before: auditShape(before), after: auditShape(u) });
    return view(u);
  }

  async resetPassword(id: string, dto: ResetPasswordDto, actor: RequestUser) {
    const u = await this.prisma.user.findUnique({ where: { id } });
    if (!u || u.deletedAt) throw new NotFoundException();
    await this.prisma.user.update({ where: { id }, data: { passwordHash: await bcrypt.hash(dto.password, 10) } });
    await this.audit.log({ userId: actor.id, action: 'user.password', entity: 'User', entityId: id });
    return { id, ok: true };
  }

  private check(change: AccountChange, isSelf: boolean) {
    const problem = accountProblem(change, { isSelf });
    if (problem) throw new BadRequestException(problem);
  }

  /** One account per email (a deleted account keeps its email for the history: add it as a new account to bring it back). */
  private async assertFree(email: string, exceptId: string | null) {
    const byEmail = await this.prisma.user.findUnique({ where: { email } });
    if (byEmail && byEmail.id !== exceptId) {
      throw new ConflictException(byEmail.deletedAt ? 'That email belongs to a deleted account. Add it as a new user to bring it back.' : 'That email already has an account.');
    }
  }
}

@Controller('users')
export class UsersController {
  constructor(private readonly svc: UsersService) {}

  @Get()
  @RequirePermission('users:read')
  list() {
    return this.svc.list();
  }

  @Post()
  @RequirePermission('users:write')
  create(@Body(new ZodPipe(CreateUserDto)) dto: CreateUserDto, @CurrentUser() u: RequestUser) {
    return this.svc.create(dto, u);
  }

  @Put(':id')
  @RequirePermission('users:write')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(UpdateUserDto)) dto: UpdateUserDto, @CurrentUser() u: RequestUser) {
    return this.svc.update(id, dto, u);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('users:write')
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: RequestUser) {
    return this.svc.remove(id, u);
  }

  @Post(':id/password')
  @RequirePermission('users:write')
  resetPassword(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(ResetPasswordDto)) dto: ResetPasswordDto, @CurrentUser() u: RequestUser) {
    return this.svc.resetPassword(id, dto, u);
  }
}

@Module({ controllers: [UsersController], providers: [UsersService] })
export class UsersModule {}
