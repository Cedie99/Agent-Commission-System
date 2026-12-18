/**
 * Fast bulk inserts for imports: one `INSERT … SELECT * FROM unnest(…)` per chunk, with one array parameter per column,
 * instead of Prisma's createMany (whose per-value parameters made saving a 129,000-row deposit report take ~30 s).
 *
 * Exactness: every value is sent as text and cast by PostgreSQL to the column's type (`::text[]::numeric[]`,
 * `::text[]::date[]`…), so decimals never pass through a JS number and dates never through a time zone. The row id is
 * generated here (Prisma's `@default(uuid())` is client-side); every other default (`false` flags, nulls) is the
 * database's, as with createMany. Table and column names come from code, never from a file.
 */
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';

export type BulkType = 'uuid' | 'int' | 'text' | 'date' | 'numeric' | 'jsonb' | 'bool' | 'timestamp';

/** A cell for bulkInsert: text as is, a date 'YYYY-MM-DD', a Decimal / number as its exact digits, JSON as a value. */
export type BulkValue = string | number | boolean | null | undefined | { toFixed(): string } | object;

export interface BulkColumn<T> {
  name: string;
  type: BulkType;
  value: (row: T) => BulkValue;
}

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The text PostgreSQL casts to the column type; null stays NULL. */
export function bulkText(type: BulkType, v: BulkValue): string | null {
  if (v === null || v === undefined) return null;
  if (type === 'jsonb') return JSON.stringify(v);
  if (type === 'numeric') {
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) throw new Error(`Not a number: ${v}`);
      return String(v);
    }
    if (typeof v === 'string') return v;
    if (typeof v === 'object' && 'toFixed' in v && typeof v.toFixed === 'function') return (v as { toFixed(): string }).toFixed(); // Decimal: all its digits
    throw new Error(`Not a decimal: ${String(v)}`);
  }
  if (type === 'int') {
    if (typeof v !== 'number' || !Number.isInteger(v)) throw new Error(`Not an integer: ${String(v)}`);
    return String(v);
  }
  if (type === 'bool') {
    if (typeof v !== 'boolean') throw new Error(`Not a boolean: ${String(v)}`);
    return v ? 'true' : 'false';
  }
  if (type === 'timestamp') {
    // Prisma's DateTime columns are timestamp(3) holding UTC: an ISO instant with Z is stored as that UTC wall time.
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(v)) throw new Error(`Not an ISO UTC time: ${String(v)}`);
    return v;
  }
  if (type === 'date') {
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error(`Not a YYYY-MM-DD date: ${String(v)}`);
    return v;
  }
  if (typeof v !== 'string') throw new Error(`Not text: ${String(v)}`);
  return v;
}

/** The statement for one chunk (exported for tests). */
export function bulkInsertSql<T>(table: string, columns: readonly BulkColumn<T>[], rows: readonly T[], ids: readonly string[]): Prisma.Sql {
  for (const n of [table, ...columns.map((c) => c.name)]) if (!IDENT.test(n)) throw new Error(`Bad identifier: ${n}`);
  const names = Prisma.raw(['id', ...columns.map((c) => c.name)].map((n) => `"${n}"`).join(', '));
  const arrays = [
    Prisma.sql`${[...ids]}::text[]::uuid[]`,
    ...columns.map((c) => Prisma.sql`${rows.map((r) => bulkText(c.type, c.value(r)))}::text[]::${Prisma.raw(c.type)}[]`),
  ];
  return Prisma.sql`INSERT INTO ${Prisma.raw(`"${table}"`)} (${names}) SELECT * FROM unnest(${Prisma.join(arrays)})`;
}

/** Inserts the rows in chunks; returns how many. Run it inside the import's transaction (pass the tx client). */
export async function bulkInsert<T>(
  db: Pick<Prisma.TransactionClient, '$executeRaw'>,
  table: string,
  columns: readonly BulkColumn<T>[],
  rows: readonly T[],
  chunk = 5000,
): Promise<number> {
  let n = 0;
  for (let i = 0; i < rows.length; i += chunk) {
    const part = rows.slice(i, i + chunk);
    n += await db.$executeRaw(bulkInsertSql(table, columns, part, part.map(() => randomUUID())));
  }
  return n;
}
