/** Pure account rules, unit-tested in test/users-rules.test.ts. */
import type { RoleCode } from '@ocs/shared';

export interface AccountChange {
  roles: readonly RoleCode[];
  isActive: boolean;
}

/**
 * Why an account change isn't allowed, or null when it's fine. Accounts are Admin, Finance or Sales Support only
 * (ACCOUNT_ROLES, checked by the DTO). An Admin can't take Admin away from their own account or disable it, so nobody
 * locks themselves out.
 */
export function accountProblem(change: AccountChange, self: { isSelf: boolean }): string | null {
  if (self.isSelf && !change.roles.includes('ADMIN')) return "You can't remove Admin from your own account.";
  if (self.isSelf && !change.isActive) return "You can't disable your own account.";
  return null;
}

/** Why an Admin can't delete this account, or null. Nobody deletes their own account, so an Admin always remains. */
export function deleteProblem(self: { isSelf: boolean }): string | null {
  return self.isSelf ? "You can't delete your own account." : null;
}

/**
 * The person's name for an account ("Prepared by" on downloaded files, the name shown after signing in): the name the
 * Admin gave it, else the person an older account is still linked to, else null. Never the email: Prepared by is left
 * blank instead.
 */
export function accountName(u: { name?: string | null; person?: { fullName: string } | null }): string | null {
  return u.name?.trim() || u.person?.fullName.trim() || null;
}
