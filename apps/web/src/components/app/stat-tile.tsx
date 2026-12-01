import { CircleAlert, CircleCheck, Clock, type LucideIcon } from 'lucide-react';
import { Card } from '@/components/ui/primitives';
import { cn } from '@/lib/utils';

/** A state worth flagging on a tile. It always shows as an icon and a word, never as color alone. */
export interface TileStatus {
  tone: 'good' | 'warning' | 'critical';
  label: string;
}

const STATUS: Record<TileStatus['tone'], { icon: LucideIcon; className: string }> = {
  good: { icon: CircleCheck, className: 'bg-success/10 text-success' },
  warning: { icon: Clock, className: 'bg-warning/10 text-warning' },
  critical: { icon: CircleAlert, className: 'bg-destructive/10 text-destructive' },
};

/** A dashboard number: label and icon, the value with an optional status, and one line of context. */
export function StatTile({ label, value, sub, icon: Icon, status }: { label: string; value: React.ReactNode; sub?: React.ReactNode; icon?: LucideIcon; status?: TileStatus }) {
  const s = status && STATUS[status.tone];
  return (
    <Card className="flex h-full flex-col gap-3 p-4 shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13px] font-medium text-muted-foreground">{label}</span>
        {Icon && (
          <span className="grid size-8 place-items-center rounded-lg bg-brand/8 text-brand">
            <Icon className="size-4" />
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        {/* Proportional figures read better at this size than the app's default tabular ones. */}
        <span className="text-[26px] font-semibold leading-none tracking-tight normal-nums">{value}</span>
        {status && s && (
          <span className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium', s.className)}>
            <s.icon className="size-3" />
            {status.label}
          </span>
        )}
      </div>
      {sub && <div className="mt-auto text-xs text-muted-foreground">{sub}</div>}
    </Card>
  );
}
