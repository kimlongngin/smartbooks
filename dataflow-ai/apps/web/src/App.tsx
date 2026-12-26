import { lazy, Suspense, useEffect, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '@/stores';
import { setUnauthorizedHandler } from '@/lib/api';
import { PageLoader, Toaster } from '@/components/ui';
import { VideoFlowGate } from '@/components/videoflow/VideoFlowGate';
import LoginPage from '@/pages/auth/LoginPage';
import RegisterPage from '@/pages/auth/RegisterPage';
import UnauthorizedPage from '@/pages/auth/UnauthorizedPage';

// User portal
const OverviewPage = lazy(() => import('@/pages/user/OverviewPage'));
const UploadPage = lazy(() => import('@/pages/user/UploadPage'));
const AnalysisPage = lazy(() => import('@/pages/user/AnalysisPage'));
const EtlProcessingPage = lazy(() => import('@/pages/user/EtlProcessingPage'));
const DashboardsListPage = lazy(() => import('@/pages/user/DashboardsListPage'));
const DashboardPage = lazy(() => import('@/pages/user/DashboardPage'));
const DatasetsPage = lazy(() => import('@/pages/user/DatasetsPage'));
const AiSchemaStudioPage = lazy(() => import('@/pages/user/AiSchemaStudioPage'));
const MergeWorkbooksPage = lazy(() => import('@/pages/user/MergeWorkbooksPage'));
const CustomTemplatesPage = lazy(() => import('@/pages/user/CustomTemplatesPage'));
const BillingPage = lazy(() => import('@/pages/user/BillingPage'));
const TaxCompliancePage = lazy(() => import('@/pages/user/TaxCompliancePage'));
const DocumentStudioPage = lazy(() => import('@/pages/documents/DocumentStudioPage'));
const DocumentTemplateDesignerPage = lazy(() => import('@/pages/documents/DocumentTemplateDesignerPage'));
const SalesInvoicesPage = lazy(() => import('@/pages/documents/SalesInvoicesPage'));
const ShortCoursesPage = lazy(() => import('@/pages/education/ShortCoursesPage'));
const PublicCoursePage = lazy(() => import('@/pages/public/PublicCoursePage'));
const PublicCheckinPage = lazy(() => import('@/pages/public/PublicCheckinPage'));
const PublicAttendanceStationPage = lazy(() => import('@/pages/public/PublicAttendanceStationPage'));
const PublicCertificatePage = lazy(() => import('@/pages/public/PublicCertificatePage'));
const SalesCommercePage = lazy(() => import('@/pages/commerce/SalesCommercePage'));
const SocialMediaPage = lazy(() => import('@/pages/commerce/SocialMediaPage'));
const SmartAccountingPage = lazy(() => import('@/pages/accounting/SmartAccountingPage'));
const SmartPayrollPage = lazy(() => import('@/pages/payroll/SmartPayrollPage'));
const HrOrganizationPage = lazy(() => import('@/pages/payroll/HrOrganizationPage'));
const WorkforceAttendancePage = lazy(() => import('@/pages/payroll/WorkforceAttendancePage'));
const EmployeePortalPage = lazy(() => import('@/pages/ess/EmployeePortalPage'));
const ActivateEmployeePage = lazy(() => import('@/pages/ess/ActivateEmployeePage'));
const AutomationReportsPage = lazy(() => import('@/pages/integrations/AutomationReportsPage'));
const PublicProductOrderPage = lazy(() => import('@/pages/public/PublicProductOrderPage'));
const PublicTableOrderPage = lazy(() => import('@/pages/public/PublicTableOrderPage'));
const PublicPayPage = lazy(() => import('@/pages/public/PublicPayPage'));
const PublicWebChatPage = lazy(() => import('@/pages/public/PublicWebChatPage'));
const PublicSharedDocumentPage = lazy(() => import('@/pages/public/PublicSharedDocumentPage'));
const SalesInboxPage = lazy(() => import('@/pages/commerce/SalesInboxPage'));
const AiSalesAgentPage = lazy(() => import('@/pages/commerce/AiSalesAgentPage'));
const AiVideoFlowPage = lazy(() => import('@/pages/commerce/AiVideoFlowPage'));
const CrmPage = lazy(() => import('@/pages/crm/CrmPage'));
const StockManagementPage = lazy(() => import('@/pages/stock/StockManagementPage'));
const SalesReportPage = lazy(() => import('@/pages/reports/SalesReportPage'));
const ReportCenterPage = lazy(() => import('@/pages/reports/ReportCenterPage'));
const RunReportPage = lazy(() => import('@/pages/reports/RunReportPage'));
const CustomReportsPage = lazy(() => import('@/pages/reports/CustomReportsPage'));
const BudgetsPage = lazy(() => import('@/pages/reports/BudgetsPage'));
const MemorizedReportsPage = lazy(() => import('@/pages/reports/SavedReportsPages').then((m) => ({ default: m.MemorizedReportsPage })));
const ScheduledReportsPage = lazy(() => import('@/pages/reports/SavedReportsPages').then((m) => ({ default: m.ScheduledReportsPage })));
const CommentedReportsPage = lazy(() => import('@/pages/reports/SavedReportsPages').then((m) => ({ default: m.CommentedReportsPage })));
const CommentedReportPage = lazy(() => import('@/pages/reports/SavedReportsPages').then((m) => ({ default: m.CommentedReportPage })));
const CompanySnapshotPage = lazy(() => import('@/pages/reports/ReportToolsPages').then((m) => ({ default: m.CompanySnapshotPage })));
const LearnReportingPage = lazy(() => import('@/pages/reports/ReportToolsPages').then((m) => ({ default: m.LearnReportingPage })));
const ProcessMultiplePage = lazy(() => import('@/pages/reports/ReportToolsPages').then((m) => ({ default: m.ProcessMultiplePage })));
const StatementWriterPage = lazy(() => import('@/pages/reports/ReportToolsPages').then((m) => ({ default: m.StatementWriterPage })));
const CombineReportsPage = lazy(() => import('@/pages/reports/ReportToolsPages').then((m) => ({ default: m.CombineReportsPage })));
const ContributedReportsPage = lazy(() => import('@/pages/reports/ReportToolsPages').then((m) => ({ default: m.ContributedReportsPage })));
const QuickReportPage = lazy(() => import('@/pages/reports/RecordReportsPages').then((m) => ({ default: m.QuickReportPage })));
const TransactionHistoryPage = lazy(() => import('@/pages/reports/RecordReportsPages').then((m) => ({ default: m.TransactionHistoryPage })));
const TransactionJournalPage = lazy(() => import('@/pages/reports/RecordReportsPages').then((m) => ({ default: m.TransactionJournalPage })));
const IncomeTrackerPage = lazy(() => import('@/pages/customers/IncomeTrackerPage'));
const StatementsPage = lazy(() => import('@/pages/customers/StatementsPage'));
const PricingPage = lazy(() => import('@/pages/customers/PricingPage'));
const BatchInvoicesPage = lazy(() => import('@/pages/customers/BatchInvoicesPage'));
const FinanceChargesPage = lazy(() => import('@/pages/customers/FinanceChargesPage'));
const StatementChargesPage = lazy(() => import('@/pages/customers/StatementChargesPage'));
const TimeEntriesPage = lazy(() => import('@/pages/customers/TimeEntriesPage'));
const VendorManagementPage = lazy(() => import('@/pages/vendors/VendorManagementPage'));
const BankingManagementPage = lazy(() => import('@/pages/banking/BankingManagementPage'));
const ListsPage = lazy(() => import('@/pages/lists/ListsPage'));
const FulfillmentPage = lazy(() => import('@/pages/customers/FulfillmentPage'));
const DeliveriesPage = lazy(() => import('@/pages/customers/DeliveriesPage'));
const MeetingsPage = lazy(() => import('@/pages/meetings/MeetingsPage'));
const BakongCheckoutPage = lazy(() => import('@/pages/user/BakongCheckoutPage'));
// Smart Forms
const SmartFormsListPage = lazy(() => import('@/pages/forms/SmartFormsListPage'));
const SmartFormCreatePage = lazy(() => import('@/pages/forms/SmartFormCreatePage'));
const SmartFormBuilderPage = lazy(() => import('@/pages/forms/SmartFormBuilderPage'));
const SmartFormPreviewSubmitPage = lazy(() => import('@/pages/forms/SmartFormPreviewSubmitPage'));
const SmartFormSubmissionsPage = lazy(() => import('@/pages/forms/SmartFormSubmissionsPage'));
const SmartFormApprovalInboxPage = lazy(() => import('@/pages/forms/SmartFormApprovalInboxPage'));
const SmartFormAnalyticsPage = lazy(() => import('@/pages/forms/SmartFormAnalyticsPage'));
const SmartFormSettingsPage = lazy(() => import('@/pages/forms/SmartFormSettingsPage'));
const AdminSmartFormsPage = lazy(() => import('@/pages/admin/AdminSmartFormsPage'));
const SettingsPage = lazy(() => import('@/pages/user/SettingsPage'));
const UploadHistoryPage = lazy(() => import('@/pages/shared/UploadHistoryPage'));
// Multi-company management
const CompaniesPage = lazy(() => import('@/pages/company/CompaniesPage'));
const CreateCompanyPage = lazy(() => import('@/pages/company/CreateCompanyPage'));
const CompanyOverviewPage = lazy(() => import('@/pages/company/CompanyOverviewPage'));
const CompanyProfilePage = lazy(() => import('@/pages/company/CompanyProfilePage'));
const CompanyMembersPage = lazy(() => import('@/pages/company/CompanyMembersPage'));
const CompanySettingsPage = lazy(() => import('@/pages/company/CompanySettingsPage'));
const CompanySetupHubPage = lazy(() => import('@/pages/company/CompanySetupHubPage'));
const AcceptInvitationPage = lazy(() => import('@/pages/company/AcceptInvitationPage'));
const PublicCompanyProfilePage = lazy(() => import('@/pages/public/PublicCompanyProfilePage'));
const PlansPricingPage = lazy(() => import('@/pages/public/PricingPage'));
const PrivacyPage = lazy(() => import('@/pages/public/PrivacyPage'));
const PublicDashboardPage = lazy(() => import('@/pages/public/PublicDashboardPage'));
const LiveOperationsDashboardPage = lazy(() => import('@/pages/user/LiveOperationsDashboardPage'));
// Admin console
const AdminOverviewPage = lazy(() => import('@/pages/admin/AdminOverviewPage'));
const PipelineMonitorPage = lazy(() => import('@/pages/admin/PipelineMonitorPage'));
const SchemaPage = lazy(() => import('@/pages/admin/SchemaPage'));
const DashboardBuilderPage = lazy(() => import('@/pages/admin/DashboardBuilderPage'));
const UsersPage = lazy(() => import('@/pages/admin/UsersPage'));
const SettingsLogsPage = lazy(() => import('@/pages/admin/SettingsLogsPage'));
const TemplatesPage = lazy(() => import('@/pages/admin/TemplatesPage'));
const AdminSubscriptionsPage = lazy(() => import('@/pages/admin/AdminSubscriptionsPage'));
const CatalogPage = lazy(() => import('@/pages/admin/CatalogPage'));
const SchemaMigrationPage = lazy(() => import('@/pages/admin/SchemaMigrationPage'));
const WidgetPatchPage = lazy(() => import('@/pages/admin/WidgetPatchPage'));
const MaterializedViewPage = lazy(() => import('@/pages/admin/MaterializedViewPage'));

function RequireAuth({ children, role }: { children: ReactNode; role?: 'ADMIN' }) {
  const { status, user } = useAuth();
  const loc = useLocation();
  if (status === 'unknown') return <PageLoader label="Checking session…" />;
  if (status === 'anonymous') return <Navigate to={`/login?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  if (role && user?.role !== role) return <Navigate to="/unauthorized" replace />;
  return <Suspense fallback={<PageLoader />}>{children}</Suspense>;
}

function SessionWatcher() {
  const nav = useNavigate();
  const clear = useAuth((s) => s.clear);
  useEffect(() => {
    setUnauthorizedHandler(() => {
      clear();
      nav('/login?expired=1');
    });
  }, [nav, clear]);
  return null;
}

function Home() {
  const { status, user } = useAuth();
  if (status === 'unknown') return <PageLoader />;
  if (status === 'anonymous') {
    return (
      <Suspense fallback={<PageLoader />}>
        <PublicCompanyProfilePage defaultSlug="autobooks" />
      </Suspense>
    );
  }
  return <Navigate to={user?.role === 'ADMIN' ? '/admin/overview' : '/app/overview'} replace />;
}

export default function App() {
  const bootstrap = useAuth((s) => s.bootstrap);
  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);
  const u = (el: ReactNode) => <RequireAuth>{el}</RequireAuth>;
  const a = (el: ReactNode) => <RequireAuth role="ADMIN">{el}</RequireAuth>;
  return (
    <BrowserRouter>
      <SessionWatcher />
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/unauthorized" element={<UnauthorizedPage />} />
        <Route path="/invitations/:token" element={<Suspense fallback={<PageLoader />}><AcceptInvitationPage /></Suspense>} />
        <Route path="/activate-employee/:token" element={<Suspense fallback={<PageLoader />}><ActivateEmployeePage /></Suspense>} />
        <Route path="/nexora" element={<Suspense fallback={<PageLoader />}><PublicCompanyProfilePage defaultSlug="autobooks" /></Suspense>} />
        <Route path="/autobooks" element={<Suspense fallback={<PageLoader />}><PublicCompanyProfilePage defaultSlug="autobooks" /></Suspense>} />
        <Route path="/pricing" element={<Suspense fallback={<PageLoader />}><PlansPricingPage /></Suspense>} />
        <Route path="/privacy" element={<Suspense fallback={<PageLoader />}><PrivacyPage /></Suspense>} />
        <Route path="/company/:slug" element={<Suspense fallback={<PageLoader />}><PublicCompanyProfilePage /></Suspense>} />
        <Route path="/share/dashboard/:token" element={<Suspense fallback={<PageLoader />}><PublicDashboardPage /></Suspense>} />
        <Route path="/p/:productId" element={<Suspense fallback={<PageLoader />}><PublicProductOrderPage /></Suspense>} />
        <Route path="/table/:companySlug" element={<Suspense fallback={<PageLoader />}><PublicTableOrderPage /></Suspense>} />
        <Route path="/pay/:token" element={<Suspense fallback={<PageLoader />}><PublicPayPage /></Suspense>} />
        <Route path="/chat/:slug" element={<Suspense fallback={<PageLoader />}><PublicWebChatPage /></Suspense>} />
        <Route path="/share/quote/:token" element={<Suspense fallback={<PageLoader />}><PublicSharedDocumentPage /></Suspense>} />
        <Route path="/share/invoice/:token" element={<Suspense fallback={<PageLoader />}><PublicSharedDocumentPage /></Suspense>} />
        <Route path="/course/:slug" element={<Suspense fallback={<PageLoader />}><PublicCoursePage /></Suspense>} />
        <Route path="/course-pay/:token" element={<Suspense fallback={<PageLoader />}><PublicPayPage kind="course" /></Suspense>} />
        <Route path="/checkin/:sessionId" element={<Suspense fallback={<PageLoader />}><PublicCheckinPage /></Suspense>} />
        <Route path="/attendance-station/:displayKey" element={<Suspense fallback={<PageLoader />}><PublicAttendanceStationPage /></Suspense>} />
        <Route path="/verify/:token" element={<Suspense fallback={<PageLoader />}><PublicCertificatePage /></Suspense>} />

        <Route path="/app" element={<Navigate to="/app/overview" replace />} />
        <Route path="/app/overview" element={u(<OverviewPage />)} />
        <Route path="/app/companies" element={u(<CompaniesPage />)} />
        <Route path="/app/companies/new" element={u(<CreateCompanyPage />)} />
        <Route path="/app/companies/:companyId/overview" element={u(<CompanyOverviewPage />)} />
        <Route path="/app/companies/:companyId/profile" element={u(<CompanyProfilePage />)} />
        <Route path="/app/companies/:companyId/members" element={u(<CompanyMembersPage />)} />
        <Route path="/app/companies/:companyId/settings" element={u(<CompanySettingsPage />)} />
        <Route path="/app/company-setup" element={u(<CompanySetupHubPage />)} />
        <Route path="/app/company-setup/:section" element={u(<CompanySetupHubPage />)} />
        <Route path="/app/upload" element={u(<UploadPage />)} />
        <Route path="/app/merge" element={u(<MergeWorkbooksPage />)} />
        <Route path="/app/analysis/:datasetId" element={u(<AnalysisPage />)} />
        <Route path="/app/etl/:jobId" element={u(<EtlProcessingPage />)} />
        <Route path="/app/dashboards" element={u(<DashboardsListPage />)} />
        <Route path="/app/dashboards/live/:module" element={u(<LiveOperationsDashboardPage />)} />
        <Route path="/app/dashboards/:id" element={u(<DashboardPage />)} />
        <Route path="/app/commerce" element={u(<SalesCommercePage />)} />
        <Route path="/app/reports/sales" element={u(<SalesReportPage />)} />
        <Route path="/app/reports" element={<Navigate to="/app/reports/center" replace />} />
        <Route path="/app/reports/center" element={u(<ReportCenterPage />)} />
        <Route path="/app/reports/run/:key" element={u(<RunReportPage />)} />
        <Route path="/app/reports/memorized" element={u(<MemorizedReportsPage />)} />
        <Route path="/app/reports/scheduled" element={u(<ScheduledReportsPage />)} />
        <Route path="/app/reports/commented" element={u(<CommentedReportsPage />)} />
        <Route path="/app/reports/commented/:id" element={u(<CommentedReportPage />)} />
        <Route path="/app/reports/snapshot" element={u(<CompanySnapshotPage />)} />
        <Route path="/app/reports/learn" element={u(<LearnReportingPage />)} />
        <Route path="/app/reports/process-multiple" element={u(<ProcessMultiplePage />)} />
        <Route path="/app/reports/statement-writer" element={u(<StatementWriterPage />)} />
        <Route path="/app/reports/combine" element={u(<CombineReportsPage />)} />
        <Route path="/app/reports/contributed" element={u(<ContributedReportsPage />)} />
        <Route path="/app/reports/custom" element={u(<CustomReportsPage />)} />
        <Route path="/app/reports/quick" element={u(<QuickReportPage />)} />
        <Route path="/app/reports/transaction-history" element={u(<TransactionHistoryPage />)} />
        <Route path="/app/reports/transaction-journal" element={u(<TransactionJournalPage />)} />
        <Route path="/app/reports/budgets" element={u(<BudgetsPage />)} />
        <Route path="/app/customers/income-tracker" element={u(<IncomeTrackerPage />)} />
        <Route path="/app/customers/statements" element={u(<StatementsPage />)} />
        <Route path="/app/customers/pricing" element={u(<PricingPage />)} />
        <Route path="/app/customers/batch-invoices" element={u(<BatchInvoicesPage />)} />
        <Route path="/app/customers/finance-charges" element={u(<FinanceChargesPage />)} />
        <Route path="/app/customers/statement-charges" element={u(<StatementChargesPage />)} />
        <Route path="/app/customers/time-entries" element={u(<TimeEntriesPage />)} />
        <Route path="/app/vendors" element={u(<VendorManagementPage />)} />
        <Route path="/app/vendors/:tab" element={u(<VendorManagementPage />)} />
        <Route path="/app/banking" element={u(<BankingManagementPage />)} />
        <Route path="/app/banking/:tab" element={u(<BankingManagementPage />)} />
        <Route path="/app/lists" element={u(<ListsPage />)} />
        <Route path="/app/lists/:section" element={u(<ListsPage />)} />
        <Route path="/app/sales/fulfillment" element={u(<FulfillmentPage />)} />
        <Route path="/app/sales/deliveries" element={u(<DeliveriesPage />)} />
        <Route path="/app/stock" element={u(<StockManagementPage />)} />
        <Route path="/app/stock/:section" element={u(<StockManagementPage />)} />
        <Route path="/app/social" element={u(<SocialMediaPage />)} />
        <Route path="/app/sales-inbox" element={u(<SalesInboxPage />)} />
        <Route path="/app/sales/ai-agent" element={u(<AiSalesAgentPage />)} />
        <Route path="/app/sales/video-flow" element={u(<VideoFlowGate><AiVideoFlowPage /></VideoFlowGate>)} />
        <Route path="/app/meetings" element={u(<MeetingsPage />)} />
        <Route path="/app/meetings/:section" element={u(<MeetingsPage />)} />
        <Route path="/app/crm" element={<Navigate to="/app/crm/overview" replace />} />
        <Route path="/app/crm/customers/:customerId" element={u(<CrmPage />)} />
        <Route path="/app/crm/:section" element={u(<CrmPage />)} />
        <Route path="/app/accounting" element={u(<SmartAccountingPage />)} />
        <Route path="/app/accounting/:section" element={u(<SmartAccountingPage />)} />
        <Route path="/app/payroll" element={u(<SmartPayrollPage />)} />
        <Route path="/app/payroll/:section" element={u(<SmartPayrollPage />)} />
        <Route path="/app/hr-config" element={u(<HrOrganizationPage />)} />
        <Route path="/app/hr-config/:section" element={u(<HrOrganizationPage />)} />
        <Route path="/app/attendance" element={u(<WorkforceAttendancePage />)} />
        <Route path="/app/attendance/:section" element={u(<WorkforceAttendancePage />)} />
        <Route path="/app/ess" element={u(<EmployeePortalPage />)} />
        <Route path="/app/ess/:section" element={u(<EmployeePortalPage />)} />
        <Route path="/app/automation" element={u(<AutomationReportsPage />)} />
        <Route path="/app/sales-invoices" element={u(<SalesInvoicesPage />)} />
        <Route path="/app/tuition" element={u(<ShortCoursesPage />)} />
        {/* The old registrations & receipts page now lives as a tab in Short Courses */}
        <Route path="/app/tuition/documents" element={<Navigate to="/app/tuition?tab=documents" replace />} />
        <Route path="/app/documents" element={u(<DocumentStudioPage />)} />
        <Route path="/app/documents/designer" element={<Navigate to="/app/documents/designer/new" replace />} />
        <Route path="/app/documents/designer/new" element={u(<DocumentTemplateDesignerPage />)} />
        <Route path="/app/documents/designer/:id" element={u(<DocumentTemplateDesignerPage />)} />
        <Route path="/app/templates" element={u(<CustomTemplatesPage />)} />
        <Route path="/app/datasets" element={u(<DatasetsPage />)} />
        <Route path="/app/ai-studio" element={u(<AiSchemaStudioPage />)} />
        <Route path="/app/history" element={u(<UploadHistoryPage scope="user" />)} />
        <Route path="/app/billing" element={u(<BillingPage />)} />
        <Route path="/app/tax" element={u(<TaxCompliancePage />)} />
        <Route path="/app/checkout" element={u(<BakongCheckoutPage />)} />
        <Route path="/app/forms" element={u(<SmartFormsListPage />)} />
        <Route path="/app/forms/new" element={u(<SmartFormCreatePage />)} />
        <Route path="/app/forms/approvals" element={u(<SmartFormApprovalInboxPage />)} />
        <Route path="/app/forms/:id/builder" element={u(<SmartFormBuilderPage />)} />
        <Route path="/app/forms/:id/preview" element={u(<SmartFormPreviewSubmitPage mode="preview" />)} />
        <Route path="/app/forms/:id/submit" element={u(<SmartFormPreviewSubmitPage mode="submit" />)} />
        <Route path="/app/forms/:id/submissions" element={u(<SmartFormSubmissionsPage />)} />
        <Route path="/app/forms/:id/analytics" element={u(<SmartFormAnalyticsPage />)} />
        <Route path="/app/forms/:id/settings" element={u(<SmartFormSettingsPage />)} />
        <Route path="/app/settings" element={u(<SettingsPage />)} />

        <Route path="/admin" element={<Navigate to="/admin/overview" replace />} />
        <Route path="/admin/overview" element={a(<AdminOverviewPage />)} />
        <Route path="/admin/subscriptions" element={a(<AdminSubscriptionsPage />)} />
        <Route path="/admin/forms" element={a(<AdminSmartFormsPage />)} />
        <Route path="/admin/pipelines" element={a(<PipelineMonitorPage />)} />
        <Route path="/admin/pipelines/:jobId" element={a(<PipelineMonitorPage />)} />
        <Route path="/admin/schema" element={a(<SchemaPage />)} />
        <Route path="/admin/dashboard-builder" element={a(<DashboardBuilderPage />)} />
        <Route path="/admin/dashboard-builder/:id" element={a(<DashboardBuilderPage />)} />
        <Route path="/admin/users" element={a(<UsersPage />)} />
        <Route path="/admin/settings" element={a(<SettingsLogsPage />)} />
        <Route path="/admin/upload-staging" element={a(<UploadHistoryPage scope="admin" />)} />
        <Route path="/admin/templates" element={a(<TemplatesPage />)} />
        <Route path="/admin/catalog" element={a(<CatalogPage />)} />
        <Route path="/admin/schema-migrations" element={a(<SchemaMigrationPage />)} />
        <Route path="/admin/schema-migrations/:id" element={a(<SchemaMigrationPage />)} />
        <Route path="/admin/widget-patches" element={a(<WidgetPatchPage />)} />
        <Route path="/admin/widget-patches/:id" element={a(<WidgetPatchPage />)} />
        <Route path="/admin/materialized-views" element={<Navigate to="/admin/materialized-views/sales.mv_monthly_sales" replace />} />
        <Route path="/admin/materialized-views/:id" element={a(<MaterializedViewPage />)} />

        <Route path="*" element={<UnauthorizedPage notFound />} />
      </Routes>
      <Toaster />
    </BrowserRouter>
  );
}
