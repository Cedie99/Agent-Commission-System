import { createFileRoute, Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { FileUp, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { CHANNEL_LABELS, CHANNELS, formatDecimal, type Channel, type ChannelPricelistItemView, type ChannelPricelistView } from '@ocs/shared';
import { Pills } from '@/components/app/master-data-ui';
import { PriceFileImportDialog } from '@/components/app/price-file-import';
import { Button } from '@/components/ui/button';
import { DataTable, Pager } from '@/components/ui/data-table';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Alert, Badge, Field, Input, PageHeader, Select, Textarea } from '@/components/ui/primitives';
import { api, type Paged } from '@/lib/api';
import { can } from '@/lib/auth';
import { cn, fmtDate, fmtDateTime } from '@/lib/utils';

export const Route = createFileRoute('/_app/pricelists')({ component: PricelistsPage });

const PAGE = 100;
const money = (v: string | null) => (v === null ? <span className="text-muted-foreground">—</span> : <span className="num">{formatDecimal(v, 2)}</span>);
/** "1250.0000" → "1250" for an input box (the wire has 4 dp). */
const trim4 = (v: string | null | undefined) => (v ? v.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') : '');
const today = () => new Date().toISOString().slice(0, 10);

/** Which invoices a version prices: from its date (or any earlier date, for the first) until the next version. */
function coverage(list: ChannelPricelistView[], p: ChannelPricelistView) {
  const i = list.findIndex((x) => x.id === p.id);
  const newer = i > 0 ? list[i - 1] : null;
  if (i === list.length - 1) return newer ? `Prices every invoice dated before ${fmtDate(newer.effectiveFrom)}` : 'Prices every invoice (the only version)';
  return newer ? `Prices invoices dated ${fmtDate(p.effectiveFrom)} up to (not including) ${fmtDate(newer.effectiveFrom)}` : `Prices invoices dated ${fmtDate(p.effectiveFrom)} onward`;
}

function PricelistsPage() {
  const qc = useQueryClient();
  const canWrite = can('masterdata:write');
  const versions = useQuery({ queryKey: ['channel-pricelists'], queryFn: () => api<ChannelPricelistView[]>('/channel-pricelists') });
  const [chosen, setChosen] = useState<string | null>(null);
  const [per, setPer] = useState<'liter' | 'pkg'>('liter');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const [editing, setEditing] = useState<ChannelPricelistItemView | 'new' | null>(null);
  const list = versions.data ?? [];
  const current = list.find((p) => p.id === chosen) ?? list[0];
  const items = useQuery({
    queryKey: ['channel-pricelist-items', current?.id, q, page],
    queryFn: () => api<Paged<ChannelPricelistItemView>>(`/channel-pricelists/${current!.id}/items?page=${page}&pageSize=${PAGE}${q ? `&q=${encodeURIComponent(q)}` : ''}`),
    enabled: !!current,
    placeholderData: (p) => p,
  });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['channel-pricelists'] });
    void qc.invalidateQueries({ queryKey: ['channel-pricelist-items'] });
  };
  const del = useMutation({
    mutationFn: (id: string) => api(`/channel-pricelists/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setChosen(null);
      refresh();
    },
  });
  const delItem = useMutation({
    mutationFn: (i: ChannelPricelistItemView) => api(`/channel-pricelists/${current!.id}/items/${i.id}`, { method: 'DELETE' }),
    onSuccess: refresh,
  });

  const cols: ColumnDef<ChannelPricelistItemView>[] = [
    { header: 'Product code', accessorKey: 'productCode' },
    { header: 'Description', accessorKey: 'description', cell: ({ getValue }) => getValue<string | null>() ?? '' },
    { header: 'Packaging', accessorKey: 'packaging', cell: ({ row }) => row.original.packaging ?? '' },
    {
      header: 'Liters / pkg',
      accessorKey: 'litersPerPackage',
      meta: { numeric: true },
      cell: ({ row }) => (row.original.litersPerPackage === null && CHANNELS.some((c) => row.original.prices[c] !== null) ? <Badge tone="warning">not in table</Badge> : money(row.original.litersPerPackage)),
    },
    ...CHANNELS.map<ColumnDef<ChannelPricelistItemView>>((ch) => ({
      header: ch,
      id: ch,
      meta: { numeric: true },
      cell: ({ row }) => money(per === 'liter' ? row.original.perLiter[ch] : row.original.prices[ch]),
    })),
    ...(canWrite
      ? [
          {
            id: 'actions',
            header: '',
            cell: ({ row }) => (
              <div className="flex justify-end gap-1">
                <Button size="sm" variant="ghost" title="Change" onClick={() => setEditing(row.original)}>
                  <Pencil />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-destructive"
                  title="Remove from this version"
                  disabled={delItem.isPending}
                  onClick={() => confirm(`Remove ${row.original.productCode} from "${current!.name}"? Invoices this version prices will have no price for it (they go on hold).`) && delItem.mutate(row.original)}
                >
                  <Trash2 />
                </Button>
              </div>
            ),
          } satisfies ColumnDef<ChannelPricelistItemView>,
        ]
      : []),
  ];

  return (
    <>
      <PageHeader
        title="Channel pricelists"
        description={
          <>
            Finance's channel pricelist. An invoice uses the version in force on its date. When prices change, add a new version from the date they apply: it starts as a copy, and you change what changed,
            or <b>Import price list file</b> reads the company's monthly price list (e.g. SEPT 2026 PRICELIST.xlsx) into a new version for you. Price per liter = price per package ÷ liters in the package (from
            the packaging table in{' '}
            <Link to="/commission-rules" className="underline">
              Commission rules
            </Link>
            ).
          </>
        }
        actions={
          canWrite && (
            <div className="flex gap-2">
              <Button size="sm" variant="outline" onClick={() => setImporting(true)}>
                <FileUp /> Import price list file
              </Button>
              <Button size="sm" onClick={() => setCreating(true)}>
                <Plus /> New version
              </Button>
            </div>
          )
        }
      />
      {!list.length && !versions.isLoading && (
        <Alert tone="info">
          No pricelist yet. Import the workbook's Pricelist sheet on the{' '}
          <Link to="/master-data" className="underline">
            Master data import
          </Link>{' '}
          page, import the monthly price list file with Import price list file, or add an empty version with New version.
        </Alert>
      )}
      {!!list.length && (
        <>
          <div className="mb-3 flex flex-wrap gap-2">
            {list.map((p) => (
              <button
                key={p.id}
                onClick={() => {
                  setChosen(p.id);
                  setPage(1);
                }}
                className={cn('rounded-md border border-border px-3 py-1.5 text-left text-xs', current?.id === p.id && 'border-primary bg-accent')}
              >
                <div className="font-medium text-foreground">{p.name}</div>
                <div className="text-muted-foreground">
                  from {fmtDate(p.effectiveFrom)} · {p.itemCount.toLocaleString()} items
                </div>
              </button>
            ))}
          </div>
          {current && (
            <>
              <div className="mb-2 text-xs text-muted-foreground">
                {coverage(list, current)}. {current.imported ? 'Imported' : 'Created'} {fmtDateTime(current.createdAt)}
                {current.createdBy ? ` by ${current.createdBy}` : ''}
                {current.note ? ` · ${current.note}` : ''}
              </div>
              <div className="mb-2 flex flex-wrap items-center gap-3">
                <div className="relative w-72">
                  <Search className="absolute left-2 top-2 size-3.5 text-muted-foreground" />
                  <Input
                    className="pl-7"
                    placeholder="Product code or description"
                    value={q}
                    onChange={(e) => {
                      setQ(e.target.value);
                      setPage(1);
                    }}
                  />
                </div>
                <Pills
                  value={per}
                  onChange={setPer}
                  options={[
                    ['liter', 'Per liter'],
                    ['pkg', 'Per package'],
                  ]}
                />
                <span className="text-xs text-muted-foreground">{CHANNELS.map((c) => `${c} = ${CHANNEL_LABELS[c]}`).join(' · ')}</span>
                {canWrite && (
                  <div className="ml-auto flex gap-2">
                    <Button size="sm" variant="outline" onClick={() => setEditing('new')}>
                      <Plus /> Add product
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="text-destructive"
                      disabled={del.isPending}
                      onClick={() => confirm(`Delete the pricelist "${current.name}" (from ${current.effectiveFrom})? Its ${current.itemCount} items are removed.`) && del.mutate(current.id)}
                    >
                      <Trash2 /> Delete version
                    </Button>
                  </div>
                )}
              </div>
            </>
          )}
          {del.error && <Alert className="mb-2">{del.error.message}</Alert>}
          {delItem.error && <Alert className="mb-2">{delItem.error.message}</Alert>}
          <DataTable columns={cols} data={items.data?.items ?? []} loading={items.isLoading} empty="No items." />
          {items.data && <Pager page={page} pageSize={PAGE} total={items.data.total} onPage={setPage} />}
        </>
      )}
      {creating && (
        <NewVersionDialog
          list={list}
          copyFrom={current ?? null}
          onClose={() => setCreating(false)}
          onCreated={(p) => {
            setCreating(false);
            setChosen(p.id);
            setPage(1);
            refresh();
          }}
        />
      )}
      {importing && (
        <PriceFileImportDialog
          list={list}
          onClose={() => setImporting(false)}
          onCreated={(p) => {
            setImporting(false);
            setChosen(p.id);
            setPage(1);
            refresh();
          }}
        />
      )}
      {editing && current && <ItemDialog pricelist={current} coverageText={coverage(list, current)} item={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={refresh} />}
    </>
  );
}

function NewVersionDialog({ list, copyFrom, onClose, onCreated }: { list: ChannelPricelistView[]; copyFrom: ChannelPricelistView | null; onClose: () => void; onCreated: (p: ChannelPricelistView) => void }) {
  const [effectiveFrom, setEffectiveFrom] = useState(today());
  const [name, setName] = useState('');
  const [copyFromId, setCopyFromId] = useState(copyFrom?.id ?? '');
  const [note, setNote] = useState('');
  const save = useMutation({
    mutationFn: () =>
      api<ChannelPricelistView>('/channel-pricelists', {
        method: 'POST',
        json: { name: name.trim() || `Pricelist from ${effectiveFrom}`, effectiveFrom, copyFromId: copyFromId || null, note: note.trim() || null },
      }),
    onSuccess: onCreated,
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="New pricelist version" description="Invoices dated on or after this date use the new version; earlier invoices keep their prices." className="max-w-lg">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Effective from">
            <Input type="date" value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} />
          </Field>
          <Field label="Name" hint={`Blank: "Pricelist from ${effectiveFrom}"`}>
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Start from" className="sm:col-span-2">
            <Select value={copyFromId} onChange={(e) => setCopyFromId(e.target.value)}>
              {list.map((p) => (
                <option key={p.id} value={p.id}>
                  A copy of {p.name} (from {fmtDate(p.effectiveFrom)}, {p.itemCount.toLocaleString()} items)
                </option>
              ))}
              <option value="">Empty</option>
            </Select>
          </Field>
          <Field label="Note" className="sm:col-span-2">
            <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Price increase memo of 2026-12-01" />
          </Field>
        </div>
        {save.error && <Alert className="mt-3">{save.error.message}</Alert>}
        <div className="mt-3 flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button size="sm" onClick={() => save.mutate()} disabled={save.isPending || !effectiveFrom}>
            Create
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

type Prices = Record<Channel, string>;
const pricesOf = (r: Record<Channel, string | null> | undefined): Prices => Object.fromEntries(CHANNELS.map((ch) => [ch, trim4(r?.[ch])])) as Prices;
const orNull = (s: string) => (s.trim() ? s.trim() : null);

function ItemDialog({ pricelist, coverageText, item, onClose, onSaved }: { pricelist: ChannelPricelistView; coverageText: string; item: ChannelPricelistItemView | null; onClose: () => void; onSaved: () => void }) {
  const [productCode, setProductCode] = useState(item?.productCode ?? '');
  const [description, setDescription] = useState(item?.description ?? '');
  const [packaging, setPackaging] = useState(item?.packaging ?? '');
  const [prices, setPrices] = useState<Prices>(pricesOf(item?.prices));
  const [typed, setTyped] = useState<Prices>(pricesOf(item?.perLiterTyped));
  const [srp, setSrp] = useState(trim4(item?.srp));
  const [issues, setIssues] = useState<string[] | null>(null);
  const save = useMutation({
    mutationFn: () => {
      const json = {
        productCode,
        description: orNull(description),
        packaging: orNull(packaging),
        prices: Object.fromEntries(CHANNELS.map((ch) => [ch, orNull(prices[ch])])),
        perLiterTyped: Object.fromEntries(CHANNELS.map((ch) => [ch, orNull(prices[ch]) ? null : orNull(typed[ch])])),
        srp: orNull(srp),
      };
      const base = `/channel-pricelists/${pricelist.id}/items`;
      return api<{ item: ChannelPricelistItemView; issues: string[] }>(item ? `${base}/${item.id}` : base, { method: item ? 'PUT' : 'POST', json });
    },
    onSuccess: (r) => {
      onSaved();
      if (r.issues.length) setIssues(r.issues);
      else onClose();
    },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={item ? `${item.productCode} in ${pricelist.name}` : `Add a product to ${pricelist.name}`} className="max-w-3xl">
        <Alert tone="warning" className="mb-3">
          {coverageText}. Changing it changes the commission worksheet for every month that uses it. If the price changes from a date, add a <b>New version</b> from that date instead.
        </Alert>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Product code" hint="As ERIC6's Item Number">
            <Input value={productCode} onChange={(e) => setProductCode(e.target.value)} />
          </Field>
          <Field label="Description" className="sm:col-span-2">
            <Input value={description} onChange={(e) => setDescription(e.target.value)} />
          </Field>
          <Field label="Packaging" hint="As in the packaging table, e.g. DRUM (200L)">
            <Input value={packaging} onChange={(e) => setPackaging(e.target.value)} />
          </Field>
          <Field label="SRP">
            <Input value={srp} onChange={(e) => setSrp(e.target.value)} inputMode="decimal" />
          </Field>
        </div>
        <table className="mt-3 w-full text-[13px]">
          <thead>
            <tr className="text-left text-xs text-muted-foreground">
              <th className="py-1 font-normal">Channel</th>
              <th className="py-1 font-normal">Price per package (₱)</th>
              <th className="py-1 font-normal">Price per liter (₱), only if no package price</th>
            </tr>
          </thead>
          <tbody>
            {CHANNELS.map((ch) => (
              <tr key={ch}>
                <td className="py-1 pr-3">
                  {ch} · {CHANNEL_LABELS[ch]}
                </td>
                <td className="py-1 pr-3">
                  <Input value={prices[ch]} onChange={(e) => setPrices((p) => ({ ...p, [ch]: e.target.value }))} inputMode="decimal" placeholder="blank = no price" />
                </td>
                <td className="py-1">
                  <Input value={prices[ch].trim() ? '' : typed[ch]} disabled={!!prices[ch].trim()} onChange={(e) => setTyped((p) => ({ ...p, [ch]: e.target.value }))} inputMode="decimal" />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-2 text-xs text-muted-foreground">A blank price is never ₱0: an invoice for that channel goes on hold. Liters per package come from the packaging table.</p>
        {save.error && <Alert className="mt-3">{save.error.message}</Alert>}
        {issues && (
          <Alert tone="warning" className="mt-3">
            Saved, with a warning: {issues.join('; ')}.
          </Alert>
        )}
        <div className="mt-3 flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={onClose}>
            {issues ? 'Close' : 'Cancel'}
          </Button>
          {!issues && (
            <Button size="sm" onClick={() => save.mutate()} disabled={save.isPending || !productCode.trim()}>
              Save
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
