import { createFileRoute } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { ArrowRight, Download, Plus, Search, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { SRP_REFERENCE_FROM_START, type SimilarItemsUploadPlanRow, SimilarItemsUploadResult, SrpReferenceCandidate, SrpReferenceView } from '@ocs/shared';
import { fileInputClass } from '@/components/app/import-review';
import { Tabs } from '@/components/app/master-data-ui';
import { Button } from '@/components/ui/button';
import { DataTable, Pager } from '@/components/ui/data-table';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Alert, Badge, Field, Input, PageHeader, Textarea } from '@/components/ui/primitives';
import { api, ApiError, download, type Paged } from '@/lib/api';
import { can } from '@/lib/auth';
import { fmtDate } from '@/lib/utils';

export const Route = createFileRoute('/_app/similar-items')({ component: SimilarItemsPage });

const PAGE = 100;
/** A similar item's From: “every order”, or the SO date a change applies from. */
const fromLabel = (d: string | null) => (!d ? '' : d === SRP_REFERENCE_FROM_START ? 'Every order' : `From ${fmtDate(d)}`);

interface Form {
  itemCode: string;
  referenceCode: string;
  effectiveFrom: string;
  note: string;
}

function SimilarItemsPage() {
  const [tab, setTab] = useState<'list' | 'todo'>('list');
  const [editing, setEditing] = useState<{ id: string | null; form: Form; title: string } | null>(null);
  const [uploading, setUploading] = useState(false);
  const canWrite = can('pricelists:write');
  const add = (itemCode = '') => setEditing({ id: null, form: { itemCode, referenceCode: '', effectiveFrom: SRP_REFERENCE_FROM_START, note: '' }, title: 'Add a similar item' });
  return (
    <>
      <PageHeader
        title="Similar items (SRP)"
        description="Kept by Sales Support. An item that isn’t in the Platinum / Comet price lists takes the SRP of a similar Platinum / Comet item: its ERIC6 price for the line’s channel and packaging (a drum line: the similar item’s drum price ÷ 200 L), in force on the SO date. Standard / non-standard is decided as for any other line."
      />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={() => void download('/srp-references/template.xlsx', 'similar-items.xlsx')}>
          <Download /> Download sheet to fill
        </Button>
        {canWrite ? (
          <Button variant="outline" size="sm" onClick={() => setUploading(true)}>
            <Upload /> Upload filled sheet
          </Button>
        ) : (
          <span className="rounded border border-dashed px-2 py-1 text-xs text-muted-foreground">Only Sales Support (or Admin) can upload the filled sheet</span>
        )}
        <span className="text-xs text-muted-foreground">The sheet lists the items without a price, each with a suggested similar item. Fill one column: Y if it’s right, another code if not, blank if unsure.</span>
      </div>
      <Tabs
        tabs={[
          ['list', 'Similar items'],
          ['todo', 'Items without a price'],
        ]}
        value={tab}
        onChange={setTab}
      />
      {tab === 'list' ? (
        <ReferenceList canWrite={canWrite} onAdd={() => add()} onEdit={(r) => setEditing({ id: r.id, form: { itemCode: r.itemCode, referenceCode: r.referenceCode, effectiveFrom: r.effectiveFrom, note: r.note ?? '' }, title: `Similar item of ${r.itemCode}` })} />
      ) : (
        <Candidates canWrite={canWrite} onPick={(c) => add(c.itemCode)} />
      )}
      {uploading && <UploadDialog onClose={() => setUploading(false)} />}
      {editing && <ReferenceDialog id={editing.id} title={editing.title} initial={editing.form} onClose={() => setEditing(null)} />}
    </>
  );
}

function ReferenceList({ canWrite, onAdd, onEdit }: { canWrite: boolean; onAdd: () => void; onEdit: (r: SrpReferenceView) => void }) {
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const params = `page=${page}&pageSize=${PAGE}${q ? `&q=${encodeURIComponent(q)}` : ''}`;
  const list = useQuery({ queryKey: ['srp-references', params], queryFn: () => api<Paged<SrpReferenceView>>(`/srp-references?${params}`), placeholderData: (p) => p });
  const cols: ColumnDef<SrpReferenceView>[] = [
    {
      header: 'Item',
      accessorKey: 'itemCode',
      cell: ({ row }) => (
        <div>
          <div className="font-medium">{row.original.itemCode}</div>
          <div className="text-xs text-muted-foreground">{row.original.itemDescription ?? ''}</div>
        </div>
      ),
    },
    { header: '', id: 'arrow', cell: () => <ArrowRight className="size-3.5 text-muted-foreground" /> },
    {
      header: 'Takes the SRP of',
      accessorKey: 'referenceCode',
      cell: ({ row }) => (
        <div>
          <div className="font-medium">{row.original.referenceCode}</div>
          <div className="text-xs text-muted-foreground">{row.original.referenceDescription ?? ''}</div>
        </div>
      ),
    },
    { header: 'Applies to', accessorKey: 'effectiveFrom', cell: ({ getValue }) => fromLabel(getValue<string>()) },
    { header: 'Note', accessorKey: 'note', cell: ({ getValue }) => <span className="text-xs">{getValue<string | null>() ?? ''}</span> },
    { header: 'Changed', accessorKey: 'updatedAt', cell: ({ row }) => <span className="text-xs text-muted-foreground">{fmtDate(row.original.updatedAt.slice(0, 10))}{row.original.updatedBy ? ` · ${row.original.updatedBy}` : ''}</span> },
  ];
  return (
    <>
      <div className="mb-2 flex flex-wrap items-start justify-between gap-2">
        <div className="relative w-72">
          <Search className="absolute left-2 top-2 size-3.5 text-muted-foreground" />
          <Input
            className="pl-7"
            placeholder="Item code or description"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
          />
        </div>
        {canWrite && (
          <Button size="sm" onClick={onAdd}>
            <Plus /> Add similar item
          </Button>
        )}
      </div>
      <p className="mb-2 text-xs text-muted-foreground">
        Used only when the item has no price of its own in the channel’s ERIC6 list. The similar item must have a price in the line’s packaging (drum for a drum, pail for a pail…), else the line
        is held. To change a similar item from a date, add one from that date: lines ordered before it keep the earlier one.
      </p>
      <DataTable columns={cols} data={list.data?.items ?? []} loading={list.isLoading} empty="No similar items yet." onRowClick={canWrite ? onEdit : undefined} />
      {list.data && <Pager page={page} pageSize={PAGE} total={list.data.total} onPage={setPage} />}
    </>
  );
}

function Candidates({ canWrite, onPick }: { canWrite: boolean; onPick: (c: SrpReferenceCandidate) => void }) {
  const list = useQuery({ queryKey: ['srp-references', 'candidates'], queryFn: () => api<SrpReferenceCandidate[]>('/srp-references/candidates') });
  const cols: ColumnDef<SrpReferenceCandidate>[] = [
    { header: 'Item', accessorKey: 'itemCode', cell: ({ getValue }) => <span className="font-medium">{getValue<string>()}</span> },
    { header: 'Description', accessorKey: 'itemDescription' },
    { header: 'Sales lines', accessorKey: 'salesLines', meta: { numeric: true }, cell: ({ getValue }) => <span className="num">{getValue<number>().toLocaleString()}</span> },
    { header: 'Last ordered', accessorKey: 'lastOrderDate', cell: ({ getValue }) => fmtDate(getValue<string>()) },
  ];
  return (
    <>
      <p className="mb-2 text-xs text-muted-foreground">
        Items in the Sales Register with no price in any ERIC6 Platinum / Comet list (… DISTRIBUTOR, DEALER or SRP) and no similar item yet, most sold first (top 300). Some don’t need one: raw
        material (RM) lines, and channels priced from the SO or the invoice’s own list.{canWrite ? ' Click an item to name its similar item.' : ''}
      </p>
      <DataTable columns={cols} data={list.data ?? []} loading={list.isLoading} empty="Every sold item has a price or a similar item." onRowClick={canWrite ? onPick : undefined} />
    </>
  );
}

function ReferenceDialog({ id, title, initial, onClose }: { id: string | null; title: string; initial: Form; onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState<Form>(initial);
  const set = (p: Partial<Form>) => setF((x) => ({ ...x, ...p }));
  const done = () => {
    void qc.invalidateQueries({ queryKey: ['srp-references'] });
    void qc.invalidateQueries({ queryKey: ['worksheet'] });
    onClose();
  };
  const save = useMutation({
    mutationFn: () => {
      const body = { itemCode: f.itemCode.trim(), referenceCode: f.referenceCode.trim(), effectiveFrom: f.effectiveFrom, note: f.note.trim() || null };
      return id ? api(`/srp-references/${id}`, { method: 'PUT', json: body }) : api('/srp-references', { method: 'POST', json: body });
    },
    onSuccess: done,
  });
  const remove = useMutation({ mutationFn: () => api(`/srp-references/${id}`, { method: 'DELETE' }), onSuccess: done });
  const error = save.error ?? remove.error;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={title} className="max-w-xl">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Item (no Platinum / Comet price)" hint="ERIC6 item no., e.g. FGE1196">
            <Input value={f.itemCode} onChange={(e) => set({ itemCode: e.target.value })} />
          </Field>
          <Field label="Similar Platinum / Comet item" hint="Its SRP is used, e.g. FP0636">
            <Input value={f.referenceCode} onChange={(e) => set({ referenceCode: e.target.value })} />
          </Field>
          <Field label="Applies to" hint="Only when a similar item CHANGES: orders from that SO date take the new one">
            <div className="flex items-center gap-2">
              <label className="flex items-center gap-1 text-sm">
                <input
                  type="checkbox"
                  checked={f.effectiveFrom === SRP_REFERENCE_FROM_START}
                  onChange={(e) => set({ effectiveFrom: e.target.checked ? SRP_REFERENCE_FROM_START : new Date().toISOString().slice(0, 10) })}
                />
                Every order
              </label>
              {f.effectiveFrom !== SRP_REFERENCE_FROM_START && <Input type="date" value={f.effectiveFrom} onChange={(e) => set({ effectiveFrom: e.target.value })} />}
            </div>
          </Field>
          <Field label="Note" className="sm:col-span-2">
            <Textarea rows={2} value={f.note} onChange={(e) => set({ note: e.target.value })} placeholder="e.g. same formulation as ULTRAX 15W40" />
          </Field>
        </div>
        {error && <Alert className="mt-3">{error.message}</Alert>}
        <div className="mt-3 flex justify-between gap-2">
          <div>
            {id && (
              <Button variant="outline" size="sm" onClick={() => window.confirm(`Remove this similar item of ${initial.itemCode}? Its lines will be held again unless another one is in force.`) && remove.mutate()} disabled={remove.isPending}>
                Remove
              </Button>
            )}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button size="sm" onClick={() => save.mutate()} disabled={save.isPending || !f.itemCode.trim() || !f.referenceCode.trim() || !f.effectiveFrom}>
              Save
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

const ACTION_TONE = { NEW: 'success', UPDATE: 'warning', SAME: 'outline', ERROR: 'danger' } as const;
const ACTION_LABEL = { NEW: 'New', UPDATE: 'Changes', SAME: 'Already saved', ERROR: 'Error' } as const;

/** Upload Sales Support's filled-in sheet: check it first, then save (nothing is saved while a row has an error). */
function UploadDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [result, setResult] = useState<SimilarItemsUploadResult | null>(null);
  const send = (apply: boolean) => {
    const file = input.current?.files?.[0];
    if (!file) throw new Error('Choose the filled-in file first');
    const fd = new FormData();
    fd.append('apply', String(apply));
    fd.append('file', file);
    return api<SimilarItemsUploadResult>('/srp-references/import', { method: 'POST', body: fd });
  };
  const check = useMutation({ mutationFn: () => send(false), onSuccess: setResult });
  const save = useMutation({
    mutationFn: () => send(true),
    onSuccess: (r) => {
      setResult(r);
      void qc.invalidateQueries({ queryKey: ['srp-references'] });
      void qc.invalidateQueries({ queryKey: ['worksheet'] });
    },
    onError: (e) => {
      const r = e instanceof ApiError ? (e.body as { result?: SimilarItemsUploadResult } | null)?.result : undefined;
      if (r) setResult(r);
    },
  });
  const error = check.error ?? save.error;
  const toSave = result ? result.counts.NEW + result.counts.UPDATE : 0;
  const cols: ColumnDef<SimilarItemsUploadPlanRow>[] = [
    { header: 'Row', accessorKey: 'rowNo', meta: { numeric: true } },
    { header: '', id: 'action', cell: ({ row }) => <Badge tone={ACTION_TONE[row.original.action]}>{ACTION_LABEL[row.original.action]}</Badge> },
    {
      header: 'Item',
      accessorKey: 'itemCode',
      cell: ({ row }) => (
        <div>
          <div className="font-medium">{row.original.itemCode}</div>
          <div className="text-xs text-muted-foreground">{row.original.itemDescription ?? ''}</div>
        </div>
      ),
    },
    {
      header: 'Similar item',
      accessorKey: 'referenceCode',
      cell: ({ row }) => (
        <div>
          <div className="font-medium">
            {row.original.referenceCode}
            {row.original.before ? <span className="ml-1 text-xs font-normal text-muted-foreground">(was {row.original.before})</span> : null}
          </div>
          <div className="text-xs text-muted-foreground">{row.original.referenceDescription ?? ''}</div>
        </div>
      ),
    },
    { header: 'Applies to', accessorKey: 'effectiveFrom', cell: ({ getValue }) => fromLabel(getValue<string | null>()) },
    { header: 'Problem', id: 'errors', cell: ({ row }) => <span className="text-xs text-destructive">{row.original.errors.join('; ')}</span> },
  ];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Upload the filled-in Similar items sheet" className="max-w-5xl">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="File" hint="The sheet downloaded from this page, with the Similar item column filled in (.xlsx or .csv)">
            <input
              ref={input}
              type="file"
              accept=".xlsx,.xlsm,.csv"
              className={fileInputClass}
              onChange={() => {
                setResult(null);
                check.reset();
                save.reset();
              }}
            />
          </Field>
          <p className="self-end text-xs text-muted-foreground">Only the yellow column is read: Y (use the suggestion), another item code, or blank (left out). Each similar item applies to every order.</p>
        </div>
        {error && <Alert className="mt-3">{error.message}</Alert>}
        {result && (
          <div className="mt-3">
            {result.applied ? (
              <Alert tone="info">Saved: {result.counts.NEW} new, {result.counts.UPDATE} changed. {result.counts.SAME} were already saved.</Alert>
            ) : (
              <p className="mb-2 text-sm">
                {result.counts.NEW} new · {result.counts.UPDATE} changed · {result.counts.SAME} already saved · <span className={result.counts.ERROR ? 'font-medium text-destructive' : ''}>{result.counts.ERROR} with an error</span>
                {result.skipped ? ` · ${result.skipped} left blank (still on hold)` : ''}
                {result.counts.ERROR ? '. Fix them in the file and check it again: nothing is saved while a row has an error.' : ''}
              </p>
            )}
            <div className="max-h-[50vh] overflow-auto">
              <DataTable columns={cols} data={[...result.rows].sort((a, b) => Number(b.action === 'ERROR') - Number(a.action === 'ERROR') || a.rowNo - b.rowNo)} empty="No row has a Similar item filled in." />
            </div>
          </div>
        )}
        <div className="mt-3 flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={onClose}>
            {result?.applied ? 'Close' : 'Cancel'}
          </Button>
          {!result?.applied && (
            <Button variant="outline" size="sm" onClick={() => check.mutate()} disabled={check.isPending}>
              Check file
            </Button>
          )}
          {!result?.applied && (
            <Button size="sm" onClick={() => save.mutate()} disabled={save.isPending || !result || result.counts.ERROR > 0 || toSave === 0}>
              Save {toSave || ''} similar items
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
