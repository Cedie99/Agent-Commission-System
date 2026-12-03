/**
 * Groups of ERIC6 price lists, for filtering saved prices (Price Lists → Saved prices). ERIC6's export has no group
 * field, so a group is read from the names: lists that start with the same word and come in several versions (Dealer,
 * Distributor, SRP, "5%", "30D", "1KL AND ABOVE", "SEPT 2026"…). "DRO" in a name never makes it a different group.
 * Names are never listed here: they come from the saved prices, so a new product line gets its group by being imported.
 */
import type { PriceListGroup } from '@ocs/shared';

/** What can come before the main name: "DRO", "COD", "COD/PREPAID", "TERMS", "10", "5%", "30D". */
const FRONT = /^(DRO|COD(?:\/PREP(?:AID)?)?|TERMS|CASH|\d+(?:\.\d+)?%?|\d+D)\s+/;
/** Words that only say which version of a list it is. */
const VERSION =
  /\b(?:DEALER|DISTRIBUTOR|DISTRI|SRP|CASH|TERMS|LAUNCH DAY|(?<!ON )AGING|BUNDLE|\d+(?:\.\d+)?K?L(?: AND ABOVE)?|(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*\.? \d{4})\b/g;

const tidy = (s: string) => s.replace(/\s+/g, ' ').trim();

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

/** The group of each price list name. Names that are not in the result belong to no group. */
export function priceListGroups(names: string[]): Map<string, PriceListGroup> {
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
    groups.set(word, { key: word, label });
  }

  const result = new Map<string, PriceListGroup>();
  for (const r of read) {
    // "SOME SHOP (PLATINUM)" is a PLATINUM list too.
    const group = groups.get(r.word) ?? r.inBrackets.map((w) => groups.get(w)).find(Boolean);
    if (group) result.set(r.name, group);
  }
  return result;
}
