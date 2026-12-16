import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, ScrollView, TouchableOpacity, StyleSheet, TextInput, Modal, Linking, RefreshControl, Switch } from 'react-native';
import { ArrowLeft, Phone, Mail, MessageCircle, Pencil, Trash2, CheckSquare, Calendar, StickyNote, ArrowRightLeft, X, Check, ChevronDown, Plus, FileClock } from 'lucide-react';
import { colors, spacing, radii, shadows } from '../../theme';
import { Button } from '../../components/Button';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { useCrm } from '../../context/CrmContext';
import { crmApi, errorText, newIdempotencyKey } from '../../services/crmApi';
import { Row, Panel, SectionTitle, Loading, ErrorBox, StatusPill, iconFor, money, humanize, guessTone } from './ui';
import { EnterprisePanels } from './EnterprisePanels';
import { MOBILE_V2 } from '../../navigation/flags';
import { PHOTO_LISTS, ProductTop, ProductPrices, ProductStock, PriceBookPrices } from './ProductViews';
import { WA_CHAT_OBJECTS, WhatsAppChoice } from './WhatsAppChatScreen';
import { RecordFilesPanel } from './RecordFilesPanel';
import { DateInput, LookupSheet } from './RecordFormScreen';

const RELATED_OBJECTS = new Set(['leads', 'contacts', 'accounts']);
const LINK_FIELD = { leads: 'leadId', contacts: 'contactId', accounts: 'accountId', opportunities: 'opportunityId', cases: 'caseId' };

function stripHtml(s) {
  return String(s || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').trim();
}

function isFileList(v) {
  return Array.isArray(v) && v.length > 0 && v.every((x) => x && typeof x === 'object' && (x.downloadUrl || x.contentType || x.previewUrl));
}

function display(f, record, currency) {
  const v = record.values?.[f.key];
  if (f.type === 'lookup') return record.lookups?.[f.key]?.label || '';
  if (f.type === 'relations') return (record.links?.[f.key] || []).map((l) => l.label).join(', ');
  if (v === null || v === undefined || v === '') return '';
  // Files and photos show as pictures (gallery, Files panel), never as their links.
  if (f.type === 'files' || f.type === 'file' || isFileList(v)) return '';
  switch (f.type) {
    case 'currency': return money(v, currency);
    case 'percent': return `${v}%`;
    case 'boolean': return v ? 'Yes' : 'No';
    case 'date': return new Date(v).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
    case 'datetime': return new Date(v).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
    case 'select': return f.options?.find((o) => o.value === v)?.label || humanize(v);
    case 'multiselect': return (Array.isArray(v) ? v : []).map((x) => f.options?.find((o) => o.value === x)?.label || x).join(', ');
    case 'richtext': return stripHtml(v);
    default: return typeof v === 'object' ? JSON.stringify(v) : String(v);
  }
}

function when(iso) {
  const d = new Date(iso);
  const diff = (Date.now() - d.getTime()) / 1000;
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)} min ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} h ago`;
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

function closeIn30() {
  const d = new Date(Date.now() + 30 * 86400000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

let lineSeq = 0;
const newLine = () => ({ key: `l${++lineSeq}`, item: null, quantity: '1' });

/** Convert a lead (same choices as the desktop dialog): who is buying — a person, a business
 * or a business we know — and what they want to buy (products priced from the price book). */
function ConvertSheet({ visible, record, onClose, onConverted }) {
  const { activeCode, context, can, currency } = useCrm();
  const v = record?.values || {};
  const org = String(v.organization || '').trim();
  const fullName = [v.firstName, v.lastName].map((x) => String(x || '').trim()).filter(Boolean).join(' ') || record?.title || '';
  const firstName = String(v.firstName || '').trim() || fullName.split(' ')[0];
  const canDeal = can('opportunities', 'create');
  const [mode, setMode] = useState(org ? 'new' : 'none');
  const [accountName, setAccountName] = useState(org || fullName);
  const [existing, setExisting] = useState(null);
  const [withDeal, setWithDeal] = useState(canDeal);
  const [items, setItems] = useState(() => [newLine()]);
  const [closeDate, setCloseDate] = useState(closeIn30);
  const [picker, setPicker] = useState(null); // 'account' | line key
  const [price, setPrice] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fieldErr, setFieldErr] = useState({});
  const idem = useRef(newIdempotencyKey());
  const notQualified = context?.setup?.requireQualified && v.status !== 'qualified';

  const picked = items.filter((x) => x.item);
  const priceKey = picked.map((x) => `${x.item.id}:${Number(x.quantity) || 1}`).join(',');
  // Prices come from the price book, never typed in: preview what the opportunity will hold.
  useEffect(() => {
    if (!withDeal || !picked.length) {
      setPrice(null);
      return undefined;
    }
    let live = true;
    const t = setTimeout(() => {
      crmApi.pricePreview(activeCode, { lines: picked.map((x) => ({ itemId: x.item.id, quantity: Number(x.quantity) || 1 })) })
        .then((r) => live && setPrice(r))
        .catch(() => live && setPrice(null));
    }, 250);
    return () => { live = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeCode, withDeal, priceKey]);

  const setItem = (key, p) => setItems((list) => list.map((x) => (x.key === key ? { ...x, ...p } : x)));
  const cur = price?.currency || currency;

  const submit = async () => {
    const fe = {};
    if (mode === 'new' && accountName.trim().length < 2) fe.accountName = 'Enter the business name.';
    if (mode === 'existing' && !existing) fe.account = 'Choose the account.';
    if (withDeal && canDeal && !picked.length) fe.items = 'Pick the product they want to buy.';
    setFieldErr(fe);
    if (Object.keys(fe).length) return;
    setBusy(true);
    setError('');
    try {
      const body = {
        account: mode === 'new' ? { mode: 'new', name: accountName.trim(), kind: 'business' } : mode === 'existing' ? { mode: 'existing', accountId: existing.id } : { mode: 'none' },
        createContact: true
      };
      if (canDeal) {
        body.opportunity = {
          create: withDeal,
          closeDate: closeDate || undefined,
          items: picked.map((x) => ({ itemId: x.item.id, quantity: Number(x.quantity) || 1 }))
        };
      }
      const res = await crmApi.convertLead(activeCode, record.id, body, idem.current);
      onConverted(res);
    } catch (e) {
      const errs = e?.fieldErrors || e?.body?.fieldErrors;
      if (errs && typeof errs === 'object') {
        setFieldErr({
          accountName: errs.accountName || errs['account.name'],
          account: errs.accountId || errs['account.accountId'] || errs.account,
          items: errs['opportunity.items.lines'] || errs['opportunity.items'],
          closeDate: errs['opportunity.closeDate']
        });
      }
      setError(e?.code === 'already_converted' ? 'This lead was already converted.' : errorText(e));
      setBusy(false);
    }
  };

  return (
    <Modal transparent animationType="slide" visible={visible} onRequestClose={onClose}>
      <View style={styles.overlay}>
        <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={onClose} />
        <View style={[styles.sheet, { maxHeight: '92%' }]}>
          <View style={styles.sheetHeader}>
            <View style={{ flex: 1 }}>
              <Text style={styles.sheetTitle}>Convert lead</Text>
              <Text style={styles.sheetSub} numberOfLines={2}>{record?.title}{record?.code ? ` (${record.code})` : ''} becomes your customer. The lead is kept, marked Converted.</Text>
            </View>
            <TouchableOpacity onPress={onClose} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <X size={20} color={colors.textSecondary} />
            </TouchableOpacity>
          </View>
          <ScrollView contentContainerStyle={{ padding: spacing.lg }} keyboardShouldPersistTaps="handled">
            {error ? <Text style={styles.alert}>{error}</Text> : null}
            {notQualified ? <Text style={styles.warn}>Mark the lead Qualified before converting it.</Text> : null}

            <Text style={styles.groupTitle}>Who is buying?</Text>
            <ChoiceCard on={mode === 'none'} onPress={() => setMode('none')} label="A person" note={`${fullName} becomes a contact. Most people buying for themselves.`} />
            <ChoiceCard on={mode === 'new'} onPress={() => setMode('new')} label="A business" note="A fleet or company buying.">
              <View>
                <TextInput style={[styles.input, { marginTop: 8 }]} value={accountName} onChangeText={setAccountName} placeholder="Business name" placeholderTextColor={colors.textMuted} />
                {fieldErr.accountName ? <Text style={styles.fieldError}>{fieldErr.accountName}</Text> : null}
                <Text style={styles.choiceNote}>An account, with {firstName} as its contact.</Text>
              </View>
            </ChoiceCard>
            <ChoiceCard on={mode === 'existing'} onPress={() => setMode('existing')} label="A business we know" note={`Add ${firstName} to an account you already have.`}>
              <View>
                <TouchableOpacity style={[styles.input, styles.pickBtn, { marginTop: 8 }]} onPress={() => setPicker('account')}>
                  <Text style={[styles.pickText, !existing && { color: colors.textMuted }]} numberOfLines={1}>{existing ? existing.label : 'Choose an account'}</Text>
                  <ChevronDown size={16} color={colors.textMuted} />
                </TouchableOpacity>
                {fieldErr.account ? <Text style={styles.fieldError}>{fieldErr.account}</Text> : null}
              </View>
            </ChoiceCard>

            {canDeal ? (
              <>
                <Text style={[styles.groupTitle, { marginTop: spacing.lg }]}>What do they want to buy?</Text>
                <View style={styles.switchRow}>
                  <View style={{ flex: 1, paddingRight: 12 }}>
                    <Text style={styles.switchLabel}>Start an opportunity with these products</Text>
                    <Text style={styles.choiceNote}>Prices come from your price book. You can add more products at each follow-up, then make the quote from it.</Text>
                  </View>
                  <Switch value={withDeal} onValueChange={setWithDeal} trackColor={{ true: colors.primary, false: colors.borderDark }} />
                </View>
                {withDeal ? (
                  <View>
                    {items.map((x, i) => {
                      const line = price?.lines?.find((l) => l.itemId === x.item?.id);
                      return (
                        <View key={x.key} style={styles.lineRow}>
                          <View style={{ flex: 1 }}>
                            {i === 0 ? <Text style={styles.smallLabel}>Product</Text> : null}
                            <TouchableOpacity style={[styles.input, styles.pickBtn]} onPress={() => setPicker(x.key)}>
                              <Text style={[styles.pickText, !x.item && { color: colors.textMuted }]} numberOfLines={1}>{x.item ? x.item.label : 'Pick a product'}</Text>
                              <ChevronDown size={16} color={colors.textMuted} />
                            </TouchableOpacity>
                            {line ? <Text style={styles.lineTotal}>{money(line.total, cur)}</Text> : null}
                          </View>
                          <View style={{ width: 64 }}>
                            {i === 0 ? <Text style={styles.smallLabel}>Qty</Text> : null}
                            <TextInput style={[styles.input, { textAlign: 'center' }]} value={x.quantity} onChangeText={(q) => setItem(x.key, { quantity: q.replace(/[^\d]/g, '') })} keyboardType="number-pad" />
                          </View>
                          {items.length > 1 ? (
                            <TouchableOpacity style={[styles.lineRemove, i === 0 && { marginTop: 20 }]} onPress={() => setItems((list) => list.filter((y) => y.key !== x.key))} accessibilityLabel="Remove product">
                              <X size={16} color={colors.textSecondary} />
                            </TouchableOpacity>
                          ) : null}
                        </View>
                      );
                    })}
                    {fieldErr.items ? <Text style={styles.fieldError}>{fieldErr.items}</Text> : null}
                    <TouchableOpacity style={styles.addLine} onPress={() => setItems((list) => [...list, newLine()])}>
                      <Plus size={16} color={colors.primary} />
                      <Text style={styles.addLineText}>Add another product</Text>
                    </TouchableOpacity>
                    {price && picked.length ? (
                      <View style={styles.totals}>
                        {price.priceBook ? <TotalRow label="Price book" value={price.priceBook} /> : null}
                        <TotalRow label="Before tax" value={money(price.subtotal - price.discount, cur)} />
                        <TotalRow label="GST" value={money(price.tax, cur)} />
                        <TotalRow label="Opportunity amount" value={money(price.total, cur)} strong />
                      </View>
                    ) : null}
                    <Text style={[styles.smallLabel, { marginTop: spacing.md }]}>Expected close date</Text>
                    <DateInput type="date" value={closeDate} onChange={setCloseDate} />
                    {fieldErr.closeDate ? <Text style={styles.fieldError}>{fieldErr.closeDate}</Text> : null}
                    <Text style={[styles.choiceNote, { marginTop: 8 }]}>No quote or invoice is made now. The quote comes from the opportunity; the invoice only once it is paid.</Text>
                  </View>
                ) : null}
              </>
            ) : null}

            <Button title={busy ? 'Converting…' : 'Convert'} onPress={submit} loading={busy} disabled={busy || notQualified} style={{ marginTop: spacing.lg }} />
          </ScrollView>
        </View>
      </View>
      {picker ? (
        <LookupSheet
          visible
          noNone
          title={picker === 'account' ? 'Choose an account' : 'Pick a product'}
          target={picker === 'account' ? 'accounts' : 'catalog_items'}
          onClose={() => setPicker(null)}
          onPick={(r) => {
            if (r) {
              if (picker === 'account') setExisting(r);
              else setItem(picker, { item: r });
            }
            setPicker(null);
          }}
        />
      ) : null}
    </Modal>
  );
}

function ChoiceCard({ on, onPress, label, note, children }) {
  return (
    <TouchableOpacity activeOpacity={0.8} onPress={onPress} style={[styles.choice, on && styles.choiceOn]}>
      <View style={styles.choiceHead}>
        <View style={[styles.radio, on && styles.radioOn]}>{on ? <View style={styles.radioDot} /> : null}</View>
        <Text style={styles.choiceLabel}>{label}</Text>
      </View>
      {on && children ? children : <Text style={styles.choiceNote}>{note}</Text>}
    </TouchableOpacity>
  );
}

function TotalRow({ label, value, strong }) {
  return (
    <View style={styles.totalRow}>
      <Text style={[styles.totalLabel, strong && styles.totalStrong]}>{label}</Text>
      <Text style={[styles.totalValue, strong && styles.totalStrong]}>{value}</Text>
    </View>
  );
}

/** One record: details by page layout, quick actions, related lists, timeline and notes. */
/** A sold vehicle waiting for its RC (D-205): when it was expected, and the box to enter the number. */
function RcPanel({ code, object, record, onSaved }) {
  const [reg, setReg] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const v = record?.values || {};
  const due = typeof v.rcDueDate === 'string' ? v.rcDueDate.slice(0, 10) : '';
  if (object !== 'assets' || !due || (v.registrationNumber || '').trim()) return null;
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const late = due < today;
  const shown = new Date(`${due}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  const save = async () => {
    const value = reg.trim().toUpperCase();
    if (value.length < 4) {
      setErr('Enter the registration number from the RC.');
      return;
    }
    setBusy(true);
    setErr('');
    try {
      await crmApi.update(code, object, record.id, { registrationNumber: value }, record.version);
      onSaved('RC number saved — the follow-up is closed.');
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const tone = late ? colors.danger : colors.warning;
  return (
    <View style={[rc.box, { borderColor: tone }]}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <FileClock size={18} color={tone} />
        <Text style={[rc.title, { color: tone }]}>{late ? 'RC is late' : 'RC pending'}</Text>
      </View>
      <Text style={rc.sub}>Expected by {shown}. Enter the registration number when the RC comes.</Text>
      <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
        <TextInput value={reg} onChangeText={(t) => setReg(t.toUpperCase())} placeholder="TN 37 AB 1234" placeholderTextColor={colors.textMuted} autoCapitalize="characters" style={rc.input} />
        <TouchableOpacity onPress={save} disabled={busy} style={rc.btn}>
          <Text style={rc.btnText}>{busy ? 'Saving…' : 'Save RC'}</Text>
        </TouchableOpacity>
      </View>
      {err ? <Text style={rc.err}>{err}</Text> : null}
    </View>
  );
}

const rc = StyleSheet.create({
  box: { marginTop: spacing.md, padding: spacing.md, borderRadius: radii.md, borderWidth: 1, backgroundColor: colors.bgCard },
  title: { fontSize: 15, fontWeight: '700' },
  sub: { marginTop: 4, fontSize: 13, color: colors.textSecondary },
  input: { flex: 1, minWidth: 0, height: 42, borderRadius: radii.md, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 12, fontSize: 15, color: colors.textPrimary, backgroundColor: colors.bgMuted },
  btn: { height: 42, paddingHorizontal: 16, borderRadius: radii.md, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  btnText: { color: '#fff', fontWeight: '700', fontSize: 14 },
  err: { marginTop: 6, fontSize: 13, color: colors.danger, fontWeight: '600' }
});

export function RecordDetailScreen({ object, id, onBack, onEdit, onOpenRecord, onCreateRelated, onOpenCard, onDeleted, onOpenList, onOpenWhatsApp }) {
  const { activeCode, can, has, currency } = useCrm();
  const [meta, setMeta] = useState(null);
  const [detail, setDetail] = useState(null);
  const [timeline, setTimeline] = useState([]);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [note, setNote] = useState('');
  const [noteBusy, setNoteBusy] = useState(false);
  const [toast, setToast] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [statusOpen, setStatusOpen] = useState(false);
  const [converting, setConverting] = useState(false);
  const [waChoice, setWaChoice] = useState(false);
  // A product's page (D-193): photos, price and Overview · Specs · Prices · Stock.
  const product = MOBILE_V2 && PHOTO_LISTS.has(object);
  const [ptab, setPtab] = useState('overview');

  const load = useCallback(async () => {
    try {
      const [m, d] = await Promise.all([crmApi.meta(activeCode, object), crmApi.get(activeCode, object, id)]);
      setMeta(m);
      setDetail(d);
      setError('');
      crmApi.timeline(activeCode, object, id).then(setTimeline).catch(() => setTimeline([]));
    } catch (e) {
      setError(e.status === 404 ? 'This record no longer exists, or you can’t open it.' : e.message || 'Could not open the record.');
    }
  }, [activeCode, object, id]);

  useEffect(() => {
    setDetail(null);
    load();
  }, [load]);

  const flash = (msg) => {
    setToast(msg);
    setTimeout(() => setToast(''), 2600);
  };

  const record = detail?.record;
  const byKey = useMemo(() => Object.fromEntries((meta?.fields || []).map((f) => [f.key, f])), [meta]);
  const statusField = meta?.statusField;
  const statusValue = statusField ? record?.values?.[statusField] : null;
  const statusDef = meta?.statuses?.find((s) => s.value === statusValue);
  const phone = record?.values?.mobile || record?.values?.phone;
  const email = record?.values?.email;
  const converted = object === 'leads' && statusValue === 'converted';

  const setStatus = async (value) => {
    setStatusOpen(false);
    if (value === statusValue) return;
    try {
      await crmApi.update(activeCode, object, id, { [statusField]: value }, record.version);
      flash('Status updated');
      load();
    } catch (e) {
      flash(errorText(e));
    }
  };

  const addNote = async (kind) => {
    const text = note.trim();
    if (!text || noteBusy) return;
    setNoteBusy(true);
    try {
      await crmApi.addNote(activeCode, object, id, text, kind);
      setNote('');
      flash(kind === 'call' ? 'Call logged' : 'Note added');
      crmApi.timeline(activeCode, object, id).then(setTimeline).catch(() => {});
    } catch (e) {
      flash(errorText(e));
    } finally {
      setNoteBusy(false);
    }
  };

  const remove = async () => {
    setConfirmDelete(false);
    try {
      await crmApi.remove(activeCode, object, id);
      onDeleted?.();
    } catch (e) {
      flash(errorText(e));
    }
  };

  const relatedPrefill = () => {
    const key = LINK_FIELD[object];
    return key ? { values: { [key]: id }, lookups: { [key]: record.title } } : { values: {}, lookups: {} };
  };

  if (error) {
    return (
      <View style={styles.screen}>
        <View style={styles.header}>
          <TouchableOpacity onPress={onBack} style={styles.back}>
            <ArrowLeft size={20} color={colors.textPrimary} />
          </TouchableOpacity>
        </View>
        <ErrorBox message={error} onRetry={load} />
      </View>
    );
  }
  if (!record || !meta) {
    return (
      <View style={styles.screen}>
        <View style={styles.header}>
          <TouchableOpacity onPress={onBack} style={styles.back}>
            <ArrowLeft size={20} color={colors.textPrimary} />
          </TouchableOpacity>
        </View>
        <Loading />
      </View>
    );
  }

  const canEdit = can(object, 'update');
  const sections = (meta.layout?.sections || [])
    .map((s) => ({ title: s.title, id: s.id, rows: s.fields.map((k) => byKey[k]).filter(Boolean).map((f) => ({ f, text: display(f, record, currency) })).filter((r) => r.text) }))
    .filter((s) => s.rows.length);
  // An invoice's payments have their own panel (with the balance and "Record payment").
  const lists = (detail.related || []).filter((l) => l.object !== 'activities' && l.rows?.length && !(object === 'invoices' && l.object === 'payments') && !(l.object === 'line_items' && ['quotes', 'sales_orders', 'invoices', 'work_orders', 'contracts', 'opportunities', 'credit_notes'].includes(object)));

  return (
    <View style={styles.screen}>
      <View style={styles.header}>
        <TouchableOpacity onPress={onBack} style={styles.back} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
          <ArrowLeft size={20} color={colors.textPrimary} />
        </TouchableOpacity>
        <Text style={styles.headerLabel}>{meta.labelSingular} · {record.code}</Text>
        {canEdit ? (
          <TouchableOpacity onPress={() => onEdit(object, id)} style={styles.headerBtn} accessibilityLabel="Edit">
            <Pencil size={18} color={colors.primary} />
          </TouchableOpacity>
        ) : null}
        {can(object, 'delete') ? (
          <TouchableOpacity onPress={() => setConfirmDelete(true)} style={styles.headerBtn} accessibilityLabel="Delete">
            <Trash2 size={18} color={colors.danger} />
          </TouchableOpacity>
        ) : null}
      </View>

      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            tintColor={colors.primary}
            onRefresh={async () => {
              setRefreshing(true);
              await load();
              setRefreshing(false);
            }}
          />
        }
      >
        <Text style={styles.title}>{record.title || 'Untitled'}</Text>
        {statusField && statusValue ? (
          <TouchableOpacity style={styles.statusRow} onPress={() => canEdit && !converted && setStatusOpen(true)} activeOpacity={canEdit && !converted ? 0.7 : 1}>
            <StatusPill label={statusDef?.label || humanize(statusValue)} tone={statusDef?.tone || guessTone(statusValue)} />
            {canEdit && !converted ? <ChevronDown size={14} color={colors.textMuted} /> : null}
          </TouchableOpacity>
        ) : null}

        <RcPanel code={activeCode} object={object} record={record} onSaved={(m) => { flash(m); load(); }} />
        {object === 'price_books' ? <PriceBookPrices priceBookId={record.id} onOpenItem={(itemId) => onOpenRecord?.('catalog_items', itemId)} /> : null}

        {product ? (
          <View style={{ marginTop: spacing.md }}>
            <ProductTop object={object} record={record} tab={ptab} onTab={setPtab} onCreateRelated={onCreateRelated} />
            {ptab === 'prices' ? <ProductPrices itemId={record.id} /> : null}
            {ptab === 'stock' ? <ProductStock itemId={record.id} onOpenList={(o) => onOpenList?.(o)} /> : null}
          </View>
        ) : null}

        {product && ptab !== 'overview' && ptab !== 'specs' ? null : (
        <View style={styles.actions}>
          {phone ? (
            <>
              <TouchableOpacity style={styles.action} onPress={() => Linking.openURL(`tel:${String(phone).replace(/[^\d+]/g, '')}`)}>
                <Phone size={18} color={colors.primary} />
                <Text style={styles.actionText}>Call</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.action} onPress={() => setWaChoice(true)}>
                <MessageCircle size={18} color={colors.success} />
                <Text style={styles.actionText}>WhatsApp</Text>
              </TouchableOpacity>
            </>
          ) : null}
          {email ? (
            <TouchableOpacity style={styles.action} onPress={() => Linking.openURL(`mailto:${email}`)}>
              <Mail size={18} color={colors.info} />
              <Text style={styles.actionText}>Email</Text>
            </TouchableOpacity>
          ) : null}
          {LINK_FIELD[object] && can('tasks', 'create') ? (
            <TouchableOpacity style={styles.action} onPress={() => onCreateRelated('tasks', relatedPrefill())}>
              <CheckSquare size={18} color={colors.primary} />
              <Text style={styles.actionText}>Task</Text>
            </TouchableOpacity>
          ) : null}
          {RELATED_OBJECTS.has(object) && can('events', 'create') ? (
            <TouchableOpacity style={styles.action} onPress={() => onCreateRelated('events', relatedPrefill())}>
              <Calendar size={18} color={colors.primary} />
              <Text style={styles.actionText}>Meeting</Text>
            </TouchableOpacity>
          ) : null}
          {object === 'leads' && !converted && can('leads', 'convert') ? (
            <TouchableOpacity style={[styles.action, styles.actionPrimary]} onPress={() => setConverting(true)}>
              <ArrowRightLeft size={18} color="#FFFFFF" />
              <Text style={[styles.actionText, { color: '#FFFFFF' }]}>Convert</Text>
            </TouchableOpacity>
          ) : null}
        </View>

        )}

        {detail.conversion ? (
          <Panel style={{ marginTop: spacing.md }}>
            {detail.conversion.account ? <Row icon={iconFor('accounts')} title={detail.conversion.account.label} subtitle="Converted account" onPress={() => onOpenRecord('accounts', detail.conversion.account.id)} /> : null}
            {detail.conversion.contact ? <Row icon={iconFor('contacts')} title={detail.conversion.contact.label} subtitle="Converted contact" onPress={() => onOpenRecord('contacts', detail.conversion.contact.id)} /> : null}
          </Panel>
        ) : null}

        {(product ? (ptab === 'overview' ? sections.slice(0, 1) : ptab === 'specs' ? sections.slice(1) : []) : sections).map((s) => (
          <View key={s.id}>
            <SectionTitle>{s.title}</SectionTitle>
            <Panel style={{ paddingHorizontal: spacing.md }}>
              {s.rows.map(({ f, text }) => {
                const link = f.type === 'lookup' && record.lookups?.[f.key] && f.lookup !== 'users' && f.lookup !== 'products' && f.lookup !== 'workspaces';
                return (
                  <TouchableOpacity
                    key={f.key}
                    style={styles.fieldRow}
                    disabled={!link}
                    onPress={() => onOpenRecord(f.lookup, record.lookups[f.key].id)}
                  >
                    <Text style={styles.fieldLabel}>{f.label}</Text>
                    <Text style={[styles.fieldValue, link && { color: colors.primary }]}>{text}</Text>
                  </TouchableOpacity>
                );
              })}
            </Panel>
          </View>
        ))}

        <EnterprisePanels object={object} record={record} onChanged={load} onOpenRecord={onOpenRecord} />

        {lists.map((l) => (
          <View key={l.key}>
            <SectionTitle>{l.label}</SectionTitle>
            <Panel>
              {l.rows.slice(0, 8).map((r) => {
                const openable = l.object === 'cards' || (has(l.object) && !['workspaces', 'users', 'tickets'].includes(l.object) && !String(l.object).startsWith('app-'));
                return (
                  <Row
                    key={r.id}
                    icon={iconFor(l.object)}
                    title={r.title}
                    subtitle={r.subtitle || r.code}
                    status={r.status}
                    onPress={openable ? () => (l.object === 'cards' ? onOpenCard?.(r.id) : onOpenRecord(l.object, r.id)) : undefined}
                  />
                );
              })}
            </Panel>
          </View>
        ))}

        {!product || ptab === 'overview' ? (
          <RecordFilesPanel object={object} id={record.id} canEdit={canEdit} skipPhotoField={product ? 'photos' : undefined} cropPhotos={!!product} />
        ) : null}

        <SectionTitle>Notes & activity</SectionTitle>
        {canEdit ? (
          <Panel style={{ padding: spacing.md }}>
            <TextInput style={styles.noteInput} multiline placeholder="Write a note or what was said on a call…" placeholderTextColor={colors.textMuted} value={note} onChangeText={setNote} />
            <View style={styles.noteActions}>
              <Button title="Log call" variant="outline" size="sm" icon={Phone} onPress={() => addNote('call')} disabled={!note.trim() || noteBusy} />
              <Button title="Add note" size="sm" icon={StickyNote} onPress={() => addNote('note')} disabled={!note.trim() || noteBusy} loading={noteBusy} />
            </View>
          </Panel>
        ) : null}
        <Panel style={{ marginTop: spacing.sm }}>
          {timeline.length === 0 ? <Text style={styles.timelineEmpty}>No activity yet.</Text> : null}
          {timeline.map((t) => (
            <View key={t.id} style={styles.timelineRow}>
              <View style={styles.dot} />
              <View style={{ flex: 1 }}>
                <Text style={styles.timelineTitle}>{t.title}</Text>
                {t.body ? <Text style={styles.timelineBody}>{stripHtml(t.body)}</Text> : null}
                {t.detail?.changes?.length ? (
                  <Text style={styles.timelineBody} numberOfLines={3}>{t.detail.changes.map((c) => c.label).join(', ')}</Text>
                ) : null}
                <Text style={styles.timelineMeta}>{[t.actor?.label, when(t.at)].filter(Boolean).join(' · ')}</Text>
              </View>
            </View>
          ))}
        </Panel>
      </ScrollView>

      {toast ? (
        <View style={[styles.toast, shadows.md]}>
          <Text style={styles.toastText}>{toast}</Text>
        </View>
      ) : null}

      <ConfirmDialog
        visible={confirmDelete}
        title={`Delete this ${meta.labelSingular.toLowerCase()}?`}
        message="It moves to the recycle bin. An administrator can restore it from the web CRM."
        confirmLabel="Delete"
        onCancel={() => setConfirmDelete(false)}
        onConfirm={remove}
      />

      <Modal transparent animationType="slide" visible={statusOpen} onRequestClose={() => setStatusOpen(false)}>
        <View style={styles.overlay}>
          <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={() => setStatusOpen(false)} />
          <View style={styles.sheet}>
            <View style={styles.sheetHeader}>
              <Text style={styles.sheetTitle}>Change status</Text>
              <TouchableOpacity onPress={() => setStatusOpen(false)}>
                <X size={20} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>
            <ScrollView style={{ maxHeight: 400 }}>
              {(meta.statuses || []).filter((s) => !(object === 'leads' && s.value === 'converted')).map((s) => (
                <TouchableOpacity key={s.value} style={styles.option} onPress={() => setStatus(s.value)}>
                  <Text style={[styles.optionText, s.value === statusValue && { color: colors.primary, fontWeight: '700' }]}>{s.label}</Text>
                  {s.value === statusValue ? <Check size={16} color={colors.primary} /> : null}
                </TouchableOpacity>
              ))}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Business WhatsApp (chat inside the CRM) or the person's own app (D-195). */}
      <WhatsAppChoice
        visible={waChoice}
        canBusiness={WA_CHAT_OBJECTS.has(object) && Boolean(onOpenWhatsApp)}
        onClose={() => setWaChoice(false)}
        onBusiness={() => {
          setWaChoice(false);
          onOpenWhatsApp(object, id);
        }}
        onPersonal={() => {
          setWaChoice(false);
          const d = String(phone || '').replace(/\D/g, '');
          Linking.openURL(`https://wa.me/${d.length === 10 ? `91${d}` : d}`);
        }}
      />

      {converting ? (
        <ConvertSheet
          visible
          record={record}
          onClose={() => setConverting(false)}
          onConverted={(res) => {
            setConverting(false);
            flash('Lead converted');
            if (res?.contactId) onOpenRecord('contacts', res.contactId);
            else load();
          }}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgMuted },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: spacing.lg, paddingVertical: spacing.md, backgroundColor: colors.bgCard, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  back: { width: 32, height: 32, justifyContent: 'center' },
  headerLabel: { flex: 1, fontSize: 13, fontWeight: '600', color: colors.textSecondary },
  headerBtn: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bgMuted },
  content: { padding: spacing.lg, paddingBottom: 48 },
  title: { fontSize: 22, fontWeight: '800', color: colors.textPrimary },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 8, alignSelf: 'flex-start' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: spacing.lg },
  action: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 9, borderRadius: radii.button, backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.border },
  actionPrimary: { backgroundColor: colors.primary, borderColor: colors.primary },
  actionText: { fontSize: 13, fontWeight: '700', color: colors.textPrimary },
  fieldRow: { paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  fieldLabel: { fontSize: 11, fontWeight: '600', color: colors.textMuted, textTransform: 'uppercase', letterSpacing: 0.4 },
  fieldValue: { fontSize: 14, color: colors.textPrimary, marginTop: 3 },
  noteInput: { minHeight: 64, fontSize: 14, color: colors.textPrimary, textAlignVertical: 'top', outlineStyle: 'none' },
  noteActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8, marginTop: 8 },
  timelineEmpty: { fontSize: 13, color: colors.textSecondary, padding: spacing.lg, textAlign: 'center' },
  timelineRow: { flexDirection: 'row', gap: 10, paddingVertical: 10, paddingHorizontal: spacing.md, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.primary, marginTop: 6 },
  timelineTitle: { fontSize: 13, fontWeight: '700', color: colors.textPrimary },
  timelineBody: { fontSize: 13, color: colors.textSecondary, marginTop: 2 },
  timelineMeta: { fontSize: 11, color: colors.textMuted, marginTop: 3 },
  toast: { position: 'absolute', left: spacing.lg, right: spacing.lg, bottom: spacing.xl, backgroundColor: colors.bgDark, borderRadius: radii.md, padding: 12 },
  toastText: { color: '#FFFFFF', fontSize: 13, fontWeight: '600', textAlign: 'center' },
  overlay: { flex: 1, backgroundColor: 'rgba(15,23,42,0.55)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: colors.bgCard, borderTopLeftRadius: radii.modal, borderTopRightRadius: radii.modal, paddingBottom: spacing.xl, maxHeight: '85%' },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: spacing.lg, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  sheetTitle: { fontSize: 16, fontWeight: '700', color: colors.textPrimary },
  sheetNote: { fontSize: 13, color: colors.textSecondary, marginBottom: spacing.md },
  alert: { backgroundColor: colors.dangerLight, color: colors.danger, padding: 10, borderRadius: radii.sm, marginBottom: spacing.md, fontSize: 13 },
  switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 10 },
  switchLabel: { fontSize: 14, fontWeight: '600', color: colors.textPrimary },
  input: { borderWidth: 1, borderColor: colors.border, borderRadius: radii.input, paddingHorizontal: 12, paddingVertical: 11, fontSize: 14, color: colors.textPrimary, backgroundColor: colors.bgCard, outlineStyle: 'none' },
  option: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 13, paddingHorizontal: spacing.lg, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  optionText: { fontSize: 14, color: colors.textPrimary, flex: 1 },
  sheetSub: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
  warn: { backgroundColor: colors.warningLight, color: colors.warning, padding: 10, borderRadius: radii.sm, marginBottom: spacing.md, fontSize: 13 },
  groupTitle: { fontSize: 13, fontWeight: '700', color: colors.textPrimary, marginBottom: 8 },
  choice: { borderWidth: 1, borderColor: colors.border, borderRadius: radii.md, padding: 12, marginBottom: 8, backgroundColor: colors.bgCard },
  choiceOn: { borderColor: colors.primary, backgroundColor: colors.primaryLight },
  choiceHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  radio: { width: 18, height: 18, borderRadius: 9, borderWidth: 2, borderColor: colors.borderDark, alignItems: 'center', justifyContent: 'center' },
  radioOn: { borderColor: colors.primary },
  radioDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.primary },
  choiceLabel: { fontSize: 14, fontWeight: '600', color: colors.textPrimary },
  choiceNote: { fontSize: 12, color: colors.textSecondary, marginTop: 4, lineHeight: 17 },
  fieldError: { fontSize: 12, color: colors.danger, marginTop: 4 },
  pickBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  pickText: { flex: 1, fontSize: 14, color: colors.textPrimary },
  smallLabel: { fontSize: 12, fontWeight: '600', color: colors.textSecondary, marginBottom: 4 },
  lineRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, marginTop: 8 },
  lineTotal: { fontSize: 12, color: colors.textSecondary, marginTop: 4 },
  lineRemove: { width: 36, height: 44, alignItems: 'center', justifyContent: 'center' },
  addLine: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', marginTop: 10, paddingVertical: 8, paddingHorizontal: 12, borderRadius: radii.button, borderWidth: 1, borderColor: colors.border },
  addLineText: { fontSize: 13, fontWeight: '600', color: colors.primary },
  totals: { marginTop: spacing.md, borderWidth: 1, borderColor: colors.border, borderRadius: radii.md, padding: 10, backgroundColor: colors.bgMuted },
  totalRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 2 },
  totalLabel: { fontSize: 13, color: colors.textSecondary },
  totalValue: { fontSize: 13, color: colors.textSecondary },
  totalStrong: { fontWeight: '700', color: colors.textPrimary }
});
