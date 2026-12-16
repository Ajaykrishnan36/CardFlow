// CRM API for the phone layout. It uses the same client as the desktop CRM, so both
// share one session (the browser's sign-in cookie, or the native shell's token) and one
// error shape. Errors are thrown — screens show the server's message, never a fake success.
import { photoAsJpeg } from '@crm/lib/photo-jpeg';
import { api, ApiError, API_BASE, IS_NATIVE, sessionToken } from '@crm/api/client';
import { forgetFile, rememberCovers, rememberFile } from './liveLinks';

export const CrmError = ApiError;

export function newIdempotencyKey() {
  return `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function qs(params = {}) {
  const parts = [];
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  });
  return parts.length ? `?${parts.join('&')}` : '';
}

export function crm(path, { method = 'GET', body, idempotencyKey } = {}) {
  return api(path, { method, body, headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined });
}

const w = (code) => `/w/${encodeURIComponent(code)}`;

export const crmApi = {
  me: () => crm('/me'),
  logoutAll: () => crm('/auth/logout-all', { method: 'POST' }),
  renew: () => crm('/auth/session/renew', { method: 'POST' }),
  sessions: () => crm('/me/sessions').then((r) => r.data || []),
  revokeSession: (id) => crm(`/me/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  updateMe: (body) => crm('/me', { method: 'PATCH', body }),
  requestEmailCode: (email) => crm('/me/email/request', { method: 'POST', body: { email } }),
  verifyEmail: (email, code) => crm('/me/email/verify', { method: 'POST', body: { email, code } }),
  setPassword: (newPassword, currentPassword) => crm('/me/password', { method: 'POST', body: { newPassword, currentPassword } }),
  requestPhoneChange: (phone) => crm('/me/phone/request', { method: 'POST', body: { phone } }),
  verifyPhoneChange: (phone, code) => crm('/me/phone/verify', { method: 'POST', body: { phone, code } }),

  businesses: () => crm('/businesses'),
  createBusiness: (body, idempotencyKey) => crm('/businesses', { method: 'POST', body, idempotencyKey }),
  business: (code) => crm(`${w(code)}/business`),
  updateBusiness: (code, body) => crm(`${w(code)}/business`, { method: 'PATCH', body }),

  context: (code) => crm(`${w(code)}/context`),
  summary: (code, params) => crm(`${w(code)}/dashboard/summary${qs(params)}`),
  rcPending: (code) => crm(`${w(code)}/rc-pending`),
  work: (code, member) => crm(`${w(code)}/work${qs({ days: 7, member })}`),

  meta: (code, object) => crm(`${w(code)}/crm/meta/${object}`),
  list: (code, object, params) => crm(`${w(code)}/crm/${object}${qs(params)}`),
  get: (code, object, id) => crm(`${w(code)}/crm/${object}/${encodeURIComponent(id)}`),
  create: (code, object, values, idempotencyKey) => crm(`${w(code)}/crm/${object}`, { method: 'POST', body: { values }, idempotencyKey }),
  update: (code, object, id, values, expectedVersion) =>
    crm(`${w(code)}/crm/${object}/${encodeURIComponent(id)}`, { method: 'PATCH', body: { values, expectedVersion } }),
  remove: (code, object, id) => crm(`${w(code)}/crm/${object}/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  uiLayout: (code) => crm(`${w(code)}/ui-layout`),
  documentLines: (code, object, id) => crm(`${w(code)}/${object}/${encodeURIComponent(id)}/lines`),
  convertQuote: (code, id) => crm(`${w(code)}/quotes/${encodeURIComponent(id)}/convert`, { method: 'POST' }),
  invoiceOrder: (code, id) => crm(`${w(code)}/sales_orders/${encodeURIComponent(id)}/invoice`, { method: 'POST' }),
  invoiceWorkOrder: (code, id) => crm(`${w(code)}/work_orders/${encodeURIComponent(id)}/invoice`, { method: 'POST' }),
  caseWorkOrder: (code, id) => crm(`${w(code)}/cases/${encodeURIComponent(id)}/work-order`, { method: 'POST' }),
  contactRoles: (code, object, id) => crm(`${w(code)}/crm/${object}/${encodeURIComponent(id)}/contact-roles`),
  recordTeam: (code, object, id) => crm(`${w(code)}/crm/${object}/${encodeURIComponent(id)}/team`),
  invoiceLedger: (code, id) => crm(`${w(code)}/invoices/${encodeURIComponent(id)}/payments`),
  caseSla: (code, id) => crm(`${w(code)}/cases/${encodeURIComponent(id)}/sla`),
  renewContract: (code, id, body) => crm(`${w(code)}/contracts/${encodeURIComponent(id)}/renew`, { method: 'POST', body }),
  lookup: (code, target, q = '') => crm(`${w(code)}/lookup/${target}${qs({ q })}`).then((r) => r.data || []),
  timeline: (code, object, id) => crm(`${w(code)}/crm/${object}/${encodeURIComponent(id)}/timeline${qs({ limit: 30 })}`).then((r) => r.data || []),
  addNote: (code, object, id, body, kind = 'note') => crm(`${w(code)}/crm/${object}/${encodeURIComponent(id)}/notes`, { method: 'POST', body: { body, kind } }),
  pricePreview: (code, body) => crm(`${w(code)}/pricing/preview`, { method: 'POST', body }),
  convertLead: (code, id, body, idempotencyKey) => crm(`${w(code)}/crm/leads/${encodeURIComponent(id)}/convert`, { method: 'POST', body, idempotencyKey }),

  cards: (code, params) => crm(`${w(code)}/cards${qs(params)}`),
  card: (code, id) => crm(`${w(code)}/cards/${encodeURIComponent(id)}`),
  matchCard: (code, card) => crm(`${w(code)}/cards/match`, { method: 'POST', body: card }),
  saveCard: (code, body, idempotencyKey) => crm(`${w(code)}/cards`, { method: 'POST', body, idempotencyKey }),
  unlinkCard: (code, cardId, linkId) => crm(`${w(code)}/cards/${encodeURIComponent(cardId)}/links/${encodeURIComponent(linkId)}`, { method: 'DELETE' }),

  plan: (code) => crm(`${w(code)}/plan`),
  gettingStarted: (code) => crm(`${w(code)}/getting-started`),

  // Phone layout v2 (D-193).
  /** One search across every list the person can read (the desktop ⌘K search). */
  search: (code, q, limit = 5) => crm(`${w(code)}/search${qs({ q, limit })}`).then((r) => r.data || []),
  /** The role Homes: this period and the one before, funnel, team, stock, service, approvals. */
  pulse: (code, params) => crm(`${w(code)}/mobile/home${qs(params)}`),
  notifications: (code, params) => crm(`${w(code)}/notifications${qs(params)}`),
  readNotifications: (code, body) => crm(`${w(code)}/notifications/read`, { method: 'POST', body }),
  favorites: (code) => crm(`${w(code)}/favorites`).then((r) => r.data || []),
  approvals: (code, status = 'pending', page = {}) => crm(`${w(code)}/approvals${qs({ status, ...page })}`),
  decideApproval: (code, id, status, note) => crm(`${w(code)}/approvals/${encodeURIComponent(id)}/decide`, { method: 'POST', body: { status, note } }),
  billing: (code) => crm(`${w(code)}/billing`),
  whatsapp: (code) => crm(`${w(code)}/whatsapp`),
  setTarget: (code, body) => crm(`${w(code)}/mobile/targets`, { method: 'PUT', body }),
  bookEntries: (code, priceBookId) => crm(`${w(code)}/price-book-entries${qs({ priceBookId })}`).then((r) => r.data || []),
  priceEntries: (code, itemId) => crm(`${w(code)}/price-book-entries${qs({ itemId })}`).then((r) => r.data || []),
  savePriceEntry: (code, body) => crm(`${w(code)}/price-book-entries`, { method: 'POST', body }),
  files: (code, object, id) => crm(`${w(code)}/crm/${object}/${encodeURIComponent(id)}/files`).then((r) => (r.data || []).map(rememberFile)),
  /** The cover photo of each record, for photo grids: { [recordId]: fileId } (its live thumbnail is remembered). */
  covers: (code, object, ids) => crm(`${w(code)}/mobile/covers${qs({ object, ids: ids.join(',') })}`).then(rememberCovers),
  fileUrl: (code, fileId, inline = true) => `${API_BASE}${w(code)}/files/${encodeURIComponent(fileId)}${inline ? '?inline=1' : ''}`,
  deleteFile: (code, fileId) => crm(`${w(code)}/files/${encodeURIComponent(fileId)}`, { method: 'DELETE' }).then((r) => { forgetFile(fileId); return r; }),
  uploadFile: (code, object, id, file, field) => upload(`${w(code)}/crm/${object}/${encodeURIComponent(id)}/files`, file, field).then(rememberFile),
  /** A new version of a file in the same place; the old one and its links are erased. */
  replaceFile: (code, fileId, file) => upload(`${w(code)}/files/${encodeURIComponent(fileId)}`, file, undefined, 'PUT').then((f) => { forgetFile(fileId); return rememberFile(f); }),
  setCover: (code, fileId) => crm(`${w(code)}/files/${encodeURIComponent(fileId)}`, { method: 'PATCH', body: { cover: true } }),
  /** A link to send a customer (1–30 days). */
  shareFile: (code, fileId, days = 7, mode = 'preview') => crm(`${w(code)}/files/${encodeURIComponent(fileId)}/share`, { method: 'POST', body: { days, mode } })
};

/** A multipart upload with the session of this device (cookie + CSRF, or the app's token). */
async function upload(path, file, field, method = 'POST') {
  // Photos WhatsApp can't take (AVIF, WebP, HEIC) go up as JPEG (D-202).
  if (file && typeof File !== 'undefined' && file instanceof File) file = await photoAsJpeg(file);
  const fd = new FormData();
  fd.append('file', file);
  if (field) fd.append('field', field);
  const headers = { Accept: 'application/json' };
  if (IS_NATIVE) {
    headers['X-Session-Transport'] = 'bearer';
    const token = sessionToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  } else {
    const csrf = document.cookie.split('; ').find((c) => c.startsWith('crm_csrf='))?.split('=')[1] || '';
    headers['X-CSRF-Token'] = decodeURIComponent(csrf);
  }
  let res;
  try {
    res = await fetch(API_BASE + path, { method, body: fd, headers, credentials: IS_NATIVE ? 'omit' : 'same-origin' });
  } catch (e) {
    throw new ApiError(0, 'network_error', 'No connection. Check your internet and try again.');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.code || `http_${res.status}`, data?.message || 'The upload failed.', data?.fieldErrors || {}, data?.requestId);
  return data;
}

/** The first thing to show from an error: a field message if there is one, else the message. */
export function errorText(e) {
  if (e instanceof ApiError) {
    const first = Object.values(e.fieldErrors || {})[0];
    return first || e.message;
  }
  return 'Something went wrong. Please try again.';
}
