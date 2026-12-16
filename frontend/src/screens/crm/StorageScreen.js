import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, ScrollView, TouchableOpacity, StyleSheet, Platform } from 'react-native';
import { ArrowLeft, Check, CreditCard, HardDrive } from 'lucide-react';
import { colors, spacing, radii } from '../../theme';
import { useCrm } from '../../context/CrmContext';
import { billingApi } from '@crm/api/endpoints';
import { PaymentCancelled, payWithRazorpay, rupees } from '@crm/lib/razorpay';
import { Loading, ErrorBox } from './ui';

// Storage on the phone (D-198): the same space, plans and Razorpay payment as desktop
// Settings → Storage — what is used, the plan and its end date, and renewing or upgrading.

const MB = 1 << 20;
const KIND = {
  photos: ['Photos', '#0EA5E9'],
  pdfs: ['PDFs', '#F43F5E'],
  videos: ['Videos & audio', '#8B5CF6'],
  documents: ['Other documents', '#F59E0B']
};

export function bytes(n) {
  if (n >= 1 << 30) {
    const v = n / (1 << 30);
    return `${Number.isInteger(v) ? v : v.toFixed(1)} GB`;
  }
  if (n >= MB) return `${(n / MB).toFixed(n >= 10 * MB ? 0 : 1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}
const fmt = (iso) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
const daysLeft = (iso) => Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 86400000));

export function StorageScreen({ onBack }) {
  const { activeCode } = useCrm();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [plan, setPlan] = useState('');
  const [paying, setPaying] = useState(false);
  const [note, setNote] = useState(null);

  const load = useCallback(async () => {
    setError('');
    try {
      const d = await billingApi(activeCode).storage();
      setData(d);
      const fits = d.plans.filter((p) => p.available && p.mb * MB >= d.storage.usedBytes);
      const cur = d.storage.current;
      setPlan((p) => p || (cur && fits.some((x) => x.key === cur.plan) ? cur.plan : fits.find((x) => x.mb * MB > d.storage.limitBytes)?.key || fits[0]?.key || ''));
    } catch (e) {
      setError(e?.message || 'Couldn’t load storage.');
    }
  }, [activeCode]);

  useEffect(() => {
    load();
  }, [load]);

  const s = data?.storage;
  const plans = (data?.plans || []).filter((p) => p.available);
  const chosen = plans.find((p) => p.key === plan);
  const current = s?.current;
  const renewing = !!current && !!chosen && chosen.mb <= current.mb;
  const pct = s && !s.unlimited && s.limitBytes ? Math.min(100, (s.usedBytes / s.limitBytes) * 100) : 0;
  const tone = pct >= 95 ? colors.danger : pct >= 80 ? colors.warning : colors.textPrimary;
  const ready = data && data.canBuy && data.paymentsReady;

  const pay = async () => {
    setPaying(true);
    setNote(null);
    try {
      const order = await billingApi(activeCode).storageOrder({ plan });
      const res = await payWithRazorpay(order);
      await billingApi(activeCode).verify(res);
      setNote({ ok: true, text: renewing ? `${chosen.label} plan renewed — the next year starts ${fmt(current.endsAt)}.` : `${chosen.label} plan is active for one year.` });
      await load();
    } catch (e) {
      if (!(e instanceof PaymentCancelled)) setNote({ ok: false, text: e?.message || 'The payment did not go through.' });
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
        <Text style={styles.title}>Storage</Text>
      </View>
      <ScrollView contentContainerStyle={styles.content}>
        {error ? (
          <ErrorBox message={error} onRetry={load} />
        ) : !data ? (
          <Loading text="Loading storage…" />
        ) : (
          <>
            <View style={styles.card}>
              <View style={styles.row}>
                <View style={styles.icon}><HardDrive size={18} color={colors.primary} /></View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.used, { color: tone }]}>
                    {bytes(s.usedBytes)} <Text style={styles.of}>of {s.unlimited ? 'unlimited' : bytes(s.limitBytes)}</Text>
                  </Text>
                  <Text style={styles.sub}>{s.files} files · {s.unlimited ? 'no limit' : current ? `${current.label} plan` : `free ${bytes(s.freeBytes)}`}</Text>
                </View>
                {!s.unlimited ? <Text style={[styles.pct, { color: tone }]}>{Math.round(pct)}%</Text> : null}
              </View>
              {!s.unlimited ? (
                <View style={styles.bar}>
                  {s.byKind.map((k) => (
                    <View key={k.kind} style={{ width: `${Math.min(100, (k.bytes / s.limitBytes) * 100)}%`, backgroundColor: (KIND[k.kind] || KIND.documents)[1] }} />
                  ))}
                </View>
              ) : null}
              {s.byKind.map((k) => (
                <View key={k.kind} style={styles.kind}>
                  <View style={[styles.dot, { backgroundColor: (KIND[k.kind] || KIND.documents)[1] }]} />
                  <Text style={styles.kindName}>{(KIND[k.kind] || KIND.documents)[0]}</Text>
                  <Text style={styles.kindSize}>{bytes(k.bytes)} · {k.files}</Text>
                </View>
              ))}
              {pct >= 80 && !s.unlimited ? (
                <Text style={[styles.warn, { color: tone }]}>{pct >= 100 ? 'Storage is full — new uploads stop until you add space or delete files.' : 'Storage is almost full.'}</Text>
              ) : null}
            </View>

            {current ? (
              <View style={[styles.notice, daysLeft(current.endsAt) <= 30 && { backgroundColor: colors.warningLight }]}>
                <Text style={styles.noticeText}>
                  Your team already has the {current.label} plan{current.boughtBy ? `, bought by ${current.boughtBy} on ${fmt(current.boughtAt)}` : ''}. Everyone in the business shares this space — no one else needs to buy it.{'\n'}
                  Runs until {fmt(current.endsAt)} · {daysLeft(current.endsAt)} days left.
                  {s.packs.some((p) => p.state === 'upcoming') ? ' Already renewed for next year.' : ' When it ends your files stay, but uploads stop above the free space until you renew.'}
                </Text>
              </View>
            ) : null}

            {!s.unlimited ? (
              <>
                <Text style={styles.label}>{current ? 'Renew or upgrade · 1 year' : 'Get more storage · 1 year'}</Text>
                {plans.map((p) => {
                  const on = p.key === plan;
                  const small = p.mb * MB < s.usedBytes;
                  return (
                    <TouchableOpacity key={p.key} disabled={small} activeOpacity={0.85} onPress={() => setPlan(p.key)} style={[styles.plan, on && styles.planOn, small && { opacity: 0.5 }]}>
                      <View style={[styles.radio, on && styles.radioOn]}>{on ? <Check size={12} color="#fff" strokeWidth={3} /> : null}</View>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.planName}>{p.label}</Text>
                        <Text style={styles.sub}>{small ? 'Smaller than what you keep now' : current?.plan === p.key ? 'Your plan — renew' : 'per year'}</Text>
                      </View>
                      <Text style={styles.planPrice}>{rupees(p.price)}</Text>
                    </TouchableOpacity>
                  );
                })}
                <Text style={styles.hint}>Storage is for the whole team: whoever buys it, everyone in the business gets the space.</Text>
                {!data.canBuy ? null : !data.paymentsReady ? <Text style={styles.hint}>Online payment isn’t switched on yet. Contact support to add storage.</Text> : null}
              </>
            ) : null}

            {s.packs.length ? (
              <>
                <Text style={styles.label}>History</Text>
                <View style={styles.card}>
                  {s.packs.map((p) => (
                    <View key={p.id} style={styles.kind}>
                      <Text style={styles.kindName}>{p.label} · {fmt(p.startsAt)} – {fmt(p.endsAt)}{p.boughtBy ? `\nBought by ${p.boughtBy}` : ''}</Text>
                      <Text style={[styles.kindSize, p.state === 'active' && { color: colors.success }]}>{p.state === 'active' ? 'Active' : p.state === 'upcoming' ? 'Next' : 'Ended'}</Text>
                    </View>
                  ))}
                </View>
              </>
            ) : null}
            {note ? <Text style={[styles.note, { color: note.ok ? colors.success : colors.danger, backgroundColor: note.ok ? colors.successLight : colors.dangerLight }]}>{note.text}</Text> : null}
          </>
        )}
      </ScrollView>
      {data && !data.storage.unlimited && chosen ? (
        <View style={styles.footer}>
          <View style={{ flex: 1 }}>
            <Text style={styles.sub}>{chosen.label} · {renewing ? `from ${fmt(current.endsAt)}` : 'from today'}</Text>
            <Text style={styles.total}>{rupees(chosen.price)}</Text>
          </View>
          <TouchableOpacity style={[styles.pay, (!ready || paying) && { opacity: 0.5 }]} disabled={!ready || paying} onPress={pay} activeOpacity={0.85}>
            <CreditCard size={16} color="#fff" />
            <Text style={styles.payText}>{paying ? 'Opening…' : `Pay ${rupees(chosen.price)}`}</Text>
          </TouchableOpacity>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgMuted },
  header: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: spacing.md, paddingBottom: 10, paddingTop: Platform.OS === 'web' ? 'max(10px, var(--cz-in-top, var(--cf-safe-top, env(safe-area-inset-top, 0px))))' : 10 },
  back: { width: 40, height: 44, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 20, fontWeight: '800', color: colors.textPrimary },
  content: { padding: spacing.lg, paddingTop: 4, paddingBottom: 32 },
  card: { backgroundColor: colors.bgCard, borderRadius: radii.card, borderWidth: 1, borderColor: colors.border, padding: spacing.md },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  icon: { width: 36, height: 36, borderRadius: 10, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' },
  used: { fontSize: 18, fontWeight: '800' },
  of: { fontSize: 14, fontWeight: '400', color: colors.textSecondary },
  pct: { fontSize: 13, fontWeight: '700' },
  sub: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
  bar: { flexDirection: 'row', height: 10, borderRadius: 5, overflow: 'hidden', backgroundColor: colors.bgMuted, marginVertical: spacing.md },
  kind: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6 },
  dot: { width: 9, height: 9, borderRadius: 5 },
  kindName: { flex: 1, fontSize: 13, color: colors.textPrimary },
  kindSize: { fontSize: 12.5, fontWeight: '600', color: colors.textSecondary },
  warn: { fontSize: 12, fontWeight: '600', marginTop: 6 },
  notice: { marginTop: spacing.md, borderRadius: radii.card, padding: 12, backgroundColor: colors.primaryLight },
  noticeText: { fontSize: 12.5, lineHeight: 18, color: colors.textPrimary },
  label: { fontSize: 13, fontWeight: '700', color: colors.textPrimary, marginTop: spacing.lg, marginBottom: 8 },
  plan: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.border, borderRadius: radii.card, paddingVertical: 12, paddingHorizontal: 14, marginBottom: 8 },
  planOn: { borderColor: colors.primary, borderWidth: 2, backgroundColor: colors.primaryLight, paddingVertical: 11, paddingHorizontal: 13 },
  radio: { width: 20, height: 20, borderRadius: 10, borderWidth: 1.5, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  radioOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  planName: { fontSize: 15, fontWeight: '800', color: colors.textPrimary },
  planPrice: { fontSize: 15, fontWeight: '800', color: colors.textPrimary },
  hint: { fontSize: 12.5, color: colors.textSecondary, marginTop: 4 },
  note: { fontSize: 13, borderRadius: radii.card, padding: 12, marginTop: spacing.md },
  footer: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: spacing.lg, paddingVertical: 12, backgroundColor: colors.bgCard, borderTopWidth: 1, borderTopColor: colors.border },
  total: { fontSize: 20, fontWeight: '800', color: colors.textPrimary, marginTop: 2 },
  pay: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.primary, borderRadius: radii.button, paddingVertical: 12, paddingHorizontal: 18 },
  payText: { fontSize: 14, fontWeight: '700', color: '#fff' }
});
