# Sample files

**Made up, not real ERIC6 data** (except the `eric6-raw-report-*` excerpts). Regenerate with `pnpm samples`.

## `DEPOSIT COLLECTION FOR OCTOBER 2026 (SAMPLE).xlsx` / `.csv`

A raw ERIC6 deposit collection report in the exact `Page 1` format. Each row exercises one report rule
(docs/commission-rules.md, "Import: the deposit collection report"); `pnpm --filter @ocs/api smoke` checks it.

Expected **OCTOBER 2026** sheet (5 rows, newest OR/CR Date first):

| Invoice No. | Why it's there / what it shows |
|---|---|
| DC0000009003 | Item 000000002350 → 2350; 12X1.1L × 10 = 132.00; **flagged**: credit memo CM0000020001 |
| OPC000009007 | No packaging → Volume 0; Official 1,500 × 1.12 = 1,680; TP if ZETA HAULERS INC. is on the AGENT list |
| OPC000009002 | Part-paid in September, finished 10-12 → only the October payment; Official 45,248 |
| DC0000009001 | Repeated under two price lists → one row, the first (DRO PLATINUM DEALER) |
| DMY000009006 | 24X650ML × 19 = 296.40 (Finance's hand-entered volume) |

Left out: the CM row, the quantity-0 debit memo DM0000009005, DC0000009004 (finished in November → NOVEMBER 2026), and
DC0000008990 (SEPTEMBER 2026). Totals: Amount 100,866.00 · Volume 852.40 · Official 46,928.00.

## `pricelist-template.xlsx` / `.csv`

Follows the real ERIC6 "Price List Item" export layout: row 1 holds ERIC6's field IDs (PriceListId, ItemId…), row 2
the labels, data from row 3. The price lists are invented. Import it with **Price List Items → Import price list items**.

## `eric6-raw-report-*.csv`

Excerpts of a real `Page 1` export, kept from earlier work. They upload as-is.
