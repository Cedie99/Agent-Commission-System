/** The Admin dashboard: one column of plain sections, each saying what it's for. Details live on their own pages. */
import { Link } from '@tanstack/react-router';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ArrowRight, CalendarDays, History, KeyRound, Plus, Users, Wrench, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { commissionTeam, formatPHP, isPayeeScoped, type AdminActivityView, type AdminOverviewView } from '@ocs/shared';
import { StatTile } from '@/components/app/stat-tile';
import { PasswordDialog, UserDialog, useUsers } from '@/components/app/user-dialogs';
import { Button } from '@/components/ui/button';
import { Alert, Card, PageHeader, Select } from '@/components/ui/primitives';
import { api } from '@/lib/api';
import { fmtDateTime, monthLabel, plural, recentMonths } from '@/lib/utils';

/** The pages where Admin changes what the system uses, in plain words. Users has its own section. */
const FEATURES: { to: string; label: string; text: string }[] = [
  { to: '/people', label: 'People', text: 'Sales and RSR team members, and who they report to' },
  { to: '/customers', label: 'Customers', text: 'ERIC6 customers, their channel and account type' },
  { to: '/products', label: 'Products', text: 'ERIC6 products, liters per unit and category' },
  { to: '/rates', label: 'Rates & Pricelists', text: 'Commission rates and list prices (SRP)' },
  { to: '/settings', label: 'Settings', text: 'Engine rules, and how import files are read' },
];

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
  const [creating, setCreating] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
  const users = useUsers();
  const active = (users.data ?? []).filter((u) => u.isActive);
  const team = active.filter((u) => commissionTeam(u.roles) !== null && isPayeeScoped(u.roles)).length;
  const disabled = (users.data?.length ?? 0) - active.length;

  return (
    <>
      <PageHeader title="Admin dashboard" description="What you can do as Admin, one section at a time." />
      <div className="flex flex-col gap-3">
        <Section
          icon={Users}
          title="Users"
          text="Create sign-in accounts and choose each person's roles. Sales and RSR team accounts are linked to their person, which decides whose commission they see."
          actions={
            <>
              <Button onClick={() => setCreating(true)}>
                <Plus /> Create a user
              </Button>
              <Button variant="outline" asChild>
                <Link to="/users">
                  See all users <ArrowRight />
                </Link>
              </Button>
            </>
          }
        >
          <p className="text-[13px]">
            {users.isLoading
              ? 'Loading…'
              : `${plural(active.length, 'active account')}: ${team} Sales and RSR team, ${active.length - team} staff${disabled > 0 ? `, ${disabled} disabled` : ''}. Edit any of them on the Users page.`}
          </p>
          {users.error && <Alert className="mt-2">{users.error.message}</Alert>}
        </Section>

        <Section
          icon={KeyRound}
          title="Passwords"
          text="Set a new password for any account, including your own. It works the next time they sign in, so give it to the person directly."
          actions={
            <Button variant="outline" onClick={() => setChangingPassword(true)}>
              <KeyRound /> Change a password
            </Button>
          }
        />

        <Section icon={Wrench} title="Edit features" text="Change the data and rules the system uses. Each one opens its own page.">
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
            {FEATURES.map((f) => (
              <Link key={f.to} to={f.to} className="rounded-md border border-border px-3 py-2 hover:bg-accent">
                <div className="text-[13px] font-medium text-primary">{f.label}</div>
                <div className="text-xs text-muted-foreground">{f.text}</div>
              </Link>
            ))}
          </div>
        </Section>

        <SystemSections />
      </div>

      <UserDialog user={creating ? null : undefined} onClose={() => setCreating(false)} />
      <PasswordDialog userId={changingPassword ? null : undefined} onClose={() => setChangingPassword(false)} />
    </>
  );
}

/** One dashboard section: icon, title and what it's for on the left, its buttons on the right, details below. */
function Section({ icon: Icon, title, text, actions, children }: { icon: LucideIcon; title: string; text: string; actions?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 max-w-3xl items-start gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-md bg-accent text-primary">
            <Icon className="size-5" />
          </span>
          <div>
            <h2 className="text-[15px] font-semibold">{title}</h2>
            <p className="text-[13px] text-muted-foreground">{text}</p>
          </div>
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children && <div className="mt-3 sm:pl-12">{children}</div>}
    </Card>
  );
}

/** This month's numbers and the latest changes across the whole system (GET /admin/overview). */
function SystemSections() {
  const [month, setMonth] = useState<string>();
  const view = useQuery({
    queryKey: ['admin-overview', month ?? 'latest'],
    queryFn: () => api<AdminOverviewView>(`/admin/overview${month ? `?month=${month}` : ''}`),
    placeholderData: keepPreviousData,
  });

  if (view.error) return <Alert>{view.error.message}</Alert>;
  const v = view.data;
  if (!v) return <Card className="p-4 text-[13px] text-muted-foreground">Loading this month…</Card>;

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
      <Section
        icon={CalendarDays}
        title="This month"
        text="Commission and work across the whole system. Click a number to open its page."
        actions={
          <>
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
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-3">
          <Link to="/runs" className="rounded-lg hover:ring-1 hover:ring-ring">
            <StatTile label="Approved commission" value={formatPHP(c.approved)} tone="primary" sub={`${monthLabel(v.month)} · ${plural(c.approvedRuns, 'run')} approved or locked`} />
          </Link>
          <Link to="/runs" className="rounded-lg hover:ring-1 hover:ring-ring">
            <StatTile label="Runs needing action" value={String(actionCount)} sub={actionSub} />
          </Link>
          <Link to="/exceptions" className="rounded-lg hover:ring-1 hover:ring-ring">
            <StatTile label="Open exceptions" value={String(v.exceptions.open)} tone={v.exceptions.open > 0 ? 'danger' : undefined} sub={v.exceptions.open > 0 ? 'lines held at ₱0 until fixed' : 'nothing is held'} />
          </Link>
        </div>
      </Section>

      <Section icon={History} title="Recent activity" text="The latest changes people made, newest first.">
        {v.activity.length === 0 ? (
          <p className="text-[13px] text-muted-foreground">No activity yet.</p>
        ) : (
          <ul className="divide-y divide-border">
            {v.activity.slice(0, 5).map((a, i) => (
              <li key={`${a.at}-${i}`} className="flex items-baseline justify-between gap-3 py-1.5 text-[13px]">
                <span className="min-w-0">
                  {activityLabel(a)} <span className="text-muted-foreground">by {a.userEmail ?? 'the system'}</span>
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">{fmtDateTime(a.at)}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}
