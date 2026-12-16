import { cropPhotos } from '@crm/lib/photo-crop';
import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ImagePlus, Trash2 } from 'lucide-react';
import { isApiError } from '@crm/api/client';
import type { FieldDef, ObjectKey } from '@crm/api/types';
import { cn } from '@crm/lib/utils';
import { recordKeys } from './use-object-meta';
import { useRecordScope } from './record-scope';
import { productArt } from '@crm/lib/product-art';

// Product photos on the desktop (D-193): the record's photo field as a gallery at the top of
// its page — a big cover and the others beside it — with add and remove. The first photo is
// the cover used in lists, the phone's photo grid, quotes and WhatsApp shares.

const MAX = 8;

/** The record's photo field (a files field named like "photos"), if it has one. */
export function photoField(fields: FieldDef[]): FieldDef | undefined {
  return fields.find((f) => f.type === 'files' && /photo|image|picture/i.test(f.key));
}

/**
 * One bike, one picture (D-205): a catalog entry's gallery is its product's photos, so the
 * product, the catalog, the price book and quotes all show the same pictures. When the product
 * has none yet, the photos found on the other side (`borrow`) are shown instead.
 */
export function SharedPhotoGallery({ object, id, record, canWrite, name, category }: { object: ObjectKey; id: string; record: { values: Record<string, unknown> }; canWrite: boolean; name?: string; category?: string }) {
  const scope = useRecordScope();
  const itemId = object === 'catalog_entries' && typeof record.values?.itemId === 'string' ? (record.values.itemId as string) : '';
  const entryQ = useQuery({
    queryKey: ['photo-entry', scope.prefix, id],
    enabled: object === 'catalog_items',
    staleTime: 60_000,
    queryFn: () =>
      scope.api.list('catalog_entries', { limit: 1, filter: JSON.stringify({ op: 'and', filters: [{ field: 'itemId', op: 'in', value: [id] }] }) }).then((r) => r.data[0]?.id ?? '')
  });
  if (itemId) {
    return <PhotoGallery object="catalog_items" id={itemId} field="photos" canWrite={canWrite} name={name} category={category}
      borrow={{ object: 'catalog_entries', id }} note="These are the product’s photos — the product, catalog, price book and quotes all show them." />;
  }
  if (object === 'catalog_items') {
    if (entryQ.isPending) return null;
    return <PhotoGallery object={object} id={id} field="photos" canWrite={canWrite} name={name} category={category}
      borrow={entryQ.data ? { object: 'catalog_entries', id: entryQ.data } : undefined} />;
  }
  return null;
}

export function PhotoGallery({ object, id, field, canWrite, name, category, borrow, note }: { object: ObjectKey; id: string; field: string; canWrite: boolean; name?: string; category?: string; borrow?: { object: ObjectKey; id: string }; note?: string }) {
  const scope = useRecordScope();
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const key = [...recordKeys.detail(scope.prefix, object, id), 'files'];
  const q = useQuery({ queryKey: key, queryFn: () => scope.api.files(object, id) });
  const [current, setCurrent] = useState(0);
  // The photo field's images first, then pictures added to the record before it had one —
  // the same order the phone uses for the cover.
  const images = [...(q.data ?? [])].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).filter((f) => f.contentType.startsWith('image/') && f.contentType !== 'image/svg+xml' && (!f.field || f.field === field));
  // The chosen cover (D-197) leads; then the photo field's images, then the rest.
  const own = [...images.filter((f) => f.isCover), ...images.filter((f) => !f.isCover && f.field === field), ...images.filter((f) => !f.isCover && !f.field)];
  const borrowQ = useQuery({
    queryKey: borrow ? [...recordKeys.detail(scope.prefix, borrow.object, borrow.id), 'files'] : ['no-borrow'],
    enabled: Boolean(borrow) && q.isSuccess && own.length === 0,
    queryFn: () => scope.api.files(borrow!.object, borrow!.id)
  });
  const borrowed = own.length ? [] : [...(borrowQ.data ?? [])]
    .filter((f) => f.contentType.startsWith('image/') && f.contentType !== 'image/svg+xml')
    .sort((a, b) => Number(b.isCover) - Number(a.isCover) || a.createdAt.localeCompare(b.createdAt));
  const photos = own.length ? own : borrowed;
  const isBorrowed = own.length === 0 && borrowed.length > 0;
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['covers'] });
    void qc.invalidateQueries({ queryKey: key });
    void qc.invalidateQueries({ queryKey: recordKeys.detail(scope.prefix, object, id) });
  };
  const upload = useMutation({
    mutationFn: (f: File) => scope.api.uploadFile(object, id, f, field),
    onSuccess: refresh,
    onError: (e) => toast.error(isApiError(e) ? e.message : 'The photo didn’t upload.')
  });
  const makeCover = useMutation({
    mutationFn: (fid: string) => scope.api.updateFile(fid, { cover: true }),
    onSuccess: () => {
      setCurrent(0);
      refresh();
      void qc.invalidateQueries({ queryKey: ['covers'] });
    },
    onError: (e) => toast.error(isApiError(e) ? e.message : 'The cover didn’t change.')
  });
  const remove = useMutation({
    mutationFn: (fid: string) => scope.api.deleteFile(fid),
    onSuccess: () => {
      setCurrent(0);
      refresh();
    }
  });
  const add = async (list: FileList | null) => {
    const room = MAX - own.length;
    // Every photo is 4:3: any other shape is cropped first (D-210).
    const picked = Array.from(list ?? []).filter((f) => f.type.startsWith('image/')).slice(0, room);
    (await cropPhotos(picked))
      .forEach((f) => (f.size > 10 * 1024 * 1024 ? toast.error(`${f.name} is over 10 MB.`) : upload.mutate(f)));
  };
  if (q.isPending) return null;
  if (!photos.length && !canWrite) return null;
  const shown = photos[Math.min(current, photos.length - 1)];
  return (
    <div className="rounded-xl border bg-card p-3">
      <div className="flex flex-col gap-3 sm:flex-row">
        <div className="relative grid aspect-[4/3] w-full place-items-center overflow-hidden rounded-lg bg-muted sm:w-[360px]">
          {shown ? (
            <a href={shown.previewUrl || scope.api.fileUrl(shown.id, true)} target="_blank" rel="noreferrer" className="size-full" title="Open full size">
              <img src={shown.previewUrl || scope.api.fileUrl(shown.id, true)} alt="" className="size-full object-cover" />
            </a>
          ) : (
            <>
              <img src={productArt({ name, category })} alt="" className="size-full object-cover" />
              <span className="absolute bottom-2 left-2 rounded-full bg-white/90 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">Sample picture — add a photo</span>
            </>
          )}
          {photos.length ? (
            <span className="absolute right-2 top-2 rounded-full bg-white/90 px-2 py-0.5 text-[11px] font-semibold text-foreground shadow-sm">
              {Math.min(current, photos.length - 1) + 1} / {photos.length} photos
            </span>
          ) : null}
        </div>
        <div className="flex flex-1 flex-wrap content-start gap-2">
          {photos.map((p, i) => (
            <div key={p.id} className="group relative">
              <button
                type="button"
                onClick={() => setCurrent(i)}
                className={cn('block size-20 overflow-hidden rounded-lg border-2', i === current ? 'border-primary' : 'border-transparent hover:border-border')}
                aria-label={`Show photo ${i + 1}`}
              >
                <img src={p.thumbUrl || p.previewUrl || scope.api.fileUrl(p.id, true)} alt="" loading="lazy" className="size-full object-cover" />
              </button>
              {i === 0 ? <span className="absolute left-1 top-1 rounded-full bg-primary px-1.5 text-[10px] font-bold text-primary-foreground">Cover</span> : null}
              {canWrite && !isBorrowed && i !== 0 ? (
                <button
                  type="button"
                  onClick={() => makeCover.mutate(p.id)}
                  className="absolute bottom-1 left-1 hidden rounded-full bg-black/60 px-1.5 py-0.5 text-[10px] font-semibold text-white group-hover:block"
                  aria-label={`Make photo ${i + 1} the cover`}
                >
                  Set cover
                </button>
              ) : null}
              {canWrite && !isBorrowed ? (
                <button
                  type="button"
                  onClick={() => remove.mutate(p.id)}
                  className="absolute right-1 top-1 hidden rounded-full bg-black/60 p-1 text-white group-hover:block"
                  aria-label={`Remove photo ${i + 1}`}
                >
                  <Trash2 className="size-3" aria-hidden />
                </button>
              ) : null}
            </div>
          ))}
          {canWrite && own.length < MAX ? (
            <button
              type="button"
              onClick={() => input.current?.click()}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                add(e.dataTransfer.files);
              }}
              className="grid size-20 place-items-center rounded-lg border-2 border-dashed text-[11px] text-muted-foreground hover:border-primary/40 hover:bg-primary-soft/40 hover:text-foreground"
            >
              <span className="flex flex-col items-center gap-1">
                <ImagePlus className="size-4" aria-hidden />
                {upload.isPending ? 'Uploading…' : 'Add photos'}
              </span>
              <input ref={input} type="file" accept="image/*" multiple className="hidden" onChange={(e) => add(e.target.files)} />
            </button>
          ) : null}
          <p className="w-full text-[12px] text-muted-foreground">
            {isBorrowed ? 'Shown from the catalog until the product has its own photos. ' : note ? `${note} ` : ''}
            Up to {MAX} photos · the first one shows in lists, quotes and WhatsApp shares.
          </p>
        </div>
      </div>
    </div>
  );
}
