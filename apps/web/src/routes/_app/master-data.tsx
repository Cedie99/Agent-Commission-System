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
const LIST_PAGE: Record<MasterList, string> = { customers: '/customers', people: '/people', pricelist: '/pricelists', tpf: '/tp-sc', sc: '/tp-sc' };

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
        description="Upload Finance's commission workbook. Its Customer List (with the AGENTS list beside it), Pricelist, TPF Listing and Special Comm Listing are read, compared with what is saved, and saved when you commit."
      />
      <div className="grid gap-3 lg:grid-cols-[340px_1fr]">
        <Card>
          <CardHeader>
            <CardTitle>Upload</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <Field label="Commission workbook (.xlsx)">
              <input ref={fileRef} type="file" accept=".xlsx,.xlsm" className="text-xs file:mr-2 file:rounded file:border file:border-input file:bg-card file:px-2 file:py-1" />
            </Field>
            {upload.error && <Alert>{upload.error.message}</Alert>}
            <Button onClick={() => upload.mutate()} disabled={!canWrite || upload.isPending}>
              <Upload /> {upload.isPending ? 'Uploading…' : 'Upload & compare'}
            </Button>
            <div className="text-[11px] text-muted-foreground">
              <p>The whole workbook can be uploaded as it is (about 20 seconds to read). Other sheets are skipped. A file with only some of the sheets updates only those lists.</p>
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
          Deleted {deleted.fileName}. Removed: {deleted.customers} customers ({deleted.customerVersions} assignments), {deleted.pricelists} pricelist, {deleted.tpf} TPF and {deleted.sc} SC records, {deleted.people} people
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

The customer assignments, pricelist, TPF and SC records it saved are removed, with the customers and people it added (people linked to a sign-in are kept). Records it changed are removed, not put back to their earlier values. The commission worksheet then puts those lines on hold until the data is imported again.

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
            <div className="mb-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-5">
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
    { header: 'NO#', id: 'no', cell: ({ row }) => rec<CustomerRecord>(row.original).customerNo ?? '' },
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
  sc: [
    { header: 'SC code', id: 'code', cell: ({ row }) => rec<ScRecord>(row.original).scCode },
    { header: 'Special commission', id: 'kind', cell: ({ row }) => rec<ScRecord>(row.original).kind ?? '' },
    { header: 'Paid to', id: 'to', cell: ({ row }) => <AgentCode code={rec<ScRecord>(row.original).personCode} /> },
    { header: '₱ / L', id: 'amt', cell: ({ row }) => dec(rec<ScRecord>(row.original).amountPerLiter), meta: { numeric: true } },
  ],
};

