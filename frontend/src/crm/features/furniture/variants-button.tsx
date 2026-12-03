import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Layers } from 'lucide-react';
import { api, isApiError } from '@crm/api/client';
import type { RecordRow } from '@crm/api/types';
import { Button } from '@crm/components/ui/button';
import { Input } from '@crm/components/ui/input';
import { useRecordScope } from '@crm/features/records/record-scope';

const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);

/** Build variants: one product per size × colour × material × fabric, each with its own SKU and price (D-190). */
export function BuildVariantsButton({ record, disabled }: { record: RecordRow; disabled?: boolean }) {
  const scope = useRecordScope();
  const qc = useQueryClient();
  const code = scope.prefix.startsWith('/w/') ? decodeURIComponent(scope.prefix.slice(3)) : '';
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ sizes: '', colours: '', materials: '', fabrics: '', extra: '' });
  const build = useMutation({
    mutationFn: () => {
      const extra: Record<string, number> = {};
      for (const part of list(f.extra)) {
        const [k, v] = part.split('=').map((x) => x.trim());
        if (k && v && !Number.isNaN(Number(v))) extra[k] = Number(v);
      }
      return api<{ created: number; combinations: number }>(`/w/${encodeURIComponent(code)}/catalog_items/${encodeURIComponent(record.id)}/variants`, {
        method: 'POST', body: { sizes: list(f.sizes), colours: list(f.colours), materials: list(f.materials), fabrics: list(f.fabrics), extra }
      });
    },
    onSuccess: (r) => {
      toast.success(`${r.created} new variants made (${r.combinations - r.created} already existed).`);
      setOpen(false);
      void qc.invalidateQueries();
    },
    onError: (e) => toast.error(isApiError(e) ? e.message : 'Couldn’t build the variants.')
  });
  const v = record.values ?? {};
  if (!code || !('floorPrice' in v) || v.parentProductId || !scope.can('catalog_items', 'create')) return null;
  if (!open) return <Button size="sm" variant="outline" disabled={disabled} onClick={() => setOpen(true)}><Layers /> Build variants</Button>;
  return (
    <div className="w-full space-y-2 rounded-xl border bg-card p-3 text-sm">
      <p className="font-medium">Variants of {record.title}</p>
      {(['sizes', 'colours', 'materials', 'fabrics'] as const).map((k) => (
        <label key={k} className="block text-xs text-muted-foreground">{k[0].toUpperCase() + k.slice(1)} (comma separated)
          <Input className="mt-1" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} placeholder={k === 'sizes' ? 'Queen, King' : k === 'colours' ? 'Walnut, Honey' : ''} />
        </label>))}
      <label className="block text-xs text-muted-foreground">Extra price per option (e.g. King=5000, Teak=8000)
        <Input className="mt-1" value={f.extra} onChange={(e) => setF({ ...f, extra: e.target.value })} />
      </label>
      <div className="flex gap-2"><Button size="sm" onClick={() => build.mutate()} disabled={build.isPending}>Make variants</Button><Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button></div>
    </div>
  );
}
