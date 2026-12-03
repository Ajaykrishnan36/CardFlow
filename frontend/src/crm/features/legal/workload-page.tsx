import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { legalApi } from '@crm/api/endpoints';
import { Card } from '@crm/components/ui/card';
import { Skeleton } from '@crm/components/ui/spinner';
import { PageContainer, PageHeader } from '@crm/components/page';
import { ErrorState } from '@crm/components/states';
import { useDocumentTitle } from '@crm/features/auth/login-pages';

/** /legal/workload — open matters, hearings and deadlines per advocate for the next 7 days. */
export function WorkloadPage() {
  const { tenant = '', ws = '' } = useParams();
  const code = ws || tenant;
  useDocumentTitle('Workload');
  const q = useQuery({ queryKey: ['legal-workload', code], queryFn: () => legalApi(code).workload() });
  if (q.isError) return <PageContainer><ErrorState title="Couldn’t load the workload" onRetry={() => void q.refetch()} /></PageContainer>;
  return (
    <PageContainer>
      <PageHeader title="Workload" description="Who has what: open matters, hearings and deadlines in the next 7 days, and overdue tasks." />
      <Card className="overflow-x-auto">
        {!q.data ? <Skeleton className="m-4 h-40" /> : (
          <table className="w-full min-w-[640px] text-sm">
            <thead className="text-left text-xs text-muted-foreground"><tr>{['Advocate', 'Open matters', 'Hearings (7 days)', 'Hearings not updated', 'Deadlines (7 days)', 'Overdue tasks'].map((h) => <th key={h} className="px-4 py-2">{h}</th>)}</tr></thead>
            <tbody>{q.data.rows.map((r) => (
              <tr key={r.id} className="border-t border-border">
                <td className="px-4 py-2 font-medium">{r.name}</td><td className="px-4 py-2">{r.openMatters}</td><td className="px-4 py-2">{r.hearings7}</td>
                <td className={`px-4 py-2 ${r.notUpdated ? 'font-semibold text-red-700' : ''}`}>{r.notUpdated}</td><td className="px-4 py-2">{r.deadlines7}</td>
                <td className={`px-4 py-2 ${r.overdue ? 'font-semibold text-red-700' : ''}`}>{r.overdue}</td>
              </tr>))}</tbody>
          </table>)}
      </Card>
    </PageContainer>
  );
}
