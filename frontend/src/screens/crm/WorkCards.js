import React, { useCallback, useEffect, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { AlertTriangle, CalendarClock, ChevronDown, ChevronRight } from 'lucide-react';
import { colors, spacing, radii } from '../../theme';
import { crmApi } from '../../services/crmApi';
import { Panel } from './ui';

const today = () => new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10);
const nice = (d) => new Date(`${d}T00:00:00+05:30`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });

function ItemList({ items, onOpenRecord, limit = 8 }) {
  const t = today();
  const shown = items.filter((i) => i.due <= t).slice(0, limit);
  if (shown.length === 0) return <Text style={styles.muted}>Nothing due today. 🎉</Text>;
  return shown.map((it) => (
    <TouchableOpacity key={it.kind + it.id} style={styles.item} onPress={() => onOpenRecord(it.kind, it.id)}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={styles.itemTitle} numberOfLines={1}>{it.title || '(no name)'}</Text>
        <Text style={styles.itemKind}>{it.label}</Text>
      </View>
      <Text style={[styles.due, it.overdue && styles.dueLate]}>{it.overdue ? `Overdue · ${nice(it.due)}` : 'Today'}</Text>
    </TouchableOpacity>
  ));
}

/** My day: overdue, today and this week's counts, and what to do today. */
export function MyTodayCard({ code, onOpenRecord, refreshKey }) {
  const [data, setData] = useState(null);
  useEffect(() => {
    if (!code) return undefined;
    let live = true;
    crmApi.work(code).then((r) => live && setData(r)).catch(() => live && setData({ items: [] }));
    return () => { live = false; };
  }, [code, refreshKey]);
  if (!data) return null;
  const t = today();
  const overdue = data.items.filter((i) => i.overdue).length;
  const now = data.items.filter((i) => i.due === t).length;
  const week = data.items.filter((i) => i.due > t).length;
  return (
    <Panel style={styles.card}>
      <View style={styles.head}><CalendarClock size={16} color={colors.primary} /><Text style={styles.title}>My day</Text></View>
      <View style={styles.tiles}>
        <View style={styles.tile}><Text style={[styles.num, overdue ? styles.late : null]}>{overdue}</Text><Text style={styles.tileLabel}>Overdue</Text></View>
        <View style={styles.tile}><Text style={[styles.num, { color: colors.primary }]}>{now}</Text><Text style={styles.tileLabel}>Today</Text></View>
        <View style={styles.tile}><Text style={styles.num}>{week}</Text><Text style={styles.tileLabel}>Next 7 days</Text></View>
      </View>
      <ItemList items={data.items} onOpenRecord={onOpenRecord} />
    </Panel>
  );
}

/** For admins and managers: who has missed follow-ups and how much is pending, per person. */
export function TeamWorkCard({ code, onOpenRecord, refreshKey }) {
  const [data, setData] = useState(null);
  const [open, setOpen] = useState('');
  const [items, setItems] = useState({});
  useEffect(() => {
    if (!code) return undefined;
    let live = true;
    setItems({});
    setOpen('');
    crmApi.work(code).then((r) => live && setData(r)).catch(() => live && setData(null));
    return () => { live = false; };
  }, [code, refreshKey]);
  const toggle = useCallback((id) => {
    setOpen((o) => (o === id ? '' : id));
    if (!items[id]) crmApi.work(code, id).then((r) => setItems((m) => ({ ...m, [id]: r.items }))).catch(() => undefined);
  }, [code, items]);
  if (!data?.canSeeTeam || !data.members?.length) return null;
  const missed = data.members.reduce((n, m) => n + m.overdue, 0);
  return (
    <Panel style={styles.card}>
      <View style={styles.head}>
        <AlertTriangle size={16} color={missed ? colors.danger : colors.primary} />
        <Text style={styles.title}>Team follow-ups</Text>
        <Text style={styles.sub}>{missed ? `${missed} missed` : 'All on time'}</Text>
      </View>
      {data.members.map((m) => (
        <View key={m.id}>
          <TouchableOpacity style={styles.member} onPress={() => toggle(m.id)}>
            {open === m.id ? <ChevronDown size={14} color={colors.textMuted} /> : <ChevronRight size={14} color={colors.textMuted} />}
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.itemTitle} numberOfLines={1}>{m.name}</Text>
              <Text style={styles.itemKind}>{m.role}</Text>
            </View>
            <Text style={[styles.badge, m.overdue ? styles.badgeLate : null]}>{m.overdue} missed</Text>
            <Text style={styles.badge}>{m.today} today</Text>
          </TouchableOpacity>
          {open === m.id ? <View style={styles.inner}>{items[m.id] ? <ItemList items={items[m.id]} onOpenRecord={onOpenRecord} limit={20} /> : <Text style={styles.muted}>Loading…</Text>}</View> : null}
        </View>
      ))}
    </Panel>
  );
}

const styles = StyleSheet.create({
  card: { marginTop: spacing.md, padding: spacing.md },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 },
  title: { fontSize: 15, fontWeight: '700', color: colors.textPrimary, flex: 1 },
  sub: { fontSize: 12, color: colors.textSecondary },
  tiles: { flexDirection: 'row', gap: 8, marginBottom: 8 },
  tile: { flex: 1, backgroundColor: colors.bgMuted, borderRadius: radii.md || 10, padding: 10 },
  num: { fontSize: 22, fontWeight: '700', color: colors.textPrimary },
  late: { color: colors.danger },
  tileLabel: { fontSize: 11, color: colors.textSecondary, marginTop: 2 },
  item: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 9, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  itemTitle: { fontSize: 14, fontWeight: '600', color: colors.textPrimary },
  itemKind: { fontSize: 11, color: colors.textMuted, marginTop: 1 },
  due: { fontSize: 12, color: colors.primary, fontWeight: '600' },
  dueLate: { color: colors.danger },
  muted: { fontSize: 13, color: colors.textMuted, paddingVertical: 6 },
  member: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 9, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  badge: { fontSize: 11, fontWeight: '600', color: colors.textSecondary, backgroundColor: colors.bgMuted, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, overflow: 'hidden' },
  badgeLate: { color: '#FFFFFF', backgroundColor: colors.danger },
  inner: { paddingLeft: 22, paddingBottom: 6 }
});
