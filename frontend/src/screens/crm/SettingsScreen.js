import React, { useEffect, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, ScrollView, Platform } from 'react-native';
import { ArrowLeft, ChevronRight, Store, ShieldCheck, MessageCircle, User, Bell, Palette, Monitor, CreditCard, LifeBuoy, ScanLine, HardDrive } from 'lucide-react';
import { colors, spacing, radii } from '../../theme';
import { useCrm } from '../../context/CrmContext';
import { crmApi } from '../../services/crmApi';
import { NotificationSettings } from '../../components/NotificationSettings';
import { ThemeSettings } from '../../components/ThemeSettings';
import { DESKTOP_SETTINGS } from '../../navigation/mobile-config';
import { usePlan, daysLeft } from './SideDrawer';
import { billingApi } from '@crm/api/endpoints';
import { StorageScreen, bytes } from './StorageScreen';

function fmt(iso) {
  return iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
}

function Item({ icon: Icon, title, subtitle, onPress, last }) {
  return (
    <TouchableOpacity style={[styles.item, !last && styles.itemLine]} onPress={onPress} activeOpacity={0.75}>
      <View style={styles.itemIcon}><Icon size={17} color={colors.primary} /></View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={styles.itemTitle}>{title}</Text>
        {subtitle ? <Text style={styles.itemSub} numberOfLines={1}>{subtitle}</Text> : null}
      </View>
      <ChevronRight size={16} color={colors.textMuted} />
    </TouchableOpacity>
  );
}

/**
 * Settings on the phone (D-193): the plan card first (paid until, days left, Renew now), then
 * the business's own settings for those who manage it, then personal settings. Setup screens
 * (fields, workflows, single sign-on, API…) stay on the desktop and are named in one row.
 */
export function SettingsScreen({ onBack, onOpenPath, onOpenBilling, onOpenProfile, onOpenListing, onOpenHelp }) {
  const { activeCode, navigation } = useCrm();
  const plan = usePlan();
  const [page, setPage] = useState('');
  const [wa, setWa] = useState(null);
  const [team, setTeam] = useState(null);
  const [space, setSpace] = useState(null);
  const navHas = (key) => navigation.some((n) => n.key === key);
  const manages = navHas('admin');

  useEffect(() => {
    let live = true;
    if (activeCode && navHas('whatsapp')) crmApi.whatsapp(activeCode).then((r) => live && setWa(r)).catch(() => {});
    if (activeCode && manages) crmApi.billing(activeCode).then((r) => live && setTeam((r.members || []).length)).catch(() => {});
    if (activeCode && page === '') billingApi(activeCode).storage().then((r) => live && setSpace(r.storage)).catch(() => {});
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeCode, manages, page]);

  if (page === 'notifications') return <NotificationSettings onBack={() => setPage('')} />;
  if (page === 'theme') return <ThemeSettings onBack={() => setPage('')} />;
  if (page === 'storage') return <StorageScreen onBack={() => setPage('')} />;

  const left = daysLeft(plan?.paidUntil);
  const deskItems = navigation.filter((n) => n.group === 'Settings' && DESKTOP_SETTINGS.includes(n.label)).map((n) => n.label);

  return (
    <View style={styles.screen}>
      <View style={styles.header}>
        <TouchableOpacity onPress={onBack} style={styles.back} accessibilityLabel="Back">
          <ArrowLeft size={20} color={colors.textPrimary} />
        </TouchableOpacity>
        <Text style={styles.title}>Settings</Text>
      </View>
      <ScrollView contentContainerStyle={styles.content}>
        {plan && !plan.exempt ? (
          <View style={styles.plan}>
            <Text style={styles.planLabel}>YOUR PLAN</Text>
            <Text style={styles.planTitle}>{plan.paidUntil ? (left <= 0 ? `Expired ${fmt(plan.paidUntil)}` : `Paid until ${fmt(plan.paidUntil)}`) : 'Not paid yet'}</Text>
            <Text style={styles.planSub}>
              {plan.people} {plan.people === 1 ? 'person' : 'people'}{left !== null && left > 0 ? ` · ${left} ${left === 1 ? 'day' : 'days'} left` : ''}
            </Text>
            <View style={styles.planBtns}>
              <TouchableOpacity style={styles.renew} onPress={onOpenBilling}>
                <Text style={styles.renewText}>Renew now</Text>
              </TouchableOpacity>
              {plan.canPayOthers ? (
                <TouchableOpacity style={styles.ghost} onPress={onOpenBilling}>
                  <Text style={styles.ghostText}>Pay for team</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          </View>
        ) : null}

        {manages || navHas('business') || navHas('whatsapp') ? <Text style={styles.group}>Business</Text> : null}
        {manages || navHas('business') || navHas('whatsapp') ? (
          <View style={styles.card}>
            {navHas('business') ? <Item icon={Store} title="Business profile" subtitle="Name, address, GST, logo" onPress={() => onOpenPath(navigation.find((n) => n.key === 'business').path)} /> : null}
            {manages ? <Item icon={ShieldCheck} title="Team, roles & access" subtitle={team ? `${team} ${team === 1 ? 'person' : 'people'}` : 'People, roles and what each can do'} onPress={() => onOpenPath(navigation.find((n) => n.key === 'admin').path)} /> : null}
            {navHas('whatsapp') ? (
              <Item icon={MessageCircle} title="WhatsApp" last
                subtitle={wa ? (wa.connected ? `Connected${wa.displayPhone ? ` · ${wa.displayPhone}` : ''}${wa.lastError ? ' · needs attention' : ''}` : 'Not connected') : 'Chat with customers on WhatsApp'}
                onPress={() => onOpenPath(navigation.find((n) => n.key === 'whatsapp').path)} />
            ) : null}
          </View>
        ) : null}

        <Text style={styles.group}>Me</Text>
        <View style={styles.card}>
          <Item icon={User} title="Profile & security" subtitle="Phone, email, password, sessions" onPress={onOpenProfile} />
          <Item icon={ScanLine} title="My business card & listing" subtitle="Digital card, QR and directory listing" onPress={onOpenListing} />
          <Item icon={Bell} title="Notifications" subtitle="Push notifications on this device" onPress={() => setPage('notifications')} />
          <Item icon={Palette} title="Theme" subtitle="Colour and dark mode" onPress={() => setPage('theme')} />
          {space ? (
            <Item icon={HardDrive} title="Storage"
              subtitle={space.unlimited ? `${bytes(space.usedBytes)} used · no limit` : `${bytes(space.usedBytes)} of ${bytes(space.limitBytes)} used${space.current ? ` · ${space.current.label} plan` : ''}`}
              onPress={() => setPage('storage')} />
          ) : null}
          {plan ? <Item icon={CreditCard} title="Billing" subtitle="Plans and who is paid until when" onPress={onOpenBilling} /> : null}
          <Item icon={LifeBuoy} title="Help & support" subtitle="Ask us anything, see your requests" onPress={onOpenHelp} last />
        </View>

        {deskItems.length ? (
          <View style={styles.desk}>
            <Monitor size={16} color={colors.textMuted} />
            <View style={{ flex: 1 }}>
              <Text style={styles.deskTitle}>More settings on desktop</Text>
              <Text style={styles.deskSub}>{deskItems.join(', ')} — open on a laptop</Text>
            </View>
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgMuted },
  header: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: spacing.md, paddingBottom: 10, paddingTop: Platform.OS === 'web' ? 'max(10px, var(--cz-in-top, var(--cf-safe-top, env(safe-area-inset-top, 0px))))' : 10 },
  back: { width: 40, height: 44, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 20, fontWeight: '800', color: colors.textPrimary },
  content: { padding: spacing.lg, paddingTop: 4, paddingBottom: 48 },
  plan: { backgroundColor: colors.navy, borderRadius: 18, padding: spacing.lg },
  planLabel: { color: 'rgba(255,255,255,0.7)', fontSize: 11, fontWeight: '800', letterSpacing: 0.8 },
  planTitle: { color: '#FFFFFF', fontSize: 20, fontWeight: '800', marginTop: 6 },
  planSub: { color: 'rgba(255,255,255,0.85)', fontSize: 13, marginTop: 4 },
  planBtns: { flexDirection: 'row', gap: 10, marginTop: spacing.md },
  renew: { backgroundColor: '#FFFFFF', borderRadius: 22, paddingHorizontal: 22, minHeight: 40, justifyContent: 'center' },
  renewText: { color: colors.navy, fontWeight: '800', fontSize: 14 },
  ghost: { borderColor: '#FFFFFF', borderWidth: 1.5, borderRadius: 22, paddingHorizontal: 18, minHeight: 40, justifyContent: 'center' },
  ghostText: { color: '#FFFFFF', fontWeight: '700', fontSize: 14 },
  group: { fontSize: 11.5, fontWeight: '800', color: colors.textMuted, letterSpacing: 0.6, textTransform: 'uppercase', marginTop: spacing.lg, marginBottom: 6 },
  card: { backgroundColor: colors.bgCard, borderRadius: radii.card, borderWidth: 1, borderColor: colors.border, overflow: 'hidden' },
  item: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 60, paddingHorizontal: spacing.md },
  itemLine: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  itemIcon: { width: 34, height: 34, borderRadius: 10, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' },
  itemTitle: { fontSize: 14.5, fontWeight: '700', color: colors.textPrimary },
  itemSub: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
  desk: { flexDirection: 'row', gap: 10, alignItems: 'flex-start', marginTop: spacing.lg, padding: spacing.md, borderRadius: radii.card, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.bgMuted },
  deskTitle: { fontSize: 13.5, fontWeight: '700', color: colors.textSecondary },
  deskSub: { fontSize: 12, color: colors.textMuted, marginTop: 2 }
});
