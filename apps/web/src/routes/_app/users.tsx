import { createFileRoute } from '@tanstack/react-router';
import type { ColumnDef } from '@tanstack/react-table';
import { KeyRound, Plus, Search, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { ACCOUNT_ROLES, type UserView } from '@ocs/shared';
import { DeleteUserDialog, isAccountRole, PasswordDialog, ROLE_NOTES, ROLE_STYLE, RoleBadge, roleLabel, UserDialog, useUsers } from '@/components/app/user-dialogs';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import { Alert, Badge, Card, Input, PageHeader } from '@/components/ui/primitives';
import { can, getSession } from '@/lib/auth';
import { cn, fmtDateTime, plural, timeAgo } from '@/lib/utils';

export const Route = createFileRoute('/_app/users')({ component: UsersPage });

/** Two letters for the avatar: the name's first and last initials, else the email's first two letters. */
function initials(u: UserView) {
  const words = (u.name ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return u.email.slice(0, 2).toUpperCase();
  const first = words[0]!.charAt(0);
  const last = words.length > 1 ? words[words.length - 1]!.charAt(0) : '';
  return (first + last).toUpperCase();
}

/**
 * Sign-in accounts (Admin only): what each role opens with how many active accounts have it, a search box, and the
 * accounts. Click a row to edit it; Password and Delete are on each row.
 */
function UsersPage() {
  /** undefined: closed; null: a new account. */
  const [editing, setEditing] = useState<UserView | null>();
  /** undefined: closed. */
  const [passwordFor, setPasswordFor] = useState<string>();
  /** undefined: closed. */
  const [deleting, setDeleting] = useState<UserView>();
  const [query, setQuery] = useState('');
  const users = useUsers();
  const writable = can('users:write');
  const myId = getSession()?.user.id;

  const all = users.data ?? [];
  const q = query.trim().toLowerCase();
  const shown = q ? all.filter((u) => u.email.toLowerCase().includes(q) || (u.name ?? '').toLowerCase().includes(q)) : all;
  const older = all.filter((u) => !u.roles.some(isAccountRole)).length;

  const actionsCol: ColumnDef<UserView> = {
    id: 'actions',
    header: '',
    cell: ({ row }) => (
      <span className="flex items-center justify-end gap-1">
        <Button
          size="sm"
          variant="ghost"
          title="Set a new password for this user"
          onClick={(e) => {
            e.stopPropagation(); // the row click opens Edit
            setPasswordFor(row.original.id);
          }}
        >
          <KeyRound /> Password
        </Button>
        <Button
          size="sm"
          variant="ghost"
          className="text-destructive hover:bg-red-50 hover:text-destructive"
          disabled={row.original.id === myId}
          title={row.original.id === myId ? "You can't delete your own account" : 'Delete this user'}
          onClick={(e) => {
            e.stopPropagation();
            setDeleting(row.original);
          }}
        >
          <Trash2 /> Delete
        </Button>
      </span>
    ),
  };
  const cols: ColumnDef<UserView>[] = [
    {
      header: 'User',
      id: 'user',
      accessorFn: (u) => (u.name ?? u.email).toLowerCase(),
      cell: ({ row }) => {
        const u = row.original;
        return (
          <span className="flex items-center gap-2.5 py-1">
            <span className={cn('grid size-8 shrink-0 place-items-center rounded-full text-[11px] font-semibold', u.isActive ? 'bg-brand/10 text-brand' : 'bg-muted text-muted-foreground')}>{initials(u)}</span>
            <span className="min-w-0">
              <span className="flex items-center gap-1.5 text-[13px] font-medium">
                {u.name ?? u.email}
                {u.id === myId && <Badge tone="outline">You</Badge>}
              </span>
              <span className="block truncate text-xs text-muted-foreground">{u.name ? u.email : 'No name yet'}</span>
            </span>
          </span>
        );
      },
    },
    {
      header: 'Role',
      id: 'roles',
      accessorFn: (u) => u.roles.map(roleLabel).join(', '),
      cell: ({ row }) => (
        <span className="flex flex-wrap items-center gap-1">
          {row.original.roles.length === 0 ? <span className="text-muted-foreground">—</span> : row.original.roles.map((r) => <RoleBadge key={r} role={r} />)}
        </span>
      ),
    },
    {
      header: 'Status',
      accessorKey: 'isActive',
      cell: ({ getValue }) => (
        <span className="inline-flex items-center gap-1.5">
          <span className={cn('size-2 rounded-full', getValue<boolean>() ? 'bg-success' : 'bg-muted-foreground/40')} />
          {getValue<boolean>() ? 'Active' : 'Disabled'}
        </span>
      ),
    },
    {
      header: 'Last sign-in',
      accessorKey: 'lastLoginAt',
      cell: ({ getValue }) => {
        const at = getValue<string | null>();
        return at ? (
          <time dateTime={at} title={fmtDateTime(at)}>
            {timeAgo(at)}
          </time>
        ) : (
          <span className="text-muted-foreground">Never</span>
        );
      },
    },
    ...(writable ? [actionsCol] : []),
  ];

  return (
    <>
      <PageHeader
        title="Users"
        description="Who can sign in, and what they can open. Click a user to change their name, role or access (role changes apply the next time they sign in). The name is shown after they sign in."
        actions={
          writable && (
            <Button onClick={() => setEditing(null)}>
              <Plus /> New user
            </Button>
          )
        }
      />

      {/* The three roles an account can have, what each opens, and how many active accounts have it. */}
      <div className="mb-4 grid gap-3 md:grid-cols-3">
        {ACCOUNT_ROLES.map((r) => {
          const s = ROLE_STYLE[r];
          const n = all.filter((u) => u.isActive && u.roles.includes(r)).length;
          return (
            <Card key={r} className="flex items-start gap-3 p-3.5 shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
              <span className={cn('grid size-9 shrink-0 place-items-center rounded-lg border', s.className)}>
                <s.icon className="size-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-baseline justify-between gap-x-2">
                  <span className="text-[13.5px] font-semibold">{roleLabel(r)}</span>
                  <span className="text-xs text-muted-foreground">{users.isLoading ? '…' : plural(n, 'active account')}</span>
                </span>
                <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">Opens: {ROLE_NOTES[r]}</span>
              </span>
            </Card>
          );
        })}
      </div>

      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="relative w-full max-w-xs">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by name or email" aria-label="Search users" className="pl-8" />
        </div>
        <span className="text-xs text-muted-foreground">
          {q ? `${shown.length} of ${plural(all.length, 'user')}` : plural(all.length, 'user')}
          {older > 0 && ` · ${older} with a role no longer offered (open one to give it a role)`}
        </span>
      </div>
      <DataTable
        columns={cols}
        data={shown}
        loading={users.isLoading}
        empty={q ? 'No user matches your search.' : 'No users yet.'}
        onRowClick={writable ? (u) => setEditing(u) : undefined}
      />
      {users.error && <Alert className="mt-3">{users.error.message}</Alert>}

      <UserDialog user={editing} onClose={() => setEditing(undefined)} />
      <PasswordDialog userId={passwordFor} onClose={() => setPasswordFor(undefined)} />
      <DeleteUserDialog user={deleting} onClose={() => setDeleting(undefined)} />
    </>
  );
}
