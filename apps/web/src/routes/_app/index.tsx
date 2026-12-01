import { createFileRoute } from '@tanstack/react-router';
import { AdminDashboard } from '@/components/app/admin-dashboard';
import { LatestImportsCard } from '@/components/app/latest-imports';
import { PageHeader } from '@/components/ui/primitives';
import { can, getSession, isAgentView } from '@/lib/auth';

export const Route = createFileRoute('/_app/')({ component: Home });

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
