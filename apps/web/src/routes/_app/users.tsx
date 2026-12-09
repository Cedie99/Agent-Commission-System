import { createFileRoute } from '@tanstack/react-router';
import type { ColumnDef } from '@tanstack/react-table';
import { KeyRound, Plus } from 'lucide-react';
import { useState } from 'react';
import { commissionTeam, ROLE_LABELS, type UserView } from '@ocs/shared';
import { PasswordDialog, UserDialog, useUsers } from '@/components/app/user-dialogs';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import { Alert, Badge, PageHeader } from '@/components/ui/primitives';
import { can } from '@/lib/auth';
import { fmtDateTime } from '@/lib/utils';

export const Route = createFileRoute('/_app/users')({ component: UsersPage });

function UsersPage() {
  /** undefined: closed; null: a new account. */
  const [editing, setEditing] = useState<UserView | null>();
  /** undefined: closed. */
  const [passwordFor, setPasswordFor] = useState<string>();
  const users = useUsers();
  const writable = can('users:write');

  const passwordCol: ColumnDef<UserView> = {
    id: 'password',
    header: '',
    cell: ({ row }) => (
      <Button
        size="sm"
        variant="ghost"
        onClick={(e) => {
          e.stopPropagation(); // the row click opens Edit
          setPasswordFor(row.original.id);
        }}
      >
        <KeyRound /> Change password
      </Button>
    ),
  };
  const cols: ColumnDef<UserView>[] = [
    { header: 'Email', accessorKey: 'email' },
    { header: 'Name', id: 'name', accessorFn: (u) => u.name ?? '', cell: ({ getValue }) => getValue<string>() || <span className="text-muted-foreground">—</span> },
    {
      header: 'Role',
      id: 'roles',
      accessorFn: (u) => u.roles.join(','),
      cell: ({ row }) => {
        const team = commissionTeam(row.original.roles);
        return (
          <span className="flex flex-wrap items-center gap-1">
            {row.original.roles.map((r) => (
              <Badge key={r} tone="primary" title={ROLE_LABELS[r]}>
                {r}
              </Badge>
            ))}
            {team && <span className="text-xs text-muted-foreground">{team}</span>}
          </span>
        );
      },
    },
    { header: 'Person', id: 'person', accessorFn: (u) => (u.personCode ? `${u.personCode} · ${u.personName}` : '—') },
    { header: 'Last sign-in', accessorKey: 'lastLoginAt', cell: ({ getValue }) => (getValue<string | null>() ? fmtDateTime(getValue<string>()) : <span className="text-muted-foreground">never</span>) },
    { header: 'Status', accessorKey: 'isActive', cell: ({ getValue }) => (getValue<boolean>() ? <Badge tone="success">Active</Badge> : <Badge tone="outline">Disabled</Badge>) },
    ...(writable ? [passwordCol] : []),
  ];

  return (
    <>
      <PageHeader
        title="Users"
        description="Who can sign in and what they can do. Click a row to edit it. Role changes apply the next time the person signs in. The name is printed as Prepared by on the commission worksheet files the person downloads (an account without a name gets a blank line, not its email)."
        actions={
          writable && (
            <Button onClick={() => setEditing(null)}>
              <Plus /> New user
            </Button>
          )
        }
      />
      <DataTable columns={cols} data={users.data ?? []} loading={users.isLoading} onRowClick={writable ? (u) => setEditing(u) : undefined} />
      {users.error && <Alert className="mt-3">{users.error.message}</Alert>}

      <UserDialog user={editing} onClose={() => setEditing(undefined)} />
      <PasswordDialog userId={passwordFor} onClose={() => setPasswordFor(undefined)} />
    </>
  );
}
