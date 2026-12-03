import { createFileRoute } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import {
  CHANNEL_LABELS,
  CHANNELS,
  COMMISSION_CODE_LABELS,
  COMMISSION_CODES,
  COMMISSION_TERM_LABELS,
  COMMISSION_TERMS,
  D,
  DISCOUNT_KEYS,
  isDecimalString,
  SALES_STRUCTURES,
  salesStructureLabel,
  type CommissionCode,
  type CommissionRules,
  type RuleVersionView,
} from '@ocs/shared';
import { Button } from '@/components/ui/button';
import { Alert, Badge, Card, CardContent, CardHeader, CardTitle, Field, Input, PageHeader, Select, Textarea } from '@/components/ui/primitives';
import { api } from '@/lib/api';
import { can } from '@/lib/auth';
import { cn, fmtDate, fmtDateTime, todayIso } from '@/lib/utils';

export const Route = createFileRoute('/_app/commission-rules')({ component: RulesPage });

/** Fractions are stored ("0.8"); the page shows and edits percentages ("80"). Decimal math, never JS numbers. */
const toPct = (f: string) => D(f).times(D('100')).toFixed();
const fromPct = (p: string) => (isDecimalString(p.trim()) ? D(p.trim()).div(D('100')).toFixed() : p);
const isToday = (v: RuleVersionView, all: RuleVersionView[]) => all.find((x) => x.effectiveFrom <= todayIso())?.id === v.id;

function RulesPage() {
  const canWrite = can('masterdata:write');
  const versions = useQuery({ queryKey: ['rule-versions'], queryFn: () => api<RuleVersionView[]>('/commission-rules') });
  const [chosen, setChosen] = useState<string | null>(null);
  const [draft, setDraft] = useState<CommissionRules | null>(null);
  const all = versions.data ?? [];
  const inForce = all.find((v) => v.effectiveFrom <= todayIso()) ?? all.at(-1);
  const shown = all.find((v) => v.id === chosen) ?? inForce;

  return (
    <>
      <PageHeader
        title="Commission rules"
        description="Finance's Commission Reference: volume and price commission rates, SASI, AMSI, the sales structures, approved discounts and the packaging table. A change is a new version from a date; an invoice uses the version in force on its date, and earlier versions never change."
        actions={
          canWrite &&
          shown &&
          !draft && (
            <Button size="sm" onClick={() => setDraft(structuredClone(shown.rules))}>
              <Copy /> New version from this one
            </Button>
          )
        }
      />
      {!all.length && !versions.isLoading && <Alert tone="info">No rules saved yet. Run the seed (pnpm db:seed) to add Finance's workbook values as the first version.</Alert>}
      <div className="mb-3 flex flex-wrap gap-2">
        {all.map((v) => (
          <button
            key={v.id}
            disabled={!!draft}
            onClick={() => setChosen(v.id)}
            className={cn('rounded-md border border-border px-3 py-1.5 text-left text-xs disabled:opacity-60', shown?.id === v.id && !draft && 'border-primary bg-accent')}
          >
            <div className="flex items-center gap-1.5 font-medium text-foreground">
              From {fmtDate(v.effectiveFrom)} {isToday(v, all) && <Badge tone="success">in force today</Badge>}
            </div>
            <div className="max-w-[260px] truncate text-muted-foreground">{v.note ?? '—'}</div>
          </button>
        ))}
      </div>
      {draft ? (
        <NewVersion draft={draft} setDraft={setDraft} onDone={() => setDraft(null)} />
      ) : (
        shown && (
          <>
            <p className="mb-3 text-xs text-muted-foreground">
              Saved {fmtDateTime(shown.createdAt)} by {shown.createdBy ?? 'unknown'}.
            </p>
            <RulesView rules={shown.rules} />
          </>
        )
      )}
    </>
  );
}

function NewVersion({ draft, setDraft, onDone }: { draft: CommissionRules; setDraft: (r: CommissionRules) => void; onDone: () => void }) {
  const qc = useQueryClient();
  const [effectiveFrom, setEffectiveFrom] = useState(todayIso());
  const [note, setNote] = useState('');
  const save = useMutation({
    mutationFn: () => api('/commission-rules', { method: 'POST', json: { effectiveFrom, note: note || null, rules: draft } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['rule-versions'] });
      void qc.invalidateQueries({ queryKey: ['rules-current'] });
      onDone();
    },
  });
  return (
    <>
      <Card className="mb-3 border-primary/40">
        <CardHeader>
          <CardTitle>New version</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid gap-3 sm:grid-cols-[200px_1fr]">
            <Field label="Applies from" hint="Invoices from this date use it">
              <Input type="date" value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} />
            </Field>
            <Field label="What changed and why">
              <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Memo 2026-11: SASI EU raised to ₱0.60/L" />
            </Field>
          </div>
          {save.error && <Alert className="mt-2">{save.error.message}</Alert>}
          <div className="mt-3 flex gap-2">
            <Button size="sm" onClick={() => save.mutate()} disabled={save.isPending}>
              Save version
            </Button>
            <Button size="sm" variant="outline" onClick={onDone}>
              Cancel
            </Button>
          </div>
        </CardContent>
      </Card>
      <RulesView rules={draft} edit={setDraft} />
    </>
  );
}

/** Read-only, or editable when `edit` is given (each change returns an updated copy). */
function RulesView({ rules, edit }: { rules: CommissionRules; edit?: (r: CommissionRules) => void }) {
  const up = (f: (r: CommissionRules) => void) => {
    const next = structuredClone(rules);
    f(next);
    edit!(next);
  };
  const cell = (value: string | null, onChange: (v: string | null) => void, opts: { pct?: boolean; blankable?: boolean } = {}) => {
    const shown = value === null ? '' : opts.pct && isDecimalString(value) ? toPct(value) : value;
    if (!edit) return value === null ? <span className="text-muted-foreground">—</span> : <span className="num">{opts.pct ? `${shown}%` : shown}</span>;
    return (
      <Input
        className="h-7 w-20 text-right"
        value={shown}
        placeholder={opts.blankable ? '—' : ''}
        onChange={(e) => {
          const t = e.target.value;
          onChange(t.trim() === '' && opts.blankable ? null : opts.pct ? fromPct(t) : t);
        }}
      />
    );
  };

  return (
    <div className="grid gap-3 xl:grid-cols-2">
      {(['standard', 'nonStandard'] as const).map((kind) => (
        <Card key={kind}>
          <CardHeader>
            <CardTitle>Volume commission, {kind === 'standard' ? 'Standard' : 'Non-Standard'} (₱ per liter)</CardTitle>
          </CardHeader>
          <CardContent>
            {kind === 'standard' && <p className="mb-2 text-xs text-muted-foreground">Blank cells are blank in Finance's table: RM is always Non-Standard, and beyond 120 days a line is Non-Standard by term.</p>}
            <RateGrid rows={COMMISSION_TERMS.map((t) => [t, COMMISSION_TERM_LABELS[t]] as const)} cols={CHANNELS.map((c) => [c, c] as const)}>
              {(t, c) => cell(rules.volume[kind][c][t], (v) => up((r) => void (r.volume[kind][c][t] = kind === 'standard' ? v : (v ?? ''))), { blankable: kind === 'standard' })}
            </RateGrid>
          </CardContent>
        </Card>
      ))}
      <Card>
        <CardHeader>
          <CardTitle>Price commission (share of the price excess)</CardTitle>
        </CardHeader>
        <CardContent>
          <RateGrid rows={[['rate', 'Rate']] as const} cols={COMMISSION_TERMS.map((t) => [t, COMMISSION_TERM_LABELS[t]] as const)}>
            {(_r, t) => cell(rules.priceRate[t], (v) => up((r) => void (r.priceRate[t] = v ?? '')), { pct: true })}
          </RateGrid>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>SASI (₱ per liter) and AMSI (share of the commission base)</CardTitle>
        </CardHeader>
        <CardContent>
          <RateGrid rows={[['sasi', 'SASI']] as const} cols={CHANNELS.map((c) => [c, c] as const)}>
            {(_r, c) => cell(rules.sasiPerLiter[c], (v) => up((r) => void (r.sasiPerLiter[c] = v ?? '')))}
          </RateGrid>
          <div className="mt-3 flex flex-wrap gap-6 text-[13px]">
            <span className="flex items-center gap-2">AMSI to the SS {cell(rules.amsi.ss, (v) => up((r) => void (r.amsi.ss = v ?? '')), { pct: true })}</span>
            <span className="flex items-center gap-2">AMSI to the SM {cell(rules.amsi.sm, (v) => up((r) => void (r.amsi.sm = v ?? '')), { pct: true })}</span>
          </div>
          <p className="mt-2 text-xs text-muted-foreground">{CHANNELS.map((c) => `${c} = ${CHANNEL_LABELS[c]}`).join(' · ')}</p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Sales structures</CardTitle>
        </CardHeader>
        <CardContent>
          <table className="w-full text-[13px]">
            <tbody>
              {SALES_STRUCTURES.map((s) => (
                <tr key={s} className="border-t border-border first:border-t-0">
                  <td className="py-1 pr-3 font-medium">{salesStructureLabel(s)}</td>
                  <td className="py-1 pr-3">
                    {edit ? (
                      <Select className="h-7" value={rules.structures[s].code} onChange={(e) => up((r) => void (r.structures[s].code = e.target.value as CommissionCode))}>
                        {COMMISSION_CODES.map((c) => (
                          <option key={c} value={c}>
                            {COMMISSION_CODE_LABELS[c]}
                          </option>
                        ))}
                      </Select>
                    ) : (
                      <Badge tone="primary">{COMMISSION_CODE_LABELS[rules.structures[s].code]}</Badge>
                    )}
                  </td>
                  <td className="py-1 text-xs text-muted-foreground">{rules.structures[s].description}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Approved discounts (share of the channel SRP × liters)</CardTitle>
        </CardHeader>
        <CardContent>
          <table className="text-[13px]">
            <tbody>
              {DISCOUNT_KEYS.map((k) => (
                <tr key={k}>
                  <td className="py-1 pr-4">{rules.discounts[k].label}</td>
                  <td className="py-1">{cell(rules.discounts[k].percent, (v) => up((r) => void (r.discounts[k].percent = v ?? '')), { pct: true })}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-xs text-muted-foreground">A line is Standard when its amount is at least the channel SRP × liters, less the discounts ticked for it.</p>
        </CardContent>
      </Card>
      <Card className="xl:col-span-2">
        <CardHeader>
          <CardTitle>Packaging (liters per package)</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid gap-x-6 gap-y-1 sm:grid-cols-2 lg:grid-cols-4">
            {rules.packaging.map((p, i) => (
              <div key={i} className="flex items-center gap-2 text-[13px]">
                {edit ? (
                  <>
                    <Input className="h-7" value={p.name} onChange={(e) => up((r) => void (r.packaging[i]!.name = e.target.value))} />
                    {cell(p.liters, (v) => up((r) => void (r.packaging[i]!.liters = v ?? '')))}
                    <button className="rounded p-1 hover:bg-accent" title="Remove" onClick={() => up((r) => void r.packaging.splice(i, 1))}>
                      <Trash2 className="size-3.5" />
                    </button>
                  </>
                ) : (
                  <>
                    <span className="flex-1">{p.name}</span>
                    <span className="num">{p.liters}</span>
                  </>
                )}
              </div>
            ))}
          </div>
          {edit && (
            <Button size="sm" variant="outline" className="mt-2" onClick={() => up((r) => void r.packaging.push({ name: '', liters: '' }))}>
              <Plus /> Add packaging
            </Button>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function RateGrid<R extends string, C extends string>({ rows, cols, children }: { rows: readonly (readonly [R, string])[]; cols: readonly (readonly [C, string])[]; children: (r: R, c: C) => React.ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="text-[13px]">
        <thead>
          <tr>
            <th />
            {cols.map(([c, label]) => (
              <th key={c} className="px-2 pb-1 text-right text-xs font-normal text-muted-foreground">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(([r, label]) => (
            <tr key={r}>
              <td className="py-0.5 pr-3 text-xs text-muted-foreground">{label}</td>
              {cols.map(([c]) => (
                <td key={c} className="px-2 py-0.5 text-right">
                  {children(r, c)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
