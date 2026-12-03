import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { workApi, type WorkItem } from '@crm/api/endpoints';
import { Badge, Card } from '@crm/components/ui/card';
import { Skeleton } from '@crm/components/ui/spinner';
import { PageContainer, PageHeader } from '@crm/components/page';
import { ErrorState } from '@crm/components/states';
import { useDocumentTitle } from '@crm/features/auth/login-pages';

const nice = (d: string) => new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' }).format(new Date(`${d}T00:00:00+05:30`));

/** /work — each person's pending work; admins and managers pick any team member (D-189). */
export function TeamWorkPage() {
  const { tenant = '', ws = '' } = useParams();
  const code = ws || tenant;
  const base = ws ? `/crm/w/${encodeURIComponent(ws)}` : `/${encodeURIComponent(tenant)}`;
  const [member, setMember] = useState<string>('');
  const q = useQuery({ queryKey: ['team-work', code, member], queryFn: () => workApi(code).get(member || undefined), refetchInterval: 60_000 });
  useDocumentTitle('Team work');
  if (q.isError) return <PageContainer><ErrorState title="Couldn’t load the work list" onRetry={() => void q.refetch()} /></PageContainer>;
  const d = q.data;
  const groups = new Map<string, WorkItem[]>();
  for (const it of d?.items ?? []) groups.set(it.label, [...(groups.get(it.label) ?? []), it]);
  const who = d?.members.find((m) => m.id === d.member);
  const counts = {
    overdue: d?.items.filter((i) => i.overdue).length ?? 0,
    today: d?.items.filter((i) => i.due === d.today).length ?? 0,
    later: d?.items.filter((i) => i.due > (d?.today ?? '')).length ?? 0
  };
  return (
    <PageContainer>
      <PageHeader title={d?.canSeeTeam ? 'Team work' : 'My work'} description="Tasks, lead follow-ups, service due, job cards and appointments — overdue, today and the next 7 days." />
      <div className="grid gap-4 lg:grid-cols-[300px_1fr]">
        {d?.canSeeTeam ? (
          <Card className="h-fit overflow-hidden">
            <p className="border-b px-4 py-3 text-sm font-semibold">Team</p>
            <ul className="divide-y text-sm">
              {d.members.map((m) => (
                <li key={m.id}>
                  <button type="button" onClick={() => setMember(m.id)} className={`flex w-full items-center justify-between gap-2 px-4 py-2 text-left hover:bg-muted ${m.id === d.member ? 'bg-primary-soft' : ''}`}>
                    <span className="min-w-0"><span className="block truncate font-medium">{m.name}</span><span className="block truncate text-xs text-muted-foreground">{m.role}</span></span>
                    <span className="flex shrink-0 gap-1">
                      {m.overdue ? <Badge tone="danger">{m.overdue}</Badge> : null}
                      <Badge tone="primary">{m.today}</Badge>
                      <Badge>{m.week}</Badge>
                    </span>
                  </button>
                </li>))}
            </ul>
            <p className="border-t px-4 py-2 text-[11px] text-muted-foreground">Red: overdue · Blue: today · Grey: next 7 days</p>
          </Card>
        ) : null}
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-3">
            {[['Overdue', counts.overdue, 'text-red-700'], ['Today', counts.today, 'text-primary'], ['Next 7 days', counts.later, '']].map(([l, n, c]) => (
              <Card key={l as string} className="p-3"><p className="text-xs text-muted-foreground">{l}</p><p className={`mt-1 text-2xl font-semibold ${c}`}>{n as number}</p></Card>))}
          </div>
          {who && d?.canSeeTeam ? <p className="text-sm text-muted-foreground">Showing <b className="text-foreground">{who.name}</b></p> : null}
          {!d ? <Skeleton className="h-48 w-full" /> : d.items.length === 0 ? (
            <Card className="p-6 text-sm text-muted-foreground">Nothing pending. 🎉</Card>
          ) : [...groups.entries()].map(([label, list]) => (
            <Card key={label} className="overflow-hidden">
              <p className="border-b px-4 py-2 text-sm font-semibold">{label}s <span className="text-muted-foreground">({list.length})</span></p>
              <ul className="divide-y text-sm">
                {list.map((it) => (
                  <li key={it.kind + it.id} className="flex items-center justify-between gap-3 px-4 py-2">
                    <Link className="min-w-0 truncate text-primary hover:underline" to={`${base}/${it.kind}/${it.id}`}>{it.title || '(no name)'}</Link>
                    <span className={`shrink-0 text-xs ${it.overdue ? 'font-semibold text-red-700' : it.due === d.today ? 'font-semibold text-primary' : 'text-muted-foreground'}`}>
                      {it.overdue ? 'Overdue · ' : it.due === d.today ? 'Today · ' : ''}{nice(it.due)}
                    </span>
                  </li>))}
              </ul>
            </Card>))}
        </div>
      </div>
    </PageContainer>
  );
}
