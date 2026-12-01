import { Link, useNavigate, useRouterState } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import {
  BookOpen,
  Calculator,
  ChevronRight,
  FileText,
  LayoutDashboard,
  List,
  LogOut,
  Package,
  Percent,
  Settings,
  Tags,
  TriangleAlert,
  Upload,
  Users,
  UserCog,
  Building2,
  type LucideIcon,
} from 'lucide-react';
import { commissionTeam, type Permission } from '@ocs/shared';
import { can, getSession, isAgentView, setSession } from '@/lib/auth';
import { cn } from '@/lib/utils';

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  perm: Permission;
  /** Small note after the label, e.g. 'soon' for a page that isn't built. */
  tag?: string;
}

/** Sales and RSR team members only see their own commission. */
const AGENT_NAV: { section: string; items: NavItem[] }[] = [
  {
    section: 'My commission',
    items: [
      { to: '/', label: 'Dashboard', icon: LayoutDashboard, perm: 'dashboard:read' },
      { to: '/runs', label: 'My weeks', icon: List, perm: 'runs:read' },
      { to: '/statements', label: 'Statements', icon: FileText, perm: 'statements:read', tag: 'soon' },
    ],
  },
];

const NAV: { section: string; items: NavItem[] }[] = [
  { section: 'Overview', items: [{ to: '/', label: 'Dashboard', icon: LayoutDashboard, perm: 'dashboard:read' }] },
  {
    section: 'Data',
    items: [
      { to: '/imports', label: 'Imports', icon: Upload, perm: 'imports:read' },
      { to: '/price-list-items', label: 'Price List Items', icon: Tags, perm: 'imports:read' },
      { to: '/customers', label: 'Customers', icon: Building2, perm: 'customers:read' },
      { to: '/products', label: 'Products', icon: Package, perm: 'customers:read' },
      { to: '/people', label: 'People', icon: Users, perm: 'people:read' },
      { to: '/rates', label: 'Rates & Pricelists', icon: Percent, perm: 'rates:read' },
    ],
  },
  {
    section: 'Commissions',
    items: [
      { to: '/runs', label: 'Compute Runs', icon: Calculator, perm: 'runs:read' },
      { to: '/exceptions', label: 'Exceptions', icon: TriangleAlert, perm: 'exceptions:read' },
      { to: '/statements', label: 'Statements', icon: FileText, perm: 'statements:read' },
      { to: '/ledgers', label: 'Ledgers', icon: BookOpen, perm: 'ledgers:read' },
    ],
  },
  {
    section: 'Admin',
    items: [
      { to: '/users', label: 'Users', icon: UserCog, perm: 'users:read' },
      { to: '/settings', label: 'Settings', icon: Settings, perm: 'settings:read' },
    ],
  },
];

/** The permission a page needs, taken from the menu so the menu and the route guard always agree. */
export function requiredPermission(pathname: string): Permission | null {
  const item = NAV.flatMap((s) => s.items).find((i) => i.to !== '/' && (pathname === i.to || pathname.startsWith(`${i.to}/`)));
  return item?.perm ?? null;
}

const CRUMBS: Record<string, string> = {
  '': 'Dashboard',
  imports: 'Imports',
  'price-list-items': 'Price List Items',
  customers: 'Customers',
  products: 'Products',
  people: 'People',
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
            if (!items.length) return null;
            return (
              <div key={s.section} className="mb-3">
                <div className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-white/45">
                  {/* Finance sees Settings here too; "Admin" is only the heading for actual admins. */}
                  {s.section === 'Admin' && !can('users:read') ? 'Setup' : s.section}
                </div>
                {items.map((i) => {
                  const active = i.to === '/' ? pathname === '/' : pathname.startsWith(i.to);
                  return (
                    <Link
                      key={i.to}
                      to={i.to}
                      className={cn(
                        'relative flex items-center gap-2 rounded-md px-2 py-1.5 text-[13px] text-white/75 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/70',
                        active && 'bg-white/10 font-medium text-white before:absolute before:inset-y-1.5 before:left-0 before:w-[3px] before:rounded-full before:bg-gold',
                      )}
                    >
                      <i.icon className={cn('size-3.5', active && 'text-gold')} />
                      {i.label}
                      {i.tag && <span className="ml-auto text-[10px] font-normal text-white/45">{i.tag}</span>}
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
