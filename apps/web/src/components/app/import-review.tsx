/**
 * Shared by the Imports page (sales, collections) and the Price Lists page:
 * sending a file, the preview with Commit / Discard, and the import history.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { Download, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { importPermission, type ImportBatchView, type ImportRowError, type ImportType } from '@ocs/shared';
import { ListPrice, Peso, Qty, StatusBadge } from '@/components/app/format';
import { Button } from '@/components/ui/button';
import { DataTable, Pager } from '@/components/ui/data-table';
import { Alert, Badge, Card, CardContent, CardHeader, CardTitle } from '@/components/ui/primitives';
import { api, download, type Paged } from '@/lib/api';
import { can } from '@/lib/auth';
import { cn, fmtDate, fmtDateTime } from '@/lib/utils';

interface StagedRow {
  rowNo: number;
  raw: Record<string, unknown>;
  parsed: Record<string, unknown> | null;
  errors: ImportRowError[];
  isDuplicate: boolean;
}
type CommitResult = ImportBatchView & { inserted: number; updated: number };

const BUSY = ['UPLOADED', 'VALIDATING'];
type Filter = 'all' | 'errors' | 'duplicates' | 'valid' | 'new' | 'updated';
const FILTERS: [Filter, string][] = [
  ['all', 'All'],
  ['errors', 'Errors'],
  ['duplicates', 'Duplicates'],
  ['valid', 'Valid'],
];
/** Price list previews: New = item not saved yet, Updated = changes an item already saved. */
const PRICELIST_FILTERS: [Filter, string][] = [
  ['all', 'All'],
  ['new', 'New'],
  ['updated', 'Updated'],
  ['duplicates', 'Already imported'],
  ['errors', 'Errors'],
];
const TYPE_LABELS: Record<ImportType, string> = { SALES: 'Sales', COLLECTIONS: 'Collections', PRICELIST: 'Price list', MASTER_DATA: 'Master data', SALES_ORDERS: 'Sales Register' };

export const fileInputClass = 'text-xs file:mr-2 file:rounded file:border file:border-input file:bg-card file:px-2 file:py-1';

/** Sends one file to POST /imports. The server checks it in the background; the preview polls until it's done. */
export async function sendImportFile(type: ImportType, input: HTMLInputElement | null, mappingId?: string) {
  const file = input?.files?.[0];
  if (!file) throw new Error('Choose a file first');
  const fd = new FormData();
  fd.append('type', type);
  if (mappingId) fd.append('mappingId', mappingId);
  fd.append('file', file);
  return api<ImportBatchView>('/imports', { method: 'POST', body: fd });
}

/**
 * One import's rows, with Commit / Discard. Give it key={batchId} so each import starts on its first page.
 * A Sales Register upload can also be deleted (with its saved SO lines); `onDeleted` then clears the selection.
 */
export function ImportPreview({ batchId, onDeleted }: { batchId: string | null; onDeleted?: () => void }) {
  const qc = useQueryClient();
  const [filter, setFilter] = useState<Filter>('all');
  const [page, setPage] = useState(1);

  const batch = useQuery({
    queryKey: ['import', batchId],
    queryFn: () => api<ImportBatchView>(`/imports/${batchId}`),
    enabled: !!batchId,
    refetchInterval: (q) => (q.state.data && BUSY.includes(q.state.data.status) ? 800 : false),
  });
  const ready = batch.data && !BUSY.includes(batch.data.status);
  const rows = useQuery({
    queryKey: ['import-rows', batchId, filter, page, batch.data?.status],
    queryFn: () => api<Paged<StagedRow>>(`/imports/${batchId}/rows?filter=${filter}&page=${page}&pageSize=200`),
    enabled: !!batchId && !!ready,
  });
  const action = useMutation({
    mutationFn: (a: 'commit' | 'discard') => api<CommitResult>(`/imports/${batchId}/${a}`, { method: 'POST' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['imports'] });
      void qc.invalidateQueries({ queryKey: ['import', batchId] });
      void qc.invalidateQueries({ queryKey: ['erp-price-lists'] });
    },
  });

  const remove = useMutation({
    mutationFn: () => api(`/imports/${batchId}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['imports'] });
      // The worksheet's SO dates come from these uploads.
      void qc.invalidateQueries({ queryKey: ['commission-worksheet'] });
      onDeleted?.();
    },
  });

  const b = batch.data;
  const isPriceList = b?.type === 'PRICELIST';
  const fieldsShown = b?.type === 'COLLECTIONS' ? COLLECTION_COLS : isPriceList ? PRICELIST_COLS : b?.type === 'SALES_ORDERS' ? SALES_ORDER_COLS : SALES_COLS;
  // A Sales Register is in use as soon as it is read: nothing to commit, only Discard.
  const commits = b?.type !== 'SALES_ORDERS';
  const rowColumns = useMemo<ColumnDef<StagedRow>[]>(
    () => [
      { header: 'Row', accessorKey: 'rowNo', meta: { numeric: true } },
      {
        header: 'Status',
        id: 'st',
        cell: ({ row }) => {
          if (row.original.errors.length) return <Badge tone="danger">Error</Badge>;
          if (row.original.isDuplicate) return <Badge tone="outline">{isPriceList ? 'Already imported' : 'Duplicate'}</Badge>;
          if (row.original.parsed?.change === 'UPDATED') return <Badge tone="primary">Updated</Badge>;
          return <Badge tone="success">{isPriceList ? 'New' : 'OK'}</Badge>;
        },
      },
      ...fieldsShown,
      {
        header: 'Problems / warnings',
        id: 'problems',
        cell: ({ row }) => {
          const msgs = [
            ...row.original.errors.map((e) => e.message),
            ...(row.original.isDuplicate && !row.original.errors.length ? ['Already imported — will be skipped'] : []),
          ];
          const warns = ((row.original.parsed?.warnings as string[] | undefined) ?? []).filter(Boolean);
          return (
            <div className="max-w-[420px] whitespace-normal">
              {msgs.map((m, i) => (
                <div key={i} className="text-destructive">
                  {m}
                </div>
              ))}
              {warns.map((w, i) => (
                <div key={`w${i}`} className="text-warning">
                  {w}
                </div>
              ))}
            </div>
          );
        },
      },
    ],
    [fieldsShown, isPriceList],
  );

  const committed = action.data && action.variables === 'commit' ? action.data : null;

  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>{b ? `${TYPE_LABELS[b.type] ?? b.type} · ${b.fileName}` : 'Preview'}</CardTitle>
        {b && (
          <div className="flex items-center gap-2">
            <StatusBadge status={b.status} />
            <Button variant="outline" size="sm" onClick={() => void download(`/imports/${b.id}/error-report`, 'errors.xlsx')} disabled={!ready || (b.errorCount === 0 && b.duplicateCount === 0)}>
              <Download /> Error report
            </Button>
            {can(importPermission(b.type, 'write')) && b.type === 'SALES_ORDERS' && ready && (
              <Button
                variant="outline"
                size="sm"
                className="text-destructive"
                onClick={() =>
                  confirm(`Delete this Sales Register upload (${b.fileName})? Its SO dates are removed permanently. Worksheet lines whose invoices aren't in another upload will be held as "No SO date".`) &&
                  remove.mutate()
                }
                disabled={remove.isPending}
              >
                <Trash2 /> {remove.isPending ? 'Deleting…' : 'Delete'}
              </Button>
            )}
            {/* A price list import is Sales Support's; a deposit report import is Finance's (importPermission). */}
            {can(importPermission(b.type, 'write')) && b.status === 'VALIDATED' && (
              <>
                <Button variant="outline" size="sm" onClick={() => action.mutate('discard')} disabled={action.isPending}>
                  Discard
                </Button>
                {commits && (
                  <Button size="sm" onClick={() => action.mutate('commit')} disabled={action.isPending}>
                    {action.isPending && action.variables === 'commit' ? 'Committing…' : `Commit ${b.validCount.toLocaleString()} row${b.validCount === 1 ? '' : 's'}`}
                  </Button>
                )}
              </>
            )}
          </div>
        )}
      </CardHeader>
      <CardContent>
        {!b && <div className="py-8 text-center text-muted-foreground">Upload a file or pick one from the history below.</div>}
        {b && BUSY.includes(b.status) && <div className="py-8 text-center text-muted-foreground">Validating…</div>}
        {b && ready && (
          <>
            <div className="mb-2 flex flex-wrap items-center gap-3 text-xs">
              <span>
                <b>{b.rowCount.toLocaleString()}</b> rows
              </span>
              {isPriceList ? (
                <>
                  <span className="text-success">
                    <b>{(b.newCount ?? 0).toLocaleString()}</b> new
                  </span>
                  <span className="text-primary">
                    <b>{(b.updatedCount ?? 0).toLocaleString()}</b> updated
                  </span>
                </>
              ) : (
                <span className="text-success">
                  <b>{b.validCount.toLocaleString()}</b> valid
                </span>
              )}
              <span className="text-destructive">
                <b>{b.errorCount.toLocaleString()}</b> errors
              </span>
              <span className="text-muted-foreground">
                <b>{b.duplicateCount.toLocaleString()}</b> already imported
              </span>
              <div className="ml-auto flex gap-1">
                {(isPriceList ? PRICELIST_FILTERS : FILTERS).map(([f, label]) => (
                  <button
                    key={f}
                    className={cn('rounded border border-border px-2 py-0.5', filter === f && 'border-primary bg-accent text-primary')}
                    onClick={() => {
                      setFilter(f);
                      setPage(1);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            {committed && (
              <Alert tone="info" className="mb-2">
                {isPriceList
                  ? `Saved ${committed.inserted.toLocaleString()} new price${committed.inserted === 1 ? '' : 's'} and ${committed.updated.toLocaleString()} update${committed.updated === 1 ? '' : 's'}. ${b.duplicateCount.toLocaleString()} unchanged row${b.duplicateCount === 1 ? ' was' : 's were'} skipped.`
                  : `Committed ${committed.inserted.toLocaleString()} row${committed.inserted === 1 ? '' : 's'}.`}
              </Alert>
            )}
            {b.errors.length > 0 && (
              <Alert tone={b.status === 'FAILED' ? 'danger' : 'warning'} className="mb-2">
                {b.errors.map((e, i) => (
                  <div key={i}>{e.message}</div>
                ))}
              </Alert>
            )}
            {action.error && <Alert className="mb-2">{action.error.message}</Alert>}
            {remove.error && <Alert className="mb-2">{remove.error.message}</Alert>}
            <DataTable columns={rowColumns} data={rows.data?.items ?? []} loading={rows.isLoading} maxHeight="420px" rowClassName={(r) => (r.errors.length ? 'bg-red-50/50' : undefined)} />
            {rows.data && <Pager page={page} pageSize={rows.data.pageSize} total={rows.data.total} onPage={setPage} />}
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** Past imports of these types, newest first. Click one to open it in the preview. */
export function ImportHistory({ types, selected, onSelect }: { types: ImportType[]; selected: string | null; onSelect: (id: string) => void }) {
  const history = useQuery({
    queryKey: ['imports', ...types],
    queryFn: async () => (await Promise.all(types.map((t) => api<ImportBatchView[]>(`/imports?type=${t}`)))).flat().sort((x, y) => y.createdAt.localeCompare(x.createdAt)),
    refetchInterval: (q) => (q.state.data?.some((b) => BUSY.includes(b.status)) ? 1000 : false),
  });
  return (
    <>
      <h2 className="mb-2 mt-4 text-sm font-semibold">History</h2>
      <DataTable
        columns={types.length > 1 ? [HISTORY_UPLOADED, HISTORY_TYPE, ...HISTORY_COLS] : [HISTORY_UPLOADED, ...HISTORY_COLS]}
        data={history.data ?? []}
        loading={history.isLoading}
        onRowClick={(r) => onSelect(r.id)}
        rowClassName={(r) => (r.id === selected ? 'bg-accent' : undefined)}
        empty="Nothing imported yet."
        maxHeight="320px"
      />
    </>
  );
}

const HISTORY_UPLOADED: ColumnDef<ImportBatchView> = { header: 'Uploaded', accessorKey: 'createdAt', cell: ({ getValue }) => fmtDateTime(getValue<string>()) };
const HISTORY_TYPE: ColumnDef<ImportBatchView> = { header: 'Type', accessorKey: 'type', cell: ({ getValue }) => TYPE_LABELS[getValue<ImportType>()] ?? getValue<string>() };
const HISTORY_COLS: ColumnDef<ImportBatchView>[] = [
  { header: 'File', accessorKey: 'fileName' },
  { header: 'Status', accessorKey: 'status', cell: ({ getValue }) => <StatusBadge status={getValue<string>()} /> },
  { header: 'Rows', accessorKey: 'rowCount', meta: { numeric: true } },
  { header: 'Valid', accessorKey: 'validCount', meta: { numeric: true } },
  { header: 'Errors', accessorKey: 'errorCount', meta: { numeric: true } },
  { header: 'Dup', accessorKey: 'duplicateCount', meta: { numeric: true } },
  { header: 'By', accessorKey: 'uploadedBy' },
];

const p = (k: string) => (r: StagedRow) => (r.parsed?.[k] ?? r.raw[k] ?? null) as string | null;

/** Dates as "Aug 01, 2026"; anything that isn't a YYYY-MM-DD date (an invalid cell) is shown as typed. */
const dateText = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}/.test(v) ? fmtDate(v) : (v ?? ''));

const SALES_COLS: ColumnDef<StagedRow>[] = [
  { header: 'Invoice', id: 'inv', accessorFn: p('invoiceNo') },
  { header: 'Line', id: 'line', accessorFn: p('lineNo'), meta: { numeric: true } },
  { header: 'Date', id: 'date', accessorFn: p('invoiceDate'), cell: ({ getValue }) => fmtDate(getValue<string>()) },
  { header: 'Customer', id: 'cust', accessorFn: p('customerCode') },
  { header: 'Item', id: 'item', accessorFn: p('productCode') },
  { header: 'Ch', id: 'ch', accessorFn: p('channel') },
  { header: 'Terms', id: 'terms', accessorFn: p('statedTermDays'), meta: { numeric: true } },
  { header: 'Qty', id: 'qty', accessorFn: p('qty'), cell: ({ getValue }) => <Qty value={valueOrNull(getValue())} />, meta: { numeric: true } },
  { header: 'Liters', id: 'liters', accessorFn: p('liters'), cell: ({ getValue }) => <Qty value={valueOrNull(getValue())} />, meta: { numeric: true } },
  { header: 'Unit price', id: 'price', accessorFn: p('unitPrice'), cell: ({ getValue }) => <Peso value={valueOrNull(getValue())} />, meta: { numeric: true } },
  { header: 'SRP', id: 'srp', accessorFn: p('pricelistPrice'), cell: ({ getValue }) => <Peso value={valueOrNull(getValue())} />, meta: { numeric: true } },
];

const COLLECTION_COLS: ColumnDef<StagedRow>[] = [
  { header: 'Invoice', id: 'inv', accessorFn: p('invoiceNo') },
  { header: 'OR / CR', id: 'ref', accessorFn: p('reference') },
  { header: 'Check', id: 'chk', accessorFn: p('checkNo') },
  { header: 'Amount', id: 'amt', accessorFn: p('amount'), cell: ({ getValue }) => <Peso value={valueOrNull(getValue())} />, meta: { numeric: true } },
  { header: 'Cleared', id: 'clr', accessorFn: p('clearedDate'), cell: ({ getValue }) => fmtDate(getValue<string>()) },
  { header: 'Status', id: 'cst', accessorFn: p('status') },
];

const PRICELIST_COLS: ColumnDef<StagedRow>[] = [
  { header: 'Price list', id: 'pl', accessorFn: p('priceList') },
  { header: 'Item', id: 'item', accessorFn: p('itemCode') },
  { header: 'Description', id: 'desc', accessorFn: p('itemDescription') },
  { header: 'U/M', id: 'um', accessorFn: p('unit') },
  { header: 'Effective from', id: 'eff', accessorFn: p('effectiveFrom'), cell: ({ getValue }) => dateText(getValue<string | null>()) },
  { header: 'Unit price', id: 'price', accessorFn: p('unitPrice'), cell: ({ getValue }) => <ListPrice value={valueOrNull(getValue())} />, meta: { numeric: true } },
  {
    header: 'What changes',
    id: 'change',
    accessorFn: (r) => (r.parsed?.changeText as string | null | undefined) ?? null,
    cell: ({ getValue }) => <div className="max-w-[360px] whitespace-normal">{getValue<string | null>() ?? ''}</div>,
  },
];

/** A Sales Register (CU010) row: parsed when valid (dates as YYYY-MM-DD), else the raw cells under ERIC6's headers. */
const so = (parsedKey: string, header: string) => (r: StagedRow) => (r.parsed?.[parsedKey] ?? r.raw[header] ?? null) as string | null;
const SALES_ORDER_COLS: ColumnDef<StagedRow>[] = [
  { header: 'T.C.', id: 'tc', accessorFn: so('transactionCode', 'T.C.') },
  { header: 'Invoice (Document No.)', id: 'doc', accessorFn: so('documentNo', 'Document No.') },
  { header: 'Invoice date', id: 'docDate', accessorFn: so('documentDate', 'Document Date'), cell: ({ getValue }) => dateText(getValue<string | null>()) },
  { header: 'SO', id: 'so', accessorFn: so('soNo', 'SO Number') },
  { header: 'SO date', id: 'soDate', accessorFn: so('orderDate', 'Order Date'), cell: ({ getValue }) => dateText(getValue<string | null>()) },
  { header: 'Customer', id: 'cust', accessorFn: so('customerName', 'SALES COM CUSTOMER') },
  { header: 'Item', id: 'item', accessorFn: so('itemNumber', 'Item Number') },
  { header: 'Description', id: 'desc', accessorFn: so('itemDescription', 'Item Description') },
  { header: 'Qty', id: 'qty', accessorFn: so('quantity', 'Quantity'), cell: ({ getValue }) => <Qty value={valueOrNull(getValue())} />, meta: { numeric: true } },
  { header: 'U/M', id: 'um', accessorFn: so('unit', 'U/M') },
  { header: 'Liters / unit', id: 'lpu', accessorFn: so('litersPerUnit', 'Liters'), cell: ({ getValue }) => <Qty value={valueOrNull(getValue())} />, meta: { numeric: true } },
  { header: 'Unit price', id: 'price', accessorFn: so('unitPrice', 'UNIT PRICE'), cell: ({ getValue }) => <Peso value={valueOrNull(getValue())} />, meta: { numeric: true } },
];

/** Only decimal strings reach the money formatter; raw invalid cells are shown as text. */
function valueOrNull(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  const s = String(v);
  return /^-?\d+(\.\d+)?$/.test(s) ? s : null;
}
