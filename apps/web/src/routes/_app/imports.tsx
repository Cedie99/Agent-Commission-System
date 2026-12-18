import { createFileRoute, Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { Download, FileSpreadsheet, FilterX, Pencil, Search, Trash2, Upload } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { D, formatDecimal, RAW_REPORT_HEADERS, REPORT_HEADERS, sum, type CreditMemoView, type ImportBatchView, type ImportRowError, type ReportRowView, type ReportView } from '@ocs/shared';
import { PackagingReferenceCard } from '@/components/app/packaging-reference';
import { Button } from '@/components/ui/button';
import { DataTable, Pager } from '@/components/ui/data-table';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Alert, Badge, Card, CardContent, CardHeader, CardTitle, Field, Input, PageHeader, Select, Textarea } from '@/components/ui/primitives';
import { api, download, type Paged } from '@/lib/api';
import { can } from '@/lib/auth';
import { cn, fmtDateTime } from '@/lib/utils';

export const Route = createFileRoute('/_app/imports')({ component: ImportsPage });

interface RawRow {
  rowNo: number;
  raw: Record<string, unknown>;
  errors: ImportRowError[];
}

const BUSY = ['UPLOADED', 'VALIDATING'];
const PAGE = 100;

const STATUS: Record<string, { label: string; tone: 'default' | 'primary' | 'success' | 'warning' | 'danger' | 'outline' }> = {
  UPLOADED: { label: 'Queued', tone: 'outline' },
  VALIDATING: { label: 'Reading…', tone: 'primary' },
  VALIDATED: { label: 'Ready', tone: 'success' },
  FAILED: { label: 'Failed', tone: 'danger' },
  COMMITTED: { label: 'Old format', tone: 'outline' },
  DISCARDED: { label: 'Discarded', tone: 'outline' },
};
/** Uploads from before the deposit collection report (no reportStats) have no report, whatever their status. */
const ImportStatus = ({ batch }: { batch: ImportBatchView }) => {
  const status = batch.status === 'VALIDATED' && !batch.reportStats ? 'COMMITTED' : batch.status;
  return <Badge tone={STATUS[status]?.tone ?? 'default'}>{STATUS[status]?.label ?? status}</Badge>;
};

function ImportsPage() {
  const qc = useQueryClient();
  const canWrite = can('imports:write');
  const fileRef = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [tab, setTab] = useState<'report' | 'cm' | 'raw'>('report');
  /** The month shown on the Report and Credit memos tabs ('' = the API picks one). */
  const [month, setMonth] = useState('');

  const history = useQuery({
    // Deposit collection uploads only; price lists have their own page (Price Lists).
    queryKey: ['imports', 'COLLECTIONS'],
    queryFn: () => api<ImportBatchView[]>('/imports?type=COLLECTIONS'),
    refetchInterval: (q) => (q.state.data?.some((b) => BUSY.includes(b.status)) ? 1000 : false),
  });
  const batch = useQuery({
    queryKey: ['import', selected],
    queryFn: () => api<ImportBatchView>(`/imports/${selected}`),
    enabled: !!selected,
    refetchInterval: (q) => (q.state.data && BUSY.includes(q.state.data.status) ? 1000 : false),
  });

  const upload = useMutation({
    mutationFn: async () => {
      const file = fileRef.current?.files?.[0];
      if (!file) throw new Error('Choose a file first');
      const fd = new FormData();
      fd.append('type', 'COLLECTIONS');
      fd.append('file', file);
      return api<ImportBatchView>('/imports', { method: 'POST', body: fd });
    },
    onSuccess: (b) => {
      setSelected(b.id);
      setTab('report');
      setMonth('');
      if (fileRef.current) fileRef.current.value = '';
      void qc.invalidateQueries({ queryKey: ['imports'] });
    },
  });
  const deleteBatch = useMutation({
    mutationFn: () => api(`/imports/${selected}`, { method: 'DELETE' }),
    onSuccess: () => {
      setSelected(null);
      void qc.invalidateQueries({ queryKey: ['imports'] });
    },
  });

  const b = batch.data;
  const ready = b && !BUSY.includes(b.status);
  const historyCols: ColumnDef<ImportBatchView>[] = [
    { header: 'Uploaded', accessorKey: 'createdAt', cell: ({ getValue }) => fmtDateTime(getValue<string>()) },
    { header: 'File', accessorKey: 'fileName' },
    { header: 'Status', accessorKey: 'status', cell: ({ row }) => <ImportStatus batch={row.original} /> },
    { header: 'Rows', accessorKey: 'rowCount', meta: { numeric: true } },
    { header: 'Errors', accessorKey: 'errorCount', meta: { numeric: true } },
    { header: 'By', accessorKey: 'uploadedBy' },
  ];

  return (
    <>
      <PageHeader
        title="Deposit collection report"
        description="Upload ERIC6's deposit collection report exactly as exported (the “Page 1” sheet). The system turns it into Finance's monthly sheet."
      />
      <div className="grid gap-3 lg:grid-cols-[340px_1fr]">
        <Card>
          <CardHeader>
            <CardTitle>Upload</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <Field label="ERIC6 deposit collection report (.xlsx / .xls / .csv)">
              <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" className="text-xs file:mr-2 file:rounded file:border file:border-input file:bg-card file:px-2 file:py-1" />
            </Field>
            {upload.error && <Alert>{upload.error.message}</Alert>}
            <Button onClick={() => upload.mutate()} disabled={!canWrite || upload.isPending}>
              <Upload /> {upload.isPending ? 'Uploading…' : 'Upload & generate report'}
            </Button>
            <div className="text-[11px] text-muted-foreground">
              <div className="mb-1">Expected columns (row 1):</div>
              <div className="flex flex-wrap gap-1">
                {RAW_REPORT_HEADERS.map((h) => (
                  <Badge key={h} tone="outline">
                    {h}
                  </Badge>
                ))}
              </div>
              <p className="mt-2">If the workbook has several sheets, the one named “Page 1” is read. A sample is in /samples.</p>
              <p className="mt-1">
                Importing ERIC6 prices? Use{' '}
                <Link to="/price-lists" className="text-primary underline">
                  Price Lists
                </Link>
                .
              </p>
            </div>
          </CardContent>
        </Card>
        <div className="min-w-0">
          <DataTable
            columns={historyCols}
            data={history.data ?? []}
            loading={history.isLoading}
            empty="No uploads yet."
            onRowClick={(r) => {
              setSelected(r.id);
              setTab('report');
              setMonth('');
            }}
            rowClassName={(r) => (r.id === selected ? 'bg-accent' : undefined)}
            maxHeight="300px"
          />
        </div>
      </div>

      <PackagingReferenceCard />

      {b && (
        <Card className="mt-3 min-w-0">
          <CardHeader className="flex-wrap gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <FileSpreadsheet className="size-4 shrink-0 text-primary" />
              <CardTitle className="truncate">{b.fileName}</CardTitle>
              <ImportStatus batch={b} />
            </div>
            <div className="flex items-center gap-2">
              {ready && b.errorCount > 0 && (
                <Button variant="outline" size="sm" onClick={() => void download(`/imports/${b.id}/error-report`, 'errors.xlsx')}>
                  <Download /> {b.errorCount} row error{b.errorCount === 1 ? '' : 's'}
                </Button>
              )}
              {canWrite && (
                <Button
                  variant="outline"
                  size="sm"
                  className="text-destructive"
                  onClick={() => confirm(`Delete this import (${b.fileName})? Its report, and any adjustments made to it, are removed permanently.`) && deleteBatch.mutate()}
                  disabled={deleteBatch.isPending}
                >
                  <Trash2 /> Delete
                </Button>
              )}
            </div>
          </CardHeader>
          <CardContent>
            {BUSY.includes(b.status) && <div className="py-10 text-center text-muted-foreground">Reading the file and building the report…</div>}
            {ready && b.errors.length > 0 && (
              <Alert tone={b.status === 'FAILED' ? 'danger' : 'warning'} className="mb-2">
                {b.errors.map((e, i) => (
                  <div key={i}>{e.message}</div>
                ))}
              </Alert>
            )}
            {deleteBatch.error && <Alert className="mb-2">{deleteBatch.error.message}</Alert>}
            {ready && b.status !== 'FAILED' && (
              <>
                <div className="mb-3 flex gap-1 border-b border-border">
                  {(
                    [
                      ['report', 'Report'],
                      ['cm', 'Credit memos'],
                      ['raw', `Uploaded rows (${b.rowCount.toLocaleString()})`],
                    ] as const
                  ).map(([k, label]) => (
                    <button key={k} onClick={() => setTab(k)} className={cn('-mb-px border-b-2 px-3 py-1.5 text-[13px]', tab === k ? 'border-primary font-medium text-primary' : 'border-transparent text-muted-foreground hover:text-foreground')}>
                      {label}
                    </button>
                  ))}
                </div>
                {tab !== 'raw' && !b.reportStats && <Alert tone="info">This upload was made with the old import format and has no report. Upload the ERIC6 file again to generate one.</Alert>}
                {tab === 'report' && b.reportStats && <ReportPanel batch={b} canWrite={canWrite} month={month} setMonth={setMonth} />}
                {tab === 'cm' && b.reportStats && <CreditMemoPanel batch={b} month={month} setMonth={setMonth} />}
                {tab === 'raw' && <RawPanel batchId={b.id} />}
              </>
            )}
          </CardContent>
        </Card>
      )}
    </>
  );
}

// ───────────── the generated sheet ─────────────

type Filter = 'all' | 'adjusted' | 'excluded';

/** 'YYYY-MM-DD' → 'mm-dd-yy', the sheet's date format. */
const sheetDate = (iso: string) => `${iso.slice(5, 7)}-${iso.slice(8, 10)}-${iso.slice(2, 4)}`;
/** Excel's accounting format: 1,234.50 · (1,234.50) · - for zero. */
function Acct({ value }: { value: string | null }) {
  if (value === null) return null;
  const s = formatDecimal(value, 2);
  if (/^-?0\.00$/.test(s)) return <span className="num block">-</span>;
  return <span className="num block">{s.startsWith('-') ? `(${s.slice(1)})` : s}</span>;
}

function ReportPanel({ batch, canWrite, month, setMonth }: { batch: ImportBatchView; canWrite: boolean; month: string; setMonth: (m: string) => void }) {
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<ReportRowView | null>(null);
  const [slicers, setSlicers] = useState<SlicerState>({});
  const [sel, setSel] = useState<{ ranges: Range[]; anchor: Cell | null; focus: Cell | null }>({ ranges: [], anchor: null, focus: null });
  const gridRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<'cell' | 'row' | 'col' | null>(null);
  /** Set by keyboard moves: only they bring the moving cell into view (a mouse selection never scrolls or changes page). */
  const keyNavRef = useRef(false);
  const [copied, setCopied] = useState(false);

  const report = useQuery({
    queryKey: ['import-report', batch.id, month],
    queryFn: () => api<ReportView>(`/imports/${batch.id}/report${month ? `?month=${month}` : ''}`),
  });
  const r = report.data;

  const { rows, options } = useMemo(() => {
    if (!r) return { rows: [] as ReportRowView[], options: {} as Record<SlicerKey, SlicerOption[]> };
    const needle = q.trim().toUpperCase();
    const base = r.rows.filter((x) => {
      if (filter === 'adjusted' && !(x.adjusted && !x.excluded)) return false;
      if (filter === 'excluded' && !x.excluded) return false;
      if (needle && ![x.invoiceNo, x.customerName, x.itemNumber, x.itemDescription, x.orNo, x.as, x.ss, x.sm].some((v) => v.toUpperCase().includes(needle))) return false;
      return true;
    });
    const passes = (x: ReportRowView, except?: SlicerKey) => SLICERS.every(({ key }) => key === except || !slicers[key]?.length || slicers[key]!.includes(x[key]));
    // Like Excel slicers: every value of the month is listed; values with no rows under the other filters are greyed and listed last.
    const options = Object.fromEntries(
      SLICERS.map(({ key }) => {
        const live = new Set(base.filter((x) => passes(x, key)).map((x) => x[key]));
        const all = [...new Set(r.rows.map((x) => x[key]))].map((value) => ({ value, available: live.has(value) }));
        all.sort((m, n) => Number(n.available) - Number(m.available) || m.value.trim().localeCompare(n.value.trim()));
        return [key, all];
      }),
    ) as Record<SlicerKey, SlicerOption[]>;
    return { rows: base.filter((x) => passes(x)), options };
  }, [r, filter, q, slicers]);
  const sliced = SLICERS.some(({ key }) => slicers[key]?.length);
  // AGENT / TYPE run down the sheet beside the data; they only line up with rows in the unfiltered view.
  const unfiltered = filter === 'all' && !q.trim() && !sliced;
  const lines = unfiltered && r ? Math.max(rows.length, r.agents.length) : rows.length;
  const pageRows = Array.from({ length: Math.max(0, Math.min(PAGE, lines - (page - 1) * PAGE)) }, (_, i) => (page - 1) * PAGE + i);

  // ───── Excel-like selection: cells, whole rows, whole columns; mouse, drag and keyboard. Read-only. ─────
  // Rows are indexes into the full filtered list (all pages), so a column / row selection covers every row.
  const agentsShown = useMemo(() => (unfiltered ? (r?.agents ?? []) : []), [unfiltered, r]);
  const lineCount = Math.max(rows.length, agentsShown.length);
  const lastRow = lineCount - 1;
  const lastCol = COLUMNS.length - 1;
  const clampCell = (c: Cell): Cell => ({ r: Math.max(0, Math.min(lastRow, c.r)), c: Math.max(0, Math.min(lastCol, c.c)) });

  useEffect(() => {
    setSel({ ranges: [], anchor: null, focus: null });
  }, [lineCount, month]);
  useEffect(() => {
    const up = () => (dragRef.current = null);
    window.addEventListener('mouseup', up);
    return () => window.removeEventListener('mouseup', up);
  }, []);
  // After a keyboard move, keep the moving cell on the current page and in view.
  useEffect(() => {
    if (!sel.focus || !keyNavRef.current) return;
    const want = Math.floor(sel.focus.r / PAGE) + 1;
    if (want !== page) {
      setPage(want);
      return;
    }
    keyNavRef.current = false;
    gridRef.current?.querySelector(`[data-cell="${sel.focus.r}-${sel.focus.c}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [sel.focus, page]);

  const selectFrom = (anchor: Cell, focus: Cell, mode: 'new' | 'extend' | 'add', kind: 'cell' | 'row' | 'col' = 'cell') => {
    const range: Range =
      kind === 'row'
        ? { r1: Math.min(anchor.r, focus.r), r2: Math.max(anchor.r, focus.r), c1: 0, c2: lastCol }
        : kind === 'col'
          ? { r1: 0, r2: lastRow, c1: Math.min(anchor.c, focus.c), c2: Math.max(anchor.c, focus.c) }
          : rect(anchor, focus);
    setSel((s) => ({
      anchor,
      focus,
      ranges: mode === 'new' ? [range] : mode === 'add' ? [...s.ranges, range] : [...s.ranges.slice(0, -1), range],
    }));
  };
  const down = (e: React.MouseEvent, at: Cell, kind: 'cell' | 'row' | 'col') => {
    if (e.button !== 0) return;
    e.preventDefault();
    gridRef.current?.focus({ preventScroll: true });
    dragRef.current = kind;
    const top = (page - 1) * PAGE;
    const start = kind === 'col' ? { r: top, c: at.c } : kind === 'row' ? { r: at.r, c: sel.anchor?.c ?? 0 } : at;
    if (e.shiftKey && sel.anchor) selectFrom(sel.anchor, at, 'extend', kind);
    else selectFrom(start, at, e.ctrlKey || e.metaKey ? 'add' : 'new', kind);
  };
  const enter = (e: React.MouseEvent, at: Cell) => {
    if (e.buttons !== 1 || !dragRef.current || !sel.anchor) return;
    selectFrom(sel.anchor, at, 'extend', dragRef.current);
  };
  const selectAll = () => lineCount > 0 && setSel({ anchor: { r: 0, c: 0 }, focus: { r: lastRow, c: lastCol }, ranges: [{ r1: 0, r2: lastRow, c1: 0, c2: lastCol }] });
  const clearSel = () => setSel({ ranges: [], anchor: null, focus: null });

  const isSel = (ri: number, ci: number) => sel.ranges.some((g) => ri >= g.r1 && ri <= g.r2 && ci >= g.c1 && ci <= g.c2);
  const rowTouched = (ri: number) => sel.ranges.some((g) => ri >= g.r1 && ri <= g.r2);
  const colTouched = (ci: number) => sel.ranges.some((g) => ci >= g.c1 && ci <= g.c2);
  const cellText = (ri: number, ci: number) => COLUMNS[ci]!.text(rows[ri], agentsShown[ri]);

  /** Every selected cell once, even where ranges overlap. */
  const selectedCells = useMemo(() => {
    const seen = new Set<number>();
    const out: Cell[] = [];
    for (const g of sel.ranges) {
      for (let ri = g.r1; ri <= g.r2; ri++) {
        for (let ci = g.c1; ci <= g.c2; ci++) {
          const k = ri * 64 + ci;
          if (!seen.has(k)) {
            seen.add(k);
            out.push({ r: ri, c: ci });
          }
        }
      }
    }
    return out;
  }, [sel.ranges]);
  const selStats = useMemo(() => {
    if (!selectedCells.length) return null;
    let count = 0;
    const nums = [];
    for (const { r: ri, c: ci } of selectedCells) {
      if (COLUMNS[ci]!.text(rows[ri], agentsShown[ri]) !== '') count++;
      const n = COLUMNS[ci]!.num?.(rows[ri]);
      if (n) nums.push(D(n));
    }
    const total = sum(nums);
    return { cells: selectedCells.length, count, numbers: nums.length, sum: total.toFixed(4), average: nums.length ? total.div(nums.length).toFixed(4) : '0' };
  }, [selectedCells, rows, agentsShown]);

  /** Ctrl+C: the selected rows × columns as tab-separated text (Excel pastes it into cells); whole columns bring their header. */
  const copySelection = () => {
    if (!sel.ranges.length) return;
    const rs = [...new Set(selectedCells.map((x) => x.r))].sort((m, n) => m - n);
    const cs = [...new Set(selectedCells.map((x) => x.c))].sort((m, n) => m - n);
    const whole = sel.ranges.every((g) => g.r1 === 0 && g.r2 === lastRow);
    const out = [...(whole ? [cs.map((ci) => COLUMNS[ci]!.header).join('\t')] : []), ...rs.map((ri) => cs.map((ci) => cellText(ri, ci)).join('\t'))];
    void navigator.clipboard.writeText(out.join('\n')).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  const onGridKey = (e: React.KeyboardEvent) => {
    if (lineCount === 0) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const k = e.key;
    if (ctrl && k.toLowerCase() === 'a') {
      e.preventDefault();
      return selectAll();
    }
    if (ctrl && k.toLowerCase() === 'c') {
      e.preventDefault();
      return copySelection();
    }
    if (k === 'Escape') return clearSel();
    const anchorRow = sel.anchor ? rows[sel.anchor.r] : undefined;
    if (k === 'F2' && canWrite && anchorRow) {
      e.preventDefault();
      return setEditing(anchorRow);
    }
    const moves: Record<string, [number, number]> = {
      ArrowUp: [-1, 0],
      ArrowDown: [1, 0],
      ArrowLeft: [0, -1],
      ArrowRight: [0, 1],
      Enter: [e.shiftKey ? -1 : 1, 0],
      Tab: [0, e.shiftKey ? -1 : 1],
      PageDown: [20, 0],
      PageUp: [-20, 0],
      Home: [0, -999],
    };
    const mv = moves[k];
    if (!mv) return;
    e.preventDefault();
    const from = (e.shiftKey && !['Enter', 'Tab'].includes(k) ? sel.focus : sel.anchor) ?? { r: 0, c: 0 };
    let to: Cell;
    if (ctrl && k === 'Home') to = { r: 0, c: 0 };
    else if (ctrl && k.startsWith('Arrow')) to = { r: mv[0] < 0 ? 0 : mv[0] > 0 ? lastRow : from.r, c: mv[1] < 0 ? 0 : mv[1] > 0 ? lastCol : from.c };
    else to = { r: from.r + mv[0], c: from.c + mv[1] };
    to = clampCell(to);
    keyNavRef.current = true;
    if (e.shiftKey && k.startsWith('Arrow') && sel.anchor) setSel({ anchor: sel.anchor, focus: to, ranges: [rect(sel.anchor, to)] });
    else setSel({ anchor: to, focus: to, ranges: [rect(to, to)] });
  };

  const address = (g: Range) => {
    const a = `${colLetter(g.c1)}${g.r1 + 2}`;
    const b = `${colLetter(g.c2)}${g.r2 + 2}`;
    return a === b ? a : `${a}:${b}`;
  };

  if (report.isLoading) return <div className="py-8 text-center text-muted-foreground">Loading report…</div>;
  if (report.error) return <Alert>{report.error.message}</Alert>;
  if (!r) return null;
  const stats = batch.reportStats;
  const t = r.totals;

  return (
    <>
      <div className="mb-2 flex flex-wrap items-end gap-3">
        <Field label="Month (OR/CR Date)" className="w-56">
          <Select
            value={r.month ?? ''}
            onChange={(e) => {
              setMonth(e.target.value);
              setPage(1);
            }}
          >
            {r.months.map((m) => (
              <option key={m.month} value={m.month}>
                {monthLabel(m)}
              </option>
            ))}
          </Select>
        </Field>
        <div className="flex gap-1 pb-0.5 text-xs">
          {(
            [
              ['all', `All ${r.rows.length.toLocaleString()}`],
              ['adjusted', `Adjusted ${t.adjustedRows}`],
              ['excluded', `Excluded ${t.excludedRows}`],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              className={cn('rounded border border-border px-2 py-1', filter === k && 'border-primary bg-accent text-primary')}
              onClick={() => {
                setFilter(k);
                setPage(1);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="relative w-64 pb-0.5">
          <Search className="absolute left-2 top-2 size-3.5 text-muted-foreground" />
          <Input
            placeholder="Invoice, customer, item, OR, salesman"
            className="pl-7"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
          />
        </div>
        <div className="ml-auto pb-0.5">
          <Button size="sm" onClick={() => void download(`/imports/${batch.id}/report.xlsx?month=${r.month}`, `${r.sheetName}.xlsx`)} disabled={!r.month}>
            <Download /> Export {r.sheetName}
          </Button>
        </div>
      </div>

      <div className="mb-2 flex gap-2 overflow-x-auto rounded-md border border-border bg-[#ffff00]/80 p-2">
        {SLICERS.map(({ key, label }) => (
          <Slicer
            key={key}
            label={label}
            wide={key === 'customerName'}
            options={options[key] ?? []}
            selected={slicers[key] ?? []}
            onChange={(sel) => {
              setSlicers({ ...slicers, [key]: sel });
              setPage(1);
            }}
          />
        ))}
      </div>
      {(sliced || !unfiltered) && (
        <div className="mb-1 flex items-center gap-2 text-xs">
          Showing <b>{rows.length.toLocaleString()}</b> of {r.rows.length.toLocaleString()} rows
          {sliced && (
            <button className="text-primary hover:underline" onClick={() => setSlicers({})}>
              Clear all slicers
            </button>
          )}
        </div>
      )}
      <div className="mb-2 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
        <span>
          <b className="text-foreground">{t.rows.toLocaleString()}</b> rows in the sheet
        </span>
        <span>
          Volume <b className="text-foreground">{formatDecimal(t.volume, 2)}</b>
        </span>
        <span>
          Amount <b className="text-foreground">{formatDecimal(t.amount, 2)}</b>
        </span>
        <span>
          Official <b className="text-foreground">{formatDecimal(t.official, 2)}</b>
        </span>
        {stats && (
          <span>
            From {batch.rowCount.toLocaleString()} uploaded rows, left out: {stats.creditMemoRows.toLocaleString()} credit-memo (CM) rows (see the Credit memos tab), {stats.zeroQuantityRows.toLocaleString()} zero-quantity rows,{' '}
            {stats.temporaryReceiptRows !== undefined && (
              <>
                {stats.temporaryReceiptRows.toLocaleString()} TR (temporary receipt) rows ({(stats.notYetCollectedLines ?? 0).toLocaleString()} lines with only a TR: not collected yet) and{' '}
              </>
            )}
            {stats.supersededRows.toLocaleString()} earlier payments / repeats of the same line.
          </span>
        )}
      </div>
      {r.agents.length === 0 && (
        <Alert tone="info" className="mb-2">
          The AGENT / TYPE list is empty, so TP is #N/A on every row.{' '}
          {can('settings:read') ? (
            <Link to="/settings" className="underline">
              Set it in Settings.
            </Link>
          ) : (
            'Ask Finance to set it in Settings.'
          )}
        </Alert>
      )}

      <div
        ref={gridRef}
        tabIndex={0}
        onKeyDown={onGridKey}
        className="select-none overflow-auto rounded-md border border-border bg-card outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
        style={{ maxHeight: 'calc(100vh - 220px)' }}
      >
        <table className="w-full border-collapse text-[12px]">
          <thead className="sticky top-0 z-20">
            <tr>
              <th
                rowSpan={2}
                onMouseDown={(e) => {
                  e.preventDefault();
                  gridRef.current?.focus({ preventScroll: true });
                  selectAll();
                }}
                title="Select all (Ctrl+A)"
                className="sticky left-0 z-30 w-12 cursor-pointer border border-border bg-muted hover:bg-accent"
              />
              {COLUMNS.map((c, ci) => (
                <th
                  key={c.header}
                  onMouseDown={(e) => down(e, { r: lastRow, c: ci }, 'col')}
                  onMouseEnter={(e) => enter(e, { r: lastRow, c: ci })}
                  className={cn(
                    'scroll-ml-12 cursor-pointer border border-border bg-muted px-1.5 py-0.5 text-center text-[11px] font-normal text-muted-foreground hover:bg-accent',
                    colTouched(ci) && 'bg-primary/15 font-semibold text-primary',
                  )}
                >
                  {colLetter(ci)}
                </th>
              ))}
            </tr>
            <tr>
              {COLUMNS.map((c, ci) => (
                <th
                  key={c.header}
                  onMouseDown={(e) => down(e, { r: lastRow, c: ci }, 'col')}
                  onMouseEnter={(e) => enter(e, { r: lastRow, c: ci })}
                  className="scroll-ml-12 cursor-pointer whitespace-nowrap border border-border bg-[#ffff00] px-1.5 py-1 text-left font-normal text-black"
                >
                  {c.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {pageRows.map((i) => {
              const x = rows[i];
              const a = agentsShown[i];
              return (
                <tr key={x?.id ?? `agent-${i}`} className={cn(x?.excluded && 'text-muted-foreground line-through opacity-60')}>
                  <td
                    onMouseDown={(e) => down(e, { r: i, c: lastCol }, 'row')}
                    onMouseEnter={(e) => enter(e, { r: i, c: lastCol })}
                    className={cn(
                      'sticky left-0 z-10 cursor-pointer whitespace-nowrap border border-border bg-muted px-1 text-right text-[11px] text-muted-foreground no-underline hover:bg-accent',
                      rowTouched(i) && 'bg-[#dbe4f0] font-semibold text-primary',
                    )}
                  >
                    <span className="inline-flex items-center gap-1">
                      {x?.adjusted && !x.excluded && <span className="size-1.5 rounded-full bg-primary" />}
                      {x?.excluded && <span className="size-1.5 rounded-full bg-muted-foreground" />}
                      {i + 2}
                    </span>
                  </td>
                  {COLUMNS.map((c, ci) => {
                    const on = isSel(i, ci);
                    const active = sel.anchor?.r === i && sel.anchor.c === ci;
                    return (
                      <Td
                        key={c.header}
                        pre={c.pre}
                        data-cell={`${i}-${ci}`}
                        onMouseDown={(e) => down(e, { r: i, c: ci }, 'cell')}
                        onMouseEnter={(e) => enter(e, { r: i, c: ci })}
                        className={cn(
                          'scroll-ml-12 scroll-mt-16',
                          c.muted?.(x) && 'text-muted-foreground',
                          on && 'bg-[#cfdcee]',
                          active && 'outline outline-2 -outline-offset-2 outline-primary',
                        )}
                      >
                        {c.render(x, a)}
                      </Td>
                    );
                  })}
                </tr>
              );
            })}
            {lines === 0 && (
              <tr>
                <td colSpan={REPORT_HEADERS.length + 1} className="px-2 py-6 text-center text-muted-foreground">
                  No rows.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="mt-1 flex min-h-7 flex-wrap items-center gap-x-5 gap-y-1 rounded-md border border-border bg-muted px-3 py-1 text-xs">
        {selStats ? (
          <>
            <span className="font-mono font-medium">{sel.ranges.length === 1 ? address(sel.ranges[0]!) : `${sel.ranges.length} ranges`}</span>
            {selStats.cells === 1 && sel.anchor && <span className="max-w-[420px] truncate text-muted-foreground">{cellText(sel.anchor.r, sel.anchor.c) || '(blank)'}</span>}
            {selStats.numbers > 0 && selStats.cells > 1 && (
              <span>
                Average: <b>{formatDecimal(selStats.average, 2)}</b>
              </span>
            )}
            {selStats.cells > 1 && (
              <span>
                Count: <b>{selStats.count.toLocaleString()}</b>
              </span>
            )}
            {selStats.numbers > 0 && selStats.cells > 1 && (
              <span>
                Sum: <b>{formatDecimal(selStats.sum, 2)}</b>
              </span>
            )}
            <span className="text-muted-foreground">{copied ? 'Copied — paste into Excel' : 'Ctrl+C copy · Esc clear'}</span>
            {canWrite && sel.anchor && rows[sel.anchor.r] && (
              <Button variant="outline" size="sm" className="ml-auto h-6" onClick={() => setEditing(rows[sel.anchor!.r]!)}>
                <Pencil /> Adjust row {sel.anchor.r + 2} · F2
              </Button>
            )}
          </>
        ) : (
          <span className="text-muted-foreground">
            Click a cell, a row number or a column letter to select · Shift / Ctrl+click or drag for more · arrow keys move, Shift+arrows extend, Ctrl+arrows jump to the edge · Ctrl+A all
          </span>
        )}
      </div>
      <Pager page={page} pageSize={PAGE} total={lines} onPage={setPage} />
      {editing && <AdjustDialog batchId={batch.id} month={month} row={editing} onClose={() => setEditing(null)} />}
    </>
  );
}

/** The slicers above Finance's sheet, in its order. */
const SLICERS = [
  { key: 'as', label: 'AS' },
  { key: 'ss', label: 'SS' },
  { key: 'sm', label: 'SM' },
  { key: 'tp', label: 'TP' },
  { key: 'customerName', label: 'Customer Name' },
] as const;
type SlicerKey = (typeof SLICERS)[number]['key'];
type SlicerState = Partial<Record<SlicerKey, string[]>>;
interface SlicerOption {
  value: string;
  available: boolean;
}

/** An Excel-style slicer: click picks one value, Ctrl/Cmd-click adds or removes more, the clear button shows everything. */
function Slicer({ label, options, selected, onChange, wide }: { label: string; options: SlicerOption[]; selected: string[]; onChange: (sel: string[]) => void; wide?: boolean }) {
  const [find, setFind] = useState('');
  const needle = find.trim().toUpperCase();
  const shown = needle ? options.filter((o) => o.value.toUpperCase().includes(needle)) : options;
  return (
    <div className={cn('flex min-w-[190px] flex-col rounded border border-border bg-card shadow-sm', wide ? 'flex-[1.8]' : 'flex-1')}>
      <div className="flex items-center gap-2 border-b border-border px-2 py-1.5">
        <span className="text-[12px] font-semibold">{label}</span>
        <span className="text-[11px] text-muted-foreground">{selected.length ? `${selected.length} of ${options.length}` : options.length}</span>
        <button className="ml-auto rounded p-0.5 hover:bg-accent disabled:opacity-30" disabled={!selected.length} onClick={() => onChange([])} title="Clear filter" aria-label={`Clear ${label} filter`}>
          <FilterX className="size-3.5" />
        </button>
      </div>
      {options.length > 8 && (
        <div className="border-b border-border p-1.5">
          <input value={find} onChange={(e) => setFind(e.target.value)} placeholder={`Find ${label}…`} className="h-6 w-full rounded border border-input bg-card px-2 text-[12px] outline-none focus:border-ring" />
        </div>
      )}
      <div className="flex h-44 flex-col gap-1 overflow-y-auto p-1.5">
        {shown.map((o) => {
          const on = selected.includes(o.value);
          return (
            <button
              key={o.value}
              title={o.value.trim() || '(blank)'}
              onClick={(e) => onChange(e.ctrlKey || e.metaKey ? (on ? selected.filter((v) => v !== o.value) : [...selected, o.value]) : on && selected.length === 1 ? [] : [o.value])}
              className={cn(
                'block w-full shrink-0 truncate rounded border px-2 py-1 text-left text-[12px] leading-4',
                on || !selected.length ? 'border-primary/30 bg-accent text-foreground' : 'border-border bg-card text-foreground',
                !o.available && 'border-dashed text-muted-foreground/60',
                on && 'border-primary bg-primary text-primary-foreground',
              )}
            >
              {o.value.trim() || '(blank)'}
            </button>
          );
        })}
        {shown.length === 0 && <div className="px-1 py-2 text-center text-[11px] text-muted-foreground">No match</div>}
      </div>
      <div className="border-t border-border px-2 py-1 text-[10px] text-muted-foreground">Ctrl+click to pick several</div>
    </div>
  );
}

const colLetter = (ci: number) => String.fromCharCode(65 + ci);
/** A cell in the report grid: r = index into the filtered rows (all pages), c = column index (A = 0). */
interface Cell {
  r: number;
  c: number;
}
interface Range {
  r1: number;
  r2: number;
  c1: number;
  c2: number;
}
const rect = (a: Cell, b: Cell): Range => ({ r1: Math.min(a.r, b.r), r2: Math.max(a.r, b.r), c1: Math.min(a.c, b.c), c2: Math.max(a.c, b.c) });
/** A number as the sheet shows it (accounting format), for copying and counting. */
const acctText = (v: string | null) => {
  if (v === null) return '';
  const t = formatDecimal(v, 2);
  return /^-?0\.00$/.test(t) ? '-' : t.startsWith('-') ? `(${t.slice(1)})` : t;
};
type Agent = ReportView['agents'][number];
interface ReportColumn {
  header: (typeof REPORT_HEADERS)[number];
  /** Display text, as the sheet shows it. */
  text: (x: ReportRowView | undefined, a: Agent | undefined) => string;
  /** Raw decimal for Sum / Average (number columns only). */
  num?: (x: ReportRowView | undefined) => string | null;
  render: (x: ReportRowView | undefined, a: Agent | undefined) => React.ReactNode;
  pre?: boolean;
  muted?: (x: ReportRowView | undefined) => boolean;
}
const textCol = (header: ReportColumn['header'], get: (x: ReportRowView) => string, pre?: boolean): ReportColumn => ({
  header,
  text: (x) => (x ? get(x) : ''),
  render: (x) => (x ? get(x) : null),
  pre,
});
const numCol = (header: ReportColumn['header'], get: (x: ReportRowView) => string | null): ReportColumn => ({
  header,
  text: (x) => (x ? acctText(get(x)) : ''),
  num: (x) => (x ? get(x) : null),
  render: (x) => (x ? <Acct value={get(x)} /> : null),
});
/** Columns A–S of Finance's sheet. */
const COLUMNS: ReportColumn[] = [
  textCol('Invoice Date', (x) => sheetDate(x.invoiceDate)),
  textCol('Invoice No.', (x) => x.invoiceNo),
  textCol('Customer Name', (x) => x.customerName),
  textCol('Item Number', (x) => x.itemNumber),
  textCol('Item Description', (x) => x.itemDescription),
  numCol('Quantity', (x) => x.quantity),
  textCol('Packaging', (x) => x.packaging),
  numCol('Volume', (x) => x.volume),
  numCol('Amount', (x) => x.amount),
  numCol('Official', (x) => x.official),
  textCol('OR/CR Date', (x) => sheetDate(x.orDate)),
  textCol('OR No.', (x) => x.orNo),
  textCol('AS', (x) => x.as, true),
  textCol('SS', (x) => x.ss, true),
  textCol('SM', (x) => x.sm, true),
  textCol('Price List', (x) => x.priceList),
  { ...textCol('TP', (x) => x.tp), muted: (x) => x?.tp === '#N/A' },
  { header: 'AGENT', text: (_x, a) => a?.name ?? '', render: (_x, a) => a?.name, pre: true },
  { header: 'TYPE', text: (_x, a) => a?.type ?? '', render: (_x, a) => a?.type },
];

function Td({ children, pre, className, ...rest }: React.TdHTMLAttributes<HTMLTableCellElement> & { pre?: boolean; 'data-cell'?: string }) {
  return (
    <td {...rest} className={cn('h-6 max-w-[420px] truncate whitespace-nowrap border border-border px-1.5', pre && 'whitespace-pre', className)}>
      {children}
    </td>
  );
}

const MONTHS = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];
const sheetNameOf = (ym: string) => `${MONTHS[Number.parseInt(ym.slice(5, 7), 10) - 1] ?? ''} ${ym.slice(0, 4)}`;
const monthLabel = (m: ReportView['months'][number]) => `${sheetNameOf(m.month)} — ${m.rows.toLocaleString()} rows · ${m.creditMemos.toLocaleString()} CM`;

function AdjustDialog({ batchId, month, row, onClose }: { batchId: string; month: string; row: ReportRowView; onClose: () => void }) {
  const qc = useQueryClient();
  const [quantity, setQuantity] = useState(row.quantity === row.originalQuantity ? '' : trim4(row.quantity));
  const [amount, setAmount] = useState(row.amount === row.originalAmount ? '' : trim4(row.amount));
  const [excluded, setExcluded] = useState(row.excluded);
  const [note, setNote] = useState(row.note ?? '');
  const save = useMutation({
    mutationFn: (body: object) => api<ReportRowView>(`/imports/${batchId}/report/lines/${row.id}`, { method: 'PATCH', json: body }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['import-report', batchId, month] });
      onClose();
    },
  });
  const clean = (s: string) => s.replace(/,/g, '').trim();
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={`${row.invoiceNo} · ${row.itemNumber}`} description={`${row.customerName} — ${row.itemDescription}`} className="max-w-xl">
        <div className="flex flex-col gap-3">
          <div className="text-xs text-muted-foreground">
            Paid by {row.orNo} on {sheetDate(row.orDate)} · uploaded row {row.sourceRowNo}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Quantity" hint={`As exported: ${formatDecimal(row.originalQuantity, 2)}. Blank = use that.`}>
              <Input value={quantity} onChange={(e) => setQuantity(e.target.value)} placeholder={trim4(row.originalQuantity)} inputMode="decimal" />
            </Field>
            <Field label="Amount" hint={`As exported: ${formatDecimal(row.originalAmount, 2)}. Blank = use that.`}>
              <Input value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={trim4(row.originalAmount)} inputMode="decimal" />
            </Field>
          </div>
          <label className="flex items-center gap-2 text-[13px]">
            <input type="checkbox" checked={excluded} onChange={(e) => setExcluded(e.target.checked)} /> Exclude this line from the sheet
          </label>
          <Field label="Note">
            <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why this line was changed" />
          </Field>
          {save.error && <Alert>{save.error.message}</Alert>}
          <div className="flex justify-between gap-2">
            <Button variant="outline" size="sm" disabled={save.isPending || !row.adjusted} onClick={() => save.mutate({ quantity: null, amount: null, excluded: false, note: null })}>
              Reset to exported values
            </Button>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={onClose}>
                Cancel
              </Button>
              <Button size="sm" disabled={save.isPending} onClick={() => save.mutate({ quantity: clean(quantity) || null, amount: clean(amount) || null, excluded, note: note.trim() || null })}>
                <Pencil /> Save
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

const trim4 = (s: string) => (s.includes('.') ? s.replace(/\.?0+$/, '') : s);

// ───────────── credit memos (CM): deductions, kept apart from the sheet ─────────────

const cmNum = (header: string, get: (c: CreditMemoView) => string): ColumnDef<CreditMemoView> => ({
  header,
  id: header,
  accessorFn: get,
  sortingFn: (a, b) => D(get(a.original)).comparedTo(D(get(b.original))),
  cell: ({ row }) => <Acct value={get(row.original)} />,
  meta: { numeric: true },
});
const CM_COLUMNS: ColumnDef<CreditMemoView>[] = [
  { header: 'CM Date', accessorKey: 'cmDate', cell: ({ row }) => sheetDate(row.original.cmDate) },
  { header: 'CM No.', accessorKey: 'cmNo' },
  { header: 'Invoice Date', accessorKey: 'invoiceDate', cell: ({ row }) => sheetDate(row.original.invoiceDate) },
  { header: 'Invoice No.', accessorKey: 'invoiceNo' },
  { header: 'Customer Name', accessorKey: 'customerName' },
  { header: 'Item Number', accessorKey: 'itemNumber' },
  { header: 'Item Description', accessorKey: 'itemDescription' },
  cmNum('Quantity', (c) => c.quantity),
  { header: 'Packaging', accessorKey: 'packaging' },
  cmNum('Volume', (c) => c.volume),
  cmNum('Amount', (c) => c.amount),
  { header: 'AS', accessorKey: 'as', cell: ({ getValue }) => <span className="whitespace-pre">{getValue<string>()}</span> },
  { header: 'SS', accessorKey: 'ss', cell: ({ getValue }) => <span className="whitespace-pre">{getValue<string>()}</span> },
  { header: 'SM', accessorKey: 'sm', cell: ({ getValue }) => <span className="whitespace-pre">{getValue<string>()}</span> },
  { header: 'Price List', accessorKey: 'priceList' },
];

/** The month's credit memos (by CM date), as exported. They are deductions and never part of the sheet. */
function CreditMemoPanel({ batch, month, setMonth }: { batch: ImportBatchView; month: string; setMonth: (m: string) => void }) {
  const [q, setQ] = useState('');
  const report = useQuery({
    queryKey: ['import-report', batch.id, month],
    queryFn: () => api<ReportView>(`/imports/${batch.id}/report${month ? `?month=${month}` : ''}`),
  });
  const r = report.data;
  const rows = useMemo(() => {
    const needle = q.trim().toUpperCase();
    const all = r?.creditMemos ?? [];
    return needle ? all.filter((c) => [c.cmNo, c.invoiceNo, c.customerName, c.itemNumber, c.itemDescription, c.as, c.ss, c.sm].some((v) => v.toUpperCase().includes(needle))) : all;
  }, [r, q]);
  if (report.isLoading) return <div className="py-10 text-center text-muted-foreground">Loading…</div>;
  if (report.error) return <Alert>{report.error.message}</Alert>;
  if (!r) return null;
  const shown = q.trim()
    ? { rows: rows.length, volume: sum(rows.map((c) => D(c.volume))).toFixed(4), amount: sum(rows.map((c) => D(c.amount))).toFixed(4) }
    : r.creditMemoTotals;
  return (
    <>
      <div className="mb-2 flex flex-wrap items-end gap-3">
        <Field label="Month (CM date)" className="w-64">
          <Select
            value={r.month ?? ''}
            onChange={(e) => setMonth(e.target.value)}
          >
            {r.months.map((m) => (
              <option key={m.month} value={m.month}>
                {monthLabel(m)}
              </option>
            ))}
          </Select>
        </Field>
        <div className="relative w-64 pb-0.5">
          <Search className="absolute left-2 top-2 size-3.5 text-muted-foreground" />
          <Input placeholder="CM, invoice, customer, item, salesman" className="pl-7" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      </div>
      <Alert tone="info" className="mb-2">
        Credit memos (OR No. starting with “CM”) are deductions, not payments, so they are kept here and are not part of the {r.sheetName} sheet or its export. Quantity and Amount are shown as ERIC6
        exports them.
      </Alert>
      <div className="mb-2 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
        <span>
          <b className="text-foreground">{shown.rows.toLocaleString()}</b> credit memo line{shown.rows === 1 ? '' : 's'}
          {q.trim() ? ` (of ${r.creditMemoTotals.rows.toLocaleString()})` : ''}
        </span>
        <span>
          Volume <b className="text-foreground">{formatDecimal(shown.volume, 2)}</b>
        </span>
        <span>
          Amount <b className="text-foreground">{formatDecimal(shown.amount, 2)}</b>
        </span>
      </div>
      <DataTable columns={CM_COLUMNS} data={rows} empty={`No credit memos in ${r.sheetName}.`} maxHeight="calc(100vh - 260px)" />
    </>
  );
}

// ───────────── raw rows (Page 1) ─────────────

function RawPanel({ batchId }: { batchId: string }) {
  const [filter, setFilter] = useState<'all' | 'errors'>('all');
  const [page, setPage] = useState(1);
  const rows = useQuery({
    queryKey: ['import-rows', batchId, filter, page],
    queryFn: () => api<Paged<RawRow>>(`/imports/${batchId}/rows?filter=${filter}&page=${page}&pageSize=200`),
  });
  const cols = useMemo<ColumnDef<RawRow>[]>(
    () => [
      { header: 'Row', accessorKey: 'rowNo', meta: { numeric: true } },
      ...RAW_REPORT_HEADERS.map<ColumnDef<RawRow>>((h) => ({ header: h, id: h, accessorFn: (r) => (r.raw[h] === null || r.raw[h] === undefined ? '' : String(r.raw[h])) })),
      {
        header: 'Problem',
        id: 'problem',
        cell: ({ row }) => <span className="text-destructive">{row.original.errors.map((e) => e.message).join('; ')}</span>,
      },
    ],
    [],
  );
  return (
    <>
      <div className="mb-2 flex gap-1 text-xs">
        {(['all', 'errors'] as const).map((f) => (
          <button
            key={f}
            className={cn('rounded border border-border px-2 py-0.5 capitalize', filter === f && 'border-primary bg-accent text-primary')}
            onClick={() => {
              setFilter(f);
              setPage(1);
            }}
          >
            {f}
          </button>
        ))}
      </div>
      <DataTable columns={cols} data={rows.data?.items ?? []} loading={rows.isLoading} maxHeight="calc(100vh - 260px)" rowClassName={(r) => (r.errors.length ? 'bg-red-50/50' : undefined)} />
      {rows.data && <Pager page={page} pageSize={rows.data.pageSize} total={rows.data.total} onPage={setPage} />}
    </>
  );
}
