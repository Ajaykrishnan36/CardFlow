import React, { createElement, useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Image, ScrollView } from 'react-native';
import { Camera, Images, RefreshCw, Star, X } from 'lucide-react';
import { colors, radii } from '../theme';
import { useCrm } from '../context/CrmContext';
import { crmApi, errorText } from '../services/crmApi';
import { AuthImage } from './AuthImage';
import { coverOrder } from '../services/liveLinks';
import { cropPhotos } from '@crm/lib/photo-crop';

export const MAX_PHOTOS = 8;

/** Shrink a photo to at most 1600 px on its long side as a JPEG (phones take 12 MP photos). */
export function shrink(file, max = 1600, quality = 0.8) {
  return new Promise((resolve) => {
    if (!file || !/^image\//.test(file.type) || file.type === 'image/gif') {
      resolve(file);
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new window.Image();
    img.onload = () => {
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      if (scale === 1 && file.size < 900 * 1024) {
        URL.revokeObjectURL(url);
        resolve(file);
        return;
      }
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      canvas.toBlob((blob) => {
        URL.revokeObjectURL(url);
        resolve(blob ? new File([blob], (file.name || 'photo').replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' }) : file);
      }, 'image/jpeg', quality);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(file);
    };
    img.src = url;
  });
}

/** Hidden file inputs: one opens the camera, one the gallery (several at once). */
function usePickers(onFiles) {
  const camera = useRef(null);
  const gallery = useRef(null);
  const handle = async (e) => {
    const picked = Array.from(e.target.files || []);
    e.target.value = '';
    // Every photo is 4:3: any other shape is cropped first (D-210).
    const files = picked.length ? await cropPhotos(picked) : [];
    if (files.length) onFiles(files);
  };
  const inputs = (
    <>
      {createElement('input', { ref: camera, type: 'file', accept: 'image/*', capture: 'environment', onChange: handle, style: { display: 'none' } })}
      {createElement('input', { ref: gallery, type: 'file', accept: 'image/*', multiple: true, onChange: handle, style: { display: 'none' } })}
    </>
  );
  return { inputs, openCamera: () => camera.current?.click(), openGallery: () => gallery.current?.click() };
}

/**
 * Photos of a record (D-193). With a saved record each photo uploads at once; on a new record
 * they wait in `pending` and the form uploads them right after saving. The first is the cover.
 */
export function PhotoField({ object, recordId, field = 'photos', pending = [], onPending, label = 'Photos' }) {
  const { activeCode } = useCrm();
  const [saved, setSaved] = useState(null);
  const [busy, setBusy] = useState(0);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    if (!recordId) return;
    crmApi.files(activeCode, object, recordId)
      .then((list) => setSaved(coverOrder(list.filter((f) => (f.field || '') === field && /^image\//.test(f.contentType || '')))))
      .catch(() => setSaved([]));
  }, [activeCode, object, recordId, field]);
  useEffect(() => { load(); }, [load]);

  const count = (saved?.length || 0) + pending.length;
  const add = async (files) => {
    setError('');
    const room = MAX_PHOTOS - count;
    if (room <= 0) {
      setError(`Up to ${MAX_PHOTOS} photos.`);
      return;
    }
    const picked = await Promise.all(files.slice(0, room).map((f) => shrink(f)));
    if (!recordId) {
      onPending?.([...pending, ...picked]);
      return;
    }
    setBusy(picked.length);
    for (const f of picked) {
      try {
        await crmApi.uploadFile(activeCode, object, recordId, f, field);
      } catch (e) {
        setError(errorText(e));
      }
      setBusy((n) => n - 1);
    }
    load();
  };
  const remove = async (fileId) => {
    try {
      await crmApi.deleteFile(activeCode, fileId);
      load();
    } catch (e) {
      setError(errorText(e));
    }
  };
  // Make a photo the cover (shown first in lists, quotes and WhatsApp shares).
  const makeCover = async (fileId) => {
    setError('');
    try {
      await crmApi.setCover(activeCode, fileId);
      load();
    } catch (e) {
      setError(errorText(e));
    }
  };
  // Replace one photo with a new one in the same place; the old one is erased.
  const swapTarget = useRef(null);
  const swapInput = useRef(null);
  const swap = async (e) => {
    const picked = e.target.files?.[0];
    e.target.value = '';
    const file = picked ? (await cropPhotos([picked]))[0] : null;
    const target = swapTarget.current;
    swapTarget.current = null;
    if (!file || !target) return;
    setError('');
    setBusy(1);
    try {
      await crmApi.replaceFile(activeCode, target, await shrink(file));
    } catch (err) {
      setError(errorText(err));
    }
    setBusy(0);
    load();
  };
  const { inputs, openCamera, openGallery } = usePickers(add);
  // One preview address per picked photo, kept while it is shown and released after.
  const urls = useRef(new Map());
  const previews = pending.map((f) => {
    if (!urls.current.has(f)) urls.current.set(f, URL.createObjectURL(f));
    return { key: `${f.name}-${f.size}-${f.lastModified}`, file: f, url: urls.current.get(f) };
  });
  useEffect(() => () => urls.current.forEach((u) => URL.revokeObjectURL(u)), []);

  return (
    <View>
      {inputs}
      {createElement('input', { ref: swapInput, type: 'file', accept: 'image/*', onChange: swap, style: { display: 'none' } })}
      <View style={styles.box}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
          {(saved || []).map((f, i) => (
            <View key={f.id} style={styles.thumbWrap}>
              <AuthImage fileId={f.id} style={styles.thumb} />
              {i === 0 ? <Text style={styles.cover}>Cover</Text> : (
                <TouchableOpacity style={styles.star} onPress={() => makeCover(f.id)} accessibilityLabel="Make this the cover photo">
                  <Star size={12} color="#FFFFFF" />
                </TouchableOpacity>
              )}
              <TouchableOpacity style={styles.remove} onPress={() => remove(f.id)} accessibilityLabel="Remove photo">
                <X size={12} color="#FFFFFF" />
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.swap}
                onPress={() => { swapTarget.current = f.id; swapInput.current?.click(); }}
                accessibilityLabel="Replace photo"
              >
                <RefreshCw size={12} color="#FFFFFF" />
              </TouchableOpacity>
            </View>
          ))}
          {previews.map((p, i) => (
            <View key={p.key} style={styles.thumbWrap}>
              {createElement('img', { src: p.url, alt: '', style: { width: 112, height: 84, borderRadius: 12, objectFit: 'cover', display: 'block' } })}
              {(saved?.length || 0) + i === 0 ? <Text style={styles.cover}>Cover</Text> : null}
              <TouchableOpacity style={styles.remove} onPress={() => onPending?.(pending.filter((x) => x !== p.file))} accessibilityLabel="Remove photo">
                <X size={12} color="#FFFFFF" />
              </TouchableOpacity>
            </View>
          ))}
          {busy > 0 ? <View style={[styles.thumb, styles.loading]}><Text style={styles.loadingText}>Uploading…</Text></View> : null}
          {count < MAX_PHOTOS ? (
            <>
              <TouchableOpacity style={[styles.thumb, styles.pick]} onPress={openCamera} accessibilityLabel="Take a photo">
                <Camera size={20} color={colors.primary} />
                <Text style={styles.pickText}>Camera</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.thumb, styles.pick]} onPress={openGallery} accessibilityLabel="Choose photos">
                <Images size={20} color={colors.primary} />
                <Text style={styles.pickText}>Gallery</Text>
              </TouchableOpacity>
            </>
          ) : null}
        </ScrollView>
      </View>
      <Text style={styles.hint}>{error || `Up to ${MAX_PHOTOS} ${label.toLowerCase()} · the cover shows in lists and quotes · ★ to make cover, ↻ to replace`}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderWidth: 1.5, borderColor: colors.primary, borderRadius: radii.card, padding: 10 },
  row: { gap: 10 },
  thumbWrap: { position: 'relative' },
  thumb: { width: 112, height: 84, borderRadius: 12, overflow: 'hidden' }, // 4:3 like every photo (D-210)
  cover: { position: 'absolute', left: 6, top: 6, backgroundColor: colors.primary, color: '#FFFFFF', fontSize: 10, fontWeight: '800', paddingHorizontal: 7, paddingVertical: 2, borderRadius: 999, overflow: 'hidden' },
  star: { position: 'absolute', left: 5, top: 5, width: 20, height: 20, borderRadius: 10, backgroundColor: 'rgba(15,23,42,0.7)', alignItems: 'center', justifyContent: 'center' },
  swap: { position: 'absolute', right: 5, bottom: 5, width: 20, height: 20, borderRadius: 10, backgroundColor: 'rgba(15,23,42,0.7)', alignItems: 'center', justifyContent: 'center' },
  remove: { position: 'absolute', right: 5, top: 5, width: 20, height: 20, borderRadius: 10, backgroundColor: 'rgba(15,23,42,0.7)', alignItems: 'center', justifyContent: 'center' },
  pick: { backgroundColor: colors.primaryLight, alignItems: 'center', justifyContent: 'center', gap: 6 },
  pickText: { fontSize: 12, fontWeight: '700', color: colors.primary },
  loading: { backgroundColor: colors.bgMuted, alignItems: 'center', justifyContent: 'center' },
  loadingText: { fontSize: 11, color: colors.textSecondary },
  hint: { fontSize: 12, color: colors.textMuted, marginTop: 6 }
});
