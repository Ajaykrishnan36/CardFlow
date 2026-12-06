import React, { createElement, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Modal, TextInput } from 'react-native';
import { ChevronRight, Check, Phone } from 'lucide-react';
import { colors, spacing, radii } from '../../../theme';

// The pieces of the role Homes (D-193). Every number is a button that opens its list; a card
// with nothing to show is not drawn.

/** ₹18.4 L, ₹1.2 Cr, ₹12.5K — short money for tiles. */
export function short(n, currency = 'INR') {
  const v = Number(n) || 0;
  const sign = v < 0 ? '-' : '';
  const a = Math.abs(v);
  const sym = currency === 'INR' ? '₹' : `${currency} `;
  if (a >= 1e7) return `${sign}${sym}${(a / 1e7).toFixed(a >= 1e8 ? 0 : 1)} Cr`;
  if (a >= 1e5) return `${sign}${sym}${(a / 1e5).toFixed(a >= 1e6 ? 0 : 1)} L`;
  if (a >= 1e3) return `${sign}${sym}${(a / 1e3).toFixed(a >= 1e4 ? 0 : 1)}K`;
  return `${sign}${sym}${Math.round(a)}`;
}

/** "+18 vs Nov" for counts, "+12% vs Nov" for money; null when there is nothing to compare. */
export function delta(pair, vs, { percent = false } = {}) {
  if (!Array.isArray(pair)) return null;
  const [now, before] = pair;
  if (!before && !now) return null;
  if (percent) {
    if (!before) return { text: `New vs ${vs}`, tone: 'up' };
    const p = Math.round(((now - before) / Math.abs(before)) * 100);
    return { text: `${p >= 0 ? '+' : ''}${p}% vs ${vs}`, tone: p >= 0 ? 'up' : 'down' };
  }
  const d = Math.round(now - before);
  return { text: `${d >= 0 ? '+' : ''}${d} vs ${vs}`, tone: d >= 0 ? 'up' : 'down' };
}

/** A small trend line (inline SVG: the phone layout runs in a web view). */
export function Sparkline({ data = [], color = colors.primary, width = 78, height = 28, cumulative = false }) {
  if (!data || data.length < 2) return null;
  let pts = data.map(Number);
  if (cumulative) {
    let s = 0;
    pts = pts.map((v) => (s += v));
  }
  const max = Math.max(...pts);
  const min = Math.min(...pts);
  const span = max - min || 1;
  const step = width / (pts.length - 1);
  const d = pts.map((v, i) => `${(i * step).toFixed(1)},${(height - 3 - ((v - min) / span) * (height - 6)).toFixed(1)}`).join(' ');
  const last = d.split(' ').pop().split(',');
  return createElement('svg', { width, height, viewBox: `0 0 ${width} ${height}`, style: { overflow: 'visible', display: 'block' } },
    createElement('polyline', { points: d, fill: 'none', stroke: color, strokeWidth: 2, strokeLinejoin: 'round', strokeLinecap: 'round' }),
    createElement('circle', { cx: last[0], cy: last[1], r: 2.6, fill: color }));
}

export function DeltaPill({ value, light }) {
  if (!value) return null;
  const up = value.tone === 'up';
  return (
    <View style={[styles.pill, { backgroundColor: light ? (up ? 'rgba(52,211,153,0.22)' : 'rgba(248,113,113,0.22)') : up ? colors.successLight : colors.dangerLight }]}>
      <Text style={[styles.pillText, { color: light ? (up ? '#6EE7B7' : '#FCA5A5') : up ? colors.success : colors.danger }]}>{value.text}</Text>
    </View>
  );
}

export function SectionHead({ title, action, onAction }) {
  return (
    <View style={styles.sectionHead}>
      <Text style={styles.sectionTitle}>{title}</Text>
      {action ? (
        <TouchableOpacity onPress={onAction} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
          <Text style={styles.sectionAction}>{action}</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

export function Chips({ items, value, onChange }) {
  return (
    <View style={styles.chips}>
      {items.map(([k, label]) => (
        <TouchableOpacity key={k} onPress={() => onChange(k)} style={[styles.chip, value === k && styles.chipOn]} accessibilityState={{ selected: value === k }}>
          <Text style={[styles.chipText, value === k && styles.chipTextOn]}>{label}</Text>
        </TouchableOpacity>
      ))}
    </View>
  );
}

/** Navy hero card: the main money number, its change and a trend line. */
export function HeroCard({ label, value, change, trend, foot, onPress }) {
  return (
    <TouchableOpacity activeOpacity={0.9} onPress={onPress} style={styles.hero}>
      <View style={{ flex: 1 }}>
        <Text style={styles.heroLabel}>{label}</Text>
        <Text style={styles.heroValue}>{value}</Text>
        <DeltaPill value={change} light />
      </View>
      <View style={styles.heroTrend}><Sparkline data={trend} color="#5EEAD4" width={120} height={46} cumulative /></View>
      {foot ? <Text style={styles.heroFoot} numberOfLines={1}>{foot}</Text> : null}
    </TouchableOpacity>
  );
}

/** A number tile: label, value, change and a trend line; tap opens the list. */
export function KpiTile({ label, value, change, note, noteTone = 'up', trend, trendColor, onPress }) {
  return (
    <TouchableOpacity style={styles.tile} activeOpacity={0.85} onPress={onPress} accessibilityLabel={`${label}: ${value}`}>
      <Text style={styles.tileLabel} numberOfLines={1}>{label}</Text>
      <Text style={styles.tileValue} numberOfLines={1}>{value}</Text>
      <View style={styles.tileFoot}>
        {change ? <DeltaPill value={change} /> : note ? <DeltaPill value={{ text: note, tone: noteTone }} /> : <View />}
        <Sparkline data={trend} color={trendColor || (change?.tone === 'down' ? colors.danger : colors.primary)} width={56} height={22} />
      </View>
    </TouchableOpacity>
  );
}

export function TileGrid({ children }) {
  return <View style={styles.grid}>{children}</View>;
}

/** Bars from the first stage to the last; each bar opens its list. */
export function Funnel({ stages, onOpen }) {
  const max = Math.max(1, ...stages.map((s) => s.count));
  return (
    <View style={styles.card}>
      {stages.map((s, i) => (
        <TouchableOpacity key={s.key} style={styles.funnelRow} onPress={() => onOpen(s.object)}>
          <Text style={styles.funnelLabel} numberOfLines={1}>{s.label}</Text>
          <View style={styles.funnelTrack}>
            <View style={[styles.funnelBar, { width: `${Math.max(3, (s.count / max) * 100)}%`, opacity: 1 - i * 0.12 }]} />
          </View>
          <Text style={styles.funnelNum}>{Math.round(s.count)}</Text>
        </TouchableOpacity>
      ))}
    </View>
  );
}

const AVATAR = ['#0F756D', '#2563EB', '#D97706', '#172554', '#DB2777', '#7C3AED', '#059669'];
export function Avatar({ name, i = 0, size = 38 }) {
  const parts = String(name || '?').trim().split(/\s+/);
  const ini = ((parts[0]?.[0] || '?') + (parts[1]?.[0] || '')).toUpperCase();
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: AVATAR[i % AVATAR.length], alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ color: '#FFFFFF', fontWeight: '800', fontSize: size * 0.34 }}>{ini}</Text>
    </View>
  );
}

/** One person of the team: what they did in the period; tap for their items. */
export function TeamRow({ m, i, currency, onPress, words }) {
  const bits = [];
  if (m.leads) bits.push(`${m.leads} leads`);
  if (m.quotes) bits.push(`${m.quotes} quotes`);
  if (m.testRides) bits.push(`${m.testRides} test rides`);
  if (m.won) bits.push(`${m.won} ${words?.sold || 'sold'}`);
  if (m.jobsDue) bits.push(`${m.jobsDone} of ${m.jobsDue} jobs done`);
  if (m.approvals) bits.push(`${m.approvals} approvals pending`);
  if (!bits.length && m.tasksDue) bits.push(`${m.tasksDone} of ${m.tasksDue} tasks done`);
  const right = m.wonValue ? short(m.wonValue, currency) : m.jobsDue ? `${Math.round((m.jobsDone / m.jobsDue) * 100)}%` : m.approvals ? String(m.approvals) : '';
  return (
    <TouchableOpacity style={styles.teamRow} onPress={onPress}>
      <Avatar name={m.name} i={i} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={styles.teamName} numberOfLines={1}>{m.name}{m.role ? <Text style={styles.teamRole}> · {m.role}</Text> : null}</Text>
        <Text style={styles.teamSub} numberOfLines={1}>{bits.join(' · ') || 'Nothing yet this period'}</Text>
      </View>
      {right ? <Text style={styles.teamRight}>{right}</Text> : <ChevronRight size={16} color={colors.textMuted} />}
    </TouchableOpacity>
  );
}

/** A progress row: name, what is done of what is due, and a bar. */
export function ProgressRow({ m, i, onPress, onTarget }) {
  const jobs = m.jobsDue > 0;
  const due = jobs ? m.jobsDue : m.tasksDue;
  const done = jobs ? m.jobsDone : m.tasksDone;
  const pct = due ? Math.round((done / due) * 100) : null;
  const tone = pct === null ? colors.textMuted : pct >= 75 ? colors.success : pct >= 50 ? colors.warning : colors.danger;
  return (
    <TouchableOpacity style={styles.teamRow} onPress={onPress}>
      <Avatar name={m.name} i={i} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={styles.teamName} numberOfLines={1}>{m.name}</Text>
        <Text style={styles.teamSub} numberOfLines={1}>
          {due ? `${jobs ? 'Jobs' : 'Tasks'} ${done}/${due}` : 'Nothing due today'}
          {m.target ? ` · target ${m.won}/${m.target}` : ''}
        </Text>
      </View>
      {pct !== null ? (
        <View style={styles.progressWrap}>
          <View style={styles.progressTrack}><View style={[styles.progressBar, { width: `${pct}%`, backgroundColor: tone }]} /></View>
          <Text style={[styles.progressPct, { color: tone }]}>{pct}%</Text>
        </View>
      ) : null}
      {onTarget ? (
        <TouchableOpacity onPress={onTarget} style={styles.targetBtn} hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}>
          <Text style={styles.targetBtnText}>Target</Text>
        </TouchableOpacity>
      ) : null}
    </TouchableOpacity>
  );
}

/** A target ring: sold of target. */
export function TargetRing({ done, target, size = 96, unit = 'sold' }) {
  const r = size / 2 - 8;
  const c = 2 * Math.PI * r;
  const p = Math.min(1, target ? done / target : 0);
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <View style={StyleSheet.absoluteFill}>
        {createElement('svg', { width: size, height: size },
          createElement('circle', { cx: size / 2, cy: size / 2, r, stroke: colors.bgMutedDark || '#ECEEF2', strokeWidth: 9, fill: 'none' }),
          createElement('circle', { cx: size / 2, cy: size / 2, r, stroke: colors.primary, strokeWidth: 9, fill: 'none', strokeLinecap: 'round',
            strokeDasharray: `${c * p} ${c}`, transform: `rotate(-90 ${size / 2} ${size / 2})` }))}
      </View>
      <Text style={styles.ringNum}>{done}/{target}</Text>
      <Text style={styles.ringUnit}>{unit}</Text>
    </View>
  );
}

/** Quick action tiles (four across). */
export function QuickRow({ items }) {
  if (!items.length) return null;
  return (
    <View style={styles.quickRow}>
      {items.map((q) => {
        const Icon = q.icon;
        return (
          <TouchableOpacity key={q.label} style={styles.quick} onPress={q.onPress} accessibilityLabel={q.label}>
            <Icon size={19} color={colors.primary} />
            <Text style={styles.quickText} numberOfLines={1}>{q.label}</Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

/** A plain row card: title, subtitle, and an action word or a status on the right. */
export function ActionRow({ title, subtitle, action, actionTone = 'primary', onPress, onAction, busy, icon }) {
  const color = actionTone === 'danger' ? colors.danger : colors.primary;
  return (
    <TouchableOpacity style={styles.actionRow} onPress={onPress} activeOpacity={onPress ? 0.8 : 1}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={styles.actionTitle} numberOfLines={1}>{title}</Text>
        {subtitle ? <Text style={styles.actionSub} numberOfLines={1}>{subtitle}</Text> : null}
      </View>
      {action ? (
        <TouchableOpacity onPress={onAction || onPress} disabled={busy} style={styles.actionBtn} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
          {icon === 'call' ? <Phone size={14} color={color} /> : icon === 'check' ? <Check size={14} color={color} /> : null}
          <Text style={[styles.actionWord, { color }]}>{busy ? '…' : action}</Text>
        </TouchableOpacity>
      ) : null}
    </TouchableOpacity>
  );
}

/** Three numbers side by side (stock: in stock · booked · low). */
export function TripleStat({ items }) {
  return (
    <View style={[styles.card, styles.triple]}>
      {items.map((s) => (
        <TouchableOpacity key={s.label} style={styles.tripleCell} onPress={s.onPress}>
          <Text style={[styles.tripleNum, s.tone === 'danger' && { color: colors.danger }, s.tone === 'primary' && { color: colors.primary }]}>{s.value}</Text>
          <Text style={styles.tripleLabel}>{s.label}</Text>
        </TouchableOpacity>
      ))}
    </View>
  );
}

/** Colored big counts (Admin): each opens its list. */
export function BigCounts({ items }) {
  const tones = { warning: [colors.warningLight, colors.warning], navy: [colors.navySoft || '#EDEFF8', colors.navy], danger: [colors.dangerLight, colors.danger] };
  return (
    <View style={styles.bigRow}>
      {items.map((s) => {
        const [bg, fg] = tones[s.tone] || tones.navy;
        return (
          <TouchableOpacity key={s.label} style={[styles.big, { backgroundColor: bg }]} onPress={s.onPress}>
            <Text style={[styles.bigNum, { color: fg }]}>{s.value}</Text>
            <Text style={[styles.bigLabel, { color: fg }]} numberOfLines={2}>{s.label}</Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

/** A sheet to set someone's monthly target (owner / admin). */
export function TargetSheet({ member, onClose, onSave }) {
  const [units, setUnits] = useState(member?.target ? String(member.target) : '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  if (!member) return null;
  const save = async () => {
    const n = Number(units);
    if (!Number.isFinite(n) || n < 0) {
      setErr('Enter a number from 0.');
      return;
    }
    setBusy(true);
    try {
      await onSave(Math.round(n));
      onClose();
    } catch (e) {
      setErr(e.message || 'Could not save the target.');
      setBusy(false);
    }
  };
  return (
    <Modal transparent animationType="slide" visible onRequestClose={onClose}>
      <View style={styles.overlay}>
        <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={onClose} />
        <View style={styles.sheet}>
          <Text style={styles.sheetTitle}>Target for {member.name}</Text>
          <Text style={styles.sheetSub}>How many to sell this month. They see a ring on their Home.</Text>
          <TextInput style={styles.sheetInput} value={units} onChangeText={setUnits} keyboardType="number-pad" placeholder="e.g. 20" placeholderTextColor={colors.textMuted} autoFocus />
          {err ? <Text style={styles.sheetErr}>{err}</Text> : null}
          <TouchableOpacity style={styles.sheetBtn} onPress={save} disabled={busy}>
            <Text style={styles.sheetBtnText}>{busy ? 'Saving…' : 'Save target'}</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

export const homeStyles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgMuted },
  content: { paddingHorizontal: spacing.lg, paddingBottom: 40 },
  hello: { fontSize: 21, fontWeight: '800', color: colors.textPrimary, marginTop: 4 },
  helloSub: { fontSize: 12.5, color: colors.textSecondary, marginTop: 2, marginBottom: 10 },
  card: { backgroundColor: colors.bgCard, borderRadius: radii.card, borderWidth: 1, borderColor: colors.border, overflow: 'hidden' },
  empty: { fontSize: 13, color: colors.textMuted, padding: spacing.md, textAlign: 'center' }
});

const styles = StyleSheet.create({
  pill: { alignSelf: 'flex-start', borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2.5, marginTop: 6 },
  pillText: { fontSize: 11, fontWeight: '800' },
  sectionHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: spacing.lg, marginBottom: 8 },
  sectionTitle: { fontSize: 12, fontWeight: '800', color: colors.textSecondary, letterSpacing: 0.6, textTransform: 'uppercase' },
  sectionAction: { fontSize: 12.5, fontWeight: '700', color: colors.primary },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 },
  chip: { paddingHorizontal: 13, height: 32, justifyContent: 'center', borderRadius: 16, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.bgCard },
  chipOn: { backgroundColor: colors.navy, borderColor: colors.navy },
  chipText: { fontSize: 12.5, fontWeight: '600', color: colors.textSecondary },
  chipTextOn: { color: '#FFFFFF' },
  hero: { backgroundColor: colors.navy, borderRadius: 18, padding: spacing.lg, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start' },
  heroLabel: { color: 'rgba(255,255,255,0.72)', fontSize: 11, fontWeight: '800', letterSpacing: 0.7, textTransform: 'uppercase' },
  heroValue: { color: '#FFFFFF', fontSize: 30, fontWeight: '800', marginTop: 4 },
  heroTrend: { paddingTop: 6 },
  heroFoot: { width: '100%', color: 'rgba(255,255,255,0.78)', fontSize: 12, marginTop: 12 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 10 },
  tile: { width: '48%', flexGrow: 1, backgroundColor: colors.bgCard, borderRadius: radii.card, borderWidth: 1, borderColor: colors.border, padding: 12, minHeight: 104 },
  tileLabel: { fontSize: 12, fontWeight: '600', color: colors.textSecondary },
  tileValue: { fontSize: 24, fontWeight: '800', color: colors.textPrimary, marginTop: 4 },
  tileFoot: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', marginTop: 2 },
  funnelRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 7, paddingHorizontal: spacing.md },
  funnelLabel: { width: 74, fontSize: 12, color: colors.textSecondary, fontWeight: '600' },
  funnelTrack: { flex: 1, height: 12, borderRadius: 6, backgroundColor: colors.bgMuted, overflow: 'hidden' },
  funnelBar: { height: 12, borderRadius: 6, backgroundColor: colors.primary },
  funnelNum: { width: 36, textAlign: 'right', fontSize: 12.5, fontWeight: '800', color: colors.textPrimary },
  teamRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 11, paddingHorizontal: spacing.md, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  teamName: { fontSize: 14.5, fontWeight: '700', color: colors.textPrimary },
  teamRole: { fontWeight: '500', color: colors.textSecondary },
  teamSub: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
  teamRight: { fontSize: 13.5, fontWeight: '800', color: colors.primary },
  progressWrap: { flexDirection: 'row', alignItems: 'center', gap: 6, width: 104 },
  progressTrack: { flex: 1, height: 8, borderRadius: 4, backgroundColor: colors.bgMuted, overflow: 'hidden' },
  progressBar: { height: 8, borderRadius: 4 },
  progressPct: { width: 34, textAlign: 'right', fontSize: 12, fontWeight: '800' },
  targetBtn: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8, backgroundColor: colors.primaryLight },
  targetBtnText: { fontSize: 11, fontWeight: '800', color: colors.primary },
  ringNum: { fontSize: 18, fontWeight: '800', color: colors.textPrimary },
  ringUnit: { fontSize: 11, color: colors.textSecondary },
  quickRow: { flexDirection: 'row', gap: 8 },
  quick: { flex: 1, minHeight: 70, borderRadius: radii.card, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 4 },
  quickText: { fontSize: 11.5, fontWeight: '700', color: colors.primary },
  actionRow: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.bgCard, borderRadius: radii.card, borderWidth: 1, borderColor: colors.border, paddingHorizontal: spacing.md, minHeight: 60, marginBottom: 8 },
  actionTitle: { fontSize: 14.5, fontWeight: '700', color: colors.textPrimary },
  actionSub: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
  actionBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 6, paddingLeft: 8 },
  actionWord: { fontSize: 13.5, fontWeight: '800' },
  triple: { flexDirection: 'row', paddingVertical: 14 },
  tripleCell: { flex: 1, alignItems: 'center' },
  tripleNum: { fontSize: 24, fontWeight: '800', color: colors.textPrimary },
  tripleLabel: { fontSize: 12, color: colors.textSecondary, marginTop: 4 },
  bigRow: { flexDirection: 'row', gap: 8 },
  big: { flex: 1, borderRadius: radii.card, padding: 12, minHeight: 92, justifyContent: 'space-between' },
  bigNum: { fontSize: 28, fontWeight: '800' },
  bigLabel: { fontSize: 12, fontWeight: '700' },
  overlay: { flex: 1, backgroundColor: 'rgba(15,23,42,0.55)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: colors.bgCard, borderTopLeftRadius: radii.modal, borderTopRightRadius: radii.modal, padding: spacing.lg, paddingBottom: spacing.xl },
  sheetTitle: { fontSize: 17, fontWeight: '800', color: colors.textPrimary },
  sheetSub: { fontSize: 13, color: colors.textSecondary, marginTop: 4 },
  sheetInput: { borderWidth: 1, borderColor: colors.border, borderRadius: radii.input, paddingHorizontal: 12, height: 48, fontSize: 16, marginTop: spacing.md, color: colors.textPrimary, outlineStyle: 'none' },
  sheetErr: { color: colors.danger, fontSize: 12.5, marginTop: 6 },
  sheetBtn: { backgroundColor: colors.primary, borderRadius: radii.button, minHeight: 48, alignItems: 'center', justifyContent: 'center', marginTop: spacing.md },
  sheetBtnText: { color: '#FFFFFF', fontWeight: '800', fontSize: 15 }
});
