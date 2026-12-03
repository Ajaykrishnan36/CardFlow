import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { View, Text, ScrollView, TouchableOpacity, StyleSheet } from 'react-native';
import { ArrowLeft, Check, CreditCard, ShieldCheck } from 'lucide-react';
import { colors, spacing, radii } from '../../theme';
import { useCrm } from '../../context/CrmContext';
import { billingApi } from '@crm/api/endpoints';
import { PaymentCancelled, payWithRazorpay, rupees } from '@crm/lib/razorpay';
import { Loading, ErrorBox } from './ui';

// Billing on the phone (D-164, D-192): the same plans, people and Razorpay payment as the
// desktop Billing page, laid out for one hand.

const PERIOD_LABEL = { '1m': '1 month', '3m': '3 months', '6m': '6 months', '12m': '12 months' };

function fmt(iso) {
  return iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
}

/** Not paid, Expired, "N days to expire" (a week or less) or Paid until a date. */
function paidState(paidUntil) {
  if (!paidUntil) return { tone: 'danger', label: 'Not paid' };
  const days = Math.ceil((new Date(paidUntil).getTime() - Date.now()) / 86400000);
  if (days <= 0) return { tone: 'danger', label: `Expired ${fmt(paidUntil)}` };
  if (days <= 7) return { tone: days <= 1 ? 'danger' : 'warning', label: days === 1 ? '1 day to expire' : `${days} days to expire` };
  return { tone: 'success', label: `Paid until ${fmt(paidUntil)}` };
}

const TONE = {
  success: [colors.successLight, colors.success],
  warning: [colors.warningLight, colors.warning],
  danger: [colors.dangerLight, colors.danger]
};

export function BillingScreen({ onBack }) {
  const { activeCode, reload } = useCrm();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [period, setPeriod] = useState('1m');
  const [picked, setPicked] = useState(null);
  const [paying, setPaying] = useState(false);
  const [note, setNote] = useState(null);

  const load = useCallback(async () => {
    setError('');
    try {
      const d = await billingApi(activeCode).overview();
      setData(d);
      if (d.suggestedPeriod) setPeriod((p) => (p === '1m' ? d.suggestedPeriod : p));
      // Start with everyone you can pay for who is locked out; else yourself.
      const payable = d.members.filter((m) => m.canPay);
      const start = payable.some((m) => m.locked) ? payable.filter((m) => m.locked) : payable.filter((m) => m.me);
      setPicked(new Set(start.map((m) => m.membershipId)));
    } catch (e) {
      setError(e?.message || 'Couldn’t load billing.');
    }
  }, [activeCode]);

  useEffect(() => {
    load();
  }, [load]);

  const payable = useMemo(() => (data?.members || []).filter((m) => m.canPay), [data]);
  const price = data?.prices.find((p) => p.key === period)?.price ?? 0;
  const count = picked?.size ?? 0;
  const total = price * count;

  const toggle = (id) => {
    const next = new Set(picked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setPicked(next);
  };
  const allPicked = payable.length > 0 && payable.every((m) => picked?.has(m.membershipId));

  const pay = async () => {
    setPaying(true);
    setNote(null);
    try {
      const order = await billingApi(activeCode).order({ period, membershipIds: [...picked] });
      const res = await payWithRazorpay(order);
      const done = await billingApi(activeCode).verify(res);
      setNote({ tone: 'success', text: `Paid for ${done.members} ${done.members === 1 ? 'person' : 'people'}. Their access is open now.` });
      await load();
      reload?.();
    } catch (e) {
      if (!(e instanceof PaymentCancelled)) setNote({ tone: 'danger', text: e?.message || 'The payment did not go through.' });
    } finally {
      setPaying(false);
    }
  };

  return (
    <View style={styles.screen}>
      <View style={styles.header}>
        <TouchableOpacity onPress={onBack} style={styles.back} accessibilityLabel="Back">
          <ArrowLeft size={20} color={colors.textPrimary} />
        </TouchableOpacity>
        <Text style={styles.title}>Billing</Text>
      </View>
      <ScrollView contentContainerStyle={styles.content}>
        {error ? (
          <ErrorBox message={error} onRetry={load} />
        ) : !data || !picked ? (
          <Loading text="Loading billing…" />
        ) : data.exempt ? (
          <View style={styles.info}><ShieldCheck size={18} color={colors.success} /><Text style={styles.infoText}>This business is never charged.</Text></View>
        ) : !data.keyId ? (
          <View style={styles.info}><Text style={styles.infoText}>Payments aren’t set up on this server yet. Ask the platform owner.</Text></View>
        ) : (
          <>
            <Text style={styles.lead}>Every person in this business is paid for, for 1, 3, 6 or 12 months. You can pay for yourself and the people below your role, several at once.</Text>

            <Text style={styles.label}>How long</Text>
            <View style={styles.periods}>
              {data.prices.map((p) => {
                const on = p.key === period;
                return (
                  <TouchableOpacity key={p.key} style={[styles.period, on && styles.periodOn]} activeOpacity={0.85} onPress={() => setPeriod(p.key)}>
                    <Text style={[styles.periodName, on && { color: colors.primary }]}>{PERIOD_LABEL[p.key] || `${p.months} months`}</Text>
                    <Text style={styles.periodPrice}>{rupees(p.price)} per person</Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <View style={styles.listHead}>
              <Text style={styles.label}>Who to pay for</Text>
              {payable.length > 1 ? (
                <TouchableOpacity onPress={() => setPicked(new Set(allPicked ? [] : payable.map((m) => m.membershipId)))}>
                  <Text style={styles.link}>{allPicked ? 'Clear' : `Select all ${payable.length}`}</Text>
                </TouchableOpacity>
              ) : null}
            </View>
            <View style={styles.card}>
              {data.members.map((m, i) => {
                const st = paidState(m.paidUntil);
                const [bg, fg] = TONE[st.tone];
                const on = picked.has(m.membershipId);
                return (
                  <TouchableOpacity
                    key={m.membershipId}
                    disabled={!m.canPay}
                    activeOpacity={0.8}
                    onPress={() => toggle(m.membershipId)}
                    style={[styles.member, i > 0 && styles.divider, !m.canPay && { opacity: 0.55 }]}
                  >
                    <View style={[styles.check, on && styles.checkOn]}>{on ? <Check size={13} color="#fff" strokeWidth={3} /> : null}</View>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={styles.name} numberOfLines={1}>{m.name}{m.me ? <Text style={styles.you}> (you)</Text> : null}</Text>
                      <Text style={styles.sub} numberOfLines={1}>{m.roleName}{m.phone ? ` · ${m.phone}` : ''}</Text>
                      <View style={[styles.badge, { backgroundColor: bg }]}><Text style={[styles.badgeText, { color: fg }]}>{st.label}</Text></View>
                    </View>
                  </TouchableOpacity>
                );
              })}
            </View>
            {note ? <Text style={[styles.note, { color: TONE[note.tone][1], backgroundColor: TONE[note.tone][0] }]}>{note.text}</Text> : null}
          </>
        )}
      </ScrollView>
      {data && picked && !data.exempt && data.keyId ? (
        <View style={styles.footer}>
          <View style={{ flex: 1 }}>
            <Text style={styles.sum}>{count} {count === 1 ? 'person' : 'people'} × {rupees(price)} · {PERIOD_LABEL[period]}</Text>
            <Text style={styles.total}>{rupees(total)}</Text>
          </View>
          <TouchableOpacity style={[styles.pay, (!count || paying) && { opacity: 0.5 }]} disabled={!count || paying} onPress={pay} activeOpacity={0.85}>
            <CreditCard size={16} color="#fff" />
            <Text style={styles.payText}>{paying ? 'Opening…' : `Pay ${rupees(total)}`}</Text>
          </TouchableOpacity>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgMuted },
  header: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: spacing.md, paddingVertical: 12, backgroundColor: colors.bgCard, borderBottomWidth: 1, borderBottomColor: colors.border },
  back: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 18, fontWeight: '800', color: colors.textPrimary },
  content: { padding: spacing.lg, paddingBottom: 32 },
  lead: { fontSize: 13, lineHeight: 19, color: colors.textSecondary, marginBottom: spacing.lg },
  label: { fontSize: 13, fontWeight: '700', color: colors.textPrimary, marginBottom: 8 },
  periods: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: spacing.lg },
  period: { width: '47%', flexGrow: 1, backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.border, borderRadius: radii.card, paddingVertical: 12, paddingHorizontal: 14 },
  periodOn: { borderColor: colors.primary, borderWidth: 2, backgroundColor: colors.primaryLight, paddingVertical: 11, paddingHorizontal: 13 },
  periodName: { fontSize: 14, fontWeight: '700', color: colors.textPrimary },
  periodPrice: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
  listHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  link: { fontSize: 13, fontWeight: '700', color: colors.primary, marginBottom: 8 },
  card: { backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.border, borderRadius: radii.card, overflow: 'hidden' },
  member: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingVertical: 12, paddingHorizontal: 14 },
  divider: { borderTopWidth: 1, borderTopColor: colors.border },
  check: { width: 22, height: 22, borderRadius: 11, borderWidth: 1.5, borderColor: colors.border, alignItems: 'center', justifyContent: 'center', marginTop: 2 },
  checkOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  name: { fontSize: 14, fontWeight: '700', color: colors.textPrimary },
  you: { fontWeight: '400', color: colors.textMuted },
  sub: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
  badge: { alignSelf: 'flex-start', borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3, marginTop: 6 },
  badgeText: { fontSize: 11, fontWeight: '700' },
  note: { fontSize: 13, borderRadius: radii.card, padding: 12, marginTop: spacing.md },
  info: { flexDirection: 'row', gap: 8, alignItems: 'center', backgroundColor: colors.bgCard, borderRadius: radii.card, borderWidth: 1, borderColor: colors.border, padding: spacing.md },
  infoText: { flex: 1, fontSize: 13, color: colors.textSecondary },
  footer: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: spacing.lg, paddingVertical: 12, backgroundColor: colors.bgCard, borderTopWidth: 1, borderTopColor: colors.border },
  sum: { fontSize: 12, color: colors.textSecondary },
  total: { fontSize: 20, fontWeight: '800', color: colors.textPrimary, marginTop: 2 },
  pay: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.primary, borderRadius: radii.button, paddingVertical: 12, paddingHorizontal: 18 },
  payText: { fontSize: 14, fontWeight: '700', color: '#fff' }
});
