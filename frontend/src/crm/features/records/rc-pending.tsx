import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { workspaceApi } from '@crm/api/endpoints';
import { toast } from 'sonner';
import { FileClock } from 'lucide-react';
import { isApiError } from '@crm/api/client';
import type { RecordRow } from '@crm/api/types';
import { Badge } from '@crm/components/ui/card';
import { Button } from '@crm/components/ui/button';
import { Input } from '@crm/components/ui/input';
import { useRecordScope } from './record-scope';
import { recordKeys } from './use-object-meta';

const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

function day(d: string) {
  const t = new Date(`${d}T00:00:00`);
  return Number.isNaN(t.getTime()) ? d : t.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** A sold vehicle waiting for its RC (D-205): it has an expected RC date and no registration number yet. */
export function rcPendingOf(object: string, values: Record<string, unknown> | undefined): { due: string; late: boolean } | null {
  if (object !== 'assets' || !values) return null;
  const due = typeof values.rcDueDate === 'string' ? values.rcDueDate.slice(0, 10) : '';
  const reg = typeof values.registrationNumber === 'string' ? values.registrationNumber.trim() : '';
  if (!due || reg) return null;
  return { due, late: due < todayIso() };
}

/** The small "RC pending" chip on a vehicle in lists and cards. */
export function RcChip({ object, values }: { object: string; values: Record<string, unknown> | undefined }) {
  const rc = rcPendingOf(object, values);
  if (!rc) return null;
  return (
    <Badge tone={rc.late ? 'danger' : 'warning'}>
      <FileClock className="size-3" aria-hidden /> {rc.late ? 'RC late' : 'RC pending'}
    </Badge>
  );
}

/**
 * On a vehicle waiting for its RC: when it was expected, and the box to enter the number.
 * Saving it closes the registration's follow-up (the server moves the registration to
 * "RC issued" and marks the task done).
 */
export function RcPendingPanel({ object, record }: { object: string; record: RecordRow }) {
  const scope = useRecordScope();
  const qc = useQueryClient();
  const [reg, setReg] = useState('');
  const [error, setError] = useState<string | null>(null);
  // A vehicle delivered before D-205 has a registration but no RC date: it is on the
  // dashboard's list, so it gets the box too.
  const code = scope.prefix.startsWith('/w/') ? decodeURIComponent(scope.prefix.slice(3)) : '';
  const hasReg = typeof record.values?.registrationNumber === 'string' && record.values.registrationNumber.trim() !== '';
  const listQ = useQuery({
    queryKey: ['rc-pending', code],
    queryFn: () => workspaceApi.rcPending(code),
    enabled: object === 'assets' && Boolean(code) && !hasReg,
    staleTime: 30_000
  });
  const listed = listQ.data?.items.find((x) => x.assetId === record.id);
  const rc = rcPendingOf(object, record.values) ?? (listed && !hasReg ? { due: listed.dueDate ?? '', late: Boolean(listed.overdue) } : null);
  const save = useMutation({
    mutationFn: (value: string) => scope.api.update(object, record.id, { registrationNumber: value }, record.version),
    onSuccess: () => {
      toast.success('RC number saved — the follow-up is closed.');
      void qc.invalidateQueries({ queryKey: recordKeys.detail(scope.prefix, object, record.id) });
      void qc.invalidateQueries({ queryKey: recordKeys.lists(scope.prefix, object) });
      void qc.invalidateQueries({ queryKey: ['rc-pending'] });
    },
    onError: (e) => setError(isApiError(e) ? (e.fieldErrors.registrationNumber ?? e.message) : 'Could not save. Try again.')
  });
  if (!rc) return null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const v = reg.trim().toUpperCase();
    if (v.length < 4) {
      setError('Enter the registration number from the RC.');
      return;
    }
    setError(null);
    save.mutate(v);
  };
  return (
    <form
      onSubmit={submit}
      className={`mb-4 flex flex-col gap-3 rounded-xl border p-4 sm:flex-row sm:items-center ${rc.late ? 'border-danger/30 bg-danger-soft' : 'border-warning/40 bg-warning-soft'}`}
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <FileClock className={`mt-0.5 size-5 shrink-0 ${rc.late ? 'text-danger' : 'text-warning'}`} aria-hidden />
        <div className="min-w-0">
          <p className="text-sm font-semibold">{rc.late ? 'RC is late' : 'RC pending'}</p>
          <p className="text-[13px] text-muted-foreground">{rc.due ? `Expected by ${day(rc.due)}. ` : ''}Enter the registration number when the RC comes.</p>
          {error ? <p className="mt-1 text-[13px] font-medium text-danger">{error}</p> : null}
        </div>
      </div>
      <div className="flex gap-2">
        <Input value={reg} onChange={(e) => setReg(e.target.value.toUpperCase())} placeholder="TN 37 AB 1234" aria-label="Registration number" className="sm:w-44" invalid={Boolean(error)} />
        <Button type="submit" loading={save.isPending}>Save RC</Button>
      </div>
    </form>
  );
}
