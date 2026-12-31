import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, CheckCircle2, ExternalLink, Megaphone, RefreshCw, Unplug } from 'lucide-react';
import { isApiError } from '@crm/api/client';
import { metaLeadsApi, recordsApiFor, workspaceAdminApi, type MetaLeadPage, type MetaLeadsStatus } from '@crm/api/endpoints';
import type { LookupTarget } from '@crm/api/types';
import { SearchSelect } from '@crm/components/ui/search-select';
import { cn } from '@crm/lib/utils';
import { MetaCampaignsPanel } from './meta-campaigns';
import { Badge, Card, CardHeader } from '@crm/components/ui/card';
import { Button } from '@crm/components/ui/button';
import { Select } from '@crm/components/ui/form-controls';
import { Skeleton } from '@crm/components/ui/spinner';
import { ConfirmDialog, PageContainer, PageHeader } from '@crm/components/page';
import { ErrorState } from '@crm/components/states';
import { useDocumentTitle } from '@crm/features/auth/login-pages';

const errText = (e: unknown) => {
  if (isApiError(e)) {
    const fe = (e as { fieldErrors?: Record<string, string> }).fieldErrors;
    return (fe && Object.values(fe)[0]) || e.message;
  }
  return e instanceof Error ? e.message : 'Something went wrong.';
};

/** Small brand marks (the icon set has none). */
function Facebook({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className ?? 'size-4'} aria-hidden fill="currentColor">
      <path d="M24 12a12 12 0 1 0-13.9 11.9v-8.4H7.1V12h3V9.4c0-3 1.8-4.7 4.5-4.7 1.3 0 2.7.2 2.7.2v3h-1.5c-1.5 0-2 .9-2 1.9V12h3.4l-.5 3.5h-2.9v8.4A12 12 0 0 0 24 12z" />
    </svg>
  );
}
function Instagram({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className ?? 'size-4'} aria-hidden fill="none" stroke="currentColor" strokeWidth="2">
      <rect x="2.5" y="2.5" width="19" height="19" rx="5.5" />
      <circle cx="12" cy="12" r="4.2" />
      <circle cx="17.6" cy="6.4" r="1" fill="currentColor" stroke="none" />
    </svg>
  );
}

function Ext({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
      {children} <ExternalLink className="size-3" />
    </a>
  );
}

const when = (v?: string | null) => (v ? new Date(v).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '—');

/**
 * /settings/meta-leads (and /crm/owner/meta-leads) — Facebook & Instagram lead ads (D-212):
 * connect the business's Facebook Pages, choose who gets each form's leads, and see every
 * lead that came in, with its campaign.
 */
export function MetaLeadsPage() {
  const { tenant = '', ws = '' } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const owner = location.pathname.startsWith('/crm/owner');
  const code = ws || tenant;
  const apiBase = owner ? '/platform' : `/w/${encodeURIComponent(code)}`;
  const uiBase = owner ? '/crm/owner' : ws ? `/crm/w/${encodeURIComponent(ws)}` : `/${encodeURIComponent(tenant)}`;
  const api = metaLeadsApi(apiBase);
  useDocumentTitle('Facebook & Instagram leads');
  const qc = useQueryClient();
  const key = ['meta-leads', apiBase];
  const q = useQuery({ queryKey: key, queryFn: api.status, refetchInterval: 30_000 });
  const members = useQuery({
    queryKey: ['meta-leads-members', code],
    queryFn: () => workspaceAdminApi(code).members(),
    enabled: !owner && Boolean(code) && Boolean(q.data?.canEdit)
  });
  const set = (s: MetaLeadsStatus) => qc.setQueryData(key, s);
  const [leaving, setLeaving] = useState<MetaLeadPage | null>(null);
  const [tab, setTab] = useState<'campaigns' | 'pages'>('campaigns');
  // The business's bikes / products, for "Bike / product" on each form.
  const items = useQuery({
    queryKey: ['meta-leads-items', apiBase],
    queryFn: async () => {
      const rec = recordsApiFor(apiBase);
      for (const object of ['catalog_items', 'products'] as const) {
        try {
          const list = await rec.lookup(object as LookupTarget, '');
          if (list.length) return { object, options: list.map((v) => ({ value: v.id, label: v.label })) };
        } catch {
          /* this business doesn't have it */
        }
      }
      return { object: 'products' as const, options: [] as { value: string; label: string }[] };
    },
    enabled: Boolean(q.data?.canEdit),
    staleTime: 300_000
  });

  // Back from Facebook: say how it went, then clean the address.
  useEffect(() => {
    const p = new URLSearchParams(location.search);
    const connected = p.get('connected');
    const error = p.get('error');
    if (!connected && !error) return;
    if (connected) toast.success(Number(connected) === 1 ? 'Facebook Page connected. New leads will come in here.' : `${connected} Facebook Pages connected. New leads will come in here.`);
    if (error) toast.error(error);
    void qc.invalidateQueries({ queryKey: key });
    navigate(location.pathname, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.search]);

  const connect = useMutation({
    mutationFn: () => api.connect(location.pathname),
    onSuccess: ({ url }) => {
      window.location.href = url;
    },
    onError: (e) => toast.error(errText(e))
  });
  const check = useMutation({
    mutationFn: (pageId: string) => api.check(pageId),
    onSuccess: (s) => {
      set(s);
      toast.success(s.found ? `${s.found} new lead${s.found === 1 ? '' : 's'} brought in.` : 'Checked — no new leads.');
    },
    onError: (e) => toast.error(errText(e))
  });
  const disconnect = useMutation({
    mutationFn: (pageId: string) => api.disconnect(pageId),
    onSuccess: (s) => {
      set(s);
      setLeaving(null);
      toast.success('Page disconnected. Leads already saved stay in the CRM.');
    },
    onError: (e) => toast.error(errText(e))
  });
  const setOwner = useMutation({
    mutationFn: ({ formId, ownerId }: { formId: string; ownerId: string }) => api.setOwner(formId, ownerId),
    onSuccess: (s) => {
      set(s);
      toast.success('Saved. New leads from this form go to the person you chose.');
    },
    onError: (e) => toast.error(errText(e))
  });

  const setItem = useMutation({
    mutationFn: ({ formId, id }: { formId: string; id: string }) => {
      const label = items.data?.options.find((o) => o.value === id)?.label ?? '';
      return api.setItem(formId, { object: id ? items.data?.object ?? 'products' : '', id, label });
    },
    onSuccess: (s) => {
      set(s);
      toast.success('Saved. Leads from this form come in with this bike / product.');
    },
    onError: (e) => toast.error(errText(e))
  });

  if (q.isError) return <PageContainer><ErrorState title="Couldn’t load Facebook & Instagram leads" onRetry={() => void q.refetch()} /></PageContainer>;
  if (!q.data) return <PageContainer><Skeleton className="h-6 w-56" /><Skeleton className="mt-4 h-60 w-full" /></PageContainer>;
  const s = q.data;
  const people = (members.data?.data ?? []).filter((m) => m.status === 'active').map((m) => ({ value: m.identityId, label: m.displayName }));

  return (
    <PageContainer>
      <PageHeader
        title="Facebook & Instagram leads"
        description="Every lead from your Facebook and Instagram ad forms comes into the CRM within seconds — with the campaign, the ad and the form it came from."
        actions={s.canEdit && s.ready ? <Button onClick={() => connect.mutate()} loading={connect.isPending}><Facebook /> {s.pages.length ? 'Connect another Page' : 'Connect Facebook'}</Button> : undefined}
      />

      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Card className="p-4"><p className="text-xs text-muted-foreground">Pages connected</p><p className="mt-1 text-2xl font-semibold">{s.pages.length}</p></Card>
        <Card className="p-4"><p className="text-xs text-muted-foreground">Ad leads in the last 24 hours</p><p className="mt-1 text-2xl font-semibold">{s.leadsToday}</p></Card>
        <Card className="p-4"><p className="text-xs text-muted-foreground">Ad leads in all</p><p className="mt-1 text-2xl font-semibold">{s.leadsTotal}</p></Card>
      </div>

      {!s.ready ? (
        <Card className="mb-4 p-4 text-sm text-amber-900 dark:text-amber-200">
          <p className="flex items-center gap-2 font-medium"><AlertTriangle className="size-4" /> Not available on this server yet</p>
          <p className="mt-1 text-muted-foreground">The server needs its Meta app and Facebook sign-in configuration before Pages can be connected.</p>
        </Card>
      ) : null}

      {s.pages.length > 0 ? (
        <div className="mb-4 flex gap-1 border-b">
          {(
            [
              ['campaigns', 'Campaigns'],
              ['pages', 'Pages, forms & leads']
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setTab(k)}
              className={cn('-mb-px border-b-2 px-4 py-2 text-sm font-medium transition-colors', tab === k ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground')}
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}

      {s.pages.length > 0 && tab === 'campaigns' ? (
        <MetaCampaignsPanel apiBase={apiBase} uiBase={uiBase} onConnect={() => connect.mutate()} connecting={connect.isPending} canConnect={s.canEdit && s.ready} />
      ) : null}

      {s.pages.length > 0 && tab === 'pages' && !s.webhookReady ? (
        <p className="mb-4 rounded-lg bg-muted/60 p-3 text-sm text-muted-foreground">
          New leads are picked up every 5 minutes on this server. They arrive within seconds once Meta can reach the server’s webhook.
        </p>
      ) : null}

      {s.pages.length === 0 && s.ready ? (
        <Card>
          <CardHeader title={<span className="flex items-center gap-2"><Megaphone className="size-4 text-primary" /> Bring your ad leads in</span>} description="Not connected" />
          <ol className="space-y-3 p-5 text-sm">
            <li><b>1.</b> Click <b>Connect Facebook</b> and sign in to the Facebook account that manages your business Page.</li>
            <li><b>2.</b> Tick the Pages whose ads you run. Instagram ads use the Page linked to your Instagram account.</li>
            <li><b>3.</b> You come back here. From then on every lead form answer becomes a lead, given to the person you choose.</li>
          </ol>
          {!s.canEdit ? <p className="border-t p-4 text-sm text-muted-foreground">Ask your business admin to connect Facebook.</p> : null}
        </Card>
      ) : null}

      {(tab === 'pages' ? s.pages : []).map((p) => (
        <Card key={p.pageId} className="mb-4">
          <CardHeader
            title={
              <span className="flex items-center gap-2">
                {p.picture ? <img src={p.picture} alt="" className="size-6 rounded-full" /> : <Facebook className="size-4 text-[#1877F2]" />}
                {p.name}
              </span>
            }
            description={
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>Last lead {when(p.lastLeadAt)} · last checked {when(p.lastSyncAt)}</span>
                <Ext href={p.url}>View Page</Ext>
                <Ext href={p.formsUrl}>Lead forms</Ext>
                <Ext href={p.leadsUrl}>Leads Center</Ext>
              </span>
            }
            actions={p.subscribed && !p.lastError ? <Badge tone="success"><CheckCircle2 className="size-3" /> Receiving leads</Badge> : <Badge tone="warning">Needs attention</Badge>}
          />
          {p.lastError ? <p className="mx-5 mb-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">{p.lastError}</p> : null}
          <div className="px-5 pb-2">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Lead forms</p>
            {p.forms.length === 0 ? (
              <p className="pb-3 text-sm text-muted-foreground">No lead forms on this Page yet. Make one in Meta Ads Manager or Meta Business Suite › Instant forms, then press “Check for new leads”.</p>
            ) : (
              <div className="divide-y rounded-lg border">
                {p.forms.map((f) => (
                  <div key={f.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5 text-sm">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium">{f.name || f.id}</p>
                      <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                        <span>{f.leads} lead{f.leads === 1 ? '' : 's'} · last {when(f.lastLeadAt)}{f.status && f.status !== 'ACTIVE' ? ` · ${f.status.toLowerCase()}` : ''}</span>
                        <Ext href={f.url}>View form</Ext>
                      </p>
                    </div>
                    {s.canEdit ? (
                      <label className="flex items-center gap-2 text-xs text-muted-foreground">
                        Bike / product
                        <div className="w-52">
                          <SearchSelect
                            value={f.itemId}
                            onChange={(v) => setItem.mutate({ formId: f.id, id: v })}
                            options={[{ value: '', label: 'None' }, ...(items.data?.options ?? []), ...(f.itemId && !items.data?.options.some((o) => o.value === f.itemId) ? [{ value: f.itemId, label: f.itemLabel || 'Chosen product' }] : [])]}
                            placeholder="Any"
                            disabled={setItem.isPending}
                            emptyText="No product matches."
                          />
                        </div>
                      </label>
                    ) : null}
                    {s.canEdit && !owner ? (
                      <label className="flex items-center gap-2 text-xs text-muted-foreground">
                        Leads go to
                        <Select
                          className="w-48"
                          value={f.ownerId ?? ''}
                          placeholder="Whoever connected the Page"
                          options={people}
                          disabled={setOwner.isPending}
                          onChange={(e) => setOwner.mutate({ formId: f.id, ownerId: e.target.value })}
                        />
                      </label>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </div>
          {s.canEdit ? (
            <div className="flex flex-wrap gap-2 border-t p-4">
              <Button size="sm" variant="outline" onClick={() => check.mutate(p.pageId)} loading={check.isPending && check.variables === p.pageId}><RefreshCw /> Check for new leads</Button>
              <Button size="sm" variant="danger-outline" onClick={() => setLeaving(p)}><Unplug /> Disconnect</Button>
            </div>
          ) : null}
        </Card>
      ))}

      {tab === 'pages' || s.pages.length === 0 ? (
      <Card className="mt-4">
        <CardHeader title="Latest ad leads" description="Updates by itself. Each one is a lead in the CRM, with its source set to Facebook ad or Instagram ad." />
        {s.recent.length === 0 ? (
          <p className="px-5 pb-5 text-sm text-muted-foreground">No ad leads yet. To try it without spending money, send a test lead with Meta’s Lead Ads Testing Tool.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted-foreground">
                <tr className="border-y bg-muted/40">
                  <th className="px-4 py-2 font-medium">Lead</th>
                  <th className="px-4 py-2 font-medium">From</th>
                  <th className="px-4 py-2 font-medium">Campaign · ad</th>
                  <th className="px-4 py-2 font-medium">Form</th>
                  <th className="px-4 py-2 font-medium">Received</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {s.recent.map((e) => (
                  <tr key={e.id}>
                    <td className="px-4 py-2.5">
                      {e.status === 'done' && e.leadId ? (
                        <Link className="font-medium text-primary hover:underline" to={`${uiBase}/leads/${e.leadId}`}>{e.name || 'Lead'}</Link>
                      ) : e.status === 'failed' ? (
                        <span className="text-danger" title={e.error}>Couldn’t fetch · retrying</span>
                      ) : (
                        <span className="text-muted-foreground">Fetching…</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5">
                      <span className="inline-flex items-center gap-1.5">
                        {e.platform === 'Instagram' ? <Instagram className="size-3.5 text-[#E1306C]" /> : <Facebook className="size-3.5 text-[#1877F2]" />}
                        {e.platform || 'Facebook'}
                      </span>
                    </td>
                    <td className="max-w-[280px] px-4 py-2.5 text-muted-foreground">
                      {e.campaign ? (
                        <span className="block truncate">
                          {e.campaignUrl ? <a href={e.campaignUrl} target="_blank" rel="noreferrer" className="text-primary hover:underline">{e.campaign}</a> : e.campaign}
                          {e.ad ? <> · {e.adUrl ? <a href={e.adUrl} target="_blank" rel="noreferrer" className="hover:underline">{e.ad}</a> : e.ad}</> : null}
                        </span>
                      ) : (
                        <span title="Sent straight to the form, not through an ad">No ad (form only)</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-muted-foreground">{e.form || '—'}</td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-muted-foreground">{when(e.receivedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      ) : null}

      <ConfirmDialog
        open={Boolean(leaving)}
        onOpenChange={(o) => !o && setLeaving(null)}
        title={`Disconnect ${leaving?.name ?? 'this Page'}?`}
        body="New leads from this Page's forms will stop coming into the CRM. Leads already saved stay. You can connect it again any time."
        confirmLabel="Disconnect"
        tone="danger"
        loading={disconnect.isPending}
        onConfirm={() => leaving && disconnect.mutate(leaving.pageId)}
      />
    </PageContainer>
  );
}
