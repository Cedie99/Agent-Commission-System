import { createFileRoute } from '@tanstack/react-router';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { FileSpreadsheet, Pencil, Search } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { formatPHP, parseListPrice, priceDecimals, type ErpPriceListItemView, type ErpPriceListSummary } from '@ocs/shared';
import { ListPrice } from '@/components/app/format';
import { fileInputClass, ImportHistory, ImportPreview, sendImportFile } from '@/components/app/import-review';
import { Button } from '@/components/ui/button';
import { DataTable, Pager } from '@/components/ui/data-table';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { SearchSelect, type SearchOption } from '@/components/ui/search-select';
import { Alert, Badge, Card, CardContent, CardHeader, CardTitle, Field, Input, PageHeader } from '@/components/ui/primitives';
import { api, type Paged } from '@/lib/api';
import { can } from '@/lib/auth';
import { cn, fmtDate, fmtDateTime, todayIso } from '@/lib/utils';

export const Route = createFileRoute('/_app/price-lists')({ component: PriceListsPage });

type Tab = 'IMPORT' | 'SAVED';

function PriceListsPage() {
  const [tab, setTab] = useState<Tab>('IMPORT');
  // Importing needs imports:read (the page itself); the saved prices need rates:read.
  const tabs: [Tab, string][] = can('rates:read')
    ? [
        ['IMPORT', 'Import price lists'],
        ['SAVED', 'Saved prices'],
      ]
    : [['IMPORT', 'Import price lists']];
  return (
    <>
      <PageHeader title="Price Lists" description="Item prices from ERIC6. Import the Price List Item export, then search any saved price by group, price list or item, or correct one." />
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
          <CardTitle>Import price lists</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-[1fr_280px]">
          <div className="flex flex-col gap-2 text-xs text-muted-foreground">
            <p>
              Upload the <b className="text-foreground">Price List Item</b> export from ERIC6 (.xlsm, .xlsx, .xls or .csv). Each row is one price: a price list, an item, a unit (U/M) and the date the price
              starts.
            </p>
            <ul className="list-disc space-y-1 pl-4">
              <li>The rows are checked and shown in the preview below. Nothing is saved until you click Commit.</li>
              <li>
                Each row is marked <b className="text-foreground">New</b> (an item not saved yet), <b className="text-foreground">Updated</b> (an item already saved whose price or details changed;
                the preview shows old → new) or <b className="text-foreground">Already imported</b> (no change, skipped).
              </li>
              <li>An updated price is added from its effective date. Earlier prices are kept, so older invoices keep the price they had.</li>
              <li>These prices are for reference only: commissions use the SRP in Channel pricelists.</li>
            </ul>
          </div>
          <div className="flex flex-col gap-3">
            <Field label="File">
              <input ref={fileRef} type="file" accept=".xlsm,.xlsx,.xls,.csv" className={fileInputClass} />
            </Field>
            {upload.error && <Alert>{upload.error.message}</Alert>}
            <Button onClick={() => upload.mutate()} disabled={!canWrite || upload.isPending}>
              <FileSpreadsheet /> {upload.isPending ? 'Uploading…' : 'Import price lists'}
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

// ───────────────────────── saved prices ─────────────────────────

const peso = (v: string) => formatPHP(v, priceDecimals(v));

const SAVED_COLS: ColumnDef<ErpPriceListItemView>[] = [
  { header: 'Price list', accessorKey: 'priceList' },
  { header: 'Item', accessorKey: 'itemCode' },
  { header: 'Description', accessorKey: 'itemDescription' },
  { header: 'U/M', accessorKey: 'unit' },
  { header: 'Effective from', accessorKey: 'effectiveFrom', cell: ({ getValue }) => fmtDate(getValue<string>()) },
];

interface Filters {
  group: string;
  priceList: string;
  q: string;
  asOf: string;
}
const plural = (n: number, word: string) => `${n.toLocaleString('en-PH')} ${word}${n === 1 ? '' : 's'}`;

const VERSIONS = 'Product lines and lists in several versions';
const OTHERS = 'Other price lists';

/** The groups to pick from: product lines first, then the other lists, each by name with its price lists under it (searched too). */
function groupOptions(lists: ErpPriceListSummary[]): SearchOption[] {
  const found = new Map<string, { label: string; productLine: boolean; names: string[] }>();
  for (const l of lists) {
    const g = found.get(l.group.key) ?? { label: l.group.label, productLine: l.group.productLine, names: [] };
    found.set(l.group.key, { ...g, names: [...g.names, l.name] });
  }
  return [...found]
    .map(([key, g]) => ({
      value: key,
      label: g.label,
      section: g.productLine ? VERSIONS : OTHERS,
      note: plural(g.names.length, 'list'),
      // A group of one list named like the group needs no list under it.
      detail: g.names.length === 1 && g.names[0] === g.label ? undefined : g.names.join(' · '),
    }))
    .sort((a, b) => Number(b.section === VERSIONS) - Number(a.section === VERSIONS) || a.label.localeCompare(b.label));
}

const startFilters = (): Filters => ({ group: '', priceList: '', q: '', asOf: todayIso() });

function SavedPrices() {
  const canEdit = can('rates:write');
  // What is typed, and what was last searched: nothing changes until Search (or Enter).
  const [draft, setDraft] = useState(startFilters);
  const [applied, setApplied] = useState(draft);
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<ErpPriceListItemView | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const lists = useQuery({ queryKey: ['erp-price-lists'], queryFn: () => api<ErpPriceListSummary[]>('/rates/erp-price-lists') });
  const groups = useMemo(() => groupOptions(lists.data ?? []), [lists.data]);
  // Choosing a group leaves only its lists to pick from.
  const listsShown = useMemo<SearchOption[]>(
    () =>
      (lists.data ?? [])
        .filter((l) => !draft.group || l.group.key === draft.group)
        .map((l) => ({ value: l.name, label: l.name, note: plural(l.rowCount, 'price') })),
    [lists.data, draft.group],
  );
  const params = new URLSearchParams({ page: String(page), pageSize: '100' });
  if (applied.group) params.set('group', applied.group);
  if (applied.priceList) params.set('priceList', applied.priceList);
  if (applied.q) params.set('q', applied.q);
  if (applied.asOf) params.set('asOf', applied.asOf);
  const items = useQuery({
    queryKey: ['erp-price-lists', 'items', params.toString()],
    queryFn: () => api<Paged<ErpPriceListItemView>>(`/rates/erp-price-lists/items?${params.toString()}`),
    placeholderData: keepPreviousData,
  });

  const search = (f: Filters) => {
    const next = { ...f, q: f.q.trim() };
    const same = page === 1 && next.group === applied.group && next.priceList === applied.priceList && next.q === applied.q && next.asOf === applied.asOf;
    setDraft(next);
    setApplied(next);
    setPage(1);
    setSaved(null);
    if (same) void items.refetch();
  };
  const set = (patch: Partial<Filters>) => setDraft((d) => ({ ...d, ...patch }));

  /** A click on a row edits it, but dragging over its text only selects the text, so it can still be copied. */
  const editRow = (item: ErpPriceListItemView) => {
    if (!window.getSelection()?.toString()) setEditing(item);
  };

  const columns = useMemo<ColumnDef<ErpPriceListItemView>[]>(
    () => [
      ...SAVED_COLS,
      {
        header: 'Unit price',
        accessorKey: 'unitPrice',
        // Prices sort by size, not as text.
        sortingFn: (a, b) => parseListPrice(a.original.unitPrice).cmp(parseListPrice(b.original.unitPrice)),
        meta: { numeric: true },
        cell: ({ row: { original: item } }) => (
          <span className="inline-flex items-center justify-end gap-1.5">
            {item.edited && (
              <Badge tone="primary" title={`Changed from ${peso(item.edited.from)} by ${item.edited.by}, ${fmtDateTime(item.edited.at)}`}>
                Edited
              </Badge>
            )}
            <ListPrice value={item.unitPrice} />
            {canEdit && (
              <Button
                variant="ghost"
                size="icon"
                className="h-6 w-6"
                title="Edit unit price"
                aria-label={`Edit unit price of ${item.itemCode} ${item.unit}, ${item.priceList}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setEditing(item);
                }}
              >
                <Pencil />
              </Button>
            )}
          </span>
        ),
      },
    ],
    [canEdit],
  );

  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>Saved prices</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="text-xs text-muted-foreground">
          <p>Every price committed from an import. These are kept for reference: commissions don't use them.</p>
          <ul className="mt-1 list-disc space-y-1 pl-4">
            <li>
              <b className="text-foreground">Search:</b> type part of an item number, description or price list name (several words find prices that match all of them), then click Search or press Enter.
            </li>
            <li>
              <b className="text-foreground">Group:</b> every price list is in a group: a product line, such as all PLATINUM lists (dealer, distributor, SRP, DRO…), or a customer's list with its
              DRO copy. Product lines come first. Each group's price lists are listed under its name. Groups are read from the price list names.
            </li>
            <li>
              <b className="text-foreground">Group and Price list boxes:</b> click one and type to find a group or a price list by any part of its name, then pick it. After you pick a group,
              Price list shows only that group's lists.
            </li>
            {canEdit && (
              <li>
                <b className="text-foreground">Edit:</b> click anywhere on an item's row (or its pencil) to correct its unit price. It is marked <b className="text-foreground">Edited</b> (point at it to see the earlier price,
                who changed it and when). ERIC6 itself is not changed.
              </li>
            )}
          </ul>
        </div>
        <form
          className="grid items-start gap-3 md:grid-cols-2 xl:grid-cols-[1.3fr_1fr_1fr_180px_auto]"
          onSubmit={(e) => {
            e.preventDefault();
            search(draft);
          }}
        >
          <Field label="Search price lists">
            <Input value={draft.q} onChange={(e) => set({ q: e.target.value })} placeholder="Item number, description or price list" aria-label="Search price lists" maxLength={200} />
          </Field>
          <Field label="Group">
            <SearchSelect
              label="Group"
              value={draft.group}
              onChange={(group) => set({ group, priceList: '' })}
              options={groups}
              allLabel={`All groups (${groups.length})`}
              searchPlaceholder="Search groups or price lists…"
            />
          </Field>
          <Field label="Price list">
            <SearchSelect
              label="Price list"
              value={draft.priceList}
              onChange={(priceList) => set({ priceList })}
              options={listsShown}
              allLabel={`All price lists (${listsShown.length})`}
              searchPlaceholder="Search price lists…"
            />
          </Field>
          <Field label="Prices on" hint="The price in effect on this date. Clear it to see every version.">
            <Input type="date" value={draft.asOf} onChange={(e) => set({ asOf: e.target.value })} aria-label="Prices on" />
          </Field>
          <div className="flex gap-2 xl:pt-5">
            <Button type="submit" disabled={items.isFetching}>
              <Search /> {items.isFetching ? 'Searching…' : 'Search'}
            </Button>
            <Button type="button" variant="outline" onClick={() => search(startFilters())}>
              Clear
            </Button>
          </div>
        </form>
        {items.error && <Alert>{items.error.message}</Alert>}
        {saved && <Alert tone="info">{saved}</Alert>}
        {lists.data?.length === 0 ? (
          <div className="py-8 text-center text-muted-foreground">No prices saved yet. Use the Import price lists tab.</div>
        ) : (
          <>
            <DataTable
              columns={columns}
              data={items.data?.items ?? []}
              loading={items.isLoading}
              onRowClick={canEdit ? editRow : undefined}
              maxHeight="calc(100vh - 380px)"
              empty="No prices match this search."
            />
            {items.data && <Pager page={page} pageSize={items.data.pageSize} total={items.data.total} onPage={setPage} />}
          </>
        )}
      </CardContent>
      <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent title="Edit unit price" description="Corrects this one saved price. Other units, price lists and dates keep theirs.">
          {editing && (
            <EditPriceForm
              key={editing.id}
              item={editing}
              onCancel={() => setEditing(null)}
              onSaved={(now) => {
                setSaved(`Saved: ${now.itemCode} (${now.unit}) in ${now.priceList}, ${peso(editing.unitPrice)} → ${peso(now.unitPrice)}.`);
                setEditing(null);
              }}
            />
          )}
        </DialogContent>
      </Dialog>
    </Card>
  );
}

function EditPriceForm({ item, onCancel, onSaved }: { item: ErpPriceListItemView; onCancel: () => void; onSaved: (now: ErpPriceListItemView) => void }) {
  const qc = useQueryClient();
  const [text, setText] = useState(() => parseListPrice(item.unitPrice).toFixed(priceDecimals(item.unitPrice)));
  const save = useMutation({
    mutationFn: () => api<ErpPriceListItemView>(`/rates/erp-price-lists/items/${item.id}/price`, { method: 'PUT', json: { unitPrice: text, was: item.unitPrice } }),
    onSuccess: (now) => {
      void qc.invalidateQueries({ queryKey: ['erp-price-lists', 'items'] });
      onSaved(now);
    },
  });

  let price: string | null = null;
  let problem: string | null = null;
  try {
    price = parseListPrice(text).toFixed(5);
  } catch (e) {
    problem = e instanceof Error ? e.message : 'Not a price';
  }
  const changed = price !== null && price !== item.unitPrice;

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (changed && !save.isPending) save.mutate();
      }}
    >
      <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-1 text-[13px]">
        <dt className="text-muted-foreground">Price list</dt>
        <dd>{item.priceList}</dd>
        <dt className="text-muted-foreground">Item</dt>
        <dd>
          {item.itemCode}
          {item.itemDescription && ` · ${item.itemDescription}`}
        </dd>
        <dt className="text-muted-foreground">U/M</dt>
        <dd>{item.unit}</dd>
        <dt className="text-muted-foreground">Effective from</dt>
        <dd>{fmtDate(item.effectiveFrom)}</dd>
        <dt className="text-muted-foreground">Saved price</dt>
        <dd>
          <ListPrice value={item.unitPrice} />
        </dd>
        {item.edited && (
          <>
            <dt className="text-muted-foreground">Last edit</dt>
            <dd>
              from {peso(item.edited.from)} by {item.edited.by}, {fmtDateTime(item.edited.at)}
            </dd>
          </>
        )}
      </dl>
      <Field label="New unit price (₱)" hint="Up to 5 decimal places, as in ERIC6.">
        <Input value={text} onChange={(e) => setText(e.target.value)} inputMode="decimal" autoFocus onFocus={(e) => e.target.select()} aria-label="New unit price" aria-invalid={!!problem} />
      </Field>
      {problem && <p className="text-xs text-destructive">{problem}</p>}
      {changed && price && (
        <p className="text-[13px]">
          {peso(item.unitPrice)} → <b>{peso(price)}</b>
        </p>
      )}
      {changed && price && parseListPrice(price).isZero() && <Alert tone="warning">This sets the price to ₱0.00.</Alert>}
      <p className="text-xs text-muted-foreground">
        The change is recorded with your name. If a later import has a different price for this same date, its preview shows it as Updated, and committing that import replaces your price.
      </p>
      {save.error && <Alert>{save.error.message}</Alert>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={!changed || save.isPending}>
          {save.isPending ? 'Saving…' : 'Save price'}
        </Button>
      </div>
    </form>
  );
}
