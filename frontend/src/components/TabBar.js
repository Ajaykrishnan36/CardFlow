import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Platform } from 'react-native';
import { colors } from '../theme';
import { useCrm } from '../context/CrmContext';
import { useMobileShell } from '../navigation/useMobileShell';

/**
 * The footer: Home and the tabs this person has (D-193). With phone layout v2 the tabs come
 * from the person's role and are named in the business's words; a tab with nothing the person
 * can open is left out. `badges` maps a tab id to a small count (e.g. overdue on My day).
 */
export function TabBar({ currentTab, onSelectTab, badges = {} }) {
  const { has } = useCrm();
  const { tabs: all } = useMobileShell();
  const tabs = all.filter((t) => t.id === 'home' || t.objects.some((o) => has(o)));
  return (
    <View style={styles.tabBar} accessibilityRole="tablist">
      {tabs.map((tab) => {
        const IconComponent = tab.icon;
        const isActive = currentTab === tab.id;
        const badge = badges[tab.id];
        return (
          <TouchableOpacity key={tab.id} activeOpacity={0.7} onPress={() => onSelectTab(tab.id)} style={styles.tabItem} accessibilityRole="tab" accessibilityState={{ selected: isActive }} accessibilityLabel={tab.label}>
            <View style={[styles.iconWrap, isActive && styles.iconWrapActive]}>
              <IconComponent size={20} color={isActive ? colors.primary : colors.textMuted} strokeWidth={isActive ? 2.2 : 1.75} />
              {badge ? (
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>{badge > 99 ? '99+' : badge}</Text>
                </View>
              ) : null}
            </View>
            <Text style={[styles.tabLabel, isActive && styles.tabLabelActive]} numberOfLines={1}>{tab.label}</Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  tabBar: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-around',
    backgroundColor: colors.bgCard,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    paddingTop: 6,
    // Clear of the iPhone home bar inside the app shell and in Safari.
    paddingBottom: Platform.OS === 'web' ? 'max(10px, var(--cz-in-bottom, var(--cf-safe-bottom, env(safe-area-inset-bottom, 0px))))' : 10,
    paddingHorizontal: 4,
    minHeight: 64
  },
  tabItem: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 48 },
  iconWrap: { paddingHorizontal: 14, paddingVertical: 4, borderRadius: 999 },
  iconWrapActive: { backgroundColor: colors.primaryLight },
  tabLabel: { fontSize: 10.5, fontWeight: '500', color: colors.textMuted, marginTop: 2 },
  tabLabelActive: { color: colors.primary, fontWeight: '700' },
  badge: { position: 'absolute', top: -2, right: 4, minWidth: 16, height: 16, borderRadius: 8, backgroundColor: colors.danger, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 3 },
  badgeText: { color: '#FFFFFF', fontSize: 9, fontWeight: '800' }
});
