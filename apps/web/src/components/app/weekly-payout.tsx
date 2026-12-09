/**
 * The weekly payout of Account Specialists (commission worksheet → Weekly (AS)): their unpaid AS commission on lines
 * collected (OR/CR date) Monday to Sunday, from every month of the upload, optionally with earlier unpaid collections.
 * Locking saves a weekly payout batch (Payouts page). docs/commission-rules.md, "Paying out: the payout register".
 */
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { ChevronLeft, ChevronRight, Lock } from 'lucide-react';
import { useState } from 'react';
import { D, addDays, type LockWeeklyDto, type PayoutBatch, type WeeklyPayee, type WeeklyView, type WorksheetLine } from '@ocs/shared';
import { Peso } from '@/components/app/format';
import { AgentCode } from '@/components/app/master-data-ui';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import { Dialog, DialogContent, Sheet } from '@/components/ui/dialog';
import { Alert, Badge, Field, Input } from '@/components/ui/primitives';
import { api } from '@/lib/api';
import { can } from '@/lib/auth';
import { fmtDateTime, plural } from '@/lib/utils';

/**
 * The weekly payout of Account Specialists: their unpaid AS commission of lines collected (OR/CR date) in a week,
 * Monday to Sunday, optionally with earlier unpaid collections. Locking saves a weekly payout batch.
 */
export function WeeklyPayout({ batchId }: { batchId?: string }) {
  const canLock = can('commission:lock');
  const [weekStart, setWeekStart] = useState<string | undefined>();
  const [earlierFrom, setEarlierFrom] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState(false);
  const [openCode, setOpenCode] = useState<string | null>(null);
  const [locked, setLocked] = useState<PayoutBatch | null>(null);
  const params = new URLSearchParams();
  if (batchId) params.set('batchId', batchId);
  if (weekStart) params.set('weekStart', weekStart);
  if (earlierFrom) params.set('collectedFrom', earlierFrom);
  const q = useQuery({ queryKey: ['commission-payouts', 'weekly', params.toString()], queryFn: () => api<WeeklyView>(`/commission-payouts/weekly?${params}`) });
  const v = q.data;
  const move = (days: number) => {
    if (!v) return;
    setWeekStart(addDays(v.week.start, days));
    setSelected(new Set());
  };
  const allChosen = !!v?.payees.length && v.payees.every((p) => selected.has(p.code));
  const chosen = (v?.payees ?? []).filter((p) => selected.has(p.code));
  const earlier = v ? v.collectedFrom < v.week.start : false;
  const cols: ColumnDef<WeeklyPayee>[] = [
    ...(canLock
      ? [
          {
            id: 'pick',
            enableSorting: false,
            header: () => (
              <input
                type="checkbox"
                aria-label="Select every Account Specialist"
                checked={allChosen}
                disabled={!v?.payees.length}
                onChange={() => setSelected(allChosen ? new Set() : new Set(v!.payees.map((p) => p.code)))}
              />
            ),
            cell: ({ row }) => (
              <input
                type="checkbox"
                aria-label={`Select ${row.original.code}`}
                checked={selected.has(row.original.code)}
                onClick={(e) => e.stopPropagation()}
                onChange={() =>
                  setSelected((cur) => {
                    const next = new Set(cur);
                    if (next.has(row.original.code)) next.delete(row.original.code);
                    else next.add(row.original.code);
                    return next;
                  })
                }
              />
            ),
          } satisfies ColumnDef<WeeklyPayee>,
        ]
      : []),
    { header: 'Account Specialist', accessorKey: 'code', cell: ({ row }) => <AgentCode code={row.original.code} /> },
    { header: 'Lines', accessorKey: 'lines', meta: { numeric: true } },
    { header: 'Collected this week', accessorKey: 'thisWeek', meta: { numeric: true }, cell: ({ row }) => <Peso value={row.original.thisWeek} /> },
    ...(earlier
      ? [{ header: 'Earlier, unpaid', accessorKey: 'earlier', meta: { numeric: true }, cell: ({ row }) => <Peso value={row.original.earlier} /> } satisfies ColumnDef<WeeklyPayee>]
      : []),
    { header: 'To pay', accessorKey: 'total', meta: { numeric: true }, cell: ({ row }) => <Peso value={row.original.total} className="font-semibold" /> },
  ];
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => move(-7)} disabled={!v} aria-label="Previous week">
          <ChevronLeft className="size-4" />
        </Button>
        <div className="min-w-56 text-center text-sm font-semibold">{v ? `Week of ${v.week.label}` : '…'}</div>
        <Button size="sm" variant="outline" onClick={() => move(7)} disabled={!v} aria-label="Next week">
          <ChevronRight className="size-4" />
        </Button>
        <label className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
          Also pay earlier unpaid collections from
          <Input
            type="date"
            className="w-40"
            value={earlierFrom}
            max={v ? addDays(v.week.start, -1) : undefined}
            onChange={(e) => (setEarlierFrom(e.target.value), setSelected(new Set()))}
          />
          {earlierFrom && (
            <Button size="sm" variant="ghost" onClick={() => setEarlierFrom('')}>
              Clear
            </Button>
          )}
        </label>
      </div>
      {q.error && <Alert>{q.error.message}</Alert>}
      {v && !v.batch && <Alert tone="info">No deposit collection report is uploaded yet.</Alert>}
      {v?.batch && (
        <>
          <p className="mb-2 text-xs text-muted-foreground">
            Account Specialists' unpaid commission on lines collected (OR/CR date) {v.week.start} to {v.week.end}
            {earlier ? `, and unpaid lines collected from ${v.collectedFrom}` : ''}, from {v.batch.fileName}. Shares already paid, from any batch, aren't included.
          </p>
          {v.latestCollection && v.latestCollection < v.week.end && (
            <Alert tone="warning" className="mb-2">
              This upload's latest collection is {v.latestCollection}: it doesn't cover the whole week yet. Upload a newer deposit collection report before paying it.
            </Alert>
          )}
          {v.heldLines > 0 && (
            <Alert tone="info" className="mb-2">
              {plural(v.heldLines, 'line')} collected in this range {v.heldLines > 1 ? 'are' : 'is'} on hold (exceptions or possibly paid before) and owe nothing yet.
              Once fixed, pay them in a later week with "Also pay earlier unpaid collections".
            </Alert>
          )}
          {!!v.batches.length && (
            <Alert tone="info" className="mb-2">
              Already locked for this week:{' '}
              {v.batches.map((b, i) => (
                <span key={b.id}>
                  {i > 0 && ', '}
                  <Link to="/payouts" className="underline">
                    {plural(b.agentCount, 'agent')} · ₱{b.total} ({fmtDateTime(b.lockedAt)})
                  </Link>
                </span>
              ))}
              .
            </Alert>
          )}
          <div className="mb-2 flex flex-wrap items-center gap-3 text-sm">
            <span>
              To pay: <Peso value={v.total} className="font-semibold" /> · {plural(v.payees.length, 'Account Specialist')}
            </span>
            {canLock && (
              <Button size="sm" className="ml-auto" disabled={!chosen.length} onClick={() => setConfirm(true)}>
                <Lock className="size-3.5" /> Lock {chosen.length ? plural(chosen.length, 'Account Specialist') : ''} for payment
              </Button>
            )}
          </div>
          {locked && (
            <Alert tone="info" className="mb-2">
              Locked for payment: {plural(locked.agentCount, 'Account Specialist')}, <Peso value={locked.total} className="font-semibold" />. Download the weekly
              commission sheet from the{' '}
              <Link to="/payouts" className="underline">
                Payouts
              </Link>{' '}
              page.
            </Alert>
          )}
          <DataTable columns={cols} data={v.payees} loading={q.isLoading || q.isFetching} onRowClick={(p) => setOpenCode(p.code)} />
          <p className="mt-1 text-xs text-muted-foreground">Click an Account Specialist to check their lines for the week.</p>
          {!q.isLoading && !v.payees.length && <p className="mt-2 text-sm text-muted-foreground">Nothing left to pay to Account Specialists for this week.</p>}
        </>
      )}
      {q.isLoading && <p className="text-sm text-muted-foreground">Computing the week…</p>}
      {confirm && v && (
        <WeeklyLockDialog
          view={v}
          payees={chosen}
          onClose={() => setConfirm(false)}
          onLocked={(b) => {
            setSelected(new Set());
            setLocked(b);
          }}
        />
      )}
      {openCode && v?.batch && <WeekLines view={v} code={openCode} onClose={() => setOpenCode(null)} />}
    </>
  );
}

function WeeklyLockDialog({ view: v, payees, onClose, onLocked }: { view: WeeklyView; payees: WeeklyPayee[]; onClose: () => void; onLocked: (b: PayoutBatch) => void }) {
  const qc = useQueryClient();
  const [note, setNote] = useState('');
  const total = payees.reduce((t, p) => t.plus(D(p.total)), D('0'));
  const lock = useMutation({
    mutationFn: () => {
      const body: LockWeeklyDto = {
        batchId: v.batch!.id,
        weekStart: v.week.start,
        collectedFrom: v.collectedFrom < v.week.start ? v.collectedFrom : null,
        codes: payees.map((p) => p.code),
        note: note.trim() || null,
      };
      return api<PayoutBatch>('/commission-payouts/weekly', { method: 'POST', json: body });
    },
    onSuccess: (b) => {
      void qc.invalidateQueries({ queryKey: ['commission-payouts'] });
      void qc.invalidateQueries({ queryKey: ['commission-worksheet'] });
      onClose();
      onLocked(b);
    },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={`Lock the week of ${v.week.label} for payment?`} description={`${plural(payees.length, 'Account Specialist')} · ₱${total.toFixed(2)}`}>
        <div className="space-y-3 text-[13px]">
          <p>
            Saves these Account Specialists' unpaid commission on lines collected {v.collectedFrom} to {v.week.end} as a weekly payout batch. Those shares are then
            paid: they won't be paid again from any upload, month or batch.
          </p>
          <div className="max-h-60 overflow-auto rounded border">
            <table className="w-full text-xs">
              <tbody>
                {payees.map((p) => (
                  <tr key={p.code} className="border-b last:border-0">
                    <td className="px-2 py-1">{p.code}</td>
                    <td className="px-2 py-1 text-right">{plural(p.lines, 'line')}</td>
                    <td className="px-2 py-1 text-right">
                      <Peso value={p.total} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Field label="Note (optional)">
            <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="e.g. Paid Friday" />
          </Field>
          {lock.error && <Alert>{lock.error.message}</Alert>}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose} disabled={lock.isPending}>
              Cancel
            </Button>
            <Button onClick={() => lock.mutate()} disabled={lock.isPending}>
              <Lock className="size-3.5" /> {lock.isPending ? 'Locking…' : 'Lock for payment'}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

type LineState = 'paid' | 'toPay' | 'held' | 'notOwed';
const stateOf = (l: WorksheetLine, code: string): LineState => {
  const p = l.payouts.find((x) => x.role === 'AS' && x.code === code);
  if (p?.paid || l.register?.paid.some((s) => s.role === 'AS' && s.code === code)) return 'paid';
  if (p && D(p.amount).gt(0)) return 'toPay';
  return l.exceptions.length > 0 || (l.register?.possiblyPaid.length ?? 0) > 0 ? 'held' : 'notOwed';
};
const STATE_BADGE: Record<LineState, { tone: 'success' | 'outline' | 'danger' | 'warning'; label: string }> = {
  paid: { tone: 'success', label: 'paid' },
  toPay: { tone: 'outline', label: 'to pay' },
  held: { tone: 'danger', label: 'on hold' },
  notOwed: { tone: 'outline', label: 'nothing owed' },
};

/** An Account Specialist's lines collected in the week (and from the earlier date): what the lock pays, and why not. */
function WeekLines({ view: v, code, onClose }: { view: WeeklyView; code: string; onClose: () => void }) {
  const params = new URLSearchParams({ batchId: v.batch!.id, weekStart: v.week.start, code });
  if (v.collectedFrom < v.week.start) params.set('collectedFrom', v.collectedFrom);
  const q = useQuery({ queryKey: ['commission-payouts', 'weekly-lines', params.toString()], queryFn: () => api<WorksheetLine[]>(`/commission-payouts/weekly/lines?${params}`) });
  const asOf = (l: WorksheetLine) => l.payouts.find((x) => x.role === 'AS' && x.code === code)?.amount ?? l.register?.paid.find((s) => s.role === 'AS' && s.code === code)?.amount ?? null;
  const cols: ColumnDef<WorksheetLine>[] = [
    { header: 'Collected', accessorKey: 'collectionDate', cell: ({ row }) => <span className={row.original.collectionDate < v.week.start ? 'text-muted-foreground' : ''}>{row.original.collectionDate}</span> },
    { header: 'Invoice', accessorKey: 'invoiceNo' },
    { header: 'Customer', accessorKey: 'customerName', meta: { className: 'max-w-[220px] truncate' } },
    { header: 'Product', accessorKey: 'itemDescription', meta: { className: 'max-w-[200px] truncate' } },
    { header: 'Liters', accessorKey: 'liters', meta: { numeric: true } },
    { header: 'AS commission', id: 'amount', meta: { numeric: true }, cell: ({ row }) => <Peso value={asOf(row.original)} /> },
    {
      header: 'Status',
      id: 'state',
      cell: ({ row }) => {
        const s = STATE_BADGE[stateOf(row.original, code)];
        const why = row.original.exceptions.map((e) => e.message).join('; ');
        return (
          <span title={why || undefined}>
            <Badge tone={s.tone}>{s.label}</Badge>
          </span>
        );
      },
    },
  ];
  const counts = (q.data ?? []).reduce<Record<LineState, number>>((c, l) => ({ ...c, [stateOf(l, code)]: c[stateOf(l, code)] + 1 }), { paid: 0, toPay: 0, held: 0, notOwed: 0 });
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()} title={`${code} · week of ${v.week.label}`} description={`Lines collected ${v.collectedFrom} to ${v.week.end} · ${v.batch!.fileName}`} width="max-w-5xl">
      {q.error && <Alert>{q.error.message}</Alert>}
      {q.data && (
        <p className="mb-2 text-[13px] text-muted-foreground">
          {plural(q.data.length, 'line')}: {counts.toPay} to pay, {counts.paid} paid, {counts.held} on hold{counts.notOwed ? `, ${counts.notOwed} with nothing owed` : ''}. Lines on hold are
          fixed on the Lines tab (hover a status to see why).
        </p>
      )}
      <DataTable columns={cols} data={q.data ?? []} loading={q.isLoading} />
    </Sheet>
  );
}
