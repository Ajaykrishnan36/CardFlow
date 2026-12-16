import React, { createElement, useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Linking } from 'react-native';
import { Download, Eye, FileText, Link2, Paperclip, RefreshCw, Trash2, Camera } from 'lucide-react';
import { colors, spacing } from '../../theme';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { AuthImage } from '../../components/AuthImage';
import { shrink } from '../../components/PhotoField';
import { cropPhotos } from '@crm/lib/photo-crop';
import { useCrm } from '../../context/CrmContext';
import { crmApi, errorText } from '../../services/crmApi';
import { Panel, SectionTitle } from './ui';

const size = (n) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const isImage = (f) => /^image\//.test(f.contentType || '') && f.contentType !== 'image/svg+xml';
const open = (url) => {
  if (!url) return;
  if (typeof window !== 'undefined' && window.open) window.open(url, '_blank', 'noopener');
  else Linking.openURL(url);
};

/**
 * A record's documents and photos on the phone (D-197): upload from the camera or files, open
 * the live Preview link, Download, send a 7-day link, Replace or Delete. Products keep their
 * photos in the strip above, so only their other files are listed here.
 */
/** cropPhotos: a record whose pictures show as its photo (products, vehicles…): pictures
 *  added here are made 4:3 first, like every photo (D-210). Documents pass as they are. */
export function RecordFilesPanel({ object, id, canEdit, skipPhotoField, cropPhotos: crop = false }) {
  const { activeCode } = useCrm();
  const [files, setFiles] = useState(null);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const [confirm, setConfirm] = useState(null);
  const pick = useRef(null);
  const camera = useRef(null);
  const swapInput = useRef(null);
  const swapTarget = useRef(null);
  const load = useCallback(() => {
    crmApi.files(activeCode, object, id)
      .then((list) => setFiles(list.filter((f) => !(skipPhotoField && f.field === skipPhotoField))))
      .catch(() => setFiles([]));
  }, [activeCode, object, id, skipPhotoField]);
  useEffect(() => { load(); }, [load]);

  const say = (t) => {
    setMsg(t);
    setTimeout(() => setMsg(''), 2600);
  };
  const upload = async (e) => {
    const picked = Array.from(e.target.files || []).slice(0, 10);
    e.target.value = '';
    const list = crop ? await cropPhotos(picked) : picked;
    for (const f of list) {
      setBusy(`Uploading ${f.name}…`);
      try {
        await crmApi.uploadFile(activeCode, object, id, await shrink(f));
      } catch (err) {
        say(errorText(err));
      }
    }
    setBusy('');
    load();
  };
  const swap = async (e) => {
    const picked = e.target.files?.[0];
    e.target.value = '';
    const f = picked && crop ? (await cropPhotos([picked]))[0] : picked;
    const target = swapTarget.current;
    swapTarget.current = null;
    if (!f || !target) return;
    setBusy(`Replacing with ${f.name}…`);
    try {
      await crmApi.replaceFile(activeCode, target, await shrink(f));
      say('Replaced');
    } catch (err) {
      say(errorText(err));
    }
    setBusy('');
    load();
  };
  const share = async (f) => {
    try {
      const r = await crmApi.shareFile(activeCode, f.id, 7);
      if (navigator.share) {
        await navigator.share({ title: f.name, url: r.url }).catch(() => {});
      } else {
        await navigator.clipboard.writeText(r.url);
        say('Link copied · works for 7 days');
      }
    } catch (err) {
      say(errorText(err));
    }
  };
  const remove = async (f) => {
    setConfirm(null);
    try {
      await crmApi.deleteFile(activeCode, f.id);
      say(`Deleted ${f.name}`);
      load();
    } catch (err) {
      say(errorText(err));
    }
  };

  if (files === null) return null;
  if (!files.length && !canEdit) return null;
  return (
    <View>
      {createElement('input', { ref: pick, type: 'file', multiple: true, accept: 'application/pdf,image/*,video/*,.doc,.docx,.xls,.xlsx,.csv', onChange: upload, style: { display: 'none' } })}
      {createElement('input', { ref: camera, type: 'file', accept: 'image/*', capture: 'environment', onChange: upload, style: { display: 'none' } })}
      {createElement('input', { ref: swapInput, type: 'file', accept: 'application/pdf,image/*,video/*,.doc,.docx,.xls,.xlsx,.csv', onChange: swap, style: { display: 'none' } })}
      <SectionTitle>{`Files${files.length ? ` · ${files.length}` : ''}`}</SectionTitle>
      <Panel style={{ paddingVertical: spacing.xs }}>
        {canEdit ? (
          <View style={styles.addRow}>
            <TouchableOpacity style={styles.add} onPress={() => pick.current?.click()} accessibilityLabel="Attach a file">
              <Paperclip size={16} color={colors.primary} />
              <Text style={styles.addText}>Attach file</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.add} onPress={() => camera.current?.click()} accessibilityLabel="Take a photo">
              <Camera size={16} color={colors.primary} />
              <Text style={styles.addText}>Camera</Text>
            </TouchableOpacity>
          </View>
        ) : null}
        {busy ? <Text style={styles.note}>{busy}</Text> : null}
        {msg ? <Text style={styles.note}>{msg}</Text> : null}
        {!files.length ? <Text style={styles.empty}>No files yet. Attach ID proofs, quotes, photos or PDFs.</Text> : null}
        {files.map((f) => (
          <View key={f.id} style={styles.row}>
            <TouchableOpacity onPress={() => open(f.previewUrl)} accessibilityLabel={`Open ${f.name}`}>
              {isImage(f) ? (
                <AuthImage fileId={f.id} style={styles.thumb} />
              ) : (
                <View style={[styles.thumb, styles.icon]}>
                  <FileText size={20} color={colors.textMuted} />
                  <Text style={styles.ext}>{(f.name.split('.').pop() || '').slice(0, 4).toUpperCase()}</Text>
                </View>
              )}
            </TouchableOpacity>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.name} numberOfLines={1}>{f.name}</Text>
              <Text style={styles.meta} numberOfLines={1}>
                {[f.isCover ? 'Cover' : '', f.category, size(f.size), f.createdBy].filter(Boolean).join(' · ')}
              </Text>
              <View style={styles.actions}>
                <TouchableOpacity style={styles.btn} onPress={() => open(f.previewUrl)} accessibilityLabel={`Preview ${f.name}`}>
                  <Eye size={15} color={colors.primary} />
                </TouchableOpacity>
                <TouchableOpacity style={styles.btn} onPress={() => open(f.downloadUrl)} accessibilityLabel={`Download ${f.name}`}>
                  <Download size={15} color={colors.primary} />
                </TouchableOpacity>
                <TouchableOpacity style={styles.btn} onPress={() => share(f)} accessibilityLabel={`Send a link to ${f.name}`}>
                  <Link2 size={15} color={colors.primary} />
                </TouchableOpacity>
                {canEdit ? (
                  <TouchableOpacity style={styles.btn} onPress={() => { swapTarget.current = f.id; swapInput.current?.click(); }} accessibilityLabel={`Replace ${f.name}`}>
                    <RefreshCw size={15} color={colors.primary} />
                  </TouchableOpacity>
                ) : null}
                {canEdit ? (
                  <TouchableOpacity style={styles.btn} onPress={() => setConfirm(f)} accessibilityLabel={`Delete ${f.name}`}>
                    <Trash2 size={15} color={colors.danger} />
                  </TouchableOpacity>
                ) : null}
              </View>
            </View>
          </View>
        ))}
      </Panel>
      <ConfirmDialog
        visible={Boolean(confirm)}
        title="Delete this file?"
        message={confirm ? `${confirm.name} and every link to it will be removed for good.` : ''}
        confirmLabel="Delete"
        onConfirm={() => remove(confirm)}
        onCancel={() => setConfirm(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  addRow: { flexDirection: 'row', gap: 8, paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
  add: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, borderWidth: 1.5, borderStyle: 'dashed', borderColor: colors.primary, borderRadius: 12, paddingVertical: 10 },
  addText: { fontSize: 13, fontWeight: '700', color: colors.primary },
  note: { fontSize: 12, color: colors.textSecondary, paddingHorizontal: spacing.md, paddingBottom: 6 },
  empty: { fontSize: 13, color: colors.textMuted, paddingHorizontal: spacing.md, paddingVertical: spacing.md },
  row: { flexDirection: 'row', gap: 12, alignItems: 'center', paddingHorizontal: spacing.md, paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border || '#E5E7EB' },
  thumb: { width: 52, height: 52, borderRadius: 10, overflow: 'hidden' },
  icon: { backgroundColor: colors.bgMuted, alignItems: 'center', justifyContent: 'center' },
  ext: { fontSize: 9, fontWeight: '800', color: colors.textMuted, marginTop: 2 },
  name: { fontSize: 14, fontWeight: '600', color: colors.text || '#0F172A' },
  meta: { fontSize: 12, color: colors.textMuted, marginTop: 1 },
  actions: { flexDirection: 'row', gap: 6, marginTop: 6 },
  btn: { width: 32, height: 30, borderRadius: 8, backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center' }
});
