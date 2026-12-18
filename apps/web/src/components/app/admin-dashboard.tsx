/**
 * The Admin dashboard: a welcome banner with the two everyday actions (create a user, change a password),
 * the system at a glance, the Admin pages in one row, then the latest uploads beside the latest changes. Each part says what it's for.
 * Commission (runs, exceptions, commission totals) is hidden for now; GET /admin/overview still returns it.
 */
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import {
  Building2,
  Calculator,
  ChevronRight,
  History,
  KeyRound,
  Package,
  Percent,
  Settings,
  Sparkle,
  Tags,
  TriangleAlert,
  Upload,
  UserCog,
  UserPlus,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { useState } from 'react';
import { ACCOUNT_ROLES, type AdminActivityView, type AdminOverviewView, type ImportBatchView, type RoleCode } from '@ocs/shared';
import { LatestImportsCard } from '@/components/app/latest-imports';
import { StatTile } from '@/components/app/stat-tile';
import { PasswordDialog, UserDialog, useUsers } from '@/components/app/user-dialogs';
import { Button } from '@/components/ui/button';
import { Alert, Card } from '@/components/ui/primitives';
import { api } from '@/lib/api';
import { getSession } from '@/lib/auth';
import { fmtDateTime, plural, timeAgo } from '@/lib/utils';

/** Every page where Admin changes what the system uses, in plain words. Icons match the side menu. */
const FEATURES: { to: string; label: string; text: string; icon: LucideIcon }[] = [
  { to: '/users', label: 'Users', text: 'Sign-in accounts, roles and access', icon: UserCog },
  { to: '/imports', label: 'Deposit report', text: 'Upload the ERIC6 deposit collection report and get the monthly sheet', icon: Upload },
  { to: '/price-lists', label: 'Price Lists', text: 'Import ERIC6 price lists, and search or correct saved prices', icon: Tags },
  { to: '/settings', label: 'Settings', text: 'AGENT / TYPE list, and how price list files are read', icon: Settings },
];

const TRANSITION_LABELS: Record<string, string> = { LOCKED: 'Finalized (locked) a run' };
const ACTION_LABELS: Record<string, string> = {
  'run.create': 'Created a run',
  'run.recompute': 'Recalculated a run',
  'import.commit': 'Committed an import',
  'import.discard': 'Discarded an import',
  'import.delete': 'Deleted an import',
  'report.adjust': 'Adjusted a report line',
  'reportAgents.set': 'Changed the AGENT / TYPE list',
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
  'user.delete': 'Deleted a sign-in account',
};
const activityLabel = (a: AdminActivityView) => (a.action === 'run.transition' ? (TRANSITION_LABELS[a.toStatus ?? ''] ?? 'Changed a run') : (ACTION_LABELS[a.action] ?? a.action));
/** Icon for an audit action, by the part before the dot ('user.create' → user). */
const ACTIVITY_ICONS: Record<string, LucideIcon> = {
  run: Calculator,
  import: Upload,
  report: Upload,
  reportAgents: Settings,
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
  const overview = useQuery({ queryKey: ['admin-overview', 'latest'], queryFn: () => api<AdminOverviewView>('/admin/overview') });
  const v = overview.data;

  return (
    <div className="mx-auto flex max-w-[1400px] flex-col gap-6">
      <Welcome onCreateUser={() => setCreating(true)} onChangePassword={() => setChangingPassword(true)} />

      <section>
        <SectionTitle title="At a glance" text="As of now. Click a number to open its page." />
        {overview.error ? <Alert>{overview.error.message}</Alert> : <AtAGlance view={v} />}
      </section>

      <section>
        <SectionTitle title="Go to" text="The pages where Admin changes what the system uses. Each one opens its own page." />
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {FEATURES.map((f) => (
            <Link key={f.to} to={f.to} className="group flex items-start gap-3 rounded-lg border border-border bg-card p-4 shadow-[0_1px_2px_rgba(16,24,40,0.04)] transition hover:-translate-y-px hover:border-brand/30 hover:shadow-md">
              <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-brand/8 text-brand transition group-hover:bg-brand group-hover:text-white">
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

      <div className="grid items-start gap-6 xl:grid-cols-[3fr_2fr]">
        <section>
          <SectionTitle title="Latest uploads" text="ERIC6 files people uploaded, newest first, and the report month each one produced." />
          <LatestImportsCard title="Deposit reports and price lists" />
        </section>

        <section>
          <SectionTitle title="Recent activity" text="The latest changes people made, newest first." />
          <Card className="px-4 py-1 shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
            {!v && <p className="py-3 text-[13px] text-muted-foreground">Loading…</p>}
            {v && v.activity.length === 0 && <p className="py-3 text-[13px] text-muted-foreground">No activity yet.</p>}
            <ul className="divide-y divide-border">
              {v?.activity.slice(0, 6).map((a, i) => {
                const Icon = ACTIVITY_ICONS[a.action.split('.')[0] ?? ''] ?? History;
                return (
                  <li key={`${a.at}-${i}`} className="flex items-center gap-3 py-2.5">
                    <span className="grid size-8 shrink-0 place-items-center rounded-full bg-brand/8 text-brand">
                      <Icon className="size-3.5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13px] font-medium">
                        {activityLabel(a)}
                        {a.subject && <span className="font-normal text-muted-foreground">: {a.subject}</span>}
                      </div>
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
  const deposits = useQuery({ queryKey: ['imports', 'COLLECTIONS'], queryFn: () => api<ImportBatchView[]>('/imports?type=COLLECTIONS') });
  const priceLists = useQuery({ queryKey: ['imports', 'PRICELIST'], queryFn: () => api<ImportBatchView[]>('/imports?type=PRICELIST') });
  const tile = 'block rounded-lg transition hover:-translate-y-px hover:shadow-md';

  if (!v) {
    return (
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <Card key={i} className="h-[132px] animate-pulse bg-muted/60" />
        ))}
      </div>
    );
  }

  const active = (users.data ?? []).filter((u) => u.isActive);
  const withRole = (r: RoleCode) => active.filter((u) => u.roles.includes(r)).length;
  const other = active.filter((u) => !u.roles.some((r) => (ACCOUNT_ROLES as readonly RoleCode[]).includes(r))).length;
  const disabled = (users.data?.length ?? 0) - active.length;
  const reports = (deposits.data ?? []).filter((b) => b.reportStats);
  const failed = (deposits.data ?? []).filter((b) => b.status === 'FAILED').length;
  const committed = (priceLists.data ?? []).filter((b) => b.status === 'COMMITTED').length;
  const waitingPl = (priceLists.data ?? []).filter((b) => b.status === 'VALIDATED').length;

  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      <Link to="/imports" className={tile}>
        <StatTile
          icon={Upload}
          label="Deposit collection uploads"
          value={deposits.isLoading ? '…' : String(reports.length)}
          status={failed === 0 ? undefined : { tone: 'warning', label: `${failed} failed` }}
          sub={reports.length ? `Latest: ${reports[0]!.fileName}` : 'Nothing uploaded yet'}
        />
      </Link>
      <Link to="/price-lists" className={tile}>
        <StatTile
          icon={Tags}
          label="Price list imports"
          value={priceLists.isLoading ? '…' : String(committed)}
          status={waitingPl === 0 ? undefined : { tone: 'warning', label: `${waitingPl} to commit` }}
          sub={`${plural(committed, 'import')} saved${waitingPl ? ` · ${waitingPl} waiting for review` : ''}`}
        />
      </Link>
      <Link to="/users" className={tile}>
        <StatTile
          icon={UserCog}
          label="Active accounts"
          value={users.isLoading ? '…' : String(active.length)}
          sub={`${withRole('ADMIN')} Admin · ${withRole('FINANCE')} Finance · ${withRole('SSD')} Sales Support${other > 0 ? ` · ${other} older` : ''}${disabled > 0 ? ` · ${disabled} disabled` : ''}`}
        />
      </Link>
    </div>
  );
}
