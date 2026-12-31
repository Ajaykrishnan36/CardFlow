import { api, API_BASE, ApiError, ensureCsrf, IS_NATIVE, sessionToken } from './client';
import { photoAsJpeg } from '@crm/lib/photo-jpeg';
import { signInTenant } from '@crm/lib/tenant';
import type {
  ApiKey, ApiKeysResponse, NotificationFilter, NotificationInbox, BulkResult, Campaign, CampaignRecipient, Favorite, FileInfo, FilterNode, ImportResult, MailboxesResponse,
  EmailThread, InviteLinkSettings, RecordGroup, SavedView, SearchGroup, SSOSettings, Team, TimelineItem, Webhook, WebhookDelivery, Workflow, WorkflowDef, WorkflowRun
} from './types-features';
import type {
  DashboardDetail,
  TicketThread,
  DashboardSummary,
  DashboardWidget,
  ReportDefinition,
  ReportObject,
  ReportResult,
  ReportSummary,
  FieldCatalogObject,
  ObjectDefinition,
  ObjectDefinitionBody,
  ObjectsResponse,
  AppBusiness,
  BusinessSaver,
  AppUser,
  AppUserCounts,
  AppUserDetail,
  AppUserPatch,
  BusinessCounts,
  BusinessPatch,
  RecordPage,
  IntegrationInfo,
  SupportTicket,
  TicketCounts,
  TicketStatus,
  RoleBody,
  WorkspaceAdminMember,
  WorkspaceAdminOptions,
  WorkspaceInviteBody,
  WorkspaceRole,
  AccessCatalog,
  AccessWorkspaceOption,
  AddMembershipBody,
  CreateUserBody,
  CreateUserResult,
  GiveLoginBody,
  GiveLoginResult,
  MembershipAccessBody,
  PermissionSet,
  PermissionSetBody,
  WorkspaceContext,
  WorkspaceDashboard,
  AuditEntry,
  AuthStep,
  Capabilities,
  ConvertBody,
  ConvertResult,
  FieldCreateBody,
  StageSettings,
  StageSettingItem,
  FieldUpdateBody,
  Invitation,
  InvitationPreview,
  InviteBody,
  Layout,
  LookupTarget,
  LookupValue,
  ObjectKey,
  ObjectMeta,
  ObjectRules,
  Page,
  ProductCreateBody,
  ProductDetail,
  ProductSummary,
  ProductUpdateBody,
  ProvisionBody,
  ProvisionResult,
  RecordDetail,
  RecordListParams,
  RecordRow,
  UserDetail,
  UserSummary,
  UserUpdateBody,
  WorkspaceDetail,
  WorkspaceSummary,
  WorkspaceUpdateBody,
  Me,
  MfaConfirmation,
  MfaEnrollment,
  NextStep,
  OwnerDashboard,
  SessionInfo
, InstalledApp } from './types';

export interface LoginBody {
  identifier: string;
  password: string;
  audience: 'owner' | 'workspace';
  workspaceCode?: string;
}

export interface RcPendingItem {
  registrationId: string;
  registration: string;
  assetId: string;
  vehicle: string;
  chassis?: string;
  customer?: string;
  dueDate?: string;
  owner?: string;
  overdue: boolean;
}
export interface RcPending {
  count: number;
  overdue: number;
  items: RcPendingItem[];
}

export const authApi = {
  login: (body: LoginBody) => api<AuthStep>('/auth/login', { method: 'POST', body: { ...body, tenant: signInTenant() || undefined } }),
  /** Email a 6-digit sign-in code. Always "sent" (never reveals whether the address has an account). */
  requestOtp: (body: { identifier: string; audience: 'owner' | 'workspace' }) =>
    api<{ sent: boolean; expiresIn: number; channel: 'email'; devCode?: string }>('/auth/otp/request', { method: 'POST', body: { ...body, tenant: signInTenant() || undefined } }),
  verifyOtp: (body: { identifier: string; code: string; audience: 'owner' | 'workspace' }) =>
    api<AuthStep>('/auth/otp/verify', { method: 'POST', body: { ...body, tenant: signInTenant() || undefined } }),
  /** Self sign-up (only products whose setup allows it): email a code, then create the account. */
  requestSignup: (body: { product: string; name: string; email: string; invite?: string }) =>
    api<{ sent: boolean; expiresIn: number; devCode?: string }>('/auth/signup/request', { method: 'POST', body }),
  completeSignup: (body: { product: string; name: string; email: string; code: string; password?: string; invite?: string }) =>
    api<AuthStep>('/auth/signup/verify', { method: 'POST', body }),
  /** What a product's invite link joins (D-83). */
  inviteLink: (token: string) => api<{ product: string; name: string; domains: string[] }>(`/auth/join/${enc(token)}`),
  logout: () => api<void>('/auth/logout', { method: 'POST' }),
  /** Signed in on another device of the same kind (D-208): which one, and the choice. */
  deviceCheck: () => api<{ kind: string; kindName: string; here: string; others: { label: string; signedInAt: string; lastSeenAt: string }[] }>('/auth/device-check'),
  keepThisDevice: () => api<unknown>('/auth/device-check', { method: 'POST', body: { action: 'replace' } }),
  cancelThisDevice: () => api<void>('/auth/device-check', { method: 'POST', body: { action: 'cancel' } }),
  logoutAll: () => api<void>('/auth/logout-all', { method: 'POST' }),
  verifyMfa: (code: string) => api<NextStep>('/auth/mfa/verify', { method: 'POST', body: { code } }),
  enrollMfa: () => api<MfaEnrollment>('/auth/mfa/enroll', { method: 'POST', body: {} }),
  confirmMfa: (code: string) => api<MfaConfirmation>('/auth/mfa/confirm', { method: 'POST', body: { code } }),
  forgotPassword: (identifier: string) => api<{ message: string }>('/auth/password/forgot', { method: 'POST', body: { identifier } }),
  resetPassword: (token: string, password: string) =>
    api<{ message: string }>('/auth/password/reset', { method: 'POST', body: { token, password } }),
  changePassword: (currentPassword: string, newPassword: string) =>
    api<NextStep>('/auth/password/change', { method: 'POST', body: { currentPassword, newPassword } })
};

export const meApi = {
  me: () => api<Me>('/me'),
  capabilities: () => api<Capabilities>('/capabilities'),
  sessions: () => api<{ data: SessionInfo[] }>('/me/sessions').then((r) => r.data),
  revokeSession: (id: string) => api<void>(`/me/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' })
};

function qs(params: object = {}): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

const enc = encodeURIComponent;

export const platformApi = {
  dashboard: (params: { product?: string; app?: string } = {}) => api<OwnerDashboard>(`/platform/dashboard${qs(params)}`),
  /** Every app installed in every product (D-73). */
  apps: (params: { product?: string; app?: string } = {}) => api<{ data: InstalledApp[] }>(`/platform/apps${qs(params)}`).then((r) => r.data),
  /** Self-serve businesses with their applicant (D-161); `leadId` finds the one a lead is for. */
  applications: (params: { status?: string; leadId?: string } = {}) =>
    api<{ data: Application[] }>(`/platform/applications${qs(params)}`).then((r) => r.data),
  approve: (workspaceId: string, body: ApproveBody = {}) =>
    api<{ approved: boolean; application?: Application; notified: Record<'email' | 'sms' | 'whatsapp', string> }>(
      `/platform/applications/${enc(workspaceId)}/approve`,
      { method: 'POST', body }
    ),
  /** Converting one of the owner's leads is approving it on a plan (D-180). */
  approveLead: (leadId: string, body: ApproveBody & { plan: BillingPeriod }) =>
    api<{ approved: boolean; application?: Application; notified: Record<'email' | 'sms' | 'whatsapp', string> }>(
      `/platform/leads/${enc(leadId)}/approve`,
      { method: 'POST', body }
    ),
  /** Products: one per person who created businesses, with how many apps they run. */
  customers: () => api<{ data: Customer[] }>('/platform/customers').then((r) => r.data),
  customer: (id: string) => api<{ customer: Customer; apps: Application[] }>(`/platform/customers/${enc(id)}`),
  /** The person behind a platform-CRM lead, contact or account and their businesses (D-162). */
  recordBusinesses: (object: string, id: string) =>
    api<{
      person: { id: string; name: string; phone: string; email: string } | null;
      apps: Application[];
      memberOf: Array<{ name: string; slug: string; display: string; role: string; members: number; loginUrl: string }>;
    }>(`/platform/records/${enc(object)}/${enc(id)}/businesses`)
};

/** Approving on a plan (D-172): paid to the owner offline, or to be paid online by them. */
export interface ApproveBody {
  plan?: BillingPeriod;
  payment?: 'offline' | 'online';
  method?: 'cash' | 'upi' | 'bank' | 'cheque';
  amount?: number;
  reference?: string;
}

export interface Application {
  workspaceId: string;
  name: string;
  code: string;
  display: string;
  status: string;
  leadId: string | null;
  createdAt: string;
  approvedAt: string | null;
  members: number;
  industry: string;
  teamSize: string;
  taxId: string;
  loginUrl: string;
  ownerId: string | null;
  ownerName: string;
  ownerPhone: string;
  /** The plan asked for (or approved on), and how long the applicant is paid for (D-172). */
  plan: string;
  paidUntil?: string;
}

export interface Customer {
  id: string;
  name: string;
  phone: string;
  email: string;
  apps: number;
  active: number;
  pending: number;
  members: number;
  createdAt: string;
}

export const productsApi = {
  list: (params: { q?: string; status?: string } = {}) => api<Page<ProductSummary>>(`/platform/products${qs(params)}`),
  get: (id: string) => api<ProductDetail>(`/platform/products/${enc(id)}`),
  create: (body: ProductCreateBody) => api<ProductDetail>('/platform/products', { method: 'POST', body }),
  update: (id: string, body: ProductUpdateBody) => api<ProductDetail>(`/platform/products/${enc(id)}`, { method: 'PATCH', body }),
  publish: (id: string) => api<ProductDetail>(`/platform/products/${enc(id)}/publish`, { method: 'POST', body: {} }),
  archive: (id: string) => api<ProductDetail>(`/platform/products/${enc(id)}/archive`, { method: 'POST', body: {} }),
  restore: (id: string) => api<ProductDetail>(`/platform/products/${enc(id)}/restore`, { method: 'POST', body: {} })
};

export const workspacesApi = {
  list: (params: { q?: string; status?: string; product?: string; app?: string } = {}) => api<Page<WorkspaceSummary>>(`/platform/workspaces${qs(params)}`),
  get: (id: string) => api<WorkspaceDetail>(`/platform/workspaces/${enc(id)}`),
  /** Idempotent (PRD OWN-02): the same key never creates a second workspace. */
  provision: (body: ProvisionBody, idempotencyKey: string) =>
    api<ProvisionResult>('/platform/workspaces', { method: 'POST', body, headers: { 'Idempotency-Key': idempotencyKey } }),
  update: (id: string, body: WorkspaceUpdateBody) => api<WorkspaceDetail>(`/platform/workspaces/${enc(id)}`, { method: 'PATCH', body }),
  assignProduct: (id: string, productId: string) =>
    api<WorkspaceDetail>(`/platform/workspaces/${enc(id)}/products`, { method: 'POST', body: { productId } }),
  updateProduct: (id: string, productId: string, body: { status?: 'active' | 'suspended'; configVersion?: number }) =>
    api<WorkspaceDetail>(`/platform/workspaces/${enc(id)}/products/${enc(productId)}`, { method: 'PATCH', body }),
  invite: (id: string, body: InviteBody) => api<Invitation>(`/platform/workspaces/${enc(id)}/invitations`, { method: 'POST', body }),
  resendInvite: (id: string, invitationId: string) =>
    api<Invitation>(`/platform/workspaces/${enc(id)}/invitations/${enc(invitationId)}/resend`, { method: 'POST', body: {} }),
  revokeInvite: (id: string, invitationId: string) =>
    api<void>(`/platform/workspaces/${enc(id)}/invitations/${enc(invitationId)}/revoke`, { method: 'POST', body: {} })
};

export const invitationsApi = {
  preview: (token: string) => api<InvitationPreview>(`/invitations/preview${qs({ token })}`),
  accept: (body: { token: string; password: string; displayName?: string }) =>
    api<AuthStep>('/invitations/accept', { method: 'POST', body })
};

export const usersApi = {
  list: (params: { q?: string; status?: string; limit?: number; offset?: number; product?: string; app?: string; scope?: 'team' | 'all' } = {}) => api<Page<UserSummary>>(`/platform/users${qs(params)}`),
  get: (id: string) => api<UserDetail>(`/platform/users/${enc(id)}`),
  update: (id: string, body: UserUpdateBody) => api<UserDetail>(`/platform/users/${enc(id)}`, { method: 'PATCH', body }),
  sendPasswordReset: (id: string) =>
    api<{ message: string; devResetUrl?: string }>(`/platform/users/${enc(id)}/password-reset`, { method: 'POST', body: {} }),
  revokeSessions: (id: string) => api<UserDetail>(`/platform/users/${enc(id)}/revoke-sessions`, { method: 'POST', body: {} }),
  resetMfa: (id: string) => api<UserDetail>(`/platform/users/${enc(id)}/reset-mfa`, { method: 'POST', body: {} }),
  updateMembership: (id: string, membershipId: string, body: MembershipAccessBody) =>
    api<UserDetail>(`/platform/users/${enc(id)}/memberships/${enc(membershipId)}`, { method: 'PATCH', body }),
  addMembership: (id: string, body: AddMembershipBody) => api<UserDetail>(`/platform/users/${enc(id)}/memberships`, { method: 'POST', body }),
  /** Owner creates a user directly (temporary password or invitation). */
  create: (body: CreateUserBody) => api<CreateUserResult>('/platform/users', { method: 'POST', body })
};

export const accessApi = {
  catalog: () => api<AccessCatalog>('/platform/access/catalog'),
  /** Fields of every object switched on in a workspace (for field access). */
  fieldCatalog: (workspaceId: string) => api<{ data: FieldCatalogObject[] }>(`/platform/workspaces/${enc(workspaceId)}/fields`).then((r) => r.data),
  /** Every workspace (platform first) with its products and permission sets — feeds the pickers. */
  workspaces: () => api<{ data: AccessWorkspaceOption[] }>('/platform/access/workspaces').then((r) => r.data),
  permissionSets: (workspaceId: string) =>
    api<{ data: PermissionSet[] }>(`/platform/workspaces/${enc(workspaceId)}/permission-sets`).then((r) => r.data),
  createPermissionSet: (workspaceId: string, body: PermissionSetBody) =>
    api<PermissionSet>(`/platform/workspaces/${enc(workspaceId)}/permission-sets`, { method: 'POST', body }),
  updatePermissionSet: (id: string, body: Partial<PermissionSetBody>) =>
    api<PermissionSet>(`/platform/permission-sets/${enc(id)}`, { method: 'PATCH', body }),
  deletePermissionSet: (id: string) => api<void>(`/platform/permission-sets/${enc(id)}`, { method: 'DELETE' }),
  roles: (workspaceId: string) => api<{ data: WorkspaceRole[] }>(`/platform/workspaces/${enc(workspaceId)}/roles`).then((r) => r.data),
  createRole: (workspaceId: string, body: RoleBody) =>
    api<WorkspaceRole>(`/platform/workspaces/${enc(workspaceId)}/roles`, { method: 'POST', body }),
  updateRole: (id: string, body: Partial<RoleBody>) => api<WorkspaceRole>(`/platform/roles/${enc(id)}`, { method: 'PATCH', body }),
  /** Custom roles only; 409 role_in_use while assigned. */
  deleteRole: (id: string) => api<void>(`/platform/roles/${enc(id)}`, { method: 'DELETE' }),
  /** Built-in roles only: back to the default permissions. */
  resetRole: (id: string) => api<WorkspaceRole>(`/platform/roles/${enc(id)}/reset`, { method: 'POST', body: {} }),
  /** Give the person behind a lead / account / contact a login (uses the record's name and email). */
  giveLogin: (object: ObjectKey, id: string, body: GiveLoginBody) =>
    api<GiveLoginResult>(`/platform/crm/${object}/${enc(id)}/login`, { method: 'POST', body })
};

/** The member-facing workspace app at /crm/w/:ws. */
export const workspaceApi = {
  context: (code: string, app?: string) => api<WorkspaceContext>(`/w/${enc(code)}/context${qs({ app })}`),
  dashboard: (code: string) => api<WorkspaceDashboard>(`/w/${enc(code)}/dashboard`),
  /** Vehicles sold whose RC number isn't in yet (D-205). */
  rcPending: (code: string) => api<RcPending>(`/w/${enc(code)}/rc-pending`)
};

/**
 * Record engine client. `prefix` is '/platform' for the owner's Platform CRM or
 * `/w/<code>` for a workspace member (server enforces their permissions).
 */
export interface UpcomingTile {
  key: string;
  label: string;
  items: number;
  customers: number;
  range?: string;
}
export interface UpcomingSummary {
  tiles: UpcomingTile[];
  missingDueDate: number;
  timezone: string;
  today: string;
  note: string;
}
export interface UpcomingRow {
  id: string;
  code: string;
  title: string;
  status: string;
  kind: string;
  dueDate: string;
  daysLeft: number;
  contactId?: string;
  customer: string;
  phone?: string;
  accountId?: string;
  assetId?: string;
  asset?: string;
  owner?: string;
  lastOutcome?: string;
  nextActionAt?: string;
  claimedBy?: string;
  claimedUntil?: string;
  version: number;
}
export interface ChecklistStep {
  id: string;
  name: string;
  done: boolean;
  required: boolean;
  doneBy?: string;
  doneAt?: string;
  version: number;
}
export interface RecordChecklist {
  id: string;
  name: string;
  stage: string;
  steps: ChecklistStep[];
}

export interface WebForm {
  id: string;
  name: string;
  heading: string;
  intro: string;
  fields: string[];
  ownerId: string;
  ownerName: string;
  consentText: string;
  thankYou: string;
  active: boolean;
  submissions: number;
  lastSubmissionAt?: string;
  url: string;
  embed: string;
}
export type WebFormBody = Pick<WebForm, 'name' | 'heading' | 'intro' | 'fields' | 'ownerId' | 'consentText' | 'thankYou' | 'active'>;
export interface WebFormList {
  data: WebForm[];
  fields: Array<{ Key: string; Label: string; Type: string }>;
}

export interface LoginPolicy {
  ipRanges: string[];
  sessionHours: number | null;
  updatedAt?: string;
  yourIp?: string;
}

export type RuleBody = { name: string; message: string; field: string; filter: unknown; active?: boolean };

// Closing a lead or deal as lost needs the reason (D-177): wherever it happens — the form, a
// list, the board — the app asks for it in a popup and sends it with the change.
type LostReasonPrompt = (object: ObjectKey) => Promise<string | null>;
let lostReasonPrompt: LostReasonPrompt | null = null;
export function setLostReasonPrompt(fn: LostReasonPrompt | null) {
  lostReasonPrompt = fn;
}
async function withLostReason(object: ObjectKey, values: Record<string, unknown>) {
  const lost = (object === 'leads' && values.status === 'lost') || (object === 'opportunities' && values.status === 'closed_lost');
  const given = typeof values.lostReason === 'string' && values.lostReason.trim() !== '';
  if (!lost || given || !lostReasonPrompt) return values;
  const reason = await lostReasonPrompt(object);
  if (!reason) {
    throw new ApiError(422, 'validation_failed', 'Not changed: closing as lost needs the reason.', { lostReason: 'Tell us why it was lost.' });
  }
  return { ...values, lostReason: reason };
}

export function recordsApiFor(prefix: string) {
  return {
  meta: (object: ObjectKey) => api<ObjectMeta>(`${prefix}/crm/meta/${object}`),
  /** Every field, whatever the viewer's field access (page-layout editing). */
  layoutMeta: (object: ObjectKey) => api<ObjectMeta>(`${prefix}/crm/meta/${object}?purpose=layout`),
  saveLayout: (object: ObjectKey, layout: Layout) => api<ObjectMeta>(`${prefix}/crm/meta/${object}/layout`, { method: 'PUT', body: layout }),
  resetLayout: (object: ObjectKey) => api<ObjectMeta>(`${prefix}/crm/meta/${object}/layout/reset`, { method: 'POST', body: {} }),
  createField: (object: ObjectKey, body: FieldCreateBody) => api<ObjectMeta>(`${prefix}/crm/meta/${object}/fields`, { method: 'POST', body }),
  updateField: (object: ObjectKey, key: string, body: FieldUpdateBody) =>
    api<ObjectMeta>(`${prefix}/crm/meta/${object}/fields/${enc(key)}`, { method: 'PATCH', body }),
  deleteField: (object: ObjectKey, key: string) => api<ObjectMeta>(`${prefix}/crm/meta/${object}/fields/${enc(key)}`, { method: 'DELETE' }),
  rules: (object: ObjectKey) => api<ObjectRules>(`${prefix}/crm/meta/${object}/rules`),
  /** The business's own lead statuses / deal stages (D-182). */
  stages: (object: ObjectKey) => api<StageSettings>(`${prefix}/crm/meta/${object}/stages`),
  saveStages: (object: ObjectKey, stages: StageSettingItem[]) =>
    api<StageSettings>(`${prefix}/crm/meta/${object}/stages`, { method: 'PUT', body: { stages } }),
  createRule: (object: ObjectKey, body: RuleBody) => api<ObjectRules>(`${prefix}/crm/meta/${object}/rules`, { method: 'POST', body }),
  updateRule: (object: ObjectKey, id: string, body: Partial<RuleBody>) =>
    api<ObjectRules>(`${prefix}/crm/meta/${object}/rules/${enc(id)}`, { method: 'PATCH', body }),
  deleteRule: (object: ObjectKey, id: string) => api<ObjectRules>(`${prefix}/crm/meta/${object}/rules/${enc(id)}`, { method: 'DELETE' }),
  saveDefaults: (object: ObjectKey, defaults: Record<string, unknown>) =>
    api<ObjectRules>(`${prefix}/crm/meta/${object}/defaults`, { method: 'PUT', body: { defaults } }),

  list: (object: ObjectKey, params: RecordListParams = {}) => api<RecordPage>(`${prefix}/crm/${object}${qs(params)}`),
  get: (object: ObjectKey, id: string) => api<RecordDetail>(`${prefix}/crm/${object}/${enc(id)}`),
  create: async (object: ObjectKey, values: Record<string, unknown>) =>
    api<RecordRow>(`${prefix}/crm/${object}`, { method: 'POST', body: { values: await withLostReason(object, values) } }),
  update: async (object: ObjectKey, id: string, values: Record<string, unknown>, expectedVersion: number) =>
    api<RecordRow>(`${prefix}/crm/${object}/${enc(id)}`, { method: 'PATCH', body: { values: await withLostReason(object, values), expectedVersion } }),
  remove: (object: ObjectKey, id: string) => api<void>(`${prefix}/crm/${object}/${enc(id)}`, { method: 'DELETE' }),
  convertLead: (id: string, body: ConvertBody, idempotencyKey: string) =>
    api<ConvertResult>(`${prefix}/crm/leads/${enc(id)}/convert`, { method: 'POST', body, headers: { 'Idempotency-Key': idempotencyKey } }),
  /** ctx: the account / contact already chosen on the form — their records are listed first. */
  lookup: (target: LookupTarget, q = '', ctx: { accountId?: string; contactId?: string } = {}) =>
    api<{ data: LookupValue[] }>(`${prefix}/lookup/${target}${qs({ q, ...ctx })}`).then((r) => r.data),
  /** What a chosen record links to (a contact's account, an asset's owner…), to fill the rest of a form. */
  lookupRelated: (target: LookupTarget, id: string) =>
    api<{ lookups: Record<string, LookupValue> }>(`${prefix}/lookup/${target}/${enc(id)}/related`).then((r) => r.lookups),

  // Lists: grouped boards, bulk actions, recycle bin, CSV, merge.
  groups: (object: ObjectKey, params: RecordListParams & { field: string }) =>
    api<{ field: string; groups: RecordGroup[] }>(`${prefix}/crm/${object}/groups${qs(params)}`),
  bulk: (object: ObjectKey, body: { action: 'update' | 'delete' | 'restore' | 'destroy'; values?: Record<string, unknown>; query: BulkQuery }) =>
    api<BulkResult>(`${prefix}/crm/${object}/bulk`, { method: 'POST', body }),
  restore: (object: ObjectKey, id: string) => api<RecordRow>(`${prefix}/crm/${object}/${enc(id)}/restore`, { method: 'POST', body: {} }),
  exportUrl: (object: ObjectKey, params: RecordListParams & { columns?: string }) => `${API_BASE}${prefix}/crm/${object}/export${qs(params)}`,
  importRows: (object: ObjectKey, body: { rows: string[][]; mapping: string[]; mode: 'create' | 'upsert' | 'update'; matchField?: string; dryRun: boolean }) =>
    api<ImportResult>(`${prefix}/crm/${object}/import`, { method: 'POST', body }),
  duplicates: (object: ObjectKey, id: string) =>
    api<{ data: Array<{ id: string; code?: string; title: string }> }>(`${prefix}/crm/${object}/${enc(id)}/duplicates`).then((r) => r.data),
  merge: (object: ObjectKey, body: { primaryId: string; duplicateIds: string[]; values?: Record<string, unknown> }) =>
    api<RecordRow>(`${prefix}/crm/${object}/merge`, { method: 'POST', body }),

  // Saved views.
  views: (object: ObjectKey) => api<{ data: SavedView[]; canShare: boolean }>(`${prefix}/crm/${object}/views`),
  createView: (object: ObjectKey, body: Partial<Pick<SavedView, 'name' | 'kind' | 'visibility' | 'definition'>>) =>
    api<SavedView>(`${prefix}/crm/${object}/views`, { method: 'POST', body }),
  updateView: (object: ObjectKey, id: string, body: Partial<Pick<SavedView, 'name' | 'kind' | 'visibility' | 'definition' | 'position'>>) =>
    api<SavedView>(`${prefix}/crm/${object}/views/${enc(id)}`, { method: 'PATCH', body }),
  deleteView: (object: ObjectKey, id: string) => api<void>(`${prefix}/crm/${object}/views/${enc(id)}`, { method: 'DELETE' }),

  // Record page: timeline, notes, files, email.
  timeline: (object: ObjectKey, id: string, params: { before?: string; kind?: string; limit?: number } = {}) =>
    api<{ data: TimelineItem[]; next?: string }>(`${prefix}/crm/${object}/${enc(id)}/timeline${qs(params)}`),
  addNote: (object: ObjectKey, id: string, body: { body: string; kind?: 'note' | 'call' }) =>
    api<{ ok: boolean }>(`${prefix}/crm/${object}/${enc(id)}/notes`, { method: 'POST', body }),
  deleteTimelineItem: (itemId: string) => api<void>(`${prefix}/timeline/${enc(itemId)}`, { method: 'DELETE' }),
  files: (object: ObjectKey, id: string) => api<{ data: FileInfo[] }>(`${prefix}/crm/${object}/${enc(id)}/files`).then((r) => r.data),
  uploadFile: (object: ObjectKey, id: string, file: File, field?: string, docType?: string, extra?: { category?: string; cover?: boolean }) =>
    uploadForm<FileInfo>(`${prefix}/crm/${object}/${enc(id)}/files`, file, field, docType, 'POST', extra),
  updateFile: (fileId: string, body: { docType?: string; verified?: boolean; category?: string; cover?: boolean }) => api<void>(`${prefix}/files/${enc(fileId)}`, { method: 'PATCH', body }),
  /** A new version in the same place; the old file and its links are erased (D-197). */
  replaceFile: (fileId: string, file: File) => uploadForm<FileInfo>(`${prefix}/files/${enc(fileId)}`, file, undefined, undefined, 'PUT'),
  /** A link to send a customer, valid for `days` (1–30). */
  shareFile: (fileId: string, body: { days?: number; mode?: 'preview' | 'download' } = {}) =>
    api<{ url: string; mode: string; expiresAt: string }>(`${prefix}/files/${enc(fileId)}/share`, { method: 'POST', body }),
  fileUrl: (fileId: string, inline = false) => `${API_BASE}${prefix}/files/${enc(fileId)}${inline ? '?inline=1' : ''}`,
  deleteFile: (fileId: string) => api<void>(`${prefix}/files/${enc(fileId)}`, { method: 'DELETE' }),
  sendEmail: (object: ObjectKey, id: string, body: { to: string[]; cc?: string[]; subject?: string; body?: string; html?: string; mailboxId?: string; replyTo?: string }) =>
    api<{ id: string; status: string }>(`${prefix}/crm/${object}/${enc(id)}/email`, { method: 'POST', body }),
  emailThreads: (object: ObjectKey, id: string) => api<{ data: EmailThread[] }>(`${prefix}/crm/${object}/${enc(id)}/emails`).then((r) => r.data),
  sendCommunication: (id: string, body: { mailboxId?: string; to?: string[] } = {}) =>
    api<RecordRow>(`${prefix}/crm/communications/${enc(id)}/send`, { method: 'POST', body }),

  // Everywhere: search, favorites, notifications, live stream.
  search: (q: string, limit = 5) => api<{ data: SearchGroup[] }>(`${prefix}/search${qs({ q, limit })}`).then((r) => r.data),
  favorites: () => api<{ data: Favorite[] }>(`${prefix}/favorites`).then((r) => r.data),
  addFavorite: (body: { kind: 'record' | 'view'; object: ObjectKey; targetId: string }) =>
    api<{ data: Favorite[] }>(`${prefix}/favorites`, { method: 'POST', body }).then((r) => r.data),
  removeFavorite: (idOrTarget: string) => api<{ data: Favorite[] }>(`${prefix}/favorites/${enc(idOrTarget)}`, { method: 'DELETE' }).then((r) => r.data),
  notifications: (params: NotificationFilter = {}) => api<NotificationInbox>(`${prefix}/notifications${qs(params)}`),
  // Read and clear answer with the list for the same filter, so the open tab stays put.
  readNotifications: (body: { ids?: number[]; all?: boolean }, params: NotificationFilter = {}) =>
    api<NotificationInbox>(`${prefix}/notifications/read${qs(params)}`, { method: 'POST', body }),
  clearNotifications: (body: { ids?: number[]; all?: boolean }, params: NotificationFilter = {}) =>
    api<NotificationInbox>(`${prefix}/notifications/clear${qs(params)}`, { method: 'POST', body }),
  streamUrl: () => `${API_BASE}${prefix}/stream`
  };
}

export interface BulkQuery {
  ids?: string[];
  filter?: FilterNode;
  q?: string;
  status?: string;
  workspace?: string;
  app?: string;
}

/** multipart upload with the CSRF header (fetch; the JSON client can't send files). */
async function uploadForm<T>(path: string, file: File, field?: string, docType?: string, method: 'POST' | 'PUT' = 'POST', extra?: { category?: string; cover?: boolean }): Promise<T> {
  file = await photoAsJpeg(file);
  const fd = new FormData();
  fd.append('file', file);
  if (field) fd.append('field', field);
  if (docType) fd.append('docType', docType);
  if (extra?.category) fd.append('category', extra.category);
  if (extra?.cover) fd.append('cover', 'true');
  const token = document.cookie.split('; ').find((c) => c.startsWith('crm_csrf='))?.split('=')[1] ?? '';
  const res = await fetch(API_BASE + path, { method, body: fd, credentials: 'same-origin', headers: { 'X-CSRF-Token': decodeURIComponent(token), Accept: 'application/json' } });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.code ?? `http_${res.status}`, data?.message ?? 'Upload failed.', data?.fieldErrors ?? {}, data?.requestId);
  return data as T;
}

export const recordsApi = recordsApiFor('/platform');
export type RecordsApi = ReturnType<typeof recordsApiFor>;

export const auditApi = {
  list: (params: { limit?: number; before?: number; entityId?: string } = {}) =>
    api<{ data: AuditEntry[]; nextBefore?: number }>(`/platform/audit${qs(params)}`)
};


/**
 * Delegated administration inside a workspace (/crm/w/:ws/settings/access). The server
 * rejects anything beyond the caller's own access with 403 code `exceeds_your_access`.
 */
export function workspaceAdminApi(code: string) {
  const base = `/w/${enc(code)}/admin`;
  return {
    options: () => api<WorkspaceAdminOptions>(`${base}/options`),
    fieldCatalog: () => api<{ data: FieldCatalogObject[] }>(`/w/${enc(code)}/access/fields`).then((r) => r.data),
    members: () => api<{ data: WorkspaceAdminMember[]; invitations: Invitation[] }>(`${base}/members`),
    invite: (body: WorkspaceInviteBody) =>
      api<{ identityId: string; membershipId: string; invitation?: Invitation; existingLogin?: boolean }>(`${base}/members`, { method: 'POST', body }),
    updateMember: (membershipId: string, body: MembershipAccessBody) =>
      api<WorkspaceAdminMember>(`${base}/members/${enc(membershipId)}`, { method: 'PATCH', body }),
    createRole: (body: RoleBody) => api<WorkspaceRole>(`${base}/roles`, { method: 'POST', body }),
    updateRole: (id: string, body: Partial<RoleBody>) => api<WorkspaceRole>(`${base}/roles/${enc(id)}`, { method: 'PATCH', body }),
    deleteRole: (id: string) => api<void>(`${base}/roles/${enc(id)}`, { method: 'DELETE' }),
    createPermissionSet: (body: PermissionSetBody) => api<PermissionSet>(`${base}/permission-sets`, { method: 'POST', body }),
    updatePermissionSet: (id: string, body: Partial<PermissionSetBody>) =>
      api<PermissionSet>(`${base}/permission-sets/${enc(id)}`, { method: 'PATCH', body }),
    deletePermissionSet: (id: string) => api<void>(`${base}/permission-sets/${enc(id)}`, { method: 'DELETE' })
  };
}
export type WorkspaceAdminApi = ReturnType<typeof workspaceAdminApi>;

/** Support tickets of a workspace connected to an app (members need ticket read / update). */
export function workspaceSupportApi(code: string) {
  const base = `/w/${enc(code)}/support/tickets`;
  return {
    list: (params: { q?: string; status?: TicketStatus | '' } = {}) =>
      api<{ data: SupportTicket[]; counts: TicketCounts }>(`${base}${qs(params)}`),
    get: (id: string) => api<SupportTicket>(`${base}/${enc(id)}`),
    /** Reply and/or change status; the app user sees the reply in the app right away. */
    update: (id: string, body: { status?: TicketStatus; reply?: string }) =>
      api<SupportTicket>(`${base}/${enc(id)}`, { method: 'PATCH', body })
  };
}

/** Reports & dashboards of a project; they always run as the signed-in viewer. */
export function reportsApi(code: string) {
  const base = `/w/${enc(code)}`;
  type ReportBody = { name?: string; description?: string; object?: string; definition?: ReportDefinition };
  type WidgetBody = Pick<DashboardWidget, 'reportId' | 'chart' | 'size'>;
  return {
    objects: () => api<{ data: ReportObject[] }>(`${base}/reports/objects`).then((r) => r.data),
    run: (object: string, definition: ReportDefinition) => api<ReportResult>(`${base}/reports/run`, { method: 'POST', body: { object, definition } }),
    list: () => api<{ data: ReportSummary[] }>(`${base}/reports`).then((r) => r.data),
    get: (id: string) => api<ReportSummary>(`${base}/reports/${enc(id)}`),
    result: (id: string) => api<ReportResult>(`${base}/reports/${enc(id)}/result`),
    create: (body: ReportBody) => api<ReportSummary>(`${base}/reports`, { method: 'POST', body }),
    update: (id: string, body: ReportBody) => api<ReportSummary>(`${base}/reports/${enc(id)}`, { method: 'PATCH', body }),
    remove: (id: string) => api<void>(`${base}/reports/${enc(id)}`, { method: 'DELETE' }),
    dashboards: () => api<{ data: DashboardSummary[] }>(`${base}/dashboards`).then((r) => r.data),
    dashboard: (id: string) => api<DashboardDetail>(`${base}/dashboards/${enc(id)}`),
    createDashboard: (body: { name: string; description?: string; widgets?: WidgetBody[] }) =>
      api<DashboardDetail>(`${base}/dashboards`, { method: 'POST', body }),
    updateDashboard: (id: string, body: { name?: string; description?: string; widgets?: WidgetBody[] }) =>
      api<DashboardDetail>(`${base}/dashboards/${enc(id)}`, { method: 'PATCH', body }),
    removeDashboard: (id: string) => api<void>(`${base}/dashboards/${enc(id)}`, { method: 'DELETE' })
  };
}

/** Objects defined as data: standard objects behind modules and the owner's custom objects. */
/** Object builder API: '/platform' (owner, every object) or '/w/{code}' (a product's own objects, D-79). */
export function objectsApiFor(prefix: string) {
  const base = `${prefix}/objects`;
  return {
    list: () => api<ObjectsResponse>(base),
    get: (key: string) => api<ObjectDefinition>(`${base}/${enc(key)}`),
    create: (body: ObjectDefinitionBody) => api<ObjectDefinition>(base, { method: 'POST', body }),
    update: (key: string, body: ObjectDefinitionBody) => api<ObjectDefinition>(`${base}/${enc(key)}`, { method: 'PATCH', body }),
    archive: (key: string) => api<ObjectDefinition>(`${base}/${enc(key)}/archive`, { method: 'POST', body: {} }),
    restore: (key: string) => api<ObjectDefinition>(`${base}/${enc(key)}/restore`, { method: 'POST', body: {} })
  };
}
export const objectsApi = objectsApiFor('/platform');

/** The connected app's own data (Business Card Snap), edited in place. */
export function workspaceAppApi(code: string) {
  const base = `/w/${enc(code)}/app`;
  return {
    users: (params: { q?: string; filter?: string } = {}) => api<{ data: AppUser[]; counts: AppUserCounts }>(`${base}/users${qs(params)}`),
    user: (id: string) => api<AppUserDetail>(`${base}/users/${enc(id)}`),
    updateUser: (id: string, body: AppUserPatch) => api<AppUserDetail>(`${base}/users/${enc(id)}`, { method: 'PATCH', body }),
    deleteUser: (id: string) => api<void>(`${base}/users/${enc(id)}`, { method: 'DELETE' }),
    businesses: (params: { q?: string; filter?: string } = {}) =>
      api<{ data: AppBusiness[]; counts: BusinessCounts }>(`${base}/businesses${qs(params)}`),
    business: (id: string) => api<AppBusiness>(`${base}/businesses/${enc(id)}`),
    updateBusiness: (id: string, body: BusinessPatch) => api<AppBusiness>(`${base}/businesses/${enc(id)}`, { method: 'PATCH', body }),
    deleteBusiness: (id: string) => api<void>(`${base}/businesses/${enc(id)}`, { method: 'DELETE' }),
    savers: (id: string) => api<{ data: BusinessSaver[] }>(`${base}/businesses/${enc(id)}/savers`).then((r) => r.data),
    /** URL for an <img>; `v` busts the cache after an upload. */
    cardImageUrl: (id: string, side: 'front' | 'back', v?: string) =>
      `${API_BASE}${base}/businesses/${enc(id)}/card-image?side=${side}${v ? `&v=${encodeURIComponent(v)}` : ''}`,
    uploadCardImage: (id: string, side: 'front' | 'back', imageData: string) =>
      api<AppBusiness>(`${base}/businesses/${enc(id)}/card-image`, { method: 'PUT', body: { side, imageData } }),
    categories: () => api<{ data: Array<{ id: string; name: string }> }>(`${base}/categories`).then((r) => r.data),
    ticket: (id: string) => api<TicketThread>(`${base}/tickets/${enc(id)}`),
    replyTicket: (id: string, body: string) => api<TicketThread>(`${base}/tickets/${enc(id)}/messages`, { method: 'POST', body: { body } })
  };
}

export const integrationsApi = {
  list: () => api<{ data: IntegrationInfo[] }>('/platform/integrations').then((r) => r.data),
  sync: (key: string) => api<IntegrationInfo>(`/platform/integrations/${enc(key)}/sync`, { method: 'POST', body: {} })
};
/** Product-level tools inside /w/<code>: developer, workflows, email, campaigns, teams, SSO. */
export function workspaceToolsApi(code: string) {
  const base = `/w/${enc(code)}`;
  return {
    apiKeys: () => api<ApiKeysResponse>(`${base}/developer/api-keys`),
    createApiKey: (body: { name: string; access: 'full' | 'permission_set'; permissionSetId?: string; expiresInDays?: number }) =>
      api<ApiKey>(`${base}/developer/api-keys`, { method: 'POST', body }),
    revokeApiKey: (id: string) => api<void>(`${base}/developer/api-keys/${enc(id)}`, { method: 'DELETE' }),
    webhooks: () => api<{ data: Webhook[]; enabled: boolean; events: string[] }>(`${base}/developer/webhooks`),
    createWebhook: (body: { url: string; description?: string; events: string[]; objects?: string[] }) =>
      api<Webhook>(`${base}/developer/webhooks`, { method: 'POST', body }),
    updateWebhook: (id: string, body: Partial<{ url: string; description: string; events: string[]; objects: string[]; status: 'active' | 'paused' }>) =>
      api<Webhook>(`${base}/developer/webhooks/${enc(id)}`, { method: 'PATCH', body }),
    deleteWebhook: (id: string) => api<void>(`${base}/developer/webhooks/${enc(id)}`, { method: 'DELETE' }),
    rotateWebhook: (id: string) => api<Webhook>(`${base}/developer/webhooks/${enc(id)}/rotate`, { method: 'POST', body: {} }),
    testWebhook: (id: string) => api<{ status: number; ok: boolean; response: string }>(`${base}/developer/webhooks/${enc(id)}/test`, { method: 'POST', body: {} }),
    deliveries: (id: string) => api<{ data: WebhookDelivery[] }>(`${base}/developer/webhooks/${enc(id)}/deliveries`).then((r) => r.data),
    retryDelivery: (id: string, deliveryId: number) =>
      api<{ ok: boolean }>(`${base}/developer/webhooks/${enc(id)}/deliveries/${deliveryId}/retry`, { method: 'POST', body: {} }),
    openapi: () => api<Record<string, unknown>>(`${base}/developer/openapi.json`),
    graphql: (query: string, variables?: Record<string, unknown>) => api<{ data?: unknown; errors?: Array<{ message: string }> }>(`${base}/graphql`, { method: 'POST', body: { query, variables } }),

    workflows: () => api<{ data: Workflow[]; canManage: boolean }>(`${base}/workflows`),
    workflow: (id: string) => api<Workflow>(`${base}/workflows/${enc(id)}`),
    createWorkflow: (body: { name: string; description?: string; draft?: WorkflowDef }) => api<Workflow>(`${base}/workflows`, { method: 'POST', body }),
    updateWorkflow: (id: string, body: { name?: string; description?: string; draft?: WorkflowDef }) =>
      api<Workflow>(`${base}/workflows/${enc(id)}`, { method: 'PATCH', body }),
    deleteWorkflow: (id: string) => api<void>(`${base}/workflows/${enc(id)}`, { method: 'DELETE' }),
    publishWorkflow: (id: string) => api<Workflow>(`${base}/workflows/${enc(id)}/publish`, { method: 'POST', body: {} }),
    setWorkflowStatus: (id: string, status: 'active' | 'inactive') => api<Workflow>(`${base}/workflows/${enc(id)}/status`, { method: 'POST', body: { status } }),
    runWorkflow: (id: string, body: { recordIds?: string[]; input?: Record<string, unknown>; test?: boolean; record?: Record<string, unknown> }) =>
      api<{ runs: string[] }>(`${base}/workflows/${enc(id)}/run`, { method: 'POST', body }),
    workflowVersions: (id: string) =>
      api<{ data: Array<{ version: number; definition: WorkflowDef; publishedBy: string; publishedAt: string }> }>(`${base}/workflows/${enc(id)}/versions`).then((r) => r.data),
    restoreWorkflowVersion: (id: string, version: number) => api<Workflow>(`${base}/workflows/${enc(id)}/versions/${version}/restore`, { method: 'POST', body: {} }),
    runs: (id: string, status?: string) => api<{ data: WorkflowRun[] }>(`${base}/workflows/${enc(id)}/runs${qs({ status })}`).then((r) => r.data),
    stopRun: (id: string, runId: string) => api<WorkflowRun>(`${base}/workflows/${enc(id)}/runs/${enc(runId)}/stop`, { method: 'POST', body: {} }),
    retryRun: (id: string, runId: string) => api<WorkflowRun>(`${base}/workflows/${enc(id)}/runs/${enc(runId)}/retry`, { method: 'POST', body: {} }),

    mailboxes: () => api<MailboxesResponse>(`${base}/mailboxes`),
    connectMailbox: (provider: 'google' | 'microsoft') => api<{ url: string }>(`${base}/mailboxes/connect/${provider}`),
    connectImap: (body: { email: string; name?: string; imapHost: string; imapPort?: number; smtpHost?: string; smtpPort?: number; username?: string; password: string }) =>
      api<MailboxesResponse>(`${base}/mailboxes/imap`, { method: 'POST', body }),
    updateMailbox: (id: string, body: Partial<{ syncEmail: boolean; syncCalendar: boolean; visibility: string; autoCreateContacts: boolean; paused: boolean }>) =>
      api<MailboxesResponse>(`${base}/mailboxes/${enc(id)}`, { method: 'PATCH', body }),
    deleteMailbox: (id: string) => api<void>(`${base}/mailboxes/${enc(id)}`, { method: 'DELETE' }),
    syncMailbox: (id: string) => api<{ emails: number; events: number; contactsCreated: number; error?: string }>(`${base}/mailboxes/${enc(id)}/sync`, { method: 'POST', body: {} }),
    blocklist: (body: { add?: string; remove?: string }) => api<MailboxesResponse>(`${base}/mailboxes/blocklist`, { method: 'POST', body }),

    campaigns: () => api<{ data: Campaign[]; sentToday: number; dailyLimit: number; senderReady: boolean }>(`${base}/campaigns`),
    campaign: (id: string) => api<Campaign>(`${base}/campaigns/${enc(id)}`),
    createCampaign: (body: Partial<Campaign>) => api<Campaign>(`${base}/campaigns`, { method: 'POST', body }),
    updateCampaign: (id: string, body: Partial<Campaign> & { clearFilter?: boolean }) => api<Campaign>(`${base}/campaigns/${enc(id)}`, { method: 'PATCH', body }),
    deleteCampaign: (id: string) => api<void>(`${base}/campaigns/${enc(id)}`, { method: 'DELETE' }),
    audience: (id: string) => api<{ total: number; sample: Array<{ id: string; title: string; email: string }>; unsubscribed: number }>(`${base}/campaigns/${enc(id)}/audience`),
    recipients: (id: string, status?: string) => api<{ data: CampaignRecipient[] }>(`${base}/campaigns/${enc(id)}/recipients${qs({ status })}`).then((r) => r.data),
    testCampaign: (id: string, to: string) => api<{ ok: boolean }>(`${base}/campaigns/${enc(id)}/test`, { method: 'POST', body: { to } }),
    sendCampaign: (id: string, at?: string) => api<Campaign>(`${base}/campaigns/${enc(id)}/send`, { method: 'POST', body: at ? { at } : {} }),
    cancelCampaign: (id: string) => api<Campaign>(`${base}/campaigns/${enc(id)}/cancel`, { method: 'POST', body: {} }),

    teams: () => api<{ data: Team[]; canManage: boolean }>(`${base}/teams`),
    createTeam: (body: { name: string; description?: string; members?: string[] }) => api<{ data: Team[] }>(`${base}/teams`, { method: 'POST', body }),
    updateTeam: (id: string, body: { name?: string; description?: string; members?: string[] }) =>
      api<{ data: Team[] }>(`${base}/teams/${enc(id)}`, { method: 'PATCH', body }),
    deleteTeam: (id: string) => api<void>(`${base}/teams/${enc(id)}`, { method: 'DELETE' }),

    sso: () => api<SSOSettings>(`${base}/sso`),
    saveSso: (body: { kind: 'saml' | 'oidc'; oidcIssuer?: string; oidcClientId?: string; oidcClientSecret?: string; enabled: boolean; name?: string; idpMetadataXml?: string; idpMetadataUrl?: string; domains: string[]; jitProvisioning: boolean; defaultRoleKey: string }) =>
      api<SSOSettings>(`${base}/sso`, { method: 'PUT', body }),
    deleteSso: () => api<void>(`${base}/sso`, { method: 'DELETE' }),
    /** The Upcoming list (D-151): tiles and the rows behind each tile. */
    upcomingSummary: (params: { scope?: string; kind?: string }) => api<UpcomingSummary>(`${base}/upcoming/summary${qs(params)}`),
    upcomingList: (params: { window: string; scope?: string; kind?: string; page?: number; pageSize?: number }) =>
      api<{ data: UpcomingRow[]; total: number; page: number; pageSize: number }>(`${base}/upcoming/list${qs(params)}`),
    claimDue: (id: string) => api<{ ok: boolean }>(`${base}/upcoming/${enc(id)}/claim`, { method: 'POST', body: {} }),
    /** The checklists of one record (D-152), made if missing. */
    recordChecklists: (object: string, id: string) => api<{ data: RecordChecklist[] }>(`${base}/checklists/${enc(object)}/${enc(id)}`),
    /** Forms for the business's website that turn into leads. */
    webForms: () => api<WebFormList>(`${base}/web-forms`),
    saveWebForm: (id: string | null, body: Partial<WebFormBody>) =>
      api<WebFormList>(id ? `${base}/web-forms/${enc(id)}` : `${base}/web-forms`, { method: id ? 'PATCH' : 'POST', body }),
    deleteWebForm: (id: string) => api<WebFormList>(`${base}/web-forms/${enc(id)}`, { method: 'DELETE' }),
    /** Where this business's people may work from, and how long a sign-in lasts. */
    loginPolicy: () => api<LoginPolicy>(`${base}/login-policy`),
    saveLoginPolicy: (body: { ipRanges: string[]; sessionHours: number | null }) => api<LoginPolicy>(`${base}/login-policy`, { method: 'PUT', body }),
    inviteLink: () => api<InviteLinkSettings>(`${base}/invite-link`),
    /** Recycle bin retention (D-84): null keeps deleted records until someone removes them. */
    binSettings: () => api<{ retentionDays: number | null }>(`${base}/recycle-bin`),
    saveBinSettings: (body: { retentionDays: number | null }) => api<{ retentionDays: number | null }>(`${base}/recycle-bin`, { method: 'PUT', body }),
    saveInviteLink: (body: { enabled: boolean; domains: string[]; roleKey: string; regenerate?: boolean }) =>
      api<InviteLinkSettings>(`${base}/invite-link`, { method: 'PUT', body })
  };
}
export type WorkspaceToolsApi = ReturnType<typeof workspaceToolsApi>;

export const signInApi = {
  methods: (product?: string) => api<{ methods: string[]; product: string; signup?: boolean }>(`/auth/methods${qs({ product })}`),
  providers: () => api<Record<'google' | 'microsoft' | 'linkedin', boolean>>('/oauth/providers'),
  oauthStartUrl: (provider: string, params: { product?: string; audience?: 'owner' | 'workspace' }) => `${API_BASE}/auth/oauth/${provider}/start${qs(params)}`,
  ssoStartUrl: (code: string) => `${API_BASE}/auth/sso/${enc(code)}/start`
};

// ---- Unified sign-in, businesses, cards and the dashboard summary (D-93…D-98) ----

export interface BusinessSummary {
  id: string;
  code: string;
  name: string;
  roleKey: string;
  roleName: string;
  isPlatform: boolean;
  currency: string;
  timezone: string;
  origin: string;
  profile: Record<string, string>;
  members: number;
  createdAt: string;
  /** The tenant (brand) and its permanent address /<tenantSlug>/… (D-156). */
  tenantSlug: string;
  tenantName: string;
}

/** A postal address as the onboarding and profile forms send it (D-155). */
export interface PostalAddress {
  addressLine: string;
  landmark: string;
  area: string;
  city: string;
  district: string;
  state: string;
  postalCode: string;
  country: string;
  latitude?: number | null;
  longitude?: number | null;
}

export interface CreateBusinessBody {
  name: string;
  /** "first": the first-time form (refused to someone already a Super Admin); "add": Add business (D-158). */
  mode?: 'first' | 'add';
  /** The tax ID the business's address is made from (D-158). */
  taxIdType?: 'gstin' | 'pan' | 'tan';
  taxId?: string;
  teamSize?: string;
  /** The plan they are interested in (D-172): nothing is paid at sign-up. */
  plan?: BillingPeriod;
  industry?: string;
  phone?: string;
  whatsapp?: string;
  email?: string;
  website?: string;
  gstin?: string;
  city?: string;
  state?: string;
  country?: string;
  displayName?: string;
  dateOfBirth?: string;
  personalEmail?: string;
  personalAddress?: PostalAddress;
  address?: PostalAddress;
}

export interface PersonDetails {
  displayName: string;
  phone: string;
  dateOfBirth: string;
  personalEmail: string;
  address: PostalAddress;
}

export interface PincodeInfo {
  postalCode: string;
  country: string;
  state: string;
  district: string;
  city: string;
  areas: string[];
}

export interface DomainStatus {
  domain: string;
  automatic: boolean;
  added: boolean;
  live: boolean;
  records: Array<{ type: string; name: string; value: string; why?: string }>;
  message: string;
}

export interface PublicTenant {
  slug: string;
  code: string;
  name: string;
  loginPath: string;
  customDomain: string;
  home: string;
}

/** Address lookups and the person's own details (D-155). */
export const onboardingApi = {
  details: () => api<PersonDetails>('/me/details'),
  states: () => api<{ country: string; data: Array<{ name: string; gstCode: string }> }>('/geo/states'),
  pincode: (pin: string) => api<PincodeInfo>(`/geo/pincode/${enc(pin)}`),
  reverse: (lat: number, lng: number) => api<Partial<PostalAddress>>(`/geo/reverse${qs({ lat: String(lat), lng: String(lng) })}`),
  tenant: (code: string) => api<PublicTenant>(`/public/tenants/${enc(code)}`),
  tenantByHost: (host: string) => api<PublicTenant>(`/public/tenants/by-host${qs({ host })}`)
};

/** multipart upload that works in a browser (cookie + CSRF) and in the native shell (bearer). */
async function uploadAny<T>(path: string, file: File): Promise<T> {
  file = await photoAsJpeg(file);
  const fd = new FormData();
  fd.append('file', file);
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (IS_NATIVE) {
    headers['X-Session-Transport'] = 'bearer';
    headers.Authorization = `Bearer ${sessionToken()}`;
  } else headers['X-CSRF-Token'] = await ensureCsrf();
  const res = await fetch(API_BASE + path, { method: 'POST', body: fd, credentials: IS_NATIVE ? 'omit' : 'same-origin', headers });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.code ?? `http_${res.status}`, data?.message ?? 'Upload failed.', data?.fieldErrors ?? {}, data?.requestId);
  return data as T;
}

export interface BusinessProfile {
  /** Which sides of the business card are uploaded. */
  cardImages?: { front: boolean; back: boolean };
  /** The tenant's permanent sign-in address on this site, e.g. /psg/login. */
  loginPath?: string;
  tenantSlug?: string;
  tenantName?: string;
  code: string;
  name: string;
  currency: string;
  timezone: string;
  locale: string;
  origin: string;
  profile: Record<string, string>;
  members: number;
  createdAt: string;
  canEdit: boolean;
}

export interface BusinessDashboardSummary {
  range: { key: string; from?: string; to?: string; timezone: string };
  metrics: Record<string, number>;
  finance?: { currency: string; income: number; expenses: number; net: number };
  lists: Array<{ key?: string; object: string; label: string; rows: Array<{ id: string; code?: string; title: string; subtitle?: string; status?: string }> }>;
  currency: string;
  can: Record<string, boolean>;
  /** Open work assigned to the viewer (owner, or booked as the service person). */
  mine?: Array<{ object: string; label: string; count: number }>;
}

export interface AccountHealth {
  id: string;
  name: string;
  kind?: string;
  industry?: string;
  owner: string;
  openValue: number;
  openDeals: number;
  wonValue: number;
  score: number;
  engagement: number[];
  touches: number;
  lastTouch?: string;
  lastKind?: string;
  overdueDeal?: boolean;
  overdueInvoice?: boolean;
}

export interface CustomerHealth {
  data: AccountHealth[];
  weeks: number;
  detail?: {
    heatmap: number[];
    from: string;
    weeks: number;
    kinds: Record<string, number>;
    contacts: Array<{ id: string; name: string; title?: string; role?: string; lastTouch?: string }>;
  };
}

export type OverviewRange = 'month' | 'quarter' | 'year';

export interface OverviewKpi {
  key: string;
  label: string;
  value: number;
  before?: number;
  money?: boolean;
  percent?: boolean;
  sub?: string;
  trend: number[];
  path?: string;
  invert?: boolean;
}

export interface OverviewStage {
  key: string;
  label: string;
  count: number;
  value: number;
  tone?: string;
}

export interface Overview {
  range: OverviewRange;
  from: string;
  period: string;
  currency: string;
  kpis: OverviewKpi[];
  funnel: OverviewStage[];
  lost?: OverviewStage;
  openPipeline?: { name: string; value: number; count: number };
  winRate?: number;
  winRateBefore?: number;
  winRateTrend?: number[];
  avgCycleDays?: number;
  avgCycleDaysBefore?: number;
  revenueTrend: number[];
  wonTrend: number[];
  trendLabels: string[];
  topProducts: Array<{ name: string; value: number; count: number }>;
  leaderboard: Array<{ id?: string; name: string; value: number; count: number; initials?: string }>;
  atRisk: Array<{ id: string; name: string; amount: number; reason: string }>;
  upcoming: Array<{ object: string; id: string; title: string; when: string; who?: string }>;
  activity: Array<{ kind: string; category: string; object: string; id: string; title: string; actor: string; at: string }>;
  expectedRevenue: number;
  wonValue: number;
  pendingPayments: number;
  revenue: number;
}

export interface OfficeRow {
  key: string;
  label: string;
  value: number;
  money?: boolean;
  alert?: boolean;
  path?: string;
  note?: string;
}
/** The owner's "what is happening" view, counted from the records (D-170). */
export interface OfficeView {
  period: string;
  tiles: OfficeRow[];
  today: OfficeRow[];
  funnel: OfficeRow[];
  testRidesByModel: Array<{ model: string; rides: number; bought: number }>;
  stockByModel: Array<{ model: string; inStock: number; allocated: number; low: boolean }>;
  testRideToPurchase?: number;
  /** The business's word for a test ride (a car dealer's is Test drive, D-174). */
  rideWord?: string;
}

export interface CardFields {
  personName?: string;
  designation?: string;
  company?: string;
  website?: string;
  phones?: string[];
  emails?: string[];
  address?: string;
  gstin?: string;
  notes?: string;
  metContext?: string;
}

export interface CardLink {
  id: string;
  object: string;
  recordId: string;
  code: string;
  title: string;
}

export interface SavedCard extends Required<Omit<CardFields, 'phones' | 'emails'>> {
  id: string;
  phones: string[];
  emails: string[];
  eventTag: string;
  hasImage: boolean;
  hasBack: boolean;
  mine: boolean;
  savedBy?: string;
  createdAt: string;
  links: CardLink[];
}

export interface CardMatch {
  object: string;
  id: string;
  code: string;
  title: string;
  subtitle?: string;
  status?: string;
  matchedOn: string[];
}

export interface CardMatches {
  matches: CardMatch[];
  hidden: number;
  suggested: 'lead' | 'contact' | 'attach';
  can: Record<string, boolean>;
}

export interface SaveCardBody {
  cardId?: string;
  card?: CardFields;
  action: 'lead' | 'contact' | 'attach' | 'card_only';
  target?: { object: string; id: string };
  createAccount?: boolean;
  allowDuplicate?: boolean;
  followUpAt?: string;
  note?: string;
}

/** "Create your own CRM" (D-160): registers only, never signs in. */
/** After the code: a registration token only. Nothing about the person is shown (D-161). */
export interface RegisterCheck {
  registrationToken: string;
  expiresIn: number;
  canCreate: boolean;
}
/** One industry on the sign-up form and its business types (D-174). */
export interface IndustryOption {
  key: string;
  label: string;
  keywords?: string;
  typeLabel: string;
  types: Array<{ key: string; label: string }>;
  packs?: string[];
}

export const registerApi = {
  /** The plans a new business can ask for, with the owner's prices (D-172). */
  plans: () => api<{ enabled: boolean; currency: string; prices: BillingPrice[] }>('/public/billing/plans'),
  /** The industries and their business types for the sign-up form (D-174). */
  industries: () => api<{ data: IndustryOption[] }>('/public/industries'),
  request: (phone: string) =>
    api<{ sent: boolean; expiresIn: number; channel: string; devCode?: string }>('/public/register/request', { method: 'POST', body: { phone } }),
  verify: (body: { phone: string; code: string }) => api<RegisterCheck>('/public/register/verify', { method: 'POST', body }),
  createBusiness: (registrationToken: string, body: CreateBusinessBody) =>
    api<{ business: BusinessSummary; loginPath?: string; loginUrl?: string; display?: string; pending?: boolean }>('/public/register/business', {
      method: 'POST',
      body: { ...body, registrationToken }
    }),
  /** "Forgot my CRM URL": sends the number's URLs by SMS, WhatsApp and email (same answer for anyone). */
  requestUrl: (registrationToken: string) => api<{ sent: boolean }>('/public/register/request-url', { method: 'POST', body: { registrationToken } })
};

export const phoneAuthApi = {
  /** Text a 6-digit code. `devCode` is present only where the server runs without an SMS provider. */
  request: (phone: string) =>
    api<{ sent: boolean; expiresIn: number; channel: string; devCode?: string }>('/auth/phone/request', { method: 'POST', body: { phone, tenant: signInTenant() || undefined } }),
  verify: (body: { phone: string; code: string; name?: string }) =>
    api<AuthStep & { hasBusiness: boolean; isNewUser?: boolean }>('/auth/phone/verify', { method: 'POST', body: { ...body, tenant: signInTenant() || undefined } })
};

export const businessApi = {
  list: () => api<{ data: BusinessSummary[]; canCreate: boolean; limit: number; created: number }>('/businesses'),
  create: (body: CreateBusinessBody) => api<{ business: BusinessSummary; next?: string; pending?: boolean }>('/businesses', { method: 'POST', body }),
  /** Front or back of the business's card (D-155). */
  uploadCardImage: (code: string, side: 'front' | 'back', file: File) => uploadAny<BusinessProfile>(`/w/${enc(code)}/business/card-images/${side}`, file),
  removeCardImage: (code: string, side: 'front' | 'back') => api<BusinessProfile>(`/w/${enc(code)}/business/card-images/${side}`, { method: 'DELETE' }),
  cardImageUrl: (code: string, side: 'front' | 'back') => `${API_BASE}/w/${enc(code)}/business/card-images/${side}`,
  /** The tenant's own domain: the DNS record to add and whether it is live (D-157). */
  domain: (code: string) => api<DomainStatus>(`/w/${enc(code)}/business/domain`),
  checkDomain: (code: string) => api<DomainStatus>(`/w/${enc(code)}/business/domain/check`, { method: 'POST' }),
  profile: (code: string) => api<BusinessProfile>(`/w/${enc(code)}/business`),
  update: (code: string, body: { name?: string; currency?: string; timezone?: string; profile?: Record<string, string | null> }) =>
    api<BusinessProfile>(`/w/${enc(code)}/business`, { method: 'PATCH', body }),
  summary: (code: string, params: { range: string; from?: string; to?: string }) => api<BusinessDashboardSummary>(`/w/${enc(code)}/dashboard/summary${qs(params)}`),
  office: (code: string) => api<OfficeView>(`/w/${enc(code)}/dashboard/office`),
  /** Accounts with health, engagement and last touch; with an account, its heatmap and key contacts (D-176). */
  customerHealth: (code: string, account?: string, page?: { limit?: number; offset?: number; q?: string }) =>
    api<CustomerHealth & { total?: number }>(`/w/${enc(code)}/customers/health${qs({ account, ...page })}`),
  /** Stock in and out by week and stock on hand by product (D-178). */
  stockSummary: (code: string) =>
    api<{ weeks: Array<{ label: string; in: number; out: number }>; items: Array<{ name: string; onHand: number; reserved: number; low: boolean; vehicles?: boolean }>;
      onHand: number; reserved: number; lines: number; low: number; value: number; inThisWeek: number; outThisWeek: number }>(`/w/${enc(code)}/stock/summary`),
  /** The owner's whole business on one screen (D-176). */
  overview: (code: string, range: OverviewRange) => api<Overview>(`/w/${enc(code)}/dashboard/overview${qs({ range })}`),
  /** Who added and converted what (D-137). 403 for people who only see their own records. */
  team: (code: string, params: { range: string; from?: string; to?: string }) => api<TeamPerformance>(`/w/${enc(code)}/dashboard/team${qs(params)}`)
};

export interface TeamPerformance {
  range: { key: string; from?: string; to?: string };
  bucket: 'day' | 'month';
  buckets: Array<{ key: string; label: string; leads: number; contacts: number }>;
  members: Array<{
    id: string; name: string; role: string; active: boolean;
    leadsAdded: number; leadsConverted: number; contactsAdded: number; accountsAdded: number; dealsWon: number; wonValue: number;
    leads: number[];
  }>;
  currency: string;
}

export const cardsApi = {
  list: (code: string, params: { q?: string; object?: string; recordId?: string } = {}) => api<{ items: SavedCard[]; total: number }>(`/w/${enc(code)}/cards${qs(params)}`),
  get: (code: string, id: string) => api<SavedCard>(`/w/${enc(code)}/cards/${enc(id)}`),
  match: (code: string, card: CardFields) => api<CardMatches>(`/w/${enc(code)}/cards/match`, { method: 'POST', body: card }),
  save: (code: string, body: SaveCardBody) =>
    api<{ card: SavedCard; record?: CardLink; account?: CardLink; created: boolean; task?: { id: string; code: string; title: string } }>(`/w/${enc(code)}/cards`, { method: 'POST', body }),
  unlink: (code: string, cardId: string, linkId: string) => api<void>(`/w/${enc(code)}/cards/${enc(cardId)}/links/${enc(linkId)}`, { method: 'DELETE' }),
  imageUrl: (code: string, id: string, side: 'front' | 'back' = 'front') => `${API_BASE}/w/${enc(code)}/cards/${enc(id)}/image${side === 'back' ? '?side=back' : ''}`
};

// ---- Enterprise model (D-111…D-117): relationships, payments, SLA, contracts, forecasts ----

export interface RelationshipType {
  key: string;
  label: string;
  inverseLabel: string;
  sourceObject?: string;
  targetObject?: string;
  cardinality: 'one_to_one' | 'one_to_many' | 'many_to_one' | 'many_to_many';
  system: boolean;
}

export interface RecordRelationship {
  id: string;
  type: string;
  label: string;
  direction: 'in' | 'out';
  object: string;
  recordId: string;
  code: string;
  title: string;
  note?: string;
  createdAt: string;
}

export interface PaymentAllocation {
  id: string;
  invoiceId: string;
  invoice: string;
  invoiceCode: string;
  amount: number;
  createdAt: string;
}

export interface InvoiceLedger {
  total: number;
  paid: number;
  balance: number;
  status: string;
  currency: string;
  invoice: string;
  canRecordPayment: boolean;
  canSeePayments: boolean;
  payments: Array<{ id: string; code: string; name: string; status: string; date: string; method: string; amount: number; applied: number; refunded: number; counts: boolean }>;
}

export interface SlaTimer {
  milestone: 'first_response' | 'resolution';
  targetMinutes: number;
  startedAt: string;
  dueAt: string;
  pausedAt?: string;
  completedAt?: string;
  breachedAt?: string;
  state: 'running' | 'paused' | 'met' | 'breached' | 'missed';
  elapsedMinutes: number;
  remainingMinutes: number;
  businessHours: boolean;
}

export interface ForecastPeriod {
  key: string;
  kind: 'month' | 'quarter' | 'year';
  label: string;
  from: string;
  to: string;
}

export interface ForecastNumbers {
  quota: number;
  closed: number;
  commit: number;
  bestCase: number;
  pipeline: number;
  omitted: number;
  lost: number;
  weighted: number;
  forecast: number;
  bestCaseTotal: number;
  openPipeline: number;
  gap: number;
  attainment: number;
  coverage: number;
  openDeals: number;
  wonDeals: number;
}

export interface ForecastSubmission {
  id: string;
  status: 'submitted' | 'approved' | 'rejected';
  forecastAmount: number;
  comment?: string;
  overrideAmount?: number;
  managerComment?: string;
  submittedAt: string;
  approvedAt?: string;
}

export interface ForecastRow extends ForecastNumbers {
  id: string;
  name: string;
  members?: number;
  submission?: ForecastSubmission;
}

export interface Forecast {
  period: ForecastPeriod;
  groupBy: 'owner' | 'team' | 'territory' | 'role';
  pipeline: string;
  currency: string;
  totals: ForecastNumbers;
  rows: ForecastRow[];
  canManage: boolean;
  me: string;
  scope: 'company' | 'team';
}

export function enterpriseApi(code: string) {
  const base = `/w/${enc(code)}`;
  return {
    relationshipTypes: () => api<{ data: RelationshipType[] }>(`${base}/relationship-types`).then((r) => r.data),
    relationships: (object: string, id: string) => api<{ data: RecordRelationship[]; canEdit: boolean }>(`${base}/crm/${enc(object)}/${enc(id)}/relationships`),
    addRelationship: (object: string, id: string, body: { type: string; targetObject: string; targetId: string; note?: string }) =>
      api<{ data: RecordRelationship[] }>(`${base}/crm/${enc(object)}/${enc(id)}/relationships`, { method: 'POST', body }),
    removeRelationship: (relationshipId: string) => api<void>(`${base}/relationships/${enc(relationshipId)}`, { method: 'DELETE' }),

    invoiceLedger: (invoiceId: string) => api<InvoiceLedger>(`${base}/invoices/${enc(invoiceId)}/payments`),
    allocations: (paymentId: string) => api<{ data: PaymentAllocation[] }>(`${base}/payments/${enc(paymentId)}/allocations`).then((r) => r.data),
    allocate: (paymentId: string, body: { invoiceId: string; amount: number }) =>
      api<{ data: PaymentAllocation[] }>(`${base}/payments/${enc(paymentId)}/allocations`, { method: 'POST', body }),
    unallocate: (paymentId: string, allocationId: string) => api<void>(`${base}/payments/${enc(paymentId)}/allocations/${enc(allocationId)}`, { method: 'DELETE' }),
    refund: (paymentId: string, body: { amount: number; reason?: string }) => api<unknown>(`${base}/payments/${enc(paymentId)}/refund`, { method: 'POST', body }),

    caseSla: (caseId: string) => api<{ policy?: { id: string; label: string }; timers: SlaTimer[] }>(`${base}/cases/${enc(caseId)}/sla`),
    renewContract: (contractId: string, body: { startDate?: string; endDate?: string; contractValue?: number }) =>
      api<{ id: string }>(`${base}/contracts/${enc(contractId)}/renew`, { method: 'POST', body }),

    forecastPeriods: () => api<{ data: ForecastPeriod[]; current: { month: string; quarter: string; year: string }; fiscalStartMonth: number }>(`${base}/forecast/periods`),
    forecast: (params: { period: string; groupBy?: string }) => api<Forecast>(`${base}/forecast${qs(params)}`),
    /** Closed won added up week by week through a period (D-176). */
    forecastTrend: (from: string, to: string) =>
      api<{ weeks: Array<{ label: string; end: string; closed: number | null }>; today: string }>(`${base}/forecast/trend${qs({ from, to })}`),
    setQuota: (body: { periodKey: string; scope: 'company' | 'team' | 'user'; ownerId?: string; teamId?: string; amount: number }) =>
      api<{ ok: boolean }>(`${base}/forecast/quotas`, { method: 'PUT', body }),
    submitForecast: (body: { periodKey: string; forecastAmount?: number; comment?: string }) =>
      api<{ id: string; forecastAmount: number }>(`${base}/forecast/submit`, { method: 'POST', body }),
    reviewForecast: (submissionId: string, body: { status: 'approved' | 'rejected'; overrideAmount?: number; comment?: string }) =>
      api<{ ok: boolean }>(`${base}/forecast/submissions/${enc(submissionId)}/review`, { method: 'POST', body }),
    setFiscalStart: (fiscalStartMonth: number) => api<{ fiscalStartMonth: number }>(`${base}/forecast/settings`, { method: 'PUT', body: { fiscalStartMonth } })
  };
}

// ---- Commercial, sales-execution and service model (D-118…D-127) ----

export interface PriceBookEntry {
  id: string;
  priceBookId: string;
  priceBook?: string;
  itemId: string;
  item?: string;
  sku?: string;
  currency: string;
  listPrice: number;
  unitPrice: number;
  cost?: number;
  maxDiscountPercent?: string;
  minQuantity: string;
  maxQuantity?: string;
  validFrom: string;
  validTo?: string;
  isActive: boolean;
  version: number;
  /** The price applies today: entry and book active and in date (D-175). */
  current?: boolean;
  bookDefault?: boolean;
  /** The customer a book is only for. */
  bookFor?: string;
}

export interface BundleComponent {
  itemId: string;
  item?: string;
  required: boolean;
  quantity: number;
  minQuantity?: string;
  maxQuantity?: string;
  sequence?: number;
  priceMode: 'included' | 'additional';
}

export interface PricingRule {
  id: string;
  name: string;
  kind: 'price' | 'discount' | 'eligibility' | 'configuration';
  priority: number;
  condition: {
    itemIds?: string[];
    family?: string;
    itemType?: string;
    minQuantity?: number;
    maxQuantity?: number;
    accountIds?: string[];
    accountTypes?: string[];
    territoryIds?: string[];
    priceBookIds?: string[];
    withItemIds?: string[];
    currency?: string;
  };
  action: { type?: string; value?: number; requires?: string[]; excludes?: string[]; accountTypes?: string[]; territoryIds?: string[]; message?: string };
  effectiveFrom?: string;
  effectiveTo?: string;
  isActive: boolean;
}

export interface PriceLineInput {
  itemId?: string;
  name?: string;
  quantity: number;
  discountPercent?: number;
  unitPrice?: number;
  options?: Array<{ itemId: string; quantity?: number }>;
  startDate?: string;
  endDate?: string;
  billingFrequency?: string;
}

export interface PricedLine {
  itemId?: string;
  name: string;
  sku?: string;
  quantity: number;
  listPrice: number;
  unitPrice: number;
  discountPercent: number;
  discountAmount: number;
  taxRate: number;
  taxAmount: number;
  total: number;
  priceBookEntryId?: string;
  pricingNote: string;
  bundleOf?: number;
}

export interface PriceResult {
  priceBookId?: string;
  priceBook?: string;
  currency: string;
  lines: PricedLine[];
  subtotal: number;
  discount: number;
  tax: number;
  total: number;
  maxDiscountPercent: number;
  approval: { required: boolean; kind: string; value: number; approverRole?: string; label?: string };
}

export interface ApprovalRequest {
  id: string;
  kind: string;
  object: string;
  recordId: string;
  record: string;
  value: number;
  approverRole: string;
  reason: string;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  requestedBy: string;
  decidedBy?: string;
  note?: string;
  createdAt: string;
  decidedAt?: string;
  canDecide: boolean;
}

export interface DocumentLines {
  object: string;
  id: string;
  status: string;
  editable: boolean;
  pricing: PriceResult;
  approvalRequest?: ApprovalRequest;
}

export interface ApprovalRule {
  kind: string;
  minValue: number;
  approverRole: string;
  label: string;
}

export interface ExchangeRate {
  id: string;
  fromCurrency: string;
  toCurrency: string;
  rate: string;
  effectiveFrom: string;
  effectiveTo?: string;
  source: string;
}

export interface ContactRole {
  id: string;
  contactId: string;
  contact: string;
  email?: string;
  phone?: string;
  object: string;
  recordId: string;
  record: string;
  role: string;
  isPrimary: boolean;
  isActive: boolean;
  startDate?: string;
  endDate?: string;
  note?: string;
}

export interface RecordTeamMember {
  identityId: string;
  name: string;
  email?: string;
  teamRole: string;
  accessLevel: 'read' | 'write' | 'full';
  isPrimary: boolean;
}

export interface TerritoryNode {
  id: string;
  code: string;
  name: string;
  parentId?: string;
  type?: string;
  status?: string;
  manager?: string;
  depth: number;
  accounts: number;
  people: number;
  teams: number;
}

export interface TerritoryAssignment {
  id: string;
  territoryId: string;
  territory?: string;
  kind: 'account' | 'user' | 'team';
  targetId: string;
  target: string;
  isPrimary: boolean;
  effectiveFrom: string;
  effectiveTo?: string;
}

export interface CampaignMember {
  id: string;
  campaignId: string;
  campaign?: string;
  object: 'leads' | 'contacts';
  recordId: string;
  name: string;
  email?: string;
  status: string;
  source: string;
  responded: boolean;
  firstTouchAt: string;
  lastTouchAt: string;
}

export interface CampaignAttribution {
  id: string;
  name: string;
  type: string;
  status: string;
  members: number;
  responded: number;
  leads: number;
  contacts: number;
  convertedLeads: number;
  opportunities: number;
  wonDeals: number;
  pipeline: number;
  wonRevenue: number;
  actualCost?: number;
  budgetedCost?: number;
  expectedRevenue?: number;
  conversionRate: number;
  roiPercent?: number;
  costPerLead?: number;
}

export interface CreditAllocation {
  id: string;
  invoiceId: string;
  invoice: string;
  invoiceCode: string;
  amount: number;
}

export interface Slot {
  resourceId: string;
  resource: string;
  start: string;
  end: string;
}

export interface EntitlementUsage {
  data: Array<{ kind: 'case' | 'hours'; quantity: number; object: string; recordId: string; note: string; at: string }>;
  cases: { included: number; used: number; remaining?: number };
  hours: { included: number; used: number; remaining?: number };
  overagePolicy: string;
}

export interface AccountStatement {
  currency: string;
  invoiced: number;
  outstanding: number;
  unappliedPayments: number;
  unusedCredit: number;
  netReceivable: number;
  lines: Array<{ kind: 'invoice' | 'payment' | 'credit_note'; id: string; code: string; name: string; status: string; date: string; amount: number; open: number }>;
}

export function commerceApi(code: string) {
  const base = `/w/${enc(code)}`;
  const rec = (object: string, id: string) => `${base}/crm/${enc(object)}/${enc(id)}`;
  return {
    // pricing
    entries: (params: { priceBookId?: string; itemId?: string }) => api<{ data: PriceBookEntry[]; canManage: boolean; base: string }>(`${base}/price-book-entries${qs(params)}`),
    saveEntry: (body: Record<string, unknown>, id?: string) =>
      api<PriceBookEntry>(id ? `${base}/price-book-entries/${enc(id)}` : `${base}/price-book-entries`, { method: id ? 'PATCH' : 'POST', body }),
    deleteEntry: (id: string) => api<void>(`${base}/price-book-entries/${enc(id)}`, { method: 'DELETE' }),
    bundle: (itemId: string) => api<{ data: BundleComponent[]; canManage: boolean }>(`${base}/catalog_items/${enc(itemId)}/bundle`),
    saveBundle: (itemId: string, components: BundleComponent[]) =>
      api<{ data: BundleComponent[] }>(`${base}/catalog_items/${enc(itemId)}/bundle`, { method: 'PUT', body: { components } }),
    rules: () => api<{ data: PricingRule[]; canManage: boolean }>(`${base}/pricing/rules`),
    saveRule: (body: Partial<PricingRule>, id?: string) =>
      api<{ data: PricingRule[] }>(id ? `${base}/pricing/rules/${enc(id)}` : `${base}/pricing/rules`, { method: id ? 'PATCH' : 'POST', body }),
    deleteRule: (id: string) => api<void>(`${base}/pricing/rules/${enc(id)}`, { method: 'DELETE' }),
    preview: (body: { priceBookId?: string; currency?: string; accountId?: string; date?: string; lines: PriceLineInput[] }) =>
      api<PriceResult>(`${base}/pricing/preview`, { method: 'POST', body }),
    lines: (object: string, id: string) => api<DocumentLines>(`${base}/${enc(object)}/${enc(id)}/lines`),
    putLines: (object: string, id: string, body: { priceBookId?: string; currency?: string; lines: PriceLineInput[] }) =>
      api<DocumentLines>(`${base}/${enc(object)}/${enc(id)}/lines`, { method: 'PUT', body }),
    reviseQuote: (id: string) => api<{ object: string; id: string; code: string }>(`${base}/quotes/${enc(id)}/revise`, { method: 'POST' }),
    paymentPlan: (id: string, body: { instalments: number; firstDue: string; everyDays: number }) =>
      api<{ instalments: number }>(`${base}/quotes/${enc(id)}/payment-plan`, { method: 'POST', body }),
    convertQuote: (id: string) => api<{ object: string; id: string; code: string }>(`${base}/quotes/${enc(id)}/convert`, { method: 'POST' }),
    invoiceOrder: (id: string) => api<{ object: string; id: string; code: string }>(`${base}/sales_orders/${enc(id)}/invoice`, { method: 'POST' }),

    // approvals
    approvalRules: () =>
      api<{ data: ApprovalRule[]; kinds: Record<string, string>; roles: Array<{ key: string; name: string }>; canManage: boolean }>(`${base}/approvals/rules`),
    saveApprovalRules: (kind: string, rules: ApprovalRule[]) => api<{ data: ApprovalRule[] }>(`${base}/approvals/rules`, { method: 'PUT', body: { kind, rules } }),
    approvals: (status = 'pending', page: { limit?: number; offset?: number } = {}) =>
      api<{ data: ApprovalRequest[]; kinds: Record<string, string>; total?: number }>(`${base}/approvals${qs({ status, ...page })}`),
    decide: (id: string, status: 'approved' | 'rejected', note?: string) => api<{ ok: boolean }>(`${base}/approvals/${enc(id)}/decide`, { method: 'POST', body: { status, note } }),

    // currencies
    currencies: () => api<{ data: Array<{ code: string; name: string; symbol: string }>; base: string; canManage: boolean }>(`${base}/currencies`),
    rates: () => api<{ data: ExchangeRate[]; base: string; canManage: boolean }>(`${base}/exchange-rates`),
    saveRate: (body: { fromCurrency: string; rate: number; effectiveFrom?: string }) => api<{ data: ExchangeRate[] }>(`${base}/exchange-rates`, { method: 'PUT', body }),
    deleteRate: (id: string) => api<void>(`${base}/exchange-rates/${enc(id)}`, { method: 'DELETE' }),

    // finance
    creditAllocations: (id: string) => api<{ data: CreditAllocation[]; canEdit: boolean }>(`${base}/credit_notes/${enc(id)}/allocations`),
    applyCredit: (id: string, body: { invoiceId: string; amount: number }) => api<{ data: CreditAllocation[] }>(`${base}/credit_notes/${enc(id)}/apply`, { method: 'POST', body }),
    unapplyCredit: (id: string, allocationId: string) => api<void>(`${base}/credit_notes/${enc(id)}/allocations/${enc(allocationId)}`, { method: 'DELETE' }),
    statement: (accountId: string) => api<AccountStatement>(`${base}/accounts/${enc(accountId)}/statement`),

    // people on a record
    contactRoles: (object: string, id: string) => api<{ data: ContactRole[]; roles: string[]; canEdit: boolean }>(`${rec(object, id)}/contact-roles`),
    addContactRole: (object: string, id: string, body: { contactId: string; role: string; isPrimary?: boolean; note?: string }) =>
      api<{ data: ContactRole[] }>(`${rec(object, id)}/contact-roles`, { method: 'POST', body }),
    updateContactRole: (roleId: string, body: Partial<Pick<ContactRole, 'role' | 'isPrimary' | 'isActive' | 'endDate'>>) =>
      api<{ data: ContactRole[] }>(`${base}/contact-roles/${enc(roleId)}`, { method: 'PATCH', body }),
    deleteContactRole: (roleId: string) => api<void>(`${base}/contact-roles/${enc(roleId)}`, { method: 'DELETE' }),
    team: (object: string, id: string) => api<{ data: RecordTeamMember[]; roles: string[]; ownerId: string; canEdit: boolean }>(`${rec(object, id)}/team`),
    saveTeamMember: (object: string, id: string, body: { identityId: string; teamRole: string; accessLevel: string; isPrimary?: boolean }) =>
      api<{ data: RecordTeamMember[] }>(`${rec(object, id)}/team`, { method: 'PUT', body }),
    removeTeamMember: (object: string, id: string, identityId: string) => api<void>(`${rec(object, id)}/team/${enc(identityId)}`, { method: 'DELETE' }),

    // territories
    territoryTree: () => api<{ data: TerritoryNode[]; canManage: boolean }>(`${base}/territories/tree`),
    territoryAssignments: (id: string, history = false) =>
      api<{ data: TerritoryAssignment[]; canManage: boolean }>(`${base}/territories/${enc(id)}/assignments${qs({ history: history ? 1 : undefined })}`),
    assignTerritory: (id: string, body: { kind: string; accountId?: string; identityId?: string; teamId?: string; isPrimary?: boolean }) =>
      api<{ data: TerritoryAssignment[] }>(`${base}/territories/${enc(id)}/assignments`, { method: 'POST', body }),
    endAssignment: (id: string) => api<void>(`${base}/territory-assignments/${enc(id)}`, { method: 'DELETE' }),
    accountTerritories: (accountId: string) => api<{ data: TerritoryAssignment[]; canManage: boolean }>(`${rec('accounts', accountId)}/territories`),

    // campaigns
    attribution: (model: string) =>
      api<{ model: string; data: CampaignAttribution[]; currency: string; totals: { wonRevenue: number; pipeline: number; deals: number }; canManage: boolean; models: Array<{ key: string; label: string }> }>(
        `${base}/campaigns/attribution${qs({ model })}`
      ),
    campaignMembers: (campaignId: string) => api<{ data: CampaignMember[]; statuses: string[] }>(`${base}/campaigns/${enc(campaignId)}/members`),
    addCampaignMember: (campaignId: string, body: { leadId?: string; contactId?: string; status?: string; source?: string }) =>
      api<{ data: CampaignMember[] }>(`${base}/campaigns/${enc(campaignId)}/members`, { method: 'POST', body }),
    updateCampaignMember: (id: string, body: { status?: string; responded?: boolean }) => api<{ ok: boolean }>(`${base}/campaign-members/${enc(id)}`, { method: 'PATCH', body }),
    removeCampaignMember: (id: string) => api<void>(`${base}/campaign-members/${enc(id)}`, { method: 'DELETE' }),
    campaignCosts: (campaignId: string, body: { campaignType?: string; budgetedCost?: number; actualCost?: number; expectedRevenue?: number }) =>
      api<{ ok: boolean }>(`${base}/campaigns/${enc(campaignId)}/costs`, { method: 'PATCH', body }),
    recordCampaigns: (object: string, id: string) => api<{ data: CampaignMember[] }>(`${rec(object, id)}/campaigns`),

    // field service
    slots: (params: { serviceId?: string; date: string; days?: number; resourceId?: string; durationMinutes?: number }) =>
      api<{ data: Slot[]; durationMinutes: number }>(`${base}/scheduling/slots${qs(params)}`),
    book: (body: { serviceId?: string; resourceId?: string; start: string; accountId?: string; contactId?: string; workOrderId?: string; caseId?: string; name?: string; durationMinutes?: number }) =>
      api<RecordRow>(`${base}/scheduling/book`, { method: 'POST', body }),
    reschedule: (appointmentId: string, body: { start: string; resourceId?: string }) => api<RecordRow>(`${base}/appointments/${enc(appointmentId)}/reschedule`, { method: 'POST', body }),
    caseWorkOrder: (caseId: string) => api<RecordRow>(`${base}/cases/${enc(caseId)}/work-order`, { method: 'POST' }),
    invoiceWorkOrder: (id: string) => api<{ object: string; id: string; code: string }>(`${base}/work_orders/${enc(id)}/invoice`, { method: 'POST' }),
    entitlementUsage: (id: string) => api<EntitlementUsage>(`${base}/entitlements/${enc(id)}/usage`),
    forecastHistory: (period: string) =>
      api<{ events: Array<{ owner: string; event: string; forecastAmount: number; overrideAmount?: number; comment?: string; actor?: string; at: string }>; accuracy: Array<{ ownerId: string; submitted: number; closedWon: number; accuracyPercent?: number }> }>(
        `${base}/forecast/history${qs({ period })}`
      )
  };
}

// ---- Paying for members with Razorpay (D-164) ----

export type BillingPeriod = '1m' | '3m' | '6m' | '12m';
export interface BillingPrice {
  key: BillingPeriod;
  months: number;
  /** Rupees per member for the period. */
  price: number;
}
export interface BillingMember {
  membershipId: string;
  identityId: string;
  name: string;
  phone: string;
  roleName: string;
  paidUntil?: string;
  locked: boolean;
  me: boolean;
  canPay: boolean;
}
export interface BillingOverview {
  status: import('./types').BillingStatus;
  exempt: boolean;
  keyId: string;
  currency: string;
  prices: BillingPrice[];
  members: BillingMember[];
  business: string;
  /** The plan asked for or approved on (D-172). */
  suggestedPeriod?: BillingPeriod;
}
export interface BillingOrder {
  orderId: string;
  /** Paise. */
  amount: number;
  currency: string;
  keyId: string;
  business: string;
  description: string;
  members: string[];
  prefill: { name: string; email: string; contact: string };
}
export interface RazorpayResult {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}

export const billingApi = (code: string) => {
  const base = `/w/${enc(code)}/billing`;
  return {
    overview: () => api<BillingOverview>(base),
    order: (body: { period: BillingPeriod; membershipIds: string[] }) => api<BillingOrder>(`${base}/orders`, { method: 'POST', body }),
    verify: (body: RazorpayResult) => api<{ paid: boolean; members: number; status: import('./types').BillingStatus }>(`${base}/verify`, { method: 'POST', body }),
    /** File storage (D-198): free space, and yearly plans of 500 MB, 1 GB or 10 GB. */
    storage: () => api<StorageOverview>(`${base}/storage`),
    storageOrder: (body: { plan: string }) => api<BillingOrder>(`${base}/storage/orders`, { method: 'POST', body })
  };
};

export interface StoragePlan { key: string; label: string; mb: number; price: number; available: boolean }
export interface StoragePack {
  id: string;
  plan: string;
  label: string;
  mb: number;
  startsAt: string;
  endsAt: string;
  /** active now, upcoming (a renewal waiting its turn) or ended. */
  state: 'active' | 'upcoming' | 'ended';
  method: string;
  /** Who in the team bought it (or added it), and when (D-209). */
  boughtBy: string;
  boughtAt: string;
}
export interface StorageUse {
  unlimited: boolean;
  usedBytes: number;
  freeBytes: number;
  limitBytes: number;
  files: number;
  byKind: Array<{ kind: 'photos' | 'pdfs' | 'videos' | 'documents'; bytes: number; files: number }>;
  /** The plan giving the space now; none: the free space. */
  current?: StoragePack;
  packs: StoragePack[];
}
export interface StorageOverview {
  storage: StorageUse;
  freeMB: number;
  plans: StoragePlan[];
  months: number;
  currency: string;
  canBuy: boolean;
  paymentsReady: boolean;
}

export interface OwnerBillingOrder {
  id: string;
  business: string;
  code: string;
  paidBy: string;
  period: BillingPeriod;
  members: number;
  amountPaise: number;
  status: 'created' | 'paid' | 'failed';
  orderId: string;
  paymentId: string;
  createdAt: string;
  paidAt?: string;
  /** razorpay, or how the owner was paid offline (D-172). */
  method?: string;
  reference?: string;
  /** members, or storage with the plan bought (D-198). */
  kind?: 'members' | 'storage';
  storagePlan?: string;
  storageMB?: number;
}
export interface OwnerBilling {
  enabled: boolean;
  /** Razorpay's keys are set on the server. */
  ready: boolean;
  testMode: boolean;
  webhookReady: boolean;
  prices: BillingPrice[];
  orders: OwnerBillingOrder[];
  collectedPaise: number;
  freeStorageMB: number;
  storagePlans: StoragePlan[];
}

/** The owner's check of every business's files (D-199). */
export interface FileHealth {
  files: number;
  bytes: number;
  inDatabase: number;
  inBucket: number;
  withoutCategory: number;
  photosWithoutThumb: number;
  productsWithoutCover: number;
  missingBytes: number;
  verified: number;
  unreadable: string[];
  businesses: Array<{ business: string; code: string; files: number; bytes: number }>;
  sample: Array<{ business: string; name: string; previewUrl: string; downloadUrl: string }>;
}
export const ownerFilesApi = {
  health: (verify = false) => api<FileHealth>(`/platform/files/health${verify ? '?verify=1' : ''}`)
};

export const ownerBillingApi = {
  get: () => api<OwnerBilling>('/platform/billing'),
  save: (body: { enabled: boolean; prices: Record<BillingPeriod, number>; freeStorageMB?: number; storagePrices?: Record<string, number> }) => api<OwnerBilling>('/platform/billing', { method: 'PUT', body }),
  /** Storage paid in hand, or given free, for one business (D-198). */
  grantStorage: (body: { code: string; plan: string; months?: number; method: 'cash' | 'upi' | 'bank' | 'cheque' | 'free'; amount?: number; reference?: string }) =>
    api<StorageUse>('/platform/billing/storage', { method: 'POST', body }),
  /** The owner renews members of a business with a payment taken in hand (no Razorpay). */
  renew: (workspaceId: string, body: { plan: BillingPeriod; method: 'cash' | 'upi' | 'bank' | 'cheque'; amount?: number; reference?: string; membershipIds: string[] }) =>
    api<{ members: { membershipId: string; paidUntil?: string }[] }>(`/platform/workspaces/${encodeURIComponent(workspaceId)}/renew`, { method: 'POST', body })
};

// ---- Insurance agent (D-184): the report, and quotes shared with customers ----
export interface InsuranceReport {
  financialYear: string;
  cash: { collectedToday: number; remittedToday: number; heldForInsurers: number; incomeToday: number };
  months: Array<{ month: string; commission: number; fees: number; costs: number; profit: number; policies: number }>;
  monthsTotal: { month: string; commission: number; fees: number; costs: number; profit: number; policies: number };
  insurers: Array<{ name: string; expected: number; received: number; profit: number }>;
  classes: Array<{ name: string; expected: number; received: number; profit: number }>;
  years: Array<{ year: number; label: string; newPolicies: number; renewals: number; premiumFirm: number; premiumEstimated: number;
    commissionFirm: number; commissionEstimated: number; commissionActual: number; commissionPercent: number; planCommission?: number }>;
  commissionByYear: Array<{ insurer: string; policyYear: number; expectedPercent: number; actualPercent?: number; estimated: boolean }>;
  draft: boolean;
  unreconciled: { shortPaidCommissions: number; unmatchedStatementLines: number };
  assumptions: string[];
}

export interface SharedQuote {
  business: string;
  name: string;
  status: string;
  quoteDate?: string;
  validUntil?: string;
  subtotal?: number;
  discount?: number;
  tax?: number;
  total?: number;
  terms?: string;
  description?: string;
  currency?: string;
  lines: Array<{ name: string; quantity?: number; unitPrice?: number; taxAmount?: number; total?: number }>;
}

export function insuranceApi(code: string) {
  const base = `/w/${enc(code)}`;
  return {
    report: () => api<InsuranceReport>(`${base}/insurance/report`),
    shareQuote: (id: string) => api<{ token: string; url: string; expiresAt: string }>(`${base}/quotes/${enc(id)}/share`, { method: 'POST', body: {} })
  };
}

export interface DiaryRow { id: string; at: string; status: string; court: string; hall: string; matterId: string; matterCode: string; matter: string; caseNumber: string; client: string; caseType: string; purpose: string; advocateId: string; advocate: string; lastOutcome: string; notUpdated: boolean }
export interface CourtDiary { tiles: Record<'today' | 'next7' | 'notUpdated' | 'overdue' | 'missingDocs' | 'deadlines', number> & { unassigned?: number }; rows: DiaryRow[]; from: string; to: string }
export interface LegalService { name: string; price: number | null; priceBook: string; scope: Array<{ name: string; kind: string; note: string }>; documents: Array<{ name: string; kind: string; note: string }> }

export interface WorkloadRow { id: string; name: string; openMatters: number; hearings7: number; notUpdated: number; deadlines7: number; overdue: number }
export interface PortalView {
  business: string; matter: string; status: string; nextHearing?: { at: string; court: string; purpose: string };
  updates: Array<{ id: string; a: string; b: string }>; documents: Array<{ id: string; a: string; b: string; c: string }>; toSign: Array<{ id: string; a: string; b: string; c: string }>;
}

export const portalApi = {
  view: (token: string) => api<PortalView>(`/public/portal/${enc(token)}`),
  sign: (token: string, body: { documentId: string; name: string; agree: boolean }) => api<{ signed: boolean }>(`/public/portal/${enc(token)}/sign`, { method: 'POST', body }),
  upload: async (token: string, file: File, requirementId?: string) => {
    const fd = new FormData();
    fd.append('file', file);
    if (requirementId) fd.append('requirementId', requirementId);
    const res = await fetch(`${API_BASE}/public/portal/${enc(token)}/upload`, { method: 'POST', body: fd, credentials: 'omit' });
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      throw new Error((j.fieldErrors && Object.values(j.fieldErrors)[0]) || j.message || 'Upload failed');
    }
    return res.json();
  }
};

export interface WorkItem { kind: string; label: string; id: string; title: string; due: string; status: string; overdue: boolean }
export interface WorkMember { id: string; name: string; role: string; overdue: number; today: number; week: number }
export interface TeamWork { canSeeTeam: boolean; member: string; today: string; members: WorkMember[]; items: WorkItem[] }
export const workApi = (code: string) => ({
  get: (member?: string, days = 7) => api<TeamWork>(`/w/${enc(code)}/work?days=${days}${member ? `&member=${enc(member)}` : ''}`)
});

export function legalApi(code: string) {
  const base = `/w/${enc(code)}`;
  return {
    diary: (p: Record<string, string>) => api<CourtDiary>(`${base}/legal/diary?${new URLSearchParams(Object.entries(p).filter(([, v]) => v)).toString()}`),
    service: (id: string) => api<LegalService>(`${base}/legal/services/${enc(id)}`),
    notify: (id: string) => api<{ notified: boolean }>(`${base}/legal/hearings/${enc(id)}/notify`, { method: 'POST', body: {} }),
    workload: () => api<{ rows: WorkloadRow[] }>(`${base}/legal/workload`),
    portalLink: (id: string) => api<{ url: string; expiresAt: string }>(`${base}/legal_matters/${enc(id)}/portal-link`, { method: 'POST', body: {} }),
    requestDocuments: (id: string) => api<{ requested: string[]; message: string }>(`${base}/legal_matters/${enc(id)}/request-documents`, { method: 'POST', body: {} })
  };
}

export interface WaTemplate { name: string; language: string; category: string; status: string; params: number }
export interface WaStatus {
  connected: boolean; status?: string; displayPhone?: string; businessName?: string; connectedVia?: string; webhookSubscribed?: boolean; lastError?: string;
  templates?: WaTemplate[]; messageTemplate?: string; canManage?: boolean; webhookReady?: boolean; embeddedSignup?: { appId: string; configId: string; version: string };
}
export interface WaMessage { id: string; direction: 'in' | 'out'; kind: string; body: string; template?: string; mediaName?: string; hasMedia: boolean; status: string; errorCode?: number; errorText?: string; at: string; by?: string }
export interface WaChat { connected: boolean; phone: string; messages: WaMessage[]; windowOpen?: boolean; windowEndsAt?: string; notOnWhatsApp?: boolean; account?: { displayPhone: string; status: string; templates: WaTemplate[]; messageTemplate?: string } }

export function waApi(code: string) {
  const base = `/w/${enc(code)}`;
  return {
    status: () => api<WaStatus>(`${base}/whatsapp`),
    connect: (body: { phoneNumberId: string; wabaId?: string; token?: string; code?: string }) => api<WaStatus>(`${base}/whatsapp/connect`, { method: 'POST', body }),
    check: () => api<WaStatus>(`${base}/whatsapp/check`, { method: 'POST', body: {} }),
    disconnect: () => api<WaStatus>(`${base}/whatsapp/disconnect`, { method: 'POST', body: {} }),
    chat: (object: string, id: string) => api<WaChat>(`${base}/crm/${enc(object)}/${enc(id)}/whatsapp`),
    send: (object: string, id: string, body: { text?: string; template?: string; language?: string; params?: string[]; quoteId?: string; productId?: string; productIds?: string[] }) =>
      api<{ id: string }>(`${base}/crm/${enc(object)}/${enc(id)}/whatsapp`, { method: 'POST', body }),
    mediaUrl: (id: string) => `${API_BASE}${base}/whatsapp/media/${enc(id)}`
  };
}

export const sharedDocApi = {
  quote: (token: string) => api<SharedQuote>(`/public/shared/${enc(token)}`)
};

/** Facebook & Instagram lead ads (D-212). `base` is '/platform' (owner) or '/w/<code>'. */
export interface MetaLeadForm { id: string; name: string; status: string; ownerId?: string | null; ownerName: string; leads: number; lastLeadAt?: string | null; itemObject: string; itemId: string; itemLabel: string; url: string }
export interface MetaLeadPage { pageId: string; name: string; picture: string; subscribed: boolean; status: string; lastError: string; lastLeadAt?: string | null; lastSyncAt?: string | null; forms: MetaLeadForm[]; url: string; formsUrl: string; leadsUrl: string }
export interface MetaLeadEvent { id: string; status: 'new' | 'done' | 'failed'; error: string; leadId?: string | null; name: string; platform: string; campaign: string; ad: string; via: string; receivedAt: string; page: string; form: string; campaignId: string; adId: string; campaignUrl: string; adUrl: string }
export interface MetaLeadsStatus { ready: boolean; canEdit: boolean; webhookReady: boolean; webhookError?: string; pages: MetaLeadPage[]; recent: MetaLeadEvent[]; leadsTotal: number; leadsToday: number; found?: number; adAccounts: number }

export type MetaRange = 'today' | '7d' | '30d' | '90d' | 'all';
export interface MetaStats { spend: number; impressions: number; reach: number; clicks: number; metaLeads: number; costPerLead: number; crmLeads: number; converted: number }
export interface MetaCampaign extends MetaStats {
  id: string; name: string; accountId: string; accountName: string; currency: string; objective: string; status: string; effectiveStatus: string;
  dailyBudget: number; lifetimeBudget: number; startTime: string; stopTime: string; lastLeadAt?: string | null; fromLeadsOnly: boolean; url: string;
}
export interface MetaAdAccount { id: string; name: string; currency: string; status: number; business: string; error: string; expiresAt?: string | null; url: string }
export interface MetaCampaigns { range: MetaRange; accounts: MetaAdAccount[]; campaigns: MetaCampaign[]; totals: MetaStats; active: number; currency: string; fetchedAt: string; adsManagerUrl: string }
export interface MetaCampaignAd { id: string; name: string; status?: string; adSet?: string; url: string; stats?: MetaStats }
export interface MetaCampaignDetail {
  range: MetaRange; campaign: MetaCampaign; ads: MetaCampaignAd[];
  days: { date: string; spend: number; impressions: number; clicks: number; leads: number }[];
  leads: { leadId?: string | null; name: string; ad: string; adId: string; platform: string; receivedAt: string; status: string; owner: string }[];
}

export function metaLeadsApi(base: string) {
  return {
    status: () => api<MetaLeadsStatus>(`${base}/meta-leads`),
    connect: (back: string) => api<{ url: string }>(`${base}/meta-leads/connect`, { method: 'POST', body: { back, origin: window.location.origin } }),
    check: (pageId: string) => api<MetaLeadsStatus>(`${base}/meta-leads/pages/${enc(pageId)}/check`, { method: 'POST', body: {} }),
    disconnect: (pageId: string) => api<MetaLeadsStatus>(`${base}/meta-leads/pages/${enc(pageId)}`, { method: 'DELETE' }),
    setOwner: (formId: string, ownerId: string) => api<MetaLeadsStatus>(`${base}/meta-leads/forms/${enc(formId)}`, { method: 'PUT', body: { ownerId } }),
    setItem: (formId: string, item: { object: string; id: string; label: string }) =>
      api<MetaLeadsStatus>(`${base}/meta-leads/forms/${enc(formId)}/item`, { method: 'PUT', body: item }),
    campaigns: (range: MetaRange, refresh = false) => api<MetaCampaigns>(`${base}/meta-leads/campaigns${qs({ range, refresh: refresh ? '1' : undefined })}`),
    campaign: (id: string, range: MetaRange) => api<MetaCampaignDetail>(`${base}/meta-leads/campaigns/${enc(id)}${qs({ range })}`),
    removeAdAccount: (id: string) => api<{ ok: boolean }>(`${base}/meta-leads/ad-accounts/${enc(id)}`, { method: 'DELETE' })
  };
}
