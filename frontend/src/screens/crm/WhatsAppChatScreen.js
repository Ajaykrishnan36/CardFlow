import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, ScrollView, TextInput, Modal, Linking, Platform, KeyboardAvoidingView, Image, useWindowDimensions } from 'react-native';
import { ArrowLeft, Send, Package, FileText, Check, CheckCheck, Clock, AlertTriangle, Paperclip, X, Lock, Search } from 'lucide-react';
import { IS_NATIVE, sessionToken } from '@crm/api/client';
import { AuthImage } from '../../components/AuthImage';
import { useCovers } from './ProductViews';
import { money } from './ui';
import { colors, spacing, radii } from '../../theme';
import { useCrm } from '../../context/CrmContext';
import { waApi } from '@crm/api/endpoints';
import { crmApi, errorText } from '../../services/crmApi';
import { Loading, ErrorBox } from './ui';

/** Records that have a WhatsApp chat with the business number (D-186). */
export const WA_CHAT_OBJECTS = new Set(['leads', 'contacts', 'accounts', 'opportunities', 'quotes']);

const time = (s) => new Date(s).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

function Ticks({ m }) {
  if (m.direction === 'in') return null;
  if (m.status === 'failed') return <AlertTriangle size={12} color={colors.danger} />;
  if (m.status === 'read') return <CheckCheck size={12} color="#0EA5E9" />;
  if (m.status === 'delivered') return <CheckCheck size={12} color={colors.textMuted} />;
  if (m.status === 'sent') return <Check size={12} color={colors.textMuted} />;
  return <Clock size={12} color={colors.textMuted} />;
}

/** Pick a product or a quote to send. */
function PickSheet({ title, rows, onPick, onClose }) {
  return (
    <Modal transparent animationType="slide" visible onRequestClose={onClose}>
      <View style={styles.overlay}>
        <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={onClose} />
        <View style={styles.sheet}>
          <View style={styles.sheetHead}>
            <Text style={styles.sheetTitle}>{title}</Text>
            <TouchableOpacity onPress={onClose} accessibilityLabel="Close"><X size={20} color={colors.textSecondary} /></TouchableOpacity>
          </View>
          <ScrollView style={{ maxHeight: 420 }}>
            {!rows ? <Text style={styles.muted}>Loading…</Text> : rows.length === 0 ? <Text style={styles.muted}>Nothing to send yet.</Text> : rows.map((r) => (
              <TouchableOpacity key={r.id} style={styles.pick} onPress={() => onPick(r)}>
                <Text style={styles.pickText} numberOfLines={1}>{r.code ? `${r.code} · ` : ''}{r.title}</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

/** A photo in the chat: in the browser by its address; in the app shell fetched with the device's token. */
function WaPhoto({ url, onPress }) {
  const [src, setSrc] = useState(IS_NATIVE ? '' : url);
  useEffect(() => {
    if (!IS_NATIVE) return undefined;
    let live = true;
    let made = '';
    fetch(url, { headers: { Authorization: `Bearer ${sessionToken()}`, 'X-Session-Transport': 'bearer' } })
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
      .then((b) => { made = URL.createObjectURL(b); if (live) setSrc(made); })
      .catch(() => {});
    return () => { live = false; if (made) URL.revokeObjectURL(made); };
  }, [url]);
  return (
    <TouchableOpacity onPress={onPress} activeOpacity={0.9} style={styles.photoWrap}>
      {src ? <Image source={{ uri: src }} style={styles.photo} resizeMode="cover" /> : <View style={[styles.photo, { backgroundColor: '#E2E8F0' }]} />}
    </TouchableOpacity>
  );
}

/**
 * Pick products to send (D-202): a two-column grid of photo cards with name and price; tap to
 * select up to 10, then send them together.
 */
function ProductSheet({ windowOpen, busy, onClose, onSend }) {
  const { activeCode } = useCrm();
  const { height } = useWindowDimensions();
  const [q, setQ] = useState('');
  const [rows, setRows] = useState(null);
  const [picked, setPicked] = useState([]);
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      crmApi.list(activeCode, 'catalog_items', { limit: 60, ...(q ? { q } : {}) })
        .then((r) => live && setRows((r.data || []).filter((p) => String(p.values?.status || 'active') !== 'inactive')))
        .catch(() => live && setRows([]));
    }, q ? 250 : 0);
    return () => { live = false; clearTimeout(t); };
  }, [activeCode, q]);
  const covers = useCovers('catalog_items', rows || []);
  const toggle = (id) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length >= 10 ? p : [...p, id]));
  return (
    <Modal transparent animationType="slide" visible onRequestClose={onClose}>
      <View style={styles.overlay}>
        <TouchableOpacity style={{ flex: 1, minHeight: 40 }} activeOpacity={1} onPress={onClose} />
        <View style={[styles.sheet, { maxHeight: height * 0.9, paddingBottom: 0 }]}>
          <View style={styles.sheetHead}>
            <View style={{ flex: 1, paddingRight: 8 }}>
              <Text style={styles.sheetTitle}>Send products</Text>
              <Text style={styles.sheetSub}>
                {windowOpen ? 'Each goes as its photo with name and price.' : 'Names and prices go now; the photos follow when the customer replies.'}
              </Text>
            </View>
            <TouchableOpacity onPress={onClose} accessibilityLabel="Close"><X size={20} color={colors.textSecondary} /></TouchableOpacity>
          </View>
          <View style={styles.searchBox}>
            <Search size={16} color={colors.textMuted} />
            <TextInput style={styles.searchInput} value={q} onChangeText={setQ} placeholder="Search products" placeholderTextColor={colors.textMuted} />
          </View>
          <ScrollView contentContainerStyle={styles.grid}>
            {!rows ? <Text style={styles.muted}>Loading…</Text> : rows.length === 0 ? <Text style={styles.muted}>No products{q ? ` match “${q}”` : ' yet'}.</Text> : rows.map((p) => {
              const on = picked.includes(p.id);
              const price = Number(p.values?.unitPrice || 0);
              return (
                <TouchableOpacity key={p.id} style={[styles.card, on && styles.cardOn]} activeOpacity={0.85} onPress={() => toggle(p.id)} accessibilityState={{ selected: on }}>
                  <AuthImage fileId={covers[p.id]} style={styles.cardPhoto} art={covers[p.id] === undefined ? undefined : { name: p.title, category: p.values?.category, label: false }} />
                  <View style={[styles.tick, on && styles.tickOn]}>{on ? <Check size={13} color="#FFFFFF" /> : null}</View>
                  <Text style={styles.cardName} numberOfLines={2}>{p.title}</Text>
                  <Text style={styles.cardPrice}>{price > 0 ? money(price) : 'No price'}</Text>
                  {covers[p.id] === '' ? <Text style={styles.cardNote}>No photo · goes as text</Text> : null}
                </TouchableOpacity>
              );
            })}
          </ScrollView>
          <View style={styles.sheetFoot}>
            <Text style={styles.footText}>{picked.length ? `${picked.length} selected` : 'Tap to select (up to 10)'}</Text>
            <TouchableOpacity style={[styles.sendBtn, (!picked.length || busy) && { opacity: 0.5 }]} disabled={!picked.length || busy} onPress={() => onSend(picked)}>
              <Send size={16} color="#FFFFFF" /><Text style={styles.sendBtnText}>Send{picked.length ? ` ${picked.length}` : ''}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

/**
 * WhatsApp chat with the business number on the phone (D-186, D-195): the same chat as the
 * desktop panel — messages and replies (refreshed every few seconds), send text, a product or
 * a quote, and start with an approved template when the customer hasn't written in 24 hours.
 */
export function WhatsAppChatScreen({ object, id, onBack, onOpenSettings }) {
  const { activeCode, can } = useCrm();
  const api = waApi(activeCode);
  const [chat, setChat] = useState(null);
  const [title, setTitle] = useState('');
  const [error, setError] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [picker, setPicker] = useState(null); // { kind, rows }
  const scroll = useRef(null);

  const load = useCallback(async () => {
    try {
      setChat(await api.chat(object, id));
      setError('');
    } catch (e) {
      setError(errorText(e));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeCode, object, id]);
  useEffect(() => {
    load();
    crmApi.get(activeCode, object, id).then((d) => setTitle(d.record?.title || '')).catch(() => {});
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [load, activeCode, object, id]);
  const count = chat?.messages?.length || 0;
  useEffect(() => {
    setTimeout(() => scroll.current?.scrollToEnd?.({ animated: false }), 50);
  }, [count]);

  const send = async (body) => {
    setBusy(true);
    setMsg('');
    try {
      await api.send(object, id, body);
      if (body.text) setText('');
      await load();
    } catch (e) {
      setMsg(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const openPicker = async (kind) => {
    setPicker({ kind, rows: null });
    try {
      let rows = [];
      {
        const field = { accounts: 'accountId', contacts: 'contactId', opportunities: 'opportunityId' }[object];
        const filter = field ? JSON.stringify({ op: 'and', filters: [{ field, op: 'eq', value: id }] }) : undefined;
        rows = (await crmApi.list(activeCode, 'quotes', { limit: 30, filter })).data || [];
      }
      setPicker({ kind, rows });
    } catch (e) {
      setPicker({ kind, rows: [] });
    }
  };

  const template = chat?.account?.templates?.[0];

  return (
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={styles.header}>
        <TouchableOpacity onPress={onBack} style={styles.back} accessibilityLabel="Back"><ArrowLeft size={20} color={colors.textPrimary} /></TouchableOpacity>
        <View style={styles.waIcon}><Text style={styles.waIconText}>W</Text></View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.title} numberOfLines={1}>{title || 'WhatsApp'}</Text>
          <Text style={styles.sub} numberOfLines={1}>{chat?.phone ? `${chat.phone} · business WhatsApp` : 'Business WhatsApp'}</Text>
        </View>
      </View>

      {error ? <ErrorBox message={error} onRetry={load} /> : !chat ? <Loading /> : !chat.connected && count === 0 ? (
        <View style={styles.center}>
          <Lock size={28} color={colors.primary} />
          <Text style={styles.centerTitle}>Business WhatsApp isn’t connected</Text>
          <Text style={styles.centerSub}>Connect your business number once, and chat with customers right here — quotes, products and their replies.</Text>
          <TouchableOpacity style={styles.unlock} onPress={onOpenSettings}><Text style={styles.unlockText}>Connect WhatsApp</Text></TouchableOpacity>
        </View>
      ) : !chat.phone ? (
        <View style={styles.center}><Text style={styles.centerSub}>Add a mobile number to {title || 'this record'} to chat on WhatsApp.</Text></View>
      ) : (
        <>
          <ScrollView ref={scroll} style={styles.thread} contentContainerStyle={{ padding: spacing.md, gap: 8 }}>
            {count === 0 ? <Text style={styles.muted}>No messages yet. {chat.windowOpen ? 'Say hello.' : 'Start with a template below.'}</Text> : null}
            {chat.messages.map((m) => (
              <View key={m.id} style={[styles.row, m.direction === 'out' ? styles.rowOut : styles.rowIn]}>
                <View style={[styles.bubble, m.direction === 'out' ? styles.out : styles.in]}>
                  {m.hasMedia && m.kind === 'image' ? (
                    <WaPhoto url={api.mediaUrl(m.id)} onPress={() => Linking.openURL(api.mediaUrl(m.id))} />
                  ) : m.hasMedia ? (
                    <TouchableOpacity onPress={() => Linking.openURL(api.mediaUrl(m.id))} style={styles.media}>
                      {m.kind === 'document' ? <FileText size={14} color="#0369A1" /> : <Paperclip size={14} color="#0369A1" />}
                      <Text style={styles.mediaText} numberOfLines={1}>{m.mediaName || m.kind}</Text>
                    </TouchableOpacity>
                  ) : null}
                  {m.body ? <Text style={styles.body}>{m.body}</Text> : null}
                  {m.status === 'failed' ? <Text style={styles.failed}>{m.errorText || 'Not delivered'}</Text> : null}
                  <View style={styles.meta}>
                    <Text style={styles.metaText}>{m.by && m.direction === 'out' ? `${m.by} · ` : ''}{time(m.at)}</Text>
                    <Ticks m={m} />
                  </View>
                </View>
              </View>
            ))}
          </ScrollView>
          {chat.notOnWhatsApp ? <Text style={styles.warn}>This number doesn’t seem to be on WhatsApp.</Text> : null}
          {msg ? <Text style={styles.warn}>{msg}</Text> : null}
          {!chat.connected ? (
            <TouchableOpacity style={styles.notice} onPress={onOpenSettings}><Text style={styles.noticeText}>Connect WhatsApp to send messages.</Text></TouchableOpacity>
          ) : (
            <View style={styles.composer}>
              <Text style={styles.hint}>
                {chat.windowOpen
                  ? `The customer wrote recently, so you can chat freely${chat.windowEndsAt ? ` until ${time(chat.windowEndsAt)}` : ''}.`
                  : chat.account?.messageTemplate === 'APPROVED'
                    ? 'The customer hasn’t written in 24 hours, so this goes through your approved template.'
                    : 'Meta is still approving your message template. Until then, start with a template.'}
              </Text>
              <View style={styles.quick}>
                {can('catalog_items', 'read') ? (
                  <TouchableOpacity style={styles.chip} onPress={() => setPicker({ kind: 'product' })}><Package size={14} color={colors.primary} /><Text style={styles.chipText}>Products</Text></TouchableOpacity>
                ) : null}
                {object === 'quotes' ? (
                  <TouchableOpacity style={styles.chip} onPress={() => send({ quoteId: id })} disabled={busy}><FileText size={14} color={colors.primary} /><Text style={styles.chipText}>Send this quote</Text></TouchableOpacity>
                ) : can('quotes', 'read') ? (
                  <TouchableOpacity style={styles.chip} onPress={() => openPicker('quote')}><FileText size={14} color={colors.primary} /><Text style={styles.chipText}>Quote</Text></TouchableOpacity>
                ) : null}
                {!chat.windowOpen && template && !template.params ? (
                  <TouchableOpacity style={styles.chip} disabled={busy} onPress={() => send({ template: template.name, language: template.language, params: [] })}>
                    <Send size={14} color={colors.primary} /><Text style={styles.chipText}>Start: {template.name.replace(/_/g, ' ')}</Text>
                  </TouchableOpacity>
                ) : null}
              </View>
              <View style={styles.inputRow}>
                <TextInput style={styles.input} value={text} onChangeText={setText} placeholder="Type a message" placeholderTextColor={colors.textMuted} multiline />
                <TouchableOpacity style={[styles.send, (!text.trim() || busy) && { opacity: 0.5 }]} disabled={!text.trim() || busy} onPress={() => send({ text })} accessibilityLabel="Send">
                  <Send size={18} color="#FFFFFF" />
                </TouchableOpacity>
              </View>
            </View>
          )}
        </>
      )}
      {picker?.kind === 'product' ? (
        <ProductSheet windowOpen={Boolean(chat?.windowOpen)} busy={busy} onClose={() => setPicker(null)}
          onSend={(ids) => { setPicker(null); send(ids.length === 1 ? { productId: ids[0] } : { productIds: ids }); }} />
      ) : picker ? (
        <PickSheet title="Send a quote" rows={picker.rows} onClose={() => setPicker(null)}
          onPick={(r) => { setPicker(null); send({ quoteId: r.id }); }} />
      ) : null}
    </KeyboardAvoidingView>
  );
}

/** Ask which WhatsApp to use: the business number (chat inside the CRM) or the person's own app. */
export function WhatsAppChoice({ visible, canBusiness, onBusiness, onPersonal, onClose }) {
  return (
    <Modal transparent animationType="slide" visible={visible} onRequestClose={onClose}>
      <View style={styles.overlay}>
        <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={onClose} />
        <View style={[styles.sheet, { padding: spacing.lg }]}>
          <Text style={styles.sheetTitle}>Send on WhatsApp</Text>
          <Text style={styles.choiceSub}>Which WhatsApp should this go from?</Text>
          {canBusiness ? (
            <TouchableOpacity style={[styles.choice, styles.choiceMain]} onPress={onBusiness}>
              <Text style={styles.choiceTitleOn}>Business WhatsApp</Text>
              <Text style={styles.choiceTextOn}>From the business number, inside the CRM: send quotes and products, and everyone on the team sees the replies.</Text>
            </TouchableOpacity>
          ) : null}
          <TouchableOpacity style={styles.choice} onPress={onPersonal}>
            <Text style={styles.choiceTitle}>My WhatsApp</Text>
            <Text style={styles.choiceText}>Opens the WhatsApp app on this phone with your own number. The chat isn’t saved in the CRM.</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.cancel} onPress={onClose}><Text style={styles.cancelText}>Cancel</Text></TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#EFEAE2' },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: spacing.md, paddingBottom: 10, backgroundColor: colors.bgCard, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border, paddingTop: Platform.OS === 'web' ? 'max(10px, var(--cz-in-top, var(--cf-safe-top, env(safe-area-inset-top, 0px))))' : 10 },
  back: { width: 36, height: 40, alignItems: 'center', justifyContent: 'center' },
  waIcon: { width: 36, height: 36, borderRadius: 18, backgroundColor: '#25D366', alignItems: 'center', justifyContent: 'center' },
  waIconText: { color: '#FFFFFF', fontWeight: '900' },
  title: { fontSize: 16, fontWeight: '800', color: colors.textPrimary },
  sub: { fontSize: 12, color: colors.textSecondary, marginTop: 1 },
  thread: { flex: 1 },
  row: { flexDirection: 'row' },
  rowOut: { justifyContent: 'flex-end' },
  rowIn: { justifyContent: 'flex-start' },
  bubble: { maxWidth: '82%', borderRadius: 12, paddingHorizontal: 10, paddingVertical: 7 },
  out: { backgroundColor: '#D9FDD3' },
  in: { backgroundColor: '#FFFFFF' },
  body: { fontSize: 14, color: '#0F172A' },
  media: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 },
  mediaText: { fontSize: 13, color: '#0369A1', textDecorationLine: 'underline', flexShrink: 1 },
  failed: { fontSize: 11, color: colors.danger, marginTop: 3 },
  meta: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 4, marginTop: 3 },
  metaText: { fontSize: 10, color: '#64748B' },
  warn: { fontSize: 12.5, color: colors.danger, backgroundColor: colors.dangerLight, paddingHorizontal: spacing.md, paddingVertical: 8 },
  notice: { backgroundColor: colors.bgCard, padding: spacing.md },
  noticeText: { color: colors.primary, fontWeight: '700', textAlign: 'center' },
  composer: { backgroundColor: colors.bgCard, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, padding: spacing.sm, paddingBottom: Platform.OS === 'web' ? 'max(8px, var(--cz-in-bottom, var(--cf-safe-bottom, env(safe-area-inset-bottom, 0px))))' : 8 },
  hint: { fontSize: 11.5, color: colors.textSecondary, paddingHorizontal: 4, marginBottom: 6 },
  quick: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 8 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 12, height: 34, borderRadius: 17, backgroundColor: colors.primaryLight },
  chipText: { fontSize: 12.5, fontWeight: '700', color: colors.primary },
  inputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  input: { flex: 1, minHeight: 44, maxHeight: 120, borderWidth: 1, borderColor: colors.border, borderRadius: 22, paddingHorizontal: 14, paddingVertical: 11, fontSize: 14.5, color: colors.textPrimary, backgroundColor: colors.bgMuted, outlineStyle: 'none' },
  send: { width: 44, height: 44, borderRadius: 22, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl, gap: 10, backgroundColor: colors.bgMuted },
  centerTitle: { fontSize: 16, fontWeight: '800', color: colors.textPrimary, textAlign: 'center' },
  centerSub: { fontSize: 13.5, color: colors.textSecondary, textAlign: 'center' },
  unlock: { marginTop: 6, backgroundColor: colors.primary, borderRadius: radii.button, paddingHorizontal: 20, minHeight: 44, justifyContent: 'center' },
  unlockText: { color: '#FFFFFF', fontWeight: '800' },
  muted: { fontSize: 13, color: colors.textSecondary, textAlign: 'center', padding: spacing.lg },
  overlay: { flex: 1, backgroundColor: 'rgba(15,23,42,0.55)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: colors.bgCard, borderTopLeftRadius: radii.modal, borderTopRightRadius: radii.modal, paddingBottom: spacing.xl },
  sheetHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: spacing.lg, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  sheetTitle: { fontSize: 17, fontWeight: '800', color: colors.textPrimary },
  pick: { paddingVertical: 14, paddingHorizontal: spacing.lg, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  pickText: { fontSize: 14, color: colors.textPrimary },
  choiceSub: { fontSize: 13, color: colors.textSecondary, marginTop: 4, marginBottom: spacing.md },
  choice: { borderWidth: 1.5, borderColor: colors.border, borderRadius: radii.card, padding: spacing.md, marginBottom: 10 },
  choiceMain: { borderColor: colors.primary, backgroundColor: colors.primaryLight },
  choiceTitle: { fontSize: 15, fontWeight: '800', color: colors.textPrimary },
  choiceTitleOn: { fontSize: 15, fontWeight: '800', color: colors.primary },
  choiceText: { fontSize: 12.5, color: colors.textSecondary, marginTop: 3 },
  choiceTextOn: { fontSize: 12.5, color: colors.textPrimary, marginTop: 3 },
  cancel: { alignItems: 'center', minHeight: 44, justifyContent: 'center' },
  cancelText: { fontSize: 14, fontWeight: '700', color: colors.textSecondary },
  photoWrap: { marginHorizontal: -4, marginTop: -1, marginBottom: 5, borderRadius: 9, overflow: 'hidden' },
  photo: { width: 230, maxWidth: '100%', height: 172 },
  sheetSub: { fontSize: 12.5, color: colors.textSecondary, marginTop: 2 },
  searchBox: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: spacing.md, marginTop: spacing.sm, paddingHorizontal: 12, height: 42, borderRadius: 21, backgroundColor: colors.bgMuted },
  searchInput: { flex: 1, fontSize: 14, color: colors.textPrimary, outlineStyle: 'none' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', padding: spacing.sm, gap: 10, justifyContent: 'space-between' },
  card: { width: '48%', borderRadius: 14, borderWidth: 1.5, borderColor: colors.border, backgroundColor: colors.bgCard, overflow: 'hidden', paddingBottom: 8 },
  cardOn: { borderColor: colors.primary, backgroundColor: colors.primaryLight },
  cardPhoto: { width: '100%', aspectRatio: 4 / 3 },
  tick: { position: 'absolute', top: 8, right: 8, width: 24, height: 24, borderRadius: 12, borderWidth: 2, borderColor: '#FFFFFF', backgroundColor: 'rgba(0,0,0,0.25)', alignItems: 'center', justifyContent: 'center' },
  tickOn: { backgroundColor: colors.primary },
  cardName: { fontSize: 13, fontWeight: '700', color: colors.textPrimary, paddingHorizontal: 8, marginTop: 6, minHeight: 34 },
  cardPrice: { fontSize: 14, fontWeight: '800', color: colors.textPrimary, paddingHorizontal: 8, marginTop: 2 },
  cardNote: { fontSize: 10.5, color: colors.textMuted, paddingHorizontal: 8, marginTop: 2 },
  sheetFoot: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: spacing.md, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, paddingBottom: Platform.OS === 'web' ? 'max(12px, var(--cz-in-bottom, var(--cf-safe-bottom, env(safe-area-inset-bottom, 0px))))' : 12 },
  footText: { fontSize: 13, color: colors.textSecondary },
  sendBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: colors.primary, borderRadius: 22, paddingHorizontal: 18, height: 44 },
  sendBtnText: { color: '#FFFFFF', fontWeight: '800', fontSize: 14 }
});
