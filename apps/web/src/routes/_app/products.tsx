import { createFileRoute } from '@tanstack/react-router';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { Check, Plus, Upload } from 'lucide-react';
import { useState } from 'react';
import { formatDecimal, PRODUCT_CATEGORIES, type BulkUpdateProductLitersResult } from '@ocs/shared';
import { Button } from '@/components/ui/button';
import { DataTable, Pager } from '@/components/ui/data-table';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Alert, Field, Input, PageHeader, Select, Textarea } from '@/components/ui/primitives';
import { api, type Paged } from '@/lib/api';
import { can } from '@/lib/auth';

export const Route = createFileRoute('/_app/products')({ component: ProductsPage });

interface Product {
  id: string;
  eric6Code: string;
  name: string;
  litersPerUnit: string;
  category: string;
  active: boolean;
}
type Form = Omit<Product, 'id'>;
const EMPTY: Form = { eric6Code: '', name: '', litersPerUnit: '', category: 'LUBE', active: true };

function ProductsPage() {
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<{ id: string | null; form: Form } | null>(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const params = new URLSearchParams({ page: String(page), pageSize: '100', ...(q && { q }) });
  const list = useQuery({ queryKey: ['products', params.toString()], queryFn: () => api<Paged<Product>>(`/products?${params}`), placeholderData: keepPreviousData });

  const save = useMutation({
    mutationFn: () => api(editing!.id ? `/products/${editing!.id}` : '/products', { method: editing!.id ? 'PUT' : 'POST', json: { ...editing!.form, litersPerUnit: editing!.form.litersPerUnit.trim() } }),
    onSuccess: () => {
      setEditing(null);
      void qc.invalidateQueries({ queryKey: ['products'] });
    },
  });

  const bulkRows = bulkText
    .split('\n')
    .map((line) => line.split(/[,\t]/).map((c) => c.trim()))
    .filter((cols) => cols.some((c) => c))
    .map(([eric6Code, litersPerUnit]) => ({ eric6Code: eric6Code ?? '', litersPerUnit: litersPerUnit ?? '' }));

  const bulkUpdate = useMutation({
    mutationFn: () => api<BulkUpdateProductLitersResult>('/products/bulk-liters', { method: 'POST', json: { rows: bulkRows } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['products'] }),
  });

  const cols: ColumnDef<Product>[] = [
    { header: 'ERIC6 code', accessorKey: 'eric6Code', cell: ({ getValue }) => <span className="font-mono">{getValue<string>()}</span> },
    { header: 'Name', accessorKey: 'name' },
    { header: 'Liters per unit', accessorKey: 'litersPerUnit', cell: ({ getValue }) => <span className="num">{formatDecimal(getValue<string>(), 2)}</span>, meta: { numeric: true } },
    { header: 'Category', accessorKey: 'category' },
    { header: 'Active', accessorKey: 'active', cell: ({ getValue }) => (getValue<boolean>() ? <Check className="size-3.5 text-success" /> : <span className="text-muted-foreground">—</span>) },
  ];

  const f = editing?.form;
  const set = (patch: Partial<Form>) => setEditing((e) => e && { ...e, form: { ...e.form, ...patch } });

  return (
    <>
      <PageHeader
        title="Products"
        description="Product master from ERIC6. Liters per unit turns quantities into liters; list prices (SRP) are in Rates & Pricelists."
        actions={
          can('customers:write') && (
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => (bulkUpdate.reset(), setBulkText(''), setBulkOpen(true))}>
                <Upload /> Bulk update liters
              </Button>
              <Button onClick={() => (save.reset(), setEditing({ id: null, form: EMPTY }))}>
                <Plus /> New product
              </Button>
            </div>
          )
        }
      />
      <div className="mb-2 flex gap-2">
        <Input placeholder="Search code / name…" value={q} onChange={(e) => (setQ(e.target.value), setPage(1))} className="w-60" />
      </div>
      <DataTable
        columns={cols}
        data={list.data?.items ?? []}
        loading={list.isLoading}
        onRowClick={can('customers:write') ? (p) => (save.reset(), setEditing({ id: p.id, form: { eric6Code: p.eric6Code, name: p.name, litersPerUnit: formatDecimal(p.litersPerUnit, 4).replace(/,/g, ''), category: p.category, active: p.active } })) : undefined}
      />
      {list.data && <Pager page={page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} />}

      <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent title={editing?.id ? 'Edit product' : 'New product'}>
          {f && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="ERIC6 code">
                <Input value={f.eric6Code} onChange={(e) => set({ eric6Code: e.target.value })} />
              </Field>
              <Field label="Name">
                <Input value={f.name} onChange={(e) => set({ name: e.target.value })} />
              </Field>
              <Field label="Liters per unit" hint="e.g. 18 for an 18 L pail">
                <Input inputMode="decimal" value={f.litersPerUnit} onChange={(e) => set({ litersPerUnit: e.target.value })} />
              </Field>
              <Field label="Category">
                <Select value={f.category} onChange={(e) => set({ category: e.target.value })}>
                  {PRODUCT_CATEGORIES.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </Select>
              </Field>
              <label className="flex items-center gap-2 text-[13px] sm:col-span-2">
                <input type="checkbox" checked={f.active} onChange={(e) => set({ active: e.target.checked })} /> Active
              </label>
              {save.error && <Alert className="sm:col-span-2">{save.error.message}</Alert>}
              <div className="flex justify-end gap-2 sm:col-span-2">
                <Button variant="outline" onClick={() => setEditing(null)}>
                  Cancel
                </Button>
                <Button onClick={() => save.mutate()} disabled={save.isPending}>
                  Save
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={bulkOpen} onOpenChange={setBulkOpen}>
        <DialogContent title="Bulk update liters per unit">
          <div className="grid gap-3">
            <Field label="Paste rows" hint="One per line: ERIC6 code, liters per unit — comma or tab separated. Pasting two columns straight from Excel works.">
              <Textarea rows={10} className="font-mono" value={bulkText} onChange={(e) => setBulkText(e.target.value)} placeholder={'FP0621,1\nFC0264,200'} />
            </Field>
            <div className="text-[13px] text-muted-foreground">{bulkRows.length} row(s) parsed.</div>
            {bulkUpdate.error && <Alert>{bulkUpdate.error.message}</Alert>}
            {bulkUpdate.data && (
              <Alert tone={bulkUpdate.data.errors.length ? 'warning' : 'info'}>
                Updated {bulkUpdate.data.updatedCount}, unchanged {bulkUpdate.data.unchangedCount}
                {bulkUpdate.data.errors.length > 0 && (
                  <ul className="mt-1 list-disc pl-4">
                    {bulkUpdate.data.errors.map((e) => (
                      <li key={e.eric6Code}>
                        {e.eric6Code}: {e.message}
                      </li>
                    ))}
                  </ul>
                )}
              </Alert>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setBulkOpen(false)}>
                Close
              </Button>
              <Button onClick={() => bulkUpdate.mutate()} disabled={bulkUpdate.isPending || bulkRows.length === 0}>
                Apply
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
