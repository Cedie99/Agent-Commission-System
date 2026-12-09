/**
 * Groups of ERIC6 price lists, for filtering saved prices (Price Lists → Saved prices). ERIC6's export has no group
 * field, so groups are read from the names, and every price list is in exactly one group:
 *  1. Product lines: lists that start with the same word and come in several versions (Dealer, Distributor, SRP, "5%",
 *     "30D", "1KL AND ABOVE", "SEPT 2026"…), e.g. every PLATINUM list.
 *  2. Every other list, with its "DRO" copy: the same name without DRO, punctuation, "(PL)", "PRICELIST" and company
 *     endings (CORP, INC…). ERIC6 cuts long names short and abbreviates some DRO copies, so a DRO list that is the only
 *     one left with its first word, next to exactly one list without DRO, goes with it too.
 *  3. A list matching nothing is a group of its own.
 * Names are never listed here: they come from the saved prices, so a new list gets its group by being imported.
 */
import type { PriceListGroup } from '@ocs/shared';

/** What can come before the main name: "DRO", "COD", "COD/PREPAID", "TERMS", "10", "5%", "30D". */
const FRONT = /^(DRO|COD(?:\/PREP(?:AID)?)?|TERMS|CASH|\d+(?:\.\d+)?%?|\d+D)\s+/;
/** Words that only say which version of a list it is. */
const VERSION =
  /\b(?:DEALER|DISTRIBUTOR|DISTRI|SRP|CASH|TERMS|LAUNCH DAY|(?<!ON )AGING|BUNDLE|\d+(?:\.\d+)?K?L(?: AND ABOVE)?|(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*\.? \d{4})\b/g;
/** Company endings, which ERIC6 spells differently in a list and its DRO copy. */
const COMPANY = /\b(?:CORP(?:ORATION|ORAT)?|INC|CO|LTD|OPC)\b/g;
/** ERIC6 keeps up to 35 characters of a name: a DRO copy this long may have lost its end. */
const CUT_SHORT = 32;

const tidy = (s: string) => s.replace(/\s+/g, ' ').trim();
const isDro = (name: string) => /^DRO\s/i.test(name.trim());

function readName(name: string) {
  const upper = tidy(name.toUpperCase());
  let versioned = false;
  let rest = upper;
  for (let m = FRONT.exec(rest); m; m = FRONT.exec(rest)) {
    if (m[1] !== 'DRO') versioned = true;
    rest = rest.slice(m[0].length);
  }
  const word = /^[A-Z0-9'&-]+/.exec(rest)?.[0] ?? '';
  const main = tidy(
    rest
      .replace(VERSION, () => {
        versioned = true;
        return ' ';
      })
      .replace(/\bPRICELIST\b|\(PL\)|\(\s*\)/g, ' '),
  ).replace(/[\s.,]+$/, '');
  return {
    name,
    word,
    /** The name without the version words, e.g. "PLATINUM" for "6% DRO PLATINUM DEALER". */
    main: main || word,
    versioned,
    /** The same list and its "DRO" twin count as one. */
    withoutDro: tidy(upper.replace(/\bDRO\s/g, ' ')),
    inBrackets: [...upper.matchAll(/\(([A-Z0-9'&-]+)\)/g)].map((m) => m[1]!),
  };
}

/** A list's name with everything a DRO copy may spell differently taken out. */
function nameKey(name: string): string {
  const key = tidy(
    name
      .toUpperCase()
      .replace(/\bDRO\s/g, ' ')
      .replace(/\(PL\)|\bPRICELIST\b/g, ' ')
      .replace(/[.,]/g, ' ')
      .replace(COMPANY, ' ')
      .replace(/\s*&\s*/g, ' & '),
  );
  return key || tidy(name.toUpperCase()) || name;
}

/** Product lines (step 1), by the word their lists start with. */
function productLines(names: string[]): Map<string, PriceListGroup> {
  const byWord = new Map<string, ReturnType<typeof readName>[]>();
  const read = names.map(readName);
  for (const r of read) if (r.word) byWord.set(r.word, [...(byWord.get(r.word) ?? []), r]);

  const groups = new Map<string, PriceListGroup>();
  for (const [word, lists] of byWord) {
    if (!lists.some((l) => l.versioned) || new Set(lists.map((l) => l.withoutDro)).size < 2) continue;
    // Shown as the name most of its lists share; the longest when several are equally common.
    const uses = new Map<string, number>();
    for (const l of lists) uses.set(l.main, (uses.get(l.main) ?? 0) + 1);
    const label = [...uses].sort(([a, x], [b, y]) => y - x || b.length - a.length || a.localeCompare(b))[0]![0];
    groups.set(word, { key: word, label, productLine: true });
  }

  const result = new Map<string, PriceListGroup>();
  for (const r of read) {
    // "SOME SHOP (PLATINUM)" is a PLATINUM list too.
    const group = groups.get(r.word) ?? r.inBrackets.map((w) => groups.get(w)).find(Boolean);
    if (group) result.set(r.name, group);
  }
  return result;
}

/** Steps 2 and 3: each remaining list with its DRO copy, or on its own. */
function customerLists(names: string[]): Map<string, PriceListGroup> {
  const byKey = new Map<string, string[]>();
  for (const n of names) byKey.set(nameKey(n), [...(byKey.get(nameKey(n)) ?? []), n]);
  const merge = (from: string, into: string) => {
    byKey.set(into, [...byKey.get(into)!, ...byKey.get(from)!]);
    byKey.delete(from);
  };

  // A DRO copy whose name was cut short: its name is the start of exactly one other list's name.
  for (const key of [...byKey.keys()]) {
    const lists = byKey.get(key);
    if (lists?.length !== 1 || !isDro(lists[0]!) || lists[0]!.trim().length < CUT_SHORT) continue;
    const longer = [...byKey.keys()].filter((k) => k !== key && k.startsWith(key));
    if (longer.length === 1) merge(key, longer[0]!);
  }

  // An abbreviated DRO copy: the only two lists left with a first word, one with DRO and one without.
  const firstWord = (k: string) => k.split(' ')[0]!;
  const byWord = new Map<string, string[]>();
  for (const k of byKey.keys()) byWord.set(firstWord(k), [...(byWord.get(firstWord(k)) ?? []), k]);
  for (const keys of byWord.values()) {
    if (keys.length !== 2 || !keys.every((k) => byKey.get(k)!.length === 1)) continue;
    const dro = keys.filter((k) => isDro(byKey.get(k)![0]!));
    if (dro.length === 1) merge(dro[0]!, keys.find((k) => k !== dro[0])!);
  }

  const result = new Map<string, PriceListGroup>();
  for (const [key, lists] of byKey) {
    // Named after the list without DRO (the longest, as ERIC6 may have cut the others short).
    const plain = lists.filter((n) => !isDro(n)).sort((a, b) => b.length - a.length || a.localeCompare(b));
    const label = tidy(plain[0] ?? lists[0]!.trim().replace(/^DRO\s+/i, '')).replace(/[\s.,]+$/, '') || key;
    for (const n of lists) result.set(n, { key: `L:${key}`, label, productLine: false });
  }
  return result;
}

/** The group of each price list name. Every name gets one. */
export function priceListGroups(names: string[]): Map<string, PriceListGroup> {
  const result = productLines(names);
  for (const [n, g] of customerLists(names.filter((n) => !result.has(n)))) result.set(n, g);
  return result;
}
