/**
 * Reads the sheets the master data import needs from Finance's commission workbook in one streaming pass.
 * That workbook is ~46 MB, mostly its 1,048,576-row `Commission Computation` sheet, which is skipped (about
 * 12 s for the whole file). A sheet is kept when its name is one of MASTER_SHEETS, or, for a workbook whose
 * sheets are named differently, when one of its first 40 rows is a header the parsers recognise.
 */
import ExcelJS from 'exceljs';
import { Readable } from 'node:stream';
import { findHeader, MASTER_SHEETS, type SheetRows } from '@ocs/shared';
import { cellValue, decodeXmlEscapes } from '../imports/parse';

/** Headers that identify each sheet when its name doesn't (see the parsers in master-data.ts). */
const HEADERS: Record<string, readonly string[]> = {
  'Customer List': ['CUSTOMER', 'CHANNEL', 'SALES STRUCTURE'],
  Pricelist: ['PRODUCT CODE', 'PACKAGING'],
  'TPF Listing': ['TPF NO', 'TP TYPE'],
  'Special Comm Listing': ['SC CODE', 'SC AMOUNT'],
};
const WANTED = [...new Set(Object.values(MASTER_SHEETS))];
const norm = (s: string) => s.trim().toLowerCase();
/** A sheet kept only because its header matched is capped, so a stray huge sheet can't fill memory. */
const MAX_ROWS = 200_000;

/** Row values (1-based, sparse) → dense cells from column A. */
export const toCells = (values: unknown[]): unknown[] =>
  Array.from(values.slice(1), (v) => {
    const out = cellValue((v ?? null) as ExcelJS.CellValue);
    return typeof out === 'string' ? decodeXmlEscapes(out) : out;
  });

/** The file can't be streamed (its text table comes after the sheets): read it in memory instead. */
class NotStreamable extends Error {}

/** Which wanted sheet a sheet is, by name, or by its header if `byHeader` and the name didn't match. */
function identify(name: string, firstRows: SheetRows | null, taken: Set<string>): string | null {
  const byName = WANTED.find((w) => norm(w) === norm(name));
  if (byName) return byName;
  if (!firstRows) return null;
  return WANTED.find((w) => !taken.has(w) && findHeader(firstRows, HEADERS[w]!) !== null) ?? null;
}

/** Wanted sheet name → its rows ([row number, cells from column A]). Sheets not in the file are missing from the map. */
export async function readMasterSheets(buffer: Buffer): Promise<Map<string, SheetRows>> {
  try {
    return await stream(buffer);
  } catch (e) {
    // Files written by other tools (ExcelJS itself puts the sheet list after the sheets) can make the streaming
    // reader fail. Read those in memory, but only when that is safe: Finance's ~46 MB workbook would not fit.
    if (e instanceof NotStreamable || buffer.length <= IN_MEMORY_MAX_BYTES) return load(buffer);
    throw e;
  }
}

/** Largest file read in memory when it can't be streamed. */
const IN_MEMORY_MAX_BYTES = 15 * 1024 * 1024;

async function stream(buffer: Buffer): Promise<Map<string, SheetRows>> {
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from(buffer), {
    sharedStrings: 'cache',
    styles: 'cache', // tells dates from numbers
    hyperlinks: 'ignore',
    worksheets: 'emit',
    entries: 'ignore',
  });
  const found = new Map<string, SheetRows>();
  const byName = new Set<string>();
  const candidates: { name: string; rows: [number, unknown[]][] }[] = [];
  for await (const ws of reader) {
    const name = (ws as unknown as { name: string }).name;
    const wanted = identify(name, null, new Set());
    const rows: [number, unknown[]][] = [];
    let decided = !!wanted; // a sheet not wanted by name: decide after its first 40 rows
    let keep = !!wanted;
    for await (const row of ws) {
      if (!keep && decided) continue; // drain
      const values = row.values as unknown[];
      for (const v of values) if (v !== null && typeof v === 'object' && 'sharedString' in (v as object)) throw new NotStreamable('Shared strings were not read');
      rows.push([row.number, toCells(values)]);
      if (!decided && rows.length >= 40) {
        decided = true;
        keep = identify(name, rows, new Set()) !== null;
        if (!keep) rows.length = 0;
      }
      if (!wanted && rows.length > MAX_ROWS) {
        keep = false;
        rows.length = 0;
      }
    }
    if (wanted) {
      found.set(wanted, rows);
      byName.add(wanted);
    } else if (rows.length && (decided ? keep : identify(name, rows, new Set()) !== null)) candidates.push({ name, rows });
  }
  // Header matches only fill lists that no sheet named for them provided.
  for (const c of candidates) {
    const w = identify(c.name, c.rows, new Set([...found.keys()]));
    if (w && !found.has(w)) found.set(w, c.rows);
  }
  return found;
}

/** Whole workbook in memory, for files the streaming reader can't read. */
async function load(buffer: Buffer): Promise<Map<string, SheetRows>> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  const found = new Map<string, SheetRows>();
  const sheets = wb.worksheets.map((ws) => {
    const rows: [number, unknown[]][] = [];
    ws.eachRow({ includeEmpty: false }, (row, n) => rows.push([n, toCells(row.values as unknown[])]));
    return { name: ws.name, rows };
  });
  for (const s of sheets) {
    const w = identify(s.name, null, new Set());
    if (w) found.set(w, s.rows);
  }
  for (const s of sheets) {
    const w = identify(s.name, s.rows, new Set(found.keys()));
    if (w && !found.has(w)) found.set(w, s.rows);
  }
  return found;
}
