/**
 * Every record photo is 4 wide × 3 high (D-210), so cards, lists, quotes and shares never
 * stretch or break. A photo of any other shape opens this crop window first: the frame is
 * fixed at 4:3; the person drags the photo and zooms in or out (pinch, mouse wheel or the
 * slider) — down to the whole photo on a white background — then saves.
 *
 * Plain DOM, so the desktop CRM and the phone layout (react-native-web) share it.
 */

export const PHOTO_RATIO = 4 / 3;
const MAX_OUT_W = 1600;
const MIN_OUT_W = 800;

function loadImage(file: File): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, style: Partial<CSSStyleDeclaration> = {}, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  Object.assign(e.style, style);
  if (text !== undefined) e.textContent = text;
  return e;
}

function button(text: string, primary: boolean): HTMLButtonElement {
  const b = el('button', {
    flex: '1', height: '46px', borderRadius: '12px', font: '600 15px Inter, -apple-system, Segoe UI, Roboto, sans-serif',
    cursor: 'pointer', border: primary ? '0' : '1px solid rgba(255,255,255,.35)',
    background: primary ? '#0F766E' : 'transparent', color: '#fff'
  }, text);
  b.type = 'button';
  return b;
}

/** Opens the crop window for one photo; resolves with the 4:3 photo, or null when skipped. */
function cropOne(file: File, img: HTMLImageElement, step: string, ratio: number): Promise<File | null> {
  return new Promise((resolve) => {
    const iw = img.naturalWidth;
    const ih = img.naturalHeight;
    const overlay = el('div', {
      position: 'fixed', inset: '0', zIndex: '2147483200', background: 'rgba(8,12,20,.92)', display: 'flex',
      flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '14px',
      padding: 'max(16px, env(safe-area-inset-top)) 16px max(16px, env(safe-area-inset-bottom))',
      font: '14px Inter, -apple-system, Segoe UI, Roboto, sans-serif', color: '#fff', touchAction: 'none', userSelect: 'none'
    });
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Crop photo');

    const head = el('div', { width: '100%', maxWidth: '640px', display: 'flex', flexDirection: 'column', gap: '2px' });
    head.append(
      el('div', { font: '700 17px Inter, -apple-system, Segoe UI, Roboto, sans-serif' }, `Crop photo${step ? ` · ${step}` : ''}`),
      el('div', { color: 'rgba(255,255,255,.7)', fontSize: '13px' }, 'Photos are saved 4 wide × 3 high. Drag to move, pinch or use the slider to zoom.')
    );

    // Fits any screen: the buttons and text below need about 290 px.
    const fw = Math.round(Math.max(220, Math.min(window.innerWidth - 32, 640, (window.innerHeight - 290) * ratio)));
    const fh = Math.round(fw / ratio);
    const frame = el('div', {
      position: 'relative', width: `${fw}px`, height: `${fh}px`, overflow: 'hidden', borderRadius: '12px',
      background: '#fff', boxShadow: '0 0 0 2px #2DD4BF, 0 20px 50px rgba(0,0,0,.5)', cursor: 'grab', flexShrink: '0'
    });
    const pic = el('img', { position: 'absolute', left: '0', top: '0', transformOrigin: '0 0', maxWidth: 'none', pointerEvents: 'none', willChange: 'transform' });
    pic.src = img.src;
    pic.alt = '';
    // Thirds, to help centre the vehicle.
    const grid = el('div', {
      position: 'absolute', inset: '0', pointerEvents: 'none',
      backgroundImage: 'linear-gradient(to right, transparent calc(33.33% - .5px), rgba(255,255,255,.55) calc(33.33% - .5px), rgba(255,255,255,.55) calc(33.33% + .5px), transparent calc(33.33% + .5px), transparent calc(66.66% - .5px), rgba(255,255,255,.55) calc(66.66% - .5px), rgba(255,255,255,.55) calc(66.66% + .5px), transparent calc(66.66% + .5px)), linear-gradient(to bottom, transparent calc(33.33% - .5px), rgba(255,255,255,.55) calc(33.33% - .5px), rgba(255,255,255,.55) calc(33.33% + .5px), transparent calc(33.33% + .5px), transparent calc(66.66% - .5px), rgba(255,255,255,.55) calc(66.66% - .5px), rgba(255,255,255,.55) calc(66.66% + .5px), transparent calc(66.66% + .5px))',
      mixBlendMode: 'difference', opacity: '.5'
    });
    frame.append(pic, grid);

    // Zoom: "contain" (whole photo) up to 4× "cover" (fills the frame).
    const contain = Math.min(fw / iw, fh / ih);
    const cover = Math.max(fw / iw, fh / ih);
    const maxScale = cover * 4;
    let s = cover;
    let x = (fw - iw * s) / 2;
    let y = (fh - ih * s) / 2;

    const clamp = () => {
      const w = iw * s;
      const h = ih * s;
      x = w >= fw ? Math.min(0, Math.max(fw - w, x)) : Math.max(0, Math.min(fw - w, x));
      y = h >= fh ? Math.min(0, Math.max(fh - h, y)) : Math.max(0, Math.min(fh - h, y));
    };
    const paint = () => {
      clamp();
      pic.style.width = `${iw}px`;
      pic.style.height = `${ih}px`;
      pic.style.transform = `translate(${x}px, ${y}px) scale(${s})`;
      slider.value = String(Math.round(((s - contain) / (maxScale - contain)) * 1000));
    };
    /** Zoom to scale n keeping the point (px, py) of the frame still. */
    const zoomTo = (n: number, px = fw / 2, py = fh / 2) => {
      n = Math.max(contain, Math.min(maxScale, n));
      x = px - ((px - x) / s) * n;
      y = py - ((py - y) / s) * n;
      s = n;
      paint();
    };

    const zoomRow = el('div', { width: `${fw}px`, display: 'flex', alignItems: 'center', gap: '10px' });
    const minus = el('span', { fontSize: '20px', opacity: '.8' }, '−');
    const plus = el('span', { fontSize: '20px', opacity: '.8' }, '+');
    const slider = el('input', { flex: '1', accentColor: '#2DD4BF' });
    slider.type = 'range';
    slider.min = '0';
    slider.max = '1000';
    slider.setAttribute('aria-label', 'Zoom');
    slider.oninput = () => zoomTo(contain + (Number(slider.value) / 1000) * (maxScale - contain));
    zoomRow.append(minus, slider, plus);

    const tools = el('div', { width: `${fw}px`, display: 'flex', gap: '8px' });
    const fit = button('Fit whole photo', false);
    const fill = button('Fill the frame', false);
    fit.style.height = fill.style.height = '38px';
    fit.style.fontSize = fill.style.fontSize = '13px';
    fit.onclick = () => zoomTo(contain);
    fill.onclick = () => {
      s = cover;
      x = (fw - iw * s) / 2;
      y = (fh - ih * s) / 2;
      paint();
    };
    tools.append(fit, fill);

    const actions = el('div', { width: `${fw}px`, display: 'flex', gap: '10px' });
    const skip = button(step ? 'Skip this photo' : 'Cancel', false);
    const save = button('Use photo', true);
    save.setAttribute('data-crop-save', '');
    actions.append(skip, save);

    overlay.append(head, frame, zoomRow, tools, actions);
    document.body.appendChild(overlay);
    paint();

    // Drag and pinch.
    const pts = new Map<number, { x: number; y: number }>();
    let pinch: { d: number; s: number } | null = null;
    frame.addEventListener('pointerdown', (e) => {
      frame.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      frame.style.cursor = 'grabbing';
      if (pts.size === 2) {
        const [a, b] = [...pts.values()];
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), s };
      }
    });
    frame.addEventListener('pointermove', (e) => {
      const prev = pts.get(e.pointerId);
      if (!prev) return;
      const now = { x: e.clientX, y: e.clientY };
      pts.set(e.pointerId, now);
      if (pts.size === 2 && pinch) {
        const [a, b] = [...pts.values()];
        const r = frame.getBoundingClientRect();
        zoomTo((pinch.s * Math.hypot(a.x - b.x, a.y - b.y)) / pinch.d, (a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top);
      } else if (pts.size === 1) {
        x += now.x - prev.x;
        y += now.y - prev.y;
        paint();
      }
    });
    const up = (e: PointerEvent) => {
      pts.delete(e.pointerId);
      if (pts.size < 2) pinch = null;
      if (!pts.size) frame.style.cursor = 'grab';
    };
    frame.addEventListener('pointerup', up);
    frame.addEventListener('pointercancel', up);
    frame.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = frame.getBoundingClientRect();
      zoomTo(s * Math.exp(-e.deltaY / 400), e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });

    const close = (out: File | null) => {
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      resolve(out);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close(null);
      } else if (e.key === 'Enter') {
        e.stopPropagation();
        save.click();
      }
    };
    document.addEventListener('keydown', onKey, true);
    skip.onclick = () => close(null);
    save.onclick = () => {
      // As sharp as the photo allows, at most 1600 × 1200.
      const outW = Math.round(Math.min(MAX_OUT_W, Math.max(MIN_OUT_W, fw / s)));
      const outH = Math.round(outW / ratio);
      const k = outW / fw;
      const canvas = document.createElement('canvas');
      canvas.width = outW;
      canvas.height = outH;
      const ctx = canvas.getContext('2d');
      if (!ctx) return close(file);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, outW, outH);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, x * k, y * k, iw * s * k, ih * s * k);
      canvas.toBlob((blob) => {
        close(blob ? new File([blob], (file.name || 'photo').replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' }) : file);
      }, 'image/jpeg', 0.88);
    };
  });
}

/**
 * Makes every photo 4:3 before it is uploaded: a photo already that shape goes as it is;
 * any other opens the crop window. Skipped photos are left out. Files that aren't photos
 * (or that the browser can't open, like HEIC on some phones) pass through unchanged.
 */
export async function cropPhotos(files: File[] | FileList | null | undefined, ratio = PHOTO_RATIO): Promise<File[]> {
  const list = Array.from(files ?? []);
  const out: File[] = [];
  const photos = list.filter((f) => /^image\//.test(f.type) && f.type !== 'image/gif' && f.type !== 'image/svg+xml');
  let n = 0;
  for (const f of list) {
    if (!photos.includes(f)) {
      out.push(f);
      continue;
    }
    n += 1;
    const img = await loadImage(f);
    if (!img) {
      out.push(f);
      continue;
    }
    if (Math.abs(img.naturalWidth / img.naturalHeight - ratio) < 0.02) {
      URL.revokeObjectURL(img.src);
      out.push(f);
      continue;
    }
    const cropped = await cropOne(f, img, photos.length > 1 ? `${n} of ${photos.length}` : '', ratio);
    URL.revokeObjectURL(img.src);
    if (cropped) out.push(cropped);
  }
  return out;
}
