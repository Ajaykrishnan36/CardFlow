import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, ScrollView, TextInput, Linking, Platform } from 'react-native';
import { ArrowLeft, Search, Mic, X, Phone, MessageCircle, FileText, Wrench, Plus, Clock, ArrowUpRight, Square } from 'lucide-react';
import { colors, spacing, radii } from '../../theme';
import { useCrm } from '../../context/CrmContext';
import { crmApi } from '../../services/crmApi';
import { searchIntent, createTarget, readRecent, rememberSearch, rememberRecord } from '../../utils/searchIntent';
import { listen, voiceSupported } from '../../utils/voice';
import { AuthImage } from '../../components/AuthImage';
import { Row, Panel, Loading, iconFor, money } from './ui';

const PEOPLE = ['leads', 'contacts', 'accounts'];
const PRODUCTS = ['catalog_items', 'catalog_entries', 'vehicle_stock', 'salon_products', 'property_units'];
const QUOTES = ['quotes', 'sales_orders', 'invoices'];
const JOBS = ['work_orders', 'cases', 'assets', 'service_dues', 'legal_matters', 'court_hearings', 'appointments'];
const PRODUCT_WORD = { automotive: 'Bikes', legal: 'Services', healthcare: 'Services', beauty: 'Services', real_estate: 'Units', education: 'Courses', insurance: 'Plans' };
const JOBS_WORD = { legal: 'Matters', healthcare: 'Visits', real_estate: 'Visits' };

/** A small action tile (Call, WhatsApp, + Quote, + Job). */
function Act({ icon: Icon, label, color = colors.primary, onPress }) {
  return (
    <TouchableOpacity style={styles.act} onPress={onPress}>
      <Icon size={18} color={color} />
      <Text style={[styles.actText, { color }]}>{label}</Text>
    </TouchableOpacity>
  );
}

/**
 * One box finds everything (D-193): a phone number shows the person and everything linked to
 * that number; a vehicle number finds the vehicle and its jobs; a code opens its record; a
 * product shows its photo, price and one-tap chips to its lists; "new lead" opens the form; a
 * module's name opens it. Typed or spoken (English or Tamil).
 */
export function CrmSearchScreen({ initialQuery = '', startVoice = false, industry, onBack, onOpenRecord, onOpenList, onOpenPath, onCreate }) {
  const { activeCode, navigation, can, has, currency } = useCrm();
  const [q, setQ] = useState(initialQuery);
  const [filter, setFilter] = useState('all');
  const [groups, setGroups] = useState(null);
  const [busy, setBusy] = useState(false);
  const [person, setPerson] = useState(null); // { object, row, detail }
  const [product, setProduct] = useState(null); // { object, row, detail, cover }
  const [listening, setListening] = useState(false);
  const [voiceError, setVoiceError] = useState('');
  const [recent, setRecent] = useState(readRecent);
  const stopRef = useRef(null);
  const seq = useRef(0);
  const intent = useMemo(() => searchIntent(q, navigation), [q, navigation]);

  // Search as you type (debounced); the server's search covers every list the person can read.
  useEffect(() => {
    const mine = ++seq.current;
    setPerson(null);
    setProduct(null);
    if (intent.kind === 'empty' || q.trim().length < 2 || intent.kind === 'create' || intent.kind === 'open') {
      setGroups(null);
      setBusy(false);
      return undefined;
    }
    setBusy(true);
    const term = intent.kind === 'phone' || intent.kind === 'vehicle' || intent.kind === 'code' ? intent.q : q.trim();
    const t = setTimeout(async () => {
      try {
        const res = await crmApi.search(activeCode, term, 6);
        if (mine !== seq.current) return;
        setGroups(res);
        setBusy(false);
        // A code with exactly one match opens straight away.
        if (intent.kind === 'code') {
          const all = res.flatMap((g) => g.rows.map((r) => ({ ...r, object: g.object })));
          const exact = all.filter((r) => String(r.code || '').toUpperCase() === intent.q);
          if (exact.length === 1) {
            rememberSearch(q);
            openRow(exact[0].object, exact[0]);
          }
        }
        // A phone number: the person and everything linked to them.
        const people = res.filter((g) => PEOPLE.includes(g.object));
        if (intent.kind === 'phone' && people.length) {
          const g = people.find((x) => x.object === 'contacts') || people[0];
          const row = g.rows[0];
          crmApi.get(activeCode, g.object, row.id).then((detail) => mine === seq.current && setPerson({ object: g.object, label: g.label, row, detail })).catch(() => {});
        }
        // A product: its photo, price and where it appears.
        // The product itself first (not a stock line or a booking of it).
        const prod = PRODUCTS.map((o) => res.find((x) => x.object === o)).find(Boolean);
        if (intent.kind === 'text' && prod && !people.some((p) => p.rows.length)) {
          const row = prod.rows[0];
          Promise.all([
            crmApi.get(activeCode, prod.object, row.id).catch(() => null),
            crmApi.covers(activeCode, prod.object, [row.id]).catch(() => ({})),
            prod.object === 'catalog_items' ? crmApi.priceEntries(activeCode, row.id).catch(() => []) : Promise.resolve([])
          ]).then(([detail, covers, prices]) => mine === seq.current && setProduct({ object: prod.object, label: prod.label, row, detail, cover: covers[row.id], prices }));
        }
      } catch (e) {
        if (mine === seq.current) {
          setGroups([]);
          setBusy(false);
        }
      }
    }, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, intent.kind, activeCode]);

  const openRow = (object, row) => {
    rememberRecord({ object, id: row.id, title: row.title, subtitle: row.subtitle });
    onOpenRecord(object, row.id);
  };

  const voice = () => {
    if (listening) {
      stopRef.current?.();
      return;
    }
    setVoiceError('');
    setListening(true);
    stopRef.current = listen({
      lang: /[஀-௿]/.test(q) ? 'ta-IN' : 'en-IN',
      onText: (text) => setQ(text),
      onEnd: () => setListening(false),
      onError: (m) => {
        setVoiceError(m);
        setListening(false);
      }
    });
  };
  useEffect(() => {
    if (startVoice && voiceSupported()) voice();
    return () => stopRef.current?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = () => {
    const t = q.trim();
    if (!t) return;
    rememberSearch(t);
    setRecent(readRecent());
    if (intent.kind === 'create') {
      const target = createTarget(intent.word, navigation);
      if (target && can(target, 'create')) onCreate(target);
    } else if (intent.kind === 'open') {
      onOpenPath(intent.item.path);
    }
  };

  const inFilter = (object) =>
    filter === 'all' || (filter === 'people' && PEOPLE.includes(object)) || (filter === 'products' && PRODUCTS.includes(object)) ||
    (filter === 'quotes' && QUOTES.includes(object)) || (filter === 'jobs' && JOBS.includes(object));
  const shown = (groups || []).filter((g) => inFilter(g.object));
  const total = (groups || []).reduce((n, g) => n + g.rows.length, 0);
  const phone = intent.kind === 'phone' ? intent.q : '';
  const mic = voiceSupported();

  // What is linked to the person: their quotes, vehicles, jobs, deals… from their record.
  const linked = person ? (person.detail?.related || []).filter((l) => l.rows?.length && !['activities', 'line_items'].includes(l.object) && has(l.object)) : [];
  const personPhone = person?.detail?.record?.values?.mobile || person?.detail?.record?.values?.phone || phone;
  const prefillFor = (target) => {
    if (!person) return undefined;
    const key = person.object === 'contacts' ? 'contactId' : person.object === 'accounts' ? 'accountId' : 'leadId';
    return { values: { [key]: person.row.id }, lookups: { [key]: person.row.title } };
  };

  return (
    <View style={styles.screen}>
      <View style={styles.bar}>
        <TouchableOpacity onPress={onBack} style={styles.back} accessibilityLabel="Back">
          <ArrowLeft size={20} color={colors.textPrimary} />
        </TouchableOpacity>
        <View style={[styles.box, q ? styles.boxOn : null]}>
          <Search size={16} color={colors.textMuted} />
          <TextInput
            style={styles.input}
            value={q}
            onChangeText={setQ}
            autoFocus={!startVoice}
            placeholder="Name, phone, vehicle, code or ‘new lead’"
            placeholderTextColor={colors.textMuted}
            autoCapitalize="none"
            returnKeyType="search"
            onSubmitEditing={submit}
          />
          {q ? (
            <TouchableOpacity onPress={() => setQ('')} accessibilityLabel="Clear">
              <X size={16} color={colors.textMuted} />
            </TouchableOpacity>
          ) : null}
          {mic ? (
            <TouchableOpacity onPress={voice} style={[styles.mic, listening && styles.micOn]} accessibilityLabel={listening ? 'Stop listening' : 'Search by voice'}>
              {listening ? <Square size={13} color="#FFFFFF" /> : <Mic size={16} color={colors.primary} />}
            </TouchableOpacity>
          ) : null}
        </View>
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips} style={{ flexGrow: 0 }}>
        {[['all', 'All'], ['people', 'People'], ['products', PRODUCT_WORD[industry] || 'Products'], ['quotes', 'Quotes'], ['jobs', JOBS_WORD[industry] || 'Jobs']].map(([k, label]) => (
          <TouchableOpacity key={k} style={[styles.chip, filter === k && styles.chipOn]} onPress={() => setFilter(k)}>
            <Text style={[styles.chipText, filter === k && styles.chipTextOn]}>{label}</Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {listening ? <Text style={styles.listening}>Listening… speak a name, phone number, vehicle or “new lead”.</Text> : null}
        {voiceError ? <Text style={styles.voiceError}>{voiceError}</Text> : null}

        {intent.kind === 'empty' ? (
          <>
            {recent.searches.length ? <Text style={styles.label}>Recent searches</Text> : null}
            {recent.searches.map((s) => (
              <TouchableOpacity key={s} style={styles.recent} onPress={() => setQ(s)}>
                <Clock size={15} color={colors.textMuted} />
                <Text style={styles.recentText} numberOfLines={1}>{s}</Text>
              </TouchableOpacity>
            ))}
            {recent.records.length ? <Text style={styles.label}>Recently opened</Text> : null}
            {recent.records.length ? (
              <Panel>
                {recent.records.filter((r) => has(r.object)).map((r) => (
                  <Row key={r.object + r.id} icon={iconFor(r.object)} title={r.title} subtitle={r.subtitle} onPress={() => onOpenRecord(r.object, r.id)} />
                ))}
              </Panel>
            ) : null}
            <Text style={styles.tip}>Tip: type or say a name, phone number, vehicle number, a code like Q-1182, or “new lead”.</Text>
          </>
        ) : null}

        {intent.kind === 'create' ? (() => {
          const target = createTarget(intent.word, navigation);
          const ok = target && can(target, 'create');
          const label = navigation.find((n) => String(n.path).split('?')[0].split('/').pop() === target)?.label || intent.word;
          return ok ? (
            <TouchableOpacity style={styles.command} onPress={submit}>
              <Plus size={18} color="#FFFFFF" />
              <Text style={styles.commandText}>New {label.replace(/s$/, '').toLowerCase()}</Text>
            </TouchableOpacity>
          ) : <Text style={styles.tip}>You can’t add “{intent.word}” here.</Text>;
        })() : null}

        {intent.kind === 'open' ? (
          <TouchableOpacity style={styles.command} onPress={submit}>
            <ArrowUpRight size={18} color="#FFFFFF" />
            <Text style={styles.commandText}>Open {intent.item.label}</Text>
          </TouchableOpacity>
        ) : null}

        {busy && !groups ? <Loading text="Searching…" /> : null}

        {person && filter !== 'products' ? (
          <>
            {phone ? <Text style={styles.label}>Phone number found in {total} {total === 1 ? 'place' : 'places'}</Text> : null}
            <View style={styles.personCard}>
              <TouchableOpacity style={styles.personTop} onPress={() => openRow(person.object, person.row)}>
                <View style={styles.personAvatar}><Text style={styles.personAvatarText}>{(person.row.title || '?').slice(0, 2).toUpperCase()}</Text></View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={styles.personName} numberOfLines={1}>{person.row.title}</Text>
                  <Text style={styles.personSub} numberOfLines={1}>{String(person.label || person.object).replace(/s$/, '')} · {person.row.code}</Text>
                </View>
              </TouchableOpacity>
              <View style={styles.acts}>
                {personPhone ? <Act icon={Phone} label="Call" onPress={() => Linking.openURL(`tel:${String(personPhone).replace(/[^\d+]/g, '')}`)} /> : null}
                {personPhone ? (
                  <Act icon={MessageCircle} label="WhatsApp" color={colors.success} onPress={() => {
                    const d = String(personPhone).replace(/\D/g, '');
                    Linking.openURL(`https://wa.me/${d.length === 10 ? `91${d}` : d}`);
                  }} />
                ) : null}
                {can('quotes', 'create') ? <Act icon={FileText} label="+ Quote" onPress={() => onCreate('quotes', prefillFor('quotes'))} /> : null}
                {can('work_orders', 'create') ? <Act icon={Wrench} label="+ Job" color={colors.warning} onPress={() => onCreate('work_orders', prefillFor('work_orders'))} /> : null}
              </View>
            </View>
            {linked.length ? <Text style={styles.label}>Linked to {phone ? 'this number' : 'this person'}</Text> : null}
            {linked.map((l) => (
              <Panel key={l.key} style={{ marginBottom: 8 }}>
                {l.rows.slice(0, 4).map((r) => (
                  <Row key={r.id} icon={iconFor(l.object)} title={r.title} subtitle={[l.label.replace(/s$/, ''), r.code].filter(Boolean).join(' · ')} status={r.status} onPress={() => openRow(l.object, r)} />
                ))}
              </Panel>
            ))}
          </>
        ) : null}

        {phone && groups && !groups.some((g) => PEOPLE.includes(g.object)) && can('leads', 'create') ? (
          <TouchableOpacity style={styles.newLead} onPress={() => onCreate('leads', { values: { mobile: phone }, lookups: {} })}>
            <Plus size={16} color={colors.primary} />
            <Text style={styles.newLeadText}>New lead with this number</Text>
          </TouchableOpacity>
        ) : null}
        {phone && person ? (
          <TouchableOpacity style={styles.newLead} onPress={() => onCreate('leads', { values: { mobile: phone }, lookups: {} })}>
            <Text style={styles.newLeadText}>Not this person? + New lead with this number</Text>
          </TouchableOpacity>
        ) : null}

        {product && filter !== 'people' ? (
          <View style={styles.productCard}>
            <TouchableOpacity onPress={() => openRow(product.object, product.row)}>
              <AuthImage fileId={product.cover} style={styles.productPhoto} art={{ name: product.row.title, category: product.detail?.record?.values?.category }} />
              <View style={styles.productHead}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={styles.productName} numberOfLines={1}>{product.row.title}</Text>
                  <Text style={styles.productSub} numberOfLines={1}>{String(product.label || 'Product').replace(/s$/, '')}{product.row.code ? ` · ${product.row.code}` : ''}</Text>
                </View>
                {product.detail?.record?.values?.unitPrice != null ? <Text style={styles.price}>{money(product.detail.record.values.unitPrice, currency)}</Text> : null}
              </View>
            </TouchableOpacity>
            <View style={styles.pchips}>
              {[['catalog_items', 'Product'], ['catalog_entries', 'Catalog'], ['price_books', 'Price books'], ['vehicle_stock', 'Stock'], ['stock_lots', 'Stock']]
                .filter(([o], i, arr) => has(o) && !(o === 'stock_lots' && has('vehicle_stock') && arr.some(([x]) => x === 'vehicle_stock')))
                .map(([o, label]) => (
                  <TouchableOpacity key={o} style={styles.pchip} onPress={() => onOpenList(o, product.row.title)}>
                    <Text style={styles.pchipText}>{label}</Text>
                  </TouchableOpacity>
                ))}
            </View>
            <Text style={styles.pchipHint}>Tap a chip to jump straight there</Text>
            {product.prices?.length ? (
              <View style={{ marginTop: 8 }}>
                <Text style={styles.label}>Price book entries</Text>
                {product.prices.slice(0, 4).map((e) => (
                  <Row key={e.id} icon={iconFor('price_books')} title={e.priceBook || 'Price book'} subtitle={e.validTo ? `Valid till ${e.validTo}` : 'Standard'}
                    right={<Text style={styles.price}>{money(e.unitPrice, e.currency || currency)}</Text>} />
                ))}
              </View>
            ) : null}
            {(product.detail?.related || []).filter((l) => l.rows?.length && has(l.object)).slice(0, product.prices?.length ? 1 : 2).map((l) => (
              <View key={l.key} style={{ marginTop: 8 }}>
                <Text style={styles.label}>{l.label}</Text>
                {l.rows.slice(0, 3).map((r) => (
                  <Row key={r.id} icon={iconFor(l.object)} title={r.title} subtitle={r.subtitle || r.code} status={r.status} onPress={() => openRow(l.object, r)} />
                ))}
              </View>
            ))}
          </View>
        ) : null}

        {groups && shown.length === 0 && !busy && !person ? <Text style={styles.tip}>Nothing found for “{q.trim()}”.</Text> : null}
        {shown.map((g) => (
          <View key={g.object}>
            <View style={styles.groupHead}>
              <Text style={styles.label}>{g.label}</Text>
              <TouchableOpacity onPress={() => onOpenList(g.object, intent.q || q.trim())}>
                <Text style={styles.all}>See all</Text>
              </TouchableOpacity>
            </View>
            <Panel>
              {g.rows.map((r) => (
                <Row key={r.id} icon={iconFor(g.object)} title={r.title} subtitle={[r.subtitle, r.code].filter(Boolean).join(' · ')} status={r.status} onPress={() => openRow(g.object, r)} />
              ))}
            </Panel>
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgMuted },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: spacing.md, paddingBottom: 8, paddingTop: Platform.OS === 'web' ? 'max(10px, var(--cz-in-top, var(--cf-safe-top, env(safe-area-inset-top, 0px))))' : 10 },
  back: { width: 40, height: 44, alignItems: 'center', justifyContent: 'center' },
  box: { flex: 1, height: 44, flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.bgCard, borderRadius: 22, borderWidth: 1, borderColor: colors.border, paddingLeft: 14, paddingRight: 6 },
  boxOn: { borderColor: colors.primary, borderWidth: 1.5 },
  input: { flex: 1, fontSize: 15, color: colors.textPrimary, outlineStyle: 'none' },
  mic: { width: 32, height: 32, borderRadius: 16, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' },
  micOn: { backgroundColor: colors.danger },
  chips: { paddingHorizontal: spacing.lg, paddingBottom: 8, gap: 8 },
  chip: { paddingHorizontal: 14, height: 32, justifyContent: 'center', borderRadius: 16, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.bgCard },
  chipOn: { backgroundColor: colors.navy, borderColor: colors.navy },
  chipText: { fontSize: 12.5, fontWeight: '600', color: colors.textSecondary },
  chipTextOn: { color: '#FFFFFF' },
  content: { padding: spacing.lg, paddingTop: 4, paddingBottom: 48 },
  label: { fontSize: 11.5, fontWeight: '800', color: colors.textMuted, textTransform: 'uppercase', letterSpacing: 0.5, marginTop: spacing.md, marginBottom: 6 },
  groupHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  all: { fontSize: 12, fontWeight: '700', color: colors.primary, marginTop: spacing.md },
  tip: { fontSize: 12.5, color: colors.textMuted, textAlign: 'center', marginTop: spacing.xl },
  recent: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 40 },
  recentText: { flex: 1, fontSize: 14, color: colors.textPrimary },
  listening: { fontSize: 13, color: colors.primary, fontWeight: '600', textAlign: 'center', marginVertical: 8 },
  voiceError: { fontSize: 13, color: colors.danger, textAlign: 'center', marginVertical: 8 },
  command: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: colors.primary, borderRadius: radii.button, minHeight: 48, marginTop: spacing.md },
  commandText: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
  personCard: { backgroundColor: colors.bgCard, borderRadius: radii.card, borderWidth: 1.5, borderColor: colors.primary, padding: spacing.md },
  personTop: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  personAvatar: { width: 44, height: 44, borderRadius: 22, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  personAvatarText: { color: '#FFFFFF', fontWeight: '800' },
  personName: { fontSize: 17, fontWeight: '800', color: colors.textPrimary },
  personSub: { fontSize: 12, color: colors.textSecondary, marginTop: 2, textTransform: 'capitalize' },
  acts: { flexDirection: 'row', gap: 8, marginTop: spacing.md },
  act: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 4, minHeight: 56, borderRadius: radii.md || 12, backgroundColor: colors.bgMuted },
  actText: { fontSize: 11.5, fontWeight: '700' },
  newLead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: colors.primaryLight, borderRadius: radii.card, minHeight: 48, marginTop: spacing.md },
  newLeadText: { fontSize: 13.5, fontWeight: '700', color: colors.primary },
  productCard: { backgroundColor: colors.bgCard, borderRadius: radii.card, borderWidth: 1.5, borderColor: colors.primary, padding: spacing.md, marginTop: spacing.sm },
  productPhoto: { width: '100%', height: 150, borderRadius: 12 },
  productHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, marginTop: 10 },
  productName: { fontSize: 16, fontWeight: '800', color: colors.textPrimary },
  productSub: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
  price: { fontSize: 16, fontWeight: '800', color: colors.primary },
  pchips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 },
  pchip: { paddingHorizontal: 12, height: 32, justifyContent: 'center', borderRadius: 16, backgroundColor: colors.primaryLight },
  pchipText: { fontSize: 12.5, fontWeight: '700', color: colors.primary },
  pchipHint: { fontSize: 11, color: colors.textMuted, marginTop: 6 }
});
