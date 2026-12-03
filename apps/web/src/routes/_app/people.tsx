import { createFileRoute } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { Plus, Search, UserPlus } from 'lucide-react';
import { useState } from 'react';
import { PERSON_STATUSES, ROLE_CODES, ROLE_LABELS, type AgentCodeUse, type PersonStatus, type RoleCode } from '@ocs/shared';
import { useUnknownCodes } from '@/components/app/master-data-ui';
import { Button } from '@/components/ui/button';
import { DataTable, Pager } from '@/components/ui/data-table';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Alert, Badge, Card, CardContent, CardHeader, CardTitle, Field, Input, PageHeader, Select } from '@/components/ui/primitives';
import { api, type Paged } from '@/lib/api';
import { can } from '@/lib/auth';

export const Route = createFileRoute('/_app/people')({ component: PeoplePage });

interface Person {
  id: string;
  code: string;
  fullName: string;
  aliases: string[];
  role: RoleCode;
  status: PersonStatus;
  managerId: string | null;
  email: string | null;
  startDate: string | null;
  endDate: string | null;
}
type Draft = Pick<Person, 'code' | 'fullName' | 'role' | 'status'> & { aliases: string };

const PAGE = 100;
/** Roles a person in Finance's lists can have (not the system roles like Finance or Admin). */
const AGENT_ROLES: RoleCode[] = ['AS', 'SS', 'SM', 'RSR', 'RSRM', 'NSM', 'VP'];

function useRefresh() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ['people'] });
    void qc.invalidateQueries({ queryKey: ['people-all'] });
    void qc.invalidateQueries({ queryKey: ['agent-codes-unknown'] });
  };
}

function PeoplePage() {
  const canWrite = can('people:write');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<Person | Draft | null>(null);
  const list = useQuery({
    queryKey: ['people', q, page],
    queryFn: () => api<Paged<Person>>(`/people?page=${page}&pageSize=${PAGE}${q ? `&q=${encodeURIComponent(q)}` : ''}`),
    placeholderData: (p) => p,
  });
  const unknown = useUnknownCodes();

  const cols: ColumnDef<Person>[] = [
    { header: 'Code', accessorKey: 'code', cell: ({ getValue }) => <b>{getValue<string>()}</b> },
    { header: 'Name', accessorKey: 'fullName' },
    {
      header: 'Also written as',
      accessorKey: 'aliases',
      cell: ({ row }) => (
        <div className="flex flex-wrap gap-1">
          {row.original.aliases.map((a) => (
            <Badge key={a} tone="outline">
              {a}
            </Badge>
          ))}
        </div>
      ),
    },
    { header: 'Role', accessorKey: 'role', cell: ({ getValue }) => <span title={ROLE_LABELS[getValue<RoleCode>()]}>{getValue<string>()}</span> },
    { header: 'Status', accessorKey: 'status', cell: ({ getValue }) => <Badge tone={getValue<string>() === 'ACTIVE' ? 'success' : 'outline'}>{getValue<string>()}</Badge> },
  ];

  return (
    <>
      <PageHeader
        title="People"
        description="Everyone paid commission, by the code Finance uses in its lists (e.g. MIKE, LANZ E.). Other spellings of a code (RSR. MLA for RSR.MLA, a typo, ERIC6's Salesman name) go in “Also written as”, so they reach the same person."
        actions={
          canWrite && (
            <Button size="sm" onClick={() => setEditing({ code: '', fullName: '', role: 'AS', status: 'ACTIVE', aliases: '' })}>
              <Plus /> Add person
            </Button>
          )
        }
      />
      {!!unknown.data?.length && <UnknownCodes codes={unknown.data} canWrite={canWrite} onAdd={(code) => setEditing({ code, fullName: code, role: 'AS', status: 'ACTIVE', aliases: '' })} />}
      <div className="relative mb-2 w-72">
        <Search className="absolute left-2 top-2 size-3.5 text-muted-foreground" />
        <Input
          className="pl-7"
          placeholder="Code, name or alias"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
        />
      </div>
      <DataTable columns={cols} data={list.data?.items ?? []} loading={list.isLoading} empty="No people yet." onRowClick={canWrite ? (p) => setEditing(p) : undefined} />
      {list.data && <Pager page={page} pageSize={PAGE} total={list.data.total} onPage={setPage} />}
      {editing && <PersonDialog person={editing} onClose={() => setEditing(null)} />}
    </>
  );
}

/** Agent codes in Finance's lists that name nobody: add each as a person, or as an alias of someone. */
function UnknownCodes({ codes, canWrite, onAdd }: { codes: AgentCodeUse[]; canWrite: boolean; onAdd: (code: string) => void }) {
  const refresh = useRefresh();
  const all = useQuery({ queryKey: ['people-all'], queryFn: () => api<Paged<Person>>('/people?pageSize=500') });
  const [target, setTarget] = useState<Record<string, string>>({});
  const [showAll, setShowAll] = useState(false);
  const alias = useMutation({
    mutationFn: ({ code, personId }: { code: string; personId: string }) => {
      const p = all.data!.items.find((x) => x.id === personId)!;
      return api(`/people/${p.id}`, { method: 'PUT', json: { code: p.code, fullName: p.fullName, role: p.role, status: p.status, managerId: p.managerId, email: p.email, startDate: p.startDate, endDate: p.endDate, aliases: [...p.aliases, code] } });
    },
    onSuccess: refresh,
  });
  const shown = showAll ? codes : codes.slice(0, 15);
  return (
    <Card className="mb-3 border-amber-200">
      <CardHeader>
        <CardTitle>
          {codes.length} code{codes.length === 1 ? '' : 's'} in use that name nobody
        </CardTitle>
      </CardHeader>
      <CardContent>
        <p className="mb-2 text-xs text-muted-foreground">
          Used by customers (AS / SS / SM), TP agreements or special commissions, but no person has this code or alias. Optional: the commission worksheet pays under the code as written. Add the person to link a sign-in, or, if it's another spelling of someone already here (e.g. a typo), add it to them as an alias so their commission is totalled together.
        </p>
        {alias.error && <Alert className="mb-2">{alias.error.message}</Alert>}
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead className="text-left text-xs text-muted-foreground">
              <tr>
                <th className="py-1 pr-3 font-normal">Code</th>
                <th className="py-1 pr-3 font-normal">Used by</th>
                {canWrite && <th className="py-1 font-normal">Fix</th>}
              </tr>
            </thead>
            <tbody>
              {shown.map((u) => (
                <tr key={u.code} className="border-t border-border">
                  <td className="py-1 pr-3 font-medium">{u.code}</td>
                  <td className="py-1 pr-3 text-xs text-muted-foreground">
                    {[u.customers && `${u.customers} customer assignment${u.customers === 1 ? '' : 's'}`, u.tpf && `${u.tpf} TPF`, u.sc && `${u.sc} SC`].filter(Boolean).join(' · ')}
                  </td>
                  {canWrite && (
                    <td className="flex flex-wrap items-center gap-2 py-1">
                      <Button size="sm" variant="outline" className="h-7" onClick={() => onAdd(u.code)}>
                        <UserPlus /> New person
                      </Button>
                      <span className="text-xs text-muted-foreground">or alias of</span>
                      <Select className="h-7 w-56" value={target[u.code] ?? ''} onChange={(e) => setTarget({ ...target, [u.code]: e.target.value })}>
                        <option value="">Choose a person…</option>
                        {(all.data?.items ?? []).map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.code} · {p.fullName}
                          </option>
                        ))}
                      </Select>
                      <Button size="sm" className="h-7" disabled={!target[u.code] || alias.isPending} onClick={() => alias.mutate({ code: u.code, personId: target[u.code]! })}>
                        Add alias
                      </Button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {codes.length > 15 && (
          <button className="mt-2 text-xs text-primary hover:underline" onClick={() => setShowAll(!showAll)}>
            {showAll ? 'Show fewer' : `Show all ${codes.length}`}
          </button>
        )}
      </CardContent>
    </Card>
  );
}

function PersonDialog({ person, onClose }: { person: Person | Draft; onClose: () => void }) {
  const refresh = useRefresh();
  const existing = 'id' in person ? person : null;
  const [d, setD] = useState<Draft>({
    code: person.code,
    fullName: person.fullName,
    role: person.role,
    status: person.status,
    aliases: Array.isArray(person.aliases) ? person.aliases.join(', ') : person.aliases,
  });
  const set = (p: Partial<Draft>) => setD((x) => ({ ...x, ...p }));
  const save = useMutation({
    mutationFn: () => {
      const body = {
        code: d.code,
        fullName: d.fullName,
        role: d.role,
        status: d.status,
        aliases: d.aliases
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        ...(existing ? { managerId: existing.managerId, email: existing.email, startDate: existing.startDate, endDate: existing.endDate } : {}),
      };
      return existing ? api(`/people/${existing.id}`, { method: 'PUT', json: body }) : api('/people', { method: 'POST', json: body });
    },
    onSuccess: () => {
      refresh();
      onClose();
    },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={existing ? `Edit ${existing.code}` : 'Add person'} className="max-w-xl">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Code" hint="As Finance writes it in its lists">
            <Input value={d.code} onChange={(e) => set({ code: e.target.value })} />
          </Field>
          <Field label="Full name">
            <Input value={d.fullName} onChange={(e) => set({ fullName: e.target.value })} />
          </Field>
          <Field label="Also written as" hint="Other spellings, separated by commas" className="sm:col-span-2">
            <Input value={d.aliases} onChange={(e) => set({ aliases: e.target.value })} placeholder="e.g. RSR. MLA, RSR MANILA" />
          </Field>
          <Field label="Role" hint="Nominal: anyone can be AS on one customer and SS on another">
            <Select value={d.role} onChange={(e) => set({ role: e.target.value as RoleCode })}>
              {[...AGENT_ROLES, ...ROLE_CODES.filter((r) => !AGENT_ROLES.includes(r))].map((r) => (
                <option key={r} value={r}>
                  {r} · {ROLE_LABELS[r]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Status">
            <Select value={d.status} onChange={(e) => set({ status: e.target.value as PersonStatus })}>
              {PERSON_STATUSES.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </Select>
          </Field>
        </div>
        {save.error && <Alert className="mt-3">{save.error.message}</Alert>}
        <div className="mt-3 flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button size="sm" onClick={() => save.mutate()} disabled={save.isPending || !d.code.trim() || !d.fullName.trim()}>
            Save
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
