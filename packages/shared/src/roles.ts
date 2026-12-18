import type { ImportType, RoleCode, RunType } from './enums';

/**
 * Roles allowed to see confidential computation details (grace period, actual days,
 * internal notes, ruleset config). This is a WHITELIST: every other role is redacted.
 * The grace period must never reach agent-facing responses or screens.
 */
export const CONFIDENTIAL_VIEWER_ROLES: readonly RoleCode[] = ['ADMIN', 'FINANCE'];

/**
 * The roles a sign-in account can be given (Users page, POST/PUT /users): Admin (every page), Finance and Sales Support
 * (the price lists only). Accounts aren't linked to a person in People.
 */
export const ACCOUNT_ROLES = ['ADMIN', 'FINANCE', 'SSD'] as const satisfies readonly RoleCode[];
export type AccountRole = (typeof ACCOUNT_ROLES)[number];

/** Sales roles that only see their own commission lines. */
export const PAYEE_ROLES: readonly RoleCode[] = ['AS', 'SS', 'RSR', 'SM', 'RSRM', 'NSM', 'VP'];

/**
 * Sales Support (SSD) keeps the price lists up to date and sees nothing else: no dashboard, no commission, no
 * customers or people. Admin can do everything.
 */
export const PERMISSIONS = {
  'dashboard:read': ['ADMIN', 'FINANCE', 'VP', 'NSM', 'SM', 'RSRM', 'SS', 'RSR', 'AS', 'SUPPORT'],
  /** Deposit report (SALES / COLLECTIONS) imports. Price list imports need pricelists:* instead (importPermission). */
  'imports:read': ['ADMIN', 'FINANCE', 'SUPPORT'],
  'imports:write': ['ADMIN', 'FINANCE', 'SUPPORT'],
  /**
   * Both price list pages: Channel pricelists (the SRPs the commission worksheet uses: versions and items) and
   * Price Lists (the ERIC6 Price List Item import, saved prices, correcting a saved price).
   */
  'pricelists:read': ['ADMIN', 'FINANCE', 'SSD'],
  'pricelists:write': ['ADMIN', 'FINANCE', 'SSD'],
  'customers:read': ['ADMIN', 'FINANCE', 'SUPPORT', 'VP', 'NSM', 'SM'],
  'customers:write': ['ADMIN', 'FINANCE', 'SUPPORT'],
  'people:read': ['ADMIN', 'FINANCE', 'SUPPORT', 'VP', 'NSM', 'SM'],
  'people:write': ['ADMIN', 'FINANCE', 'SUPPORT'],
  /** Commission master data: customers, commission rules, TP agreements, special commissions (pricelists: pricelists:*). */
  'masterdata:read': ['ADMIN', 'FINANCE'],
  'masterdata:write': ['ADMIN', 'FINANCE'],
  /** The commission worksheet. Finance and Admin only: it shows actual days, which reveal the grace period. */
  'commission:read': ['ADMIN', 'FINANCE'],
  'commission:write': ['ADMIN', 'FINANCE'],
  /** Lock a month of the commission worksheet for payment (the payout register), or reopen one. */
  'commission:lock': ['ADMIN', 'FINANCE'],
  'rates:read': ['ADMIN', 'FINANCE'],
  'rates:write': ['ADMIN', 'FINANCE'],
  'runs:read': ['ADMIN', 'FINANCE', 'VP', 'NSM', 'SM', 'RSRM', 'SS', 'RSR', 'AS'],
  'runs:create': ['ADMIN', 'FINANCE'],
  'runs:lock': ['ADMIN', 'FINANCE'],
  'exceptions:read': ['ADMIN', 'FINANCE', 'SUPPORT'],
  'exceptions:resolve': ['ADMIN', 'FINANCE'],
  'statements:read': ['ADMIN', 'FINANCE', 'VP', 'NSM', 'SM', 'RSRM', 'SS', 'RSR', 'AS'],
  'ledgers:read': ['ADMIN', 'FINANCE'],
  'settings:read': ['ADMIN', 'FINANCE'],
  'settings:confidential': ['ADMIN', 'FINANCE'],
  'audit:read': ['ADMIN', 'FINANCE'],
  'admin:dashboard': ['ADMIN'],
  'users:read': ['ADMIN'],
  'users:write': ['ADMIN'],
} as const satisfies Record<string, readonly RoleCode[]>;

export type Permission = keyof typeof PERMISSIONS;

export function hasPermission(roles: readonly RoleCode[], perm: Permission): boolean {
  const allowed = PERMISSIONS[perm] as readonly RoleCode[];
  return roles.some((r) => allowed.includes(r));
}

/** The permission an import of this type needs: price list imports belong to the price list pages (Sales Support). */
export function importPermission(type: ImportType, access: 'read' | 'write'): Permission {
  return type === 'PRICELIST' ? `pricelists:${access}` : `imports:${access}`;
}

export function canSeeConfidential(roles: readonly RoleCode[]): boolean {
  return roles.some((r) => CONFIDENTIAL_VIEWER_ROLES.includes(r));
}

/**
 * Payee-scoped users (AS, SS, RSR, …) only see their own lines, and only in LOCKED runs —
 * there's no approval step, so a run isn't visible to anyone but its creator until it's final.
 * Anyone who can create/lock runs (Finance, Admin) is not scoped.
 * TODO: SM/NSM team scoping via Person.managerId once statements are built.
 */
export function isPayeeScoped(roles: readonly RoleCode[]): boolean {
  return !hasPermission(roles, 'runs:create');
}

/** The run that pays a commission-earning role: Account Specialists weekly, every other Sales and RSR role monthly. */
export function runTypeFor(role: RoleCode): RunType {
  return role === 'AS' ? 'AS_WEEKLY' : 'SP_MONTHLY';
}

export type CommissionTeam = 'Sales team' | 'RSR team';

/** AS reports to SS in the reporting line, so Account Specialists are on the Sales team. */
const TEAM_BY_ROLE: Partial<Record<RoleCode, CommissionTeam>> = {
  AS: 'Sales team',
  SS: 'Sales team',
  SM: 'Sales team',
  NSM: 'Sales team',
  VP: 'Sales team',
  RSR: 'RSR team',
  RSRM: 'RSR team',
};

/** The team a commission earner belongs to, or null for roles that don't earn commission. */
export function commissionTeam(roles: readonly RoleCode[]): CommissionTeam | null {
  for (const r of roles) {
    const team = TEAM_BY_ROLE[r];
    if (team) return team;
  }
  return null;
}
