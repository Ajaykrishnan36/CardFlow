/**
 * Photos in formats WhatsApp and PDFs can't take (AVIF, WebP, HEIC…) are turned into a JPEG in
 * the browser before upload (D-202), so every product photo can be shared. JPEG, PNG, GIF and
 * SVG pass unchanged, and so does anything the browser can't decode.
 */
const KEEP = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/svg+xml']);
const MAX_PX = 2560;

export async function photoAsJpeg(file: File): Promise<File> {
  const type = (file.type || '').toLowerCase();
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  const isImage = type.startsWith('image/') || ['avif', 'webp', 'heic', 'heif', 'bmp', 'tif', 'tiff'].includes(ext);
  if (!isImage || KEEP.has(type) || typeof document === 'undefined' || typeof createImageBitmap !== 'function') return file;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, MAX_PX / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * scale));
    const h = Math.max(1, Math.round(bmp.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bmp, 0, 0, w, h);
    bmp.close?.();
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', 0.9));
    if (!blob) return file;
    const name = file.name.replace(/\.[^.]+$/, '') + '.jpg';
    return new File([blob], name, { type: 'image/jpeg', lastModified: file.lastModified });
  } catch {
    return file;
  }
}
