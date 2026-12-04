import { createFileRoute } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { Plus, Search } from 'lucide-react';
import { useState } from 'react';
import { formatDecimal, TP_TYPE_LABELS, TP_TYPES, type ScView, type TpfView, type TpType } from '@ocs/shared';
import { AgentCode, Missing, Pills, Tabs, useUnknownCodes } from '@/components/app/master-data-ui';
import { Button } from '@/components/ui/button';
import { DataTable, Pager } from '@/components/ui/data-table';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Alert, Badge, Field, Input, PageHeader, Select, Textarea } from '@/components/ui/primitives';
import { api, type Paged } from '@/lib/api';
import { can } from '@/lib/auth';
import { fmtDate } from '@/lib/utils';

export const Route = createFileRoute('/_app/tp-sc')({ component: TpScPage });

const PAGE = 100;
const perLiter = (v: string | null) => (v === null ? <Missing>no amount</Missing> : <span className="num">₱{formatDecimal(v, 2)}/L</span>);

function TpScPage() {
  const [tab, setTab] = useState<'tpf' | 'sc'>('tpf');
  return (
    <>
      <PageHeader
        title="TP agreements & special commissions"
        description="Finance's TPF Listing (third-party commission, ₱ per liter, deducted from the AS) and Special Comm Listing (SC codes, ₱ per liter: RSR rates, Sales Manager special rates, product deals)."
      />
      <Tabs
        tabs={[
          ['tpf', 'TP agreements (TPF)'],
          ['sc', 'Special commissions (SC)'],
        ]}
        value={tab}
        onChange={setTab}
      />
      {tab === 'tpf' ? <TpfList /> : <ScList />}
    </>
  );
}

function useListState() {
  const [q, setQ] = useState('');
  const [active, setActive] = useState<'all' | 'true' | 'false'>('true');
  const [page, setPage] = useState(1);
  const params = `page=${page}&pageSize=${PAGE}${q ? `&q=${encodeURIComponent(q)}` : ''}${active === 'all' ? '' : `&active=${active}`}`;
  const controls = (placeholder: string) => (
    <div className="mb-2 flex flex-wrap items-center gap-3">
      <div className="relative w-72">
        <Search className="absolute left-2 top-2 size-3.5 text-muted-foreground" />
        <Input
          className="pl-7"
          placeholder={placeholder}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
        />
      </div>
      <Pills
        value={active}
        onChange={(a) => {
          setActive(a);
          setPage(1);
        }}
        options={[
          ['true', 'Active'],
          ['false', 'Inactive'],
          ['all', 'All'],
        ]}
      />
    </div>
  );
  return { params, page, setPage, controls };
}

// ───────────── TPF ─────────────

type TpfForm = Omit<TpfView, 'id' | 'updatedAt' | 'type'> & { type: TpType };
const NEW_TPF: TpfForm = { tpfNo: '', entryDate: null, type: 'RECURRING', invoiceNo: null, invoiceDate: null, invoiceAmount: null, customerName: null, notes: null, tpName: null, tpCode: '', amountPerLiter: '', active: true };

function TpfList() {
  const canWrite = can('masterdata:write');
  const s = useListState();
  const [editing, setEditing] = useState<{ id: string | null; form: TpfForm } | null>(null);
  const list = useQuery({ queryKey: ['tpf', s.params], queryFn: () => api<Paged<TpfView>>(`/tpf-agreements?${s.params}`), placeholderData: (p) => p });
  const unknown = new Set((useUnknownCodes().data ?? []).map((u) => u.code));
  const cols: ColumnDef<TpfView>[] = [
    { header: 'TPF no.', accessorKey: 'tpfNo', cell: ({ row }) => <span className={row.original.active ? 'font-medium' : 'text-muted-foreground line-through'}>{row.original.tpfNo}</span> },
    { header: 'Date', accessorKey: 'entryDate', cell: ({ getValue }) => fmtDate(getValue<string | null>()) },
    { header: 'Type', accessorKey: 'type', cell: ({ getValue }) => (getValue<TpType | null>() ? TP_TYPE_LABELS[getValue<TpType>()] : <Missing />) },
    {
      header: 'For',
      id: 'for',
      cell: ({ row }) =>
        row.original.type === 'ONE_TIME' ? (
          <span>
            Invoice {row.original.invoiceNo ?? <Missing />}
            {row.original.invoiceDate && <span className="text-xs text-muted-foreground"> · {fmtDate(row.original.invoiceDate)}</span>}
          </span>
        ) : (
          (row.original.customerName ?? <Missing />)
        ),
    },
    { header: 'Paid to', accessorKey: 'tpCode', cell: ({ row }) => <AgentCode code={row.original.tpCode} unknown={unknown.has(row.original.tpCode)} /> },
    { header: 'TP name', accessorKey: 'tpName', cell: ({ getValue }) => getValue<string | null>() ?? '' },
    { header: 'Amount', accessorKey: 'amountPerLiter', meta: { numeric: true }, cell: ({ getValue }) => perLiter(getValue<string | null>()) },
    { header: 'Notes', accessorKey: 'notes', cell: ({ getValue }) => <span className="text-xs">{getValue<string | null>() ?? ''}</span> },
  ];
  return (
    <>
      <div className="flex items-start justify-between gap-2">
        {s.controls('TPF no., customer, invoice or TP')}
        {canWrite && (
          <Button size="sm" onClick={() => setEditing({ id: null, form: NEW_TPF })}>
            <Plus /> Add TPF
          </Button>
        )}
      </div>
      <p className="mb-2 text-xs text-muted-foreground">One-time: for one invoice. Recurring: every order of the customer. Remarks Finance typed in the date or amount columns (e.g. HOLD, NO TP) are kept in Notes; set such an agreement inactive if it should not apply.</p>
      <DataTable
        columns={cols}
        data={list.data?.items ?? []}
        loading={list.isLoading}
        empty="No TP agreements."
        onRowClick={canWrite ? (t) => setEditing({ id: t.id, form: { ...t, type: t.type ?? 'RECURRING', amountPerLiter: t.amountPerLiter ?? '' } }) : undefined}
      />
      {list.data && <Pager page={s.page} pageSize={PAGE} total={list.data.total} onPage={s.setPage} />}
      {editing && <TpfDialog id={editing.id} initial={editing.form} onClose={() => setEditing(null)} />}
    </>
  );
}

const trim4 = (s: string | null) => (s && s.includes('.') ? s.replace(/\.?0+$/, '') : s);

function TpfDialog({ id, initial, onClose }: { id: string | null; initial: TpfForm; onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState<TpfForm>({ ...initial, amountPerLiter: trim4(initial.amountPerLiter), invoiceAmount: trim4(initial.invoiceAmount) });
  const set = (p: Partial<TpfForm>) => setF((x) => ({ ...x, ...p }));
  const opt = (s: string | null) => (s && s.trim() ? s.trim() : null);
  const save = useMutation({
    mutationFn: () => {
      const body = { ...f, entryDate: opt(f.entryDate), invoiceNo: opt(f.invoiceNo), invoiceDate: opt(f.invoiceDate), invoiceAmount: opt(f.invoiceAmount), customerName: opt(f.customerName), notes: opt(f.notes), tpName: opt(f.tpName) };
      return id ? api(`/tpf-agreements/${id}`, { method: 'PUT', json: body }) : api('/tpf-agreements', { method: 'POST', json: body });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['tpf'] });
      void qc.invalidateQueries({ queryKey: ['agent-codes-unknown'] });
      onClose();
    },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={id ? `TPF ${initial.tpfNo}` : 'Add TP agreement'} className="max-w-2xl">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="TPF no.">
            <Input value={f.tpfNo} onChange={(e) => set({ tpfNo: e.target.value })} />
          </Field>
          <Field label="Date">
            <Input type="date" value={f.entryDate ?? ''} onChange={(e) => set({ entryDate: e.target.value })} />
          </Field>
          <Field label="TP type">
            <Select value={f.type} onChange={(e) => set({ type: e.target.value as TpType })}>
              {TP_TYPES.map((t) => (
                <option key={t} value={t}>
                  {TP_TYPE_LABELS[t]}
                </option>
              ))}
            </Select>
          </Field>
          {f.type === 'ONE_TIME' ? (
            <>
              <Field label="Invoice number">
                <Input value={f.invoiceNo ?? ''} onChange={(e) => set({ invoiceNo: e.target.value })} />
              </Field>
              <Field label="Invoice date">
                <Input type="date" value={f.invoiceDate ?? ''} onChange={(e) => set({ invoiceDate: e.target.value })} />
              </Field>
              <Field label="Invoice amount">
                <Input value={f.invoiceAmount ?? ''} onChange={(e) => set({ invoiceAmount: e.target.value })} inputMode="decimal" />
              </Field>
            </>
          ) : (
            <Field label="Customer" hint="As in the Customer List" className="sm:col-span-3">
              <Input value={f.customerName ?? ''} onChange={(e) => set({ customerName: e.target.value })} />
            </Field>
          )}
          <Field label="TP codename (paid to)">
            <Input value={f.tpCode} onChange={(e) => set({ tpCode: e.target.value })} />
          </Field>
          <Field label="TP name">
            <Input value={f.tpName ?? ''} onChange={(e) => set({ tpName: e.target.value })} />
          </Field>
          <Field label="TP amount (₱ per liter)">
            <Input value={f.amountPerLiter ?? ''} onChange={(e) => set({ amountPerLiter: e.target.value })} inputMode="decimal" />
          </Field>
          <Field label="Notes" className="sm:col-span-3">
            <Textarea rows={2} value={f.notes ?? ''} onChange={(e) => set({ notes: e.target.value })} />
          </Field>
          <label className="flex items-center gap-2 text-[13px]">
            <input type="checkbox" checked={f.active} onChange={(e) => set({ active: e.target.checked })} /> Active
          </label>
        </div>
        {save.error && <Alert className="mt-3">{save.error.message}</Alert>}
        <div className="mt-3 flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button size="sm" onClick={() => save.mutate()} disabled={save.isPending || !f.tpfNo.trim() || !f.tpCode.trim() || !f.amountPerLiter?.trim()}>
            Save
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ───────────── SC ─────────────

type ScForm = Omit<ScView, 'id' | 'updatedAt'>;
const NEW_SC: ScForm = { scCode: '', entryDate: null, kind: null, description: null, personName: null, personCode: '', amountPerLiter: '', active: true };

function ScList() {
  const canWrite = can('masterdata:write');
  const s = useListState();
  const [editing, setEditing] = useState<{ id: string | null; form: ScForm } | null>(null);
  const list = useQuery({ queryKey: ['sc', s.params], queryFn: () => api<Paged<ScView>>(`/special-commissions?${s.params}`), placeholderData: (p) => p });
  const unknown = new Set((useUnknownCodes().data ?? []).map((u) => u.code));
  const cols: ColumnDef<ScView>[] = [
    { header: 'SC code', accessorKey: 'scCode', cell: ({ row }) => <span className={row.original.active ? 'font-medium' : 'text-muted-foreground line-through'}>{row.original.scCode}</span> },
    { header: 'Special commission', accessorKey: 'kind', cell: ({ getValue }) => getValue<string | null>() ?? '' },
    { header: 'Paid to', accessorKey: 'personCode', cell: ({ row }) => <AgentCode code={row.original.personCode} unknown={unknown.has(row.original.personCode)} /> },
    { header: 'SC name', accessorKey: 'personName', cell: ({ getValue }) => getValue<string | null>() ?? '' },
    { header: 'Amount', accessorKey: 'amountPerLiter', meta: { numeric: true }, cell: ({ getValue }) => perLiter(getValue<string | null>()) },
    { header: 'Description', accessorKey: 'description', cell: ({ getValue }) => <span className="text-xs">{getValue<string | null>() ?? ''}</span> },
    { header: 'Status', accessorKey: 'active', cell: ({ getValue }) => (getValue<boolean>() ? <Badge tone="success">Active</Badge> : <Badge tone="outline">Inactive</Badge>) },
  ];
  return (
    <>
      <div className="flex items-start justify-between gap-2">
        {s.controls('SC code, kind or person')}
        {canWrite && (
          <Button size="sm" onClick={() => setEditing({ id: null, form: NEW_SC })}>
            <Plus /> Add SC code
          </Button>
        )}
      </div>
      <p className="mb-2 text-xs text-muted-foreground">On a line with an SC code, the SC is paid (₱ per liter) instead of the SS and SM overrides.</p>
      <DataTable
        columns={cols}
        data={list.data?.items ?? []}
        loading={list.isLoading}
        empty="No special commissions."
        onRowClick={canWrite ? (c) => setEditing({ id: c.id, form: { ...c, amountPerLiter: c.amountPerLiter ?? '' } }) : undefined}
      />
      {list.data && <Pager page={s.page} pageSize={PAGE} total={list.data.total} onPage={s.setPage} />}
      {editing && <ScDialog id={editing.id} initial={editing.form} onClose={() => setEditing(null)} />}
    </>
  );
}

function ScDialog({ id, initial, onClose }: { id: string | null; initial: ScForm; onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState<ScForm>({ ...initial, amountPerLiter: trim4(initial.amountPerLiter) });
  const set = (p: Partial<ScForm>) => setF((x) => ({ ...x, ...p }));
  const opt = (s: string | null) => (s && s.trim() ? s.trim() : null);
  const save = useMutation({
    mutationFn: () => {
      const body = { ...f, entryDate: opt(f.entryDate), kind: opt(f.kind), description: opt(f.description), personName: opt(f.personName) };
      return id ? api(`/special-commissions/${id}`, { method: 'PUT', json: body }) : api('/special-commissions', { method: 'POST', json: body });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['sc'] });
      void qc.invalidateQueries({ queryKey: ['agent-codes-unknown'] });
      onClose();
    },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={id ? `SC ${initial.scCode}` : 'Add special commission'} className="max-w-2xl">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="SC code">
            <Input value={f.scCode} onChange={(e) => set({ scCode: e.target.value })} />
          </Field>
          <Field label="Date">
            <Input type="date" value={f.entryDate ?? ''} onChange={(e) => set({ entryDate: e.target.value })} />
          </Field>
          <Field label="Amount (₱ per liter)">
            <Input value={f.amountPerLiter ?? ''} onChange={(e) => set({ amountPerLiter: e.target.value })} inputMode="decimal" />
          </Field>
          <Field label="Special commission" hint="e.g. RSR RATE" className="sm:col-span-3">
            <Input value={f.kind ?? ''} onChange={(e) => set({ kind: e.target.value })} />
          </Field>
          <Field label="SC codename (paid to)">
            <Input value={f.personCode} onChange={(e) => set({ personCode: e.target.value })} />
          </Field>
          <Field label="SC name" className="sm:col-span-2">
            <Input value={f.personName ?? ''} onChange={(e) => set({ personName: e.target.value })} />
          </Field>
          <Field label="Description" className="sm:col-span-3">
            <Textarea rows={2} value={f.description ?? ''} onChange={(e) => set({ description: e.target.value })} />
          </Field>
          <label className="flex items-center gap-2 text-[13px]">
            <input type="checkbox" checked={f.active} onChange={(e) => set({ active: e.target.checked })} /> Active
          </label>
        </div>
        {save.error && <Alert className="mt-3">{save.error.message}</Alert>}
        <div className="mt-3 flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button size="sm" onClick={() => save.mutate()} disabled={save.isPending || !f.scCode.trim() || !f.personCode.trim() || !f.amountPerLiter?.trim()}>
            Save
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
