/** Small pieces shared by the commission setup pages (master data import, customers, people, pricelists, rules, TP & SC). */
import { useQuery } from '@tanstack/react-query';
import { agentCode, CHANNEL_LABELS, CHANNELS, COMMISSION_CODE_LABELS, SALES_STRUCTURES, salesStructureLabel, type AgentCodeUse, type CommissionCode, type SalesStructure } from '@ocs/shared';
import { Badge } from '@/components/ui/primitives';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';

export function Tabs<K extends string>({ tabs, value, onChange, className }: { tabs: readonly (readonly [K, React.ReactNode])[]; value: K; onChange: (k: K) => void; className?: string }) {
  return (
    <div className={cn('mb-3 flex flex-wrap gap-1 border-b border-border', className)}>
      {tabs.map(([k, label]) => (
        <button
          key={k}
          onClick={() => onChange(k)}
          className={cn('-mb-px border-b-2 px-3 py-1.5 text-[13px]', value === k ? 'border-primary font-medium text-primary' : 'border-transparent text-muted-foreground hover:text-foreground')}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/** Pill buttons for a list filter. */
export function Pills<K extends string>({ options, value, onChange }: { options: readonly (readonly [K, React.ReactNode])[]; value: K; onChange: (k: K) => void }) {
  return (
    <div className="flex flex-wrap gap-1 text-xs">
      {options.map(([k, label]) => (
        <button key={k} onClick={() => onChange(k)} className={cn('rounded border border-border px-2 py-1', value === k && 'border-primary bg-accent text-primary')}>
          {label}
        </button>
      ))}
    </div>
  );
}

/**
 * An agent code as Finance writes it; IH = in-house; a code that names nobody in People is marked. With `names`
 * (agent code → person, from the API), the person's name is shown under the code.
 */
export function AgentCode({ code, unknown, names }: { code: string; unknown?: boolean; names?: Record<string, string> }) {
  if (!code) return <span className="text-muted-foreground">—</span>;
  if (code === 'IH') return <span className="text-muted-foreground" title="In-house: nobody is paid">IH</span>;
  const label = (
    <span className={cn('whitespace-nowrap', unknown && 'text-warning underline decoration-dotted')} title={unknown ? 'Not in People (no person has this code or alias)' : undefined}>
      {code}
    </span>
  );
  if (!names) return label;
  const name = agentNameOf(names, code);
  if (name && agentCode(name) === agentCode(code)) return label; // the code already is the name
  return (
    <span className="inline-flex flex-col leading-tight">
      {label}
      <span className={cn('text-[11px] font-normal', name ? 'text-muted-foreground' : 'italic text-muted-foreground/70')} title={name ? undefined : 'No person in People has this code or alias'}>
        {name ?? 'not in People'}
      </span>
    </span>
  );
}

/** The person's name for an agent code (matched by code or alias, case ignored), or null. */
export const agentNameOf = (names: Record<string, string> | undefined, code: string | null | undefined): string | null =>
  (code && names?.[agentCode(code)]) || null;

/** "CODE · Name" when the code names a person (and isn't already their name), else the code. */
export const codeAndName = (names: Record<string, string> | undefined, code: string): string => {
  const n = agentNameOf(names, code);
  return n && agentCode(n) !== agentCode(code) ? `${code} · ${n}` : code;
};

/** Agent codes in use that match no person (refreshed by the pages that change them). */
export function useUnknownCodes() {
  return useQuery({ queryKey: ['agent-codes-unknown'], queryFn: () => api<AgentCodeUse[]>('/agent-codes/unknown') });
}

export const structureLabel = (s: SalesStructure | null | undefined) => (s ? salesStructureLabel(s) : null);

export function Missing({ children = 'missing' }: { children?: React.ReactNode }) {
  return <Badge tone="warning">{children}</Badge>;
}

export function ChannelOptions() {
  return (
    <>
      {CHANNELS.map((c) => (
        <option key={c} value={c}>
          {c} · {CHANNEL_LABELS[c]}
        </option>
      ))}
    </>
  );
}

export function StructureOptions({ codes }: { codes?: Record<SalesStructure, { code: CommissionCode }> }) {
  return (
    <>
      {SALES_STRUCTURES.map((s) => (
        <option key={s} value={s}>
          {salesStructureLabel(s)}
          {codes ? ` · ${COMMISSION_CODE_LABELS[codes[s].code]}` : ''}
        </option>
      ))}
    </>
  );
}

export const CHANGE_TONE = { NEW: 'success', UPDATED: 'primary', UNCHANGED: 'outline', DUPLICATE: 'default' } as const;
