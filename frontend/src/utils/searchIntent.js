// Where a search should go before it reaches the server (D-193): a phone number, a vehicle
// number or a record code goes straight to its place; "new lead" opens the form; a module's
// name opens that list. Everything else is a plain search.

const digits = (s) => String(s || '').replace(/\D/g, '');

/** Words people say for "create" in English and Tamil (typed or spoken). */
const CREATE = /^(new|add|create|puthu|pudhu|சேர்|புதிய)\s+(.+)$/i;

/**
 * @param raw  what was typed or spoken
 * @param nav  the person's menu entries [{ key, label, path }]
 */
export function searchIntent(raw, nav = []) {
  const q = String(raw || '').trim();
  if (!q) return { kind: 'empty' };
  const d = digits(q);
  if (d.length >= 6 && /^[\d\s+\-().]+$/.test(q)) return { kind: 'phone', q: d.length > 10 ? d.slice(-10) : d };
  // Indian registration numbers: TN09AB1234, TN 09 AB 1234, KA-01-Z-12, 22BH1234AA.
  if (/^[A-Z]{2}[\s-]?\d{1,2}[\s-]?[A-Z]{0,3}[\s-]?\d{3,4}$/i.test(q) || /^\d{2}BH\d{4}[A-Z]{1,2}$/i.test(q.replace(/[\s-]/g, ''))) {
    return { kind: 'vehicle', q: q.replace(/[\s-]/g, '').toUpperCase() };
  }
  if (/^[A-Z]{1,5}-\d{2,}$/i.test(q)) return { kind: 'code', q: q.toUpperCase() };
  const cmd = q.match(CREATE);
  if (cmd) return { kind: 'create', word: cmd[2].toLowerCase().trim() };
  const low = q.toLowerCase();
  const hit = nav.find((n) => String(n.label || '').toLowerCase() === low);
  if (hit) return { kind: 'open', item: hit };
  return { kind: 'text', q };
}

/** The object a "new …" word means, among the objects this person can create. */
export function createTarget(word, nav = []) {
  const w = String(word || '').toLowerCase().replace(/s$/, '');
  const aliases = { deal: 'opportunities', opportunity: 'opportunities', lead: 'leads', contact: 'contacts', account: 'accounts', customer: 'contacts',
    quote: 'quotes', task: 'tasks', meeting: 'events', 'test ride': 'test_rides', booking: 'vehicle_bookings', job: 'work_orders', 'job card': 'work_orders',
    case: 'cases', invoice: 'invoices', payment: 'payments', product: 'catalog_items', appointment: 'appointments', expense: 'expenses', income: 'income',
    client: 'contacts', patient: 'contacts', matter: 'legal_matters', hearing: 'court_hearings', policy: 'insurance_policies' };
  if (aliases[w]) return aliases[w];
  const hit = nav.find((n) => String(n.label || '').toLowerCase().replace(/s$/, '') === w);
  return hit ? String(hit.path).split('?')[0].split('/').pop() : '';
}

// The last searches and opened records on this device (never sent anywhere).
const KEY = 'crm.mobile.recent';

export function readRecent() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '{}');
    return { searches: Array.isArray(v.searches) ? v.searches : [], records: Array.isArray(v.records) ? v.records : [] };
  } catch (e) {
    return { searches: [], records: [] };
  }
}

function writeRecent(v) {
  try {
    localStorage.setItem(KEY, JSON.stringify(v));
  } catch (e) {
    // Storage blocked: recent items just aren't kept.
  }
}

export function rememberSearch(q) {
  const t = String(q || '').trim();
  if (t.length < 2) return;
  const r = readRecent();
  writeRecent({ ...r, searches: [t, ...r.searches.filter((x) => x.toLowerCase() !== t.toLowerCase())].slice(0, 8) });
}

export function rememberRecord(rec) {
  if (!rec?.id || !rec?.object) return;
  const r = readRecent();
  const item = { object: rec.object, id: rec.id, title: rec.title || '', subtitle: rec.subtitle || '' };
  writeRecent({ ...r, records: [item, ...r.records.filter((x) => !(x.id === rec.id && x.object === rec.object))].slice(0, 8) });
}
