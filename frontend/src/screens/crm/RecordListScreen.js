import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, FlatList, TouchableOpacity, StyleSheet, TextInput, ScrollView, RefreshControl } from 'react-native';
import { ArrowLeft, Plus, Search, X } from 'lucide-react';
import { colors, spacing, radii, shadows } from '../../theme';
import { useCrm } from '../../context/CrmContext';
import { crmApi } from '../../services/crmApi';
import { Chip, Row, Loading, ErrorBox, Empty, iconFor, money, humanize } from './ui';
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
      </View>

      {tabs}
      <View style={styles.search}>
        <Search size={16} color={colors.textMuted} />
        <TextInput style={styles.searchInput} placeholder={`Search ${(meta?.labelPlural || object).toLowerCase()}`} placeholderTextColor={colors.textMuted} value={q} onChangeText={setQ} autoCapitalize="none" />
        {q ? (
          <TouchableOpacity onPress={() => setQ('')}>
            <X size={16} color={colors.textMuted} />
          </TouchableOpacity>
        ) : null}
      </View>

      {meta?.statuses?.length ? (
        <View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filters}>
            <Chip label="All" active={!status} onPress={() => setStatus('')} />
            {meta.statuses.map((s) => (
              <Chip key={s.value} label={s.label} active={status === s.value} onPress={() => setStatus(status === s.value ? '' : s.value)} />
            ))}
          </ScrollView>
        </View>
      ) : null}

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
      {state === 'ready' ? <Pager page={page} pageSize={PAGE} total={total} onPage={goPage} /> : null}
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
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.bgMuted, borderRadius: radii.input, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 12, marginHorizontal: spacing.lg, marginTop: spacing.md },
  searchInput: { flex: 1, paddingVertical: 10, fontSize: 14, color: colors.textPrimary, outlineStyle: 'none' },
  filters: { paddingHorizontal: spacing.lg, paddingVertical: spacing.md },
  list: { flex: 1 },
  more: { padding: spacing.lg, alignItems: 'center' },
  gridRow: { justifyContent: 'space-between' },
  gridPad: { paddingHorizontal: spacing.lg, paddingTop: 4 },
  moreText: { fontSize: 13, fontWeight: '700', color: colors.primary }
});
