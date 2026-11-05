/** The Admin dashboard: create users, change passwords, open every edit screen, and see the whole system at a glance. */
import { Link } from '@tanstack/react-router';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { KeyRound, Pencil, Plus, UserPlus, Wrench, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { commissionTeam, formatPHP, isPayeeScoped, type AdminActivityView, type AdminOverviewView, type RunStatus, type UserView } from '@ocs/shared';
import { Peso, StatusBadge } from '@/components/app/format';
import { StatTile } from '@/components/app/stat-tile';
import { PasswordDialog, UserDialog, useUsers } from '@/components/app/user-dialogs';
import { Button } from '@/components/ui/button';
import { Alert, Badge, Card, CardHeader, CardTitle, PageHeader, Select } from '@/components/ui/primitives';
import { api } from '@/lib/api';
import { fmtDateTime, fmtRange, monthLabel, plural, recentMonths, runTypeLabel } from '@/lib/utils';

/** Every screen where Admin adds or changes what the system uses, in plain words. */
const EDIT_AREAS: { to: string; label: string; text: string }[] = [
  { to: '/users', label: 'Users', text: 'Sign-in accounts: roles, linked person, and who can sign in' },
  { to: '/people', label: 'People', text: 'Sales and RSR team members, who they report to, start and end dates' },
  { to: '/customers', label: 'Customers', text: 'ERIC6 customers, their channel and account type' },
  { to: '/products', label: 'Products', text: 'ERIC6 products, liters per unit and category' },
  { to: '/rates', label: 'Rates & Pricelists', text: 'Commission rates and list prices (SRP), each from an effective date' },
  { to: '/settings', label: 'Settings', text: 'Engine rules, and how the columns of import files are read' },
];

/** Who acts next on a run that isn't locked yet (docs/user-workflow.md). */
const NEXT_STEP: Partial<Record<RunStatus, string>> = {
  QUEUED: 'Calculating…',
  COMPUTING: 'Calculating…',
  FAILED: 'Finance: fix the problem and recompute',
  DRAFT: 'Finance: review and submit',
  SUBMITTED: 'SSD or VP: approve or return',
  APPROVED: 'Finance: lock',
};

/** Exception codes in plain words (docs/commission-rules.md, section 6). */
const EXCEPTION_LABELS: Record<string, string> = {
  UNDEFINED_RATE: 'No rate is set for the channel, pricing type and term',
  MISSING_PRICELIST_PRICE: 'No list price (SRP) for the product on the invoice date',
  UNKNOWN_CHANNEL: "The sales channel isn't EU, DL, DR, TB or RM",
  UNMAPPED_STATED_TERM: "The stated term isn't mapped to a term bucket",
  MISSING_PAYEE: 'No Account Specialist on the line',
  NEGATIVE_QTY: 'Return or credit memo (negative quantity)',
  OVERLAPPING_EFFECTIVE_RATES: 'Two rate versions cover the same date',
  INVALID_INVOICE_TOTAL: 'The invoice total is zero, or its lines disagree',
  ALREADY_PAID: 'Already paid in another run',
  NOT_IMPLEMENTED: 'The rule is not built yet',
};

const TRANSITION_LABELS: Record<string, string> = { SUBMITTED: 'Submitted a run', APPROVED: 'Approved a run', LOCKED: 'Locked a run', DRAFT: 'Returned a run to draft' };
const ACTION_LABELS: Record<string, string> = {
  'run.create': 'Created a run',
  'run.recompute': 'Recalculated a run',
  'import.commit': 'Committed an import',
  'import.discard': 'Discarded an import',
  'exception.resolve': 'Resolved an exception',
  'customer.create': 'Added a customer',
  'customer.update': 'Updated a customer',
  'person.create': 'Added a person',
  'person.update': 'Updated a person',
  'product.create': 'Added a product',
  'product.update': 'Updated a product',
  'rateTable.create': 'Added a rate table',
  'rateTable.newVersion': 'Added a rate table version',
  'rateTable.update': 'Updated a rate table',
  'pricelist.create': 'Added a pricelist',
  'pricelist.newVersion': 'Added a pricelist version',
  'pricelist.update': 'Updated a pricelist',
  'setting.set': 'Changed an engine setting',
  'importMapping.create': 'Added an import mapping',
  'importMapping.update': 'Updated an import mapping',
  'user.create': 'Added a sign-in account',
  'user.update': 'Updated a sign-in account',
  'user.password': 'Changed a password',
};
const activityLabel = (a: AdminActivityView) => (a.action === 'run.transition' ? (TRANSITION_LABELS[a.toStatus ?? ''] ?? 'Changed a run') : (ACTION_LABELS[a.action] ?? a.action));

export function AdminDashboard() {
  /** undefined: closed; null: a new account. */
  const [editing, setEditing] = useState<UserView | null>();
  /** undefined: closed; null: pick the account in the dialog. */
  const [passwordFor, setPasswordFor] = useState<string | null>();

  return (
    <>
      <PageHeader title="Admin dashboard" description="Create sign-in accounts, change passwords and edit what the system uses. The overview below covers the whole system." />

      <div className="mb-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <ActionCard icon={UserPlus} title="Create a user" text="Add a sign-in account and pick its roles. Sales and RSR team accounts are linked to their person, which decides whose commission they see.">
          <Button onClick={() => setEditing(null)}>
            <Plus /> New user
          </Button>
        </ActionCard>
        <ActionCard icon={KeyRound} title="Change a password" text="Set a new password for any account, including your own. It works the next time they sign in.">
          <Button variant="outline" onClick={() => setPasswordFor(null)}>
            <KeyRound /> Change password
          </Button>
        </ActionCard>
        <Card className="p-3 sm:col-span-2">
          <CardLabel icon={Wrench} title="Edit features" />
          <p className="mb-2 text-xs text-muted-foreground">Open a screen to add or change what the system uses.</p>
          <div className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
            {EDIT_AREAS.map((a) => (
              <Link key={a.to} to={a.to} className="rounded-md px-1.5 py-1 hover:bg-accent">
                <div className="text-[13px] font-medium text-primary">{a.label}</div>
                <div className="text-xs text-muted-foreground">{a.text}</div>
              </Link>
            ))}
          </div>
        </Card>
      </div>

      <Accounts onEdit={setEditing} onPassword={setPasswordFor} />
      <Overview />

      <UserDialog user={editing} onClose={() => setEditing(undefined)} />
      <PasswordDialog userId={passwordFor} onClose={() => setPasswordFor(undefined)} />
    </>
  );
}

function CardLabel({ icon: Icon, title }: { icon: LucideIcon; title: string }) {
  return (
    <div className="mb-1 flex items-center gap-2 text-[13px] font-semibold">
      <Icon className="size-4 text-primary" />
      {title}
    </div>
  );
}

function ActionCard({ icon, title, text, children }: { icon: LucideIcon; title: string; text: string; children: React.ReactNode }) {
  return (
    <Card className="flex flex-col p-3">
      <CardLabel icon={icon} title={title} />
      <p className="text-xs text-muted-foreground">{text}</p>
      <div className="mt-auto pt-3">{children}</div>
    </Card>
  );
}

/** Every sign-in account, with Edit and Change password on each row. */
function Accounts({ onEdit, onPassword }: { onEdit: (u: UserView) => void; onPassword: (id: string) => void }) {
  const users = useUsers();
  const list = users.data ?? [];
  const active = list.filter((u) => u.isActive);
  const team = active.filter((u) => commissionTeam(u.roles) !== null && isPayeeScoped(u.roles)).length;
  const disabled = list.length - active.length;

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Sign-in accounts</CardTitle>
          <p className="text-xs text-muted-foreground">Everyone who can sign in. Edit changes their roles, linked person, or whether they can sign in.</p>
        </div>
        <span className="text-right text-xs text-muted-foreground">
          {plural(active.length, 'active account')} · {team} Sales and RSR team · {active.length - team} staff
          {disabled > 0 && ` · ${disabled} disabled`}
        </span>
      </CardHeader>
      {users.error && <Alert className="m-3">{users.error.message}</Alert>}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[720px] text-[12.5px]">
          <thead className="bg-muted text-[11px] text-muted-foreground">
            <tr>
              <th className="px-3 py-1.5 text-left font-medium">Email</th>
              <th className="px-3 py-1.5 text-left font-medium">Role</th>
              <th className="px-3 py-1.5 text-left font-medium">Person</th>
              <th className="px-3 py-1.5 text-left font-medium">Last sign-in</th>
              <th className="px-3 py-1.5 text-right font-medium">Actions</th>
            </tr>
          </thead>
          <tbody>
            {users.isLoading && (
              <tr>
                <td colSpan={5} className="px-3 py-4 text-center text-muted-foreground">
                  Loading…
                </td>
              </tr>
            )}
            {list.map((u) => {
              const t = commissionTeam(u.roles);
              return (
                <tr key={u.id} className="border-t border-border">
                  <td className="px-3 py-1">
                    {u.email}
                    {!u.isActive && (
                      <Badge tone="outline" className="ml-2">
                        disabled
                      </Badge>
                    )}
                  </td>
                  <td className="px-3 py-1">
                    {u.roles.join(', ')}
                    {t && isPayeeScoped(u.roles) && <span className="text-muted-foreground"> · {t}</span>}
                  </td>
                  <td className="px-3 py-1 text-muted-foreground">{u.personCode ? `${u.personCode} · ${u.personName}` : '—'}</td>
                  <td className="px-3 py-1 text-muted-foreground">{u.lastLoginAt ? fmtDateTime(u.lastLoginAt) : 'never'}</td>
                  <td className="px-3 py-1">
                    <div className="flex justify-end gap-1">
                      <Button size="sm" variant="ghost" onClick={() => onEdit(u)}>
                        <Pencil /> Edit
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => onPassword(u.id)}>
                        <KeyRound /> Change password
                      </Button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

/** Commission, runs, exceptions and activity across the whole system, for the month picked. */
function Overview() {
  const [month, setMonth] = useState<string>();
  const view = useQuery({
    queryKey: ['admin-overview', month ?? 'latest'],
    queryFn: () => api<AdminOverviewView>(`/admin/overview${month ? `?month=${month}` : ''}`),
    placeholderData: keepPreviousData,
  });

  if (view.isLoading) return <div className="mt-5 text-muted-foreground">Loading…</div>;
  if (view.error) return <Alert className="mt-5">{view.error.message}</Alert>;
  const v = view.data;
  if (!v) return null;

  const c = v.commission;
  const n = v.runs.counts;
  const actionCount = (['QUEUED', 'COMPUTING', 'FAILED', 'DRAFT', 'SUBMITTED', 'APPROVED'] as const).reduce((sum, s) => sum + (n[s] ?? 0), 0);
  const calculating = (n.QUEUED ?? 0) + (n.COMPUTING ?? 0);
  const actionSub =
    [n.DRAFT && `${n.DRAFT} to submit`, n.SUBMITTED && `${n.SUBMITTED} to approve`, n.APPROVED && `${n.APPROVED} to lock`, n.FAILED && `${n.FAILED} failed`, calculating && `${calculating} calculating`]
      .filter(Boolean)
      .join(' · ') || 'every run is locked';
  const months = [...new Set([v.month, ...recentMonths(12)])].sort().reverse();

  return (
    <>
      <div className="mb-2 mt-5 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">Overview</h2>
          <p className="text-xs text-muted-foreground">Commission, runs and exceptions across the whole system. The month changes the commission figure.</p>
        </div>
        <div className="flex items-center gap-2">
          <label htmlFor="admin-month" className="text-xs text-muted-foreground">
            Month
          </label>
          <Select id="admin-month" value={v.month} onChange={(e) => setMonth(e.target.value)} className="w-40">
            {months.map((m) => (
              <option key={m} value={m}>
                {monthLabel(m)}
              </option>
            ))}
          </Select>
        </div>
      </div>

      <div className="mb-3 grid gap-3 sm:grid-cols-3">
        <StatTile
          label={`Commission approved · ${monthLabel(v.month, false)}`}
          value={formatPHP(c.approved)}
          tone="primary"
          sub={`${plural(c.approvedRuns, 'run')} approved or locked${c.inProgressRuns > 0 ? ` · ${formatPHP(c.inProgress)} still in draft or approval` : ''}`}
        />
        <StatTile label="Runs needing action" value={String(actionCount)} sub={actionSub} />
        <StatTile label="Open exceptions" value={String(v.exceptions.open)} tone={v.exceptions.open > 0 ? 'danger' : undefined} sub={v.exceptions.open > 0 ? 'lines held at ₱0 until fixed' : 'nothing is held'} />
      </div>

      <div className="grid gap-3 lg:grid-cols-[3fr_2fr]">
        <Card>
          <CardHeader>
            <CardTitle>Runs that need action</CardTitle>
            <Link to="/runs" className="text-xs text-primary hover:underline">
              All runs
            </Link>
          </CardHeader>
          <table className="w-full text-[12.5px]">
            <thead className="bg-muted text-[11px] text-muted-foreground">
              <tr>
                <th className="px-3 py-1.5 text-left font-medium">Run</th>
                <th className="px-3 py-1.5 text-left font-medium">Status</th>
                <th className="px-3 py-1.5 text-left font-medium">Next step</th>
                <th className="px-3 py-1.5 text-right font-medium">Total</th>
              </tr>
            </thead>
            <tbody>
              {v.runs.needingAction.map((r) => (
                <tr key={r.id} className="border-t border-border">
                  <td className="px-3 py-1.5">
                    <Link to="/runs/$runId" params={{ runId: r.id }} className="text-primary hover:underline">
                      {runTypeLabel(r.runType)} · {fmtRange(r.periodStart, r.periodEnd, true)}
                    </Link>
                  </td>
                  <td className="px-3 py-1.5">
                    <StatusBadge status={r.status} />
                  </td>
                  <td className="px-3 py-1.5 text-muted-foreground">{NEXT_STEP[r.status] ?? ''}</td>
                  <td className="px-3 py-1.5 text-right">
                    <Peso value={r.grandTotal} />
                  </td>
                </tr>
              ))}
              {v.runs.needingAction.length === 0 && (
                <tr>
                  <td colSpan={4} className="px-3 py-4 text-center text-muted-foreground">
                    Every run is locked. Nothing to do.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Open exceptions</CardTitle>
            <Link to="/exceptions" className="text-xs text-primary hover:underline">
              Exceptions
            </Link>
          </CardHeader>
          {v.exceptions.byCode.length === 0 && <p className="px-3 py-4 text-center text-[13px] text-muted-foreground">No open exceptions.</p>}
          {v.exceptions.byCode.map((e) => (
            <div key={e.code} className="flex items-start justify-between gap-3 border-b border-border px-3 py-2 last:border-0">
              <div className="min-w-0">
                <div className="font-mono text-[12px] text-destructive">{e.code}</div>
                <div className="text-xs text-muted-foreground">{EXCEPTION_LABELS[e.code] ?? ''}</div>
              </div>
              <span className="font-mono text-[13px] font-medium tabular-nums">{e.count}</span>
            </div>
          ))}
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Recent activity</CardTitle>
          </CardHeader>
          {v.activity.length === 0 && <p className="px-3 py-4 text-center text-[13px] text-muted-foreground">No activity yet.</p>}
          {v.activity.map((a, i) => (
            <div key={`${a.at}-${i}`} className="flex items-start justify-between gap-3 border-b border-border px-3 py-2 last:border-0">
              <div className="min-w-0">
                <div className="text-[13px] font-medium">
                  {a.entity === 'ComputeRun' && a.entityId ? (
                    <Link to="/runs/$runId" params={{ runId: a.entityId }} className="text-primary hover:underline">
                      {activityLabel(a)}
                    </Link>
                  ) : (
                    activityLabel(a)
                  )}
                </div>
                <div className="text-xs text-muted-foreground">by {a.userEmail ?? 'the system'}</div>
              </div>
              <span className="shrink-0 text-xs text-muted-foreground">{fmtDateTime(a.at)}</span>
            </div>
          ))}
        </Card>
      </div>
    </>
  );
}
