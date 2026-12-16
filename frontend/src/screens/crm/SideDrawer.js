import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, ScrollView, TextInput, Modal, Animated, Easing, Platform } from 'react-native';
import { ChevronRight, ChevronsUpDown, Search, Settings, CalendarClock, LifeBuoy, LogOut, Star, X, Monitor } from 'lucide-react';
import { colors, spacing, radii } from '../../theme';
import { useCrm } from '../../context/CrmContext';
import { crmApi } from '../../services/crmApi';
import { drawerGroups } from '../../navigation/mobile-config';
import { initials } from '../../components/AppHeader';
import { iconFor } from './ui';

/** Days until a date (today = 0); null without a date. */
export function daysLeft(iso) {
  if (!iso) return null;
  return Math.ceil((new Date(iso).getTime() - Date.now()) / 86400000);
}

/** The signed-in person's own paid-until date in the open business, when billing is on. */
export function usePlan() {
  const { activeCode, context } = useCrm();
  const [plan, setPlan] = useState(null);
  const enforced = Boolean(context?.billing?.enforced);
  useEffect(() => {
    let live = true;
    setPlan(null);
    if (!activeCode || !enforced) return undefined;
    crmApi.billing(activeCode).then((r) => {
      if (!live) return;
      const me = (r.members || []).find((m) => m.me);
      setPlan({ paidUntil: me?.paidUntil, people: (r.members || []).length, exempt: r.exempt, canPayOthers: (r.members || []).some((m) => m.canPay && !m.me) });
    }).catch(() => {});
    return () => { live = false; };
  }, [activeCode, enforced]);
  return enforced ? plan : null;
}

/**
 * The side drawer (D-193): switch business, find a module, favourites, then every other list
 * this person may open, grouped; Settings, plan renewal, help and sign out at the bottom.
 * Setup screens stay on the desktop (see navigation/mobile-config.js).
 */
export function SideDrawer({ visible, tabs, onClose, onOpenPath, onOpenRecordPath, onOpenSwitcher, onOpenSettings, onOpenBilling, onOpenHelp, onSignOut }) {
  const { active, activeCode, navigation } = useCrm();
  const [q, setQ] = useState('');
  const [favs, setFavs] = useState([]);
  const slide = useMemo(() => new Animated.Value(0), []);
  const plan = usePlan();

  useEffect(() => {
    if (!visible) return undefined;
    setQ('');
    Animated.timing(slide, { toValue: 1, duration: 200, easing: Easing.out(Easing.cubic), useNativeDriver: Platform.OS !== 'web' }).start();
    let live = true;
    if (activeCode) crmApi.favorites(activeCode).then((f) => live && setFavs(f)).catch(() => live && setFavs([]));
    return () => { live = false; };
  }, [visible, activeCode, slide]);

  const close = () => {
    Animated.timing(slide, { toValue: 0, duration: 160, easing: Easing.in(Easing.cubic), useNativeDriver: Platform.OS !== 'web' }).start(() => onClose());
  };
  // The handlers close the drawer themselves (so Back history stays right), then go.
  const go = (fn) => {
    slide.setValue(0);
    fn();
  };

  const groups = useMemo(() => drawerGroups(navigation, tabs), [navigation, tabs]);
  const term = q.trim().toLowerCase();
  const shown = term
    ? [{ name: 'Matches', items: (navigation || []).filter((n) => n.key !== 'home' && n.group !== 'Account' && String(n.label).toLowerCase().includes(term)) }]
    : groups;
  const left = daysLeft(plan?.paidUntil);
  const translateX = slide.interpolate({ inputRange: [0, 1], outputRange: [-330, 0] });

  return (
    <Modal transparent visible={visible} animationType="none" onRequestClose={close}>
      <View style={styles.wrap}>
        <Animated.View style={[styles.panel, { transform: [{ translateX }] }]}>
          <View style={styles.top}>
            <TouchableOpacity style={styles.biz} onPress={() => go(onOpenSwitcher)} accessibilityLabel="Switch business">
              <View style={styles.bizAvatar}><Text style={styles.bizAvatarText}>{initials(active?.name)}</Text></View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.bizName} numberOfLines={1}>{active?.name || 'Your business'}</Text>
                <Text style={styles.bizRole} numberOfLines={1}>{active?.roleName || 'Member'} · switch business</Text>
              </View>
              <ChevronsUpDown size={16} color={colors.textMuted} />
            </TouchableOpacity>
            <TouchableOpacity onPress={close} style={styles.close} accessibilityLabel="Close menu">
              <X size={18} color={colors.textSecondary} />
            </TouchableOpacity>
          </View>
          <View style={styles.find}>
            <Search size={15} color={colors.textMuted} />
            <TextInput style={styles.findInput} value={q} onChangeText={setQ} placeholder="Find a module…" placeholderTextColor={colors.textMuted} autoCapitalize="none" />
          </View>
          <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: spacing.lg }} keyboardShouldPersistTaps="handled">
            {!term && favs.length ? (
              <View>
                <Text style={styles.group}>Favourites</Text>
                {favs.slice(0, 8).map((f) => (
                  <TouchableOpacity key={f.id} style={styles.item} onPress={() => go(() => onOpenRecordPath(f))}>
                    <Star size={15} color={colors.warning} />
                    <Text style={styles.itemText} numberOfLines={1}>{f.label}</Text>
                    <ChevronRight size={15} color={colors.textMuted} />
                  </TouchableOpacity>
                ))}
              </View>
            ) : null}
            {shown.map((g) => (
              <View key={g.name}>
                <Text style={styles.group}>{g.name}</Text>
                {g.items.length === 0 ? <Text style={styles.empty}>Nothing by that name.</Text> : null}
                {g.items.map((n) => {
                  const Icon = iconFor(n.path.includes('?') ? n.key : String(n.path).split('/').pop());
                  return (
                    <TouchableOpacity key={n.key + n.path} style={styles.item} onPress={() => go(() => onOpenPath(n.path))}>
                      <Icon size={15} color={colors.primary} />
                      <Text style={styles.itemText} numberOfLines={1}>{n.label}</Text>
                      <ChevronRight size={15} color={colors.textMuted} />
                    </TouchableOpacity>
                  );
                })}
              </View>
            ))}
          </ScrollView>
          <View style={styles.bottom}>
            <TouchableOpacity style={styles.bottomItem} onPress={() => go(onOpenSettings)}>
              <Settings size={17} color={colors.primary} />
              <Text style={styles.bottomText}>Settings</Text>
            </TouchableOpacity>
            {plan && !plan.exempt ? (
              <TouchableOpacity style={styles.bottomItem} onPress={() => go(onOpenBilling)}>
                <CalendarClock size={17} color={left !== null && left <= 7 ? colors.danger : colors.primary} />
                <Text style={styles.bottomText}>
                  Plan & renewal{left === null ? ' · not paid' : left <= 0 ? ' · expired' : ` · ${left} ${left === 1 ? 'day' : 'days'} left`}
                </Text>
              </TouchableOpacity>
            ) : null}
            <TouchableOpacity style={styles.bottomItem} onPress={() => go(onOpenHelp)}>
              <LifeBuoy size={17} color={colors.primary} />
              <Text style={styles.bottomText}>Help</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.bottomItem} onPress={() => go(onSignOut)}>
              <LogOut size={17} color={colors.danger} />
              <Text style={[styles.bottomText, { color: colors.danger }]}>Sign out</Text>
            </TouchableOpacity>
            <View style={styles.deskNote}>
              <Monitor size={12} color={colors.textMuted} />
              <Text style={styles.deskText}>Setup screens stay on desktop</Text>
            </View>
          </View>
        </Animated.View>
        <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={close} accessibilityLabel="Close menu" />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, flexDirection: 'row', backgroundColor: 'rgba(15,23,42,0.5)' },
  panel: {
    width: '84%', maxWidth: 330, backgroundColor: colors.bgCard, borderTopRightRadius: 20, borderBottomRightRadius: 20, overflow: 'hidden',
    paddingTop: Platform.OS === 'web' ? 'max(12px, var(--cz-in-top, var(--cf-safe-top, env(safe-area-inset-top, 0px))))' : 12
  },
  top: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: spacing.md },
  biz: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.bgMuted, borderRadius: radii.card, padding: 10 },
  bizAvatar: { width: 40, height: 40, borderRadius: 12, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  bizAvatarText: { color: '#FFFFFF', fontWeight: '800', fontSize: 13 },
  bizName: { fontSize: 14.5, fontWeight: '700', color: colors.textPrimary },
  bizRole: { fontSize: 11.5, color: colors.textSecondary, marginTop: 1 },
  close: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  find: { flexDirection: 'row', alignItems: 'center', gap: 8, margin: spacing.md, marginBottom: 4, borderWidth: 1, borderColor: colors.border, borderRadius: 20, paddingHorizontal: 12, height: 40 },
  findInput: { flex: 1, fontSize: 13.5, color: colors.textPrimary, outlineStyle: 'none' },
  group: { fontSize: 11, fontWeight: '800', color: colors.textMuted, letterSpacing: 0.6, textTransform: 'uppercase', marginTop: spacing.md, marginBottom: 2, paddingHorizontal: spacing.lg },
  item: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, paddingHorizontal: spacing.lg },
  itemText: { flex: 1, fontSize: 14, fontWeight: '600', color: colors.textPrimary },
  empty: { fontSize: 13, color: colors.textMuted, paddingHorizontal: spacing.lg, paddingVertical: 8 },
  bottom: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, paddingVertical: 6, paddingBottom: Platform.OS === 'web' ? 'max(10px, var(--cz-in-bottom, var(--cf-safe-bottom, env(safe-area-inset-bottom, 0px))))' : 10 },
  bottomItem: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, paddingHorizontal: spacing.lg },
  bottomText: { fontSize: 14, fontWeight: '700', color: colors.textPrimary },
  deskNote: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: spacing.lg, paddingTop: 4 },
  deskText: { fontSize: 11, color: colors.textMuted }
});
