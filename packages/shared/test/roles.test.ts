import { describe, expect, it } from 'vitest';
import { IMPORT_TYPES } from '../src/enums';
import { ACCOUNT_ROLES, hasPermission, importPermission, PERMISSIONS, type Permission } from '../src/roles';

const ALL = Object.keys(PERMISSIONS) as Permission[];

describe('who can open what', () => {
  it('lets an Admin do everything', () => {
    expect(ALL.filter((p) => !hasPermission(['ADMIN'], p))).toEqual([]);
  });

  it('gives Sales Support (SSD) the price lists and nothing else', () => {
    expect(ALL.filter((p) => hasPermission(['SSD'], p))).toEqual(['pricelists:read', 'pricelists:write']);
  });

  it('keeps Finance on the price lists too', () => {
    expect(hasPermission(['FINANCE'], 'pricelists:read')).toBe(true);
    expect(hasPermission(['FINANCE'], 'pricelists:write')).toBe(true);
  });

  it('ranks the account roles, so one role per account loses nothing: Admin > Finance > Sales Support', () => {
    expect(ACCOUNT_ROLES).toEqual(['ADMIN', 'FINANCE', 'SSD']);
    for (const [wider, narrower] of [['ADMIN', 'FINANCE'], ['FINANCE', 'SSD']] as const) {
      expect(ALL.filter((p) => hasPermission([narrower], p) && !hasPermission([wider], p))).toEqual([]);
    }
  });
});

describe('importPermission', () => {
  it('puts price list imports with the price lists, and every other import with the deposit report', () => {
    expect(importPermission('PRICELIST', 'read')).toBe('pricelists:read');
    expect(importPermission('PRICELIST', 'write')).toBe('pricelists:write');
    for (const t of IMPORT_TYPES.filter((x) => x !== 'PRICELIST')) {
      expect(importPermission(t, 'read')).toBe('imports:read');
      expect(importPermission(t, 'write')).toBe('imports:write');
    }
  });

  it('lets Sales Support import a price list but not a deposit report', () => {
    expect(hasPermission(['SSD'], importPermission('PRICELIST', 'write'))).toBe(true);
    expect(hasPermission(['SSD'], importPermission('COLLECTIONS', 'write'))).toBe(false);
    expect(hasPermission(['SSD'], importPermission('SALES', 'read'))).toBe(false);
  });
});
