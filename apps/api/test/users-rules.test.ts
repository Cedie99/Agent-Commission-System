import { describe, expect, it } from 'vitest';
import { CreateUserDto, UpdateUserDto } from '@ocs/shared';
import { accountName, accountProblem, deleteProblem } from '../src/users/rules';

const account = { email: 'new@ocs.local', name: null, password: 'longenough', isActive: true };

describe('account rules', () => {
  it('offers only Admin, Finance and Sales Support', () => {
    for (const role of ['ADMIN', 'FINANCE', 'SSD'] as const) {
      expect(CreateUserDto.safeParse({ ...account, roles: [role] }).success).toBe(true);
    }
    for (const role of ['AS', 'SS', 'SM', 'NSM', 'VP', 'RSR', 'RSRM', 'SUPPORT']) {
      const r = UpdateUserDto.safeParse({ ...account, roles: [role] });
      expect(r.success).toBe(false);
      expect(r.error?.issues[0]?.message).toMatch(/Admin, Finance or Sales Support/);
    }
    expect(CreateUserDto.safeParse({ ...account, roles: [] }).error?.issues[0]?.message).toBe('Pick a role');
  });

  it('gives an account one role (the role dropdown)', () => {
    const r = CreateUserDto.safeParse({ ...account, roles: ['ADMIN', 'FINANCE'] });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.message).toBe('An account has one role');
    expect(UpdateUserDto.safeParse({ ...account, roles: ['FINANCE', 'SSD'] }).success).toBe(false);
  });

  it('links no account to a person', () => {
    const r = CreateUserDto.parse({ ...account, roles: ['FINANCE'], personId: '11111111-1111-1111-1111-111111111111' });
    expect(r).not.toHaveProperty('personId');
  });

  it("stops an Admin from locking themselves out", () => {
    expect(accountProblem({ roles: ['FINANCE'], isActive: true }, { isSelf: true })).toMatch(/remove Admin/);
    expect(accountProblem({ roles: ['ADMIN'], isActive: false }, { isSelf: true })).toMatch(/disable your own/);
    expect(accountProblem({ roles: ['ADMIN', 'FINANCE'], isActive: true }, { isSelf: true })).toBeNull();
    // Another Admin can still be changed or disabled.
    expect(accountProblem({ roles: ['FINANCE'], isActive: false }, { isSelf: false })).toBeNull();
  });
});

describe('deleting an account', () => {
  it("never lets an Admin delete their own account, so an Admin always remains", () => {
    expect(deleteProblem({ isSelf: true })).toMatch(/your own account/);
    expect(deleteProblem({ isSelf: false })).toBeNull();
  });
});

describe('account name (Prepared by on downloaded files)', () => {
  it('is the name the Admin gave the account', () => {
    expect(accountName({ name: '  Sample Preparer ', person: { fullName: 'Linked Person' } })).toBe('Sample Preparer');
  });

  it('falls back to the linked person, and is never the email (Prepared by is left blank)', () => {
    const account = { email: 'finance@example.test', person: null as { fullName: string } | null };
    expect(accountName({ ...account, name: null, person: { fullName: 'Linked Person' } })).toBe('Linked Person');
    expect(accountName({ ...account, name: '   ' })).toBeNull();
    expect(accountName(account)).toBeNull();
  });
});
