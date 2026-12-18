/** Sign-in account dialogs, shared by the Admin dashboard and the Users page. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Calculator, Eye, EyeOff, ShieldCheck, Tags, Trash2, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { ACCOUNT_ROLES, ROLE_LABELS, type AccountRole, type RoleCode, type UserView } from '@ocs/shared';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Alert, Badge, Field, Input, Select } from '@/components/ui/primitives';
import { api } from '@/lib/api';
import { getSession } from '@/lib/auth';
import { cn } from '@/lib/utils';

interface Form {
  email: string;
  name: string;
  password: string;
  role: AccountRole | '';
  isActive: boolean;
}
const EMPTY: Form = { email: '', name: '', password: '', role: '', isActive: true };
export const isAccountRole = (r: RoleCode): r is AccountRole => (ACCOUNT_ROLES as readonly RoleCode[]).includes(r);
/** The role's name in the dropdown and on the Users page. */
export const roleLabel = (r: RoleCode) => (r === 'SSD' ? 'Sales Support' : ROLE_LABELS[r]);
/** What each role opens, shown under the dropdown and on the Users page. */
export const ROLE_NOTES: Record<AccountRole, string> = {
  ADMIN: 'Every page, including Users.',
  FINANCE: 'Everything except Users and the Admin dashboard.',
  SSD: 'Only the price lists: Channel pricelists and Price Lists.',
};
/** Each role's icon and badge colors: brand green for Admin, gold for Finance, plain for Sales Support. */
export const ROLE_STYLE: Record<AccountRole, { icon: LucideIcon; className: string }> = {
  ADMIN: { icon: ShieldCheck, className: 'border-brand/25 bg-brand/10 text-brand' },
  FINANCE: { icon: Calculator, className: 'border-gold/50 bg-gold/15 text-foreground' },
  SSD: { icon: Tags, className: 'border-border bg-muted text-foreground' },
};

/** A role as a badge with its icon. A role no longer offered (Sales or RSR team) shows plain, with a hint. */
export function RoleBadge({ role }: { role: RoleCode }) {
  const s = isAccountRole(role) ? ROLE_STYLE[role] : undefined;
  return (
    <Badge
      className={cn('gap-1', s?.className ?? 'border-dashed bg-transparent text-muted-foreground')}
      title={isAccountRole(role) ? `Opens: ${ROLE_NOTES[role]}` : 'No longer offered: open the account to give it a role'}
    >
      {s && <s.icon className="size-3" />}
      {roleLabel(role)}
    </Badge>
  );
}
/**
 * An account has one role. Each one opens everything the next one does (Admin > Finance > Sales Support), so an older
 * account with several keeps the widest of them.
 */
const roleOf = (roles: readonly RoleCode[]): AccountRole | '' => ACCOUNT_ROLES.find((r) => roles.includes(r)) ?? '';
/** The API refuses anything shorter (ResetPasswordDto, CreateUserDto). */
const MIN_PASSWORD = 8;

/**
 * A new password, hidden as dots while it's typed (someone may be looking at the screen). The eye button shows it, to
 * check it before giving it to the person. `new-password` keeps the browser from filling in the Admin's own password.
 */
function NewPasswordInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <Input type={show ? 'text' : 'password'} value={value} onChange={(e) => onChange(e.target.value)} autoComplete="new-password" className="pr-9" />
      <button
        type="button"
        onClick={() => setShow((v) => !v)}
        aria-label={show ? 'Hide password' : 'Show password'}
        title={show ? 'Hide password' : 'Show password'}
        className="absolute inset-y-0 right-0 flex w-9 items-center justify-center text-muted-foreground transition-colors hover:text-foreground"
      >
        {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
      </button>
    </div>
  );
}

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
  const [f, setF] = useState<Form>(user ? { email: user.email, name: user.name ?? '', password: '', role: roleOf(user.roles), isActive: user.isActive } : EMPTY);
  // An older account can still have a role that's no longer offered (a Sales or RSR team role): saving drops it.
  const dropped = (user?.roles ?? []).filter((r) => !isAccountRole(r));
  const save = useMutation({
    mutationFn: () => {
      const { password, role, ...rest } = f;
      const account = { ...rest, roles: role ? [role] : [] };
      return user ? api(`/users/${user.id}`, { method: 'PUT', json: account }) : api('/users', { method: 'POST', json: { ...account, password } });
    },
    onSuccess: () => {
      refresh();
      onDone();
    },
  });

  const set = (patch: Partial<Form>) => setF((x) => ({ ...x, ...patch }));
  const isSelf = !!user && user.id === getSession()?.user.id;

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Email">
        <Input type="email" value={f.email} onChange={(e) => set({ email: e.target.value })} autoComplete="off" />
      </Field>
      <Field label="Name" hint="Shown after signing in. Printed as Prepared by on the commission worksheet files this person downloads when Settings names no one else (never the email).">
        <Input value={f.name} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Juan Dela Cruz" autoComplete="off" maxLength={120} />
      </Field>
      {!user && (
        <Field label="Temporary password" hint="At least 8 characters, hidden as you type (the eye shows it). Give it to the person directly.">
          <NewPasswordInput value={f.password} onChange={(password) => set({ password })} />
        </Field>
      )}
      <Field label="Role" hint={f.role ? `Opens: ${ROLE_NOTES[f.role]}` : 'What the person can open.'}>
        <Select value={f.role} onChange={(e) => set({ role: e.target.value as AccountRole | '' })}>
          {!f.role && <option value="">Choose a role…</option>}
          {ACCOUNT_ROLES.map((r) => (
            <option key={r} value={r}>
              {roleLabel(r)}
            </option>
          ))}
        </Select>
      </Field>
      {dropped.length > 0 && (
        <span className="text-xs text-warning sm:col-span-2">
          This account also has {dropped.map((r) => ROLE_LABELS[r]).join(', ')}, which is no longer offered. Saving keeps only the role chosen here.
        </span>
      )}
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
      <Field label="New password" hint="At least 8 characters, hidden as you type (the eye shows it).">
        <NewPasswordInput value={password} onChange={setPassword} />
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

/** Confirm deleting an account. Closed while `user` is undefined. */
export function DeleteUserDialog({ user, onClose }: { user: UserView | undefined; onClose: () => void }) {
  const refresh = useRefreshAccounts();
  const del = useMutation({
    mutationFn: (id: string) => api(`/users/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      refresh();
      onClose();
    },
  });
  return (
    <Dialog open={user !== undefined} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Delete user">
        {user && (
          <div className="flex flex-col gap-3 text-[13px]">
            <p>
              Delete <span className="font-medium">{user.email}</span>
              {user.name ? ` (${user.name})` : ''}?
            </p>
            <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
              <li>They can't sign in any more, and are signed out right away if they're using the app now.</li>
              <li>The account leaves this list. What they did (uploads, locked payouts, changes) still shows their email.</li>
              <li>Adding a new user with the same email later brings the account back.</li>
            </ul>
            {del.error && <Alert>{del.error.message}</Alert>}
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button variant="destructive" onClick={() => del.mutate(user.id)} disabled={del.isPending}>
                <Trash2 /> {del.isPending ? 'Deleting…' : 'Delete user'}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
