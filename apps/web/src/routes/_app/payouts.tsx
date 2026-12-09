import { createFileRoute, Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { Download, Lock, LockOpen } from 'lucide-react';
import { useMemo, useState } from 'react';
import { D, COMMISSION_COMPONENT_LABELS, COMMISSION_COMPONENTS, ROLE_COMPONENTS, type MonthPayoutStatus, type PayoutBatch, type PayoutDetail, type PayoutMonthsView, type PayoutPayeeTotal } from '@ocs/shared';
import { Peso } from '@/components/app/format';
import { AgentCode, Pills } from '@/components/app/master-data-ui';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import { Dialog, DialogContent, Sheet } from '@/components/ui/dialog';
import { Alert, Badge, Field, Input, PageHeader, Select } from '@/components/ui/primitives';
import { api, download } from '@/lib/api';
import { can } from '@/lib/auth';
import { fmtDateTime, monthLabel, plural } from '@/lib/utils';

export const Route = createFileRoute('/_app/payouts')({ component: PayoutsPage });

const ROLE_LABELS = { AS: 'Account Specialist', SS: 'Sales Specialist', SM: 'Sales Manager', TP: 'Third party (TP)', SC: 'Special commission' } as const;

/** Step 10: the payout register. Every payout batch (agents locked for payment from a month), what it paid, and reopening it. */
function PayoutsPage() {
  const list = useQuery({ queryKey: ['commission-payouts'], queryFn: () => api<PayoutBatch[]>('/commission-payouts') });
  const [openId, setOpenId] = useState<string | null>(null);
  const [tab, setTab] = useState<'months' | 'batches'>('months');
  const [month, setMonth] = useState('all');
  const months = useMemo(() => [...new Set((list.data ?? []).map((p) => p.month))].sort().reverse(), [list.data]);
  const rows = (list.data ?? []).filter((p) => month === 'all' || p.month === month);
  const cols: ColumnDef<PayoutBatch>[] = [
    { header: 'Locked', accessorKey: 'lockedAt', cell: ({ row }) => fmtDateTime(row.original.lockedAt) },
    {
      header: 'Period',
      accessorKey: 'month',
      cell: ({ row }) =>
        row.original.period ? (
          <span className="font-medium">
            Week {row.original.period.label} <Badge tone="outline">weekly</Badge>
          </span>
        ) : (
          <span className="font-medium">{monthLabel(row.original.month)}</span>
        ),
    },
    {
      header: 'Agents',
      accessorKey: 'agentCount',
      meta: { className: 'max-w-[320px] truncate' },
      cell: ({ row }) => (
        <span title={row.original.agents.join('\n')}>
          <span className="font-medium">{row.original.agentCount}</span>
          <span className="text-muted-foreground"> · {row.original.agents.slice(0, 4).join(', ')}{row.original.agents.length > 4 ? ', …' : ''}</span>
        </span>
      ),
    },
    { header: 'Lines', accessorKey: 'lineCount', meta: { numeric: true } },
    { header: 'Total paid', accessorKey: 'total', meta: { numeric: true }, cell: ({ row }) => <Peso value={row.original.total} className="font-semibold" /> },
    { header: 'By', accessorKey: 'lockedBy', cell: ({ row }) => row.original.lockedBy ?? '' },
    { header: 'Note', accessorKey: 'note', meta: { className: 'max-w-[220px] truncate' }, cell: ({ row }) => row.original.note ?? '' },
  ];
  return (
    <>
      <PageHeader
        title="Payouts"
        description={
          <>
            Every payout batch: the agents Finance locked for payment from a month of the{' '}
            <Link to="/commission" className="underline">
              Commission worksheet
            </Link>
            , share by share. A share of an invoice line is paid once: it isn't paid again from any later upload, month or batch.
          </>
        }
      />
      <Alert tone="info" className="mb-3">
        Payouts are locked on the{' '}
        <Link to="/commission" search={{ tab: 'weekly' }} className="underline">
          Commission worksheet
        </Link>
        : Account Specialists every week (<b>Weekly (AS)</b> tab), everyone else from a month (<b>By agent</b> tab). This page is the register of what was locked.
      </Alert>
      <div className="mb-3">
        <Pills value={tab} onChange={setTab} options={[['months', 'By month'], ['batches', `Payout batches${list.data ? ` (${list.data.length})` : ''}`]]} />
      </div>
      {tab === 'months' && <MonthsOverview />}
      {tab === 'batches' && list.error && <Alert>{list.error.message}</Alert>}
      {tab === 'batches' && list.data && list.data.length === 0 && (
        <Alert tone="info">
          Nothing is locked yet. On the{' '}
          <Link to="/commission" className="underline">
            Commission worksheet
          </Link>
          , open the month, tick the agents on the <b>By agent</b> tab and click <b>Lock for payment</b>.
        </Alert>
      )}
      {tab === 'batches' && !!list.data?.length && (
        <>
          {months.length > 1 && (
            <div className="mb-2">
              <Pills value={month} onChange={setMonth} options={[['all', 'All months'], ...months.map((m): [string, string] => [m, monthLabel(m)])]} />
            </div>
          )}
          <DataTable columns={cols} data={rows} onRowClick={(p) => setOpenId(p.id)} loading={list.isLoading} />
        </>
      )}
      {openId && <PayoutSheet id={openId} onClose={() => setOpenId(null)} />}
    </>
  );
}

/** Every month of an upload: owed, paid, left to pay, on hold. Shows a month left half done. */
function MonthsOverview() {
  const [batchId, setBatchId] = useState<string | undefined>();
  const [only, setOnly] = useState<'all' | 'open'>('open');
  const q = useQuery({
    queryKey: ['commission-payouts', 'months', batchId ?? 'latest'],
    queryFn: () => api<PayoutMonthsView>(`/commission-payouts/months${batchId ? `?batchId=${batchId}` : ''}`),
  });
  const v = q.data;
  const open = (m: MonthPayoutStatus) => D(m.toPay).gt(0) || m.heldLines > 0 || m.possiblyPaidLines > 0;
  const rows = (v?.months ?? []).filter((m) => only === 'all' || open(m));
  const cols: ColumnDef<MonthPayoutStatus>[] = [
    {
      header: 'Month',
      accessorKey: 'month',
      cell: ({ row }) => (
        <Link to="/commission" search={{ month: row.original.month, batchId: v?.batch?.id }} className="font-medium underline-offset-2 hover:underline">
          {monthLabel(row.original.month)}
        </Link>
      ),
    },
    {
      header: 'Status',
      id: 'status',
      cell: ({ row }) => {
        const m = row.original;
        if (D(m.total).eq(0)) return <Badge tone="outline">nothing owed</Badge>;
        if (D(m.toPay).eq(0)) return <Badge tone="success">paid</Badge>;
        if (D(m.paid).gt(0)) return <Badge tone="warning">part paid</Badge>;
        return <Badge tone="outline">not started</Badge>;
      },
    },
    { header: 'Lines', accessorKey: 'lines', meta: { numeric: true } },
    { header: 'Owed', accessorKey: 'total', meta: { numeric: true }, cell: ({ row }) => <Peso value={row.original.total} /> },
    { header: 'Paid', accessorKey: 'paid', meta: { numeric: true }, cell: ({ row }) => <Peso value={row.original.paid} /> },
    { header: 'To pay', accessorKey: 'toPay', meta: { numeric: true }, cell: ({ row }) => <Peso value={row.original.toPay} className="font-semibold" /> },
    {
      header: 'Agents',
      id: 'agents',
      cell: ({ row }) => (
        <span className="text-muted-foreground">
          {row.original.agentsPaid} paid · <span className="text-foreground">{row.original.agentsToPay} to pay</span>
        </span>
      ),
    },
    {
      header: 'On hold',
      id: 'held',
      cell: ({ row }) => (
        <span className="flex gap-1">
          {row.original.heldLines > 0 && <Badge tone="danger">{plural(row.original.heldLines, 'line')}</Badge>}
          {row.original.possiblyPaidLines > 0 && <Badge tone="warning">{row.original.possiblyPaidLines} possibly paid</Badge>}
        </span>
      ),
    },
  ];
  return (
    <>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        {v && v.uploads.length > 1 && (
          <Select value={v.batch?.id ?? ''} onChange={(e) => setBatchId(e.target.value)} className="w-96" aria-label="Upload">
            {v.uploads.map((u) => (
              <option key={u.id} value={u.id}>
                {u.fileName} ({fmtDateTime(u.createdAt)})
              </option>
            ))}
          </Select>
        )}
        <Pills value={only} onChange={setOnly} options={[['open', 'Not finished'], ['all', 'All months']]} />
      </div>
      {q.error && <Alert>{q.error.message}</Alert>}
      {v && !v.batch && <Alert tone="info">No deposit collection report is uploaded yet.</Alert>}
      {v?.batch && (
        <p className="mb-2 text-xs text-muted-foreground">
          From {v.batch.fileName}. Each month is computed with the master data in force on its invoice dates; paid amounts come from the payout batches. Click a month
          to open it on the worksheet.
        </p>
      )}
      {v?.batch && <DataTable columns={cols} data={rows} loading={q.isLoading} />}
      {q.isLoading && <p className="text-sm text-muted-foreground">Computing every month of the upload…</p>}
    </>
  );
}

function PayoutSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const d = useQuery({ queryKey: ['commission-payouts', id], queryFn: () => api<PayoutDetail>(`/commission-payouts/${id}`) });
  const [reopening, setReopening] = useState(false);
  const p = d.data?.payout;
  const comps = COMMISSION_COMPONENTS.filter((c) => d.data?.payees.some((x) => ROLE_COMPONENTS[x.role].includes(c)));
  const cols: ColumnDef<PayoutPayeeTotal>[] = [
    { header: 'Agent code', accessorKey: 'code', cell: ({ row }) => <AgentCode code={row.original.code} /> },
    { header: 'Paid as', accessorKey: 'role', cell: ({ row }) => `${row.original.role} · ${ROLE_LABELS[row.original.role]}` },
    { header: 'Lines', accessorKey: 'lines', meta: { numeric: true } },
    ...comps.map(
      (c): ColumnDef<PayoutPayeeTotal> => ({
        header: () => <span title={COMMISSION_COMPONENT_LABELS[c]}>{c === 'LESS_TP' ? 'Less TP' : c === 'FLOOR' ? 'Floor' : COMMISSION_COMPONENT_LABELS[c].replace(' commission', '')}</span>,
        id: c,
        meta: { numeric: true },
        cell: ({ row }) => (row.original.components[c] ? <Peso value={row.original.components[c]} /> : <span className="text-muted-foreground">—</span>),
      }),
    ),
    { header: 'Total', accessorKey: 'amount', meta: { numeric: true }, cell: ({ row }) => <Peso value={row.original.amount} className="font-semibold" /> },
  ];
  return (
    <Sheet
      open
      onOpenChange={(o) => !o && onClose()}
      title={p ? `Payout batch · ${batchPeriod(p)}` : 'Payout batch'}
      description={p ? `Locked ${fmtDateTime(p.lockedAt)}${p.lockedBy ? ` by ${p.lockedBy}` : ''} · ${p.fileName}` : ''}
      width="max-w-5xl"
    >
      {d.error && <Alert>{d.error.message}</Alert>}
      {p && d.data && (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-3 text-[13px]">
            <span>
              Total: <Peso value={p.total} className="font-semibold" />
            </span>
            {(['AS', 'SS', 'SM', 'TP', 'SC'] as const)
              .filter((r) => d.data.byRole[r] !== '0.00')
              .map((r) => (
                <span key={r} className="text-muted-foreground">
                  {r} <Peso value={d.data.byRole[r]} />
                </span>
              ))}
            <Badge tone="primary" className="gap-1">
              <Lock className="size-3" /> {plural(p.agentCount, 'agent')} · {plural(p.lineCount, 'line')}
            </Badge>
            <span className="ml-auto flex gap-2">
              <Button size="sm" variant="outline" onClick={() => void download(`/commission-payouts/${p.id}/export.xlsx`, `Commission payout ${p.month}.xlsx`)}>
                <Download className="size-3.5" /> Excel
              </Button>
              {can('commission:lock') && (
                <Button size="sm" variant="outline" onClick={() => setReopening(true)}>
                  <LockOpen className="size-3.5" /> Reopen
                </Button>
              )}
            </span>
          </div>
          {p.note && <p className="mb-3 text-[13px] text-muted-foreground">Note: {p.note}</p>}
          <DataTable columns={cols} data={d.data.payees} maxHeight="calc(100vh - 220px)" empty="Nothing was paid." />
          {reopening && <ReopenDialog payout={p} onClose={() => setReopening(false)} onDone={onClose} />}
        </>
      )}
    </Sheet>
  );
}

function ReopenDialog({ payout, onClose, onDone }: { payout: PayoutBatch; onClose: () => void; onDone: () => void }) {
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const reopen = useMutation({
    mutationFn: () => api(`/commission-payouts/${payout.id}/reopen`, { method: 'POST', json: { reason: reason.trim() } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['commission-payouts'] });
      void qc.invalidateQueries({ queryKey: ['commission-worksheet'] });
      onClose();
      onDone();
    },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Reopen this payout batch?" description={`${batchPeriod(payout)} · ${plural(payout.agentCount, 'agent')} · ₱${payout.total}`}>
        <div className="space-y-3 text-[13px]">
          <Alert tone="warning">
            Reopening deletes this batch: its {plural(payout.shares, 'share')} become unpaid again, so they can be locked (and paid) again, and their lines can be changed.
            Only reopen a batch that wasn't paid out. This is recorded in the audit log.
          </Alert>
          <Field label="Reason">
            <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Locked before the TPF codes were set" maxLength={500} />
          </Field>
          {reopen.error && <Alert>{reopen.error.message}</Alert>}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose} disabled={reopen.isPending}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={() => reopen.mutate()} disabled={reason.trim().length < 3 || reopen.isPending}>
              <LockOpen className="size-3.5" /> {reopen.isPending ? 'Reopening…' : 'Reopen batch'}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** "Week of Nov 16 to 22, 2026" for a weekly batch, else its month. */
const batchPeriod = (p: PayoutBatch) => (p.period ? `Week of ${p.period.label}` : monthLabel(p.month));
