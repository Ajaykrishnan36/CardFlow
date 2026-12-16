import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, ScrollView, RefreshControl, Platform } from 'react-native';
import { ArrowLeft, Check, X } from 'lucide-react';
import { colors, spacing, radii } from '../../theme';
import { useCrm } from '../../context/CrmContext';
import { crmApi, errorText } from '../../services/crmApi';
import { Loading, ErrorBox, money } from './ui';
import { Pager } from '../../components/Pager';

const PAGE = 20;

/** What a request asks for: "12% discount", "₹5,000 refund". */
export function approvalValue(a, currency) {
  if (a.kind === 'discount') return `${Number(a.value) || 0}% discount`;
  const what = { refund: 'refund', credit_note: 'credit note', debit_note: 'debit note', write_off: 'write-off' }[a.kind] || a.kind.replace(/_/g, ' ');
  return `${money(a.value, currency)} ${what}`;
}

/**
 * Requests waiting for a decision (D-121) on the phone (D-193): Approve or Reject in one tap
 * for the ones this person may decide; tap the record to open it first.
 */
export function ApprovalsScreen({ onBack, onOpenRecord }) {
  const { activeCode, currency } = useCrm();
  const [list, setList] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [page, setPage] = useState(0);
  const [total, setTotal] = useState(0);
  const load = useCallback(async () => {
    try {
      const r = await crmApi.approvals(activeCode, 'pending', { limit: PAGE, offset: page * PAGE });
      setList(r.data || []);
      setTotal(r.total || 0);
      setError('');
    } catch (e) {
      setError(errorText(e));
    }
  }, [activeCode, page]);
  useEffect(() => { load(); }, [load]);
  const decide = async (a, status) => {
    setBusy(a.id);
    setMsg('');
    try {
      await crmApi.decideApproval(activeCode, a.id, status);
      setMsg(status === 'approved' ? `Approved: ${a.record}` : `Rejected: ${a.record}`);
      await load();
    } catch (e) {
      setMsg(errorText(e));
    } finally {
      setBusy('');
    }
  };
  return (
    <View style={styles.screen}>
      <View style={styles.header}>
        <TouchableOpacity onPress={onBack} style={styles.back} accessibilityLabel="Back">
          <ArrowLeft size={20} color={colors.textPrimary} />
        </TouchableOpacity>
        <Text style={styles.title}>Approvals</Text>
        {list ? <Text style={styles.count}>{total} waiting</Text> : null}
      </View>
      {error ? <ErrorBox message={error} onRetry={load} /> : !list ? <Loading /> : (
        <ScrollView contentContainerStyle={styles.content}
          refreshControl={<RefreshControl refreshing={refreshing} tintColor={colors.primary} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}>
          {msg ? <Text style={styles.msg}>{msg}</Text> : null}
          {list.length === 0 ? <Text style={styles.empty}>Nothing is waiting for a decision.</Text> : null}
          {list.map((a) => (
            <View key={a.id} style={styles.card}>
              <TouchableOpacity onPress={() => onOpenRecord(a.object, a.recordId)}>
                <Text style={styles.record} numberOfLines={1}>{a.record}</Text>
                <Text style={styles.value}>{approvalValue(a, currency)}</Text>
                <Text style={styles.meta} numberOfLines={2}>{[a.requestedBy && `by ${a.requestedBy}`, a.reason].filter(Boolean).join(' · ')}</Text>
              </TouchableOpacity>
              {a.canDecide ? (
                <View style={styles.btns}>
                  <TouchableOpacity style={styles.reject} disabled={busy === a.id} onPress={() => decide(a, 'rejected')}>
                    <X size={16} color={colors.danger} />
                    <Text style={styles.rejectText}>Reject</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.approve} disabled={busy === a.id} onPress={() => decide(a, 'approved')}>
                    <Check size={16} color="#FFFFFF" />
                    <Text style={styles.approveText}>{busy === a.id ? 'Saving…' : 'Approve'}</Text>
                  </TouchableOpacity>
                </View>
              ) : <Text style={styles.wait}>Waiting for {a.approverRole || 'an approver'}</Text>}
            </View>
          ))}
        </ScrollView>
      )}
      <Pager page={page} pageSize={PAGE} total={total} onPage={setPage} />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgMuted },
  header: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: spacing.md, paddingBottom: 10, paddingTop: Platform.OS === 'web' ? 'max(10px, var(--cz-in-top, var(--cf-safe-top, env(safe-area-inset-top, 0px))))' : 10 },
  back: { width: 40, height: 44, alignItems: 'center', justifyContent: 'center' },
  title: { flex: 1, fontSize: 20, fontWeight: '800', color: colors.textPrimary },
  count: { fontSize: 12.5, fontWeight: '700', color: colors.textSecondary },
  content: { padding: spacing.lg, paddingTop: 4, paddingBottom: 48, gap: 10 },
  msg: { fontSize: 13, color: colors.primary, fontWeight: '600', textAlign: 'center' },
  empty: { fontSize: 13.5, color: colors.textSecondary, textAlign: 'center', marginTop: spacing.xl },
  card: { backgroundColor: colors.bgCard, borderRadius: radii.card, borderWidth: 1, borderColor: colors.border, padding: spacing.md },
  record: { fontSize: 15, fontWeight: '700', color: colors.textPrimary },
  value: { fontSize: 14, fontWeight: '700', color: colors.warning, marginTop: 4 },
  meta: { fontSize: 12, color: colors.textSecondary, marginTop: 3 },
  btns: { flexDirection: 'row', gap: 10, marginTop: spacing.md },
  reject: { flex: 1, flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center', minHeight: 44, borderRadius: radii.button, borderWidth: 1.5, borderColor: colors.danger },
  rejectText: { color: colors.danger, fontWeight: '700' },
  approve: { flex: 1, flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center', minHeight: 44, borderRadius: radii.button, backgroundColor: colors.primary },
  approveText: { color: '#FFFFFF', fontWeight: '700' },
  wait: { fontSize: 12, color: colors.textMuted, marginTop: 8 }
});
