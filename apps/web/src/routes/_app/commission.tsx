import { createFileRoute, Link } from '@tanstack/react-router';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { AlertTriangle, Coins, Download, FileSpreadsheet, FileText, Lock, Search, Users } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  CHANNELS,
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
  type FinanceColumn,
  type FinanceInputsPreview,
  type FinanceSheetRow,
  financeSheetColumns,
  financeSheetTotals,
  type FinanceInputsResult,
  type FinanceInputsSource,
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
import { AgentCode, agentNameOf, codeAndName, Pills, Tabs } from '@/components/app/master-data-ui';
import { StatTile } from '@/components/app/stat-tile';
import { Button } from '@/components/ui/button';
import { DataTable, Pager } from '@/components/ui/data-table';
import { Dialog, DialogContent, Sheet } from '@/components/ui/dialog';
import { Alert, Badge, Card, Field, Input, PageHeader, Select } from '@/components/ui/primitives';
import { api, download } from '@/lib/api';
import { can } from '@/lib/auth';
import { cn, fmtDate, fmtDateTime, monthLabel, plural } from '@/lib/utils';

type Tab = 'agents' | 'weekly' | 'lines';
/** ?month=YYYY-MM&batchId=…&tab=weekly open a given month or tab (links from the Payouts page). */
export const Route = createFileRoute('/_app/commission')({
  component: WorksheetPage,
  validateSearch: (s: Record<string, unknown>): { month?: string; batchId?: string; tab?: Tab } => ({
    month: typeof s.month === 'string' && /^\d{4}-\d{2}$/.test(s.month) ? s.month : undefined,
    batchId: typeof s.batchId === 'string' ? s.batchId : undefined,
    tab: s.tab === 'weekly' || s.tab === 'lines' || s.tab === 'agents' ? s.tab : undefined,
  }),
});

const PAGE = 200;
type Filter = 'all' | 'held' | 'resolved' | 'paying' | 'manual' | 'cm' | 'paidBefore' | 'possiblyPaid' | 'carried' | 'tpfSuggested';
const tpfSuggested = (l: WorksheetLine) => (l.tpfSuggested?.length ?? 0) > 0;
const hasCm = (l: WorksheetLine) => (l.creditMemos?.length ?? 0) > 0;
const paidBefore = (l: WorksheetLine) => l.register?.paid.some((s) => !s.here) ?? false;
const isPaid = (l: WorksheetLine, role: WorksheetPayeeRole) => !!l.payouts.find((p) => p.role === role)?.paid;
const DISCOUNT_LABELS: Record<DiscountKey, string> = { DR_ONLY: 'DR ONLY (6%)', PREPAID: 'PREPAID (3%)', FCL: 'FCL (1.5%)', REGULAR_FCL: 'REGULAR FCL (3%)' };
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
  const [linesFilter, setLinesFilter] = useState<Filter>('all');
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
  /** Opens the Lines tab with a filter (from a notice or a tile). */
  const showLines = (f: Filter) => {
    setLinesFilter(f);
    setTab('lines');
  };
  const toPayTotal = v ? D(v.summary.total).minus(D(v.summary.paid)).toFixed(2) : '0.00';

  return (
    <>
      <PageHeader
        title="Commission worksheet"
        description={
          <>
            Finance's Commission Computation sheet for one month, computed from the deposit collection report and the{' '}
            <Link to="/master-data" className="underline">
              commission master data
            </Link>{' '}
            in force on each invoice date.
          </>
        }
      />
      {ws.error && <Alert>{ws.error.message}</Alert>}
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
          {/* What is shown: the upload and the month; the month's files. */}
          <Card className="mb-3 flex flex-wrap items-end gap-3 px-3 py-2.5">
            <label className="flex min-w-0 flex-1 basis-80 flex-col gap-1">
              <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Deposit collection upload</span>
              <Select
                value={v.batch.id}
                onChange={(e) => {
                  setBatchId(e.target.value);
                  setMonth(undefined);
                }}
                className="w-full"
              >
                {v.uploads.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.fileName} · {fmtDateTime(u.createdAt)}
                  </option>
                ))}
              </Select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Month</span>
              <Select value={v.month ?? ''} onChange={(e) => setMonth(e.target.value)} className="w-52">
                {v.months.map((m) => (
                  <option key={m.month} value={m.month}>
                    {monthLabel(m.month)} · {plural(m.lines, 'line')}
                  </option>
                ))}
              </Select>
            </label>
            {v.payouts.length > 0 && (
              <Link to="/payouts" title="Payout batches locked from this month" className="pb-1.5">
                <Badge tone="primary" className="h-7 gap-1 px-2">
                  <Lock className="size-3" /> {v.payouts.length} payout {v.payouts.length === 1 ? 'batch' : 'batches'}
                </Badge>
              </Link>
            )}
            <div className="ml-auto flex items-center gap-2">
              {canWrite && <FinanceInputsButton batchId={v.batch.id} />}
              <Button
                variant="outline"
                onClick={() => save('xlsx')}
                disabled={cantSave}
                title="Save this month as an Excel file: totals by agent code and every line, without the days to collect. Ends with Prepared by and Approved by, with the names from Settings."
              >
                <Download />
                {saving('xlsx') ? 'Preparing…' : 'Download Excel'}
              </Button>
              <Button
                variant="outline"
                onClick={() => save('pdf')}
                disabled={cantSave}
                title="Save this month as a PDF to print or send: totals by agent code, then every line, without the days to collect. Ends with Prepared by and Approved by, with the names from Settings."
              >
                <FileText />
                {saving('pdf') ? 'Preparing…' : 'Download PDF'}
              </Button>
            </div>
          </Card>
          {file.error && (
            <Alert className="mb-3">
              Couldn’t download the {file.variables?.format === 'pdf' ? 'PDF' : 'Excel'} file: {file.error.message}
            </Alert>
          )}

          <div className="mb-3 grid grid-cols-2 gap-2 xl:grid-cols-4">
            <StatTile label="Total commission" value={<Peso value={v.summary.total} />} sub={`${plural(v.summary.lines, 'line')} · ${plural(v.summary.payees.length, 'agent code')} · ${monthLabel(v.month ?? '')}`} icon={Coins} />
            <StatTile
              label="Already paid"
              value={<Peso value={v.summary.paid} />}
              sub={v.payouts.length ? `Locked in ${v.payouts.length} payout ${v.payouts.length === 1 ? 'batch' : 'batches'}` : 'Nothing locked for payment yet'}
              icon={Lock}
            />
            <StatTile label="To pay" value={<Peso value={toPayTotal} />} sub="Not locked yet: lock agents on By agent, Account Specialists on Weekly (AS)" icon={Users} />
            <button type="button" className="text-left" onClick={() => showLines('held')} disabled={!v.summary.exceptionLines} title="Show the lines on hold">
              <StatTile
                label="On hold"
                value={v.summary.exceptionLines.toLocaleString()}
                sub={v.summary.exceptionLines ? <span className="underline">Pay nothing until fixed · show the lines{v.summary.resolvedLines ? ` · ${v.summary.resolvedLines} resolved` : ''}</span> : 'Every line can be paid'}
                icon={AlertTriangle}
                status={v.summary.exceptionLines ? { tone: 'warning', label: 'Fix data' } : { tone: 'good', label: 'None' }}
              />
            </button>
          </div>

          <Notices v={v} onShow={showLines} />

          <Tabs
            value={tab}
            onChange={setTab}
            className="mb-0"
            tabs={[
              ['agents', <TabLabel key="a" title="By agent" count={v.summary.payees.length} />],
              ['weekly', <TabLabel key="w" title="Weekly (AS)" />],
              ['lines', <TabLabel key="l" title="Lines" count={v.summary.lines} />],
            ]}
          />
          <p className="mb-3 mt-2 text-xs text-muted-foreground">{TAB_HELP[tab]}</p>
          {tab === 'agents' && <AgentsTable view={v} canLock={can('commission:lock')} onWeekly={() => setTab('weekly')} />}
          {tab === 'weekly' && <WeeklyPayout batchId={v.batch?.id} />}
          {tab === 'lines' && <LinesTable view={v} canWrite={canWrite} filter={linesFilter} onFilter={setLinesFilter} />}
        </>
      )}
    </>
  );
}

const TAB_HELP: Record<Tab, string> = {
  agents: "Each agent code's commission for the month, by role. Click a row to see the lines behind the amount and save them as Excel or PDF. Tick agents to lock them for payment (SS, SM, TP and SC; Account Specialists are paid weekly).",
  weekly: 'Account Specialists are paid every week, Monday to Sunday, by collection (OR/CR) date, from every month of the upload. Check the week, then lock it for payment.',
  lines: "Every line of the month, as Finance's sheet computes it. Click a line for the full computation and to set Finance's manual columns; tick lines to change several at once.",
};

function TabLabel({ title, count }: { title: string; count?: number }) {
  return (
    <span className="flex items-center gap-1.5 px-1 py-0.5 text-sm">
      {title}
      {count !== undefined && <span className="rounded-full bg-muted px-1.5 text-[11px] font-medium text-muted-foreground">{count.toLocaleString()}</span>}
    </span>
  );
}

/** What needs Finance's attention this month, one line each, with a shortcut to the lines concerned. */
/**
 * Salesman names on this month's invoices with no agent code. AS / SS / SM are the salesman team on the invoice (the
 * team at the time of the sale), each name paid under its agent code; a line with an unlinked name is held.
 */
function SalesmanLinks({ v }: { v: WorksheetView }) {
  const qc = useQueryClient();
  const canWrite = can('masterdata:write');
  const [codes, setCodes] = useState<Record<string, string>>({});
  const save = useMutation({
    mutationFn: () =>
      api('/master-data/erp-names', {
        method: 'PUT',
        json: { names: v.unlinkedSalesmen.filter((n) => codes[n.name]?.trim()).map((n) => ({ name: n.name, agentCode: codes[n.name]!.trim().toUpperCase() })) },
      }),
    onSuccess: () => {
      setCodes({});
      void qc.invalidateQueries({ queryKey: ['commission-worksheet'] });
    },
  });
  const filled = v.unlinkedSalesmen.some((n) => codes[n.name]?.trim());
  return (
    <div>
      <div className="flex items-center gap-2">
        <AlertTriangle className="size-4 shrink-0" />
        <span>
          <b>{plural(v.unlinkedSalesmen.length, 'salesman name')}</b> on this month's invoices {v.unlinkedSalesmen.length === 1 ? 'has' : 'have'} no agent code. The salesman on
          the invoice (at the time of the sale) gets the commission, so those lines are held until each name is linked to an agent code. A name stays linked for every upload.
        </span>
      </div>
      <div className="mt-2 grid gap-1.5 pl-6 sm:grid-cols-2 lg:grid-cols-3">
        {v.unlinkedSalesmen.map((n) => (
          <label key={n.name} className="flex items-center gap-2 text-sm">
            <span className="min-w-0 flex-1 truncate" title={n.name}>
              {n.name} <span className="text-muted-foreground">({plural(n.lines, 'line')})</span>
            </span>
            {canWrite && (
              <Input
                className="h-8 w-32"
                placeholder="Agent code"
                value={codes[n.name] ?? ''}
                onChange={(e) => setCodes((c) => ({ ...c, [n.name]: e.target.value }))}
              />
            )}
          </label>
        ))}
      </div>
      {canWrite && (
        <div className="mt-2 flex items-center gap-2 pl-6">
          <Button size="sm" disabled={!filled || save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? 'Saving…' : 'Link names'}
          </Button>
          <span className="text-xs text-muted-foreground">Use IH for a name that is in house (nobody is paid).</span>
          {save.error && <span className="text-xs text-red-700">{(save.error as Error).message}</span>}
        </div>
      )}
    </div>
  );
}

function Notices({ v, onShow }: { v: WorksheetView; onShow: (f: Filter) => void }) {
  const [why, setWhy] = useState(false);
  const show = (f: Filter, label = 'Show lines') => (
    <button className="ml-auto shrink-0 whitespace-nowrap font-medium underline" onClick={() => onShow(f)}>
      {label}
    </button>
  );
  const items: React.ReactNode[] = [];
  if (v.setup.customers === 0) {
    items.push(
      <Alert key="setup" tone="warning">
        No customers yet. Upload ERIC6's Employee Master, then its Customer Master, on the{' '}
        <Link to="/master-data" className="underline">
          Master data import
        </Link>{' '}
        page; until then every line is on hold.
      </Alert>,
    );
  }
  // SRPs: from ERIC6 price lists for the channels set so in the rules; other channels need the channel pricelist.
  const noErpPrices = v.setup.erpSrpChannels.length > 0 && v.setup.erpPrices === 0;
  const pricelistChannels = v.setup.pricelists === 0 ? CHANNELS.filter((c) => c !== 'RM' && !v.setup.erpSrpChannels.includes(c)) : [];
  if (noErpPrices || pricelistChannels.length) {
    items.push(
      <Alert key="srp" tone="warning">
        {noErpPrices ? (
          <>
            No ERIC6 price lists yet: upload the Price List Item export on the{' '}
            <Link to="/price-lists" className="underline">
              Price Lists
            </Link>{' '}
            page.{' '}
          </>
        ) : null}
        {pricelistChannels.length ? (
          <>
            {pricelistChannels.join(', ')} {pricelistChannels.length === 1 ? 'has' : 'have'} no SRP source: choose an ERIC6 list for{' '}
            {pricelistChannels.length === 1 ? 'it' : 'them'} on the{' '}
            <Link to="/commission-rules" className="underline">
              Commission rules
            </Link>{' '}
            page (Where the SRP comes from).{' '}
          </>
        ) : null}
        Until then those lines are on hold.
      </Alert>,
    );
  }
  if (v.summary.exceptions.length > 0) {
    items.push(
      <Alert key="held" tone="warning">
        <div className="flex flex-wrap items-center gap-2">
          <AlertTriangle className="size-4 shrink-0" />
          <span>
            <b>{plural(v.summary.exceptionLines, 'line')} on hold</b> pay nothing until the data is fixed (never guessed): {plural(v.summary.exceptions.length, 'reason')}.
          </span>
          <button className="underline" onClick={() => setWhy((w) => !w)}>
            {why ? 'Hide why' : 'Why?'}
          </button>
          {show('held')}
        </div>
        {why && (
          <ul className="mt-1.5 list-disc pl-9">
            {v.summary.exceptions.map((e) => (
              <li key={e.code}>
                {WORKSHEET_EXCEPTIONS[e.code]}: {plural(e.lines, 'line')}
                {e.code === 'CUSTOMER_NOT_IN_LIST' || e.code === 'CUSTOMER_INCOMPLETE' ? (
                  <>
                    {' '}
                    (fix on{' '}
                    <Link to="/customers" className="underline">
                      Customers
                    </Link>
                    )
                  </>
                ) : e.code === 'MISSING_PRICELIST_PRICE' ? (
                  <>
                    {' '}
                    (fix on{' '}
                    <Link to="/pricelists" className="underline">
                      Channel pricelists
                    </Link>
                    )
                  </>
                ) : e.code === 'MISSING_SO_DATE' ? (
                  <>
                    {' '}
                    (upload on{' '}
                    <Link to="/sales-orders" className="underline">
                      Sales orders
                    </Link>
                    )
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Alert>,
    );
  }
  if (v.unlinkedSalesmen.length > 0) {
    items.push(
      <Alert key="salesmen" tone="warning">
        <SalesmanLinks v={v} />
      </Alert>,
    );
  }
  const suggested = v.lines.filter(tpfSuggested).length;
  if (suggested > 0) {
    items.push(
      <Alert key="tpf" tone="info">
        <div className="flex flex-wrap items-center gap-2">
          <span>
            <b>{plural(suggested, 'line')} without a TPF no.</b> {suggested > 1 ? 'belong' : 'belongs'} to customers with a recurring TP agreement. Check them and set the TPF in one
            click (a recurring TPF doesn't apply to every line, open question 75).
          </span>
          {show('tpfSuggested', 'Review')}
        </div>
      </Alert>,
    );
  }
  if (v.register.possiblyPaidLines > 0) {
    items.push(
      <Alert key="maybe" tone="warning">
        <div className="flex flex-wrap items-center gap-2">
          <span>
            <b>{plural(v.register.possiblyPaidLines, 'line')} may already have been paid</b>: a share was paid on a line with the same invoice no., item and role but
            different details (ERIC6 may have changed it). Held until you confirm on each line.
          </span>
          {show('possiblyPaid')}
        </div>
      </Alert>,
    );
  }
  if (v.register.paidElsewhereLines > 0) {
    items.push(
      <Alert key="elsewhere" tone="info">
        <div className="flex flex-wrap items-center gap-2">
          <span>
            <b>{plural(v.register.paidElsewhereLines, 'line')}</b> {v.register.paidElsewhereLines > 1 ? 'have' : 'has'} a share already paid from another month: not paid again here.
            {v.register.changedSincePaidLines > 0 &&
              ` On ${plural(v.register.changedSincePaidLines, 'line')} a paid share is computed differently now; the difference isn't paid (open question 63).`}
          </span>
          {show('paidBefore')}
        </div>
      </Alert>,
    );
  }
  return items.length ? <div className="mb-3 space-y-2">{items}</div> : null;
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
type RoleFilter = 'all' | WorksheetPayeeTotal['role'];
const ROLES: WorksheetPayeeRole[] = ['AS', 'SS', 'SM', 'TP', 'SC'];

/** Account Specialists are paid weekly (Weekly (AS) tab), never from a month. */
const weeklyOnly = (p: WorksheetPayeeTotal) => WEEKLY_PAID_ROLES.includes(p.role);
const sumOf = (list: readonly WorksheetPayeeTotal[], get: (p: WorksheetPayeeTotal) => ReturnType<typeof D>) => list.reduce((t, p) => t.plus(get(p)), D('0')).toFixed(2);

/** Where an agent's month stands: paid, part paid, to pay (or paid weekly, for an Account Specialist). */
function PayStatus({ p }: { p: WorksheetPayeeTotal }) {
  const left = toPay(p);
  if (left.isZero() && D(p.paidAmount).gt(0))
    return (
      <Badge tone="success" className="gap-1">
        <Lock className="size-3" /> Paid
      </Badge>
    );
  if (D(p.paidAmount).gt(0))
    return (
      <Badge tone="primary" title={`${p.paidLines} of ${p.lines} lines paid`}>
        Part paid · {p.paidLines}/{p.lines}
      </Badge>
    );
  if (!left.gt(0)) return <span className="text-muted-foreground">—</span>;
  return weeklyOnly(p) ? (
    <Badge tone="outline" title="Account Specialists are paid weekly: Weekly (AS) tab">
      To pay weekly
    </Badge>
  ) : (
    <Badge tone="warning">To pay</Badge>
  );
}

/** A role filter as a card: what the role earns this month and how many agent codes. */
function RoleCard({ label, sub, count, amount, parts, active, onClick }: { label: string; sub: string; count: number; amount: string; parts?: ComponentAmounts; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex min-w-[130px] flex-1 flex-col rounded-lg border px-3 py-2 text-left transition-colors',
        active ? 'border-primary bg-accent ring-1 ring-primary/30' : 'border-border bg-card hover:bg-accent/50',
      )}
    >
      <span className={cn('text-xs font-medium', active ? 'text-primary' : 'text-muted-foreground')}>
        {label} <span className="font-normal">· {sub}</span>
      </span>
      <span className="mt-0.5 text-[15px] font-semibold">
        <Peso value={amount} />
      </span>
      <span className="text-[11px] text-muted-foreground">{plural(count, 'agent code')}</span>
      {parts && count > 0 && (
        <span className="mt-0.5 text-[11px] text-muted-foreground">
          <Breakdown parts={parts} />
        </span>
      )}
    </button>
  );
}

function AgentsTable({ view, canLock, onWeekly }: { view: WorksheetView; canLock: boolean; onWeekly: () => void }) {
  const [q, setQ] = useState('');
  const [role, setRole] = useState<RoleFilter>('all');
  const [status, setStatus] = useState<AgentStatus>('all');
  const [open, setOpen] = useState<WorksheetPayeeTotal | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [locking, setLocking] = useState(false);
  const all = view.summary.payees;
  const rows = all.filter(
    (p) =>
      (role === 'all' || p.role === role) &&
      (!q || p.code.includes(q.trim().toUpperCase()) || !!agentNameOf(view.agentNames, p.code)?.toUpperCase().includes(q.trim().toUpperCase())) &&
      (status === 'all' || (status === 'toPay' ? toPay(p).gt(0) : toPay(p).isZero() && D(p.paidAmount).gt(0))),
  );
  const payable = rows.filter((p) => toPay(p).gt(0) && !weeklyOnly(p));
  const chosen = all.filter((p) => selected.has(payeeKey(p)) && toPay(p).gt(0) && !weeklyOnly(p));
  const allChosen = payable.length > 0 && payable.every((p) => selected.has(payeeKey(p)));
  const toggle = (k: string) => setSelected((s) => (s.has(k) ? (s.delete(k), new Set(s)) : new Set(s).add(k)));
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
    {
      header: 'Agent code / name',
      accessorKey: 'code',
      cell: ({ row }) => (
        <span className="font-medium">
          <AgentCode code={row.original.code} names={view.agentNames} />
        </span>
      ),
    },
    {
      header: 'Paid as',
      accessorKey: 'role',
      cell: ({ row }) => (
        <span className="flex items-center gap-1.5 whitespace-nowrap">
          <Badge tone="default" className="w-7 justify-center">
            {row.original.role}
          </Badge>
          <span className="text-xs text-muted-foreground">{ROLE_LABELS[row.original.role]}</span>
        </span>
      ),
    },
    { header: 'Lines', accessorKey: 'lines', meta: { numeric: true } },
    // One role: a column per commission type. Every role: one breakdown column (most types are empty for most roles).
    ...(role === 'all'
      ? [
          {
            header: 'Breakdown',
            id: 'breakdown',
            enableSorting: false,
            cell: ({ row }) => (
              <span className="text-xs text-muted-foreground">
                <Breakdown parts={Object.fromEntries(ROLE_COMPONENTS[row.original.role].map((c) => [c, row.original.components[c] ?? '0.00'])) as ComponentAmounts} />
              </span>
            ),
          } satisfies ColumnDef<WorksheetPayeeTotal>,
        ]
      : componentColumns<WorksheetPayeeTotal>([role], (p) => p.components)),
    { header: 'Total', accessorKey: 'amount', meta: { numeric: true }, sortingFn: (a, b) => D(a.original.amount).comparedTo(D(b.original.amount)), cell: ({ row }) => <Peso value={row.original.amount} className="font-semibold" /> },
    {
      header: 'Paid',
      id: 'paid',
      meta: { numeric: true },
      sortingFn: (a, b) => D(a.original.paidAmount).comparedTo(D(b.original.paidAmount)),
      cell: ({ row }) => (D(row.original.paidAmount).gt(0) ? <Peso value={row.original.paidAmount} className="text-success" /> : <span className="text-muted-foreground">—</span>),
    },
    {
      header: 'To pay',
      id: 'toPay',
      meta: { numeric: true },
      sortingFn: (a, b) => toPay(a.original).comparedTo(toPay(b.original)),
      cell: ({ row }) => (toPay(row.original).gt(0) ? <Peso value={toPay(row.original).toFixed(2)} className="font-semibold" /> : <span className="text-muted-foreground">—</span>),
    },
    { header: 'Status', id: 'status', enableSorting: false, cell: ({ row }) => <PayStatus p={row.original} /> },
  ];
  const ofRole = (r: WorksheetPayeeRole) => all.filter((p) => p.role === r);
  return (
    <>
      <div className="mb-3 flex flex-wrap gap-2">
        <RoleCard label="All roles" sub="everyone" count={all.length} amount={view.summary.total} active={role === 'all'} onClick={() => setRole('all')} />
        {ROLES.map((r) => (
          <RoleCard key={r} label={r} sub={ROLE_LABELS[r]} count={ofRole(r).length} amount={view.summary.byRole[r]} parts={roleTotals(view, r)} active={role === r} onClick={() => setRole(r)} />
        ))}
      </div>
      <div className="mb-2 flex flex-wrap items-center gap-3">
        <div className="relative w-64">
          <Search className="absolute left-2 top-2 size-3.5 text-muted-foreground" />
          <Input className="pl-7" placeholder="Search agent code or name" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <Pills
          value={status}
          onChange={setStatus}
          options={[
            ['all', 'Any status'],
            ['toPay', 'To pay'],
            ['paid', 'Fully paid'],
          ]}
        />
        <span className="ml-auto flex flex-wrap gap-x-3 text-xs text-muted-foreground">
          <span>{plural(rows.length, 'agent code')}</span>
          <span>
            total <Peso value={sumOf(rows, (p) => D(p.amount))} className="font-medium text-foreground" />
          </span>
          <span>
            paid <Peso value={sumOf(rows, (p) => D(p.paidAmount))} className="text-foreground" />
          </span>
          <span>
            to pay <Peso value={sumOf(rows, toPay)} className="font-semibold text-foreground" />
          </span>
        </span>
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
        <div className="sticky top-0 z-10 mb-2 flex flex-wrap items-center gap-2 rounded-md border border-primary/30 bg-accent px-3 py-2 text-[13px] shadow-sm">
          <span className="font-medium text-primary">
            {plural(chosen.length, 'agent')} selected · to pay <Peso value={sumOf(chosen, toPay)} />
          </span>
          <Button size="sm" className="ml-auto" onClick={() => setLocking(true)}>
            <Lock className="size-3.5" /> Lock for payment
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            Unselect
          </Button>
        </div>
      )}
      <DataTable
        columns={cols}
        data={rows}
        onRowClick={setOpen}
        rowClassName={(p) => (toPay(p).isZero() && D(p.paidAmount).gt(0) ? 'text-muted-foreground' : undefined)}
        empty={q || status !== 'all' || role !== 'all' ? 'No agent code matches the filters.' : 'Nobody is paid this month.'}
      />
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

/** A small figure in a panel's summary. */
function Figure({ label, children, strong }: { label: string; children: React.ReactNode; strong?: boolean }) {
  return (
    <div className="rounded-md border border-border px-3 py-2">
      <div className="text-[11px] text-muted-foreground">{label}</div>
      <div className={cn('text-[15px]', strong ? 'font-semibold' : 'font-medium')}>{children}</div>
    </div>
  );
}

/** The lines behind one agent's total; click a line for how it was computed. */
function AgentLines({ payee, view, onClose }: { payee: WorksheetPayeeTotal; view: WorksheetView; onClose: () => void }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [show, setShow] = useState<'all' | 'toPay' | 'paid'>('all');
  const all = view.lines.flatMap((l) => {
    const p = l.payouts.find((x) => x.role === payee.role && x.code === payee.code);
    return p ? [{ line: l, amount: p.amount, components: p.components, paid: p.paid }] : [];
  });
  const lines = all.filter((r) => show === 'all' || (show === 'paid' ? !!r.paid : !r.paid));
  type Row = (typeof lines)[number];
  // Finance's per-agent sheet, column for column (financeSheetColumns), then whether the share is paid.
  const finCols = financeSheetColumns(payee.role, lines, { confidential: true });
  const totals = financeSheetTotals(finCols, lines);
  const cols: ColumnDef<Row>[] = [
    ...finCols.map(
      (c): ColumnDef<Row> => ({
        id: c.key,
        header: () => <span className="whitespace-normal text-[10px] leading-tight">{c.title}</span>,
        meta: { numeric: c.kind !== 'text', className: c.key === 'customer' || c.key === 'product' ? 'max-w-[200px] truncate' : c.key === 'paid' ? 'font-semibold' : undefined },
        sortingFn: c.kind === 'text' ? 'alphanumeric' : (a, b) => D(c.value(a.original) ?? '0').comparedTo(D(c.value(b.original) ?? '0')),
        accessorFn: (r) => c.value(r),
        cell: ({ row }) => <FinanceCell column={c} row={row.original} />,
      }),
    ),
    {
      header: 'STATUS',
      id: 'p',
      cell: ({ row }) =>
        row.original.paid ? (
          <Badge tone="success" className="gap-1" title={`Locked ${fmtDateTime(row.original.paid.lockedAt)}`}>
            <Lock className="size-3" /> Paid
          </Badge>
        ) : (
          <Badge tone="warning">To pay</Badge>
        ),
    },
  ];
  const footer = (
    <tr>
      {finCols.map((c, i) => (
        <td key={c.key} className={cn('px-2 py-1.5 text-[12px]', c.kind !== 'text' && 'text-right num')}>
          {i === 0 ? 'TOTAL' : totals[c.key] === null ? '' : c.kind === 'qty' ? formatDecimal(totals[c.key]!, 2) : <Peso value={totals[c.key]!} />}
        </td>
      ))}
      <td />
    </tr>
  );
  const open = view.lines.find((l) => l.id === openId) ?? null;
  // This agent code's lines and total, as Excel or PDF (e.g. to send to them).
  const file = useWorksheetFile();
  const save = (format: FileRequest['format']) =>
    view.batch && view.month && file.mutate({ format, batchId: view.batch.id, month: view.month, payee: { role: payee.role, code: payee.code } });
  const saving = (format: FileRequest['format']) => file.isPending && file.variables.format === format;
  const paidCount = all.filter((r) => r.paid).length;
  const fileHelp = `only ${payee.code}'s lines and total for ${monthLabel(view.month ?? '')}, without the days to collect, to print or send. Ends with Prepared by and Approved by, with the names from Settings.`;
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()} title={`${codeAndName(view.agentNames, payee.code)} · ${ROLE_LABELS[payee.role]}`} description={`${plural(all.length, 'line')} · ${monthLabel(view.month ?? '')}`} width="max-w-[min(98vw,1800px)]">
      <div className="mb-3 flex flex-wrap items-start gap-2">
        <div className="grid flex-1 grid-cols-2 gap-2 sm:grid-cols-4">
          <Figure label="Total commission" strong>
            <Peso value={payee.amount} />
          </Figure>
          <Figure label="Paid">
            <Peso value={payee.paidAmount} className="text-success" />
          </Figure>
          <Figure label="To pay" strong>
            <Peso value={toPay(payee).toFixed(2)} />
          </Figure>
          <Figure label="Lines">
            {all.length.toLocaleString()}
            {paidCount ? <span className="text-xs font-normal text-muted-foreground"> · {paidCount} paid</span> : null}
          </Figure>
        </div>
        <span className="flex gap-1.5">
          <Button size="sm" variant="outline" onClick={() => save('xlsx')} disabled={file.isPending} title={`Save ${fileHelp}`}>
            <Download />
            {saving('xlsx') ? 'Preparing…' : 'Excel'}
          </Button>
          <Button size="sm" variant="outline" onClick={() => save('pdf')} disabled={file.isPending} title={`Save ${fileHelp}`}>
            <FileText />
            {saving('pdf') ? 'Preparing…' : 'PDF'}
          </Button>
        </span>
      </div>
      <div className="mb-2 flex flex-wrap items-center gap-3">
        <span className="text-xs text-muted-foreground">
          <Breakdown parts={Object.fromEntries(ROLE_COMPONENTS[payee.role].map((c) => [c, payee.components[c] ?? '0.00'])) as ComponentAmounts} />
        </span>
        {paidCount > 0 && (
          <span className="ml-auto">
            <Pills
              value={show}
              onChange={setShow}
              options={[
                ['all', `All (${all.length})`],
                ['toPay', `To pay (${all.length - paidCount})`],
                ['paid', `Paid (${paidCount})`],
              ]}
            />
          </span>
        )}
      </div>
      {file.error && (
        <Alert className="mb-2">
          Couldn’t download the {file.variables?.format === 'pdf' ? 'PDF' : 'Excel'} file: {file.error.message}
        </Alert>
      )}
      <DataTable columns={cols} data={lines} onRowClick={(r) => setOpenId(r.line.id)} maxHeight="calc(100vh - 250px)" footer={lines.length ? footer : undefined} />
      <p className="mt-1 text-xs text-muted-foreground">
        As Finance's sheet: "–" is nothing. Hover an SRP to see where it came from. COLLECTION PERIOD (days to collect) is on screen only, never in the files. Click a
        line to see how its commission was computed.
      </p>
      {open && <LineDetail line={open} view={view} onClose={() => setOpenId(null)} />}
    </Sheet>
  );
}

/** A line's flags (on hold, credit memo, paid before…), as badges. */
function LineFlags({ l }: { l: WorksheetLine }) {
  return (
    <span className="flex flex-wrap gap-1">
      {l.exceptions.length > 0 &&
        (l.resolution ? (
          <Badge tone="outline" title={`Resolved: ${l.resolution.reason}`}>
            resolved
          </Badge>
        ) : (
          <Badge tone="warning" title={l.exceptions.map((e) => e.message).join('\n')}>
            on hold
          </Badge>
        ))}
      {hasCm(l) && (
        <Badge tone={l.cmDeduction ? 'primary' : 'warning'} title={`Credit memo ${l.creditMemos!.map((m) => m.cmNo).join(', ')}${l.cmDeduction ? `: ₱${l.cmDeduction} deducted` : ': no deduction entered'}`}>
          CM
        </Badge>
      )}
      {possiblyPaidHeld(l) && (
        <Badge tone="warning" title="A share may already have been paid on this invoice line (different details). Held until confirmed.">
          possibly paid
        </Badge>
      )}
      {l.carriedFrom && (
        <Badge tone="outline" title={`Finance's manual columns and adjustments carried from ${l.carriedFrom}`}>
          carried
        </Badge>
      )}
      {paidBefore(l) && (
        <Badge
          tone="outline"
          title={l
            .register!.paid.filter((s) => !s.here)
            .map((s) => `${s.role} ${s.code}: ₱${s.amount} paid from ${monthLabel(s.month)}`)
            .join('\n')}
        >
          paid {monthLabel(l.register!.paid.find((s) => !s.here)!.month)}
        </Badge>
      )}
      {tpfSuggested(l) && (
        <Badge tone="outline" title={`Suggested TPF: ${l.tpfSuggested!.join(', ')} (the customer's recurring TP agreement). Not applied until you set it.`}>
          TPF?
        </Badge>
      )}
      {hasManual(l) && (
        <Badge tone="primary" title="Finance set a manual column on this line">
          manual
        </Badge>
      )}
    </span>
  );
}

/** Who a line pays, as small chips: role, code and amount (a lock when paid). */
function PayeeChips({ l, names }: { l: WorksheetLine; names?: Record<string, string> }) {
  if (!l.payouts.length) return <span className="text-xs text-muted-foreground">{l.exceptions.length && !l.resolution ? 'nothing (on hold)' : 'nobody'}</span>;
  return (
    <span className="flex flex-wrap gap-1">
      {l.payouts.map((p) => (
        <span key={p.role} className="inline-flex items-center gap-1 whitespace-nowrap rounded border border-border bg-muted/40 px-1.5 py-px text-[11px]" title={`${ROLE_LABELS[p.role]} ${codeAndName(names, p.code)}${p.paid ? ` · paid ${fmtDateTime(p.paid.lockedAt)}` : ''}`}>
          <b className="text-muted-foreground">{p.role}</b>
          <span className="max-w-[110px] truncate">{p.code}</span>
          {p.paid && <Lock className="size-2.5 text-success" />}
          <Peso value={p.amount} className="font-medium" />
        </span>
      ))}
    </span>
  );
}

/** The Sales channel filter's value for lines whose customer has no channel. */
const NO_CHANNEL = '(none)';

function LinesTable({ view, canWrite, filter, onFilter }: { view: WorksheetView; canWrite: boolean; filter: Filter; onFilter: (f: Filter) => void }) {
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [full, setFull] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [openId, setOpenId] = useState<string | null>(null);
  /** Sales channel shown: '' = every channel, NO_CHANNEL = lines whose customer has none. */
  const [channel, setChannel] = useState('');
  const setFilter = (f: Filter) => {
    onFilter(f);
    setPage(1);
  };
  /** The channels on this month's lines, with how many lines each. */
  const channels = useMemo(() => {
    const n = new Map<string, number>();
    for (const l of view.lines) n.set(l.channel ?? NO_CHANNEL, (n.get(l.channel ?? NO_CHANNEL) ?? 0) + 1);
    return [...n].sort(([a], [b]) => (a === NO_CHANNEL ? 1 : b === NO_CHANNEL ? -1 : a.localeCompare(b)));
  }, [view.lines]);

  const rows = useMemo(() => {
    const k = q.trim().toUpperCase();
    return view.lines.filter((l) => {
      if (channel && (l.channel ?? NO_CHANNEL) !== channel) return false;
      if (filter === 'held' && !(l.exceptions.length && !l.resolution)) return false;
      if (filter === 'resolved' && !(l.exceptions.length && l.resolution)) return false;
      if (filter === 'paying' && !l.payouts.length) return false;
      if (filter === 'manual' && !hasManual(l)) return false;
      if (filter === 'cm' && !hasCm(l)) return false;
      if (filter === 'paidBefore' && !paidBefore(l)) return false;
      if (filter === 'possiblyPaid' && !possiblyPaidHeld(l)) return false;
      if (filter === 'carried' && !l.carriedFrom) return false;
      if (filter === 'tpfSuggested' && !tpfSuggested(l)) return false;
      if (!k) return true;
      return [l.customerName, l.invoiceNo, l.itemNumber, l.itemDescription, l.asCode, l.ssCode, l.smCode, l.tpfNo, l.scCode, ...[l.asCode, l.ssCode, l.smCode].map((c) => agentNameOf(view.agentNames, c))].some((s) => s?.toUpperCase().includes(k));
    });
  }, [view.lines, view.agentNames, q, filter, channel]);
  const shown = rows.slice((page - 1) * PAGE, page * PAGE);
  const ids = [...selected];
  const toggle = (id: string) => setSelected((s) => (s.has(id) ? (s.delete(id), new Set(s)) : new Set(s).add(id)));
  const allShown = shown.length > 0 && shown.every((l) => selected.has(l.id));
  const allRows = rows.length > 0 && rows.every((l) => selected.has(l.id));
  const bagani = useMemo(() => new Set(view.baganiItems ?? []), [view.baganiItems]);
  const rowsTotal = useMemo(() => rows.reduce((t, l) => t.plus(D(l.total)), D('0')).toFixed(2), [rows]);
  const count = (pred: (l: WorksheetLine) => boolean) => view.lines.filter(pred).length;

  const pick: ColumnDef<WorksheetLine>[] = canWrite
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
        },
      ]
    : [];
  const totalCol: ColumnDef<WorksheetLine> = {
    header: 'TOTAL COMMISSION',
    accessorKey: 'total',
    meta: { numeric: true },
    sortingFn: (a, b) => D(a.original.total).comparedTo(D(b.original.total)),
    cell: ({ row }) => <Peso value={row.original.total} className="font-semibold" />,
  };
  // Compact: what a line is, who it pays and why not, readable at a glance.
  const compact: ColumnDef<WorksheetLine>[] = [
    ...pick,
    { header: 'COLLECTION DATE', accessorKey: 'collectionDate', cell: ({ row }) => <span className="whitespace-nowrap">{fmtDate(row.original.collectionDate)}</span> },
    {
      header: 'CUSTOMER NAME / INVOICE REFERENCE / PRODUCT',
      accessorKey: 'customerName',
      cell: ({ row }) => {
        const l = row.original;
        return (
          <span className="flex max-w-[360px] flex-col leading-tight">
            <span className="truncate font-medium" title={l.customerName}>
              {l.customerName}
            </span>
            <span className="truncate text-[11px] text-muted-foreground" title={`${l.itemNumber} · ${l.itemDescription}`}>
              {l.invoiceNo} · {l.itemDescription}
            </span>
            {l.exceptions.length > 0 && !l.resolution && <span className="truncate text-[11px] text-warning">{l.exceptions.map((e) => e.message).join('; ')}</span>}
          </span>
        );
      },
    },
    { header: 'VOLUME', accessorKey: 'liters', meta: { numeric: true }, cell: ({ row }) => <Qty value={row.original.liters} /> },
    { header: 'TOTAL SALES', accessorKey: 'totalSales', meta: { numeric: true }, cell: ({ row }) => <Peso value={row.original.totalSales} /> },
    {
      header: 'TERMS / COLLECTION PERIOD',
      accessorKey: 'term',
      cell: ({ row }) => (
        <span className="flex flex-col leading-tight">
          {COMMISSION_TERM_LABELS[row.original.term]}
          <span className="text-[11px] text-muted-foreground">{row.original.actualDays} days</span>
        </span>
      ),
    },
    { header: 'SALES CHANNEL', accessorKey: 'channel', cell: ({ row }) => row.original.channel ?? '—' },
    { header: 'COMMISSION', id: 'payees', enableSorting: false, cell: ({ row }) => <PayeeChips l={row.original} names={view.agentNames} /> },
    totalCol,
    { header: '', id: 'flags', enableSorting: false, cell: ({ row }) => <LineFlags l={row.original} /> },
  ];
  // All columns: Finance's Commission Computation sheet, in its order and with its titles.
  const money = (v: string | null | undefined, paid?: boolean) =>
    v === null || v === undefined || D(v).isZero() ? (
      <span className="text-muted-foreground">–</span>
    ) : (
      <span className="inline-flex items-center gap-1 whitespace-nowrap">
        {paid && <Lock className="size-2.5 text-success" />}
        <Peso value={v} />
      </span>
    );
  const code = (c: string | null) => (c ? <span title={agentNameOf(view.agentNames, c) ?? undefined}>{c}</span> : '–');
  const num = (header: string, id: string, get: (l: WorksheetLine) => React.ReactNode): ColumnDef<WorksheetLine> => ({ header, id, meta: { numeric: true }, cell: ({ row }) => get(row.original) });
  const sheet: ColumnDef<WorksheetLine>[] = [
    ...pick,
    { header: 'INVOICE DATE', accessorKey: 'invoiceDate', cell: ({ row }) => <span className="whitespace-nowrap">{fmtDate(row.original.invoiceDate)}</span> },
    { header: 'INVOICE REFERENCE', accessorKey: 'invoiceNo' },
    { header: 'CUSTOMER NAME', accessorKey: 'customerName', meta: { className: 'max-w-[220px] truncate' } },
    { header: 'SALES CHANNEL', accessorKey: 'channel', cell: ({ row }) => row.original.channel ?? '–' },
    { header: 'ACCOUNT SPECIALIST', id: 'asCode', cell: ({ row }) => code(row.original.asCode) },
    { header: 'SALES SPECIALIST', id: 'ssCode', cell: ({ row }) => code(row.original.ssCode) },
    { header: 'SALES MANAGER', id: 'smCode', cell: ({ row }) => code(row.original.smCode) },
    { header: 'COMMISSION STRUCTURE', accessorKey: 'structure', cell: ({ row }) => (row.original.commissionType === 'SPECIAL' ? 'SPECIAL' : row.original.structure ? salesStructureLabel(row.original.structure) : '–') },
    { header: 'PRODUCT CODE', accessorKey: 'itemNumber' },
    { header: 'PRODUCT DESCRIPTION', accessorKey: 'itemDescription', meta: { className: 'max-w-[220px] truncate' } },
    num('VOLUME', 'liters', (l) => <Qty value={l.liters} />),
    num('TOTAL SALES', 'totalSales', (l) => <Peso value={l.totalSales} />),
    num('SELLING PRICE', 'selling', (l) => (l.sellingPricePerLiter ? formatDecimal(l.sellingPricePerLiter, 2) : '–')),
    num('SRP PER LITER', 'srp', (l) => (l.srpPerLiter ? <FinanceCell column={SRP_COLUMN} row={{ line: l, amount: l.total, components: {} }} /> : '–')),
    { header: 'COLLECTION DATE', accessorKey: 'collectionDate', cell: ({ row }) => <span className="whitespace-nowrap">{fmtDate(row.original.collectionDate)}</span> },
    { header: 'COLLECTION REFERENCE', accessorKey: 'orNo' },
    num('COLLECTION PERIOD', 'days', (l) => l.actualDays),
    { header: 'TERMS', accessorKey: 'term', cell: ({ row }) => COMMISSION_TERM_LABELS[row.original.term] },
    { header: 'PRICING COMPLIANCE', accessorKey: 'pricing', cell: ({ row }) => (row.original.pricing === null ? '–' : row.original.pricing === 'STANDARD' ? 'STANDARD' : <span className="text-muted-foreground">NON-STANDARD</span>) },
    num('VOL RATE', 'volRate', (l) => (l.as.volumeRate ? formatDecimal(l.as.volumeRate, 3) : '–')),
    num('VOL AMOUNT', 'volAmount', (l) => money(l.as.volumeAmount)),
    num('PRICE EXCESS', 'excess', (l) => money(l.as.priceExcess)),
    num('PRICE COMMISSION RATE', 'priceRate', (l) => (l.as.priceRate ? `${D(l.as.priceRate).times(100).toFixed()}%` : '–')),
    num('PRICE COMMISSION AMOUNT', 'priceAmount', (l) => money(l.as.priceAmount)),
    num('TOTAL P&V COMMISSIONS', 'pv', (l) => money(l.as.total)),
    num('LESS: TP COMMISSIONS', 'lessTp', (l) => money(l.as.lessTp)),
    num('NET P&V COMM RECEIVABLE (AS)', 'asPaid', (l) => money(l.as.payout, isPaid(l, 'AS'))),
    num('SASI-AMOUNT (SS)', 'sasi', (l) => money(l.payouts.find((p) => p.role === 'SS')?.components.SASI)),
    num('AMSI-AMOUNT (SS)', 'amsiSs', (l) => money(l.payouts.find((p) => p.role === 'SS')?.components.AMSI)),
    num('TOTAL OVERRIDE COMMISSION (SS)', 'ssPaid', (l) => money(l.ss.payout, isPaid(l, 'SS'))),
    num('AMSI-AMOUNT (SM)', 'smPaid', (l) => money(l.sm.payout, isPaid(l, 'SM'))),
    { header: 'TPF NO.', accessorKey: 'tpfNo', cell: ({ row }) => row.original.tpfNo ?? '' },
    num('TP COMMISSION', 'tpPaid', (l) => money(l.tp.payout, isPaid(l, 'TP'))),
    { header: 'SC CODE', accessorKey: 'scCode', cell: ({ row }) => row.original.scCode ?? '' },
    num('SPECIAL COMMISSION', 'scPaid', (l) => money(l.sc.payout, isPaid(l, 'SC'))),
    totalCol,
    { header: '', id: 'flags', enableSorting: false, cell: ({ row }) => <LineFlags l={row.original} /> },
  ];

  const filters: [Filter, string][] = [
    ['all', `All (${view.lines.length.toLocaleString()})`],
    ['paying', `Paying (${count((l) => l.payouts.length > 0).toLocaleString()})`],
    ['held', `On hold (${view.summary.exceptionLines})`],
    ...(view.summary.resolvedLines ? ([['resolved', `Resolved (${view.summary.resolvedLines})`]] as [Filter, string][]) : []),
    ['manual', `Manual (${count(hasManual)})`],
    ['cm', `Credit memo (${count(hasCm)})`],
    ...(view.register.paidElsewhereLines ? ([['paidBefore', `Paid before (${view.register.paidElsewhereLines})`]] as [Filter, string][]) : []),
    ...(view.register.possiblyPaidLines ? ([['possiblyPaid', `Possibly paid (${view.register.possiblyPaidLines})`]] as [Filter, string][]) : []),
    ...(view.lines.some((l) => l.carriedFrom) ? ([['carried', `Carried forward (${count((l) => !!l.carriedFrom)})`]] as [Filter, string][]) : []),
    ...(view.lines.some(tpfSuggested) ? ([['tpfSuggested', `TPF suggested (${count(tpfSuggested)})`]] as [Filter, string][]) : []),
  ];

  return (
    <>
      <div className="mb-2 flex flex-wrap items-center gap-3">
        <div className="relative w-80">
          <Search className="absolute left-2 top-2 size-3.5 text-muted-foreground" />
          <Input
            className="pl-7"
            placeholder="Search customer, invoice, item, agent code or name, TPF, SC"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
          />
        </div>
        <Select
          value={channel}
          onChange={(e) => {
            setChannel(e.target.value);
            setPage(1);
          }}
          className="w-52"
          aria-label="Sales channel"
        >
          <option value="">All sales channels</option>
          {channels.map(([c, n]) => (
            <option key={c} value={c}>
              {c === NO_CHANNEL ? 'No channel' : c} ({n.toLocaleString()})
            </option>
          ))}
        </Select>
        <span className="ml-auto flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
          {bagani.size > 0 && (
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block size-3 rounded-sm border border-blue-300 bg-blue-100" /> Bagani item
            </span>
          )}
          <span>
            {plural(rows.length, 'line')} · <Peso value={rowsTotal} className="font-semibold text-foreground" />
          </span>
          {canWrite && rows.length > shown.length && !allRows && (
            <button className="underline" onClick={() => setSelected(new Set(rows.map((l) => l.id)))}>
              select all {rows.length.toLocaleString()}
            </button>
          )}
          <Pills
            value={full ? 'full' : 'compact'}
            onChange={(k) => setFull(k === 'full')}
            options={[
              ['compact', 'Compact'],
              ['full', 'All columns'],
            ]}
          />
        </span>
      </div>
      <div className="mb-2">
        <Pills value={filter} onChange={setFilter} options={filters} />
      </div>
      {canWrite && filter === 'tpfSuggested' && <TpfSuggestionsPanel view={view} lines={rows} />}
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
      <DataTable
        columns={full ? sheet : compact}
        data={shown}
        onRowClick={(l) => setOpenId(l.id)}
        rowClassName={(l) => (bagani.has(l.itemNumber) ? 'bg-blue-100/70 hover:bg-blue-100' : l.exceptions.length && !l.resolution ? 'bg-amber-50/50' : undefined)}
        empty={q || channel || filter !== 'all' ? 'No line matches the search or filter.' : 'No lines.'}
      />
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
  const [tpfNo, setTpfNo] = useState(line?.tpfNo ?? line?.tpfSuggested?.[0] ?? '');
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
        {line?.tpfSuggested?.length ? <span className="text-xs text-muted-foreground">Suggested: {line.tpfSuggested.join(', ')} (not set yet)</span> : null}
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


/** One line's full trace, column by column as Finance's sheet computes it; Finance can set its manual columns here. */
function LineDetail({ line: l, view, canWrite, onClose }: { line: WorksheetLine; view: WorksheetView; canWrite?: boolean; onClose: () => void }) {
  const yes = (b: boolean) => (b ? 'YES' : 'NO');
  const ov = l.overrides ?? {};
  const manual = (set: boolean) => (set ? <Badge tone="primary" className="ml-1">manual</Badge> : null);
  const titles = ['Invoice and collection', 'Channel, structure and agents', 'Term and pricing', 'Account Specialist (AS)', 'Sales Specialist and Manager (SS, SM)', 'Third party and special commission (TP, SC)'];
  const rows: [string, React.ReactNode][][] = [
    [
      ['Invoice reference / date', `${l.invoiceNo} · ${fmtDate(l.invoiceDate)}`],
      ['Collection reference / date', `${l.orNo} · ${fmtDate(l.collectionDate)}`],
      ['Customer name', l.customerName],
      ['Product code / description', `${l.itemNumber} · ${l.itemDescription}`],
      ['Volume', <Qty key="l" value={l.liters} suffix="L" />],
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
      ['Sales channel', l.channel ?? '—'],
      ['Commission structure', l.structure ? salesStructureLabel(l.structure) : '—'],
      ['Comm type', l.commissionType ?? '—'],
      ['Commission', l.commissionCode === 'SPECIAL' ? 'SPECIAL (TP and SC only)' : l.commissionCode ? COMMISSION_CODE_LABELS[l.commissionCode] : '—'],
      ...(['AS', 'SS', 'SM'] as const).map((r): [string, React.ReactNode] => {
        const c = r === 'AS' ? l.asCode : r === 'SS' ? l.ssCode : l.smCode;
        return [r, c ? (c === 'IH' ? 'IH (in-house: nobody is paid)' : codeAndName(view.agentNames, c)) : '—'];
      }),
    ],
    [
      ['Collection period (days)', String(l.actualDays)],
      ['Terms', COMMISSION_TERM_LABELS[l.term]],
      ['Credit approval', <span key="ca">{yes(l.creditApproved)}{manual(ov.creditApproved != null)}</span>],
      ['Selling price (total sales ÷ volume)', <Peso key="s" value={l.sellingPricePerLiter} dp={4} />],
      ['SRP per liter', <span key="srp"><Peso value={l.srpPerLiter} dp={4} />{manual(!!ov.srpPerLiter)}<span className="ml-1 text-xs text-muted-foreground">{l.srpSource?.kind === 'ERIC6' ? `ERIC6 ${l.srpSource.list}, from ${fmtDate(l.srpSource.from)}${l.srpSource.similarTo ? ` · price of similar item ${l.srpSource.similarTo.itemNumber}${l.srpSource.similarTo.description ? ` (${l.srpSource.similarTo.description})` : ''}` : ''}` : l.srpSource?.kind === 'SO' ? soPriceText(l.srpSource) : l.srpSource?.kind === 'PRICELIST' ? 'channel pricelist' : ''}{l.srpDate ? ` · looked up on ${fmtDate(l.srpDate)}${soText(l)}` : ''}</span></span>],
      ['Sales order', <span key="so">{l.salesOrder && 'soNo' in l.salesOrder ? `${l.salesOrder.soNo}, SO date ${fmtDate(l.salesOrder.orderDate)}` : l.salesOrder && 'notFound' in l.salesOrder ? <span className="text-muted-foreground">Not found: {l.salesOrder.notFound}</span> : '–'}</span>],
      [
        'Discounts',
        <span key="dc">
          {DISCOUNT_KEYS.filter((k) => l.discounts[k]).map((k) => DISCOUNT_LABELS[k]).join(', ') || 'none'}
          {manual(Object.keys(ov.discounts ?? {}).length > 0)}
        </span>,
      ],
      ['Total discounting', <Peso key="d" value={l.discountAmount} />],
      ['Total SRP amt price less discounts', <Peso key="sl" value={l.srpLessDiscounts} />],
      ['Pricing compliance', l.pricing ?? '—'],
      ['Term compliance', l.termCompliance],
    ],
    [
      ['For P&V commission? (AS)', yes(l.as.eligible)],
      ['Vol liter sales (AS)', <Qty key="al" value={l.as.liters} />],
      ['Volume rate', <Peso key="vr" value={l.as.volumeRate} dp={3} />],
      ['Volume amount', <Peso key="vc" value={l.as.volumeAmount} />],
      ['Price excess', <span key="pe"><Peso value={l.as.priceExcess} dp={4} />{ov.noPriceCommission ? <Badge tone="primary" className="ml-1">no price commission</Badge> : null}</span>],
      ['Price commission rate', l.as.priceRate === null ? '—' : `${D(l.as.priceRate).times(100).toFixed()}%`],
      ['Price commission amount', <Peso key="pc" value={l.as.priceAmount} />],
      ['Total P&V commissions', <Peso key="t" value={l.as.total} />],
      ['Less: TP commissions', <Peso key="tp" value={l.as.lessTp} />],
      ['Net P&V commissions', <Peso key="n" value={l.as.net} />],
      ['Non-standard V comm', <Peso key="f" value={l.as.nonStandardFloor} />],
      ['Net P&V comm receivable (AS)', <Peso key="ap" value={l.as.payout} className="font-semibold" />],
    ],
    [
      ['For SASI? / For AMSI? (SS)', `${yes(l.ss.sasi)} / ${yes(l.ss.amsi)}`],
      ['SASI-rate (SS)', <Peso key="sr" value={l.ss.sasiRate} />],
      ['SASI-amount (SS)', <Peso key="sa" value={l.ss.sasiAmount} />],
      ['Total P&V (AMSI base)', <Peso key="ab" value={l.ss.amsiBase} />],
      ['AMSI-amount (SS)', <Peso key="as" value={l.ss.amsiAmount} />],
      ['Total override commission (SS)', <Peso key="sp" value={l.ss.payout} className="font-semibold" />],
      ['AMSI-amount (SM)', <Peso key="mp" value={l.sm.payout} className="font-semibold" />],
    ],
    [
      ['TPF no.', l.tpfNo ? `${l.tpfNo} → ${l.tp.code ? codeAndName(view.agentNames, l.tp.code) : '?'} · ₱${l.tp.perLiter ?? '?'}/L` : 'none'],
      ['TP commission', <Peso key="tpp" value={l.tp.payout} className="font-semibold" />],
      ['SC code', l.scCode ? `${l.scCode} → ${l.sc.code ? codeAndName(view.agentNames, l.sc.code) : '?'} · ₱${l.sc.perLiter ?? '?'}/L` : 'none'],
      ['Special commission', <Peso key="scp" value={l.sc.payout} className="font-semibold" />],
      ['Line total', <Peso key="lt" value={l.total} className="font-semibold" />],
    ],
  ];
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()} title={`${l.invoiceNo} · ${l.itemNumber}`} description={`${l.customerName} · ${l.itemDescription}`} width="max-w-3xl">
      <div className="mb-3 rounded-md border border-border bg-muted/30 p-3">
        <div className="mb-1.5 flex items-center justify-between gap-2 text-[13px]">
          <span className="font-medium">Paid on this line</span>
          <span>
            Line total <Peso value={l.total} className="font-semibold" />
          </span>
        </div>
        <PayeeChips l={l} names={view.agentNames} />
      </div>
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
          <section key={i} className="rounded-md border border-border">
            <h3 className="border-b border-border bg-muted/40 px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{titles[i]}</h3>
            <dl className="grid grid-cols-[200px_1fr] gap-x-3 gap-y-1 p-3 text-[13px]">
              {group.map(([k, val]) => (
                <div key={k} className="contents">
                  <dt className="text-muted-foreground">{k}</dt>
                  <dd>{val}</dd>
                </div>
              ))}
            </dl>
          </section>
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
                      <AgentCode code={p.code} names={view.agentNames} />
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

/**
 * Lines without a TPF whose customer has a recurring TP agreement, grouped by the suggested TPF: one click sets it on
 * a group. Lines with more than one possible TPF are set one by one (open the line).
 */
function TpfSuggestionsPanel({ view, lines }: { view: WorksheetView; lines: WorksheetLine[] }) {
  const save = useSaveInputs();
  const groups = useMemo(() => {
    const byTpf = new Map<string, WorksheetLine[]>();
    for (const l of lines) if (l.tpfSuggested?.length === 1) (byTpf.get(l.tpfSuggested[0]!) ?? byTpf.set(l.tpfSuggested[0]!, []).get(l.tpfSuggested[0]!)!).push(l);
    return [...byTpf.entries()].sort((a, b) => b[1].length - a[1].length);
  }, [lines]);
  const several = lines.filter((l) => (l.tpfSuggested?.length ?? 0) > 1).length;
  const tpfOf = (no: string) => view.options.tpfs.find((t) => t.tpfNo.toUpperCase() === no.toUpperCase());
  return (
    <div className="mb-2 rounded-md border border-border bg-muted/30 px-3 py-2 text-[13px]">
      <p className="mb-1.5 text-xs text-muted-foreground">
        Each group is one customer's recurring TP agreement. Check the lines below, then set the TPF on the whole group, or tick only some lines and set it from the
        selection.
      </p>
      <table className="w-full">
        <tbody>
          {groups.map(([no, ls]) => {
            const t = tpfOf(no);
            const customers = [...new Set(ls.map((l) => l.customerName))];
            const pending = save.isPending && save.variables?.tpfNo === no;
            return (
              <tr key={no} className="border-b border-border last:border-0">
                <td className="py-1 pr-2 font-medium">{no}</td>
                <td className="py-1 pr-2">
                  {t ? `${t.tpCode} · ₱${t.amountPerLiter ?? '?'}/L` : ''}
                </td>
                <td className="max-w-[320px] truncate py-1 pr-2 text-muted-foreground" title={customers.join(', ')}>
                  {customers.join(', ')}
                </td>
                <td className="py-1 text-right">
                  <Button size="sm" variant="outline" disabled={save.isPending} onClick={() => save.mutate({ lineIds: ls.map((l) => l.id), tpfNo: no })}>
                    {pending ? 'Setting…' : `Set on ${plural(ls.length, 'line')}`}
                  </Button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {several > 0 && <p className="mt-1.5 text-xs text-muted-foreground">{plural(several, 'line')} could take more than one TPF: open each line to choose.</p>}
      {save.error && <Alert className="mt-2">{save.error.message}</Alert>}
    </div>
  );
}

/** Commission worksheet → Import Finance's inputs (from the Commission Computation sheet of a master data upload). */
function FinanceInputsButton({ batchId }: { batchId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)} title="Copy Finance's TPF NO., SC CODE, credit approval, discount flags and blanked price excess from their workbook onto this upload's lines">
        <FileSpreadsheet />
        Import Finance's inputs
      </Button>
      {open && <FinanceInputsDialog batchId={batchId} onClose={() => setOpen(false)} />}
    </>
  );
}

const INPUT_LABELS: Record<keyof FinanceInputsPreview['counts'], string> = {
  tpfNo: 'TPF no.',
  scCode: 'SC code',
  creditApproved: 'Credit approval',
  discounts: 'Discount flags',
  noPriceCommission: 'No price commission',
};

function FinanceInputsDialog({ batchId, onClose }: { batchId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const sources = useQuery({ queryKey: ['finance-inputs-sources'], queryFn: () => api<FinanceInputsSource[]>('/commission-worksheet/finance-inputs/sources') });
  const [sourceId, setSourceId] = useState<string>('');
  const source = sourceId || sources.data?.[0]?.id || '';
  const preview = useQuery({
    queryKey: ['finance-inputs-preview', batchId, source],
    queryFn: () => api<FinanceInputsPreview>('/commission-worksheet/finance-inputs/preview', { method: 'POST', json: { batchId, sourceId: source } }),
    enabled: !!source,
  });
  const apply = useMutation({
    mutationFn: () => api<FinanceInputsResult>('/commission-worksheet/finance-inputs/apply', { method: 'POST', json: { batchId, sourceId: source } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['commission-worksheet'] }),
  });
  const p = preview.data;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Import Finance's inputs" description="From the Commission Computation sheet of Finance's workbook, onto the lines of this upload (every month)" className="max-w-2xl">
        <div className="space-y-3 text-[13px]">
          {sources.data && sources.data.length === 0 && (
            <Alert tone="info">
              No master data upload has the Commission Computation sheet yet. Upload Finance's commission workbook on the{' '}
              <Link to="/master-data" className="underline">
                Master data import
              </Link>{' '}
              page (you don't have to commit it), then come back.
            </Alert>
          )}
          {!!sources.data?.length && (
            <Field label="Finance's workbook (master data upload)">
              <Select value={source} onChange={(e) => setSourceId(e.target.value)}>
                {sources.data.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.fileName} · {fmtDateTime(s.createdAt)} · {plural(s.rows, 'line')}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {preview.isFetching && <p className="text-muted-foreground">Matching Finance's lines with this upload…</p>}
          {preview.error && <Alert>{preview.error.message}</Alert>}
          {p && !preview.isFetching && !apply.data && (
            <>
              <p>
                {p.financeRows.toLocaleString()} lines in Finance's sheet: <b>{p.matched.toLocaleString()} matched</b> a line of this upload
                {p.matchedOtherOr ? ` (${p.matchedOtherOr.toLocaleString()} on invoice and item, with another OR no.)` : ''}, {p.unmatchedCount.toLocaleString()} didn't.{' '}
                <b>{plural(p.changing, 'line')}</b> will change, {p.unchanged.toLocaleString()} already match.
              </p>
              <ul className="list-disc pl-5">
                {(Object.keys(INPUT_LABELS) as (keyof typeof INPUT_LABELS)[])
                  .filter((k) => p.counts[k] > 0)
                  .map((k) => (
                    <li key={k}>
                      {INPUT_LABELS[k]}: {plural(p.counts[k], 'line')}
                    </li>
                  ))}
              </ul>
              {(p.unknownTpf.length > 0 || p.unknownSc.length > 0) && (
                <Alert tone="warning">
                  Not in the app's listings, so not set: {[...p.unknownTpf.map((t) => `TPF ${t}`), ...p.unknownSc.map((s) => `SC ${s}`)].join(', ')}. Add them on the TP &amp; SC page and import again.
                </Alert>
              )}
              {p.paidSkipped.length > 0 && (
                <Alert tone="warning">
                  {plural(p.paidSkipped.length, 'line')} left as they are: the change would alter commission already paid (e.g. {p.paidSkipped[0]!.invoiceNo} {p.paidSkipped[0]!.itemNumber}:{' '}
                  {p.paidSkipped[0]!.reason}). Reopen the payout batch first to change them.
                </Alert>
              )}
              {(p.notImported.pricingTyped > 0 || p.notImported.totalSalesDiffers > 0) && (
                <p className="text-xs text-muted-foreground">
                  Not imported, for Finance to decide: pricing compliance typed by hand on {plural(p.notImported.pricingTyped, 'line')} (open question 69), a different total
                  sales on {plural(p.notImported.totalSalesDiffers, 'line')} (credit memos or VAT, question 72).
                </p>
              )}
              {p.unmatchedCount > 0 && (
                <details className="text-xs">
                  <summary className="cursor-pointer text-muted-foreground">Finance's lines not found in this upload ({p.unmatchedCount.toLocaleString()})</summary>
                  <ul className="mt-1 max-h-40 overflow-auto pl-4">
                    {p.unmatched.map((u) => (
                      <li key={u.sheetRow}>
                        Row {u.sheetRow}: {u.invoiceNo} · {u.itemNumber} · {u.orNo}
                      </li>
                    ))}
                    {p.unmatchedCount > p.unmatched.length && <li>…and {(p.unmatchedCount - p.unmatched.length).toLocaleString()} more</li>}
                  </ul>
                </details>
              )}
            </>
          )}
          {apply.data && (
            <Alert tone="info">
              {plural(apply.data.updated, 'line')} updated{apply.data.paidSkipped ? `; ${plural(apply.data.paidSkipped, 'line')} left as they are (commission already paid)` : ''}. The worksheet
              shows the new figures.
            </Alert>
          )}
          {apply.error && <Alert>{apply.error.message}</Alert>}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose} disabled={apply.isPending}>
              {apply.data ? 'Close' : 'Cancel'}
            </Button>
            {!apply.data && (
              <Button onClick={() => apply.mutate()} disabled={!p || preview.isFetching || apply.isPending || p.changing === 0}>
                {apply.isPending ? 'Importing…' : `Import on ${plural(p?.changing ?? 0, 'line')}`}
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** " (SO date of SO…)" when the SRP date is the line's SO date. */
/** An SRP taken from the SO: its unit price ÷ the liters in the unit. */
const soPriceText = (s: { soNo: string; unitPrice: string; litersPerUnit: string; litersFrom: 'SO' | 'PACKAGING' }) =>
  `unit price on ${s.soNo}: ₱${formatDecimal(s.unitPrice, 2)} ÷ ${formatDecimal(s.litersPerUnit, 2)} L${s.litersFrom === 'PACKAGING' ? ' (liters from the packaging: ERIC6 has none)' : ''}`;
const soText = (l: Pick<WorksheetLine, 'srpDate' | 'salesOrder'>) =>
  l.salesOrder && 'soNo' in l.salesOrder && l.salesOrder.orderDate === l.srpDate ? ` (SO date of ${l.salesOrder.soNo})` : '';

/** The SRP PER LITER column of Finance's per-agent sheet (for its "where it came from" hover). */
const SRP_COLUMN: FinanceColumn = { key: 'srp', title: 'SRP PER LITER', kind: 'money', value: (r) => r.line.srpPerLiter };

/** A cell of Finance's per-agent sheet: "–" for nothing, as Finance's; the SRP says where it came from. */
function FinanceCell({ column: c, row }: { column: FinanceColumn; row: FinanceSheetRow }) {
  const v = c.value(row);
  if (c.kind === 'text') return <span title={v ?? ''}>{v ?? '–'}</span>;
  if (v === null || (c.kind !== 'int' && c.kind !== 'rate' && D(v).isZero())) return <span className="text-muted-foreground">–</span>;
  const shown = c.kind === 'qty' ? formatDecimal(v, 2) : c.kind === 'rate' ? formatDecimal(v, 3) : c.kind === 'pct' ? `${v}%` : c.kind === 'int' ? v : formatDecimal(v, 2);
  if (c.key !== 'srp') return <span className="num whitespace-nowrap">{shown}</span>;
  const src = row.line.srpSource;
  const from =
    (!src ? '' : src.kind === 'ERIC6' ? `ERIC6 ${src.list}, from ${fmtDate(src.from)}${src.similarTo ? ` · price of similar item ${src.similarTo.itemNumber}` : ''}` : src.kind === 'SO' ? soPriceText(src) : src.kind === 'TYPED' ? 'Typed by Finance on this line' : 'Channel pricelist') +
    (row.line.srpDate ? `, looked up on ${fmtDate(row.line.srpDate)}${soText(row.line)}` : '');
  return (
    <span className="num whitespace-nowrap underline decoration-dotted underline-offset-2" title={from}>
      {shown}
    </span>
  );
}
