import { UserShell } from '@/components/shells';
import { DashboardWorkspace } from '@/components/DashboardWorkspace';

export default function DashboardsListPage() {
  return (
    <UserShell breadcrumb="BI Workspace · Dashboards">
      <DashboardWorkspace mode="user" />
    </UserShell>
  );
}
