import { Home, Users, Package, Handshake, Wrench } from 'lucide-react';

// The phone's five fixed footer tabs of layout v1 (D-191), kept for MOBILE_V2 off.
export const SECTIONS_V1 = [
  { id: 'home', label: 'Home', icon: Home, objects: [] },
  { id: 'customers', label: 'Customers', icon: Users, objects: ['leads', 'contacts', 'accounts'] },
  { id: 'products', label: 'Products', icon: Package, objects: ['catalog_items', 'catalog_entries', 'price_books', 'vehicle_stock', 'stock_lots', 'product_categories', 'salon_products', 'property_units'] },
  { id: 'sales', label: 'Sales', icon: Handshake, objects: ['opportunities', 'test_rides', 'quotes', 'sales_orders', 'vehicle_bookings', 'insurance_policies', 'legal_matters'] },
  { id: 'service', label: 'Service', icon: Wrench, objects: ['assets', 'invoices', 'cases', 'service_dues', 'work_orders', 'payments', 'appointments', 'court_hearings'] }
];
