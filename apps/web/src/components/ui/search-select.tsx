/**
 * A drop-down with a search box, for long lists (hundreds of options). Click it (or start typing on it), type to narrow
 * the list, then click an option or use the arrow keys and Enter. Esc closes it without changing anything.
 */
import { Check, ChevronDown, Search } from 'lucide-react';
import * as React from 'react';
import { cn } from '@/lib/utils';

export interface SearchOption {
  value: string;
  label: string;
  /** Shown on the right, e.g. a count. */
  note?: string;
  /** Shown under the label in small text. It is searched too. */
  detail?: string;
  /** A heading the option is listed under. Options of one section must be next to each other. */
  section?: string;
}

/** Every word typed must appear in the label or the detail, in any order and any case. */
export function matchesWords(o: SearchOption, query: string): boolean {
  const text = `${o.label} ${o.detail ?? ''}`.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => text.includes(w));
}

export function SearchSelect({
  value,
  onChange,
  options,
  allLabel,
  label,
  searchPlaceholder = 'Type to search…',
}: {
  value: string;
  onChange: (value: string) => void;
  options: SearchOption[];
  /** The first option, value '' (no filter). */
  allLabel: string;
  /** For screen readers. */
  label: string;
  searchPlaceholder?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState('');
  const [active, setActive] = React.useState(0);
  const box = React.useRef<HTMLDivElement>(null);
  const trigger = React.useRef<HTMLButtonElement>(null);
  const id = React.useId();

  const q = query.trim();
  const shown = React.useMemo(() => {
    const found = q ? options.filter((o) => matchesWords(o, q)) : options;
    return q ? found : [{ value: '', label: allLabel }, ...found];
  }, [options, q, allLabel]);
  const current = options.find((o) => o.value === value);

  const show = (typed = '') => {
    setQuery(typed);
    setActive(typed ? 0 : Math.max(0, options.findIndex((o) => o.value === value) + 1));
    setOpen(true);
  };
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) trigger.current?.focus();
  };
  const pick = (o: SearchOption) => {
    onChange(o.value);
    close(true);
  };

  // A click anywhere else closes it.
  React.useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [open]);

  // Keep the highlighted option in view while moving with the arrow keys.
  React.useEffect(() => {
    if (open) document.getElementById(`${id}-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [open, active, id]);

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.min(Math.max(a + (e.key === 'ArrowDown' ? 1 : -1), 0), Math.max(shown.length - 1, 0)));
    } else if (e.key === 'Enter') {
      // Picks the highlighted option; never submits the form around it.
      e.preventDefault();
      if (shown[active]) pick(shown[active]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === 'Tab') {
      setOpen(false);
    }
  };

  return (
    <div ref={box} className="relative">
      <button
        ref={trigger}
        type="button"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => (open ? close(false) : show())}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            show();
          } else if (e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) {
            // Typing on the closed box opens it and starts the search.
            e.preventDefault();
            show(e.key);
          }
        }}
        className="flex h-8 w-full items-center justify-between gap-1 rounded-md border border-input bg-card px-2 text-left text-[13px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="truncate">{current ? current.label : allLabel}</span>
        <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
      </button>
      {open && (
        <div className="absolute left-0 top-full z-30 mt-1 w-[max(100%,22rem)] max-w-[90vw] rounded-md border border-border bg-card shadow-lg">
          <div className="flex items-center gap-1.5 border-b border-border px-2">
            <Search className="size-3.5 shrink-0 text-muted-foreground" />
            <input
              autoFocus
              role="combobox"
              aria-label={`Search ${label.toLowerCase()}`}
              aria-expanded
              aria-controls={`${id}-list`}
              aria-activedescendant={shown[active] ? `${id}-${active}` : undefined}
              value={query}
              placeholder={searchPlaceholder}
              onChange={(e) => {
                setQuery(e.target.value);
                setActive(0);
              }}
              onKeyDown={onKey}
              className="h-8 w-full bg-transparent text-[13px] placeholder:text-muted-foreground focus:outline-none"
            />
          </div>
          <div className="px-2 pt-1 text-[11px] text-muted-foreground">
            {q ? `${shown.length} of ${options.length} found` : `${options.length} to choose from`}
          </div>
          <ul id={`${id}-list`} role="listbox" aria-label={label} className="max-h-72 overflow-auto py-1">
            {shown.map((o, i) => (
              <React.Fragment key={o.value || '(all)'}>
                {o.section && o.section !== shown[i - 1]?.section && (
                  <li
                    role="presentation"
                    className="sticky top-0 z-10 bg-muted px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"
                  >
                    {o.section}
                  </li>
                )}
                <li
                  id={`${id}-${i}`}
                  role="option"
                  aria-selected={o.value === value}
                  onMouseMove={() => setActive(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(o)}
                  className={cn(
                    'flex cursor-pointer items-start gap-1.5 px-2 py-1.5 text-[13px]',
                    i === active && 'bg-accent',
                    // Scrolled to below the sticky heading, not under it.
                    o.section && 'scroll-mt-8',
                  )}
                >
                  <Check className={cn('mt-0.5 size-3.5 shrink-0 text-primary', o.value !== value && 'invisible')} />
                  <span className="min-w-0 flex-1">
                    <span className={cn('block', o.value === value && 'font-medium')}>{o.label}</span>
                    {o.detail && <span className="line-clamp-2 text-[11px] text-muted-foreground">{o.detail}</span>}
                  </span>
                  {o.note && (
                    <span className="shrink-0 whitespace-nowrap pt-0.5 text-[11px] text-muted-foreground">
                      {o.note}
                    </span>
                  )}
                </li>
              </React.Fragment>
            ))}
            {shown.length === 0 && (
              <li className="px-2 py-3 text-center text-[12px] text-muted-foreground">Nothing matches “{q}”.</li>
            )}
          </ul>
        </div>
      )}
    </div>
  );
}
