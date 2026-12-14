import React, { createElement, useEffect, useState } from 'react';
import { View, Image, StyleSheet } from 'react-native';
import { ImageOff, Package } from 'lucide-react';
import { colors } from '../theme';
import { useCrm } from '../context/CrmContext';
import { crmApi } from '../services/crmApi';
import { IS_NATIVE, sessionToken } from '@crm/api/client';
import { productArt } from '@crm/lib/product-art';
import { industryOf } from '../navigation/mobile-config';
import { forgetFile, liveLink } from '../services/liveLinks';

// Photos are private files of the business (D-193). In a browser the sign-in cookie lets the
// image load by its address; in the app shell the request needs the device's token, so the
// photo is fetched and shown from memory. Each photo is fetched once per app session.
const cache = new Map();

function load(url) {
  if (!IS_NATIVE) return Promise.resolve(url);
  if (cache.has(url)) return cache.get(url);
  const p = fetch(url, { headers: { Authorization: `Bearer ${sessionToken()}`, 'X-Session-Transport': 'bearer' } })
    .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
    .then((b) => URL.createObjectURL(b));
  p.catch(() => cache.delete(url));
  cache.set(url, p);
  return p;
}

/** A record's photo by file id, with a quiet placeholder when there is none (or it fails).
 *  It uses the file's live link (D-197) when one is known — 'thumb' for lists, 'preview' for
 *  full size — and the signed-in route otherwise or when that link has expired. */
export function AuthImage({ fileId, style, resizeMode = 'cover', placeholder: Placeholder = Package, art, size = 'thumb' }) {
  const { activeCode, context } = useCrm();
  const [src, setSrc] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setSrc('');
    setFailed(false);
    if (!fileId || !activeCode) return undefined;
    const link = liveLink(fileId, size);
    if (link) {
      setSrc(link);
      return () => { live = false; };
    }
    load(crmApi.fileUrl(activeCode, fileId, true)).then((u) => live && setSrc(u)).catch(() => live && setFailed(true));
    return () => { live = false; };
  }, [fileId, activeCode, size]);
  const onError = () => {
    // An expired live link: forget it and load through the signed-in route instead.
    if (src && src === liveLink(fileId, size)) {
      forgetFile(fileId);
      load(crmApi.fileUrl(activeCode, fileId, true)).then(setSrc).catch(() => setFailed(true));
    } else setFailed(true);
  };
  // No photo of its own: a sample picture that fits the product (D-194), once we know there is none.
  if (art && (!fileId || failed)) {
    const flat = StyleSheet.flatten(style) || {};
    return createElement('img', {
      src: productArt({ name: art.name, category: art.category, industry: industryOf(context), label: art.label !== false }),
      alt: '',
      style: { width: flat.width || '100%', height: flat.height || 120, borderRadius: flat.borderRadius || 0, objectFit: 'cover', display: 'block', backgroundColor: '#EEF2F7' }
    });
  }
  if (!fileId || failed || !src) {
    const Icon = failed ? ImageOff : Placeholder;
    return (
      <View style={[styles.empty, style]}>
        <Icon size={30} color={colors.textMuted} strokeWidth={1.4} />
      </View>
    );
  }
  return <Image source={{ uri: src }} style={[styles.img, style]} resizeMode={resizeMode} onError={onError} />;
}

const styles = StyleSheet.create({
  empty: { backgroundColor: colors.bgMutedDark || '#ECEEF2', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  img: { backgroundColor: colors.bgMutedDark || '#ECEEF2' }
});
