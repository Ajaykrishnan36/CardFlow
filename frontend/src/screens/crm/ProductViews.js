import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, ScrollView, Linking, Dimensions } from 'react-native';
import { Share2, Plus, CalendarDays } from 'lucide-react';
import { colors, spacing, radii } from '../../theme';
import { useCrm } from '../../context/CrmContext';
import { crmApi } from '../../services/crmApi';
import { AuthImage } from '../../components/AuthImage';
import { coverOrder } from '../../services/liveLinks';
import { money, StatusPill, guessTone, humanize } from './ui';

// Products with photos on the phone (D-193): a photo grid for product lists and a product page
// with its photos, price, specs, price books and stock.

/** Lists shown as a photo grid. */
export const PHOTO_LISTS = new Set(['catalog_items', 'catalog_entries', 'vehicle_stock', 'salon_products', 'property_units']);

/** Share a product: the phone's share sheet when there is one, else WhatsApp. */
export function shareProduct({ title, price, currency, description }) {
  const text = [title, price != null ? money(price, currency) : '', description ? String(description).replace(/<[^>]+>/g, '').slice(0, 300) : ''].filter(Boolean).join('\n');
  if (typeof navigator !== 'undefined' && navigator.share) {
    navigator.share({ title, text }).catch(() => {});
    return;
  }
  Linking.openURL(`https://wa.me/?text=${encodeURIComponent(text)}`);
}

/** The first photo of each visible row, fetched in one call. */
export function useCovers(object, rows) {
  const { activeCode } = useCrm();
  const [covers, setCovers] = useState({});
  const ids = useMemo(() => rows.map((r) => r.id).filter((id) => !(id in covers)), [rows, covers]);
  useEffect(() => {
    if (!PHOTO_LISTS.has(object) || ids.length === 0) return;
    let live = true;
    crmApi.covers(activeCode, object, ids.slice(0, 100))
      .then((m) => live && setCovers((c) => ({ ...c, ...Object.fromEntries(ids.map((id) => [id, m[id] || ''])) })))
      .catch(() => live && setCovers((c) => ({ ...c, ...Object.fromEntries(ids.map((id) => [id, ''])) })));
    return () => { live = false; };
  }, [activeCode, object, ids]);
  return covers;
}

/** One card of the photo grid: photo, name, price, stock badge, + Quote and Share. */
export function ProductCard({ object, row, cover, statusLabel, statusTone, onOpen, onQuote }) {
  const { currency, can } = useCrm();
  const price = row.values?.unitPrice ?? row.values?.price ?? row.values?.mrp;
  return (
    <TouchableOpacity style={styles.card} activeOpacity={0.85} onPress={onOpen}>
      <AuthImage fileId={cover} style={styles.photo} art={cover === undefined ? undefined : { name: row.title, category: row.values?.category, label: false }} />
      <Text style={styles.name} numberOfLines={2}>{row.title || 'Untitled'}</Text>
      {price != null && price !== '' ? <Text style={styles.price}>{money(price, currency)}</Text> : null}
      {statusLabel ? <View style={{ marginTop: 4, alignItems: 'flex-start' }}><StatusPill label={statusLabel} tone={statusTone || guessTone(statusLabel)} /></View> : null}
      <View style={styles.cardBtns}>
        {object === 'catalog_items' && can('quotes', 'create') ? (
          <TouchableOpacity style={styles.quote} onPress={onQuote} accessibilityLabel={`New quote for ${row.title}`}>
            <Text style={styles.quoteText}>+ Quote</Text>
          </TouchableOpacity>
        ) : <View style={{ flex: 1 }} />}
        <TouchableOpacity style={styles.share} onPress={() => shareProduct({ title: row.title, price, currency, description: row.values?.description })} accessibilityLabel={`Share ${row.title}`}>
          <Share2 size={15} color={colors.primary} />
        </TouchableOpacity>
      </View>
    </TouchableOpacity>
  );
}

const PILLS = [['overview', 'Overview'], ['specs', 'Specs'], ['prices', 'Prices'], ['stock', 'Stock']];

/**
 * The top of a product page: swipe through its photos, the price, the Overview · Specs ·
 * Prices · Stock pills, and Share · Add to quote · Book test ride. `tab`/`onTab` choose what
 * the page shows below.
 */
export function ProductTop({ object, record, tab, onTab, onCreateRelated }) {
  const { activeCode, currency, can, has } = useCrm();
  const [photos, setPhotos] = useState([]);
  const [index, setIndex] = useState(0);
  const width = Math.min(430, Dimensions.get('window').width) - spacing.lg * 2;
  useEffect(() => {
    let live = true;
    crmApi.files(activeCode, object, record.id)
      .then((list) => live && setPhotos(coverOrder(list.filter((f) => /^image\//.test(f.contentType || '')))))
      .catch(() => live && setPhotos([]));
    return () => { live = false; };
  }, [activeCode, object, record.id]);
  const price = record.values?.unitPrice ?? record.values?.mrp;
  const pills = object === 'catalog_items' ? PILLS : PILLS.filter(([k]) => k !== 'prices');
  const itemPrefill = (key) => ({ values: { [key]: record.id }, lookups: { [key]: record.title } });
  return (
    <View>
      <View style={[styles.strip, { width }]}>
        {photos.length ? (
          <ScrollView horizontal pagingEnabled showsHorizontalScrollIndicator={false} scrollEventThrottle={32}
            onScroll={(e) => setIndex(Math.round(e.nativeEvent.contentOffset.x / width))}>
            {photos.map((p) => <AuthImage key={p.id} fileId={p.id} size="preview" style={{ width, height: 220 }} resizeMode="cover" />)}
          </ScrollView>
        ) : <AuthImage fileId="" style={{ width, height: 220 }} art={{ name: record.title, category: record.values?.category }} />}
        {photos.length ? <Text style={styles.counter}>{Math.min(index + 1, photos.length)} / {photos.length} photos</Text> : null}
        {photos.length > 1 ? (
          <View style={styles.dots}>{photos.map((p, i) => <View key={p.id} style={[styles.dot, i === index && styles.dotOn]} />)}</View>
        ) : null}
      </View>
      <View style={styles.priceRow}>
        <View style={{ flex: 1 }}>
          {record.values?.colour ? <Text style={styles.meta}>Colour: {record.values.colour}</Text> : null}
          {record.values?.sku ? <Text style={styles.meta}>SKU {record.values.sku}</Text> : null}
        </View>
        {price != null && price !== '' ? <Text style={styles.bigPrice}>{money(price, currency)}</Text> : null}
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.pills}>
        {pills.map(([k, label]) => (
          <TouchableOpacity key={k} onPress={() => onTab(k)} style={[styles.pill, tab === k && styles.pillOn]}>
            <Text style={[styles.pillText, tab === k && styles.pillTextOn]}>{label}</Text>
          </TouchableOpacity>
        ))}
      </ScrollView>
      <View style={styles.actions}>
        <TouchableOpacity style={styles.outline} onPress={() => shareProduct({ title: record.title, price, currency, description: record.values?.description })}>
          <Share2 size={16} color={colors.primary} /><Text style={styles.outlineText}>Share</Text>
        </TouchableOpacity>
        {object === 'catalog_items' && can('quotes', 'create') ? (
          <TouchableOpacity style={styles.solid} onPress={() => onCreateRelated('quotes', { values: { name: `${record.title} quote` }, lookups: {} })}>
            <Plus size={16} color="#FFFFFF" /><Text style={styles.solidText}>Add to quote</Text>
          </TouchableOpacity>
        ) : null}
      </View>
      {object === 'catalog_items' && has('test_rides') && can('test_rides', 'create') ? (
        <TouchableOpacity style={[styles.outline, { marginTop: 8 }]} onPress={() => onCreateRelated('test_rides', itemPrefill('itemId'))}>
          <CalendarDays size={16} color={colors.primary} /><Text style={styles.outlineText}>Book test ride</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

/** Prices pill: the product's price in each price book. */
export function ProductPrices({ itemId }) {
  const { activeCode, currency } = useCrm();
  const [list, setList] = useState(null);
  useEffect(() => {
    crmApi.priceEntries(activeCode, itemId).then(setList).catch(() => setList([]));
  }, [activeCode, itemId]);
  if (!list) return <Text style={styles.muted}>Loading prices…</Text>;
  if (!list.length) return <Text style={styles.muted}>Not in any price book yet. Add it from the desktop or the new-product steps.</Text>;
  return (
    <View style={styles.box}>
      {list.map((e) => (
        <View key={e.id} style={styles.line}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={styles.lineTitle} numberOfLines={1}>{e.priceBook || 'Price book'}</Text>
            <Text style={styles.lineSub}>{[Number(e.minQuantity) > 1 ? `from ${e.minQuantity}` : '', e.validTo ? `valid till ${e.validTo}` : ''].filter(Boolean).join(' · ') || 'Standard'}</Text>
          </View>
          <Text style={styles.linePrice}>{money(e.unitPrice, e.currency || currency)}</Text>
        </View>
      ))}
    </View>
  );
}

/**
 * A price book's prices on the phone (D-205): every product with its offer price, MRP and
 * what the customer saves — as a list or as photo cards (remembered on this device).
 */
export function PriceBookPrices({ priceBookId, onOpenItem }) {
  const { activeCode, currency } = useCrm();
  const [list, setList] = useState(null);
  const [view, setView] = useState(() => {
    try {
      return localStorage.getItem('crm.priceBookView') === 'cards' ? 'cards' : 'list';
    } catch (e) {
      return 'list';
    }
  });
  useEffect(() => {
    crmApi.bookEntries(activeCode, priceBookId).then(setList).catch(() => setList([]));
  }, [activeCode, priceBookId]);
  const items = useMemo(() => (list || []).map((e) => ({ id: e.itemId, title: e.item })), [list]);
  const covers = useCovers('catalog_items', view === 'cards' ? items : []);
  const pick = (v) => {
    setView(v);
    try {
      localStorage.setItem('crm.priceBookView', v);
    } catch (e) {
      /* private window */
    }
  };
  if (!list) return <Text style={styles.muted}>Loading prices…</Text>;
  if (!list.length) return <Text style={styles.muted}>This price book has no prices yet.</Text>;
  const off = (e) => (e.listPrice > e.unitPrice ? e.listPrice - e.unitPrice : 0);
  return (
    <View style={{ marginTop: spacing.md }}>
      <View style={styles.pbHead}>
        <Text style={styles.pbTitle}>{list.length} {list.length === 1 ? 'price' : 'prices'}</Text>
        <View style={styles.pbToggle}>
          {[['list', 'List'], ['cards', 'Cards']].map(([k, label]) => (
            <TouchableOpacity key={k} onPress={() => pick(k)} style={[styles.pbBtn, view === k && styles.pbBtnOn]} accessibilityState={{ selected: view === k }}>
              <Text style={[styles.pbBtnText, view === k && styles.pbBtnTextOn]}>{label}</Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>
      {view === 'cards' ? (
        <View style={styles.pbGrid}>
          {list.map((e) => (
            <TouchableOpacity key={e.id} style={styles.card} activeOpacity={0.85} onPress={() => onOpenItem?.(e.itemId)}>
              <AuthImage fileId={covers[e.itemId]} style={styles.photo} art={covers[e.itemId] === undefined ? undefined : { name: e.item, label: false }} />
              <Text style={styles.name} numberOfLines={2}>{e.item}</Text>
              <Text style={styles.price}>{money(e.unitPrice, e.currency || currency)}</Text>
              {off(e) > 0 ? (
                <Text style={styles.pbSave}>
                  <Text style={styles.pbStrike}>{money(e.listPrice, e.currency || currency)}</Text> · {Math.round((off(e) / e.listPrice) * 100)}% off
                </Text>
              ) : null}
            </TouchableOpacity>
          ))}
        </View>
      ) : (
        <View style={styles.box}>
          {list.map((e) => (
            <TouchableOpacity key={e.id} style={styles.line} onPress={() => onOpenItem?.(e.itemId)}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.lineTitle} numberOfLines={1}>{e.item}</Text>
                <Text style={styles.lineSub}>
                  {[off(e) > 0 ? `MRP ${money(e.listPrice, e.currency || currency)} · saves ${money(off(e), e.currency || currency)}` : 'MRP price', e.validTo ? `till ${e.validTo}` : ''].filter(Boolean).join(' · ')}
                </Text>
              </View>
              <Text style={styles.linePrice}>{money(e.unitPrice, e.currency || currency)}</Text>
            </TouchableOpacity>
          ))}
        </View>
      )}
    </View>
  );
}

/** Stock pill: how many are in stock, booked and so on (vehicles, or stock lots). */
export function ProductStock({ itemId, onOpenList }) {
  const { activeCode, has } = useCrm();
  const [rows, setRows] = useState(null);
  const object = has('vehicle_stock') ? 'vehicle_stock' : has('stock_lots') ? 'stock_lots' : '';
  useEffect(() => {
    if (!object) return;
    const filter = JSON.stringify({ op: 'and', filters: [{ field: 'itemId', op: 'in', value: [itemId] }] });
    crmApi.list(activeCode, object, { filter, limit: 200 }).then((r) => setRows(r.data || [])).catch(() => setRows([]));
  }, [activeCode, object, itemId]);
  if (!object) return <Text style={styles.muted}>This business doesn’t keep stock.</Text>;
  if (!rows) return <Text style={styles.muted}>Loading stock…</Text>;
  const by = {};
  rows.forEach((r) => {
    const k = r.values?.status || r.status || 'other';
    by[k] = (by[k] || 0) + (object === 'stock_lots' ? Number(r.values?.quantity) || 0 : 1);
  });
  const parts = Object.entries(by).map(([k, n]) => `${n} ${humanize(k).toLowerCase()}`);
  const colours = {};
  if (object === 'vehicle_stock') rows.filter((r) => (r.values?.status || '') === 'in_stock').forEach((r) => { const c = r.values?.colour || 'Other'; colours[c] = (colours[c] || 0) + 1; });
  return (
    <TouchableOpacity style={[styles.box, styles.stockBox]} onPress={() => onOpenList(object)}>
      <Text style={styles.stockTitle}>{parts.length ? parts.join(' · ') : 'None in stock'}</Text>
      {Object.keys(colours).length ? <Text style={styles.lineSub}>{Object.entries(colours).map(([c, n]) => `${c} ${n}`).join(' · ')}</Text> : null}
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  pbHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  pbTitle: { fontSize: 15, fontWeight: '700', color: colors.textPrimary },
  pbToggle: { flexDirection: 'row', borderWidth: 1, borderColor: colors.border, borderRadius: 8, padding: 2 },
  pbBtn: { paddingHorizontal: 12, paddingVertical: 5, borderRadius: 6 },
  pbBtnOn: { backgroundColor: colors.primary },
  pbBtnText: { fontSize: 12.5, fontWeight: '600', color: colors.textSecondary },
  pbBtnTextOn: { color: '#fff' },
  pbGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' },
  pbSave: { fontSize: 11.5, color: colors.success, marginTop: 2 },
  pbStrike: { textDecorationLine: 'line-through', color: colors.textMuted },
  card: { width: '48%', backgroundColor: colors.bgCard, borderRadius: radii.card, borderWidth: 1, borderColor: colors.border, padding: 8, marginBottom: 10 },
  // Photos are 4:3 (D-210): the card shows them whole.
  photo: { width: '100%', aspectRatio: 4 / 3, borderRadius: 10 },
  name: { fontSize: 13.5, fontWeight: '700', color: colors.textPrimary, marginTop: 8, minHeight: 34 },
  price: { fontSize: 14.5, fontWeight: '800', color: colors.primary, marginTop: 2 },
  cardBtns: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 8 },
  quote: { flex: 1, height: 34, borderRadius: 10, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' },
  quoteText: { fontSize: 12.5, fontWeight: '800', color: colors.primary },
  share: { width: 34, height: 34, borderRadius: 10, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  strip: { height: 220, borderRadius: 16, overflow: 'hidden', backgroundColor: colors.bgMuted, alignSelf: 'center' },
  counter: { position: 'absolute', right: 10, top: 10, backgroundColor: 'rgba(255,255,255,0.9)', fontSize: 11, fontWeight: '700', color: colors.textPrimary, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, overflow: 'hidden' },
  dots: { position: 'absolute', bottom: 10, left: 0, right: 0, flexDirection: 'row', justifyContent: 'center', gap: 5 },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.6)' },
  dotOn: { backgroundColor: colors.primary },
  priceRow: { flexDirection: 'row', alignItems: 'flex-end', marginTop: 12 },
  meta: { fontSize: 12, color: colors.textSecondary },
  bigPrice: { fontSize: 22, fontWeight: '800', color: colors.primary },
  pills: { gap: 8, paddingVertical: 12 },
  pill: { paddingHorizontal: 14, height: 34, justifyContent: 'center', borderRadius: 17, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.bgCard },
  pillOn: { backgroundColor: colors.navy, borderColor: colors.navy },
  pillText: { fontSize: 13, fontWeight: '600', color: colors.textSecondary },
  pillTextOn: { color: '#FFFFFF' },
  actions: { flexDirection: 'row', gap: 10 },
  outline: { flex: 1, flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center', minHeight: 46, borderRadius: radii.button, borderWidth: 1.5, borderColor: colors.primary, backgroundColor: colors.bgCard },
  outlineText: { color: colors.primary, fontWeight: '700', fontSize: 14 },
  solid: { flex: 1.3, flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center', minHeight: 46, borderRadius: radii.button, backgroundColor: colors.primary },
  solidText: { color: '#FFFFFF', fontWeight: '800', fontSize: 14 },
  muted: { fontSize: 13, color: colors.textSecondary, paddingVertical: spacing.md },
  box: { backgroundColor: colors.bgCard, borderRadius: radii.card, borderWidth: 1, borderColor: colors.border, marginTop: spacing.md, overflow: 'hidden' },
  line: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: spacing.md, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  lineTitle: { fontSize: 14, fontWeight: '700', color: colors.textPrimary },
  lineSub: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
  linePrice: { fontSize: 14.5, fontWeight: '800', color: colors.primary },
  stockBox: { padding: spacing.md, backgroundColor: colors.successLight, borderColor: colors.successLight },
  stockTitle: { fontSize: 14.5, fontWeight: '800', color: colors.success }
});
