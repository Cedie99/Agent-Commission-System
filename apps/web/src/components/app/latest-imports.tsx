/** The latest uploads (deposit collection reports and price lists) and the report month each one produced, for the dashboards. */
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { reportMonthFromFileName, reportSheetName, type ImportBatchView } from '@ocs/shared';
import { StatusBadge } from '@/components/app/format';
import { Card, CardHeader, CardTitle } from '@/components/ui/primitives';
import { api } from '@/lib/api';
import { fmtDateTime, timeAgo } from '@/lib/utils';

/** `title`: the card's heading (a page that already has a "Latest uploads" heading above it passes another). */
export function LatestImportsCard({ limit = 8, title = 'Latest uploads' }: { limit?: number; title?: string }) {
  const imports = useQuery({ queryKey: ['imports'], queryFn: () => api<ImportBatchView[]>('/imports') });
  const rows = (imports.data ?? []).slice(0, limit);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <Link to="/imports" className="text-xs text-primary hover:underline">
          Imports
        </Link>
      </CardHeader>
      <table className="w-full text-[12.5px]">
        <thead className="bg-muted text-[11px] text-muted-foreground">
          <tr>
            <th className="px-3 py-1.5 text-left font-medium">File</th>
            <th className="px-3 py-1.5 text-left font-medium">Report</th>
            <th className="px-3 py-1.5 text-left font-medium">Status</th>
            <th className="px-3 py-1.5 text-right font-medium">Rows</th>
            <th className="px-3 py-1.5 text-left font-medium">Uploaded</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((b) => {
            const month = reportMonthFromFileName(b.fileName);
            return (
              <tr key={b.id} className="border-t border-border">
                <td className="max-w-[320px] truncate px-3 py-1.5" title={b.fileName}>
                  {b.fileName}
                </td>
                <td className="px-3 py-1.5 text-muted-foreground">{b.type === 'PRICELIST' ? 'Price list' : b.reportStats ? (month ? reportSheetName(month) : 'latest month') : '—'}</td>
                <td className="px-3 py-1.5">
                  <StatusBadge status={b.status === 'VALIDATED' && b.type === 'COLLECTIONS' ? 'READY' : b.status} />
                </td>
                <td className="px-3 py-1.5 text-right tabular-nums">{b.rowCount.toLocaleString()}</td>
                <td className="whitespace-nowrap px-3 py-1.5">
                  <time dateTime={b.createdAt} title={fmtDateTime(b.createdAt)}>
                    {timeAgo(b.createdAt)}
                  </time>
                  <div className="text-[11px] text-muted-foreground">{b.uploadedBy}</div>
                </td>
              </tr>
            );
          })}
          {!imports.isLoading && rows.length === 0 && (
            <tr>
              <td colSpan={5} className="px-3 py-4 text-center text-muted-foreground">
                Nothing uploaded yet.{' '}
                <Link to="/imports" className="text-primary hover:underline">
                  Upload the ERIC6 deposit collection report
                </Link>
                .
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </Card>
  );
}
