import { Home, Users, Package, Handshake, Wrench } from 'lucide-react';

// The phone's five footer tabs (D-191): Home, then four groups of record lists. Each group shows
// only the lists this person has in their menu; the first one opens by default.
export const SECTIONS = [
  { id: 'home', label: 'Home', icon: Home, objects: [] },
  { id: 'customers', label: 'Customers', icon: Users, objects: ['leads', 'contacts', 'accounts'] },
  { id: 'products', label: 'Products', icon: Package, objects: ['catalog_items', 'catalog_entries', 'price_books', 'vehicle_stock', 'stock_lots', 'product_categories', 'salon_products', 'property_units'] },
  { id: 'sales', label: 'Sales', icon: Handshake, objects: ['opportunities', 'test_rides', 'quotes', 'sales_orders', 'vehicle_bookings', 'insurance_policies', 'legal_matters'] },
  { id: 'service', label: 'Service', icon: Wrench, objects: ['assets', 'invoices', 'cases', 'service_dues', 'work_orders', 'payments', 'appointments', 'court_hearings'] }
];

/** Which footer tab a list belongs to ('' when none: it opens from the menu). */
export function sectionOf(object) {
  const s = SECTIONS.find((x) => x.objects.includes(object));
  return s ? s.id : '';
}

/** The lists of a tab this person can open, in order. */
export function sectionObjects(id, has) {
  const s = SECTIONS.find((x) => x.id === id);
  return s ? s.objects.filter((o) => has(o)) : [];
}
