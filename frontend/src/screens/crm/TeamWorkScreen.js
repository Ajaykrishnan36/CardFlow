import React, { useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, ScrollView, RefreshControl, Platform } from 'react-native';
import { ArrowLeft } from 'lucide-react';
import { colors, spacing } from '../../theme';
import { useCrm } from '../../context/CrmContext';
import { MyTodayCard, TeamWorkCard } from './WorkCards';

/** Team work on the phone (D-189, D-193): each person's missed and due work; admins see everyone. */
export function TeamWorkScreen({ onBack, onOpenRecord }) {
  const { activeCode } = useCrm();
  const [key, setKey] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  return (
    <View style={styles.screen}>
      <View style={styles.header}>
        <TouchableOpacity onPress={onBack} style={styles.back} accessibilityLabel="Back">
          <ArrowLeft size={20} color={colors.textPrimary} />
        </TouchableOpacity>
        <Text style={styles.title}>Team work</Text>
      </View>
      <ScrollView contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} tintColor={colors.primary} onRefresh={() => { setRefreshing(true); setKey((k) => k + 1); setTimeout(() => setRefreshing(false), 500); }} />}>
        <TeamWorkCard code={activeCode} onOpenRecord={onOpenRecord} refreshKey={key} />
        <MyTodayCard code={activeCode} onOpenRecord={onOpenRecord} refreshKey={key} />
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bgMuted },
  header: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: spacing.md, paddingBottom: 6, paddingTop: Platform.OS === 'web' ? 'max(10px, var(--cz-in-top, var(--cf-safe-top, env(safe-area-inset-top, 0px))))' : 10 },
  back: { width: 40, height: 44, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 20, fontWeight: '800', color: colors.textPrimary },
  content: { padding: spacing.lg, paddingTop: 0, paddingBottom: 48 }
});
