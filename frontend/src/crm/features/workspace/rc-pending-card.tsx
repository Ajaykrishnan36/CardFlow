import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ArrowRight, FileClock } from 'lucide-react';
import { workspaceApi } from '@crm/api/endpoints';
import { Badge, Card, CardHeader } from '@crm/components/ui/card';
import { listHref, recordHref, useRecordScope } from '@crm/features/records/record-scope';

function day(d?: string) {
  if (!d) return 'No date';
  const t = new Date(`${d}T00:00:00`);
  return Number.isNaN(t.getTime()) ? d : t.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

/**
 * "RC pending" on the dashboard (D-205): every vehicle sold whose registration number isn't
 * in yet, the earliest expected first, late ones in red. Opening one opens the vehicle,
 * where the number is entered. Hidden when there are none (or the business sells no vehicles).
 */
export function RcPendingCard({ code }: { code: string }) {
  const scope = useRecordScope();
  const q = useQuery({ queryKey: ['rc-pending', code], queryFn: () => workspaceApi.rcPending(code), staleTime: 30_000 });
  if (!q.data || q.data.count === 0) return null;
  const { count, overdue, items } = q.data;
  return (
    <Card className="overflow-hidden">
      <CardHeader
        title={
          <span className="flex items-center gap-2">
            <FileClock className="size-4 text-warning" aria-hidden /> RC pending
            <Badge tone="warning">{count}</Badge>
            {overdue ? <Badge tone="danger">{overdue} late</Badge> : null}
          </span>
        }
        description="Vehicles sold whose registration number isn't entered yet. Open one to enter its RC number."
        actions={
          <Link to={listHref(scope, 'vehicle_registrations')} className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
            All registrations <ArrowRight className="size-3.5" aria-hidden />
          </Link>
        }
      />
      <ul className="divide-y border-t">
        {items.slice(0, 6).map((r) => (
          <li key={r.registrationId}>
            <Link
              to={r.assetId ? recordHref(scope, 'assets', r.assetId) : recordHref(scope, 'vehicle_registrations', r.registrationId)}
              className="flex items-center gap-3 px-4 py-2.5 hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none"
            >
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{r.vehicle}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {[r.customer, r.chassis ? `Chassis ${r.chassis}` : '', r.owner ? `With ${r.owner}` : ''].filter(Boolean).join(' · ')}
                </p>
              </div>
              <Badge tone={r.overdue ? 'danger' : 'warning'}>{r.overdue ? `Late · ${day(r.dueDate)}` : r.dueDate ? `By ${day(r.dueDate)}` : "No date set"}</Badge>
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}
