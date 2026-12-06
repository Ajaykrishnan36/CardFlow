// Phone layout v2 (D-193): who sees which footer tabs, what the drawer holds, and what stays
// on the desktop. The one place that decides "who sees what on the phone".
//
// Rule: hiding something here only takes it out of the phone MENUS. Its data, its pages and
// every link to it keep working (a hidden list opened by link shows the desktop page at phone
// width). To bring an item back, delete its line.
import { Home, Users, Handshake, Package, Wrench, CalendarDays, ListChecks, FileText } from 'lucide-react';

// ---------- personas ----------
export const PERSONAS = ['owner', 'admin', 'sales', 'service', 'customer'];

const ROLE_PERSONA = {
  SUPER_ADMIN: 'owner',
  ADMIN: 'admin',
  SALES_STAFF: 'sales',
  SALES_EXEC: 'sales',
  SERVICE_STAFF: 'service',
  SERVICE_EXEC: 'service',
  DELIVERY: 'service',
  END_USER: 'customer'
  // Other trade roles (Senior Advocate, Accountant, Legal assistant…) are placed by what they
  // can open: see personaFromAccess.
};

/** Which Home and footer a person gets. `active` = the open business, `has` = may open a list. */
export function personaOf(active, has) {
  if (active?.owner) return 'owner';
  const key = String(active?.roleKey || '').toUpperCase();
  if (ROLE_PERSONA[key]) return ROLE_PERSONA[key];
  return personaFromAccess(has);
}

function personaFromAccess(has) {
  const sells = has('leads') || has('opportunities') || has('quotes') || has('legal_matters') || has('insurance_policies');
  const serves = has('work_orders') || has('cases') || has('service_dues') || has('appointments') || has('court_hearings');
  if (serves && !sells) return 'service';
  if (sells) return 'sales';
  return 'customer';
}

// ---------- footer tabs ----------
// Each tab = the lists it holds (pills on top), in order. A tab shows only when the person can
// open at least one of them; lists of an industry pack that isn't switched on are skipped by has().
const T = {
  home: { id: 'home', label: 'Home', icon: Home, objects: [] },
  customers: { id: 'customers', label: 'Customers', icon: Users, objects: ['leads', 'accounts', 'contacts'] },
  sales: { id: 'sales', label: 'Sales', icon: Handshake,
    objects: ['opportunities', 'quotes', 'test_rides', 'vehicle_bookings', 'sales_orders', 'insurance_policies', 'legal_matters', 'property_bookings'] },
  products: { id: 'products', label: 'Products', icon: Package,
    objects: ['catalog_items', 'catalog_entries', 'price_books', 'vehicle_stock', 'stock_lots', 'product_categories', 'salon_products', 'property_units'] },
  service: { id: 'service', label: 'Service', icon: Wrench,
    objects: ['work_orders', 'cases', 'service_dues', 'appointments', 'court_hearings', 'assets', 'invoices', 'payments'] },
  myday: { id: 'myday', label: 'My day', icon: ListChecks, objects: ['tasks', 'events', 'appointments'] },
  jobs: { id: 'jobs', label: 'Jobs', icon: Wrench, objects: ['work_orders', 'cases', 'legal_matters'] },
  schedule: { id: 'schedule', label: 'Schedule', icon: CalendarDays, objects: ['service_dues', 'appointments', 'court_hearings', 'events', 'tasks'] },
  parts: { id: 'parts', label: 'Parts', icon: Package, objects: ['stock_lots', 'vehicle_stock', 'catalog_items'] },
  mine: { id: 'mine', label: 'My items', icon: FileText, objects: ['sales_orders', 'invoices', 'cases', 'appointments'] }
};

export const TAB_PROFILES = {
  owner: [T.home, T.customers, T.sales, T.products, T.service],
  admin: [T.home, T.customers, T.sales, T.products, T.service],
  sales: [T.home, T.customers, T.sales, { ...T.products, label: 'Catalog' }, T.myday],
  service: [T.home, T.jobs, T.schedule, T.customers, T.parts],
  customer: [T.home, T.mine]
};

// Industry words for the tabs, and which list each tab opens first (the words change, the
// objects underneath stay the same). Keys are the industry keys of access/industry.go; a
// furniture shop is a Retail or Manufacturing business of type "furniture".
const INDUSTRY_TABS = {
  retail: {},
  furniture: {
    sales: { label: 'Quotes', objects: ['quotes', 'opportunities'] },
    products: { label: 'Catalog', objects: ['catalog_items', 'product_categories', 'catalog_entries', 'price_books', 'stock_lots'] },
    service: { label: 'Orders', objects: ['sales_orders', 'invoices', 'payments', 'cases', 'work_orders', 'assets'] }
  },
  wholesale: {
    customers: { label: 'Dealers', objects: ['accounts', 'contacts', 'leads'] },
    sales: { label: 'Orders', objects: ['sales_orders', 'quotes', 'opportunities'] },
    products: { label: 'Price books', objects: ['price_books', 'catalog_items', 'catalog_entries', 'stock_lots'] },
    service: { label: 'Payments', objects: ['payments', 'invoices', 'cases', 'work_orders', 'assets'] }
  },
  automotive: { products: { label: 'Vehicles' } },
  manufacturing: {
    sales: { objects: ['opportunities', 'quotes'] },
    service: { label: 'Orders', objects: ['sales_orders', 'work_orders', 'invoices', 'payments', 'cases', 'assets'] }
  },
  agriculture: {
    customers: { label: 'Buyers', objects: ['accounts', 'contacts', 'leads'] },
    sales: { label: 'Orders', objects: ['sales_orders', 'quotes', 'opportunities'] },
    service: { label: 'Payments', objects: ['payments', 'invoices', 'cases', 'work_orders', 'assets'] }
  },
  transport: {
    sales: { label: 'Bookings', objects: ['sales_orders', 'quotes', 'opportunities'] },
    products: { label: 'Rates', objects: ['price_books', 'catalog_items', 'catalog_entries'] },
    service: { label: 'Trips', objects: ['work_orders', 'cases', 'invoices', 'payments', 'assets'] }
  },
  services: {
    sales: { label: 'Estimates', objects: ['quotes', 'opportunities', 'sales_orders'] },
    products: { label: 'Services' },
    service: { label: 'Visits', objects: ['appointments', 'work_orders', 'cases', 'invoices', 'payments', 'assets'] }
  },
  real_estate: {
    customers: { label: 'Leads' },
    sales: { label: 'Bookings', objects: ['property_bookings', 'opportunities', 'quotes', 'sales_orders'] },
    products: { label: 'Units', objects: ['property_units', 'catalog_items', 'price_books'] },
    service: { label: 'Site visits', objects: ['property_visits', 'appointments', 'cases', 'invoices', 'payments'] }
  },
  construction: {
    customers: { label: 'Clients', objects: ['accounts', 'contacts', 'leads'] },
    sales: { label: 'Estimates', objects: ['quotes', 'opportunities', 'sales_orders'] },
    products: { label: 'Materials', objects: ['catalog_items', 'stock_lots', 'price_books', 'catalog_entries'] },
    service: { label: 'Projects', objects: ['work_orders', 'cases', 'invoices', 'payments', 'assets'] }
  },
  education: {
    customers: { label: 'Enquiries' },
    sales: { label: 'Admissions', objects: ['opportunities', 'quotes', 'sales_orders'] },
    products: { label: 'Courses' },
    service: { label: 'Fees', objects: ['invoices', 'payments', 'instalments', 'cases', 'appointments'] }
  },
  healthcare: {
    customers: { label: 'Patients', objects: ['contacts', 'leads', 'accounts'] },
    sales: { label: 'Packages', objects: ['memberships', 'opportunities', 'quotes', 'sales_orders'] },
    products: { label: 'Services' },
    service: { label: 'Appointments', objects: ['appointments', 'cases', 'invoices', 'payments', 'work_orders'] },
    schedule: { label: 'Appointments' }
  },
  hospitality: {
    customers: { label: 'Guests', objects: ['contacts', 'accounts', 'leads'] },
    sales: { label: 'Bookings', objects: ['sales_orders', 'opportunities', 'quotes'] },
    products: { label: 'Packages' },
    service: { label: 'Billing', objects: ['invoices', 'payments', 'cases', 'appointments', 'work_orders'] }
  },
  technology: {
    customers: { label: 'Leads' },
    sales: { label: 'Deals' },
    service: { label: 'Support', objects: ['cases', 'work_orders', 'invoices', 'payments', 'assets'] }
  },
  finance: { sales: { label: 'Applications' } },
  insurance: {
    sales: { label: 'Policies', objects: ['insurance_policies', 'opportunities', 'quotes'] },
    products: { label: 'Plans' },
    service: { label: 'Claims', objects: ['insurance_claims', 'premium_dues', 'cases', 'appointments', 'payments'] }
  },
  legal: {
    customers: { label: 'Clients', objects: ['contacts', 'leads', 'accounts'] },
    sales: { label: 'Matters', objects: ['legal_matters', 'opportunities', 'quotes'] },
    products: { label: 'Services' },
    service: { label: 'Diary', objects: ['court_hearings', 'legal_deadlines', 'appointments', 'cases', 'invoices', 'payments'] },
    jobs: { label: 'Matters', objects: ['legal_matters', 'cases'] },
    schedule: { label: 'Diary', objects: ['court_hearings', 'legal_deadlines', 'appointments', 'tasks'] }
  },
  beauty: {
    customers: { label: 'Clients', objects: ['contacts', 'leads', 'accounts'] },
    sales: { label: 'Packages', objects: ['client_packages', 'memberships', 'opportunities', 'quotes'] },
    products: { label: 'Services', objects: ['catalog_items', 'salon_products', 'price_books'] },
    service: { label: 'Appointments', objects: ['appointments', 'kit_bookings', 'invoices', 'payments', 'cases'] }
  },
  other: {}
};

/** The industry key used for words: "furniture" for a furniture shop, else the industry. */
export function industryOf(context) {
  const trade = context?.workspace?.trade || {};
  if (trade.businessTypeKey === 'furniture' && (trade.industryKey === 'retail' || trade.industryKey === 'manufacturing')) return 'furniture';
  return trade.industryKey || 'other';
}

/** The footer for this person in this business. */
export function tabsFor({ persona, industry, has }) {
  const words = INDUSTRY_TABS[industry] || {};
  return (TAB_PROFILES[persona] || TAB_PROFILES.sales)
    .map((t) => {
      const w = words[t.id] || {};
      const objects = (w.objects || t.objects).filter((o) => has(o));
      return { ...t, label: w.label || t.label, objects };
    })
    .filter((t) => t.id === 'home' || t.objects.length > 0);
}

// ---------- drawer ----------
// The drawer lists everything readable that isn't a footer tab. These groups set the order and
// the heading for known lists; anything else (an industry pack's lists) keeps the server's group.
export const DRAWER_GROUPS = [
  { name: 'Work', keys: ['tasks', 'upcoming', 'events', 'appointments', 'notes', 'call_logs', 'communications', 'cards', 'approvals', 'work'] },
  { name: 'Sales', keys: ['leads', 'contacts', 'accounts', 'opportunities', 'quotes', 'sales_orders', 'contracts', 'instalments', 'payments', 'invoices', 'customers', 'test_rides', 'vehicle_bookings'] },
  { name: 'Products & stock', keys: ['catalog_items', 'catalog_entries', 'services', 'price_books', 'stock_lots', 'stock_moves', 'vehicle_stock', 'product_categories'] },
  { name: 'Service', keys: ['cases', 'work_orders', 'service_dues', 'assets', 'service_resources', 'resource_absences', 'solutions', 'memberships', 'due_items', 'care_schedules'] },
  { name: 'Purchasing & money', keys: ['purchase_orders', 'vendors', 'income', 'expenses'] },
  { name: 'Insights', keys: ['pipeline', 'reports'] }
];

// ---------- desktop only ----------
// Taken OUT OF THE PHONE MENUS ONLY. Links still open. To bring one back, delete its line.
// Keys are the last part of a menu entry's address (an object key, or a page like "forecasts").
export const MOBILE_HIDDEN = new Set([
  'consents', // privacy admin — rare, a desktop task
  'privacy_requests', // privacy admin — rare, a desktop task
  'territories', // sales setup
  'subscriptions', // rarely used by phone users
  'payout_entries', // commissions & payouts — accounts work
  'checklist_templates', // setup
  'checklist_items', // setup (steps show inside their record)
  'doc_revisions', // document versions — shown inside the record
  'business_branches', // setup
  'item_reservations', // shown inside stock and quotes
  'entitlements', // service setup
  'sla_policies', // service setup
  'refunds', // finance desk
  'credit_notes', // finance desk
  'debit_notes', // finance desk
  'adjustments', // finance desk
  'forecasts', // desktop analysis
  'dashboards', // dashboard builder (the phone Home covers it)
  'workflows', // automation setup
  'campaigns', // email campaigns
  'campaign-results', // email campaigns
  'customers', // customer health — a desktop analysis page
  // industry setup screens
  'courts', 'deadline_templates', 'ethical_walls', 'data_breaches', 'service_scopes', 'service_requirements',
  'premium_rates', 'commission_rules', 'book_batches', 'book_rows', 'statement_lines', 'commission_invoices', 'advocate_profiles'
]);

/** Settings pages that stay on the desktop (one "More settings on desktop" row says so). */
export const DESKTOP_SETTINGS = ['Pricing & approvals', 'Email & calendar', 'Teams', 'Single sign-on', 'Objects & fields', 'Web forms', 'API & webhooks'];

/** The key of a menu entry: the last part of its address, without the query. */
export function navKey(item) {
  return String(item.path || '').split('?')[0].split('/').pop();
}

/** True when a menu entry may appear in the phone menus. */
export function phoneShows(item) {
  return !MOBILE_HIDDEN.has(navKey(item)) && !MOBILE_HIDDEN.has(item.key);
}

/**
 * The drawer's groups for this person: every menu entry they have, minus Home, the settings,
 * the lists already on their footer and what stays on the desktop.
 */
export function drawerGroups(navigation, tabs) {
  const onTabs = new Set(tabs.flatMap((t) => t.objects));
  const items = (navigation || []).filter((n) => {
    if (n.key === 'home' || n.group === 'Settings' || n.group === 'Account') return false;
    if (!phoneShows(n)) return false;
    // A filtered list (Vendors, Services, Unassigned leads) is its own entry even when its object is a tab.
    const plain = !String(n.path || '').includes('?');
    return !(plain && onTabs.has(navKey(n)));
  });
  const groupOf = (n) => {
    const k = n.path.includes('?') ? n.key : navKey(n);
    const g = DRAWER_GROUPS.find((x) => x.keys.includes(k) || x.keys.includes(n.key));
    return g ? g.name : n.group || 'More';
  };
  const out = [];
  items.forEach((n) => {
    const name = groupOf(n);
    let g = out.find((x) => x.name === name);
    if (!g) {
      g = { name, items: [] };
      out.push(g);
    }
    g.items.push(n);
  });
  const rank = (name) => {
    const i = DRAWER_GROUPS.findIndex((g) => g.name === name);
    return i < 0 ? 100 : i;
  };
  return out.sort((a, b) => rank(a.name) - rank(b.name));
}
