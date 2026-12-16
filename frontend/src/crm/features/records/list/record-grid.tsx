import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '@crm/api/client';
import type { FieldDef, ObjectKey, ObjectMeta, RecordRow } from '@crm/api/types';
import { Badge } from '@crm/components/ui/card';
import { RcChip } from '../rc-pending';
import { cn } from '@crm/lib/utils';
import { productArt } from '@crm/lib/product-art';
import { FieldValue } from '../field-value';
import { statusOption } from '../use-object-meta';
import { useRecordScope } from '../record-scope';
import { rowHref } from './record-table';

/**
 * Card view of a photo list — products, catalog, stock (D-202): each record as a card with its
 * cover photo, name, price and a few details, like a shop window. Selecting works as in the table.
 */
export function RecordGrid({ object, meta, columns, rows, selected, onSelect, binMode }: {
  object: ObjectKey; meta: ObjectMeta; columns: FieldDef[]; rows: RecordRow[]; selected: Set<string>; onSelect: (ids: Set<string>) => void; binMode?: boolean;
}) {
  const { t } = useTranslation();
  const scope = useRecordScope();
  const ids = scope.prefix.startsWith('/w/') ? rows.map((r) => r.id).slice(0, 100) : [];
  const covers = useQuery({
    queryKey: ['covers', scope.prefix, object, ids.join(',')],
    enabled: ids.length > 0,
    staleTime: 60_000,
    queryFn: () => api<{ data: Record<string, string>; thumbs?: Record<string, string>; previews?: Record<string, string> }>(`${scope.prefix}/mobile/covers?object=${encodeURIComponent(String(object))}&ids=${ids.join(',')}`)
  });
  const priceField = columns.find((f) => f.type === 'currency') ?? meta.fields.find((f) => f.type === 'currency');
  const details = columns.filter((c) => c.key !== meta.statusField && c.key !== priceField?.key && c.type !== 'files' && c.key !== 'name' && c.key !== 'ownerId');
  const coverOf = (r: RecordRow) =>
    covers.data?.previews?.[r.id] || covers.data?.thumbs?.[r.id] || (covers.data?.data?.[r.id] ? scope.api.fileUrl(covers.data.data[r.id], true) : undefined);
  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onSelect(next);
  };
  return (
    <ul className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4" aria-label={meta.labelPlural}>
      {rows.map((r) => {
        const st = meta.statusField ? statusOption(meta, r.values[meta.statusField]) : undefined;
        const on = selected.has(r.id);
        const img = coverOf(r);
        const filled = details.filter((f) => r.values?.[f.key] != null && r.values[f.key] !== '').slice(0, 3);
        const art = productArt({ name: r.title, category: String(r.values?.category ?? ''), label: false });
        const body = (
          <>
            <div className="relative aspect-[4/3] overflow-hidden bg-muted">
              <img src={img || (covers.data || !ids.length ? art : undefined)} alt={r.title} loading="lazy"
                className={cn('size-full object-cover transition-transform duration-300 group-hover:scale-[1.03]', !img && 'opacity-90')} />
              {st ? <span className="absolute left-2 top-2"><Badge tone={st.tone}>{st.label}</Badge></span> : null}
              <span className="absolute right-2 top-2"><RcChip object={String(object)} values={r.values} /></span>
              {!img && covers.data ? <span className="absolute bottom-2 left-2 rounded bg-black/50 px-1.5 py-0.5 text-[10px] text-white">Sample picture</span> : null}
            </div>
            <div className="space-y-1.5 p-3">
              <p className="line-clamp-2 min-h-[2.5rem] text-[14px] font-semibold leading-5 text-foreground">{r.title || t('records.common.untitled')}</p>
              <div className="flex items-baseline justify-between gap-2">
                {priceField && r.values?.[priceField.key] != null && r.values[priceField.key] !== '' ? (
                  <span className="text-base font-bold tabular-nums text-foreground"><FieldValue field={priceField} record={r} meta={meta} compact /></span>
                ) : <span className="text-xs text-muted-foreground">No price yet</span>}
                <span className="font-mono text-[11px] text-muted-foreground">{r.code}</span>
              </div>
              {filled.length ? (
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 border-t pt-1.5 text-xs">
                  {filled.map((f) => (
                    <div key={f.key} className="contents">
                      <dt className="text-muted-foreground">{f.label}</dt>
                      <dd className="min-w-0 truncate text-foreground"><FieldValue field={f} record={r} meta={meta} compact /></dd>
                    </div>
                  ))}
                </dl>
              ) : null}
            </div>
          </>
        );
        return (
          <li key={r.id} className={cn('group relative overflow-hidden rounded-xl border bg-card shadow-sm transition-shadow hover:shadow-md', on && 'ring-2 ring-primary')}>
            {binMode ? body : <Link to={rowHref(scope, object, r)} className="block">{body}</Link>}
            <label className={cn('absolute right-2 top-2 grid size-7 cursor-pointer place-items-center rounded-md bg-background/90 shadow-sm transition-opacity', on ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100')}>
              <input type="checkbox" className="size-4 accent-[hsl(var(--primary))]" checked={on} onChange={() => toggle(r.id)} aria-label={t('lists.selectRow', { name: r.title })} />
            </label>
          </li>
        );
      })}
    </ul>
  );
}
