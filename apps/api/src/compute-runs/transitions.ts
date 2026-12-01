/** Pure run-status rules (unit-tested in test/transitions.test.ts). */
import { hasPermission, type Permission, type RoleCode, type RunStatus } from '@ocs/shared';

export interface TransitionRule {
  from: RunStatus;
  to: RunStatus;
  permission: Permission;
  label: string;
}

/** draft → locked. No approval step: Finance (or Admin) finalizes a run directly. Locked is final. */
export const TRANSITIONS: TransitionRule[] = [{ from: 'DRAFT', to: 'LOCKED', permission: 'runs:lock', label: 'Finalize (lock)' }];

export type TransitionCheck = { ok: true; rule: TransitionRule } | { ok: false; status: 400 | 403 | 409; reason: string };

export function checkTransition(run: { status: RunStatus }, to: RunStatus, user: { id: string; roles: readonly RoleCode[] }): TransitionCheck {
  if (run.status === 'LOCKED') return { ok: false, status: 409, reason: 'Run is LOCKED and immutable' };
  const rule = TRANSITIONS.find((t) => t.from === run.status && t.to === to);
  if (!rule) return { ok: false, status: 409, reason: `Cannot move a ${run.status} run to ${to}` };
  if (!hasPermission(user.roles, rule.permission)) return { ok: false, status: 403, reason: `Requires permission ${rule.permission}` };
  return { ok: true, rule };
}

export function allowedTransitions(run: { status: RunStatus }, user: { id: string; roles: readonly RoleCode[] }) {
  return TRANSITIONS.filter((t) => t.from === run.status && checkTransition(run, t.to, user).ok).map((t) => ({ to: t.to, label: t.label }));
}

/** Moved to @ocs/shared so the web app scopes its screens the same way. */
export { isPayeeScoped } from '@ocs/shared';

/** There's no approval step, so a run only becomes visible to payees once it's LOCKED. */
export const PAYEE_VISIBLE_STATUSES: RunStatus[] = ['LOCKED'];
