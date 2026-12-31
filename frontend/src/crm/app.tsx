import { lazy, Suspense, useEffect, useState } from 'react';
import { MutationCache, QueryCache, QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import { Toaster, toast } from 'sonner';
import { isApiError, setUnauthorizedHandler } from '@crm/api/client';
import { homeFor, isOwnerSession, meKey, OwnerLoginGate, RedirectIfSignedIn, RequireOwner, RequireSession, useMe } from '@crm/auth/session';
import { PhoneLayout, usePhoneLayout } from './mobile-shell';
import { splashDone } from './lib/splash';
import { UnitNumbersHost } from '@crm/features/records/unit-numbers-dialog';
// @ts-expect-error — a JavaScript module without type declarations
import { phoneHandles } from '../navigation/routes';
import { TooltipProvider } from '@crm/components/ui/menu';
import { FullPageLoader } from '@crm/components/states';
import { safeReturnTo } from '@crm/lib/utils';
import { useUI } from '@crm/lib/ui-store';
import { OwnerLoginPage } from '@crm/features/auth/login-pages';
import { RootLoginPage, TenantLoginPage } from '@crm/features/auth/tenant-login-page';
import { LegacyWorkspaceRoute, TenantWorkspace } from '@crm/features/workspace/tenant-workspace';
import { loginPathFor } from '@crm/lib/tenant';
import { ThemeController } from '@crm/features/shell/theme-toggle';
import { AppShell } from '@crm/features/shell/app-shell';
import { WorkflowEditorPage, WorkflowsPage } from './features/tools/workflows-page';
import { CampaignEditorPage, CampaignsPage } from './features/tools/campaigns-page';
import { MailboxesPage } from './features/tools/mailboxes-page';
import { TeamsPage } from './features/tools/teams-page';
import { ForecastPage } from './features/forecast/forecast-page';
import { PipelinePage } from './features/pipeline/pipeline-page';
import { CustomersPage as CustomerHealthPage } from './features/customers/customers-page';
import { ApprovalsPage, CampaignResultsPage, PricingSetupPage } from './features/commerce/commerce-pages';
import { SsoPage } from './features/tools/sso-page';
import { DeveloperPage } from './features/tools/developer-page';
import { SignupPage } from './features/auth/signup-page';
import { AppsPage } from './features/owner/apps-page';
import { CustomerDetailPage, CustomersPage } from './features/owner/customers-page';
import { OwnerBillingPage } from './features/owner/billing-page';
import { BillingPage } from './features/billing/billing-panel';
import { StoragePage } from './features/billing/storage-page';
import { ProductObjectDetailPage, ProductObjectsPage } from './features/objects/product-objects';
import { NotFoundPage } from '@crm/features/system/pages';

// Route-level code splitting (PRD §11 performance): only the sign-in screens ship eagerly.
const HomePage = lazy(() => import('../crmwebsite').then((m) => ({ default: m.HomePage })));
const MfaVerifyPage = lazy(() => import('@crm/features/auth/mfa-pages').then((m) => ({ default: m.MfaVerifyPage })));
const DeviceCheckPage = lazy(() => import('@crm/features/auth/device-check-page').then((m) => ({ default: m.DeviceCheckPage })));
const MfaSetupPage = lazy(() => import('@crm/features/auth/mfa-pages').then((m) => ({ default: m.MfaSetupPage })));
const ForgotPasswordPage = lazy(() => import('@crm/features/auth/password-pages').then((m) => ({ default: m.ForgotPasswordPage })));
const ResetPasswordPage = lazy(() => import('@crm/features/auth/password-pages').then((m) => ({ default: m.ResetPasswordPage })));
const ChangePasswordPage = lazy(() => import('@crm/features/auth/password-pages').then((m) => ({ default: m.ChangePasswordPage })));
const OwnerDashboardPage = lazy(() => import('@crm/features/owner/dashboard-page').then((m) => ({ default: m.OwnerDashboardPage })));
const WorkspaceHomePage = lazy(() => import('@crm/features/workspace/home-page').then((m) => ({ default: m.WorkspaceHomePage })));
const WorkspaceIndexRedirect = lazy(() => import('@crm/features/workspace/workspace-layout').then((m) => ({ default: m.WorkspaceIndexRedirect })));
const WorkspaceAccessPage = lazy(() => import('@crm/features/workspace/admin/access-page').then((m) => ({ default: m.WorkspaceAccessPage })));
const TicketToCase = lazy(() => import('@crm/features/workspace/support/ticket-to-case').then((m) => ({ default: m.TicketToCase })));
const ReportsPage = lazy(() => import('@crm/features/reports/reports-page').then((m) => ({ default: m.ReportsPage })));
const ReportBuilderPage = lazy(() => import('@crm/features/reports/report-builder-page').then((m) => ({ default: m.ReportBuilderPage })));
const DashboardsPage = lazy(() => import('@crm/features/reports/dashboards-page').then((m) => ({ default: m.DashboardsPage })));
const DashboardPage = lazy(() => import('@crm/features/reports/dashboards-page').then((m) => ({ default: m.DashboardPage })));
const ObjectsPage = lazy(() => import('@crm/features/objects/objects-page').then((m) => ({ default: m.ObjectsPage })));
const ObjectDetailPage = lazy(() => import('@crm/features/objects/object-detail-page').then((m) => ({ default: m.ObjectDetailPage })));
const AppUsersPage = lazy(() => import('@crm/features/workspace/app/app-users-page').then((m) => ({ default: m.AppUsersPage })));
const AppUserDetailPage = lazy(() => import('@crm/features/workspace/app/app-user-detail-page').then((m) => ({ default: m.AppUserDetailPage })));
const BusinessesPage = lazy(() => import('@crm/features/workspace/app/businesses-page').then((m) => ({ default: m.BusinessesPage })));
const BusinessDetailPage = lazy(() => import('@crm/features/workspace/app/business-detail-page').then((m) => ({ default: m.BusinessDetailPage })));
const WorkspaceDashboardPage = lazy(() => import('@crm/features/workspace/dashboard-page').then((m) => ({ default: m.WorkspaceDashboardPage })));
const BusinessesHomePage = lazy(() => import('@crm/features/business/businesses-page').then((m) => ({ default: m.BusinessesHomePage })));
const BusinessProfilePage = lazy(() => import('@crm/features/business/business-profile-page').then((m) => ({ default: m.BusinessProfilePage })));
const CardsPage = lazy(() => import('@crm/features/cards/cards-page').then((m) => ({ default: m.CardsPage })));
const ProfilePage = lazy(() => import('@crm/features/me/profile-page').then((m) => ({ default: m.ProfilePage })));
const AcceptInvitePage = lazy(() => import('@crm/features/auth/accept-invite-page').then((m) => ({ default: m.AcceptInvitePage })));
const ProductsPage = lazy(() => import('@crm/features/products/products-page').then((m) => ({ default: m.ProductsPage })));
const ProductDetailPage = lazy(() => import('@crm/features/products/product-detail-page').then((m) => ({ default: m.ProductDetailPage })));
const WorkspacesPage = lazy(() => import('@crm/features/workspaces/workspaces-page').then((m) => ({ default: m.WorkspacesPage })));
const ProvisionWorkspacePage = lazy(() => import('@crm/features/workspaces/provision-page').then((m) => ({ default: m.ProvisionWorkspacePage })));
const WorkspaceDetailPage = lazy(() => import('@crm/features/workspaces/workspace-detail-page').then((m) => ({ default: m.WorkspaceDetailPage })));
const RecordListPage = lazy(() => import('@crm/features/records/record-list-page').then((m) => ({ default: m.RecordListPage })));
const RecordDetailPage = lazy(() => import('@crm/features/records/record-detail-page').then((m) => ({ default: m.RecordDetailPage })));
const UpcomingPage = lazy(() => import('@crm/features/care/upcoming-page').then((m) => ({ default: m.UpcomingPage })));
const WebFormsPage = lazy(() => import('@crm/features/tools/web-forms-page').then((m) => ({ default: m.WebFormsPage })));
const RulesPage = lazy(() => import('@crm/features/records/rules-page').then((m) => ({ default: m.RulesPage })));
const StagesPage = lazy(() => import('@crm/features/records/stages-page').then((m) => ({ default: m.StagesPage })));
const LayoutEditorPage = lazy(() => import('@crm/features/records/layout-editor-page').then((m) => ({ default: m.LayoutEditorPage })));
const UsersPage = lazy(() => import('@crm/features/users/users-page').then((m) => ({ default: m.UsersPage })));
const UserDetailPage = lazy(() => import('@crm/features/users/user-detail-page').then((m) => ({ default: m.UserDetailPage })));
const AuditPage = lazy(() => import('@crm/features/audit/audit-page').then((m) => ({ default: m.AuditPage })));
const CourtDiaryPage = lazy(() => import('@crm/features/legal/court-diary-page').then((m) => ({ default: m.CourtDiaryPage })));
const MetaLeadsPage = lazy(() => import('@crm/features/integrations/meta-leads-page').then((m) => ({ default: m.MetaLeadsPage })));
const WhatsAppSettingsPage = lazy(() => import('@crm/features/whatsapp/whatsapp-settings-page').then((m) => ({ default: m.WhatsAppSettingsPage })));
const InsuranceReportPage = lazy(() => import('@crm/features/insurance/insurance-report-page').then((m) => ({ default: m.InsuranceReportPage })));
const TeamWorkPage = lazy(() => import('@crm/features/work/team-work-page').then((m) => ({ default: m.TeamWorkPage })));
const PortalPage = lazy(() => import('@crm/features/legal/portal-page').then((m) => ({ default: m.PortalPage })));
const WorkloadPage = lazy(() => import('@crm/features/legal/workload-page').then((m) => ({ default: m.WorkloadPage })));
const SharedQuotePage = lazy(() => import('@crm/features/insurance/shared-quote-page').then((m) => ({ default: m.SharedQuotePage })));
const IntegrationsPage = lazy(() => import('@crm/features/integrations/integrations-page').then((m) => ({ default: m.IntegrationsPage })));

const queryClient = new QueryClient({
  // An action that fails must say so. A mutation that brings its own onError handles it;
  // any other one (delete a team, remove a mailbox, retry a webhook…) gets a toast here
  // instead of a dialog that just closes.
  // A member whose paid time runs out mid-session (D-164): reload the business's context,
  // which puts the payment screen up.
  queryCache: new QueryCache({
    onError: (err) => {
      if (isApiError(err) && err.code === 'payment_required') void queryClient.invalidateQueries({ queryKey: ['workspace'], predicate: (q) => q.queryKey[2] === 'context' });
    }
  }),
  mutationCache: new MutationCache({
    onError: (err, _vars, _ctx, mutation) => {
      if (mutation.options.onError) return;
      if (isApiError(err) && err.status === 401) return; // the session bridge handles sign-in
      toast.error(isApiError(err) ? err.message : "That didn't work. Check your connection and try again.");
    }
  }),
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      // Don't retry answers (4xx); retry transient failures twice.
      retry: (count, err) => !(isApiError(err) && err.status >= 400 && err.status < 500) && count < 2
    }
  }
});

/** 401 from any authenticated call → drop the session and return here after sign-in (PRD FE-02). */
function UnauthorizedBridge() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  useEffect(() => {
    setUnauthorizedHandler((code) => {
      qc.clear();
      qc.setQueryData(meKey, null);
      const returnTo = safeReturnTo(location.pathname + location.search);
      const login = loginPathFor(location.pathname);
      navigate(`${login}?expired=${code === 'signed_in_elsewhere' ? 'elsewhere' : '1'}${returnTo ? `&returnTo=${encodeURIComponent(returnTo)}` : ''}`, { replace: true });
    });
    return () => setUnauthorizedHandler(null);
  }, [qc, navigate, location]);
  return null;
}

function RootRedirect() {
  const { data: me, isPending } = useMe();
  if (isPending) return <FullPageLoader />;
  if (!me) return <Navigate to="/signup" replace />;
  return <Navigate to={me.next.startsWith('/crm/mfa') || me.next === '/crm/change-password' ? me.next : homeFor(me)} replace />;
}

function AppRoutes() {
  return (
    <Suspense fallback={<FullPageLoader />}>
      <Routes>
        <Route path="/crm" element={<RootRedirect />} />

        <Route element={<RedirectIfSignedIn />}>
          {/* The main sign-in is "/signup" (D-181); old /crm/login links still land there (D-156). */}
          <Route path="/crm/login" element={<KeepSearch to="/signup" />} />
          <Route path="/crm/signup" element={<SignupPage />} />
        </Route>
        <Route element={<OwnerLoginGate />}>
          <Route path="/crm/owner/login" element={<OwnerLoginPage />} />
        </Route>
        {/* "/" is the website (D-181): its Sign up button opens the sign-in at "/signup". */}
        <Route path="/" element={<HomePage />} />
        <Route path="/signup" element={<RootLoginPage />} />
        <Route path="/q/:token" element={<SharedQuotePage />} />
        <Route path="/p/:token" element={<PortalPage />} />
        <Route path="/:tenant/login" element={<TenantLoginPage />} />
        <Route path="/crm/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/crm/reset-password" element={<ResetPasswordPage />} />
        <Route path="/crm/accept-invite" element={<AcceptInvitePage />} />
        <Route path="/crm/join/:token" element={<SignupPage />} />

        <Route element={<RequireSession step />}>
          <Route path="/crm/mfa/verify" element={<MfaVerifyPage />} />
          <Route path="/crm/mfa/setup" element={<MfaSetupPage />} />
          <Route path="/crm/change-password" element={<ChangePasswordPage />} />
          <Route path="/crm/device-check" element={<DeviceCheckPage />} />
        </Route>

        <Route element={<RequireSession />}>
          <Route element={<AppShell />}>
            <Route path="/crm/me" element={<ProfilePage />} />
            <Route path="/crm/businesses" element={<BusinessesHomePage />} />
            <Route path="/crm/home" element={<WorkspaceHomePage />} />
            <Route path="/crm/home/*" element={<WorkspaceHomePage />} />
            {/* Member workspace app: navigation and permissions come from GET /w/{code}/context. */}
            {/* Phone-layout addresses, opened on a desktop. */}
            <Route path="/crm/browse/*" element={<RootRedirect />} />
            <Route path="/crm/me/support/*" element={<Navigate to="/crm/me" replace />} />
            {/* Old and server-made links (/crm/w/<code>/…) lead to the tenant's address. */}
            <Route path="/crm/w/:ws" element={<LegacyWorkspaceRoute />}>
              {workspaceRoutes('legacy')}
            </Route>
            <Route element={<RequireOwner />}>
              <Route path="/crm/owner" element={<Navigate to="/crm/owner/dashboard" replace />} />
              <Route path="/crm/owner/dashboard" element={<OwnerDashboardPage />} />
              <Route path="/crm/owner/meta-leads" element={<MetaLeadsPage />} />
              <Route path="/crm/owner/products" element={<ProductsPage />} />
              <Route path="/crm/owner/products/:id" element={<ProductDetailPage />} />
              <Route path="/crm/owner/apps" element={<AppsPage />} />
              <Route path="/crm/owner/customers" element={<CustomersPage />} />
              <Route path="/crm/owner/billing" element={<OwnerBillingPage />} />
              <Route path="/crm/owner/customers/:id" element={<CustomerDetailPage />} />
              <Route path="/crm/owner/workspaces" element={<WorkspacesPage />} />
              <Route path="/crm/owner/workspaces/new" element={<ProvisionWorkspacePage />} />
              <Route path="/crm/owner/workspaces/:id" element={<WorkspaceDetailPage />} />
              <Route path="/crm/owner/users" element={<UsersPage />} />
              <Route path="/crm/owner/users/:id" element={<UserDetailPage />} />
              {(['leads', 'accounts', 'contacts'] as const).map((object) => [
                <Route key={object} path={`/crm/owner/${object}`} element={<RecordListPage key={object} object={object} />} />,
                <Route key={`${object}-detail`} path={`/crm/owner/${object}/:id`} element={<RecordDetailPage key={object} object={object} />} />,
                <Route key={`${object}-layout`} path={`/crm/owner/setup/${object}/layout`} element={<LayoutEditorPage key={object} object={object} />} />,
                <Route key={`${object}-rules`} path={`/crm/owner/setup/${object}/rules`} element={<RulesPage key={object} object={object} />} />
              ])}
              <Route path="/crm/owner/objects" element={<ObjectsPage />} />
              <Route path="/crm/owner/objects/:key" element={<ObjectDetailPage />} />
              <Route path="/crm/owner/audit" element={<AuditPage />} />
              <Route path="/crm/owner/integrations" element={<IntegrationsPage />} />
              <Route path="/crm/owner/*" element={<NotFoundPage />} />
            </Route>
            {/* A tenant's permanent address (D-156): /<tenant>/home, /<tenant>/leads … */}
            <Route path="/:tenant" element={<TenantWorkspace />}>
              {workspaceRoutes('tenant')}
            </Route>
          </Route>
        </Route>

        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </Suspense>
  );
}

/** The pages of a business, under /<tenant> and under the older /crm/w/:ws. */
function workspaceRoutes(prefix: string) {
  return (
    <>
              <Route index element={<WorkspaceIndexRedirect />} />
              <Route path="menu" element={<Navigate to="../home" relative="path" replace />} />
              <Route path="listing" element={<Navigate to="../settings/business" relative="path" replace />} />
              <Route path="home" element={<WorkspaceDashboardPage />} />
              <Route path="work" element={<TeamWorkPage />} />
              <Route path="settings/access" element={<WorkspaceAccessPage />} />
              <Route path="settings/billing" element={<BillingPage />} />
              <Route path="settings/storage" element={<StoragePage />} />
              <Route path="settings/business" element={<BusinessProfilePage />} />
              <Route path="settings/whatsapp" element={<WhatsAppSettingsPage />} />
              <Route path="settings/meta-leads" element={<MetaLeadsPage />} />
              <Route path="cards" element={<CardsPage />} />
              <Route path="forecasts" element={<ForecastPage />} />
              <Route path="pipeline" element={<PipelinePage />} />
              <Route path="customers" element={<CustomerHealthPage />} />
              <Route path="approvals" element={<ApprovalsPage />} />
              <Route path="campaign-results" element={<CampaignResultsPage />} />
              <Route path="settings/pricing" element={<PricingSetupPage />} />
              {/* App support tickets are Cases now (D-72); old links still work. */}
              <Route path="support" element={<Navigate to="../cases" relative="path" replace />} />
              <Route path="support/:id" element={<TicketToCase />} />
              <Route path="app-users" element={<AppUsersPage />} />
              <Route path="app-users/:id" element={<AppUserDetailPage />} />
              <Route path="businesses" element={<BusinessesPage />} />
              <Route path="businesses/:id" element={<BusinessDetailPage />} />
              <Route path="reports" element={<ReportsPage />} />
              <Route path="reports/new" element={<ReportBuilderPage />} />
              <Route path="reports/:id" element={<ReportBuilderPage />} />
              <Route path="dashboards" element={<DashboardsPage />} />
              <Route path="dashboards/:id" element={<DashboardPage />} />
              <Route path="workflows" element={<WorkflowsPage />} />
              <Route path="workflows/:id" element={<WorkflowEditorPage />} />
              <Route path="campaigns" element={<CampaignsPage />} />
              <Route path="campaigns/:id" element={<CampaignEditorPage />} />
              <Route path="settings/email" element={<MailboxesPage />} />
              <Route path="settings/teams" element={<TeamsPage />} />
              <Route path="settings/sso" element={<SsoPage />} />
              <Route path="settings/developer" element={<DeveloperPage />} />
              <Route path="settings/web-forms" element={<WebFormsPage />} />
              <Route path="upcoming" element={<UpcomingPage />} />
              <Route path="insurance/report" element={<InsuranceReportPage />} />
              <Route path="legal/diary" element={<CourtDiaryPage />} />
              <Route path="legal/workload" element={<WorkloadPage />} />
              <Route path="settings/objects" element={<ProductObjectsPage />} />
              <Route path="settings/objects/:key" element={<ProductObjectDetailPage />} />
              {(['leads', 'accounts', 'contacts'] as const).map((object) => [
                <Route key={`${prefix}-${object}`} path={object} element={<RecordListPage key={object} object={object} />} />,
                <Route key={`${prefix}-${object}-detail`} path={`${object}/:id`} element={<RecordDetailPage key={object} object={object} />} />,
                <Route key={`${prefix}-${object}-layout`} path={`setup/${object}/layout`} element={<LayoutEditorPage key={object} object={object} />} />,
                <Route key={`${prefix}-${object}-rules`} path={`setup/${object}/rules`} element={<RulesPage key={object} object={object} />} />
              ])}
              {/* Objects defined as data (opportunities, tasks, custom objects…): same pages, keyed by the URL. */}
              <Route path=":object" element={<ObjectRoute page="list" />} />
              <Route path=":object/:id" element={<ObjectRoute page="detail" />} />
              <Route path="setup/:object/layout" element={<ObjectRoute page="layout" />} />
              <Route path="setup/:object/rules" element={<ObjectRoute page="rules" />} />
              <Route path="setup/:object/stages" element={<ObjectRoute page="stages" />} />
              <Route path="*" element={<NotFoundPage />} />
    </>
  );
}

function KeepSearch({ to }: { to: string }) {
  const location = useLocation();
  return <Navigate to={`${to}${location.search}`} replace />;
}

/** Record pages for an object named in the URL (keyed so switching objects resets state). */
function ObjectRoute({ page }: { page: 'list' | 'detail' | 'layout' | 'rules' | 'stages' }) {
  const { object = '' } = useParams();
  if (!/^[a-z][a-z0-9_]{1,40}$/.test(object)) return <NotFoundPage />;
  if (page === 'list') return <RecordListPage key={object} object={object} />;
  if (page === 'detail') return <RecordDetailPage key={object} object={object} />;
  if (page === 'rules') return <RulesPage key={object} object={object} />;
  if (page === 'stages') return <StagesPage key={object} object={object} />;
  return <LayoutEditorPage key={object} object={object} />;
}

/** Auth pages that are the same on every screen size. */
const SHARED_PAGES = /^\/crm\/(login|signup|forgot-password|reset-password|accept-invite|join|mfa|change-password|owner)(\/|$)/;

/**
 * One app, two layouts (D-104). A signed-in customer on a phone-sized screen (or in the
 * native app) gets the phone layout for every address it has a screen for; everything
 * else — desktop screens, the owner console, sign-in pages, and CRM pages the phone
 * layout doesn't have — is the desktop CRM, which is responsive.
 */
function Shell() {
  const location = useLocation();
  // The site's own page only registers and asks the server nothing until a number is sent (D-160).
  const meQ = useMe(location.pathname !== '/' && location.pathname !== '/signup');
  const me = meQ.data;
  const phone = usePhoneLayout();
  // The opening screen stays until we know who this is, then dives into the app (D-203).
  const settled = !meQ.isLoading;
  useEffect(() => {
    if (settled) splashDone();
  }, [settled]);
  const [noAppProfile, setNoAppProfile] = useState(false);
  // Signing in as someone else gets a fresh chance at the phone layout.
  const identityId = me?.identity.id;
  useEffect(() => setNoAppProfile(false), [identityId]);

  const shared = SHARED_PAGES.test(location.pathname);
  const publicCard = location.pathname.startsWith('/share/');
  const customer = Boolean(me) && !me!.next.startsWith('/crm/mfa') && me!.next !== '/crm/change-password' && !isOwnerSession(me!);
  const usePhone = publicCard || (phone && customer && !noAppProfile && !shared && phoneHandles(location.pathname, location.search));
  if (usePhone) return <PhoneLayout onUnavailable={() => setNoAppProfile(true)} />;
  return <AppRoutes />;
}

export function CrmApp() {
  const resolvedDark = useUI((s) => s.theme);
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={250}>
        <BrowserRouter>
          <ThemeController />
          <UnauthorizedBridge />
          <Shell />
          <UnitNumbersHost />
        </BrowserRouter>
        <Toaster position="bottom-right" richColors closeButton theme={resolvedDark === 'system' ? 'system' : resolvedDark} />
      </TooltipProvider>
    </QueryClientProvider>
  );
}
