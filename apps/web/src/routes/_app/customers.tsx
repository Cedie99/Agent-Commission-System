import { createFileRoute } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { History, Pencil, Plus, Search } from 'lucide-react';
import { useState } from 'react';
import {
  COMMISSION_CODE_LABELS,
  COMMISSION_TYPES,
  salesStructureLabel,
  type Channel,
  type CommissionType,
  type CustomerAccountDetail,
  type CustomerAccountView,
  type CustomerVersionView,
  type RuleVersionView,
  type SalesStructure,
} from '@ocs/shared';
import { AgentCode, ChannelOptions, Missing, StructureOptions, useUnknownCodes } from '@/components/app/master-data-ui';
import { Button } from '@/components/ui/button';
import { DataTable, Pager } from '@/components/ui/data-table';
import { Sheet } from '@/components/ui/dialog';
import { Alert, Badge, Field, Input, PageHeader, Select, Textarea } from '@/components/ui/primitives';
import { api, type Paged } from '@/lib/api';
import { can } from '@/lib/auth';
import { fmtDate, fmtDateTime, todayIso } from '@/lib/utils';

export const Route = createFileRoute('/_app/customers')({ component: CustomersPage });

const PAGE = 100;

function useRules() {
  return useQuery({ queryKey: ['rules-current'], queryFn: () => api<RuleVersionView>('/commission-rules/current') });
}

function CustomersPage() {
  const canWrite = can('masterdata:write');
  const [q, setQ] = useState('');
  const [channel, setChannel] = useState('');
  const [structure, setStructure] = useState('');
  const [agent, setAgent] = useState('');
  const [incomplete, setIncomplete] = useState(false);
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | 'new' | null>(null);
  const unknown = useUnknownCodes();
  const unknownSet = new Set((unknown.data ?? []).map((u) => u.code));
  const rules = useRules();

  const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE) });
  if (q) params.set('q', q);
  if (channel) params.set('channel', channel);
  if (structure) params.set('structure', structure);
  if (agent) params.set('agent', agent);
  if (incomplete) params.set('incomplete', 'true');
  const list = useQuery({ queryKey: ['customers', params.toString()], queryFn: () => api<Paged<CustomerAccountView>>(`/customer-accounts?${params}`), placeholderData: (p) => p });
  const reset = (f: () => void) => {
    f();
    setPage(1);
  };

  const cols: ColumnDef<CustomerAccountView>[] = [
    { header: 'Customer', accessorKey: 'name', cell: ({ row }) => <span className={row.original.active ? '' : 'text-muted-foreground line-through'}>{row.original.name}</span> },
    { header: 'NO#', accessorKey: 'customerNo', cell: ({ getValue }) => getValue<string | null>() ?? '' },
    { header: 'Channel', id: 'ch', cell: ({ row }) => row.original.current?.channel ?? <Missing /> },
    { header: 'AS', id: 'as', cell: ({ row }) => <AgentCode code={row.original.current?.asCode ?? ''} unknown={unknownSet.has(row.original.current?.asCode ?? '')} /> },
    { header: 'SS', id: 'ss', cell: ({ row }) => <AgentCode code={row.original.current?.ssCode ?? ''} unknown={unknownSet.has(row.original.current?.ssCode ?? '')} /> },
    { header: 'SM', id: 'sm', cell: ({ row }) => <AgentCode code={row.original.current?.smCode ?? ''} unknown={unknownSet.has(row.original.current?.smCode ?? '')} /> },
    {
      header: 'Structure',
      id: 'st',
      cell: ({ row }) => {
        const s = row.original.current?.structure;
        if (!s) return <Missing />;
        const code = rules.data?.rules.structures[s].code;
        return (
          <span title={code ? COMMISSION_CODE_LABELS[code] : undefined}>
            {salesStructureLabel(s)}
            {code && <span className="ml-1 text-[11px] text-muted-foreground">{COMMISSION_CODE_LABELS[code]}</span>}
          </span>
        );
      },
    },
    { header: 'Comm type', id: 'ct', cell: ({ row }) => row.original.current?.commissionType ?? <Missing /> },
    { header: 'TP', id: 'tp', cell: ({ row }) => (row.original.current?.withTp ? 'Yes' : '') },
    { header: 'Since', id: 'since', cell: ({ row }) => (row.original.current ? fmtDate(row.original.current.effectiveFrom) : '') },
    {
      header: 'History',
      accessorKey: 'versionCount',
      meta: { numeric: true },
      cell: ({ getValue }) => (getValue<number>() > 1 ? <Badge tone="primary">{getValue<number>()}</Badge> : <span className="text-muted-foreground">{getValue<number>()}</span>),
    },
  ];

  return (
    <>
      <PageHeader
        title="Customers"
        description="Finance's Customer List: each customer's channel, AS / SS / SM and sales structure. ERIC6's Customer Name is matched to these names. A change is saved from a date, so earlier invoices keep the assignment they had."
        actions={
          canWrite && (
            <Button size="sm" onClick={() => setOpen('new')}>
              <Plus /> Add customer
            </Button>
          )
        }
      />
      <div className="mb-2 flex flex-wrap items-end gap-3">
        <div className="relative w-72">
          <Search className="absolute left-2 top-2 size-3.5 text-muted-foreground" />
          <Input className="pl-7" placeholder="Customer name or NO#" value={q} onChange={(e) => reset(() => setQ(e.target.value))} />
        </div>
        <Select className="w-44" value={channel} onChange={(e) => reset(() => setChannel(e.target.value))}>
          <option value="">All channels</option>
          <ChannelOptions />
        </Select>
        <Select className="w-44" value={structure} onChange={(e) => reset(() => setStructure(e.target.value))}>
          <option value="">All structures</option>
          <StructureOptions />
        </Select>
        <Input className="w-40" placeholder="Agent code (AS/SS/SM)" value={agent} onChange={(e) => reset(() => setAgent(e.target.value))} />
        <label className="flex items-center gap-1.5 pb-1.5 text-[13px]">
          <input type="checkbox" checked={incomplete} onChange={(e) => reset(() => setIncomplete(e.target.checked))} /> Missing channel / structure / comm type
        </label>
      </div>
      {!!unknown.data?.length && (
        <Alert tone="warning" className="mb-2">
          Codes underlined in orange have no record in People. That is optional: commission is totalled under the code as written. Add one in People only to link a sign-in or to merge another spelling (e.g. a typo) with an existing person.
        </Alert>
      )}
      <DataTable columns={cols} data={list.data?.items ?? []} loading={list.isLoading} empty="No customers. Import Finance's Customer List on the Master data import page." onRowClick={(r) => setOpen(r.id)} />
      {list.data && <Pager page={page} pageSize={PAGE} total={list.data.total} onPage={setPage} />}
      {open && <CustomerSheet id={open} canWrite={canWrite} onClose={() => setOpen(null)} onCreated={(id) => setOpen(id)} />}
    </>
  );
}

function CustomerSheet({ id, canWrite, onClose, onCreated }: { id: string; canWrite: boolean; onClose: () => void; onCreated: (id: string) => void }) {
  const isNew = id === 'new';
  const detail = useQuery({ queryKey: ['customer', id], queryFn: () => api<CustomerAccountDetail>(`/customer-accounts/${id}`), enabled: !isNew });
  const [mode, setMode] = useState<'view' | 'assign' | 'info'>(isNew ? 'info' : 'view');
  const d = detail.data;
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()} title={isNew ? 'Add customer' : (d?.name ?? 'Customer')} description={d ? [d.customerNo, d.sinceYear && `since ${d.sinceYear}`].filter(Boolean).join(' · ') : undefined} width="max-w-3xl">
      {isNew && <InfoForm onDone={onCreated} />}
      {d && (
        <>
          {canWrite && mode === 'view' && (
            <div className="mb-3 flex gap-2">
              <Button size="sm" onClick={() => setMode('assign')}>
                <History /> Change assignment
              </Button>
              <Button size="sm" variant="outline" onClick={() => setMode('info')}>
                <Pencil /> Edit name / NO#
              </Button>
            </div>
          )}
          {mode === 'assign' && <AssignmentForm customer={d} onDone={() => setMode('view')} />}
          {mode === 'info' && <InfoForm customer={d} onDone={() => setMode('view')} />}
          <div className="mb-1 mt-2 text-[13px] font-medium">Assignment history</div>
          <p className="mb-2 text-xs text-muted-foreground">An invoice uses the assignment in force on its invoice date (the first one, for older invoices).</p>
          <div className="flex flex-col gap-2">
            {d.versions.map((v, i) => (
              <VersionCard key={v.id} v={v} current={i === 0} />
            ))}
          </div>
        </>
      )}
    </Sheet>
  );
}

function VersionCard({ v, current }: { v: CustomerVersionView; current: boolean }) {
  return (
    <div className={`rounded-md border p-2 text-[13px] ${current ? 'border-primary/40 bg-accent/40' : 'border-border'}`}>
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <b>From {fmtDate(v.effectiveFrom)}</b>
        {current && <Badge tone="primary">current</Badge>}
        <span className="text-xs text-muted-foreground">
          {v.source} · {fmtDateTime(v.createdAt)}
        </span>
      </div>
      <div className="grid grid-cols-3 gap-x-4 gap-y-0.5 sm:grid-cols-7">
        <Kv k="Channel" v={v.channel ?? <Missing />} />
        <Kv k="AS" v={<AgentCode code={v.asCode} />} />
        <Kv k="SS" v={<AgentCode code={v.ssCode} />} />
        <Kv k="SM" v={<AgentCode code={v.smCode} />} />
        <Kv k="Structure" v={v.structure ? salesStructureLabel(v.structure) : <Missing />} />
        <Kv k="Comm type" v={v.commissionType ?? <Missing />} />
        <Kv k="With TP" v={v.withTp ? 'Yes' : 'No'} />
      </div>
      {v.note && <div className="mt-1 text-xs text-muted-foreground">{v.note}</div>}
    </div>
  );
}
const Kv = ({ k, v }: { k: string; v: React.ReactNode }) => (
  <div>
    <div className="text-[11px] text-muted-foreground">{k}</div>
    <div>{v}</div>
  </div>
);

interface Assignment {
  effectiveFrom: string;
  channel: Channel | '';
  asCode: string;
  ssCode: string;
  smCode: string;
  structure: SalesStructure | '';
  commissionType: CommissionType;
  withTp: boolean;
  note: string;
}
const blankAssignment = (): Assignment => ({ effectiveFrom: todayIso(), channel: '', asCode: 'IH', ssCode: '', smCode: '', structure: '', commissionType: 'STANDARD', withTp: false, note: '' });

function AssignmentFields({ a, set }: { a: Assignment; set: (p: Partial<Assignment>) => void }) {
  const rules = useRules();
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <Field label="Applies from">
        <Input type="date" value={a.effectiveFrom} onChange={(e) => set({ effectiveFrom: e.target.value })} />
      </Field>
      <Field label="Channel">
        <Select value={a.channel} onChange={(e) => set({ channel: e.target.value as Channel })}>
          <option value="">Choose…</option>
          <ChannelOptions />
        </Select>
      </Field>
      <Field label="Sales structure">
        <Select value={a.structure} onChange={(e) => set({ structure: e.target.value as SalesStructure })}>
          <option value="">Choose…</option>
          <StructureOptions codes={rules.data?.rules.structures} />
        </Select>
      </Field>
      <Field label="AS" hint="Agent code; IH = in-house">
        <Input value={a.asCode} onChange={(e) => set({ asCode: e.target.value })} />
      </Field>
      <Field label="SS">
        <Input value={a.ssCode} onChange={(e) => set({ ssCode: e.target.value })} />
      </Field>
      <Field label="SM">
        <Input value={a.smCode} onChange={(e) => set({ smCode: e.target.value })} />
      </Field>
      <Field label="Comm type">
        <Select value={a.commissionType} onChange={(e) => set({ commissionType: e.target.value as CommissionType })}>
          {COMMISSION_TYPES.map((t) => (
            <option key={t}>{t}</option>
          ))}
        </Select>
      </Field>
      <label className="flex items-center gap-2 pt-5 text-[13px]">
        <input type="checkbox" checked={a.withTp} onChange={(e) => set({ withTp: e.target.checked })} /> With TP
      </label>
      <Field label="Note" className="sm:col-span-3">
        <Textarea rows={2} value={a.note} onChange={(e) => set({ note: e.target.value })} placeholder="Why it changed, e.g. reassigned to a new SS" />
      </Field>
    </div>
  );
}

function useRefresh() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ['customers'] });
    void qc.invalidateQueries({ queryKey: ['customer'] });
    void qc.invalidateQueries({ queryKey: ['agent-codes-unknown'] });
  };
}

function AssignmentForm({ customer, onDone }: { customer: CustomerAccountDetail; onDone: () => void }) {
  const refresh = useRefresh();
  const c = customer.current;
  const [a, setA] = useState<Assignment>(
    c ? { effectiveFrom: todayIso(), channel: c.channel ?? '', asCode: c.asCode, ssCode: c.ssCode, smCode: c.smCode, structure: c.structure ?? '', commissionType: c.commissionType ?? 'STANDARD', withTp: c.withTp, note: '' } : blankAssignment(),
  );
  const save = useMutation({
    mutationFn: () => api(`/customer-accounts/${customer.id}/versions`, { method: 'POST', json: { ...a, note: a.note || null } }),
    onSuccess: () => {
      refresh();
      onDone();
    },
  });
  return (
    <div className="mb-3 rounded-md border border-primary/30 p-3">
      <div className="mb-2 text-[13px] font-medium">New assignment</div>
      <AssignmentFields a={a} set={(p) => setA((x) => ({ ...x, ...p }))} />
      <p className="mt-2 text-xs text-muted-foreground">
        Saved from the date above; the current assignment stays for earlier invoices. The same date as the current assignment replaces it. A date before it is refused.
      </p>
      {save.error && <Alert className="mt-2">{save.error.message}</Alert>}
      <div className="mt-2 flex gap-2">
        <Button size="sm" onClick={() => save.mutate()} disabled={save.isPending || !a.channel || !a.structure}>
          Save
        </Button>
        <Button size="sm" variant="outline" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function InfoForm({ customer, onDone }: { customer?: CustomerAccountDetail; onDone: (id: string) => void }) {
  const refresh = useRefresh();
  const [name, setName] = useState(customer?.name ?? '');
  const [no, setNo] = useState(customer?.customerNo ?? '');
  const [year, setYear] = useState(customer?.sinceYear ? String(customer.sinceYear) : '');
  const [active, setActive] = useState(customer?.active ?? true);
  const [a, setA] = useState<Assignment>(blankAssignment());
  const save = useMutation({
    mutationFn: () => {
      const info = { name, customerNo: no || null, sinceYear: year ? Number.parseInt(year, 10) : null, active };
      return customer
        ? api<CustomerAccountDetail>(`/customer-accounts/${customer.id}`, { method: 'PUT', json: info })
        : api<CustomerAccountDetail>('/customer-accounts', { method: 'POST', json: { ...info, assignment: { ...a, note: a.note || null } } });
    },
    onSuccess: (d) => {
      refresh();
      onDone(d.id);
    },
  });
  return (
    <div className="mb-3 rounded-md border border-primary/30 p-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Customer name" hint="As ERIC6 writes it (matched ignoring case and extra spaces)" className="sm:col-span-3">
          <Input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="NO#">
          <Input value={no} onChange={(e) => setNo(e.target.value)} />
        </Field>
        <Field label="Year">
          <Input value={year} onChange={(e) => setYear(e.target.value.replace(/\D/g, ''))} inputMode="numeric" />
        </Field>
        <label className="flex items-center gap-2 pt-5 text-[13px]">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Active
        </label>
      </div>
      {!customer && (
        <>
          <div className="mb-2 mt-3 text-[13px] font-medium">Assignment</div>
          <AssignmentFields a={a} set={(p) => setA((x) => ({ ...x, ...p }))} />
        </>
      )}
      {save.error && <Alert className="mt-2">{save.error.message}</Alert>}
      <div className="mt-2 flex gap-2">
        <Button size="sm" onClick={() => save.mutate()} disabled={save.isPending || !name.trim() || (!customer && (!a.channel || !a.structure))}>
          Save
        </Button>
        {customer && (
          <Button size="sm" variant="outline" onClick={() => onDone(customer.id)}>
            Cancel
          </Button>
        )}
      </div>
    </div>
  );
}
