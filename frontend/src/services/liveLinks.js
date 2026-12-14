// Live file links (D-197): the server hands out signed Preview / Download / thumbnail links
// that open without signing in. They are remembered here by file id so any picture of that
// file can use them; a link that has expired falls back to the signed-in route.
const thumbs = new Map();
const previews = new Map();
const downloads = new Map();

export function rememberFile(f) {
  if (!f || !f.id) return f;
  if (f.thumbUrl) thumbs.set(f.id, f.thumbUrl);
  if (f.previewUrl) previews.set(f.id, f.previewUrl);
  if (f.downloadUrl) downloads.set(f.id, f.downloadUrl);
  return f;
}

export function rememberCovers(r) {
  const data = (r && r.data) || {};
  Object.entries((r && r.thumbs) || {}).forEach(([rec, url]) => data[rec] && thumbs.set(data[rec], url));
  Object.entries((r && r.previews) || {}).forEach(([rec, url]) => data[rec] && previews.set(data[rec], url));
  return data;
}

/** The live link for a file: 'thumb' (small, for lists), 'preview' (full size) or 'download'. */
export function liveLink(fileId, size = 'thumb') {
  if (!fileId) return '';
  if (size === 'download') return downloads.get(fileId) || '';
  if (size === 'preview') return previews.get(fileId) || '';
  return thumbs.get(fileId) || previews.get(fileId) || '';
}

export function forgetFile(fileId) {
  thumbs.delete(fileId);
  previews.delete(fileId);
  downloads.delete(fileId);
}

/** Photos in cover order, the same everywhere: the chosen cover, then oldest first. */
export function coverOrder(list) {
  return [...(list || [])].sort((a, b) => (b.isCover ? 1 : 0) - (a.isCover ? 1 : 0) || String(a.createdAt).localeCompare(String(b.createdAt)));
}
