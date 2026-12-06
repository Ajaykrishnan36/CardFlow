import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { colors, spacing, radii } from '../theme';

/**
 * Page controls under a list (D-194): the server sends one page at a time, so a long list
 * never loads (or scrolls) all at once. `page` starts at 0.
 */
export function Pager({ page, pageSize, total, onPage, busy }) {
  const pages = Math.max(1, Math.ceil((total || 0) / pageSize));
  if (!total || pages <= 1) return null;
  const from = page * pageSize + 1;
  const to = Math.min(total, (page + 1) * pageSize);
  const prev = page > 0 && !busy;
  const next = page < pages - 1 && !busy;
  return (
    <View style={styles.bar}>
      <TouchableOpacity style={[styles.btn, !prev && styles.off]} disabled={!prev} onPress={() => onPage(page - 1)} accessibilityLabel="Previous page">
        <ChevronLeft size={18} color={prev ? colors.primary : colors.textMuted} />
      </TouchableOpacity>
      <View style={{ alignItems: 'center' }}>
        <Text style={styles.main}>Page {page + 1} of {pages}</Text>
        <Text style={styles.sub}>{from}–{to} of {total}</Text>
      </View>
      <TouchableOpacity style={[styles.btn, !next && styles.off]} disabled={!next} onPress={() => onPage(page + 1)} accessibilityLabel="Next page">
        <ChevronRight size={18} color={next ? colors.primary : colors.textMuted} />
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.lg, paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, backgroundColor: colors.bgCard },
  btn: { width: 44, height: 40, borderRadius: radii.button, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  off: { opacity: 0.45 },
  main: { fontSize: 13, fontWeight: '700', color: colors.textPrimary },
  sub: { fontSize: 11.5, color: colors.textSecondary, marginTop: 1 }
});
