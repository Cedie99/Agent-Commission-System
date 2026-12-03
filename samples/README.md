# Sample files

**Made up, not real ERIC6 data** (except the `eric6-raw-report-*` excerpts). Regenerate with `pnpm samples`.

## `DEPOSIT COLLECTION FOR OCTOBER 2026 (SAMPLE).xlsx` / `.csv`

A raw ERIC6 deposit collection report in the exact `Page 1` format. Each row exercises one report rule
(docs/commission-rules.md, "Import: the deposit collection report"); `pnpm --filter @ocs/api smoke` checks it.

Expected **OCTOBER 2026** sheet (5 rows, newest OR/CR Date first):

| Invoice No. | Why it's there / what it shows |
|---|---|
| DC0000009003 | Item 000000002350 → 2350; 12X1.1L × 10 = 132.00. Its credit memo CM0000020001 is on the **Credit memos** tab (October), not in the sheet |
| OPC000009007 | No packaging → Volume 0; Official 1,500 × 1.12 = 1,680; TP if ZETA HAULERS INC. is on the AGENT list |
| OPC000009002 | Part-paid in September, finished 10-12 → only the October payment; Official 45,248 |
| DC0000009001 | Repeated under two price lists → one row, the first (DRO PLATINUM DEALER) |
| DMY000009006 | 24X650ML × 19 = 296.40 (Finance's hand-entered volume) |

Left out: the CM row, the quantity-0 debit memo DM0000009005, DC0000009004 (finished in November → NOVEMBER 2026), and
DC0000008990 (SEPTEMBER 2026). Totals: Amount 100,866.00 · Volume 852.40 · Official 46,928.00.

## `* - PAGE 1 (FULL COPY).xlsx` (local only, never committed)

**Real ERIC6 data**: just the `Page 1` sheet of Finance's monthly deposit collection file, values and dates as
exported, for testing the whole flow locally. `.gitignore` keeps `samples/*FULL COPY*.xlsx` out of git (they hold
customer names, amounts and staff codes). Upload one on **Every month → Deposit report**.

- `06. DEPOSIT COLLECTION FOR JUNE 2026 - PAGE 1 (FULL COPY).xlsx`
- `10. DEPOSIT COLLECTION FOR OCT 2026 - PAGE 1 (FULL COPY).xlsx`: 128,933 rows → 62,639 report lines (11,644 CM
  rows, 45 quantity-0 rows, 54,605 earlier payments of a line); October 2026 has 2,494 lines (November 1,126).

## `pricelist-template.xlsx` / `.csv`

Follows the real ERIC6 "Price List Item" export layout: row 1 holds ERIC6's field IDs (PriceListId, ItemId…), row 2
the labels, data from row 3. The price lists are invented. Import it with **Price List Items → Import price list items**.

## `eric6-raw-report-*.csv`

Excerpts of a real `Page 1` export, kept from earlier work. They upload as-is.

## COMMISSION MASTER DATA (SAMPLE).xlsx

A made-up commission workbook in Finance's layout (`apps/api/scripts/master-sample.ts`) for the **Master data
import** page: `Customer List` (with the AGENTS list beside it), `Pricelist`, `TPF Listing`, `Special Comm Listing`,
plus an unrelated sheet the import skips. Uploading it shows 6 new customers (ALPHA listed twice: the first row is
used), 4 people, 5 pricelist items (SACHET flagged: not in the packaging table), 2 TP agreements (TP900002's "HOLD"
remark kept as a note) and 2 SC codes, and 3 agent codes that name nobody (LITO, ROSA, RSR.MLA). The smoke test checks
this, then re-imports a changed copy (BETA moves to EU / SS PEDRO) to check the customer's assignment history.
