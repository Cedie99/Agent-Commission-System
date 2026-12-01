import { createFileRoute } from '@tanstack/react-router';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { FileSpreadsheet } from 'lucide-react';
import { useRef, useState } from 'react';
import type { ErpPriceListItemView, ErpPriceListSummary } from '@ocs/shared';
import { ListPrice } from '@/components/app/format';
import { fileInputClass, ImportHistory, ImportPreview, sendImportFile } from '@/components/app/import-review';
import { Button } from '@/components/ui/button';
import { DataTable, Pager } from '@/components/ui/data-table';
import { Alert, Card, CardContent, CardHeader, CardTitle, Field, Input, PageHeader, Select } from '@/components/ui/primitives';
import { api, type Paged } from '@/lib/api';
import { can } from '@/lib/auth';
import { cn, fmtDate } from '@/lib/utils';

export const Route = createFileRoute('/_app/price-list-items')({ component: PriceListItemsPage });

type Tab = 'IMPORT' | 'SAVED';

function PriceListItemsPage() {
  const [tab, setTab] = useState<Tab>('IMPORT');
  // Importing needs imports:read (the page itself); the saved prices need rates:read.
  const tabs: [Tab, string][] = can('rates:read')
    ? [
        ['IMPORT', 'Import price list items'],
        ['SAVED', 'Saved prices'],
      ]
    : [['IMPORT', 'Import price list items']];
  return (
    <>
      <PageHeader title="Price List Items" description="Item prices from ERIC6. Import the Price List Item export, then look up any saved price by list, item and date." />
      <div className="mb-3 flex gap-1">
        {tabs.map(([k, label]) => (
          <button key={k} onClick={() => setTab(k)} className={cn('rounded-md border border-border bg-card px-3 py-1.5 text-[13px]', tab === k && 'border-primary bg-accent font-medium text-primary')}>
            {label}
          </button>
        ))}
      </div>
      {tab === 'SAVED' ? <SavedPrices /> : <ImportPriceList />}
    </>
  );
}

// ───────────────────────── import ─────────────────────────

function ImportPriceList() {
  const qc = useQueryClient();
  const canWrite = can('imports:write');
  const fileRef = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const upload = useMutation({
    mutationFn: () => sendImportFile('PRICELIST', fileRef.current),
    onSuccess: (b) => {
      setSelected(b.id);
      if (fileRef.current) fileRef.current.value = '';
      void qc.invalidateQueries({ queryKey: ['imports'] });
    },
  });

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Import price list items</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-[1fr_280px]">
          <div className="flex flex-col gap-2 text-xs text-muted-foreground">
            <p>
              Upload the <b className="text-foreground">Price List Item</b> export from ERIC6 (.xlsm, .xlsx or .csv). Each row is one price: a price list, an item, a unit (U/M) and the date the price
              starts.
            </p>
            <ul className="list-disc space-y-1 pl-4">
              <li>The rows are checked and shown in the preview below. Nothing is saved until you click Commit.</li>
              <li>
                Each row is marked <b className="text-foreground">New</b> (an item not saved yet), <b className="text-foreground">Updated</b> (an item already saved whose price or details changed;
                the preview shows old → new) or <b className="text-foreground">Already imported</b> (no change, skipped).
              </li>
              <li>An updated price is added from its effective date. Earlier prices are kept, so older invoices keep the price they had.</li>
              <li>These prices are for reference only: commissions still use the SRP in Rates &amp; Pricelists.</li>
            </ul>
          </div>
          <div className="flex flex-col gap-3">
            <Field label="File">
              <input ref={fileRef} type="file" accept=".xlsm,.xlsx,.csv" className={fileInputClass} />
            </Field>
            {upload.error && <Alert>{upload.error.message}</Alert>}
            <Button onClick={() => upload.mutate()} disabled={!canWrite || upload.isPending}>
              <FileSpreadsheet /> {upload.isPending ? 'Uploading…' : 'Import price list items'}
            </Button>
            <p className="text-[11px] text-muted-foreground">A full price list (about 46,000 rows) takes around 20 seconds to check.</p>
          </div>
        </CardContent>
      </Card>
      <div className="mt-3">
        <ImportPreview key={selected} batchId={selected} />
      </div>
      <ImportHistory types={['PRICELIST']} selected={selected} onSelect={setSelected} />
    </>
  );
}

// ───────────────────────── saved prices (read-only) ─────────────────────────

/** Today as YYYY-MM-DD in the browser's calendar (no timezone math on the server). */
function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const SAVED_COLS: ColumnDef<ErpPriceListItemView>[] = [
  { header: 'Price list', accessorKey: 'priceList' },
  { header: 'Item', accessorKey: 'itemCode' },
  { header: 'Description', accessorKey: 'itemDescription' },
  { header: 'U/M', accessorKey: 'unit' },
  { header: 'Effective from', accessorKey: 'effectiveFrom', cell: ({ getValue }) => fmtDate(getValue<string>()) },
  { header: 'Unit price', accessorKey: 'unitPrice', cell: ({ getValue }) => <ListPrice value={getValue<string>()} />, meta: { numeric: true } },
];

function SavedPrices() {
  const [priceList, setPriceList] = useState('');
  const [q, setQ] = useState('');
  const [asOf, setAsOf] = useState(todayIso);
  const [page, setPage] = useState(1);
  const lists = useQuery({ queryKey: ['erp-price-lists'], queryFn: () => api<ErpPriceListSummary[]>('/rates/erp-price-lists') });
  const params = new URLSearchParams({ page: String(page), pageSize: '100' });
  if (priceList) params.set('priceList', priceList);
  if (q.trim()) params.set('q', q.trim());
  if (asOf) params.set('asOf', asOf);
  const items = useQuery({
    queryKey: ['erp-price-lists', 'items', params.toString()],
    queryFn: () => api<Paged<ErpPriceListItemView>>(`/rates/erp-price-lists/items?${params.toString()}`),
    placeholderData: keepPreviousData,
  });
  const filter = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setPage(1);
  };

  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>Saved prices</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p className="text-xs text-muted-foreground">
          Every price committed from an import. Read-only: to change a price, change it in ERIC6 and import the file again. These are kept for reference; commissions still take the SRP from{' '}
          <b className="text-foreground">Rates &amp; Pricelists → Pricelists (SRP)</b>.
        </p>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Price list">
            <Select value={priceList} onChange={(e) => filter(setPriceList)(e.target.value)}>
              <option value="">All price lists ({lists.data?.length ?? 0})</option>
              {lists.data?.map((l) => (
                <option key={l.name} value={l.name}>
                  {l.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Item">
            <Input value={q} onChange={(e) => filter(setQ)(e.target.value)} placeholder="Item number or description" />
          </Field>
          <Field label="Prices on" hint="The price in effect on this date for each item and unit. Clear the date to see every version.">
            <Input type="date" value={asOf} onChange={(e) => filter(setAsOf)(e.target.value)} />
          </Field>
        </div>
        {lists.data?.length === 0 ? (
          <div className="py-8 text-center text-muted-foreground">No prices saved yet. Use the Import price list items tab.</div>
        ) : (
          <>
            <DataTable columns={SAVED_COLS} data={items.data?.items ?? []} loading={items.isLoading} maxHeight="calc(100vh - 380px)" empty="No prices match these filters." />
            {items.data && <Pager page={page} pageSize={items.data.pageSize} total={items.data.total} onPage={setPage} />}
          </>
        )}
      </CardContent>
    </Card>
  );
}
