/**
 * The Admin dashboard: a welcome banner with the two everyday actions (create a user, change a password),
 * the system at a glance, every edit page, and the latest changes. Each part says what it's for.
 */
import { Link } from '@tanstack/react-router';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  Banknote,
  Building2,
  Calculator,
  ChevronRight,
  History,
  KeyRound,
  ListChecks,
  Package,
  Percent,
  Settings,
  Sparkle,
  TriangleAlert,
  Upload,
  UserCog,
  UserPlus,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { useState } from 'react';
import { commissionTeam, formatPHP, isPayeeScoped, type AdminActivityView, type AdminOverviewView } from '@ocs/shared';
import { StatTile } from '@/components/app/stat-tile';
import { PasswordDialog, UserDialog, useUsers } from '@/components/app/user-dialogs';
import { Button } from '@/components/ui/button';
import { Alert, Card, Select } from '@/components/ui/primitives';
import { api } from '@/lib/api';
import { getSession } from '@/lib/auth';
import { fmtDateTime, monthLabel, plural, recentMonths, timeAgo } from '@/lib/utils';

/** Every page where Admin changes what the system uses, in plain words. Icons match the side menu. */
const FEATURES: { to: string; label: string; text: string; icon: LucideIcon }[] = [
  { to: '/users', label: 'Users', text: 'Sign-in accounts, roles and access', icon: UserCog },
  { to: '/people', label: 'People', text: 'Sales and RSR team members, and who they report to', icon: Users },
  { to: '/customers', label: 'Customers', text: 'ERIC6 customers, channel and account type', icon: Building2 },
  { to: '/products', label: 'Products', text: 'ERIC6 products, liters per unit and category', icon: Package },
  { to: '/rates', label: 'Rates & Pricelists', text: 'Commission rates and list prices (SRP)', icon: Percent },
  { to: '/settings', label: 'Settings', text: 'Engine rules, and how import files are read', icon: Settings },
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
/** Icon for an audit action, by the part before the dot ('user.create' → user). */
const ACTIVITY_ICONS: Record<string, LucideIcon> = {
  run: Calculator,
  import: Upload,
  exception: TriangleAlert,
  customer: Building2,
  person: Users,
  product: Package,
  rateTable: Percent,
  pricelist: Percent,
  setting: Settings,
  importMapping: Settings,
  user: UserCog,
};

export function AdminDashboard() {
  const [creating, setCreating] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
  const [month, setMonth] = useState<string>();
  const overview = useQuery({
    queryKey: ['admin-overview', month ?? 'latest'],
    queryFn: () => api<AdminOverviewView>(`/admin/overview${month ? `?month=${month}` : ''}`),
    placeholderData: keepPreviousData,
  });
  const v = overview.data;
  const months = v ? [...new Set([v.month, ...recentMonths(12)])].sort().reverse() : [];

  return (
    <div className="mx-auto flex max-w-[1400px] flex-col gap-6">
      <Welcome onCreateUser={() => setCreating(true)} onChangePassword={() => setChangingPassword(true)} />

      <section>
        <SectionTitle title="At a glance" text="Commission is for the month you pick; the other numbers are as of now. Click a number to open its page.">
          {v && (
            <div className="flex items-center gap-2">
              <label htmlFor="admin-month" className="text-xs text-muted-foreground">
                Month
              </label>
              <Select id="admin-month" value={v.month} onChange={(e) => setMonth(e.target.value)} className="w-40 bg-card">
                {months.map((m) => (
                  <option key={m} value={m}>
                    {monthLabel(m)}
                  </option>
                ))}
              </Select>
            </div>
          )}
        </SectionTitle>
        {overview.error ? <Alert>{overview.error.message}</Alert> : <AtAGlance view={v} />}
      </section>

      <div className="grid gap-6 xl:grid-cols-[3fr_2fr]">
        <section>
          <SectionTitle title="Edit features" text="Change the data and rules the system uses. Each one opens its own page." />
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-2">
            {FEATURES.map((f) => (
              <Link key={f.to} to={f.to} className="group flex items-start gap-3 rounded-lg border border-border bg-card p-3.5 shadow-[0_1px_2px_rgba(16,24,40,0.04)] transition hover:border-brand/30 hover:shadow-md">
                <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-brand/8 text-brand">
                  <f.icon className="size-[18px]" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-2">
                    <span className="text-[13.5px] font-semibold">{f.label}</span>
                    <ChevronRight className="size-4 text-muted-foreground transition group-hover:translate-x-0.5 group-hover:text-brand" />
                  </span>
                  <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">{f.text}</span>
                </span>
              </Link>
            ))}
          </div>
        </section>

        <section>
          <SectionTitle title="Recent activity" text="The latest changes people made, newest first." />
          <Card className="px-4 py-1 shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
            {!v && <p className="py-3 text-[13px] text-muted-foreground">Loading…</p>}
            {v && v.activity.length === 0 && <p className="py-3 text-[13px] text-muted-foreground">No activity yet.</p>}
            <ul className="divide-y divide-border">
              {v?.activity.slice(0, 5).map((a, i) => {
                const Icon = ACTIVITY_ICONS[a.action.split('.')[0] ?? ''] ?? History;
                return (
                  <li key={`${a.at}-${i}`} className="flex items-center gap-3 py-2.5">
                    <span className="grid size-8 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground">
                      <Icon className="size-3.5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13px] font-medium">{activityLabel(a)}</div>
                      <div className="truncate text-xs text-muted-foreground">by {a.userEmail ?? 'the system'}</div>
                    </div>
                    <time dateTime={a.at} title={fmtDateTime(a.at)} className="shrink-0 text-xs text-muted-foreground">
                      {timeAgo(a.at)}
                    </time>
                  </li>
                );
              })}
            </ul>
          </Card>
        </section>
      </div>

      <UserDialog user={creating ? null : undefined} onClose={() => setCreating(false)} />
      <PasswordDialog userId={changingPassword ? null : undefined} onClose={() => setChangingPassword(false)} />
    </div>
  );
}

function greeting(hour = new Date().getHours()) {
  return hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
}

/** The brand banner: who's signed in, today's date, what Admin does here, and the two everyday actions. */
function Welcome({ onCreateUser, onChangePassword }: { onCreateUser: () => void; onChangePassword: () => void }) {
  const display = getSession()?.user.displayName ?? '';
  // Staff accounts are often named by their email: 'admin@ocs.local' greets as 'Admin'.
  const first = display.includes('@') ? display.split('@')[0]! : (display.split(' ')[0] ?? '');
  const name = first.charAt(0).toUpperCase() + first.slice(1);
  const today = new Date().toLocaleDateString('en-PH', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });

  return (
    <section className="relative overflow-hidden rounded-xl bg-linear-to-br from-brand to-brand-deep px-6 py-6 text-white sm:px-8">
      {/* The droplet from the app icon, as a faint watermark. */}
      <svg aria-hidden viewBox="0 0 200 260" className="pointer-events-none absolute -right-6 -top-20 hidden h-[300px] opacity-[0.08] sm:block">
        <path d="M100 4C70 50 10 110 10 165a90 90 0 0 0 180 0C190 110 130 50 100 4Z" fill="none" stroke="white" strokeWidth="2" />
        <path d="M100 40C76 78 34 124 34 168a66 66 0 0 0 132 0c0-44-42-90-66-128Z" fill="none" stroke="white" strokeWidth="1" />
      </svg>
      <div className="relative flex flex-wrap items-center justify-between gap-5">
        <div className="max-w-2xl">
          <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-white/60">
            <Sparkle className="size-3.5 fill-gold text-gold" /> Admin dashboard
          </div>
          <h1 className="text-[24px] font-semibold tracking-tight">
            {greeting()}
            {name && `, ${name}`}
          </h1>
          <p className="mt-1 text-[13.5px] leading-relaxed text-white/70">{today}. Create sign-in accounts, change passwords, and keep the data and rules the system uses up to date.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={onCreateUser} className="h-9 bg-gold px-4 text-foreground hover:bg-gold/90">
            <UserPlus /> Create a user
          </Button>
          <Button onClick={onChangePassword} className="h-9 bg-white/10 px-4 text-white ring-1 ring-white/25 hover:bg-white/20">
            <KeyRound /> Change a password
          </Button>
        </div>
      </div>
    </section>
  );
}

function SectionTitle({ title, text, children }: { title: string; text: string; children?: React.ReactNode }) {
  return (
    <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
      <div>
        <h2 className="text-[15px] font-semibold tracking-tight">{title}</h2>
        <p className="text-[13px] text-muted-foreground">{text}</p>
      </div>
      {children}
    </div>
  );
}

/** Four numbers, each opening its page. Runs and exceptions carry a status (icon and word) when they need someone. */
function AtAGlance({ view: v }: { view: AdminOverviewView | undefined }) {
  const users = useUsers();
  const tile = 'block rounded-lg transition hover:-translate-y-px hover:shadow-md';

  if (!v) {
    return (
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Card key={i} className="h-[132px] animate-pulse bg-muted/60" />
        ))}
      </div>
    );
  }

  const c = v.commission;
  const n = v.runs.counts;
  const waiting = (['QUEUED', 'COMPUTING', 'FAILED', 'DRAFT', 'SUBMITTED', 'APPROVED'] as const).reduce((sum, s) => sum + (n[s] ?? 0), 0);
  const calculating = (n.QUEUED ?? 0) + (n.COMPUTING ?? 0);
  const waitingSub = [n.DRAFT && `${n.DRAFT} to submit`, n.SUBMITTED && `${n.SUBMITTED} to approve`, n.APPROVED && `${n.APPROVED} to lock`, n.FAILED && `${n.FAILED} failed`, calculating && `${calculating} calculating`]
    .filter(Boolean)
    .join(' · ');
  const active = (users.data ?? []).filter((u) => u.isActive);
  const team = active.filter((u) => commissionTeam(u.roles) !== null && isPayeeScoped(u.roles)).length;
  const disabled = (users.data?.length ?? 0) - active.length;

  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <Link to="/runs" className={tile}>
        <StatTile icon={Banknote} label="Approved commission" value={formatPHP(c.approved)} sub={`${monthLabel(v.month)} · ${plural(c.approvedRuns, 'run')} approved or locked`} />
      </Link>
      <Link to="/runs" className={tile}>
        <StatTile
          icon={ListChecks}
          label="Runs needing action"
          value={String(waiting)}
          status={waiting === 0 ? { tone: 'good', label: 'All locked' } : { tone: 'warning', label: 'Waiting' }}
          sub={waiting === 0 ? 'Nothing to submit, approve or lock' : waitingSub}
        />
      </Link>
      <Link to="/exceptions" className={tile}>
        <StatTile
          icon={TriangleAlert}
          label="Open exceptions"
          value={String(v.exceptions.open)}
          status={v.exceptions.open === 0 ? { tone: 'good', label: 'All clear' } : { tone: 'critical', label: 'Needs fixing' }}
          sub={v.exceptions.open === 0 ? 'No lines are held' : 'Those lines are held at ₱0 until fixed'}
        />
      </Link>
      <Link to="/users" className={tile}>
        <StatTile
          icon={UserCog}
          label="Active accounts"
          value={users.isLoading ? '…' : String(active.length)}
          sub={`${team} Sales and RSR team · ${active.length - team} staff${disabled > 0 ? ` · ${disabled} disabled` : ''}`}
        />
      </Link>
    </div>
  );
}
