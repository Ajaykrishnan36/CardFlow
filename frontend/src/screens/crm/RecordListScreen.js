import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, FlatList, TouchableOpacity, StyleSheet, TextInput, RefreshControl, Modal, ScrollView } from 'react-native';
import { ArrowLeft, Plus, Search, X, SlidersHorizontal, Check } from 'lucide-react';
import { colors, spacing, radii, shadows } from '../../theme';
import { useCrm } from '../../context/CrmContext';
import { crmApi } from '../../services/crmApi';
import { Row, Loading, ErrorBox, Empty, iconFor, money, humanize } from './ui';
import { MOBILE_V2 } from '../../navigation/flags';
import { Pager } from '../../components/Pager';
import { PHOTO_LISTS, ProductCard, useCovers } from './ProductViews';

// One page at a time from the server (D-194).
const PAGE = 20;

/** What to show under a record's name: the first list columns that have a value. */
function subtitleOf(row, meta, currency) {
  const parts = [];
  (meta?.listColumns || []).forEach((key) => {
    if (parts.length >= 2 || key === meta.statusField || key === 'ownerId' || key === 'createdAt') return;
    const f = meta.fields.find((x) => x.key === key);
    const v = row.values?.[key];
    if (!f || v === null || v === undefined || v === '') return;
    if (f.type === 'lookup') parts.push(row.lookups?.[key]?.label || '');
    else if (f.type === 'currency') parts.push(money(v, currency));
    else if (f.type === 'date' || f.type === 'datetime') parts.push(new Date(v).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }));
    else if (f.type === 'select') parts.push(f.options?.find((o) => o.value === v)?.label || humanize(v));
    else if (typeof v === 'string' || typeof v === 'number') parts.push(String(v));
  });
  return parts.filter(Boolean).join(' · ') || row.code;
}

/** One list for every object: search, status filter, paging, pull to refresh, create. */
export function RecordListScreen({ object, initialQuery = '', preset = null, onBack, onOpenRecord, onCreate, tabs = null }) {
  const { activeCode, can, currency } = useCrm();
  const [meta, setMeta] = useState(null);
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [q, setQ] = useState(initialQuery);
  const [status, setStatus] = useState('');
  const [state, setState] = useState('loading'); // loading | ready | error
  const [error, setError] = useState('');
  const [page, setPage] = useState(0);
  const [filterOpen, setFilterOpen] = useState(false);
  const listRef = useRef(null);
  const [refreshing, setRefreshing] = useState(false);
  const seq = useRef(0);

  useEffect(() => {
    crmApi.meta(activeCode, object).then(setMeta).catch((e) => {
      setError(e.message);
      setState('error');
    });
  }, [activeCode, object]);

  const load = useCallback(
    async (offset = 0) => {
      const mine = ++seq.current;
      if (offset === 0) setState((s) => (s === 'ready' ? s : 'loading'));
      try {
        const res = await crmApi.list(activeCode, object, {
          q: q.trim() || undefined, status: status || undefined, limit: PAGE, offset,
          filter: preset ? JSON.stringify({ op: 'and', filters: [preset.filter] }) : undefined
        });
        if (mine !== seq.current) return;
        setRows(res.data || []);
        setTotal(res.total || 0);
        setError('');
        setState('ready');
      } catch (e) {
        if (mine !== seq.current) return;
        setError(e.message || 'Could not load the list.');
        setState('error');
      }
    },
    [activeCode, object, q, status, preset]
  );

  useEffect(() => {
    const t = setTimeout(() => load(0), q ? 250 : 0);
    return () => clearTimeout(t);
  }, [load, q]);

  // A new search or filter starts again on page 1.
  useEffect(() => { setPage(0); }, [q, status]);
  const goPage = async (n) => {
    setPage(n);
    await load(n * PAGE);
    listRef.current?.scrollToOffset?.({ offset: 0, animated: false });
  };

  const Icon = iconFor(object);
  // Products show as a photo grid (D-193).
  const grid = MOBILE_V2 && PHOTO_LISTS.has(object);
  const covers = useCovers(object, grid ? rows : []);
  const statusField = meta?.statusField;
  const toneOf = (value) => meta?.statuses?.find((s) => s.value === value)?.tone;
  const labelOf = (value) => meta?.statuses?.find((s) => s.value === value)?.label || humanize(value);

  return (
    <View style={styles.screen}>
      <View style={styles.header}>
        {onBack ? (
          <TouchableOpacity onPress={onBack} style={styles.back} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
            <ArrowLeft size={20} color={colors.textPrimary} />
          </TouchableOpacity>
        ) : null}
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>{preset?.label || meta?.labelPlural || humanize(object)}</Text>
          {state === 'ready' ? <Text style={styles.count}>{total} {total === 1 ? 'record' : 'records'}</Text> : null}
        </View>
        {can(object, 'create') ? (
          <TouchableOpacity style={[styles.add, shadows.sm]} onPress={() => onCreate(object)} accessibilityLabel="New record">
            <Plus size={18} color="#FFFFFF" />
          </TouchableOpacity>
        ) : null}
        {/* Search and filters live behind one button, so the cards get the room (D-207). */}
        <TouchableOpacity style={[styles.filterBtn, (status || q) && styles.filterOn]} onPress={() => setFilterOpen(true)} accessibilityLabel={status || q ? 'Search and filter (on)' : 'Search and filter'}>
          <SlidersHorizontal size={18} color={status || q ? '#FFFFFF' : colors.textPrimary} />
          {status || q ? <View style={styles.filterDot} /> : null}
        </TouchableOpacity>
      </View>

      {tabs}
      {status || q ? (
        <View style={styles.activeRow}>
          {q ? (
            <TouchableOpacity style={styles.activeChip} onPress={() => setQ('')} accessibilityLabel="Clear the search">
              <Search size={12} color="#FFFFFF" />
              <Text style={styles.activeText} numberOfLines={1}>{q}</Text>
              <X size={13} color="#FFFFFF" />
            </TouchableOpacity>
          ) : null}
          {status ? (
            <TouchableOpacity style={styles.activeChip} onPress={() => setStatus('')} accessibilityLabel="Clear the filter">
              <Text style={styles.activeText}>{labelOf(status)}</Text>
              <X size={13} color="#FFFFFF" />
            </TouchableOpacity>
          ) : null}
        </View>
      ) : <View style={{ height: spacing.sm }} />}

      <Modal transparent animationType="slide" visible={filterOpen} onRequestClose={() => setFilterOpen(false)}>
        <View style={styles.overlay}>
          <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={() => setFilterOpen(false)} />
          <View style={styles.sheet}>
            <View style={styles.sheetHead}>
              <Text style={styles.sheetTitle}>Search and filter</Text>
              <TouchableOpacity onPress={() => setFilterOpen(false)} accessibilityLabel="Close"><X size={20} color={colors.textSecondary} /></TouchableOpacity>
            </View>
            <View style={styles.sheetSearch}>
              <View style={styles.search}>
                <Search size={16} color={colors.textMuted} />
                <TextInput style={styles.searchInput} placeholder={`Search ${(meta?.labelPlural || object).toLowerCase()}`} placeholderTextColor={colors.textMuted} value={q} onChangeText={setQ} autoCapitalize="none" autoFocus={!meta?.statuses?.length} returnKeyType="search" onSubmitEditing={() => setFilterOpen(false)} />
                {q ? (
                  <TouchableOpacity onPress={() => setQ('')} accessibilityLabel="Clear the search">
                    <X size={16} color={colors.textMuted} />
                  </TouchableOpacity>
                ) : null}
              </View>
            </View>
            {meta?.statuses?.length ? <Text style={styles.sheetLabel}>{meta?.fields?.find((f) => f.key === statusField)?.label || 'Status'}</Text> : null}
            {meta?.statuses?.length ? <ScrollView style={{ maxHeight: 380 }}>
              {[{ value: '', label: 'All' }, ...(meta?.statuses || [])].map((s) => {
                const on = status === s.value;
                return (
                  <TouchableOpacity key={s.value || 'all'} style={styles.option} onPress={() => { setStatus(s.value); setFilterOpen(false); }}>
                    <Text style={[styles.optionText, on && styles.optionOn]}>{s.label}</Text>
                    {on ? <Check size={18} color={colors.primary} /> : null}
                  </TouchableOpacity>
                );
              })}
            </ScrollView> : null}
            <View style={styles.sheetFoot}>
              <TouchableOpacity style={styles.showBtn} onPress={() => setFilterOpen(false)}>
                <Text style={styles.showText}>{state === 'ready' ? `Show ${total} ${total === 1 ? 'result' : 'results'}` : 'Show results'}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {state === 'error' ? (
        <ErrorBox message={error} onRetry={() => load(0)} />
      ) : state === 'loading' || !meta ? (
        <Loading />
      ) : rows.length === 0 ? (
        <Empty
          title={q || status ? 'Nothing matches' : `No ${meta.labelPlural.toLowerCase()} yet`}
          body={q || status ? 'Try another search or clear the filter.' : `Add your first ${meta.labelSingular.toLowerCase()} to get started.`}
          action={!q && !status && can(object, 'create') ? `New ${meta.labelSingular.toLowerCase()}` : undefined}
          onAction={() => onCreate(object)}
        />
      ) : (
        <FlatList
          data={rows}
          keyExtractor={(r) => r.id}
          style={styles.list}
          key={grid ? 'grid' : 'rows'}
          numColumns={grid ? 2 : 1}
          columnWrapperStyle={grid ? styles.gridRow : undefined}
          contentContainerStyle={grid ? styles.gridPad : undefined}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              tintColor={colors.primary}
              onRefresh={async () => {
                setRefreshing(true);
                await load(page * PAGE);
                setRefreshing(false);
              }}
            />
          }
          ref={listRef}
          // The page arrows sit after the last card: they come up only when you reach the
          // end of the list and go again when you scroll back up (D-207).
          ListFooterComponent={total > PAGE ? (
            <View style={[styles.footer, grid && { marginHorizontal: -spacing.lg }]}>
              <Pager page={page} pageSize={PAGE} total={total} onPage={goPage} />
            </View>
          ) : <View style={{ height: spacing.lg }} />}
          renderItem={({ item }) => grid ? (
            <ProductCard
              object={object}
              row={item}
              cover={covers[item.id]}
              statusLabel={statusField && item.values?.[statusField] ? labelOf(item.values[statusField]) : undefined}
              statusTone={statusField ? toneOf(item.values?.[statusField]) : undefined}
              onOpen={() => onOpenRecord(object, item.id)}
              onQuote={() => onCreate('quotes', { values: { name: `${item.title} quote` }, lookups: {} })}
            />
          ) : (
            <Row
              icon={Icon}
              title={item.title}
              subtitle={subtitleOf(item, meta, currency)}
              status={statusField && item.values?.[statusField] ? labelOf(item.values[statusField]) : undefined}
              statusTone={statusField ? toneOf(item.values?.[statusField]) : undefined}
              onPress={() => onOpenRecord(object, item.id)}
            />
          )}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgCard },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: spacing.lg, paddingTop: spacing.md, paddingBottom: spacing.sm },
  back: { width: 32, height: 32, justifyContent: 'center' },
  title: { fontSize: 20, fontWeight: '800', color: colors.textPrimary },
  count: { fontSize: 12, color: colors.textSecondary, marginTop: 1 },
  add: { width: 40, height: 40, borderRadius: 20, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  // Space above the search, so the tab row's line (or the title) never touches it.
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: spacing.lg, marginTop: spacing.md },
  search: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.bgMuted, borderRadius: radii.input, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 12 },
  filterBtn: { width: 40, height: 40, borderRadius: 20, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.bgCard, alignItems: 'center', justifyContent: 'center' },
  filterOn: { backgroundColor: colors.navy, borderColor: colors.navy },
  filterDot: { position: 'absolute', top: 7, right: 8, width: 8, height: 8, borderRadius: 4, backgroundColor: colors.warning },
  activeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
  activeChip: { maxWidth: 220, flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: colors.navy, borderRadius: 999, paddingHorizontal: 12, height: 30 },
  activeText: { color: '#FFFFFF', fontSize: 12.5, fontWeight: '700' },
  overlay: { flex: 1, backgroundColor: 'rgba(15,23,42,0.55)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: colors.bgCard, borderTopLeftRadius: radii.modal, borderTopRightRadius: radii.modal, paddingBottom: spacing.xl },
  sheetHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: spacing.lg, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  sheetTitle: { fontSize: 16, fontWeight: '800', color: colors.textPrimary },
  sheetLabel: { fontSize: 11.5, fontWeight: '800', color: colors.textMuted, textTransform: 'uppercase', letterSpacing: 0.5, paddingHorizontal: spacing.lg, paddingTop: spacing.md, paddingBottom: 4 },
  option: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 50, paddingHorizontal: spacing.lg, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  optionText: { fontSize: 15, color: colors.textPrimary },
  optionOn: { color: colors.primary, fontWeight: '800' },
  sheetSearch: { paddingHorizontal: spacing.lg, paddingTop: spacing.md },
  sheetFoot: { paddingHorizontal: spacing.lg, paddingTop: spacing.md },
  showBtn: { height: 48, borderRadius: radii.button, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  showText: { color: '#FFFFFF', fontSize: 15, fontWeight: '800' },
  footer: { marginTop: spacing.md },
  searchInput: { flex: 1, paddingVertical: 10, fontSize: 14, color: colors.textPrimary, outlineStyle: 'none' },
  filters: { paddingHorizontal: spacing.lg, paddingVertical: spacing.md },
  list: { flex: 1 },
  more: { padding: spacing.lg, alignItems: 'center' },
  gridRow: { justifyContent: 'space-between' },
  gridPad: { paddingHorizontal: spacing.lg, paddingTop: 4 },
  moreText: { fontSize: 13, fontWeight: '700', color: colors.primary }
});
