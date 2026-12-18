import { createFileRoute } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus } from 'lucide-react';
import { useState } from 'react';
import { FIELDS_BY_TYPE, type FileSignatures, type ImportType, type ReportAgent } from '@ocs/shared';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Alert, Badge, Card, CardContent, CardHeader, CardTitle, Field, Input, PageHeader, Textarea } from '@/components/ui/primitives';
import { api } from '@/lib/api';
import { can } from '@/lib/auth';

export const Route = createFileRoute('/_app/settings')({ component: SettingsPage });

// The commission engine settings (EngineSettingsCard) are hidden with the rest of commission for now.
function SettingsPage() {
  return (
    <>
      <PageHeader title="Settings" description="The names on downloaded commission files, reference data for the deposit collection report, and how ERIC6 price list files are read." />
      <div className="flex flex-col gap-3">
        <FileSignaturesCard />
        <AgentListCard />
        <PriceListMappingsCard />
      </div>
    </>
  );
}

/**
 * The names printed on the Prepared by and Approved by lines of the commission worksheet's downloaded files
 * (PUT /settings/file-signatures). Saved in the database, not in the code.
 */
function FileSignaturesCard() {
  const qc = useQueryClient();
  const saved = useQuery({ queryKey: ['file-signatures'], queryFn: () => api<FileSignatures>('/settings/file-signatures') });
  /** null: showing what's saved. */
  const [form, setForm] = useState<{ preparedBy: string; approvedBy: string } | null>(null);
  const values = form ?? { preparedBy: saved.data?.preparedBy ?? '', approvedBy: saved.data?.approvedBy ?? '' };
  const writable = can('commission:write');
  const save = useMutation({
    mutationFn: () => api<FileSignatures>('/settings/file-signatures', { method: 'PUT', json: values }),
    onSuccess: (data) => {
      qc.setQueryData(['file-signatures'], data);
      setForm(null);
    },
  });
  const changed = form !== null && (form.preparedBy.trim() !== (saved.data?.preparedBy ?? '') || form.approvedBy.trim() !== (saved.data?.approvedBy ?? ''));

  return (
    <Card className="max-w-3xl">
      <CardHeader>
        <CardTitle>Names on downloaded files</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p className="text-[13px] text-muted-foreground">
          Printed on the Prepared by and Approved by lines at the end of every Excel and PDF file from the Commission worksheet (the month, one agent code, and the
          Weekly (AS) files), with room above each name to sign. Prepared by left blank: the name of the account downloading the file. Approved by left blank: a
          blank line to write on.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Prepared by">
            <Input
              value={values.preparedBy}
              onChange={(e) => setForm({ ...values, preparedBy: e.target.value })}
              disabled={!writable || saved.isLoading}
              maxLength={120}
              placeholder="The downloading account’s name"
            />
          </Field>
          <Field label="Approved by">
            <Input
              value={values.approvedBy}
              onChange={(e) => setForm({ ...values, approvedBy: e.target.value })}
              disabled={!writable || saved.isLoading}
              maxLength={120}
              placeholder="A blank line to write on"
            />
          </Field>
        </div>
        {saved.error && <Alert>{saved.error.message}</Alert>}
        {save.error && <Alert>{save.error.message}</Alert>}
        {save.isSuccess && !form && <Alert tone="info">Saved. The next file anyone downloads uses these names.</Alert>}
        {writable && (
          <div className="flex justify-end gap-2">
            {form && (
              <Button variant="outline" onClick={() => setForm(null)}>
                Cancel
              </Button>
            )}
            <Button onClick={() => save.mutate()} disabled={!changed || save.isPending}>
              {save.isPending ? 'Saving…' : 'Save names'}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** Excel rows pasted as text: one per line, AGENT and TYPE separated by a tab. */
function parseAgents(text: string): { agents: ReportAgent[]; problems: string[] } {
  const agents: ReportAgent[] = [];
  const problems: string[] = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (!line.trim()) return;
    const cut = line.lastIndexOf('\t');
    if (cut < 0) {
      problems.push(`Line ${i + 1}: no TYPE (put AGENT and TYPE in two columns)`);
      return;
    }
    const name = line.slice(0, cut);
    const type = line.slice(cut + 1).trim();
    if (!name.trim() || !type) problems.push(`Line ${i + 1}: AGENT and TYPE are both required`);
    else if (!(i === 0 && name.trim().toUpperCase() === 'AGENT' && type.toUpperCase() === 'TYPE')) agents.push({ name, type });
  });
  return { agents, problems };
}

function AgentListCard() {
  const qc = useQueryClient();
  const canWrite = can('imports:write');
  const list = useQuery({ queryKey: ['report-agents'], queryFn: () => api<ReportAgent[]>('/settings/report-agents') });
  const [text, setText] = useState<string | null>(null);
  const parsed = text === null ? null : parseAgents(text);
  const save = useMutation({
    mutationFn: (agents: ReportAgent[]) => api<ReportAgent[]>('/settings/report-agents', { method: 'PUT', json: { agents } }),
    onSuccess: () => {
      setText(null);
      void qc.invalidateQueries({ queryKey: ['report-agents'] });
      void qc.invalidateQueries({ queryKey: ['import-report'] });
    },
  });
  const agents = list.data ?? [];

  return (
    <Card className="max-w-3xl">
      <CardHeader>
        <CardTitle>AGENT / TYPE list ({agents.length})</CardTitle>
        {canWrite && text === null && (
          <Button variant="outline" size="sm" onClick={() => setText(agents.map((a) => `${a.name}\t${a.type}`).join('\n'))}>
            <Pencil /> Edit
          </Button>
        )}
      </CardHeader>
      <CardContent>
        <p className="mb-2 text-xs text-muted-foreground">
          The list Finance keeps in columns AGENT and TYPE of the monthly sheet. The report's TP column looks each Customer Name up here (exact name, any case) and shows its TYPE, or #N/A. It's also
          printed down the AGENT / TYPE columns of every generated sheet, in this order.
        </p>
        {list.error && <Alert>{list.error.message}</Alert>}
        {text !== null ? (
          <div className="flex flex-col gap-2">
            <p className="text-xs">Copy the two columns from Excel (AGENT, TYPE) and paste them here, one per line. Saving replaces the whole list.</p>
            <Textarea rows={16} className="font-mono text-[12px]" value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} />
            {parsed && parsed.problems.length > 0 && (
              <Alert>
                {parsed.problems.slice(0, 8).map((p) => (
                  <div key={p}>{p}</div>
                ))}
                {parsed.problems.length > 8 && <div>…and {parsed.problems.length - 8} more</div>}
              </Alert>
            )}
            {save.error && <Alert>{save.error.message}</Alert>}
            <div className="flex items-center justify-end gap-2">
              <span className="mr-auto text-xs text-muted-foreground">{parsed?.agents.length ?? 0} entries</span>
              <Button variant="outline" size="sm" onClick={() => setText(null)}>
                Cancel
              </Button>
              <Button size="sm" disabled={!parsed || parsed.problems.length > 0 || save.isPending} onClick={() => parsed && save.mutate(parsed.agents)}>
                Save list
              </Button>
            </div>
          </div>
        ) : (
          <div className="max-h-[60vh] overflow-auto rounded-md border border-border">
            <table className="w-full border-collapse text-[12px]">
              <thead className="sticky top-0">
                <tr>
                  <th className="w-10 border border-border bg-muted px-1.5 py-1 text-right font-normal text-muted-foreground">#</th>
                  <th className="border border-border bg-[#ffff00] px-1.5 py-1 text-left font-normal text-black">AGENT</th>
                  <th className="border border-border bg-[#ffff00] px-1.5 py-1 text-left font-normal text-black">TYPE</th>
                </tr>
              </thead>
              <tbody>
                {agents.map((a, i) => (
                  <tr key={i}>
                    <td className="border border-border px-1.5 text-right text-muted-foreground">{i + 1}</td>
                    <td className="whitespace-pre border border-border px-1.5">{a.name}</td>
                    <td className="border border-border px-1.5">{a.type}</td>
                  </tr>
                ))}
                {agents.length === 0 && (
                  <tr>
                    <td colSpan={3} className="px-2 py-6 text-center text-muted-foreground">
                      Empty. {canWrite ? 'Click Edit and paste the list from the monthly sheet.' : ''}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

interface MappingConfig {
  sheet?: string | number;
  headerRow: number;
  columns: Record<string, string[]>;
  trueValues?: string[];
}
interface Mapping {
  id: string;
  importType: ImportType;
  name: string;
  isDefault: boolean;
  config: MappingConfig;
}

interface MappingForm {
  id: string | null;
  importType: ImportType;
  name: string;
  isDefault: boolean;
  headerRow: string;
  sheet: string;
  /** field → header names separated by "|" */
  aliases: Record<string, string>;
  base: MappingConfig | null;
}

/** Column mappings for the ERIC6 price list import (the deposit collection report has a fixed format, no mapping). */
function PriceListMappingsCard() {
  const qc = useQueryClient();
  const mappings = useQuery({ queryKey: ['mappings', 'all'], queryFn: () => api<Mapping[]>('/settings/import-mappings?type=PRICELIST') });
  const [mapping, setMapping] = useState<MappingForm | null>(null);

  const saveMapping = useMutation({
    mutationFn: (m: MappingForm) => {
      const columns = Object.fromEntries(
        Object.entries(m.aliases)
          .map(([field, text]) => [field, text.split('|').map((a) => a.trim()).filter(Boolean)] as const)
          .filter(([, list]) => list.length > 0),
      );
      const { sheet: _sheet, ...base } = m.base ?? { headerRow: 1, columns: {} };
      const sheet = m.sheet.trim();
      const config = { ...base, headerRow: Number.parseInt(m.headerRow, 10) || 1, columns, ...(sheet ? { sheet: /^\d+$/.test(sheet) ? Number.parseInt(sheet, 10) : sheet } : {}) };
      const json = { importType: m.importType, name: m.name, isDefault: m.isDefault, config };
      return m.id ? api(`/settings/import-mappings/${m.id}`, { method: 'PUT', json }) : api('/settings/import-mappings', { method: 'POST', json });
    },
    onSuccess: () => {
      setMapping(null);
      void qc.invalidateQueries({ queryKey: ['mappings'] });
    },
  });

  const openMapping = (m: Mapping | null, importType: ImportType) => {
    saveMapping.reset();
    const fields = FIELDS_BY_TYPE[importType];
    setMapping({
      id: m?.id ?? null,
      importType,
      name: m?.name ?? '',
      isDefault: m?.isDefault ?? false,
      headerRow: String(m?.config.headerRow ?? 1),
      sheet: m?.config.sheet === undefined ? '' : String(m.config.sheet),
      aliases: Object.fromEntries(fields.map((fd) => [fd.field, m ? (m.config.columns[fd.field] ?? []).join(' | ') : fd.required ? fd.label : ''])),
      base: m?.config ?? null,
    });
  };

  return (
    <>
      <Card className="max-w-3xl">
          <CardHeader>
            <CardTitle>Price list column mappings</CardTitle>
            {can('settings:read') && (
              <div className="flex gap-2">
                <Button variant="outline" size="sm" onClick={() => openMapping(null, 'PRICELIST')}>
                  <Plus /> Price list mapping
                </Button>
              </div>
            )}
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {mappings.data?.map((m) => (
              <div key={m.id}>
                <div className="mb-1 flex items-center gap-2">
                  <span className="font-medium">{m.importType}</span> · {m.name} {m.isDefault && <Badge tone="primary">default</Badge>}
                  <span className="text-[11px] text-muted-foreground">header row {m.config.headerRow}</span>
                  {can('settings:read') && (
                    <Button variant="outline" size="sm" className="ml-auto" onClick={() => openMapping(m, m.importType)}>
                      Edit
                    </Button>
                  )}
                </div>
                <table className="w-full text-[12px]">
                  <tbody>
                    {Object.entries(m.config.columns).map(([field, aliases]) => (
                      <tr key={field} className="border-t border-border">
                        <td className="w-40 px-2 py-0.5 font-mono">{field}</td>
                        <td className="px-2 py-0.5 text-muted-foreground">{aliases.join(' | ')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
            {mappings.data?.length === 0 && <p className="text-xs text-muted-foreground">No price list mapping yet.</p>}
          </CardContent>
        </Card>

      <Dialog open={!!mapping} onOpenChange={(o) => !o && setMapping(null)}>
        <DialogContent title={mapping ? (mapping.id ? `Edit ${mapping.name}` : `New ${mapping.importType.toLowerCase()} mapping`) : ''} description="Separate alternative ERIC6 header names with |." className="max-w-2xl">
          {mapping && (
            <div className="flex max-h-[70vh] flex-col gap-3 overflow-y-auto pr-1">
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Name" className="sm:col-span-3">
                  <Input value={mapping.name} onChange={(e) => setMapping({ ...mapping, name: e.target.value })} />
                </Field>
                <Field label="Header row">
                  <Input type="number" min={1} value={mapping.headerRow} onChange={(e) => setMapping({ ...mapping, headerRow: e.target.value })} />
                </Field>
                <Field label="Sheet" hint="Name or number; blank = first">
                  <Input value={mapping.sheet} onChange={(e) => setMapping({ ...mapping, sheet: e.target.value })} />
                </Field>
                <label className="flex items-end gap-2 pb-2 text-[13px]">
                  <input type="checkbox" checked={mapping.isDefault} onChange={(e) => setMapping({ ...mapping, isDefault: e.target.checked })} /> Default for {mapping.importType.toLowerCase()}
                </label>
              </div>
              <table className="w-full text-[12.5px]">
                <tbody>
                  {FIELDS_BY_TYPE[mapping.importType].map((fd) => (
                    <tr key={fd.field} className="border-t border-border align-top">
                      <td className="w-48 py-1.5 pr-2">
                        <div className="font-medium">
                          {fd.label}
                          {fd.required && <span className="text-destructive"> *</span>}
                        </div>
                        {fd.help && <div className="text-[11px] text-muted-foreground">{fd.help}</div>}
                      </td>
                      <td className="py-1.5">
                        <Input value={mapping.aliases[fd.field] ?? ''} onChange={(e) => setMapping({ ...mapping, aliases: { ...mapping.aliases, [fd.field]: e.target.value } })} placeholder={fd.required ? 'required' : 'optional'} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {saveMapping.error && <Alert>{saveMapping.error.message}</Alert>}
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => setMapping(null)}>
                  Cancel
                </Button>
                <Button onClick={() => saveMapping.mutate(mapping)} disabled={saveMapping.isPending}>
                  Save
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
