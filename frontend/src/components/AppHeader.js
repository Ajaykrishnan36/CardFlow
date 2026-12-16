import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Modal, ScrollView, Platform } from 'react-native';
import { Search, Mic, Bell, X, CheckCheck } from 'lucide-react';
import { colors, radii, spacing } from '../theme';
import { useCrm } from '../context/CrmContext';
import { crmApi } from '../services/crmApi';
import { voiceSupported } from '../utils/voice';
import { notifyCrmNotifications } from '../utils/pushNotifications';

// What the search box says, in the business's words (D-193).
const HINTS = {
  automotive: 'Search name, phone, bike…',
  legal: 'Search client, phone, matter…',
  healthcare: 'Search patient, phone…',
  insurance: 'Search name, phone, policy…',
  real_estate: 'Search name, phone, unit…',
  education: 'Search student, phone, course…',
  beauty: 'Search client, phone, service…',
  furniture: 'Search name, phone, product…'
};

export function initials(name) {
  const parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] || '?') + (parts[1]?.[0] || parts[0]?.[1] || '')).toUpperCase();
}

function when(iso) {
  const d = new Date(iso);
  const diff = (Date.now() - d.getTime()) / 1000;
  if (diff < 3600) return `${Math.max(1, Math.floor(diff / 60))} min ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} h ago`;
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

/** The bell's list: newest first, tap one to open what it is about. */
function NotificationsSheet({ visible, onClose, onOpenLink, onChanged }) {
  const { activeCode } = useCrm();
  const [data, setData] = useState(null);
  useEffect(() => {
    if (!visible || !activeCode) return undefined;
    let live = true;
    setData(null);
    crmApi.notifications(activeCode, {}).then((r) => live && setData(r)).catch(() => live && setData({ data: [], unread: 0 }));
    return () => { live = false; };
  }, [visible, activeCode]);
  const readAll = async () => {
    try {
      const r = await crmApi.readNotifications(activeCode, { all: true });
      setData(r);
      onChanged?.();
    } catch (e) {
      // the list stays as it was
    }
  };
  return (
    <Modal transparent animationType="slide" visible={visible} onRequestClose={onClose}>
      <View style={styles.overlay}>
        <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={onClose} />
        <View style={styles.sheet}>
          <View style={styles.sheetHead}>
            <Text style={styles.sheetTitle}>Notifications</Text>
            {data?.unread ? (
              <TouchableOpacity onPress={readAll} style={styles.readAll}>
                <CheckCheck size={16} color={colors.primary} />
                <Text style={styles.readAllText}>Mark all read</Text>
              </TouchableOpacity>
            ) : null}
            <TouchableOpacity onPress={onClose} accessibilityLabel="Close">
              <X size={20} color={colors.textSecondary} />
            </TouchableOpacity>
          </View>
          <ScrollView style={{ maxHeight: 460 }}>
            {!data ? <Text style={styles.muted}>Loading…</Text> : null}
            {data && data.data?.length === 0 ? <Text style={styles.muted}>Nothing new. You’re all caught up.</Text> : null}
            {(data?.data || []).map((n) => (
              <TouchableOpacity
                key={n.id}
                style={[styles.note, !n.readAt && styles.noteUnread]}
                onPress={async () => {
                  if (!n.readAt) crmApi.readNotifications(activeCode, { ids: [n.id] }).then(onChanged).catch(() => {});
                  if (n.link) {
                    onClose();
                    onOpenLink(n.link);
                  }
                }}
              >
                {!n.readAt ? <View style={styles.dot} /> : <View style={styles.dotSpace} />}
                <View style={{ flex: 1 }}>
                  <Text style={styles.noteTitle}>{n.title}</Text>
                  {n.body ? <Text style={styles.noteBody} numberOfLines={2}>{n.body}</Text> : null}
                  <Text style={styles.noteMeta}>{[n.actor, when(n.createdAt)].filter(Boolean).join(' · ')}</Text>
                </View>
              </TouchableOpacity>
            ))}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

/**
 * The header on every main phone screen (D-193): business avatar (opens the side drawer),
 * one search box (opens Search; the mic searches by voice) and the bell with its count.
 */
export function AppHeader({ industry, onOpenDrawer, onOpenSearch, onOpenLink }) {
  const { active, activeCode } = useCrm();
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const refresh = useCallback(() => {
    if (!activeCode) return;
    crmApi
      .notifications(activeCode, { unread: '1' })
      .then((r) => {
        setUnread(r.unread || 0);
        // New ones also show on the phone (native app only, D-204).
        notifyCrmNotifications(activeCode, r.data || []);
      })
      .catch(() => {});
  }, [activeCode]);
  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 60000);
    return () => clearInterval(t);
  }, [refresh]);
  const mic = voiceSupported();
  return (
    <View style={styles.bar}>
      <TouchableOpacity style={styles.avatar} onPress={onOpenDrawer} accessibilityLabel="Open menu">
        <Text style={styles.avatarText}>{initials(active?.name)}</Text>
      </TouchableOpacity>
      <TouchableOpacity style={styles.search} activeOpacity={0.85} onPress={() => onOpenSearch()} accessibilityLabel="Search">
        <Search size={16} color={colors.textMuted} />
        <Text style={styles.searchText} numberOfLines={1}>{HINTS[industry] || 'Search name, phone, product…'}</Text>
        {mic ? (
          <TouchableOpacity onPress={() => onOpenSearch({ voice: true })} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }} style={styles.mic} accessibilityLabel="Search by voice">
            <Mic size={16} color={colors.primary} />
          </TouchableOpacity>
        ) : null}
      </TouchableOpacity>
      <TouchableOpacity style={styles.bell} onPress={() => setOpen(true)} accessibilityLabel={`Notifications${unread ? `, ${unread} unread` : ''}`}>
        <Bell size={18} color={colors.textPrimary} />
        {unread ? (
          <View style={styles.badge}>
            <Text style={styles.badgeText}>{unread > 99 ? '99+' : unread}</Text>
          </View>
        ) : null}
      </TouchableOpacity>
      <NotificationsSheet visible={open} onClose={() => setOpen(false)} onOpenLink={onOpenLink} onChanged={refresh} />
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: spacing.lg, paddingBottom: 10, backgroundColor: colors.bgMuted,
    paddingTop: Platform.OS === 'web' ? 'max(10px, var(--cz-in-top, var(--cf-safe-top, env(safe-area-inset-top, 0px))))' : 10
  },
  avatar: { width: 44, height: 44, borderRadius: 14, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: '#FFFFFF', fontWeight: '800', fontSize: 14 },
  search: { flex: 1, height: 44, flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.bgCard, borderRadius: 22, borderWidth: 1, borderColor: colors.border, paddingLeft: 14, paddingRight: 6 },
  searchText: { flex: 1, fontSize: 13.5, color: colors.textMuted },
  mic: { width: 32, height: 32, borderRadius: 16, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' },
  bell: { width: 44, height: 44, borderRadius: 14, backgroundColor: colors.bgCard, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  badge: { position: 'absolute', top: 4, right: 4, minWidth: 17, height: 17, borderRadius: 9, backgroundColor: colors.danger, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 3 },
  badgeText: { color: '#FFFFFF', fontSize: 9.5, fontWeight: '800' },
  overlay: { flex: 1, backgroundColor: 'rgba(15,23,42,0.55)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: colors.bgCard, borderTopLeftRadius: radii.modal, borderTopRightRadius: radii.modal, paddingBottom: spacing.xl },
  sheetHead: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: spacing.lg, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  sheetTitle: { flex: 1, fontSize: 16, fontWeight: '700', color: colors.textPrimary },
  readAll: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  readAllText: { fontSize: 12, fontWeight: '700', color: colors.primary },
  muted: { fontSize: 13, color: colors.textSecondary, padding: spacing.lg, textAlign: 'center' },
  note: { flexDirection: 'row', gap: 10, paddingVertical: 12, paddingHorizontal: spacing.lg, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  noteUnread: { backgroundColor: colors.primaryLight },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.primary, marginTop: 6 },
  dotSpace: { width: 8 },
  noteTitle: { fontSize: 14, fontWeight: '700', color: colors.textPrimary },
  noteBody: { fontSize: 13, color: colors.textSecondary, marginTop: 2 },
  noteMeta: { fontSize: 11, color: colors.textMuted, marginTop: 3 }
});
