import React from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity } from 'react-native';
import { colors, spacing, radii } from '../../theme';
import { useCrm } from '../../context/CrmContext';
import { humanize } from './ui';

/** The switch at the top of a footer tab: Leads · Contacts · Accounts and so on. */
export function SectionTabs({ objects, current, onPick }) {
  const { navigation } = useCrm();
  if (!objects || objects.length < 2) return null;
  const label = (o) => navigation.find((n) => n.path.split('/').pop() === o)?.label || humanize(o);
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row} style={styles.bar}>
      {objects.map((o) => {
        const on = o === current;
        return (
          <TouchableOpacity key={o} onPress={() => !on && onPick(o)} style={[styles.tab, on && styles.tabOn]} accessibilityRole="tab" accessibilityState={{ selected: on }}>
            <Text style={[styles.text, on && styles.textOn]}>{label(o)}</Text>
          </TouchableOpacity>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  bar: { flexGrow: 0, backgroundColor: colors.bgCard, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  row: { paddingHorizontal: spacing.md, paddingVertical: 8, gap: 8 },
  tab: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: radii.pill, backgroundColor: colors.bgMuted },
  tabOn: { backgroundColor: colors.navy || colors.primary },
  text: { fontSize: 13, fontWeight: '600', color: colors.textSecondary },
  textOn: { color: '#FFFFFF' }
});
