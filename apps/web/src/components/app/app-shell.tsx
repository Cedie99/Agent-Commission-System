import { Link, useNavigate, useRouterState } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Banknote, Building2, Link2, Calculator, ChevronRight, ClipboardList, FileUp, Handshake, LayoutDashboard, LogOut, Scale, Settings, Tags, Upload, UserCog, Users, Wallet, type LucideIcon } from 'lucide-react';
import { commissionTeam, type Permission } from '@ocs/shared';
import { can, getSession, isAgentView, setSession } from '@/lib/auth';
import { cn } from '@/lib/utils';

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  perm: Permission;
  /** Small note after the label: the workflow step(s) the page is for, e.g. '6–9'. */
  tag?: string;
  /** An optional step: shown a little dimmer. */
  optional?: boolean;
}

interface NavSection {
  section: string;
  /** The workflow stage number shown before the heading (the plan's Parts 1–3). */
  stage?: number;
  /** One line under the heading: when this stage is done. */
  hint?: string;
  items: NavItem[];
  /** Steps of this stage that aren't built yet: listed, not linked. */
  upcoming?: string[];
}

/** Sales and RSR team members only see their own commission. */
const AGENT_NAV: NavSection[] = [
  {
    section: 'My commission',
    items: [{ to: '/', label: 'Dashboard', icon: LayoutDashboard, perm: 'dashboard:read' }],
  },
];

/**
 * The menu follows the commission workflow (the "Commission workflow" plan): set up once, then every month upload the
 * deposit report and work through the commission worksheet, then pay out. Each item shows its step number.
 */
const NAV: NavSection[] = [
  { section: 'Overview', items: [{ to: '/', label: 'Dashboard', icon: LayoutDashboard, perm: 'dashboard:read' }] },
  {
    section: 'Set up',
    stage: 1,
    hint: 'Once, then when lists change',
    items: [
      { to: '/master-data', label: 'Master data import', icon: FileUp, perm: 'masterdata:read', tag: '1–2' },
      { to: '/people', label: 'People', icon: Users, perm: 'people:read', tag: '3', optional: true },
      { to: '/customers', label: 'Customers', icon: Building2, perm: 'masterdata:read', tag: '4' },
      { to: '/price-lists', label: 'Price lists (ERIC6)', icon: Tags, perm: 'pricelists:read', tag: '4' },
      { to: '/similar-items', label: 'Similar items (SRP)', icon: Link2, perm: 'pricelists:read', tag: '4' },
      { to: '/commission-rules', label: 'Commission rules', icon: Scale, perm: 'masterdata:read', tag: '4' },
      { to: '/tp-sc', label: 'TP & SC', icon: Handshake, perm: 'masterdata:read', tag: '4' },
    ],
  },
  {
    section: 'Every month',
    stage: 2,
    hint: 'Upload, then compute',
    items: [
      { to: '/imports', label: 'Deposit report', icon: Upload, perm: 'imports:read', tag: '5' },
      { to: '/sales-orders', label: 'Sales orders (SO dates)', icon: ClipboardList, perm: 'imports:read', tag: '5' },
      { to: '/commission', label: 'Commission worksheet', icon: Calculator, perm: 'commission:read', tag: '6–9' },
    ],
  },
  {
    section: 'Pay out',
    stage: 3,
    hint: 'Lock agents, then pay',
    items: [{ to: '/payouts', label: 'Payouts', icon: Banknote, perm: 'commission:read', tag: '10' }],
    upcoming: ['Statements', 'Payments'],
  },
  {
    section: 'Reference',
    items: [{ to: '/pricelists', label: 'Channel pricelists (old)', icon: Wallet, perm: 'pricelists:read' }],
  },
  {
    section: 'Admin',
    items: [
      { to: '/users', label: 'Users', icon: UserCog, perm: 'users:read' },
      { to: '/settings', label: 'Settings', icon: Settings, perm: 'settings:read' },
    ],
  },
];

/**
 * Commission pages, hidden from the menu for now: the import became Finance's deposit collection report,
 * which doesn't carry the channel / product / payee data commission needs. Their code is kept for when
 * commission is rebuilt on top of the report; listed here only so their URLs keep their permission guard.
 */
const HIDDEN: NavItem[] = [
  { to: '/rates', label: 'Rates & Pricelists', icon: Settings, perm: 'rates:read' },
  { to: '/runs', label: 'Compute Runs', icon: Settings, perm: 'runs:read' },
  { to: '/exceptions', label: 'Exceptions', icon: Settings, perm: 'exceptions:read' },
  { to: '/statements', label: 'Statements', icon: Settings, perm: 'statements:read' },
  { to: '/ledgers', label: 'Ledgers', icon: Settings, perm: 'ledgers:read' },
];

/** Whether a menu link is the page you're on (or one of its sub-pages). '/commission' isn't active on '/commission-rules'. */
const isActive = (to: string, pathname: string) => (to === '/' ? pathname === '/' : pathname === to || pathname.startsWith(`${to}/`));

/** The first page of the menu this account may open: the home page of an account without the dashboard (Sales Support). */
export function firstAllowedPage(): string | null {
  return NAV.flatMap((s) => s.items).find((i) => i.to !== '/' && can(i.perm))?.to ?? null;
}

/** The permission a page needs, taken from the menu so the menu and the route guard always agree. */
export function requiredPermission(pathname: string): Permission | null {
  const item = [...NAV.flatMap((s) => s.items), ...HIDDEN].find((i) => i.to !== '/' && isActive(i.to, pathname));
  return item?.perm ?? null;
}

const CRUMBS: Record<string, string> = {
  '': 'Dashboard',
  imports: 'Deposit report',
  'price-list-items': 'Price List Items',
  'master-data': 'Master data import',
  customers: 'Customers',
  people: 'People',
  pricelists: 'Channel pricelists',
  'commission-rules': 'Commission rules',
  'tp-sc': 'TP & SC',
  commission: 'Commission worksheet',
  payouts: 'Payouts',
  'price-lists': 'Price Lists',
  'similar-items': 'Similar items',
  users: 'Users',
  rates: 'Rates & Pricelists',
  runs: 'Compute Runs',
  exceptions: 'Exceptions',
  statements: 'Statements',
  ledgers: 'Ledgers',
  settings: 'Settings',
};

function Breadcrumb({ agent }: { agent: boolean }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const parts = pathname.split('/').filter(Boolean);
  const label = (p: string) => (agent && p === 'runs' ? 'My weeks' : (CRUMBS[p] ?? (p.length > 12 ? `${p.slice(0, 8)}…` : p)));
  const crumbs = [{ to: '/', label: 'Home' }, ...parts.map((p, i) => ({ to: `/${parts.slice(0, i + 1).join('/')}`, label: label(p) }))];
  return (
    <nav className="flex items-center gap-1 text-xs text-muted-foreground" aria-label="Breadcrumb">
      {crumbs.map((c, i) => (
        <span key={c.to} className="flex items-center gap-1">
          {i > 0 && <ChevronRight className="size-3" />}
          {i === crumbs.length - 1 ? <span className="text-foreground">{c.label}</span> : <Link to={c.to} className="hover:text-foreground">{c.label}</Link>}
        </span>
      ))}
    </nav>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const session = getSession();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const agent = isAgentView();
  const roles = session?.user.roles ?? [];
  const team = commissionTeam(roles);

  function logout() {
    setSession(null);
    qc.clear();
    void navigate({ to: '/login' });
  }

  return (
    <div className="flex h-full">
      {/* The login page's brand panel: deep green, white text, gold for the page you're on. */}
      <aside className="hidden w-52 shrink-0 flex-col bg-linear-to-b from-brand to-brand-deep text-white md:flex">
        <div className="flex h-11 items-center gap-2 border-b border-white/10 px-3">
          <img src="/favicon-512.png" alt="" className="size-6 rounded-md ring-1 ring-white/15" />
          <div className="leading-tight">
            <div className="text-[13px] font-semibold">Oracle Petroleum</div>
            <div className="text-[10px] text-white/55">Commission System</div>
          </div>
        </div>
        <nav className="flex-1 overflow-y-auto px-2 py-2">
          {(agent ? AGENT_NAV : NAV).map((s) => {
            const items = s.items.filter((i) => can(i.perm));
            // An upcoming stage is shown to those who can see the stage before it (Finance, Admin).
            if (!items.length && !(s.upcoming && can('commission:read'))) return null;
            return (
              <div key={s.section} className={cn('mb-3', s.stage && 'rounded-md bg-white/[0.04] pb-1 pt-1.5')}>
                <div className="flex items-center gap-1.5 px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-white/45">
                  {s.stage && <span className="grid size-4 place-items-center rounded-full bg-gold text-[9px] font-bold text-brand-deep">{s.stage}</span>}
                  {/* Finance sees Settings here too; "Admin" is only the heading for actual admins. */}
                  {s.section === 'Admin' && !can('users:read') ? 'Settings' : s.section}
                </div>
                {s.hint && <div className="-mt-0.5 px-2 pb-1 text-[10px] text-white/40">{s.hint}</div>}
                {s.upcoming?.map((u) => (
                  <div key={u} className="flex items-center gap-2 px-2 py-1 text-[12px] text-white/35" title="Not built yet">
                    <span className="size-3.5 rounded-full border border-dashed border-white/30" />
                    {u}
                    <span className="ml-auto text-[10px]">soon</span>
                  </div>
                ))}
                {items.map((i) => {
                  const active = isActive(i.to, pathname);
                  return (
                    <Link
                      key={i.to}
                      to={i.to}
                      className={cn(
                        'relative flex items-center gap-2 rounded-md px-2 py-1.5 text-[13px] text-white/75 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/70',
                        i.optional && !active && 'text-white/55',
                        active && 'bg-white/10 font-medium text-white before:absolute before:inset-y-1.5 before:left-0 before:w-[3px] before:rounded-full before:bg-gold',
                      )}
                      title={i.tag ? `Step ${i.tag}${i.optional ? ' (optional)' : ''}` : undefined}
                    >
                      <i.icon className={cn('size-3.5', active && 'text-gold')} />
                      {i.label}
                      {i.tag && <span className={cn('ml-auto rounded px-1 text-[10px] font-normal tabular-nums', active ? 'bg-gold/20 text-gold' : 'text-white/45')}>{i.tag}</span>}
                    </Link>
                  );
                })}
              </div>
            );
          })}
        </nav>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border bg-card px-4">
          <Breadcrumb agent={agent} />
          <div className="flex items-center gap-3">
            <div className="text-right leading-tight">
              <div className="text-[13px] font-medium">{session?.user.displayName}</div>
              <div className="text-[10px] text-muted-foreground">
                {roles.join(', ')}
                {team && ` · ${team}`}
              </div>
            </div>
            <button onClick={logout} className="rounded p-1.5 hover:bg-accent" title="Sign out" aria-label="Sign out">
              <LogOut className="size-4" />
            </button>
          </div>
        </header>
        <main className="min-w-0 flex-1 overflow-auto p-4">{children}</main>
      </div>
    </div>
  );
}
