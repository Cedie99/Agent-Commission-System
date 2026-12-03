/** Saved ERIC6 prices (Price Lists → Saved prices): pure helpers for searching and for prices changed by hand. */

export const PRICE_EDIT_ACTION = 'erpPriceListItem.price';

const MAX_WORDS = 8;

/** The words of a search. A price must match every one of them. */
export function searchWords(q: string | undefined): string[] {
  return [...new Set((q ?? '').trim().split(/\s+/).filter(Boolean))].slice(0, MAX_WORDS);
}

/** An audit log entry written when a price is changed by hand. */
export interface PriceEditLog {
  entityId: string | null;
  at: Date;
  userId: string | null;
  before: { unitPrice: string } | null;
  after: { unitPrice: string } | null;
}

/**
 * The last hand edit of each price, from log entries in the order they were written. An edit counts only while
 * its price is still the saved one: an import that replaced the price afterwards ends it.
 */
export function currentEdits(logs: PriceEditLog[], saved: Map<string, string>) {
  const edits = new Map<string, { from: string; userId: string | null; at: Date }>();
  for (const l of logs) {
    if (!l.entityId || !l.before || !l.after) continue;
    edits.delete(l.entityId);
    if (saved.get(l.entityId) === l.after.unitPrice) edits.set(l.entityId, { from: l.before.unitPrice, userId: l.userId, at: l.at });
  }
  return edits;
}
