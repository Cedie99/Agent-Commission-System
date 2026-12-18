import { createFileRoute, redirect } from '@tanstack/react-router';
import { AdminDashboard } from '@/components/app/admin-dashboard';
import { firstAllowedPage } from '@/components/app/app-shell';
import { LatestImportsCard } from '@/components/app/latest-imports';
import { PageHeader } from '@/components/ui/primitives';
import { can, getSession, isAgentView } from '@/lib/auth';

export const Route = createFileRoute('/_app/')({
  // An account without the dashboard (Sales Support) starts on the first page it may open: the price lists.
  beforeLoad: () => {
    if (!getSession() || isAgentView() || can('dashboard:read')) return;
    const to = firstAllowedPage();
    if (to) throw redirect({ to, replace: true });
  },
  component: Home,
});

/** Admin lands on the admin dashboard, everyone else on the overview. Sales and RSR team members get an empty page for now. */
function Home() {
  if (isAgentView()) return null;
  if (can('admin:dashboard')) return <AdminDashboard />;
  return <Dashboard />;
}

function Dashboard() {
  return (
    <>
      <PageHeader title="Dashboard" description={`Welcome, ${getSession()?.user.displayName ?? ''}.`} />
      {can('imports:read') && <LatestImportsCard />}
    </>
  );
}
