import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, FileText, Film, HardDrive, Image as ImageIcon, FileSpreadsheet } from 'lucide-react';
import { billingApi, type StorageOverview } from '@crm/api/endpoints';
import { isApiError } from '@crm/api/client';
import { Alert, Badge, Card } from '@crm/components/ui/card';
import { Button } from '@crm/components/ui/button';
import { Skeleton } from '@crm/components/ui/spinner';
import { PageContainer, PageHeader } from '@crm/components/page';
import { ErrorState } from '@crm/components/states';
import { useDocumentTitle } from '@crm/features/auth/login-pages';
import { cn } from '@crm/lib/utils';
import { PaymentCancelled, payWithRazorpay, rupees } from '@crm/lib/razorpay';
import { useWorkspace } from '@crm/features/workspace/workspace-context';

// File storage per business (D-198): the free space, what fills it, the plan, and buying a
// yearly plan (500 MB, 1 GB or 10 GB) with Razorpay.

export const storageKey = (code: string) => ['workspace', code, 'billing', 'storage'] as const;

export function bytes(n: number): string {
  if (n >= 1 << 30) {
    const v = n / (1 << 30);
    return `${Number.isInteger(v) ? v : v.toFixed(1)} GB`;
  }
  if (n >= 1 << 20) return `${(n / (1 << 20)).toFixed(n >= 10 << 20 ? 0 : 1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

const KIND: Record<string, { label: string; icon: typeof FileText; color: string }> = {
  photos: { label: 'Photos', icon: ImageIcon, color: 'bg-sky-500' },
  pdfs: { label: 'PDFs', icon: FileText, color: 'bg-rose-500' },
  videos: { label: 'Videos & audio', icon: Film, color: 'bg-violet-500' },
  documents: { label: 'Other documents', icon: FileSpreadsheet, color: 'bg-amber-500' }
};

const date = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

export function useStorage(code: string, enabled = true) {
  return useQuery({ queryKey: storageKey(code), queryFn: () => billingApi(code).storage(), enabled });
}

/** The usage bar: coloured by what fills the space. */
export function StorageBar({ data, compact }: { data: StorageOverview; compact?: boolean }) {
  const s = data.storage;
  const pct = s.unlimited || !s.limitBytes ? 0 : Math.min(100, (s.usedBytes / s.limitBytes) * 100);
  const tone = pct >= 95 ? 'text-danger' : pct >= 80 ? 'text-warning' : 'text-foreground';
  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <p className={cn('font-semibold', compact ? 'text-sm' : 'text-lg', tone)}>
          {bytes(s.usedBytes)} <span className="font-normal text-muted-foreground">of {s.unlimited ? 'unlimited' : bytes(s.limitBytes)} used</span>
        </p>
        {!s.unlimited ? <span className={cn('text-xs font-medium', tone)}>{Math.round(pct)}%</span> : null}
      </div>
      {!s.unlimited ? (
        <div className="flex h-2.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
          {s.byKind.map((k) => (
            <span key={k.kind} className={KIND[k.kind]?.color ?? 'bg-primary'} style={{ width: `${Math.min(100, (k.bytes / s.limitBytes) * 100)}%` }} />
          ))}
        </div>
      ) : null}
      {pct >= 80 && !s.unlimited ? (
        <p className={cn('text-xs', tone)}>{pct >= 100 ? 'Storage is full — new uploads are refused until you add space or delete files.' : 'Storage is almost full.'}</p>
      ) : null}
    </div>
  );
}

const daysLeft = (iso: string) => Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 86400000));

export function StoragePage() {
  useDocumentTitle('Storage');
  const { code } = useWorkspace();
  const qc = useQueryClient();
  const q = useStorage(code);
  const [plan, setPlan] = useState('');
  const plans = q.data?.plans.filter((p) => p.available) ?? [];
  const current = q.data?.storage.current;
  // Pick the current plan (to renew) or the smallest one that holds what is kept now.
  useEffect(() => {
    if (!q.data || plan) return;
    const fits = plans.filter((p) => p.mb * (1 << 20) >= q.data.storage.usedBytes);
    setPlan(current && fits.some((p) => p.key === current.plan) ? current.plan : fits.find((p) => p.mb * (1 << 20) > q.data.storage.limitBytes)?.key ?? fits[0]?.key ?? '');
  }, [q.data, plan, plans, current]);
  const chosen = plans.find((p) => p.key === plan);
  const renewing = !!current && chosen?.mb !== undefined && chosen.mb <= current.mb;
  const buy = useMutation({
    mutationFn: async () => {
      const order = await billingApi(code).storageOrder({ plan });
      const res = await payWithRazorpay(order);
      return billingApi(code).verify(res);
    },
    onSuccess: () => {
      toast.success(renewing ? `${chosen?.label} plan renewed` : `${chosen?.label} plan is active`, {
        description: renewing ? 'The next year starts when your current year ends.' : 'Your storage is ready for one year.'
      });
      void qc.invalidateQueries({ queryKey: storageKey(code) });
    },
    onError: (e) => {
      if (e instanceof PaymentCancelled) return;
      toast.error(isApiError(e) ? e.message : e instanceof Error ? e.message : 'The payment did not go through.');
    }
  });

  return (
    <PageContainer>
      <PageHeader
        title="Storage"
        description="Product photos, customer documents, PDFs and videos are kept safely for your business. Every business gets free space; for more, choose a yearly plan."
      />
      {q.isPending ? (
        <Skeleton className="h-48" />
      ) : q.isError ? (
        <ErrorState title="Couldn't load storage" message={isApiError(q.error) ? q.error.message : undefined} onRetry={() => void q.refetch()} />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
          <div className="space-y-4">
            <Card className="space-y-4 p-5">
              <div className="flex items-center gap-2">
                <span className="grid size-9 place-items-center rounded-lg bg-primary-soft text-primary">
                  <HardDrive className="size-5" aria-hidden />
                </span>
                <div className="flex-1">
                  <p className="font-semibold">Space used</p>
                  <p className="text-xs text-muted-foreground">{q.data.storage.files} files</p>
                </div>
                <Badge tone={current ? 'success' : 'neutral'}>
                  {q.data.storage.unlimited ? 'Unlimited' : current ? `${current.label} plan` : `Free ${bytes(q.data.storage.freeBytes)}`}
                </Badge>
              </div>
              <StorageBar data={q.data} />
              <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
                {q.data.storage.byKind.length === 0 ? <li className="text-sm text-muted-foreground">No files yet.</li> : null}
                {q.data.storage.byKind.map((k) => {
                  const meta = KIND[k.kind] ?? KIND.documents;
                  const Icon = meta.icon;
                  return (
                    <li key={k.kind} className="flex items-center gap-2.5 rounded-lg border px-3 py-2">
                      <span className={cn('size-2.5 shrink-0 rounded-full', meta.color)} />
                      <Icon className="size-4 text-muted-foreground" aria-hidden />
                      <span className="flex-1 text-sm">{meta.label}</span>
                      <span className="text-sm font-medium">{bytes(k.bytes)}</span>
                      <span className="text-xs text-muted-foreground">{k.files}</span>
                    </li>
                  );
                })}
              </ul>
            </Card>

            <Card className="p-5">
              <p className="mb-3 font-semibold">Your plan</p>
              {current ? (
                <Alert tone={daysLeft(current.endsAt) <= 30 ? 'warning' : 'info'} className="mb-3">
                  Your team already has the {current.label} plan{current.boughtBy ? <>, bought by <b>{current.boughtBy}</b> on {date(current.boughtAt)}</> : null}. Everyone in the business shares this space — no one else needs to buy it.{' '}
                  It runs until {date(current.endsAt)} ({daysLeft(current.endsAt)} days left).
                  {q.data.storage.packs.some((p) => p.state === 'upcoming') ? ' Already renewed for the next year.' : ' When it ends your files stay, but new uploads stop above the free space until you renew.'}
                </Alert>
              ) : null}
              <ul className="divide-y rounded-lg border">
                <li className="flex items-center justify-between gap-3 px-3 py-2.5 text-sm">
                  <span>Free storage — always</span>
                  <span className="font-medium">{q.data.storage.unlimited ? 'Unlimited' : bytes(q.data.storage.freeBytes)}</span>
                </li>
                {q.data.storage.packs.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-sm">
                    <span>
                      {p.label} plan <span className="text-muted-foreground">· {date(p.startsAt)} – {date(p.endsAt)}{p.boughtBy ? ` · bought by ${p.boughtBy}` : ''}</span>
                    </span>
                    <Badge tone={p.state === 'active' ? 'success' : p.state === 'upcoming' ? 'primary' : 'neutral'}>
                      {p.state === 'active' ? 'Active' : p.state === 'upcoming' ? 'Starts ' + date(p.startsAt) : 'Ended'} · {p.method === 'razorpay' ? 'paid online' : p.method === 'free' ? 'free' : `paid by ${p.method}`}
                    </Badge>
                  </li>
                ))}
              </ul>
            </Card>
          </div>

          {!q.data.storage.unlimited ? (
            <Card className="h-fit space-y-4 p-5">
              <div>
                <p className="font-semibold">{current ? 'Renew or upgrade' : 'Get more storage'}</p>
                <p className="text-sm text-muted-foreground">Each plan is your total space for 12 months, paid once a year.</p>
              </div>
              <div className="space-y-2" role="radiogroup" aria-label="Storage plan">
                {plans.map((p) => {
                  const tooSmall = p.mb * (1 << 20) < q.data.storage.usedBytes;
                  const on = plan === p.key;
                  return (
                    <button
                      key={p.key}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      disabled={tooSmall}
                      onClick={() => setPlan(p.key)}
                      className={cn(
                        'flex w-full items-center gap-3 rounded-lg border px-3 py-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                        on ? 'border-primary bg-primary-soft' : 'hover:bg-muted'
                      )}
                    >
                      <span className={cn('grid size-5 place-items-center rounded-full border', on && 'border-primary bg-primary text-primary-foreground')}>
                        {on ? <Check className="size-3.5" aria-hidden /> : null}
                      </span>
                      <span className="flex-1">
                        <span className="block font-semibold">{p.label}</span>
                        <span className="block text-xs text-muted-foreground">
                          {tooSmall ? 'Smaller than what you keep now' : current?.plan === p.key ? 'Your plan — renew for another year' : 'per year'}
                        </span>
                      </span>
                      <span className="text-right">
                        <span className="block font-bold">{rupees(p.price)}</span>
                        <span className="block text-xs text-muted-foreground">/ year</span>
                      </span>
                    </button>
                  );
                })}
              </div>
              {chosen ? (
                <p className="text-xs text-muted-foreground">
                  {renewing
                    ? `Starts when your current plan ends (${date(current!.endsAt)}) and runs 12 months.`
                    : 'Starts today and runs 12 months.'}
                </p>
              ) : null}
              <p className="text-xs text-muted-foreground">Storage is for the whole team: whoever buys it, everyone in the business gets the space.</p>
              {!q.data.paymentsReady ? (
                <Alert tone="warning">Online payment isn't switched on yet. Contact support to add storage.</Alert>
              ) : null}
              <Button className="w-full" disabled={!chosen || !q.data.canBuy || !q.data.paymentsReady} loading={buy.isPending} onClick={() => buy.mutate()}>
                {chosen ? `Pay ${rupees(chosen.price)} for ${chosen.label} · 1 year` : 'Choose a plan'}
              </Button>
            </Card>
          ) : null}
        </div>
      )}
    </PageContainer>
  );
}
