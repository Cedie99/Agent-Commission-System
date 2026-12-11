import { useMutation } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { CircleCheck, Download, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  formatDecimal,
  PRICE_FILE_CHANNELS,
  PRICE_FILE_NOTE_KINDS,
  PRICE_FILE_NOTES,
  type ChannelPricelistView,
  type PriceFileChange,
  type PriceFileImportResult,
  type PriceFileNote,
  type PriceFilePreview,
} from '@ocs/shared';
import { Pills } from '@/components/app/master-data-ui';
import { StatTile } from '@/components/app/stat-tile';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Alert, Badge, Field, Input, Select, Textarea } from '@/components/ui/primitives';
import { api, ApiError } from '@/lib/api';
import { fmtDate } from '@/lib/utils';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function formOf(file: File, fields: Record<string, string | null | undefined>) {
  const fd = new FormData();
  fd.append('file', file);
  for (const [k, v] of Object.entries(fields)) if (v) fd.append(k, v);
  return fd;
}

/** "1,234.00", or the old price struck through before the new one. */
function PriceChange({ before, after }: { before: string | null | undefined; after: string | null }) {
  const show = (v: string | null) => (v === null ? <span className="text-muted-foreground">—</span> : <span className="num">{formatDecimal(v, 2)}</span>);
  if (before === undefined || before === after) return show(after);
  return (
    <span className="whitespace-nowrap">
      <s className="mr-1 text-muted-foreground">{before === null ? '—' : formatDecimal(before, 2)}</s>
      {show(after)}
    </span>
  );
}

/** The notes as a CSV file for Excel, to work through after the import. */
function downloadNotes(p: PriceFilePreview) {
  const cell = (s: string) => `"${s.replace(/"/g, '""')}"`;
  const lines = [
    ['To fix by hand', 'What', 'Product code', 'Detail'].map(cell).join(','),
    ...p.plan.notes.map((n) => [PRICE_FILE_NOTES[n.kind].fixByHand ? 'Yes' : 'No', PRICE_FILE_NOTES[n.kind].label, n.code ?? '', n.text].map(cell).join(',')),
  ];
  const url = URL.createObjectURL(new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${p.suggestedName} - not imported.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function NoteGroups({ notes }: { notes: PriceFileNote[] }) {
  if (!notes.length) return <p className="py-6 text-center text-xs text-muted-foreground">Nothing here.</p>;
  return (
    <div className="flex max-h-[45vh] flex-col gap-3 overflow-auto rounded-lg border border-border bg-card p-3">
      {PRICE_FILE_NOTE_KINDS.map((kind) => {
        const list = notes.filter((n) => n.kind === kind);
        if (!list.length) return null;
        return (
          <div key={kind}>
            <div className="mb-1 text-xs font-medium">
              {PRICE_FILE_NOTES[kind].label} <Badge tone="outline">{list.length}</Badge>
            </div>
            <ul className="ml-4 list-disc text-xs text-muted-foreground">
              {list.map((n, i) => (
                <li key={i}>{n.text}</li>
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Import the company's monthly price list file (e.g. "SEPT 2026 PRICELIST.xlsx") as a new pricelist version: preview
 * what changes and what can't be read, then create it. Rules: packages/shared/src/price-list-file.ts.
 */
export function PriceFileImportDialog({ list, onClose, onCreated }: { list: ChannelPricelistView[]; onClose: () => void; onCreated: (p: ChannelPricelistView) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [copyFromId, setCopyFromId] = useState(list[0]?.id ?? '');
  const [date, setDate] = useState('');
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [preview, setPreview] = useState<PriceFilePreview | null>(null);
  const [view, setView] = useState<'fix' | 'info' | 'changes'>('fix');
  const [q, setQ] = useState('');
  const [done, setDone] = useState<PriceFileImportResult | null>(null);
  // Only the latest preview request counts (a slower earlier one may answer after it).
  const latest = useRef(0);

  const run = useMutation({
    mutationFn: (v: { file: File; copyFromId: string; date: string; seq: number }) =>
      api<PriceFilePreview>('/channel-pricelists/import/preview', { method: 'POST', body: formOf(v.file, { copyFromId: v.copyFromId, effectiveFrom: v.date }) }),
    onSuccess: (p, v) => {
      if (v.seq !== latest.current) return;
      setPreview(p);
      setDate(p.effectiveFrom);
      setName((n) => n || p.suggestedName);
      setNote((n) => n || `From ${p.fileName}.`);
    },
  });
  const refresh = (next: Partial<{ file: File | null; copyFromId: string; date: string }> = {}) => {
    const f = next.file === undefined ? file : next.file;
    if (!f) return;
    run.mutate({ file: f, copyFromId: next.copyFromId ?? copyFromId, date: next.date ?? date, seq: ++latest.current });
  };
  // A new date: preview again (its packaging table may differ, and a version may already be on it).
  useEffect(() => {
    if (!preview || date === preview.effectiveFrom || !ISO_DATE.test(date)) return;
    const t = setTimeout(() => refresh({ date }), 600);
    return () => clearTimeout(t);
  }, [date]);

  const create = useMutation({
    mutationFn: () =>
      api<PriceFileImportResult>('/channel-pricelists/import', {
        method: 'POST',
        body: formOf(file!, { copyFromId: preview!.base?.id, effectiveFrom: preview!.effectiveFrom, name: name.trim(), note: note.trim(), planHash: preview!.planHash }),
      }),
    onSuccess: setDone,
  });

  const plan = preview?.plan;
  const fix = useMemo(() => plan?.notes.filter((n) => PRICE_FILE_NOTES[n.kind].fixByHand) ?? [], [plan]);
  const info = useMemo(() => plan?.notes.filter((n) => !PRICE_FILE_NOTES[n.kind].fixByHand) ?? [], [plan]);
  const changes = useMemo(() => {
    const s = q.trim().toUpperCase();
    return (plan?.changes ?? []).filter((c) => !s || c.code.includes(s) || (c.description ?? '').toUpperCase().includes(s));
  }, [plan, q]);
  const updated = plan?.changes.filter((c) => c.kind === 'UPDATED').length ?? 0;
  const added = (plan?.changes.length ?? 0) - updated;
  const stale = !!preview && date !== preview.effectiveFrom;
  const close = () => (done ? onCreated(done.pricelist) : onClose());

  const cols: ColumnDef<PriceFileChange>[] = [
    { header: 'Product code', accessorKey: 'code' },
    { header: '', id: 'kind', cell: ({ row }) => (row.original.kind === 'NEW' ? <Badge tone="primary">New</Badge> : <Badge>Changed</Badge>) },
    {
      header: 'Description',
      accessorKey: 'description',
      cell: ({ row }) => (
        <span className="block max-w-[260px] truncate" title={row.original.description ?? ''}>
          {row.original.description ?? ''}
        </span>
      ),
    },
    {
      header: 'Packaging',
      id: 'packaging',
      cell: ({ row }) => {
        const before = row.original.before?.packaging;
        const after = row.original.item.packaging ?? '';
        return before !== undefined && before !== after ? (
          <span>
            <s className="mr-1 text-muted-foreground">{before}</s>
            {after}
          </span>
        ) : (
          after
        );
      },
    },
    ...PRICE_FILE_CHANNELS.map<ColumnDef<PriceFileChange>>((ch) => ({
      header: ch,
      id: ch,
      meta: { numeric: true },
      cell: ({ row }) => <PriceChange before={row.original.before ? row.original.before.prices[ch] : undefined} after={row.original.item.prices[ch]} />,
    })),
    {
      header: 'From the file',
      id: 'from',
      cell: ({ row }) => (
        <span className="block max-w-[220px] truncate text-[11px] text-muted-foreground" title={row.original.from.join('; ')}>
          {row.original.from.join('; ')}
        </span>
      ),
    },
  ];

  return (
    <Dialog open onOpenChange={(o) => !o && close()}>
      <DialogContent
        title="Import the monthly price list file"
        description="A new version from the date you pick: a copy of the version you start from, with the file's Dealer (DL), Distributor (DR) and End-User (EU) prices."
        className="max-w-6xl"
      >
        <div className="max-h-[78vh] overflow-auto">
          {done ? (
            <Alert tone="info" className="mb-3">
              <CircleCheck className="mr-1 inline size-4" />
              Created <b>{done.pricelist.name}</b>, prices invoices from {fmtDate(done.pricelist.effectiveFrom)}: {done.updated.toLocaleString()} price changes and {done.added.toLocaleString()} new products (
              {done.pricelist.itemCount.toLocaleString()} products in all).{' '}
              {fix.length ? `${fix.length} things the file couldn't settle are listed below: fix them by hand on the page (the pencil on each product).` : ''}
            </Alert>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Price list file (.xlsx)">
                  <input
                    type="file"
                    accept=".xlsx,.xlsm"
                    className="text-xs file:mr-2 file:rounded file:border file:border-input file:bg-card file:px-2 file:py-1"
                    onChange={(e) => {
                      const f = e.target.files?.[0] ?? null;
                      setFile(f);
                      setPreview(null);
                      setName('');
                      setNote('');
                      setDate('');
                      if (f) refresh({ file: f, date: '' });
                    }}
                  />
                </Field>
                <Field label="Start from" hint="Products and prices the file doesn't have keep this version's prices">
                  <Select
                    value={copyFromId}
                    onChange={(e) => {
                      setCopyFromId(e.target.value);
                      refresh({ copyFromId: e.target.value });
                    }}
                  >
                    {list.map((p) => (
                      <option key={p.id} value={p.id}>
                        A copy of {p.name} (from {fmtDate(p.effectiveFrom)}, {p.itemCount.toLocaleString()} items)
                      </option>
                    ))}
                    {!list.length && <option value="">Nothing (there is no version yet)</option>}
                  </Select>
                </Field>
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                The sheets are read by their headers: <b>Dealer</b> → DL, <b>Distributor</b> → DR, <b>EU SRP</b> / <b>Suggested price</b> → EU (small packs: SRP per piece × pieces per box). A sheet without
                those columns (e.g. one priced by volume: 3,000 L and above, …) is skipped. Anything the file doesn't make clear is left out and listed, never guessed. Nothing is saved until you click Create.
              </p>
            </>
          )}

          {run.isPending && <p className="mt-3 text-xs text-muted-foreground">Reading the file (a few seconds)…</p>}
          {run.error && <Alert className="mt-3">{run.error.message}</Alert>}

          {preview && plan && (
            <>
              {!done && (
                <>
                  <div className="mt-3 grid gap-3 sm:grid-cols-4">
                    <StatTile label="Products in the file" value={plan.products.toLocaleString()} sub={`${plan.unchanged.toLocaleString()} already priced the same`} />
                    <StatTile label="Price changes" value={updated.toLocaleString()} sub="Saved products with new prices" />
                    <StatTile label="New products" value={added.toLocaleString()} sub="Not in the version you start from" />
                    <StatTile
                      label="To fix by hand"
                      value={fix.length.toLocaleString()}
                      sub="Left out: the file isn't clear"
                      status={fix.length ? { tone: 'warning', label: 'check' } : { tone: 'good', label: 'none' }}
                    />
                  </div>
                  <p className="mt-2 text-xs text-muted-foreground">
                    Sheets read: {plan.sheets.filter((s) => s.read).map((s) => `${s.name} (${s.detail})`).join(' · ')}
                    {plan.sheets.some((s) => !s.read) && (
                      <>
                        <br />
                        Skipped: {plan.sheets.filter((s) => !s.read).map((s) => `${s.name}: ${s.detail}`).join(' · ')}
                      </>
                    )}
                  </p>
                  <div className="mt-3 grid gap-3 sm:grid-cols-[180px_1fr]">
                    <Field label="Effective from" hint={preview.fileDate ? `The file says ${fmtDate(preview.fileDate)}` : "The file doesn't say: pick the date"}>
                      <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
                    </Field>
                    <Field label="Name">
                      <Input value={name} onChange={(e) => setName(e.target.value)} />
                    </Field>
                    <Field label="Note" className="sm:col-span-2">
                      <Textarea rows={1} value={note} onChange={(e) => setNote(e.target.value)} />
                    </Field>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Invoices dated on or after this date use the new version; earlier invoices keep the version they use now.
                    {preview.base ? ` It starts as a copy of ${preview.base.name} (${preview.base.itemCount.toLocaleString()} products).` : ''}
                  </p>
                  {preview.existing && !stale && (
                    <Alert tone="warning" className="mt-2">
                      There is already a version from {fmtDate(preview.effectiveFrom)} ({preview.existing.name}). Pick another date, or delete that version first.
                    </Alert>
                  )}
                </>
              )}

              <div className="mt-3 flex flex-wrap items-center gap-3">
                <Pills
                  value={view}
                  onChange={setView}
                  options={[
                    ['fix', `To fix by hand (${fix.length})`],
                    ['info', `For information (${info.length})`],
                    ['changes', `Changes (${plan.changes.length.toLocaleString()})`],
                  ]}
                />
                {view === 'changes' && (
                  <div className="relative w-64">
                    <Search className="absolute left-2 top-2 size-3.5 text-muted-foreground" />
                    <Input className="pl-7" placeholder="Product code or description" value={q} onChange={(e) => setQ(e.target.value)} />
                  </div>
                )}
                {!!plan.notes.length && (
                  <Button size="sm" variant="outline" className="ml-auto" onClick={() => downloadNotes(preview)}>
                    <Download /> Download the list (CSV)
                  </Button>
                )}
              </div>
              <div className="mt-2">
                {view === 'fix' && <NoteGroups notes={fix} />}
                {view === 'info' && <NoteGroups notes={info} />}
                {view === 'changes' && <DataTable columns={cols} data={changes} empty="No changes." maxHeight="45vh" />}
              </div>
            </>
          )}

          {create.error && (
            <Alert className="mt-3">
              {create.error.message}
              {create.error instanceof ApiError && create.error.status === 409 && (
                <Button size="sm" variant="outline" className="ml-2" onClick={() => refresh()}>
                  Preview again
                </Button>
              )}
            </Alert>
          )}
        </div>
        <div className="mt-3 flex justify-end gap-2 border-t border-border pt-3">
          <Button variant="outline" size="sm" onClick={close}>
            {done ? 'Close' : 'Cancel'}
          </Button>
          {!done && (
            <Button size="sm" onClick={() => create.mutate()} disabled={!preview || stale || run.isPending || create.isPending || !name.trim() || !!preview.existing}>
              {create.isPending ? 'Creating…' : preview && !stale ? `Create the version from ${fmtDate(preview.effectiveFrom)}` : 'Create the version'}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
