import { createFileRoute, Link } from '@tanstack/react-router';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { AlertTriangle, Coins, Download, FileText, Lock, Search, Users } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  COMMISSION_CODE_LABELS,
  COMMISSION_COMPONENT_LABELS,
  COMMISSION_COMPONENTS,
  ROLE_COMPONENTS,
  type CommissionComponent,
  type ComponentAmounts,
  D,
  COMMISSION_TERM_LABELS,
  DISCOUNT_KEYS,
  WORKSHEET_EXCEPTIONS,
  formatDecimal,
  salesStructureLabel,
  type DiscountKey,
  type LockPayoutDto,
  type PayeeRef,
  type PayoutBatch,
  type WorksheetPayeeRole,
  paidShareChanged,
  possiblyPaidHeld,
  payeeKey,
  WEEKLY_PAID_ROLES,
  type SetWorksheetInputsDto,
  type WorksheetLine,
  type WorksheetPayeeTotal,
  type WorksheetView,
} from '@ocs/shared';
import { WeeklyPayout } from '@/components/app/weekly-payout';
import { Peso, Qty } from '@/components/app/format';
import { AgentCode, Pills, Tabs } from '@/components/app/master-data-ui';
import { StatTile } from '@/components/app/stat-tile';
import { Button } from '@/components/ui/button';
import { DataTable, Pager } from '@/components/ui/data-table';
import { Dialog, DialogContent, Sheet } from '@/components/ui/dialog';
import { Alert, Badge, Field, Input, PageHeader, Select } from '@/components/ui/primitives';
import { api, download } from '@/lib/api';
import { can } from '@/lib/auth';
import { fmtDate, fmtDateTime, monthLabel, plural } from '@/lib/utils';

type Tab = 'agents' | 'weekly' | 'lines';
/** ?month=YYYY-MM&batchId=…&tab=weekly open a given month or tab (links from the Payouts page). */
export const Route = createFileRoute('/_app/commission')({
  component: WorksheetPage,
  validateSearch: (s: Record<string, unknown>): { month?: string; batchId?: string; tab?: Tab } => ({
    month: typeof s.month === 'string' && /^d{4}-d{2}$/.test(s.month) ? s.month : undefined,
    batchId: typeof s.batchId === 'string' ? s.batchId : undefined,
    tab: s.tab === 'weekly' || s.tab === 'lines' || s.tab === 'agents' ? s.tab : undefined,
  }),
});

const PAGE = 200;
type Filter = 'all' | 'held' | 'resolved' | 'paying' | 'manual' | 'cm' | 'paidBefore' | 'possiblyPaid' | 'carried';
const hasCm = (l: WorksheetLine) => (l.creditMemos?.length ?? 0) > 0;
const paidBefore = (l: WorksheetLine) => l.register?.paid.some((s) => !s.here) ?? false;
const isPaid = (l: WorksheetLine, role: WorksheetPayeeRole) => !!l.payouts.find((p) => p.role === role)?.paid;
const DISCOUNT_LABELS: Record<DiscountKey, string> = { DR_ONLY: 'DR ONLY (6%)', PREPAID: 'PREPAID (3%)', MOQ: 'MOQ (1.5%)', FCL: 'FCL (1.5%)', REGULAR_FCL: 'REGULAR FCL (3%)' };
const ROLE_LABELS = { AS: 'Account Specialist', SS: 'Sales Specialist', SM: 'Sales Manager', TP: 'Third party (TP)', SC: 'Special commission' } as const;

/** What a Download button asks for: the month, or one agent code's lines and total (payee). */
interface FileRequest {
  format: 'xlsx' | 'pdf';
  batchId: string;
  month: string;
  payee?: { role: WorksheetPayeeRole; code: string };
}

/** Download Excel / PDF. The API names the file; it never has the days to collect. */
function useWorksheetFile() {
  return useMutation({
    mutationFn: ({ format, batchId, month, payee }: FileRequest) => {
      const q = new URLSearchParams({ batchId, month, ...(payee ? { role: payee.role, code: payee.code } : {}) });
      const name = payee ? `COMMISSION ${month} - ${payee.code} (${payee.role}).${format}` : `COMMISSION WORKSHEET ${month}.${format}`;
      return download(`/commission-worksheet/export.${format}?${q}`, name);
    },
  });
}

function WorksheetPage() {
  const search = Route.useSearch();
  const [batchId, setBatchId] = useState<string | undefined>(search.batchId);
  const [month, setMonth] = useState<string | undefined>(search.month);
  const [tab, setTab] = useState<Tab>(search.tab ?? 'agents');
  const params = new URLSearchParams();
  if (batchId) params.set('batchId', batchId);
  if (month) params.set('month', month);
  const ws = useQuery({
    queryKey: ['commission-worksheet', batchId ?? null, month ?? null],
    queryFn: () => api<WorksheetView>(`/commission-worksheet${params.size ? `?${params}` : ''}`),
    placeholderData: keepPreviousData,
  });
  const v = ws.data;
  const canWrite = can('commission:write');
  // Download Excel / PDF: the upload and month shown (totals by agent code, then every line).
  const file = useWorksheetFile();
  const save = (format: FileRequest['format']) => v?.batch && v.month && file.mutate({ format, batchId: v.batch.id, month: v.month });
  const saving = (format: FileRequest['format']) => file.isPending && file.variables.format === format;
  const cantSave = !v?.batch || !v.month || v.summary.lines === 0 || file.isPending || ws.isFetching;

  return (
    <>
      <PageHeader
        title="Commission worksheet"
        description={
          <>
            Finance's Commission Computation sheet, computed from the deposit collection report and the{' '}
            <Link to="/master-data" className="underline">
              commission master data
            </Link>
            . Each line uses the customer, pricelist and rules in force on its invoice date. Commission is totalled by agent code.{' '}
            <b className="text-foreground">Download Excel</b> or <b className="text-foreground">Download PDF</b> saves the month shown: the totals by
            agent code and every line, without the days to collect. It ends with lines to sign: Prepared by, with the name on your
            account (an Admin sets it on the Users page; without one the line is blank), and Approved by. To save one agent code's lines, click the agent code.
          </>
        }
        actions={
          v && v.uploads.length > 0 ? (
            <>
              <Select
                value={v.batch?.id ?? ''}
                onChange={(e) => {
                  setBatchId(e.target.value);
                  setMonth(undefined);
                }}
                className="w-80"
                aria-label="Deposit collection upload"
              >
                {v.uploads.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.fileName} · {fmtDateTime(u.createdAt)}
                  </option>
                ))}
              </Select>
              <Select value={v.month ?? ''} onChange={(e) => setMonth(e.target.value)} className="w-44" aria-label="Month">
                {v.months.map((m) => (
                  <option key={m.month} value={m.month}>
                    {monthLabel(m.month)} · {m.lines.toLocaleString()}
                  </option>
                ))}
              </Select>
              {v.payouts.length > 0 && (
                <Link to="/payouts" title="Payout batches locked from this month">
                  <Badge tone="primary" className="h-7 gap-1 px-2">
                    <Lock className="size-3" /> {plural(v.payouts.length, 'payout batch')}
                  </Badge>
                </Link>
              )}
              <Button
                variant="outline"
                onClick={() => save('xlsx')}
                disabled={cantSave}
                title="Save this month as an Excel file: a sheet of totals by agent code and a sheet of every line"
              >
                <Download />
                {saving('xlsx') ? 'Preparing…' : 'Download Excel'}
              </Button>
              <Button
                variant="outline"
                onClick={() => save('pdf')}
                disabled={cantSave}
                title="Save this month as a PDF to print or send: the totals by agent code, then every line"
              >
                <FileText />
                {saving('pdf') ? 'Preparing…' : 'Download PDF'}
              </Button>
            </>
          ) : null
        }
      />
      {ws.error && <Alert>{ws.error.message}</Alert>}
      {v && v.register.possiblyPaidLines > 0 && (
        <Alert tone="warning" className="mb-3">
          {plural(v.register.possiblyPaidLines, 'line')} may already have been paid: a share was paid on a line with the same invoice no., item and role but
          different details, which isn't in this upload any more (ERIC6 may have changed it). Those shares are held. Check each line (filter "Possibly paid") and
          confirm if it isn't the same line.
        </Alert>
      )}
      {v && v.register.paidElsewhereLines > 0 && (
        <Alert tone="info" className="mb-3">
          {plural(v.register.paidElsewhereLines, 'line')} of this month {v.register.paidElsewhereLines > 1 ? 'have' : 'has'} a share already paid from another month: that share
          isn't paid again here (filter "Paid before").
          {v.register.changedSincePaidLines > 0 &&
            ` On ${plural(v.register.changedSincePaidLines, 'line')} a paid share is computed differently now (amount or agent); the difference isn't paid (open question 63).`}
        </Alert>
      )}
      {file.error && (
        <Alert>
          Couldn’t download the {file.variables?.format === 'pdf' ? 'PDF' : 'Excel'} file: {file.error.message}
        </Alert>
      )}
      {v && !v.batch && (
        <Alert tone="info">
          No deposit collection report yet. Upload ERIC6's report on the{' '}
          <Link to="/imports" className="underline">
            Imports
          </Link>{' '}
          page.
        </Alert>
      )}
      {v?.batch && (
        <>
          {(v.setup.customers === 0 || v.setup.pricelists === 0) && (
            <Alert tone="warning" className="mb-3">
              {v.setup.customers === 0 ? 'No customers yet. ' : ''}
              {v.setup.pricelists === 0 ? 'No channel pricelist yet. ' : ''}
              Import them from Finance's commission workbook on the{' '}
              <Link to="/master-data" className="underline">
                Master data import
              </Link>{' '}
              page; until then every line is on hold.
            </Alert>
          )}
          <div className="mb-3 grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
            <StatTile label="Total commission" value={<Peso value={v.summary.total} />} sub={`${plural(v.summary.lines, 'line')} · paid ${formatDecimal(v.summary.paid, 2)} · to pay ${formatDecimal(D(v.summary.total).minus(D(v.summary.paid)).toFixed(2), 2)}`} icon={Coins} />
            <StatTile label="Account Specialists" value={<Peso value={v.summary.byRole.AS} />} sub={<Breakdown parts={roleTotals(v, 'AS')} />} />
            <StatTile label="Sales Specialists" value={<Peso value={v.summary.byRole.SS} />} sub={<Breakdown parts={roleTotals(v, 'SS')} />} />
            <StatTile label="Sales Managers" value={<Peso value={v.summary.byRole.SM} />} sub={<Breakdown parts={roleTotals(v, 'SM')} />} />
            <StatTile label="TP and SC" value={<Peso value={D(v.summary.byRole.TP).plus(D(v.summary.byRole.SC)).toFixed(2)} />} sub={`TP ${formatDecimal(v.summary.byRole.TP, 2)} · SC ${formatDecimal(v.summary.byRole.SC, 2)}`} icon={Users} />
            <StatTile
              label="On hold"
              value={v.summary.exceptionLines.toLocaleString()}
              sub={v.summary.resolvedLines ? `Paying nothing until fixed · ${v.summary.resolvedLines} resolved` : 'Lines paying nothing until fixed'}
              icon={AlertTriangle}
              status={v.summary.exceptionLines ? { tone: 'warning', label: 'Fix data' } : { tone: 'good', label: 'None' }}
            />
          </div>
          {v.summary.exceptions.length > 0 && (
            <Alert tone="warning" className="mb-3">
              <div className="mb-1 font-medium">On hold, never guessed. Fix the data and the worksheet updates:</div>
              <ul className="list-disc pl-5">
                {v.summary.exceptions.map((e) => (
                  <li key={e.code}>
                    {WORKSHEET_EXCEPTIONS[e.code]}: {plural(e.lines, 'line')}
                    {e.code === 'CUSTOMER_NOT_IN_LIST' || e.code === 'CUSTOMER_INCOMPLETE' ? (
                      <>
                        {' '}
                        (
                        <Link to="/customers" className="underline">
                          Customers
                        </Link>
                        )
                      </>
                    ) : e.code === 'MISSING_PRICELIST_PRICE' ? (
                      <>
                        {' '}
                        (
                        <Link to="/pricelists" className="underline">
                          Channel pricelists
                        </Link>
                        )
                      </>
                    ) : null}
                  </li>
                ))}
              </ul>
            </Alert>
          )}
          <Tabs
            value={tab}
            onChange={setTab}
            tabs={[
              ['agents', `By agent (${v.summary.payees.length})`],
              ['weekly', 'Weekly (AS)'],
              ['lines', `Lines (${v.summary.lines.toLocaleString()})`],
            ]}
          />
          {tab === 'agents' && <AgentsTable view={v} canLock={can('commission:lock')} onWeekly={() => setTab('weekly')} />}
          {tab === 'weekly' && <WeeklyPayout batchId={v.batch?.id} />}
          {tab === 'lines' && <LinesTable view={v} canWrite={canWrite} />}
        </>
      )}
    </>
  );
}

/** Lines with any of Finance's manual columns set. */
const hasManual = (l: WorksheetLine) => !!l.tpfNo || !!l.scCode || (!!l.overrides && (l.overrides.creditApproved != null || Object.keys(l.overrides.discounts ?? {}).length > 0 || !!l.overrides.srpPerLiter || !!l.overrides.noPriceCommission || !!l.overrides.cmDeduction));

function useSaveInputs(onSaved?: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (dto: SetWorksheetInputsDto) => api<{ updated: number }>('/commission-worksheet/lines', { method: 'PATCH', json: dto }),
    onSuccess: () => {
      onSaved?.();
      void qc.invalidateQueries({ queryKey: ['commission-worksheet'] });
    },
  });
}

/** A role's month total by commission type (from the per-agent totals). */
function roleTotals(v: WorksheetView, role: WorksheetPayeeTotal['role']): ComponentAmounts {
  const out: Partial<Record<CommissionComponent, ReturnType<typeof D>>> = {};
  for (const p of v.summary.payees) {
    if (p.role !== role) continue;
    for (const [c, amt] of Object.entries(p.components) as [CommissionComponent, string][]) out[c] = (out[c] ?? D('0')).plus(D(amt));
  }
  return Object.fromEntries(ROLE_COMPONENTS[role].map((c) => [c, (out[c] ?? D('0')).toFixed(2)])) as ComponentAmounts;
}

const SHORT: Record<CommissionComponent, string> = { VOLUME: 'Volume', PRICE: 'Price', LESS_TP: 'Less TP', FLOOR: 'Floor', SASI: 'SASI', AMSI: 'AMSI', TP: 'TP', SC: 'SC' };

/** "Volume ₱1,234.00 · Price ₱567.00 …", skipping types that are zero (except the first). */
function Breakdown({ parts }: { parts: ComponentAmounts }) {
  const entries = (Object.entries(parts) as [CommissionComponent, string][]).filter(([, a], i) => i === 0 || !D(a).isZero());
  return (
    <span className="flex flex-wrap gap-x-2">
      {entries.map(([c, a]) => (
        <span key={c} className="whitespace-nowrap" title={COMMISSION_COMPONENT_LABELS[c]}>
          {SHORT[c]} <Peso value={a} />
        </span>
      ))}
    </span>
  );
}

/** One column per commission type, for the types the given roles can be paid. */
function componentColumns<T>(roles: readonly WorksheetPayeeTotal['role'][], get: (row: T) => ComponentAmounts): ColumnDef<T>[] {
  const comps = COMMISSION_COMPONENTS.filter((c) => roles.some((r) => ROLE_COMPONENTS[r].includes(c)));
  return comps.map((c) => ({
    header: SHORT[c],
    id: `c-${c}`,
    meta: { numeric: true },
    sortingFn: (a, b) => D(get(a.original)[c] ?? '0').comparedTo(D(get(b.original)[c] ?? '0')),
    cell: ({ row }) => {
      const amt = get(row.original)[c];
      return amt && !D(amt).isZero() ? <Peso value={amt} /> : <span className="text-muted-foreground">—</span>;
    },
  }));
}

const toPay = (p: WorksheetPayeeTotal) => D(p.amount).minus(D(p.paidAmount));
type AgentStatus = 'all' | 'toPay' | 'paid';

/** Account Specialists are paid weekly (Weekly (AS) tab), never from a month. */
const weeklyOnly = (p: WorksheetPayeeTotal) => WEEKLY_PAID_ROLES.includes(p.role);

function AgentsTable({ view, canLock, onWeekly }: { view: WorksheetView; canLock: boolean; onWeekly: () => void }) {
  const [q, setQ] = useState('');
  const [role, setRole] = useState<'all' | WorksheetPayeeTotal['role']>('all');
  const [status, setStatus] = useState<AgentStatus>('all');
  const [open, setOpen] = useState<WorksheetPayeeTotal | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [locking, setLocking] = useState(false);
  const rows = view.summary.payees.filter(
    (p) =>
      (role === 'all' || p.role === role) &&
      (!q || p.code.includes(q.trim().toUpperCase())) &&
      (status === 'all' || (status === 'toPay' ? toPay(p).gt(0) : toPay(p).isZero() && D(p.paidAmount).gt(0))),
  );
  const payable = rows.filter((p) => toPay(p).gt(0) && !weeklyOnly(p));
  const chosen = view.summary.payees.filter((p) => selected.has(payeeKey(p)) && toPay(p).gt(0) && !weeklyOnly(p));
  const allChosen = payable.length > 0 && payable.every((p) => selected.has(payeeKey(p)));
  const toggle = (k: string) => setSelected((s) => (s.has(k) ? (s.delete(k), new Set(s)) : new Set(s).add(k)));
  const toPayTotal = (list: WorksheetPayeeTotal[]) => list.reduce((t, p) => t.plus(toPay(p)), D('0')).toFixed(2);
  const cols: ColumnDef<WorksheetPayeeTotal>[] = [
    ...(canLock
      ? [
          {
            id: 'pick',
            enableSorting: false,
            header: () => (
              <input
                type="checkbox"
                aria-label="Select every agent with something to pay"
                checked={allChosen}
                disabled={!payable.length}
                onChange={() => setSelected(allChosen ? new Set() : new Set(payable.map(payeeKey)))}
              />
            ),
            cell: ({ row }) => (
              <input
                type="checkbox"
                aria-label={`Select ${row.original.code}`}
                title={weeklyOnly(row.original) ? 'Account Specialists are paid weekly: use the Weekly (AS) tab' : undefined}
                disabled={!toPay(row.original).gt(0) || weeklyOnly(row.original)}
                checked={selected.has(payeeKey(row.original))}
                onClick={(e) => e.stopPropagation()}
                onChange={() => toggle(payeeKey(row.original))}
              />
            ),
          } satisfies ColumnDef<WorksheetPayeeTotal>,
        ]
      : []),
    { header: 'Agent code', accessorKey: 'code', cell: ({ row }) => <AgentCode code={row.original.code} /> },
    { header: 'Paid as', accessorKey: 'role', cell: ({ row }) => `${row.original.role} · ${ROLE_LABELS[row.original.role]}` },
    { header: 'Lines', accessorKey: 'lines', meta: { numeric: true } },
    ...componentColumns<WorksheetPayeeTotal>(role === 'all' ? ['AS', 'SS', 'SM', 'TP', 'SC'] : [role], (p) => p.components),
    { header: 'Total', accessorKey: 'amount', meta: { numeric: true }, sortingFn: (a, b) => D(a.original.amount).comparedTo(D(b.original.amount)), cell: ({ row }) => <Peso value={row.original.amount} className="font-semibold" /> },
    {
      header: 'Paid',
      id: 'paid',
      meta: { numeric: true },
      sortingFn: (a, b) => D(a.original.paidAmount).comparedTo(D(b.original.paidAmount)),
      cell: ({ row }) => (D(row.original.paidAmount).gt(0) ? <Peso value={row.original.paidAmount} /> : <span className="text-muted-foreground">—</span>),
    },
    {
      header: 'To pay',
      id: 'toPay',
      meta: { numeric: true },
      sortingFn: (a, b) => toPay(a.original).comparedTo(toPay(b.original)),
      cell: ({ row }) => (toPay(row.original).gt(0) ? <Peso value={toPay(row.original).toFixed(2)} className="font-medium" /> : <span className="text-muted-foreground">—</span>),
    },
    {
      header: '',
      id: 'status',
      cell: ({ row }) =>
        toPay(row.original).isZero() && D(row.original.paidAmount).gt(0) ? (
          <Badge tone="success" className="gap-1">
            <Lock className="size-3" /> paid
          </Badge>
        ) : D(row.original.paidAmount).gt(0) ? (
          <Badge tone="primary" title={`${row.original.paidLines} of ${row.original.lines} lines paid`}>
            part paid
          </Badge>
        ) : null,
    },
  ];
  return (
    <>
      <div className="mb-2 flex flex-wrap items-center gap-3">
        <div className="relative w-64">
          <Search className="absolute left-2 top-2 size-3.5 text-muted-foreground" />
          <Input className="pl-7" placeholder="Agent code" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <Pills
          value={role}
          onChange={setRole}
          options={[
            ['all', 'All'],
            ['AS', 'AS'],
            ['SS', 'SS'],
            ['SM', 'SM'],
            ['TP', 'TP'],
            ['SC', 'SC'],
          ]}
        />
        <Pills
          value={status}
          onChange={setStatus}
          options={[
            ['all', 'Any'],
            ['toPay', 'To pay'],
            ['paid', 'Paid'],
          ]}
        />
        <span className="ml-auto text-xs text-muted-foreground">Click an agent code to see the lines behind the amount and save them as Excel or PDF.</span>
      </div>
      {canLock && rows.some(weeklyOnly) && (
        <Alert tone="info" className="mb-2">
          Account Specialists are paid <b>weekly</b>, Monday to Sunday by collection date: lock them on the{' '}
          <button className="font-medium underline" onClick={onWeekly}>
            Weekly (AS)
          </button>{' '}
          tab. Here you lock SS, SM, TP and SC for the month.
        </Alert>
      )}
      {canLock && chosen.length > 0 && (
        <div className="mb-2 flex flex-wrap items-center gap-2 rounded-md border border-primary/30 bg-accent px-3 py-2 text-[13px]">
          <span className="font-medium text-primary">
            {plural(chosen.length, 'agent')} selected · to pay <Peso value={toPayTotal(chosen)} />
          </span>
          <Button size="sm" className="ml-auto" onClick={() => setLocking(true)}>
            <Lock className="size-3.5" /> Lock for payment
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            Unselect
          </Button>
        </div>
      )}
      <DataTable columns={cols} data={rows} onRowClick={setOpen} empty="Nobody is paid this month." />
      {open && <AgentLines payee={open} view={view} onClose={() => setOpen(null)} />}
      {locking && (
        <LockDialog
          view={view}
          payees={chosen}
          onClose={() => setLocking(false)}
          onLocked={() => {
            setLocking(false);
            setSelected(new Set());
          }}
        />
      )}
    </>
  );
}

/** The lines behind one agent's total; click a line for how it was computed. */
function AgentLines({ payee, view, onClose }: { payee: WorksheetPayeeTotal; view: WorksheetView; onClose: () => void }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const lines = view.lines.flatMap((l) => {
    const p = l.payouts.find((x) => x.role === payee.role && x.code === payee.code);
    return p ? [{ line: l, amount: p.amount, components: p.components, paid: p.paid }] : [];
  });
  type Row = (typeof lines)[number];
  const cols: ColumnDef<Row>[] = [
    { header: 'Collected', id: 'c', cell: ({ row }) => fmtDate(row.original.line.collectionDate) },
    { header: 'Invoice', id: 'i', cell: ({ row }) => row.original.line.invoiceNo },
    { header: 'Customer', id: 'cu', meta: { className: 'max-w-[200px] truncate' }, cell: ({ row }) => row.original.line.customerName },
    { header: 'Item', id: 'it', cell: ({ row }) => row.original.line.itemNumber },
    { header: 'Liters', id: 'l', meta: { numeric: true }, cell: ({ row }) => <Qty value={row.original.line.liters} /> },
    { header: 'Term', id: 't', cell: ({ row }) => COMMISSION_TERM_LABELS[row.original.line.term] },
    ...componentColumns<Row>([payee.role], (r) => r.components),
    { header: 'Total', id: 'a', meta: { numeric: true }, cell: ({ row }) => <Peso value={row.original.amount} className="font-semibold" /> },
    {
      header: '',
      id: 'p',
      cell: ({ row }) =>
        row.original.paid ? (
          <Badge tone="success" className="gap-1" title={`Locked ${fmtDateTime(row.original.paid.lockedAt)}`}>
            <Lock className="size-3" /> paid
          </Badge>
        ) : null,
    },
  ];
  const open = view.lines.find((l) => l.id === openId) ?? null;
  // This agent code's lines and total, as Excel or PDF (e.g. to send to them).
  const file = useWorksheetFile();
  const save = (format: FileRequest['format']) =>
    view.batch && view.month && file.mutate({ format, batchId: view.batch.id, month: view.month, payee: { role: payee.role, code: payee.code } });
  const saving = (format: FileRequest['format']) => file.isPending && file.variables.format === format;
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()} title={`${payee.code} · ${ROLE_LABELS[payee.role]}`} description={`${plural(lines.length, 'line')} · ${monthLabel(view.month ?? '')}`} width="max-w-4xl">
      <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px]">
        <span>
          Total: <Peso value={payee.amount} className="font-semibold" />
        </span>
        <span>
          Paid: <Peso value={payee.paidAmount} /> · to pay: <Peso value={toPay(payee).toFixed(2)} className="font-medium" />
        </span>
        <span className="text-muted-foreground">
          <Breakdown parts={Object.fromEntries(ROLE_COMPONENTS[payee.role].map((c) => [c, payee.components[c] ?? '0.00'])) as ComponentAmounts} />
        </span>
        <span className="ml-auto flex gap-1.5">
          <Button size="sm" variant="outline" onClick={() => save('xlsx')} disabled={file.isPending} title={`Save ${payee.code}'s lines and total as an Excel file`}>
            <Download />
            {saving('xlsx') ? 'Preparing…' : 'Excel'}
          </Button>
          <Button size="sm" variant="outline" onClick={() => save('pdf')} disabled={file.isPending} title={`Save ${payee.code}'s lines and total as a PDF, to print or send`}>
            <FileText />
            {saving('pdf') ? 'Preparing…' : 'PDF'}
          </Button>
        </span>
      </div>
      <p className="mb-2 text-xs text-muted-foreground">
        <b className="text-foreground">Excel</b> or <b className="text-foreground">PDF</b> saves only {payee.code}'s lines and total for{' '}
        {monthLabel(view.month ?? '')}, without the days to collect, so you can print it or send it to them. It ends with lines to
        sign: Prepared by, with your account's name on it, and Approved by.
      </p>
      {file.error && (
        <Alert className="mb-2">
          Couldn’t download the {file.variables?.format === 'pdf' ? 'PDF' : 'Excel'} file: {file.error.message}
        </Alert>
      )}
      <DataTable columns={cols} data={lines} onRowClick={(r) => setOpenId(r.line.id)} maxHeight="calc(100vh - 200px)" />
      {open && <LineDetail line={open} view={view} onClose={() => setOpenId(null)} />}
    </Sheet>
  );
}

function LinesTable({ view, canWrite }: { view: WorksheetView; canWrite: boolean }) {
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [openId, setOpenId] = useState<string | null>(null);

  const rows = useMemo(() => {
    const k = q.trim().toUpperCase();
    return view.lines.filter((l) => {
      if (filter === 'held' && !(l.exceptions.length && !l.resolution)) return false;
      if (filter === 'resolved' && !(l.exceptions.length && l.resolution)) return false;
      if (filter === 'paying' && !l.payouts.length) return false;
      if (filter === 'manual' && !hasManual(l)) return false;
      if (filter === 'cm' && !hasCm(l)) return false;
      if (filter === 'paidBefore' && !paidBefore(l)) return false;
      if (filter === 'possiblyPaid' && !possiblyPaidHeld(l)) return false;
      if (filter === 'carried' && !l.carriedFrom) return false;
      if (!k) return true;
      return [l.customerName, l.invoiceNo, l.itemNumber, l.itemDescription, l.asCode, l.ssCode, l.smCode, l.tpfNo, l.scCode].some((s) => s?.toUpperCase().includes(k));
    });
  }, [view.lines, q, filter]);
  const shown = rows.slice((page - 1) * PAGE, page * PAGE);
  const ids = [...selected];
  const toggle = (id: string) => setSelected((s) => (s.has(id) ? (s.delete(id), new Set(s)) : new Set(s).add(id)));
  const allShown = shown.length > 0 && shown.every((l) => selected.has(l.id));
  const allRows = rows.length > 0 && rows.every((l) => selected.has(l.id));

  const cols: ColumnDef<WorksheetLine>[] = [
    ...(canWrite
      ? [
          {
            id: 'pick',
            enableSorting: false,
            header: () => (
              <input
                type="checkbox"
                aria-label="Select the lines on this page"
                checked={allShown}
                onChange={() => setSelected((s) => (allShown ? new Set([...s].filter((id) => !shown.some((l) => l.id === id))) : new Set([...s, ...shown.map((l) => l.id)])))}
              />
            ),
            cell: ({ row }) => <input type="checkbox" aria-label="Select line" checked={selected.has(row.original.id)} onClick={(e) => e.stopPropagation()} onChange={() => toggle(row.original.id)} />,
          } satisfies ColumnDef<WorksheetLine>,
        ]
      : []),
    { header: 'Collected', accessorKey: 'collectionDate', cell: ({ row }) => fmtDate(row.original.collectionDate) },
    { header: 'Invoice', accessorKey: 'invoiceNo' },
    { header: 'Customer', accessorKey: 'customerName', meta: { className: 'max-w-[220px] truncate' } },
    { header: 'Item', accessorKey: 'itemNumber' },
    { header: 'Liters', accessorKey: 'liters', meta: { numeric: true }, cell: ({ row }) => <Qty value={row.original.liters} /> },
    { header: 'Amount', accessorKey: 'amount', meta: { numeric: true }, cell: ({ row }) => <Peso value={row.original.amount} /> },
    { header: 'Days', accessorKey: 'actualDays', meta: { numeric: true } },
    { header: 'Term', accessorKey: 'term', cell: ({ row }) => COMMISSION_TERM_LABELS[row.original.term] },
    { header: 'Ch', accessorKey: 'channel', cell: ({ row }) => row.original.channel ?? '—' },
    { header: 'Structure', accessorKey: 'structure', cell: ({ row }) => (row.original.commissionType === 'SPECIAL' ? 'SPECIAL' : row.original.structure ? salesStructureLabel(row.original.structure) : '—') },
    { header: 'Pricing', accessorKey: 'pricing', cell: ({ row }) => (row.original.pricing === null ? '—' : row.original.pricing === 'STANDARD' ? 'Std' : <span className="text-muted-foreground">Non-std</span>) },
    { header: 'AS', id: 'as', cell: ({ row }) => <Payee code={row.original.asCode} amount={row.original.as.payout} paid={isPaid(row.original, 'AS')} /> },
    { header: 'SS', id: 'ss', cell: ({ row }) => <Payee code={row.original.ssCode} amount={row.original.ss.payout} paid={isPaid(row.original, 'SS')} /> },
    { header: 'SM', id: 'sm', cell: ({ row }) => <Payee code={row.original.smCode} amount={row.original.sm.payout} paid={isPaid(row.original, 'SM')} /> },
    { header: 'TPF', accessorKey: 'tpfNo', cell: ({ row }) => (row.original.tpfNo ? <Payee code={row.original.tpfNo} amount={row.original.tp.payout} paid={isPaid(row.original, 'TP')} /> : '') },
    { header: 'SC', accessorKey: 'scCode', cell: ({ row }) => (row.original.scCode ? <Payee code={row.original.scCode} amount={row.original.sc.payout} paid={isPaid(row.original, 'SC')} /> : '') },
    { header: 'Total', accessorKey: 'total', meta: { numeric: true }, sortingFn: (a, b) => D(a.original.total).comparedTo(D(b.original.total)), cell: ({ row }) => <Peso value={row.original.total} className="font-medium" /> },
    {
      header: '',
      id: 'flags',
      cell: ({ row }) => (
        <span className="flex gap-1">
          {row.original.exceptions.length > 0 &&
            (row.original.resolution ? (
              <Badge tone="outline" title={`Resolved: ${row.original.resolution.reason}`}>
                resolved
              </Badge>
            ) : (
              <Badge tone="warning" title={row.original.exceptions.map((e) => e.message).join('\n')}>
                on hold
              </Badge>
            ))}
          {hasCm(row.original) && (
            <Badge tone={row.original.cmDeduction ? 'primary' : 'warning'} title={`Credit memo ${row.original.creditMemos!.map((m) => m.cmNo).join(', ')}${row.original.cmDeduction ? `: ₱${row.original.cmDeduction} deducted` : ': no deduction entered'}`}>
              CM
            </Badge>
          )}
          {possiblyPaidHeld(row.original) && (
            <Badge tone="warning" title="A share may already have been paid on this invoice line (different details). Held until confirmed.">
              possibly paid
            </Badge>
          )}
          {row.original.carriedFrom && (
            <Badge tone="outline" title={`Finance's manual columns and adjustments carried from ${row.original.carriedFrom}`}>
              carried
            </Badge>
          )}
          {paidBefore(row.original) && (
            <Badge
              tone="outline"
              title={row.original
                .register!.paid.filter((s) => !s.here)
                .map((s) => `${s.role} ${s.code}: ₱${s.amount} paid from ${monthLabel(s.month)}`)
                .join('\n')}
            >
              paid {monthLabel(row.original.register!.paid.find((s) => !s.here)!.month)}
            </Badge>
          )}
          {hasManual(row.original) && (
            <Badge tone="primary" title="Finance set a manual column on this line">
              manual
            </Badge>
          )}
        </span>
      ),
    },
  ];

  return (
    <>
      <div className="mb-2 flex flex-wrap items-center gap-3">
        <div className="relative w-72">
          <Search className="absolute left-2 top-2 size-3.5 text-muted-foreground" />
          <Input
            className="pl-7"
            placeholder="Customer, invoice, item, agent, TPF, SC"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
          />
        </div>
        <Pills
          value={filter}
          onChange={(f) => {
            setFilter(f);
            setPage(1);
          }}
          options={[
            ['all', 'All'],
            ['paying', 'Paying'],
            ['held', `On hold (${view.summary.exceptionLines})`],
            ['resolved', `Resolved (${view.summary.resolvedLines})`],
            ['manual', 'Manual'],
            ['cm', `With credit memo (${view.lines.filter(hasCm).length})`],
            ...(view.register.paidElsewhereLines ? ([['paidBefore', `Paid before (${view.register.paidElsewhereLines})`]] as [Filter, string][]) : []),
            ...(view.register.possiblyPaidLines ? ([['possiblyPaid', `Possibly paid (${view.register.possiblyPaidLines})`]] as [Filter, string][]) : []),
            ...(view.lines.some((l) => l.carriedFrom) ? ([['carried', `Carried forward (${view.lines.filter((l) => l.carriedFrom).length})`]] as [Filter, string][]) : []),
          ]}
        />
        <span className="ml-auto text-xs text-muted-foreground">
          {plural(rows.length, 'line')}
          {canWrite && rows.length > shown.length && !allRows && (
            <button className="ml-2 underline" onClick={() => setSelected(new Set(rows.map((l) => l.id)))}>
              select all {rows.length.toLocaleString()}
            </button>
          )}
        </span>
      </div>
      {canWrite && selected.size > 0 && (
        <div className="mb-2 rounded-md border border-primary/30 bg-accent px-3 py-2 text-[13px]">
          <div className="mb-2 flex items-center gap-2">
            <span className="font-medium text-primary">{plural(selected.size, 'line')} selected</span>
            <span className="text-xs text-muted-foreground">Each change applies to all of them.</span>
            <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setSelected(new Set())}>
              Unselect
            </Button>
          </div>
          <InputsEditor lineIds={ids} view={view} onSaved={() => setSelected(new Set())} />
        </div>
      )}
      <DataTable columns={cols} data={shown} onRowClick={(l) => setOpenId(l.id)} rowClassName={(l) => (l.exceptions.length && !l.resolution ? 'bg-amber-50/40' : undefined)} empty="No lines." />
      <Pager page={page} pageSize={PAGE} total={rows.length} onPage={setPage} />
      {openId && view.lines.some((l) => l.id === openId) && <LineDetail line={view.lines.find((l) => l.id === openId)!} view={view} canWrite={canWrite} onClose={() => setOpenId(null)} />}
    </>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="w-36 shrink-0 text-xs text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

type Tri = '' | 'auto' | 'yes' | 'no';
const triValue = (t: Tri) => (t === 'auto' ? null : t === 'yes');

/**
 * Finance's manual columns (step 7) and resolving an exception (step 8), for one line or many. Each row applies one
 * change on its own; everything else on the lines stays as it is.
 */
function InputsEditor({ lineIds, view, line, onSaved }: { lineIds: string[]; view: WorksheetView; line?: WorksheetLine; onSaved?: () => void }) {
  const save = useSaveInputs(onSaved);
  const [tpfNo, setTpfNo] = useState(line?.tpfNo ?? '');
  const [scCode, setScCode] = useState(line?.scCode ?? '');
  const [credit, setCredit] = useState<Tri>('');
  const [discount, setDiscount] = useState<DiscountKey>('DR_ONLY');
  const [discountTo, setDiscountTo] = useState<Tri>('');
  const [srp, setSrp] = useState(line?.overrides?.srpPerLiter ?? '');
  const [cm, setCm] = useState(line?.overrides?.cmDeduction ?? '');
  const [reason, setReason] = useState(line?.resolution?.reason ?? '');
  const go = (dto: Omit<SetWorksheetInputsDto, 'lineIds'>) => save.mutate({ lineIds, ...dto } as SetWorksheetInputsDto);
  const busy = save.isPending;
  const held = line ? line.exceptions.length > 0 : true;
  return (
    <div className="space-y-1.5">
      <Row label="TPF no.">
        <Select value={tpfNo} onChange={(e) => setTpfNo(e.target.value)} className="w-80" aria-label="TPF no.">
          <option value="">Choose…</option>
          {view.options.tpfs.map((t) => (
            <option key={t.tpfNo} value={t.tpfNo}>
              {t.tpfNo} · {t.tpCode} · ₱{t.amountPerLiter ?? '?'}/L{t.customerName ? ` · ${t.customerName}` : t.invoiceNo ? ` · ${t.invoiceNo}` : ''}
            </option>
          ))}
        </Select>
        <Button size="sm" disabled={!tpfNo || busy} onClick={() => go({ tpfNo })}>
          Set
        </Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => go({ tpfNo: null })}>
          Clear
        </Button>
      </Row>
      <Row label="SC code">
        <Select value={scCode} onChange={(e) => setScCode(e.target.value)} className="w-80" aria-label="SC code">
          <option value="">Choose…</option>
          {view.options.scs.map((s) => (
            <option key={s.scCode} value={s.scCode}>
              {s.scCode} · {s.personCode} · ₱{s.amountPerLiter ?? '?'}/L{s.description ? ` · ${s.description}` : ''}
            </option>
          ))}
        </Select>
        <Button size="sm" disabled={!scCode || busy} onClick={() => go({ scCode })}>
          Set
        </Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => go({ scCode: null })}>
          Clear
        </Button>
      </Row>
      <Row label="Credit approval">
        <Select value={credit} onChange={(e) => setCredit(e.target.value as Tri)} className="w-48" aria-label="Credit approval">
          <option value="">Choose…</option>
          <option value="auto">Automatic (YES)</option>
          <option value="yes">YES</option>
          <option value="no">NO (term Non-Standard)</option>
        </Select>
        <Button size="sm" disabled={!credit || busy} onClick={() => go({ creditApproved: triValue(credit) })}>
          Set
        </Button>
      </Row>
      <Row label="Discount">
        <Select value={discount} onChange={(e) => setDiscount(e.target.value as DiscountKey)} className="w-48" aria-label="Discount">
          {DISCOUNT_KEYS.map((k) => (
            <option key={k} value={k}>
              {DISCOUNT_LABELS[k]}
            </option>
          ))}
        </Select>
        <Select value={discountTo} onChange={(e) => setDiscountTo(e.target.value as Tri)} className="w-36" aria-label="Discount value">
          <option value="">Choose…</option>
          <option value="auto">Automatic</option>
          <option value="yes">YES</option>
          <option value="no">NO</option>
        </Select>
        <Button size="sm" disabled={!discountTo || busy} onClick={() => go({ discounts: { [discount]: triValue(discountTo) } })}>
          Set
        </Button>
      </Row>
      <Row label="SRP / liter (MEMO)">
        <Input value={srp} onChange={(e) => setSrp(e.target.value)} placeholder="e.g. 110" className="w-28" inputMode="decimal" aria-label="SRP per liter" />
        <Button size="sm" disabled={!srp.trim() || busy} onClick={() => go({ srpPerLiter: srp.trim() })}>
          Set
        </Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => go({ srpPerLiter: null })}>
          Use the pricelist
        </Button>
      </Row>
      <Row label="Less credit memo (₱)">
        <Input value={cm} onChange={(e) => setCm(e.target.value)} placeholder="e.g. 1000" className="w-28" inputMode="decimal" aria-label="Credit memo deduction" />
        <Button size="sm" disabled={!cm.trim() || busy} onClick={() => go({ cmDeduction: cm.trim() })}>
          Deduct
        </Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => go({ cmDeduction: null })}>
          Remove
        </Button>
      </Row>
      <Row label="Price commission">
        <Button size="sm" variant="outline" disabled={busy} onClick={() => go({ noPriceCommission: true })}>
          None on {lineIds.length === 1 ? 'this line' : 'these lines'}
        </Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => go({ noPriceCommission: null })}>
          As computed
        </Button>
      </Row>
      {held && (
        <Row label="Resolve exception">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (the line still pays nothing)" className="w-80" aria-label="Reason" />
          <Button size="sm" disabled={reason.trim().length < 3 || busy} onClick={() => go({ resolveReason: reason.trim() })}>
            Resolve
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => go({ resolveReason: null })}>
            Un-resolve
          </Button>
        </Row>
      )}
      {save.error && <Alert>{save.error.message}</Alert>}
    </div>
  );
}

function Payee({ code, amount, paid }: { code: string | null; amount: string; paid?: boolean }) {
  const owed = D(amount).gt(0);
  return (
    <span className="flex flex-col leading-tight">
      <AgentCode code={code ?? ''} />
      {owed && (
        <span className="flex items-center gap-0.5 text-[11px]" title={paid ? 'Paid (locked in a payout batch)' : undefined}>
          {paid && <Lock className="size-2.5 text-success" />}
          <Peso value={amount} />
        </span>
      )}
    </span>
  );
}

/** One line's full trace, column by column as Finance's sheet computes it; Finance can set its manual columns here. */
function LineDetail({ line: l, view, canWrite, onClose }: { line: WorksheetLine; view: WorksheetView; canWrite?: boolean; onClose: () => void }) {
  const yes = (b: boolean) => (b ? 'YES' : 'NO');
  const ov = l.overrides ?? {};
  const manual = (set: boolean) => (set ? <Badge tone="primary" className="ml-1">manual</Badge> : null);
  const rows: [string, React.ReactNode][][] = [
    [
      ['Invoice', `${l.invoiceNo} · ${fmtDate(l.invoiceDate)}`],
      ['Collected', `${l.orNo} · ${fmtDate(l.collectionDate)}`],
      ['Customer', l.customerName],
      ['Item', `${l.itemNumber} · ${l.itemDescription}`],
      ['Liters', <Qty key="l" value={l.liters} suffix="L" />],
      ['Amount', <Peso key="a" value={l.amount} />],
      ...(hasCm(l) ? [['Credit memos', <span key="cms">{l.creditMemos!.map((m) => `${m.cmNo} · ${fmtDate(m.cmDate)}`).join(', ')}</span>] as [string, React.ReactNode]] : []),
      ...(l.cmDeduction
        ? ([
            ['Sales before the CM', <span key="gs"><Peso value={l.grossSales} />{l.grossSales !== D(l.amount).toFixed(2) ? <span className="ml-1 text-xs text-muted-foreground">Official: Amount × 1.12 (OPC invoice)</span> : null}</span>],
            ['Less credit memo', <span key="cm"><Peso value={l.cmDeduction} />{manual(true)}</span>],
          ] as [string, React.ReactNode][])
        : []),
      ['Total sales', <span key="ts"><Peso value={l.totalSales} />{!l.cmDeduction && l.totalSales !== D(l.amount).toFixed(2) ? <span className="ml-1 text-xs text-muted-foreground">Official: Amount × 1.12 (OPC invoice)</span> : null}</span>],
    ],
    [
      ['Channel', l.channel ?? '—'],
      ['Sales structure', l.structure ? salesStructureLabel(l.structure) : '—'],
      ['Comm type', l.commissionType ?? '—'],
      ['Commission', l.commissionCode === 'SPECIAL' ? 'SPECIAL (TP and SC only)' : l.commissionCode ? COMMISSION_CODE_LABELS[l.commissionCode] : '—'],
      ['AS / SS / SM', `${l.asCode ?? '—'} / ${l.ssCode ?? '—'} / ${l.smCode ?? '—'}`],
    ],
    [
      ['Days to collect', String(l.actualDays)],
      ['Term', COMMISSION_TERM_LABELS[l.term]],
      ['Credit approval', <span key="ca">{yes(l.creditApproved)}{manual(ov.creditApproved != null)}</span>],
      ['Selling price / L (total sales ÷ L)', <Peso key="s" value={l.sellingPricePerLiter} dp={4} />],
      ['SRP / L', <span key="srp"><Peso value={l.srpPerLiter} dp={4} />{manual(!!ov.srpPerLiter)}</span>],
      [
        'Discounts',
        <span key="dc">
          {DISCOUNT_KEYS.filter((k) => l.discounts[k]).map((k) => DISCOUNT_LABELS[k]).join(', ') || 'none'}
          {manual(Object.keys(ov.discounts ?? {}).length > 0)}
        </span>,
      ],
      ['Discount amount', <Peso key="d" value={l.discountAmount} />],
      ['SRP less discounts', <Peso key="sl" value={l.srpLessDiscounts} />],
      ['Pricing', l.pricing ?? '—'],
      ['Term compliance', l.termCompliance],
    ],
    [
      ['P&V for the AS?', yes(l.as.eligible)],
      ['AS liters', <Qty key="al" value={l.as.liters} />],
      ['Volume rate / L', <Peso key="vr" value={l.as.volumeRate} dp={3} />],
      ['Volume commission', <Peso key="vc" value={l.as.volumeAmount} />],
      ['Price excess / L', <span key="pe"><Peso value={l.as.priceExcess} dp={4} />{ov.noPriceCommission ? <Badge tone="primary" className="ml-1">no price commission</Badge> : null}</span>],
      ['Price rate', l.as.priceRate === null ? '—' : `${formatDecimal(l.as.priceRate, 2)}`],
      ['Price commission', <Peso key="pc" value={l.as.priceAmount} />],
      ['Total P&V', <Peso key="t" value={l.as.total} />],
      ['Less TP', <Peso key="tp" value={l.as.lessTp} />],
      ['Net P&V', <Peso key="n" value={l.as.net} />],
      ['Non-Standard floor', <Peso key="f" value={l.as.nonStandardFloor} />],
      ['AS paid', <Peso key="ap" value={l.as.payout} className="font-semibold" />],
    ],
    [
      ['SASI? / AMSI?', `${yes(l.ss.sasi)} / ${yes(l.ss.amsi)}`],
      ['SASI rate / L', <Peso key="sr" value={l.ss.sasiRate} />],
      ['SASI', <Peso key="sa" value={l.ss.sasiAmount} />],
      ['AMSI base', <Peso key="ab" value={l.ss.amsiBase} />],
      ['AMSI (SS)', <Peso key="as" value={l.ss.amsiAmount} />],
      ['SS paid', <Peso key="sp" value={l.ss.payout} className="font-semibold" />],
      ['SM paid', <Peso key="mp" value={l.sm.payout} className="font-semibold" />],
    ],
    [
      ['TPF no.', l.tpfNo ? `${l.tpfNo} → ${l.tp.code ?? '?'} · ₱${l.tp.perLiter ?? '?'}/L` : 'none'],
      ['TP paid', <Peso key="tpp" value={l.tp.payout} className="font-semibold" />],
      ['SC code', l.scCode ? `${l.scCode} → ${l.sc.code ?? '?'} · ₱${l.sc.perLiter ?? '?'}/L` : 'none'],
      ['SC paid', <Peso key="scp" value={l.sc.payout} className="font-semibold" />],
      ['Line total', <Peso key="lt" value={l.total} className="font-semibold" />],
    ],
  ];
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()} title={`${l.invoiceNo} · ${l.itemNumber}`} description={l.customerName}>
      {(l.register?.possiblyPaid.length ?? 0) > 0 && <PossiblyPaid line={l} canWrite={!!canWrite} />}
      {l.carriedFrom && (
        <Alert tone="info" className="mb-3">
          Finance's manual columns and adjustments on this line were carried from <b>{l.carriedFrom}</b> (the latest earlier upload with this invoice line). They
          can be changed below.
        </Alert>
      )}
      {(l.register?.paid.length ?? 0) > 0 && (
        <Alert tone="info" className="mb-3">
          <div className="font-medium">Commission already paid on this invoice line:</div>
          <ul className="list-disc pl-5">
            {l.register!.paid.map((s) => (
              <li key={s.role}>
                {ROLE_LABELS[s.role]} {s.code}: <Peso value={s.amount} />, locked {fmtDateTime(s.lockedAt)} from {monthLabel(s.month)}
                {s.here ? '' : ' (another month, so not paid again here)'}
                {paidShareChanged(s) ? ` · computed now: ${s.codeNow ?? 'nobody'} ₱${formatDecimal(s.computedNow, 2)}; the difference isn't paid (open question 63)` : ''}
              </li>
            ))}
          </ul>
          {canWrite && <div className="mt-1 text-xs">A change that would alter a paid share is refused.</div>}
        </Alert>
      )}
      {l.exceptions.length > 0 && (
        <Alert tone={l.resolution ? 'info' : 'warning'} className="mb-3">
          <div className="font-medium">{l.resolution ? 'Resolved: this line pays nothing.' : 'On hold: this line pays nothing until fixed.'}</div>
          <ul className="list-disc pl-5">
            {l.exceptions.map((e) => (
              <li key={e.code}>{e.message}</li>
            ))}
          </ul>
          {l.resolution && (
            <div className="mt-1">
              Reason: {l.resolution.reason}
              {l.resolution.by ? ` (${l.resolution.by}, ${fmtDateTime(l.resolution.at)})` : ''}
            </div>
          )}
          {!l.resolution && <div className="mt-1 text-xs">Fix the data on the Set up pages (the worksheet updates), or resolve it below with a reason.</div>}
        </Alert>
      )}
      <div className="space-y-3">
        {rows.map((group, i) => (
          <dl key={i} className="grid grid-cols-[180px_1fr] gap-x-3 gap-y-1 rounded-md border border-border p-3 text-[13px]">
            {group.map(([k, val]) => (
              <div key={k} className="contents">
                <dt className="text-muted-foreground">{k}</dt>
                <dd>{val}</dd>
              </div>
            ))}
          </dl>
        ))}
        {canWrite && (
          <div className="rounded-md border border-primary/30 p-3">
            <div className="mb-2 text-[13px] font-medium">Manual columns</div>
            <InputsEditor key={l.id} lineIds={[l.id]} view={view} line={l} />
          </div>
        )}
      </div>
    </Sheet>
  );
}

/** Confirms locking the chosen agents for payment: one payout batch with their unpaid shares. */
function LockDialog({ view, payees, onClose, onLocked }: { view: WorksheetView; payees: WorksheetPayeeTotal[]; onClose: () => void; onLocked: () => void }) {
  const qc = useQueryClient();
  const [note, setNote] = useState('');
  const lock = useMutation({
    mutationFn: (dto: LockPayoutDto) => api<PayoutBatch>('/commission-payouts', { method: 'POST', json: dto }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['commission-worksheet'] });
      void qc.invalidateQueries({ queryKey: ['commission-payouts'] });
      onLocked();
    },
  });
  const total = payees.reduce((t, p) => t.plus(toPay(p)), D('0')).toFixed(2);
  const refs: PayeeRef[] = payees.map((p) => ({ role: p.role, code: p.code }));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={`Lock ${plural(payees.length, 'agent')} for payment`} description={`${monthLabel(view.month ?? '')} · ${view.batch?.fileName ?? ''}`}>
        <div className="space-y-3 text-[13px]">
          <div className="max-h-56 overflow-auto rounded-md border border-border">
            <table className="w-full">
              <tbody>
                {payees.map((p) => (
                  <tr key={payeeKey(p)} className="border-b border-border last:border-0">
                    <td className="px-2 py-1">
                      <AgentCode code={p.code} />
                    </td>
                    <td className="px-2 py-1 text-muted-foreground">{p.role}</td>
                    <td className="px-2 py-1 text-right">
                      <Peso value={toPay(p).toFixed(2)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex justify-between font-medium">
            <span>Total to pay</span>
            <Peso value={total} className="font-semibold" />
          </div>
          <p className="text-muted-foreground">
            Locking saves these agents' unpaid shares of this month, as computed now. They can't be paid again from any upload or month, and a change to a line that
            would alter them is refused. Lines on hold aren't included: once fixed, they can be locked in a later batch.
          </p>
          <Field label="Note (optional)">
            <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Paid with the December 5 payroll" maxLength={500} />
          </Field>
          {lock.error && <Alert>{lock.error.message}</Alert>}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose} disabled={lock.isPending}>
              Cancel
            </Button>
            <Button onClick={() => lock.mutate({ batchId: view.batch!.id, month: view.month!, payees: refs, note: note.trim() || null })} disabled={lock.isPending || !view.batch || !view.month}>
              <Lock className="size-3.5" /> {lock.isPending ? 'Locking…' : 'Lock for payment'}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Shares maybe paid before on this invoice line (same invoice, item and role; different details): held until Finance confirms. */
function PossiblyPaid({ line: l, canWrite }: { line: WorksheetLine; canWrite: boolean }) {
  const save = useSaveInputs();
  const cleared = l.register!.possiblyPaidCleared;
  return (
    <Alert tone={cleared ? 'info' : 'warning'} className="mb-3">
      <div className="font-medium">
        {cleared ? 'Confirmed not the same line: these shares are paid here.' : 'Possibly paid before: these shares are held.'}
      </div>
      A share was paid on a line with the same invoice no., item and role but different details, and that line isn't in this upload any more (ERIC6 may have
      changed it):
      <ul className="list-disc pl-5">
        {l.register!.possiblyPaid.map((s) => (
          <li key={s.role}>
            {ROLE_LABELS[s.role]} {s.code}: <Peso value={s.amount} />, locked {fmtDateTime(s.lockedAt)} from {monthLabel(s.month)}
          </li>
        ))}
      </ul>
      {canWrite && (
        <div className="mt-2 flex items-center gap-2">
          {cleared ? (
            <Button size="sm" variant="outline" disabled={save.isPending} onClick={() => save.mutate({ lineIds: [l.id], clearPaidBefore: null })}>
              Hold again
            </Button>
          ) : (
            <Button size="sm" disabled={save.isPending} onClick={() => save.mutate({ lineIds: [l.id], clearPaidBefore: true })}>
              Not the same line: pay it
            </Button>
          )}
          {save.error && <span className="text-xs text-destructive">{save.error.message}</span>}
        </div>
      )}
    </Alert>
  );
}
