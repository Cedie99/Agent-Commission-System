import { ForbiddenException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { assertPermission, type RequestUser } from '../src/common/auth';

const user = (roles: RequestUser['roles']): RequestUser => ({ id: 'u', email: 'u@ocs.local', roles, personId: null });

describe('assertPermission (checks that depend on the data, e.g. an import type)', () => {
  it('lets Sales Support work on price lists', () => {
    expect(() => assertPermission(user(['SSD']), 'pricelists:write')).not.toThrow();
  });

  it('refuses Sales Support everything else', () => {
    for (const p of ['imports:read', 'imports:write', 'masterdata:read', 'commission:read', 'dashboard:read', 'rates:read'] as const) {
      expect(() => assertPermission(user(['SSD']), p)).toThrow(ForbiddenException);
    }
  });

  it('lets an Admin through', () => {
    expect(() => assertPermission(user(['ADMIN']), 'imports:write')).not.toThrow();
    expect(() => assertPermission(user(['ADMIN']), 'pricelists:write')).not.toThrow();
  });
});
