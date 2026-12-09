/** Sign-in account dialogs, shared by the Admin dashboard and the Users page. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { commissionTeam, ROLE_CODES, ROLE_LABELS, type RoleCode, type UserView } from '@ocs/shared';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Alert, Field, Input, Select } from '@/components/ui/primitives';
import { api, type Paged } from '@/lib/api';
import { getSession } from '@/lib/auth';

interface Person {
  id: string;
  code: string;
  fullName: string;
  role: string;
}
interface Form {
  email: string;
  name: string;
  password: string;
  roles: RoleCode[];
  personId: string | null;
  isActive: boolean;
}
const EMPTY: Form = { email: '', name: '', password: '', roles: [], personId: null, isActive: true };
/** The API refuses anything shorter (ResetPasswordDto, CreateUserDto). */
const MIN_PASSWORD = 8;

export const useUsers = () => useQuery({ queryKey: ['users'], queryFn: () => api<UserView[]>('/users') });

/** Account changes show on the Users page and on the Admin dashboard (accounts and recent activity). */
function useRefreshAccounts() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ['users'] });
    void qc.invalidateQueries({ queryKey: ['admin-overview'] });
  };
}

/** Create (`user` null) or edit an account. Closed while `user` is undefined. */
export function UserDialog({ user, onClose }: { user: UserView | null | undefined; onClose: () => void }) {
  return (
    <Dialog open={user !== undefined} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={user ? 'Edit user' : 'New user'} className="max-w-2xl">
        {user !== undefined && <UserForm key={user?.id ?? 'new'} user={user} onDone={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function UserForm({ user, onDone }: { user: UserView | null; onDone: () => void }) {
  const refresh = useRefreshAccounts();
  const users = useUsers();
  const people = useQuery({ queryKey: ['people-all'], queryFn: () => api<Paged<Person>>('/people?pageSize=500') });
  const [f, setF] = useState<Form>(user ? { email: user.email, name: user.name ?? '', password: '', roles: user.roles, personId: user.personId, isActive: user.isActive } : EMPTY);
  const save = useMutation({
    mutationFn: () => {
      const { password, ...account } = f;
      return user ? api(`/users/${user.id}`, { method: 'PUT', json: account }) : api('/users', { method: 'POST', json: { ...account, password } });
    },
    onSuccess: () => {
      refresh();
      onDone();
    },
  });

  const set = (patch: Partial<Form>) => setF((x) => ({ ...x, ...patch }));
  const toggleRole = (r: RoleCode) => set({ roles: f.roles.includes(r) ? f.roles.filter((x) => x !== r) : [...f.roles, r] });
  const isSelf = !!user && user.id === getSession()?.user.id;
  const needsPerson = commissionTeam(f.roles) !== null && !f.personId;
  // One account per person: hide people who already have someone else's account.
  const takenBy = new Map((users.data ?? []).filter((u) => u.personId).map((u) => [u.personId!, u.id]));
  const personOptions = (people.data?.items ?? []).filter((p) => !takenBy.has(p.id) || takenBy.get(p.id) === user?.id);

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Email">
        <Input type="email" value={f.email} onChange={(e) => set({ email: e.target.value })} autoComplete="off" />
      </Field>
      <Field label="Name" hint="Printed as Prepared by on the commission worksheet files this person downloads. Left blank: the linked person's name, or a blank line to write on (never the email).">
        <Input value={f.name} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Juan Dela Cruz" autoComplete="off" maxLength={120} />
      </Field>
      {!user && (
        <Field label="Temporary password" hint="At least 8 characters. Give it to the person directly.">
          <Input type="text" value={f.password} onChange={(e) => set({ password: e.target.value })} autoComplete="new-password" />
        </Field>
      )}
      <Field label="Linked person" hint="Required for Sales and RSR team accounts: it decides whose commission they see." className={user ? 'sm:col-span-2' : ''}>
        <Select value={f.personId ?? ''} onChange={(e) => set({ personId: e.target.value || null })}>
          <option value="">— none (staff account) —</option>
          {personOptions.map((p) => (
            <option key={p.id} value={p.id}>
              {p.code} · {p.fullName} ({p.role})
            </option>
          ))}
        </Select>
      </Field>
      <div className="flex flex-col gap-1 sm:col-span-2">
        <span className="text-xs font-medium text-muted-foreground">Roles</span>
        <div className="grid gap-x-4 gap-y-1.5 sm:grid-cols-2">
          {ROLE_CODES.map((r) => (
            <label key={r} className="flex items-center gap-2 text-[13px]">
              <input type="checkbox" checked={f.roles.includes(r)} onChange={() => toggleRole(r)} />
              <span className="w-14 font-mono text-[12px]">{r}</span>
              <span className="text-muted-foreground">{ROLE_LABELS[r]}</span>
            </label>
          ))}
        </div>
        {needsPerson && <span className="text-xs text-warning">Sales and RSR team accounts must be linked to a person.</span>}
      </div>
      <label className="flex items-center gap-2 text-[13px] sm:col-span-2">
        <input type="checkbox" checked={f.isActive} onChange={(e) => set({ isActive: e.target.checked })} /> Can sign in (active)
      </label>
      {isSelf && <p className="text-xs text-muted-foreground sm:col-span-2">This is your own account: you can't remove Admin from it or disable it.</p>}
      {save.error && <Alert className="sm:col-span-2">{save.error.message}</Alert>}
      <div className="flex justify-end gap-2 sm:col-span-2">
        <Button variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button onClick={() => save.mutate()} disabled={save.isPending}>
          {user ? 'Save' : 'Create user'}
        </Button>
      </div>
    </div>
  );
}

/** Set a new password. `userId` null lets the admin pick the account; closed while undefined. */
export function PasswordDialog({ userId, onClose }: { userId: string | null | undefined; onClose: () => void }) {
  return (
    <Dialog open={userId !== undefined} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Change a password" description="The new password works the next time the person signs in.">
        {userId !== undefined && <PasswordForm key={userId ?? 'pick'} initialUserId={userId} onDone={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function PasswordForm({ initialUserId, onDone }: { initialUserId: string | null; onDone: () => void }) {
  const refresh = useRefreshAccounts();
  const users = useUsers();
  const [userId, setUserId] = useState(initialUserId ?? '');
  const [password, setPassword] = useState('');
  const change = useMutation({
    mutationFn: () => api(`/users/${userId}/password`, { method: 'POST', json: { password } }),
    onSuccess: refresh,
  });
  const myId = getSession()?.user.id;
  const email = users.data?.find((u) => u.id === userId)?.email ?? 'the account';

  if (change.isSuccess) {
    return (
      <div className="flex flex-col gap-3">
        <Alert tone="info">
          Password changed for {email}. {userId === myId ? 'Use it the next time you sign in.' : 'Give it to the person directly.'}
        </Alert>
        <div className="flex justify-end">
          <Button onClick={onDone}>Done</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <Field label="Account">
        <Select value={userId} onChange={(e) => setUserId(e.target.value)}>
          <option value="">Choose an account…</option>
          {(users.data ?? []).map((u) => (
            <option key={u.id} value={u.id}>
              {u.email}
              {u.id === myId ? ' (you)' : ''}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="New password" hint="At least 8 characters.">
        <Input type="text" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
      </Field>
      {change.error && <Alert>{change.error.message}</Alert>}
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button onClick={() => change.mutate()} disabled={!userId || password.length < MIN_PASSWORD || change.isPending}>
          Change password
        </Button>
      </div>
    </div>
  );
}
