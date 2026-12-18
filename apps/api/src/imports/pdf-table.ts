/**
 * A report printed to PDF (ERIC6's Sales Register, CU010) read back as a table: a header row and data rows, as an
 * Excel export gives them, so the same row parser reads both.
 *
 * ERIC6's PDF has one text line per record. Each page repeats the title, the header line and a footer; invoice
 * subtotals are lines of their own (no Document No.), which the row parser skips like the .xls group rows.
 * A value goes to the header column it overlaps most (numbers are right-aligned and can start left of their header).
 *
 * Pure: the caller extracts the text (readPdfTable in parse.ts).
 */

/** One piece of text on a page: its left edge and baseline (PDF points, y up) and width. */
export interface PdfTextItem {
  str: string;
  x: number;
  y: number;
  width: number;
  /** Font size, when known: how close two words must be to be one header. */
  height?: number;
}

interface PdfColumn {
  name: string;
  x: number;
}

/** Items within this many points of a line's baseline are on that line (ERIC6 prints a header a point higher). */
const LINE_TOLERANCE = 2;

/** The page's text lines, top to bottom, each left to right. Blank items are dropped. */
export function pdfLines(items: readonly PdfTextItem[]): PdfTextItem[][] {
  const sorted = items.filter((i) => i.str.trim() !== '').sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: { y: number; items: PdfTextItem[] }[] = [];
  for (const it of sorted) {
    const last = lines[lines.length - 1];
    if (last && last.y - it.y <= LINE_TOLERANCE) last.items.push(it);
    else lines.push({ y: it.y, items: [it] });
  }
  return lines.map((l) => l.items.sort((a, b) => a.x - b.x));
}

/**
 * A header line's words joined into names: some PDF writers put each word apart ("Document", "No."). Words closer
 * than half the font size are one name; header columns are further apart than that.
 */
export function joinWords(line: readonly PdfTextItem[]): PdfTextItem[] {
  const out: PdfTextItem[] = [];
  for (const it of line) {
    const last = out[out.length - 1];
    const gap = last ? it.x - (last.x + last.width) : Number.POSITIVE_INFINITY;
    if (last && gap <= (it.height || 8) * 0.5) out[out.length - 1] = { ...last, str: `${last.str.trim()} ${it.str.trim()}`, width: it.x + it.width - last.x };
    else out.push({ ...it, str: it.str.trim() });
  }
  return out;
}

/** The column whose span [its x, the next column's x) the item overlaps most; before the first column, the first. */
function columnOf(it: PdfTextItem, cols: readonly PdfColumn[]): number {
  const left = it.x;
  const right = it.x + Math.max(it.width, 0.01);
  let best = -1;
  let bestOverlap = 0;
  for (let i = 0; i < cols.length; i++) {
    const start = cols[i]!.x;
    const end = cols[i + 1]?.x ?? Number.POSITIVE_INFINITY;
    const overlap = Math.min(right, end) - Math.max(left, start);
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      best = i;
    }
  }
  return best >= 0 ? best : 0;
}

export interface PdfTable {
  headers: string[];
  /** [row number, cells under `headers`]: row 1 is the header, data rows are numbered from 2 in file order. */
  rows: [number, (string | null)[]][];
  /** The PDF page each data row is on (1-based). */
  pageOfRow: Map<number, number>;
}

/**
 * Builds the table page by page (a year of CU010 is ~1,750 pages: pages are added as they are read, not kept).
 * `isHeader` says whether a line's texts are the header line; `keep`, which columns to keep (all by default: a table
 * of every column of a year of CU010 takes hundreds of MB). Lines with nothing in the kept columns are dropped. Lines before a page's header (the title) are dropped;
 * a page without a header line uses the previous page's columns.
 */
export class PdfTableBuilder {
  private headers: string[] | null = null;
  private columns: PdfColumn[] | null = null;
  private readonly rows: PdfTable['rows'] = [];
  private readonly pageOfRow = new Map<number, number>();
  private nextRow = 2;

  constructor(
    private readonly isHeader: (texts: readonly string[]) => boolean,
    private readonly keep: (name: string) => boolean = () => true,
  ) {}

  addPage(items: readonly PdfTextItem[], pageNo: number): void {
    const lines = pdfLines(items);
    const at = lines.findIndex((l) => this.isHeader(joinWords(l).map((i) => i.str)));
    if (at >= 0) {
      const cols = joinWords(lines[at]!).map((i) => ({ name: i.str, x: i.x }));
      this.columns = cols;
      this.headers ??= cols.map((c) => c.name).filter((n) => this.keep(n));
    }
    if (!this.columns || !this.headers) return; // no header yet: nothing to read the page by
    const headers = this.headers;
    // Each page column's index in the first page's headers (a header missing there is dropped).
    const target = this.columns.map((c) => headers.indexOf(c.name));
    for (const line of lines.slice(at >= 0 ? at + 1 : 0)) {
      const cells: (string | null)[] = headers.map(() => null);
      const endOf: number[] = headers.map(() => 0);
      for (const it of line) {
        const t = target[columnOf(it, this.columns)]!;
        if (t < 0) continue;
        const s = it.str.trim();
        // Pieces of one value that touch (a writer that splits "FC0101-O" at the hyphen) join without a space.
        const touching = it.x - endOf[t]! <= (it.height || 8) * 0.15;
        cells[t] = cells[t] === null ? s : touching ? cells[t] + s : `${cells[t]} ${s}`;
        endOf[t] = it.x + it.width;
      }
      if (cells.every((c) => c === null)) continue;
      const rowNo = this.nextRow++;
      this.rows.push([rowNo, cells]);
      this.pageOfRow.set(rowNo, pageNo);
    }
  }

  result(): PdfTable {
    return { headers: this.headers ?? [], rows: this.rows, pageOfRow: this.pageOfRow };
  }
}
