/**
 * The weekly payout of Account Specialists (commission worksheet → Weekly (AS)): their unpaid AS commission on lines
 * collected (OR/CR date) Monday to Sunday, from every month of the upload, optionally with earlier unpaid collections.
 * Locking saves a weekly payout batch (Payouts page). docs/commission-rules.md, "Paying out: the payout register".
 */
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { ChevronLeft, ChevronRight, Download, FileText, Lock } from 'lucide-react';
import { useState } from 'react';
import { D, addDays, formatDecimal, type LockWeeklyDto, type PayoutBatch, type WeeklyPayee, type WeeklyView, type WorksheetLine } from '@ocs/shared';
import { Peso, Qty } from '@/components/app/format';
import { AgentCode, codeAndName, Pills } from '@/components/app/master-data-ui';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import { Dialog, DialogContent, Sheet } from '@/components/ui/dialog';
import { Alert, Badge, Field, Input } from '@/components/ui/primitives';
import { api, download } from '@/lib/api';
import { can } from '@/lib/auth';
import { cn, fmtDate, fmtDateTime, plural } from '@/lib/utils';

/** The week's file: the upload, the week, the earlier collections asked for, and optionally one Account Specialist. */
function weekFileQuery(v: WeeklyView, code?: string) {
  const q = new URLSearchParams({ batchId: v.batch!.id, weekStart: v.week.start });
  if (v.collectedFrom < v.week.start) q.set('collectedFrom', v.collectedFrom);
  if (code) q.set('code', code);
  return q;
}

/**
 * Download Excel / PDF of the week (paid and to pay, by Account Specialist), or of one Account Specialist's week.
 * The API names the file and prints the names from Settings on "Prepared by" / "Approved by"; the files never hold actual days.
 */
function WeekFileButtons({ view: v, code, size }: { view: WeeklyView; code?: string; size?: 'sm' }) {
  const file = useMutation({
    mutationFn: (format: 'xlsx' | 'pdf') =>
      download(`/commission-payouts/weekly/export.${format}?${weekFileQuery(v, code)}`, `WEEKLY COMMISSION ${v.week.start} to ${v.week.end}${code ? ` - ${code} (AS)` : ''}.${format}`),
  });
  const what = code ? `${code}'s lines for the week` : "the week's Account Specialists, to pay and already paid";
  return (
    <>
      <Button size={size} variant="outline" onClick={() => file.mutate('xlsx')} disabled={file.isPending} title={`Save ${what} as an Excel file (weekly commission layout)`}>
        <Download className="size-3.5" /> {file.isPending && file.variables === 'xlsx' ? 'Preparing…' : code ? 'Excel' : 'Download Excel'}
      </Button>
      <Button size={size} variant="outline" onClick={() => file.mutate('pdf')} disabled={file.isPending} title={`Save ${what} as a PDF to print or send`}>
        <FileText className="size-3.5" /> {file.isPending && file.variables === 'pdf' ? 'Preparing…' : code ? 'PDF' : 'Download PDF'}
      </Button>
      {file.error && <span className="text-xs text-destructive">Couldn’t download the {file.variables === 'pdf' ? 'PDF' : 'Excel'} file: {file.error.message}</span>}
    </>
  );
}

/** A small figure for the week's summary. */
function Figure({ label, children, sub, strong }: { label: string; children: React.ReactNode; sub?: React.ReactNode; strong?: boolean }) {
  return (
    <div className="rounded-lg border border-border bg-card px-3 py-2">
      <div className="text-[11px] text-muted-foreground">{label}</div>
      <div className={strong ? 'text-lg font-semibold' : 'text-[15px] font-medium'}>{children}</div>
      {sub && <div className="text-[11px] text-muted-foreground">{sub}</div>}
    </div>
  );
}

/** "Mon Nov 2" from '2026-11-02'. */
const dayLabel = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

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
    setLocked(null);
  };
  const allChosen = !!v?.payees.length && v.payees.every((p) => selected.has(p.code));
  const chosen = (v?.payees ?? []).filter((p) => selected.has(p.code));
  const chosenTotal = chosen.reduce((t, p) => t.plus(D(p.total)), D('0')).toFixed(2);
  const earlier = v ? v.collectedFrom < v.week.start : false;
  const lockedTotal = (v?.batches ?? []).reduce((t, b) => t.plus(D(b.total)), D('0')).toFixed(2);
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
    {
      header: 'Account Specialist',
      accessorKey: 'code',
      cell: ({ row }) => (
        <span className="font-medium">
          <AgentCode code={row.original.code} names={v?.agentNames} />
        </span>
      ),
    },
    { header: 'Lines', accessorKey: 'lines', meta: { numeric: true } },
    { header: 'Collected this week', accessorKey: 'thisWeek', meta: { numeric: true }, cell: ({ row }) => <Peso value={row.original.thisWeek} /> },
    ...(earlier
      ? [{ header: 'Earlier, unpaid', accessorKey: 'earlier', meta: { numeric: true }, cell: ({ row }) => <Peso value={row.original.earlier} /> } satisfies ColumnDef<WeeklyPayee>]
      : []),
    { header: 'To pay', accessorKey: 'total', meta: { numeric: true }, cell: ({ row }) => <Peso value={row.original.total} className="font-semibold" /> },
    { header: '', id: 'go', enableSorting: false, cell: () => <span className="text-xs text-muted-foreground underline">See lines</span> },
  ];
  return (
    <>
      {/* The week: Monday to Sunday, and whether to add earlier unpaid collections. */}
      <div className="mb-3 flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card px-3 py-2.5">
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => move(-7)} disabled={!v} aria-label="Previous week">
            <ChevronLeft className="size-4" />
          </Button>
          <div className="min-w-56 text-center">
            <div className="text-sm font-semibold">{v ? `Week of ${v.week.label}` : 'Loading the week…'}</div>
            {v && (
              <div className="text-[11px] text-muted-foreground">
                {dayLabel(v.week.start)} to {dayLabel(v.week.end)} · by collection (OR/CR) date
              </div>
            )}
          </div>
          <Button size="sm" variant="outline" onClick={() => move(7)} disabled={!v} aria-label="Next week">
            <ChevronRight className="size-4" />
          </Button>
          {weekStart && (
            <Button size="sm" variant="ghost" onClick={() => (setWeekStart(undefined), setSelected(new Set()))} title="Back to the latest full week this upload covers">
              Latest week
            </Button>
          )}
        </div>
        <label className="ml-auto flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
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
          <div className="mb-3 grid grid-cols-2 gap-2 md:grid-cols-4">
            <Figure label="To pay this week" strong sub={earlier ? <>incl. earlier collections <Peso value={v.earlier} /></> : `${plural(v.payees.length, 'Account Specialist')}`}>
              <Peso value={v.total} />
            </Figure>
            <Figure label="Collected this week" sub="unpaid AS commission">
              <Peso value={v.thisWeek} />
            </Figure>
            <Figure label="Already locked this week" sub={v.batches.length ? `${plural(v.batches.length, 'batch')} · Payouts page` : 'nothing locked yet'}>
              <Peso value={lockedTotal} />
            </Figure>
            <Figure label="On hold" sub={v.heldLines ? 'owe nothing until fixed' : 'no line on hold'}>
              <span className={v.heldLines ? 'text-warning' : undefined}>{plural(v.heldLines, 'line')}</span>
            </Figure>
          </div>
          {v.latestCollection && v.latestCollection < v.week.end && (
            <Alert tone="warning" className="mb-2">
              This upload's latest collection is {fmtDate(v.latestCollection)}: it doesn't cover the whole week yet. Upload a newer deposit collection report before paying it.
            </Alert>
          )}
          {v.heldLines > 0 && (
            <Alert tone="info" className="mb-2">
              {plural(v.heldLines, 'line')} collected in this range {v.heldLines > 1 ? 'are' : 'is'} on hold (exceptions or possibly paid before). Once fixed, pay
              {v.heldLines > 1 ? ' them' : ' it'} in a later week with "Also pay earlier unpaid collections".
            </Alert>
          )}
          {!!v.batches.length && (
            <Alert tone="info" className="mb-2">
              Already locked for this week:{' '}
              {v.batches.map((b, i) => (
                <span key={b.id}>
                  {i > 0 && ', '}
                  <Link to="/payouts" className="underline">
                    {plural(b.agentCount, 'agent')} · ₱{formatDecimal(b.total, 2)} ({fmtDateTime(b.lockedAt)})
                  </Link>
                </span>
              ))}
              .
            </Alert>
          )}
          {locked && (
            <Alert tone="info" className="mb-2">
              Locked for payment: {plural(locked.agentCount, 'Account Specialist')}, <Peso value={locked.total} className="font-semibold" />. The weekly commission sheet of
              the batch is on the{' '}
              <Link to="/payouts" className="underline">
                Payouts
              </Link>{' '}
              page.
            </Alert>
          )}
          {/* Actions: what is selected, lock it; the week's files. */}
          <div className={cn('sticky top-0 z-10 mb-2 flex flex-wrap items-center gap-2 rounded-md px-3 py-2 text-[13px]', chosen.length ? 'border border-primary/30 bg-accent shadow-sm' : 'border border-border bg-card')}>
            {canLock ? (
              chosen.length ? (
                <span className="font-medium text-primary">
                  {plural(chosen.length, 'Account Specialist')} selected · to pay <Peso value={chosenTotal} />
                </span>
              ) : (
                <span className="text-muted-foreground">Tick the Account Specialists to pay, then lock them. Click a row to check their lines first.</span>
              )
            ) : (
              <span className="text-muted-foreground">Click a row to see an Account Specialist's lines for the week.</span>
            )}
            <span className="ml-auto flex flex-wrap items-center gap-2">
              <WeekFileButtons view={v} size="sm" />
              {canLock && (
                <Button size="sm" disabled={!chosen.length} onClick={() => setConfirm(true)}>
                  <Lock className="size-3.5" /> Lock for payment
                </Button>
              )}
            </span>
          </div>
          <DataTable
            columns={cols}
            data={v.payees}
            loading={q.isLoading || q.isFetching}
            onRowClick={(p) => setOpenCode(p.code)}
            empty="Nothing left to pay to Account Specialists for this week."
          />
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
                    <td className="px-2 py-1">{codeAndName(v.agentNames, p.code)}</td>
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
  paid: { tone: 'success', label: 'Paid' },
  toPay: { tone: 'warning', label: 'To pay' },
  held: { tone: 'danger', label: 'On hold' },
  notOwed: { tone: 'outline', label: 'Nothing owed' },
};

/** An Account Specialist's lines collected in the week (and from the earlier date): what the lock pays, and why not. */
function WeekLines({ view: v, code, onClose }: { view: WeeklyView; code: string; onClose: () => void }) {
  const [show, setShow] = useState<'all' | LineState>('all');
  const params = new URLSearchParams({ batchId: v.batch!.id, weekStart: v.week.start, code });
  if (v.collectedFrom < v.week.start) params.set('collectedFrom', v.collectedFrom);
  const q = useQuery({ queryKey: ['commission-payouts', 'weekly-lines', params.toString()], queryFn: () => api<WorksheetLine[]>(`/commission-payouts/weekly/lines?${params}`) });
  const asOf = (l: WorksheetLine) => l.payouts.find((x) => x.role === 'AS' && x.code === code)?.amount ?? l.register?.paid.find((s) => s.role === 'AS' && s.code === code)?.amount ?? null;
  const all = q.data ?? [];
  const lines = all.filter((l) => show === 'all' || stateOf(l, code) === show);
  const counts = all.reduce<Record<LineState, number>>((c, l) => ({ ...c, [stateOf(l, code)]: c[stateOf(l, code)] + 1 }), { paid: 0, toPay: 0, held: 0, notOwed: 0 });
  const sumOf = (s: LineState) => all.filter((l) => stateOf(l, code) === s).reduce((t, l) => t.plus(D(asOf(l) ?? '0')), D('0')).toFixed(2);
  const cols: ColumnDef<WorksheetLine>[] = [
    {
      header: 'Collected',
      accessorKey: 'collectionDate',
      cell: ({ row }) => (
        <span className="flex flex-col whitespace-nowrap leading-tight">
          {fmtDate(row.original.collectionDate)}
          {row.original.collectionDate < v.week.start && <span className="text-[11px] text-muted-foreground">earlier</span>}
        </span>
      ),
    },
    {
      header: 'Customer / invoice',
      accessorKey: 'customerName',
      cell: ({ row }) => {
        const l = row.original;
        return (
          <span className="flex max-w-[380px] flex-col leading-tight">
            <span className="truncate font-medium" title={l.customerName}>
              {l.customerName}
            </span>
            <span className="truncate text-[11px] text-muted-foreground" title={l.itemDescription}>
              {l.invoiceNo} · {l.itemDescription}
            </span>
            {stateOf(l, code) === 'held' && (
              <span className="text-[11px] text-warning">
                {l.exceptions.map((e) => e.message).join('; ') || 'Possibly paid before: confirm on the Lines tab'}
              </span>
            )}
          </span>
        );
      },
    },
    { header: 'Volume', accessorKey: 'liters', meta: { numeric: true }, cell: ({ row }) => <Qty value={row.original.liters} /> },
    { header: 'AS commission', id: 'amount', meta: { numeric: true }, cell: ({ row }) => <Peso value={asOf(row.original)} className="font-semibold" /> },
    {
      header: 'Status',
      id: 'state',
      cell: ({ row }) => {
        const s = STATE_BADGE[stateOf(row.original, code)];
        return <Badge tone={s.tone}>{s.label}</Badge>;
      },
    },
  ];
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()} title={`${codeAndName(v.agentNames, code)} · week of ${v.week.label}`} description={`Lines collected ${fmtDate(v.collectedFrom)} to ${fmtDate(v.week.end)} · ${v.batch!.fileName}`} width="max-w-5xl">
      {q.error && <Alert>{q.error.message}</Alert>}
      <div className="mb-3 flex flex-wrap items-start gap-2">
        <div className="grid flex-1 grid-cols-2 gap-2 sm:grid-cols-3">
          <Figure label="To pay" strong sub={plural(counts.toPay, 'line')}>
            <Peso value={sumOf('toPay')} />
          </Figure>
          <Figure label="Already paid" sub={plural(counts.paid, 'line')}>
            <Peso value={sumOf('paid')} />
          </Figure>
          <Figure label="On hold" sub="pays nothing until fixed">
            <span className={counts.held ? 'text-warning' : undefined}>{plural(counts.held, 'line')}</span>
          </Figure>
        </div>
        <span className="flex flex-wrap items-center gap-1.5">
          <WeekFileButtons view={v} code={code} size="sm" />
        </span>
      </div>
      <div className="mb-2 flex flex-wrap items-center gap-3">
        <Pills
          value={show}
          onChange={setShow}
          options={[
            ['all', `All (${all.length})`],
            ['toPay', `To pay (${counts.toPay})`],
            ['paid', `Paid (${counts.paid})`],
            ['held', `On hold (${counts.held})`],
            ...(counts.notOwed ? ([['notOwed', `Nothing owed (${counts.notOwed})`]] as const) : []),
          ]}
        />
        <span className="ml-auto text-xs text-muted-foreground">Files list what is to pay and already paid; lines on hold are fixed on the Lines tab.</span>
      </div>
      <DataTable columns={cols} data={lines} loading={q.isLoading} maxHeight="calc(100vh - 260px)" empty="No line." />
    </Sheet>
  );
}
