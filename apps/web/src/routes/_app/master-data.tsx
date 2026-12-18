import { createFileRoute, Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { Check, FileSpreadsheet, Search, Trash2, Upload, X } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import {
  CHANNELS,
  formatDecimal,
  MASTER_LIST_LABELS,
  salesStructureLabel,
  TP_TYPE_LABELS,
  type CustomerRecord,
  type ErpNameUse,
  type ErpSalesmanRecord,
  type ImportBatchView,
  type MasterImportView,
  type MasterList,
  type MasterRowView,
  type PersonRecord,
  type PricelistItemRecord,
  type SalesStructure,
  type ScRecord,
  type TpfRecord,
  type TpType,
} from '@ocs/shared';
import { AgentCode, CHANGE_TONE, Missing, Pills, Tabs } from '@/components/app/master-data-ui';
import { Button } from '@/components/ui/button';
import { DataTable, Pager } from '@/components/ui/data-table';
import { Alert, Badge, Card, CardContent, CardHeader, CardTitle, Field, Input, PageHeader } from '@/components/ui/primitives';
import { api, type Paged } from '@/lib/api';
import { can } from '@/lib/auth';
import { cn, fmtDateTime, todayIso } from '@/lib/utils';

export const Route = createFileRoute('/_app/master-data')({ component: MasterDataPage });

const BUSY = ['UPLOADED', 'VALIDATING'];
const STATUS: Record<string, { label: string; tone: 'default' | 'primary' | 'success' | 'warning' | 'danger' | 'outline' }> = {
  UPLOADED: { label: 'Queued', tone: 'outline' },
  VALIDATING: { label: 'Reading…', tone: 'primary' },
  VALIDATED: { label: 'Ready to commit', tone: 'warning' },
  FAILED: { label: 'Failed', tone: 'danger' },
  COMMITTED: { label: 'Committed', tone: 'success' },
  DISCARDED: { label: 'Discarded', tone: 'outline' },
};
const Status = ({ status }: { status: string }) => <Badge tone={STATUS[status]?.tone ?? 'default'}>{STATUS[status]?.label ?? status}</Badge>;

/** The page each list is kept on after it's committed. */
const LIST_PAGE: Record<MasterList, string> = { customers: '/customers', people: '/people', pricelist: '/pricelists', tpf: '/tp-sc', sc: '/tp-sc', salesmen: '/master-data' };

function MasterDataPage() {
  const qc = useQueryClient();
  const canWrite = can('masterdata:write');
  const fileRef = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [deleted, setDeleted] = useState<(DeleteResult & { fileName: string }) | null>(null);

  const history = useQuery({
    queryKey: ['master-imports'],
    queryFn: () => api<ImportBatchView[]>('/master-data/imports'),
    refetchInterval: (q) => (q.state.data?.some((b) => BUSY.includes(b.status)) ? 1500 : false),
  });
  const view = useQuery({
    queryKey: ['master-import', selected],
    queryFn: () => api<MasterImportView>(`/master-data/imports/${selected}`),
    enabled: !!selected,
    refetchInterval: (q) => (q.state.data && BUSY.includes(q.state.data.batch.status) ? 1500 : false),
  });
  const upload = useMutation({
    mutationFn: async () => {
      const file = fileRef.current?.files?.[0];
      if (!file) throw new Error('Choose a file first');
      const fd = new FormData();
      fd.append('file', file);
      return api<MasterImportView>('/master-data/imports', { method: 'POST', body: fd });
    },
    onSuccess: (v) => {
      setSelected(v.batch.id);
      if (fileRef.current) fileRef.current.value = '';
      void qc.invalidateQueries({ queryKey: ['master-imports'] });
    },
  });

  const cols: ColumnDef<ImportBatchView>[] = [
    { header: 'Uploaded', accessorKey: 'createdAt', cell: ({ getValue }) => fmtDateTime(getValue<string>()) },
    { header: 'File', accessorKey: 'fileName' },
    { header: 'Status', accessorKey: 'status', cell: ({ getValue }) => <Status status={getValue<string>()} /> },
    { header: 'Rows', accessorKey: 'rowCount', meta: { numeric: true } },
    { header: 'By', accessorKey: 'uploadedBy' },
  ];

  return (
    <>
      <PageHeader
        title="Master data import"
        description="Upload ERIC6's Employee Master and Customer Master exports (or Finance's commission workbook). They are read, compared with what is saved, and saved when you commit. Upload again whenever ERIC6 changes."
      />
      <div className="grid gap-3 lg:grid-cols-[340px_1fr]">
        <Card>
          <CardHeader>
            <CardTitle>Upload</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <Field label="ERIC6 export or commission workbook (.xlsm / .xlsx / .xls)">
              <input ref={fileRef} type="file" accept=".xlsx,.xlsm,.xls" className="text-xs file:mr-2 file:rounded file:border file:border-input file:bg-card file:px-2 file:py-1" />
            </Field>
            {upload.error && <Alert>{upload.error.message}</Alert>}
            <Button onClick={() => upload.mutate()} disabled={!canWrite || upload.isPending}>
              <Upload /> {upload.isPending ? 'Uploading…' : 'Upload & compare'}
            </Button>
            <div className="text-[11px] text-muted-foreground">
              <p>
                <b>From ERIC6:</b> upload the <b>Employee Master</b> first (its salesman teams, e.g. 000007 = IN HOUSE / JOYCE MEJARITO / M. SANTOS), then the{' '}
                <b>Customer Master</b>: each customer's channel (Customer Type), active status, and AS / SS / SM from its salesman team. Link each salesman name to
                its agent code once, in the preview.
              </p>
              <p className="mt-1">Finance's whole workbook can also be uploaded as it is (about 20 seconds to read). A file with only some of the sheets updates only those lists.</p>
              <p className="mt-1">Nothing is saved until you commit, and an import never deletes anything already saved.</p>
              <p className="mt-1">A made-up example is in /samples (COMMISSION MASTER DATA (SAMPLE).xlsx).</p>
            </div>
          </CardContent>
        </Card>
        <div className="min-w-0">
          <DataTable
            columns={cols}
            data={history.data ?? []}
            loading={history.isLoading}
            empty="No uploads yet."
            onRowClick={(r) => setSelected(r.id)}
            rowClassName={(r) => (r.id === selected ? 'bg-accent' : undefined)}
            maxHeight="300px"
          />
        </div>
      </div>
      {deleted && (
        <Alert tone="info" className="mt-3">
          Deleted {deleted.fileName}. Removed: {deleted.customers} customers ({deleted.customerVersions} assignments), {deleted.pricelists} pricelist, {deleted.tpf} TPF and {deleted.sc} SC records,{' '}
          {deleted.salesmen} salesman teams, {deleted.people} people
          {deleted.peopleKept ? ` (${deleted.peopleKept} kept: linked to a sign-in or used elsewhere)` : ''}.
        </Alert>
      )}
      {view.data && (
        <ImportDetail
          key={view.data.batch.id}
          v={view.data}
          canWrite={canWrite}
          onDeleted={(r) => {
            setDeleted({ ...r, fileName: view.data!.batch.fileName });
            setSelected(null);
          }}
        />
      )}
    </>
  );
}

/** What deleting an upload removed (apps/api/src/master-data/import.ts MasterDeleteResult). */
interface DeleteResult {
  customerVersions: number;
  customers: number;
  pricelists: number;
  tpf: number;
  sc: number;
  salesmen: number;
  people: number;
  peopleKept: number;
}

function ImportDetail({ v, canWrite, onDeleted }: { v: MasterImportView; canWrite: boolean; onDeleted: (r: DeleteResult) => void }) {
  const qc = useQueryClient();
  const b = v.batch;
  const busy = BUSY.includes(b.status);
  const found = v.lists.filter((l) => l.found);
  const [tab, setTab] = useState<MasterList>(found[0]?.list ?? 'customers');
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['master-import', b.id] });
    void qc.invalidateQueries({ queryKey: ['master-imports'] });
  };
  const discard = useMutation({ mutationFn: () => api(`/master-data/imports/${b.id}/discard`, { method: 'POST' }), onSuccess: refresh });
  const remove = useMutation({
    mutationFn: () => api<DeleteResult>(`/master-data/imports/${b.id}`, { method: 'DELETE' }),
    onSuccess: (r) => {
      onDeleted(r);
      void qc.invalidateQueries();
    },
  });
  const confirmDelete = () =>
    confirm(
      b.status === 'COMMITTED'
        ? `Delete "${b.fileName}" and everything it saved?

The customer assignments, pricelist, TPF and SC records and salesman teams it saved are removed, with the customers and people it added (people linked to a sign-in are kept). Records it changed are removed, not put back to their earlier values. The commission worksheet then puts those lines on hold until the data is imported again.

This can't be undone.`
        : `Delete "${b.fileName}"? Nothing from it was saved.`,
    );

  return (
    <Card className="mt-3 min-w-0">
      <CardHeader className="flex-wrap gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <FileSpreadsheet className="size-4 shrink-0 text-primary" />
          <CardTitle className="truncate">{b.fileName}</CardTitle>
          <Status status={b.status} />
        </div>
        {canWrite && b.status === 'VALIDATED' && (
          <Button variant="outline" size="sm" onClick={() => confirm('Discard this upload? Nothing from it has been saved.') && discard.mutate()} disabled={discard.isPending}>
            <X /> Discard
          </Button>
        )}
        {canWrite && !busy && (
          <Button variant="outline" size="sm" className="text-destructive" onClick={() => confirmDelete() && remove.mutate()} disabled={remove.isPending}>
            <Trash2 /> {remove.isPending ? 'Deleting…' : 'Delete'}
          </Button>
        )}
      </CardHeader>
      <CardContent>
        {remove.error && <Alert className="mb-3">{remove.error.message}</Alert>}
        {busy && <div className="py-10 text-center text-muted-foreground">Reading the workbook and comparing it with what is saved…</div>}
        {!busy && b.errors.length > 0 && (
          <Alert tone={b.status === 'FAILED' ? 'danger' : 'warning'} className="mb-3">
            {b.errors.map((e, i) => (
              <div key={i}>{e.message}</div>
            ))}
          </Alert>
        )}
        {!busy && b.status !== 'FAILED' && (
          <>
            <div className="mb-3 grid gap-2 sm:grid-cols-3 xl:grid-cols-6">
              {v.lists.map((l) => (
                <button
                  key={l.list}
                  disabled={!l.found}
                  onClick={() => setTab(l.list)}
                  className={cn('rounded-md border border-border p-2 text-left text-xs disabled:opacity-50', tab === l.list && 'border-primary bg-accent')}
                >
                  <div className="font-medium text-foreground">{MASTER_LIST_LABELS[l.list]}</div>
                  <div className="text-[11px] text-muted-foreground">{l.sheet}</div>
                  {l.found ? (
                    <div className="mt-1 flex flex-wrap gap-1">
                      <Badge tone="success">{l.NEW} new</Badge>
                      <Badge tone="primary">{l.UPDATED} changed</Badge>
                      <Badge tone="outline">{l.UNCHANGED} same</Badge>
                      {l.DUPLICATE > 0 && <Badge>{l.DUPLICATE} duplicate</Badge>}
                      {l.withIssues > 0 && <Badge tone="warning">{l.withIssues} to check</Badge>}
                    </div>
                  ) : (
                    <div className="mt-1 text-muted-foreground">Not in this file</div>
                  )}
                </button>
              ))}
            </div>
            {v.unknownAgentCodes.length > 0 && (
              <Alert tone="info" className="mb-3">
                <b>{v.unknownAgentCodes.length}</b> agent code{v.unknownAgentCodes.length === 1 ? '' : 's'} in this file match nobody in People (by code or alias). They import as they are, and commission is paid under each code as written. Optionally, add one as a
                person, or another spelling as an alias of an existing person, on the{' '}
                <Link to="/people" className="underline">
                  People
                </Link>{' '}
                page (after committing, it lists them). Most used: {v.unknownAgentCodes.slice(0, 12).map((u) => `${u.code} (${u.uses})`).join(', ')}
                {v.unknownAgentCodes.length > 12 ? '…' : ''}
              </Alert>
            )}
            {!!v.financeInputRows && (
              <Alert tone="info" className="mb-3">
                The Commission Computation sheet has <b>{v.financeInputRows.toLocaleString()}</b> lines with Finance's manual columns (TPF NO., SC CODE, credit approval,
                discount flags, blanked price excess). Copy them onto a deposit upload with <b>Import Finance's inputs</b> on the{' '}
                <Link to="/commission" className="underline">
                  Commission worksheet
                </Link>
                ; committing this upload isn't needed for that.
              </Alert>
            )}
            {b.status === 'VALIDATED' && !!v.erpNames?.length && <ErpNamesPanel v={v} canWrite={canWrite} onDone={refresh} />}
            {b.status === 'VALIDATED' && canWrite && <CommitPanel v={v} onDone={refresh} />}
            {v.commit && <CommitSummary v={v} />}
            <Tabs tabs={found.map((l) => [l.list, MASTER_LIST_LABELS[l.list]] as const)} value={tab} onChange={setTab} className="mt-3" />
            <RowsPanel batchId={b.id} list={tab} />
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** Share of a name's customers on its most used code below this: Finance splits them between codes. */
const SPLIT_SHARE = 0.8;

/**
 * ERIC6 salesman names → agent codes. A customer's AS / SS / SM are its salesman team's names; each is paid under the
 * code linked here (saved for later uploads). Prefilled with the code Finance's current assignments use most on the
 * same customers, for Finance to check.
 */
function ErpNamesPanel({ v, canWrite, onDone }: { v: MasterImportView; canWrite: boolean; onDone: () => void }) {
  const names = v.erpNames!;
  const [codes, setCodes] = useState<Record<string, string>>(() => Object.fromEntries(names.map((n) => [n.name, n.code ?? n.suggestions[0]?.code ?? ''])));
  const [showAll, setShowAll] = useState(false);
  const unlinked = names.filter((n) => !n.code);
  const save = useMutation({
    mutationFn: async () => {
      const list = names.filter((n) => codes[n.name]?.trim() && codes[n.name]!.trim().toUpperCase() !== n.code).map((n) => ({ name: n.name, agentCode: codes[n.name]!.trim() }));
      if (list.length) await api('/master-data/erp-names', { method: 'PUT', json: { names: list } });
      return api(`/master-data/imports/${v.batch.id}/reread`, { method: 'POST' });
    },
    onSuccess: onDone,
  });
  const shown = showAll || !unlinked.length ? names : unlinked;
  const used = (n: ErpNameUse) => (['AS', 'SS', 'SM'] as const).filter((r) => n.uses[r]).map((r) => `${r} ${n.uses[r]}`).join(' · ');
  const split = (n: ErpNameUse) => {
    const total = n.suggestions.filter((x) => x.from === 'customers' || x.uses).reduce((t, x) => t + x.uses, 0);
    return total > 0 && (n.suggestions[0]?.uses ?? 0) / total < SPLIT_SHARE;
  };
  return (
    <div className={cn('mb-3 rounded-md border p-3', 'border-border')}>
      <div className="mb-1 text-[13px] font-medium">ERIC6 salesman names → agent codes</div>
      <p className="mb-2 text-xs text-muted-foreground">
        Each customer's AS / SS / SM are the names in its ERIC6 salesman team. Commission is paid under the agent code linked to each name here (saved for every
        later upload). {unlinked.length ? (
          <b className="text-foreground">
            {unlinked.length} of {names.length} names have no code: leave a name blank if it isn't a paid agent, and its customers are in house in that position (no
            commission).
          </b>
        ) : (
          `All ${names.length} names are linked.`
        )}{' '}
        Codes are prefilled with the one Finance's current assignments use most on the same customers; check them. <b>Split</b>: Finance pays these customers under
        several codes, but ERIC6 gives them one name, so they will all go to the code you pick (or change the salesman in ERIC6).
      </p>
      <div className="max-h-[360px] overflow-auto rounded border border-border">
        <table className="w-full text-xs">
          <thead className="sticky top-0 bg-muted text-left">
            <tr>
              <th className="px-2 py-1">ERIC6 name</th>
              <th className="px-2 py-1">Customers (as)</th>
              <th className="px-2 py-1">Agent code</th>
              <th className="px-2 py-1">Finance's codes on the same customers</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((n) => (
              <tr key={n.name} className="border-t border-border">
                <td className="px-2 py-1 font-medium">
                  {n.name} {split(n) && <Badge tone="warning">Split</Badge>}
                </td>
                <td className="whitespace-nowrap px-2 py-1 text-muted-foreground">{used(n)}</td>
                <td className="px-2 py-1">
                  <Input
                    className="h-7 w-36"
                    value={codes[n.name] ?? ''}
                    disabled={!canWrite}
                    onChange={(e) => setCodes((c) => ({ ...c, [n.name]: e.target.value }))}
                    placeholder="blank = in house"
                  />
                </td>
                <td className="px-2 py-1">
                  <div className="flex flex-wrap gap-1">
                    {n.suggestions.map((x) => (
                      <button
                        key={x.code}
                        type="button"
                        disabled={!canWrite}
                        onClick={() => setCodes((c) => ({ ...c, [n.name]: x.code }))}
                        className="rounded border border-border px-1.5 py-0.5 hover:bg-accent"
                        title={x.from === 'people' ? 'A person in People has this name, alias or code' : `${x.uses} of these customers have ${x.code} in Finance's saved assignments`}
                      >
                        {x.code} <span className="text-muted-foreground">{x.from === 'people' ? (x.uses ? `${x.uses} · People` : 'People') : x.uses}</span>
                      </button>
                    ))}
                    {!n.suggestions.length && <span className="text-muted-foreground">none</span>}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        {canWrite && (
          <Button size="sm" onClick={() => save.mutate()} disabled={save.isPending}>
            <Check /> {save.isPending ? 'Saving…' : 'Save codes and read the file again'}
          </Button>
        )}
        {unlinked.length > 0 && unlinked.length < names.length && (
          <button type="button" className="text-xs underline" onClick={() => setShowAll((x) => !x)}>
            {showAll ? 'Show only names without a code' : `Show all ${names.length} names`}
          </button>
        )}
        {save.error && <Alert className="w-full">{save.error.message}</Alert>}
      </div>
    </div>
  );
}

function CommitPanel({ v, onDone }: { v: MasterImportView; onDone: () => void }) {
  const available = v.lists.filter((l) => l.found && l.rows - l.DUPLICATE > 0).map((l) => l.list);
  const [lists, setLists] = useState<MasterList[]>(available);
  const [customersFrom, setCustomersFrom] = useState(todayIso());
  const [pricelistFrom, setPricelistFrom] = useState(todayIso());
  const [pricelistName, setPricelistName] = useState(v.batch.fileName.replace(/\.(xlsx|xlsm)$/i, ''));
  const commit = useMutation({
    mutationFn: () => api<MasterImportView>(`/master-data/imports/${v.batch.id}/commit`, { method: 'POST', json: { lists, customersEffectiveFrom: customersFrom, pricelistEffectiveFrom: pricelistFrom, pricelistName } }),
    onSuccess: onDone,
  });
  const toggle = (l: MasterList) => setLists((x) => (x.includes(l) ? x.filter((y) => y !== l) : [...x, l]));
  const n = (l: MasterList) => v.lists.find((x) => x.list === l)!;
  return (
    <div className="rounded-md border border-primary/30 bg-accent/40 p-3">
      <div className="mb-2 text-[13px] font-medium">Commit</div>
      <div className="mb-3 flex flex-wrap gap-x-5 gap-y-1 text-[13px]">
        {available.map((l) => (
          <label key={l} className="flex items-center gap-1.5">
            <input type="checkbox" checked={lists.includes(l)} onChange={() => toggle(l)} />
            {MASTER_LIST_LABELS[l]}{' '}
            <span className="text-xs text-muted-foreground">
              ({l === 'pricelist' ? `${n(l).rows - n(l).DUPLICATE} items as a new version` : `${n(l).NEW} new, ${n(l).UPDATED} changed`})
            </span>
          </label>
        ))}
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        {lists.includes('customers') && (
          <Field label="Customers: new and changed assignments apply from" hint="An invoice before every assignment uses the customer's first one.">
            <Input type="date" value={customersFrom} onChange={(e) => setCustomersFrom(e.target.value)} />
          </Field>
        )}
        {lists.includes('pricelist') && (
          <>
            <Field label="Pricelist name">
              <Input value={pricelistName} onChange={(e) => setPricelistName(e.target.value)} placeholder="e.g. SEPTEMBER 2023 PRICELIST" />
            </Field>
            <Field label="Pricelist applies from" hint="Invoices from this date use these prices.">
              <Input type="date" value={pricelistFrom} onChange={(e) => setPricelistFrom(e.target.value)} />
            </Field>
          </>
        )}
      </div>
      {commit.error && <Alert className="mt-2">{commit.error.message}</Alert>}
      <Button className="mt-3" onClick={() => commit.mutate()} disabled={!lists.length || commit.isPending}>
        <Check /> {commit.isPending ? 'Saving…' : `Commit ${lists.length} list${lists.length === 1 ? '' : 's'}`}
      </Button>
    </div>
  );
}

function CommitSummary({ v }: { v: MasterImportView }) {
  const c = v.commit!;
  return (
    <Alert tone="info">
      Committed {fmtDateTime(v.batch.committedAt)}.{' '}
      {c.lists.map((l, i) => (
        <span key={l}>
          {i > 0 && ' · '}
          <Link to={LIST_PAGE[l]} className="underline">
            {MASTER_LIST_LABELS[l]}
          </Link>
          : {c.added[l] ?? 0} added, {c.updated[l] ?? 0} changed
          {l === 'customers' && ` (from ${c.customersEffectiveFrom})`}
          {l === 'pricelist' && ` (${c.pricelistName}, from ${c.pricelistEffectiveFrom})`}
        </span>
      ))}
    </Alert>
  );
}

type RowFilter = 'all' | 'NEW' | 'UPDATED' | 'UNCHANGED' | 'DUPLICATE' | 'issues';

function RowsPanel({ batchId, list }: { batchId: string; list: MasterList }) {
  const [filter, setFilter] = useState<RowFilter>('all');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const rows = useQuery({
    queryKey: ['master-rows', batchId, list, filter, q, page],
    queryFn: () => api<Paged<MasterRowView>>(`/master-data/imports/${batchId}/rows?list=${list}&filter=${filter}&page=${page}&pageSize=100${q ? `&q=${encodeURIComponent(q)}` : ''}`),
    // Keep the previous page on screen while the next loads, but only within the same list: another list's rows
    // don't have this list's fields (e.g. customer rows under the Pricelist columns crash the table).
    placeholderData: (prev) => (prev?.items.every((r) => r.list === list) ? prev : undefined),
  });
  const columns = useMemo(() => [...BASE_COLUMNS, ...RECORD_COLUMNS[list], ...TAIL_COLUMNS], [list]);
  return (
    <>
      <div className="mb-2 flex flex-wrap items-center gap-3">
        <Pills
          value={filter}
          onChange={(f) => {
            setFilter(f);
            setPage(1);
          }}
          options={[
            ['all', 'All'],
            ['NEW', 'New'],
            ['UPDATED', 'Changed'],
            ['UNCHANGED', 'Same'],
            ['DUPLICATE', 'Duplicates'],
            ['issues', 'To check'],
          ]}
        />
        <div className="relative w-64">
          <Search className="absolute left-2 top-2 size-3.5 text-muted-foreground" />
          <Input
            className="pl-7"
            placeholder="Search by name / code"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
          />
        </div>
      </div>
      <DataTable columns={columns} data={rows.data?.items ?? []} loading={rows.isLoading} empty="No rows." maxHeight="calc(100vh - 300px)" />
      {rows.data && <Pager page={page} pageSize={rows.data.pageSize} total={rows.data.total} onPage={setPage} />}
    </>
  );
}

type Col = ColumnDef<MasterRowView>;
const rec = <T,>(r: MasterRowView) => r.record as T;
const dec = (v: string | null) => (v === null ? <span className="text-muted-foreground">—</span> : <span className="num">{formatDecimal(v, 2)}</span>);

const BASE_COLUMNS: Col[] = [
  { header: 'Row', accessorKey: 'sheetRow', meta: { numeric: true } },
  {
    header: 'Change',
    accessorKey: 'change',
    cell: ({ row }) => (
      <Badge tone={CHANGE_TONE[row.original.change]}>{{ NEW: 'New', UPDATED: 'Changed', UNCHANGED: 'Same', DUPLICATE: 'Duplicate' }[row.original.change]}</Badge>
    ),
  },
];
const TAIL_COLUMNS: Col[] = [
  {
    header: 'What changes / to check',
    id: 'notes',
    cell: ({ row }) => (
      <div className="max-w-[460px] whitespace-normal text-xs">
        {row.original.changes.map((c) => (
          <div key={c}>{c}</div>
        ))}
        {row.original.issues.map((c) => (
          <div key={c} className="text-warning">
            {c}
          </div>
        ))}
      </div>
    ),
  },
];
const RECORD_COLUMNS: Record<MasterList, Col[]> = {
  customers: [
    { header: 'Customer', id: 'name', cell: ({ row }) => rec<CustomerRecord>(row.original).name },
    { header: 'NO# / code', id: 'no', cell: ({ row }) => rec<CustomerRecord>(row.original).customerNo ?? '' },
    { header: 'Salesman', id: 'sm-code', cell: ({ row }) => rec<CustomerRecord>(row.original).salesmanCode ?? '' },
    { header: 'Channel', id: 'ch', cell: ({ row }) => rec<CustomerRecord>(row.original).channel ?? <Missing /> },
    { header: 'AS', id: 'as', cell: ({ row }) => <AgentCode code={rec<CustomerRecord>(row.original).asCode} /> },
    { header: 'SS', id: 'ss', cell: ({ row }) => <AgentCode code={rec<CustomerRecord>(row.original).ssCode} /> },
    { header: 'SM', id: 'sm', cell: ({ row }) => <AgentCode code={rec<CustomerRecord>(row.original).smCode} /> },
    {
      header: 'Structure',
      id: 'st',
      cell: ({ row }) => {
        const s = rec<CustomerRecord>(row.original).structure;
        return s ? salesStructureLabel(s as SalesStructure) : <Missing />;
      },
    },
    { header: 'Comm type', id: 'ct', cell: ({ row }) => rec<CustomerRecord>(row.original).commissionType ?? <Missing /> },
    { header: 'With TP', id: 'tp', cell: ({ row }) => (rec<CustomerRecord>(row.original).withTp ? 'Yes' : '') },
    { header: 'Active', id: 'active', cell: ({ row }) => ({ true: 'Yes', false: 'No' })[String(rec<CustomerRecord>(row.original).active) as 'true' | 'false'] ?? '' },
  ],
  people: [
    { header: 'Code', id: 'code', cell: ({ row }) => rec<PersonRecord>(row.original).code },
    { header: 'Name', id: 'name', cell: ({ row }) => rec<PersonRecord>(row.original).fullName },
    { header: 'Status', id: 'status', cell: ({ row }) => rec<PersonRecord>(row.original).status },
    { header: 'Role', id: 'role', cell: ({ row }) => rec<PersonRecord>(row.original).role ?? '' },
  ],
  pricelist: [
    { header: 'Code', id: 'code', cell: ({ row }) => rec<PricelistItemRecord>(row.original).productCode },
    { header: 'Description', id: 'desc', cell: ({ row }) => rec<PricelistItemRecord>(row.original).description ?? '' },
    { header: 'Packaging', id: 'pkg', cell: ({ row }) => rec<PricelistItemRecord>(row.original).packaging ?? '' },
    { header: 'Liters', id: 'l', cell: ({ row }) => dec(rec<PricelistItemRecord>(row.original).litersPerPackage), meta: { numeric: true } },
    ...CHANNELS.map<Col>((ch) => ({ header: `${ch} / pkg`, id: ch, cell: ({ row }) => dec(rec<PricelistItemRecord>(row.original).prices[ch]), meta: { numeric: true } })),
  ],
  tpf: [
    { header: 'TPF no.', id: 'no', cell: ({ row }) => rec<TpfRecord>(row.original).tpfNo },
    { header: 'Type', id: 'type', cell: ({ row }) => (rec<TpfRecord>(row.original).type ? TP_TYPE_LABELS[rec<TpfRecord>(row.original).type as TpType] : <Missing />) },
    {
      header: 'For',
      id: 'for',
      cell: ({ row }) => {
        const t = rec<TpfRecord>(row.original);
        return t.type === 'ONE_TIME' ? (t.invoiceNo ?? '') : (t.customerName ?? '');
      },
    },
    { header: 'TP', id: 'tp', cell: ({ row }) => <AgentCode code={rec<TpfRecord>(row.original).tpCode} /> },
    { header: '₱ / L', id: 'amt', cell: ({ row }) => dec(rec<TpfRecord>(row.original).amountPerLiter), meta: { numeric: true } },
    { header: 'Notes', id: 'notes', cell: ({ row }) => <span className="text-xs">{rec<TpfRecord>(row.original).notes ?? ''}</span> },
  ],
  salesmen: [
    { header: 'Salesman', id: 'code', cell: ({ row }) => rec<ErpSalesmanRecord>(row.original).code },
    { header: 'AS', id: 'as', cell: ({ row }) => rec<ErpSalesmanRecord>(row.original).asName },
    { header: 'SS', id: 'ss', cell: ({ row }) => rec<ErpSalesmanRecord>(row.original).ssName },
    { header: 'SM', id: 'sm', cell: ({ row }) => rec<ErpSalesmanRecord>(row.original).smName },
    { header: 'Active', id: 'active', cell: ({ row }) => (rec<ErpSalesmanRecord>(row.original).active ? 'Yes' : 'No') },
  ],
  sc: [
    { header: 'SC code', id: 'code', cell: ({ row }) => rec<ScRecord>(row.original).scCode },
    { header: 'Special commission', id: 'kind', cell: ({ row }) => rec<ScRecord>(row.original).kind ?? '' },
    { header: 'Paid to', id: 'to', cell: ({ row }) => <AgentCode code={rec<ScRecord>(row.original).personCode} /> },
    { header: '₱ / L', id: 'amt', cell: ({ row }) => dec(rec<ScRecord>(row.original).amountPerLiter), meta: { numeric: true } },
  ],
};

