import { describe, expect, it } from 'vitest';
import { allowedTransitions, checkTransition, isPayeeScoped } from '../src/compute-runs/transitions';

const finance = { id: 'u-fin', roles: ['FINANCE'] as const };
const vp = { id: 'u-vp', roles: ['VP'] as const };
const as = { id: 'u-as', roles: ['AS'] as const };
const admin = { id: 'u-admin', roles: ['ADMIN'] as const };

describe('run status transitions', () => {
  it('happy path: draft → locked, no approval step', () => {
    expect(checkTransition({ status: 'DRAFT' }, 'LOCKED', finance).ok).toBe(true);
    expect(checkTransition({ status: 'DRAFT' }, 'LOCKED', admin).ok).toBe(true);
  });

  it('locked runs are immutable', () => {
    for (const to of ['DRAFT', 'LOCKED'] as const) {
      expect(checkTransition({ status: 'LOCKED' }, to, admin)).toMatchObject({ ok: false, status: 409 });
    }
  });

  it('role checks: only Finance/Admin can lock', () => {
    expect(checkTransition({ status: 'DRAFT' }, 'LOCKED', as)).toMatchObject({ ok: false, status: 403 });
    expect(checkTransition({ status: 'DRAFT' }, 'LOCKED', vp)).toMatchObject({ ok: false, status: 403 });
  });

  it('lists allowed transitions for the UI', () => {
    expect(allowedTransitions({ status: 'DRAFT' }, finance).map((t) => t.to)).toEqual(['LOCKED']);
    expect(allowedTransitions({ status: 'DRAFT' }, as)).toEqual([]);
    expect(allowedTransitions({ status: 'LOCKED' }, finance)).toEqual([]);
  });

  it('payee scoping: SSD and VP lost their reviewer status along with approval', () => {
    expect(isPayeeScoped(['AS'])).toBe(true);
    expect(isPayeeScoped(['SM'])).toBe(true);
    expect(isPayeeScoped(['VP'])).toBe(true);
    expect(isPayeeScoped(['SSD'])).toBe(true);
    expect(isPayeeScoped(['FINANCE'])).toBe(false);
    expect(isPayeeScoped(['ADMIN'])).toBe(false);
  });
});
