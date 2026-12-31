import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, ExternalLink, Info, RefreshCw } from 'lucide-react';
import { metaLeadsApi, type MetaCampaign, type MetaRange, type MetaStats } from '@crm/api/endpoints';
import { Badge, Card, CardHeader } from '@crm/components/ui/card';
import { Button } from '@crm/components/ui/button';
import { Skeleton } from '@crm/components/ui/spinner';
import { cn } from '@crm/lib/utils';

const RANGES: { value: MetaRange; label: string }[] = [
  { value: 'today', label: 'Today' },
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: '90d', label: '90 days' },
  { value: 'all', label: 'All time' }
];

const n0 = (v: number) => Math.round(v || 0).toLocaleString('en-IN');
const money = (v: number, cur: string) =>
  cur ? (v || 0).toLocaleString('en-IN', { style: 'currency', currency: cur, maximumFractionDigits: v >= 1000 ? 0 : 2 }) : (v || 0).toFixed(2);
const day = (v?: string | null) => (v ? new Date(v).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '');

/** Meta's delivery status in plain words. */
export function CampaignStatus({ c }: { c: Pick<MetaCampaign, 'effectiveStatus' | 'fromLeadsOnly'> }) {
  const s = c.effectiveStatus;
  if (!s) return <Badge tone="neutral">{c.fromLeadsOnly ? 'Seen in leads' : '—'}</Badge>;
  const map: Record<string, [string, 'success' | 'warning' | 'danger' | 'neutral' | 'primary']> = {
    ACTIVE: ['Running', 'success'],
    PAUSED: ['Paused', 'neutral'],
    CAMPAIGN_PAUSED: ['Paused', 'neutral'],
    ADSET_PAUSED: ['Paused', 'neutral'],
    IN_PROCESS: ['Getting ready', 'primary'],
    PENDING_REVIEW: ['In review', 'warning'],
    WITH_ISSUES: ['Has issues', 'warning'],
    DISAPPROVED: ['Rejected', 'danger'],
    PENDING_BILLING_INFO: ['Needs payment method', 'warning'],
    ARCHIVED: ['Ended', 'neutral'],
    DELETED: ['Deleted', 'neutral']
  };
  const [label, tone] = map[s] ?? [s.toLowerCase().replace(/_/g, ' '), 'neutral'];
  return (
    <Badge tone={tone}>
      {tone === 'success' ? <span className="size-1.5 animate-pulse rounded-full bg-success" /> : null}
      {label}
    </Badge>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Card className="p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 text-xl font-semibold tabular-nums">{value}</p>
      {hint ? <p className="mt-0.5 text-[11px] text-muted-foreground">{hint}</p> : null}
    </Card>
  );
}

function Totals({ t, cur, active }: { t: MetaStats; cur: string; active: number }) {
  return (
    <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
      <Stat label="Running campaigns" value={n0(active)} />
      <Stat label="Spent" value={money(t.spend, cur)} />
      <Stat label="People reached" value={n0(t.reach)} hint={`${n0(t.impressions)} views`} />
      <Stat label="Clicks" value={n0(t.clicks)} />
      <Stat label="Leads (Meta)" value={n0(t.metaLeads)} />
      <Stat label="Leads in the CRM" value={n0(t.crmLeads)} hint={t.converted ? `${n0(t.converted)} converted` : undefined} />
      <Stat label="Cost per lead" value={t.costPerLead ? money(t.costPerLead, cur) : '—'} />
    </div>
  );
}

function AdsManagerLink({ href, label = 'View in Ads Manager', small }: { href: string; label?: string; small?: boolean }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={cn('inline-flex items-center gap-1 font-medium text-primary hover:underline', small ? 'text-xs' : 'text-sm')}>
      {label} <ExternalLink className="size-3.5" />
    </a>
  );
}

function CampaignDetail({ api, id, range, cur, uiBase }: { api: ReturnType<typeof metaLeadsApi>; id: string; range: MetaRange; cur: string; uiBase: string }) {
  const q = useQuery({ queryKey: ['meta-campaign', id, range], queryFn: () => api.campaign(id, range) });
  if (q.isError) return <p className="p-4 text-sm text-danger">Couldn’t load this campaign. Try again in a moment.</p>;
  if (!q.data) return <div className="p-4"><Skeleton className="h-24 w-full" /></div>;
  const d = q.data;
  const max = Math.max(1, ...d.days.map((x) => x.spend));
  return (
    <div className="space-y-4 bg-muted/30 p-4">
      {d.days.length > 0 ? (
        <div>
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Spend by day</p>
          <div className="flex h-20 items-end gap-0.5">
            {d.days.map((x) => (
              <div key={x.date} className="group relative flex-1" title={`${x.date}: ${money(x.spend, cur)} · ${n0(x.clicks)} clicks · ${n0(x.leads)} leads`}>
                <div className="rounded-t bg-primary/70 group-hover:bg-primary" style={{ height: `${Math.max(3, (x.spend / max) * 80)}px` }} />
              </div>
            ))}
          </div>
        </div>
      ) : null}
      <div>
        <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Ads</p>
        {d.ads.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {d.campaign.fromLeadsOnly ? 'Share the ad account (Connect Facebook again) to see each ad’s numbers.' : 'No ads in this campaign yet.'}
          </p>
        ) : (
          <div className="overflow-x-auto rounded-lg border bg-background">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted-foreground">
                <tr className="border-b bg-muted/40">
                  <th className="px-3 py-2 font-medium">Ad</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 text-right font-medium">Spent</th>
                  <th className="px-3 py-2 text-right font-medium">Reach</th>
                  <th className="px-3 py-2 text-right font-medium">Clicks</th>
                  <th className="px-3 py-2 text-right font-medium">Leads</th>
                  <th className="px-3 py-2 font-medium" />
                </tr>
              </thead>
              <tbody className="divide-y">
                {d.ads.map((a) => (
                  <tr key={a.id}>
                    <td className="px-3 py-2"><p className="font-medium">{a.name}</p>{a.adSet ? <p className="text-xs text-muted-foreground">{a.adSet}</p> : null}</td>
                    <td className="px-3 py-2">{a.status ? <CampaignStatus c={{ effectiveStatus: a.status, fromLeadsOnly: false }} /> : '—'}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{money(a.stats?.spend ?? 0, cur)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{n0(a.stats?.reach ?? 0)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{n0(a.stats?.clicks ?? 0)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{n0(a.stats?.metaLeads ?? 0)}</td>
                    <td className="px-3 py-2 text-right"><AdsManagerLink href={a.url} label="Open" small /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <div>
        <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Leads it brought into the CRM</p>
        {d.leads.length === 0 ? (
          <p className="text-sm text-muted-foreground">None in this period yet.</p>
        ) : (
          <div className="divide-y rounded-lg border bg-background">
            {d.leads.map((l, i) => (
              <div key={`${l.leadId}-${i}`} className="flex flex-wrap items-center gap-3 px-3 py-2 text-sm">
                {l.leadId ? <Link to={`${uiBase}/leads/${l.leadId}`} className="font-medium text-primary hover:underline">{l.name || 'Lead'}</Link> : <span>{l.name}</span>}
                <span className="text-xs text-muted-foreground">{[l.ad, l.platform, l.owner && `→ ${l.owner}`].filter(Boolean).join(' · ')}</span>
                <span className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
                  {l.status ? <Badge tone={l.status === 'converted' ? 'success' : 'neutral'}>{l.status}</Badge> : null}
                  {day(l.receivedAt)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** The Campaigns tab (D-213): every campaign's status and numbers, next to the leads it brought. */
export function MetaCampaignsPanel({ apiBase, uiBase, onConnect, connecting, canConnect }: { apiBase: string; uiBase: string; onConnect: () => void; connecting: boolean; canConnect: boolean }) {
  const api = metaLeadsApi(apiBase);
  const [range, setRange] = useState<MetaRange>('30d');
  const [open, setOpen] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const q = useQuery({ queryKey: ['meta-campaigns', apiBase, range, refresh], queryFn: () => api.campaigns(range, refresh > 0), refetchInterval: 180_000 });
  const d = q.data;
  const cur = d?.currency || 'INR';

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-lg border bg-background p-0.5">
          {RANGES.map((r) => (
            <button
              key={r.value}
              type="button"
              onClick={() => setRange(r.value)}
              className={cn('rounded-md px-3 py-1.5 text-sm transition-colors', range === r.value ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted')}
            >
              {r.label}
            </button>
          ))}
        </div>
        <Button size="sm" variant="outline" onClick={() => setRefresh((x) => x + 1)} loading={q.isFetching}><RefreshCw /> Refresh</Button>
        <span className="ml-auto">{d ? <AdsManagerLink href={d.accounts[0]?.url ?? d.adsManagerUrl} label="Open Ads Manager" /> : null}</span>
      </div>

      {q.isError ? <Card className="p-4 text-sm text-danger">Couldn’t load your campaigns. Try Refresh in a moment.</Card> : null}
      {!d && !q.isError ? <Skeleton className="h-64 w-full" /> : null}

      {d ? (
        <>
          {d.accounts.length === 0 ? (
            <Card className="mb-4 flex flex-wrap items-center gap-3 p-4 text-sm">
              <Info className="size-4 shrink-0 text-primary" />
              <p className="min-w-0 flex-1">
                <b>See each campaign’s status, spend, reach and clicks here.</b> Connect Facebook again and tick your <b>ad account</b> when Facebook asks. Until then, campaigns show from the leads they brought.
              </p>
              {canConnect ? <Button size="sm" onClick={onConnect} loading={connecting}>Share ad account</Button> : null}
            </Card>
          ) : null}
          {d.accounts.filter((a) => a.error).map((a) => (
            <Card key={a.id} className="mb-4 p-4 text-sm text-amber-900 dark:text-amber-200">
              <b>{a.name}:</b> {a.error} {canConnect ? <Button size="sm" variant="link" onClick={onConnect}>Connect Facebook again</Button> : null}
            </Card>
          ))}

          <Totals t={d.totals} cur={cur} active={d.active} />

          <Card>
            <CardHeader
              title="Campaigns"
              description={d.accounts.length ? `${d.accounts.map((a) => a.name).join(', ')} · updated ${new Date(d.fetchedAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}` : 'From the leads they brought'}
            />
            {d.campaigns.length === 0 ? (
              <div className="px-5 pb-5 text-sm text-muted-foreground">
                <p>No campaigns yet. Create one in Ads Manager with the <b>Leads</b> objective and an <b>Instant form</b> from a connected Page — it shows here with its status, and its leads come straight into the CRM.</p>
                <div className="mt-3"><AdsManagerLink href={d.accounts[0]?.url ?? d.adsManagerUrl} label="Create a campaign in Ads Manager" /></div>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-left text-xs text-muted-foreground">
                    <tr className="border-y bg-muted/40">
                      <th className="px-4 py-2 font-medium">Campaign</th>
                      <th className="px-4 py-2 font-medium">Status</th>
                      <th className="px-4 py-2 text-right font-medium">Budget</th>
                      <th className="px-4 py-2 text-right font-medium">Spent</th>
                      <th className="px-4 py-2 text-right font-medium">Reach</th>
                      <th className="px-4 py-2 text-right font-medium">Clicks</th>
                      <th className="px-4 py-2 text-right font-medium" title="Leads Meta counted · leads that came into the CRM">Leads · CRM</th>
                      <th className="px-4 py-2 text-right font-medium">Converted</th>
                      <th className="px-4 py-2 text-right font-medium">Per lead</th>
                      <th className="px-4 py-2 font-medium" />
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {d.campaigns.map((c) => {
                      const isOpen = open === c.id;
                      const budget = c.dailyBudget ? `${money(c.dailyBudget, cur)}/day` : c.lifetimeBudget ? `${money(c.lifetimeBudget, cur)} total` : '—';
                      return (
                        <FragmentRow key={c.id}>
                          <tr className={cn('cursor-pointer hover:bg-muted/40', isOpen && 'bg-muted/40')} onClick={() => setOpen(isOpen ? null : c.id)}>
                            <td className="px-4 py-2.5">
                              <div className="flex items-start gap-2">
                                {isOpen ? <ChevronDown className="mt-0.5 size-4 shrink-0 text-muted-foreground" /> : <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" />}
                                <div className="min-w-0">
                                  <p className="font-medium">{c.name || c.id}</p>
                                  <p className="text-xs text-muted-foreground">
                                    {[c.objective && c.objective.replace('OUTCOME_', '').toLowerCase(), c.startTime && `from ${day(c.startTime)}`, c.stopTime && `to ${day(c.stopTime)}`, c.lastLeadAt && `last lead ${day(c.lastLeadAt)}`].filter(Boolean).join(' · ')}
                                  </p>
                                </div>
                              </div>
                            </td>
                            <td className="px-4 py-2.5"><CampaignStatus c={c} /></td>
                            <td className="whitespace-nowrap px-4 py-2.5 text-right tabular-nums">{budget}</td>
                            <td className="px-4 py-2.5 text-right tabular-nums">{c.fromLeadsOnly ? '—' : money(c.spend, cur)}</td>
                            <td className="px-4 py-2.5 text-right tabular-nums">{c.fromLeadsOnly ? '—' : n0(c.reach)}</td>
                            <td className="px-4 py-2.5 text-right tabular-nums">{c.fromLeadsOnly ? '—' : n0(c.clicks)}</td>
                            <td className="whitespace-nowrap px-4 py-2.5 text-right tabular-nums">{c.fromLeadsOnly ? '—' : n0(c.metaLeads)} · <b>{n0(c.crmLeads)}</b></td>
                            <td className="px-4 py-2.5 text-right tabular-nums">{n0(c.converted)}</td>
                            <td className="px-4 py-2.5 text-right tabular-nums">{c.costPerLead ? money(c.costPerLead, cur) : '—'}</td>
                            <td className="whitespace-nowrap px-4 py-2.5 text-right" onClick={(e) => e.stopPropagation()}><AdsManagerLink href={c.url} label="View" small /></td>
                          </tr>
                          {isOpen ? (
                            <tr>
                              <td colSpan={10} className="p-0"><CampaignDetail api={api} id={c.id} range={range} cur={cur} uiBase={uiBase} /></td>
                            </tr>
                          ) : null}
                        </FragmentRow>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      ) : null}
    </div>
  );
}

function FragmentRow({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
