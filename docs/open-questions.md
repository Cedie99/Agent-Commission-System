# Open questions

Most items below were open guesses until Finance's live commission workbook (`...OPC_Commissionv.2.xlsx`) was
reviewed — see [commission-rules.md](commission-rules.md) for the **[CONFIRMED]**/**[NEW]** citations. Items
marked **RESOLVED** below are now backed by that workbook's own rate tables, not assumptions. Everything else
is still genuinely unanswered — the system still raises an EXCEPTION rather than guessing.

| # | Question | Current behaviour | Where it's configured |
|---|---|---|---|
| 1 | **Price Commission: EU only, or EU and TB?** | EU only | Engine setting `priceCommissionChannels` (add `"TB"`) |
| 2 | **RESOLVED** — Price Commission cutoff | Confirmed: 120-day bucket pays 20%, beyond 120 forfeits (₱0 with explanation). Rate schedule 80/80/80/60/40/20/0 across Prepaid/COD/30/60/90/120/beyond-120, same for every channel. Matches current implementation exactly. | Price rate table, D120 / D120_PLUS entries |
| 3 | **RESOLVED** — Standard Volume rate beyond 120 days | Confirmed deliberate: Finance's own table leaves it blank on purpose (same pattern as Price Commission's forfeit). Should be configured as a `FORFEIT` rate entry (pays ₱0 with explanation), **not** left absent to raise `UNDEFINED_RATE` — that code should mean "data problem," not "known forfeit." Non-Standard correctly never forfeits (stays flat at the 120-day rate). Action: seed Standard D120_PLUS as `FORFEIT` instead of leaving it undefined. | Volume rate table: Standard D120_PLUS entries (`kind: FORFEIT`) |
| 4 | **RESOLVED (traced from the workbook formulas)** — AMSI shares | The SM gets 10% of the **same base** as the SS's 50% (parallel, not 10% of the SS's AMSI). AMSI is paid only when the AS isn't (SS-SS-SM, IH-SS-SM); its base is the AS's would-be net (Volume + Price − TP, at least the Non-Standard floor). SASI is ₱ per liter (0.50 / 0.25 / 0.10), not a percentage. See commission-rules.md "Who is paid". NSM/VP shares: none in the workbook. | Commission rules page (`amsi`, `sasiPerLiter`); computed by the commission worksheet |
| 5 | **Sales Bond:** what does "half (5%)" mean, and what is the 105% rule? | Not implemented. `SalesBond` table placeholder only | — |
| 6 | **Penalty recovery tier ranges** | Not implemented. `Penalty` table placeholder only | — |
| 7 | **Day count from the invoice date or the delivery date?** | Invoice date | Engine (`compute-line.ts`). Would need a delivery-date column in the sales import |
| 8 | **How are "standard discounting conditions" recorded?** | A per-line Y/N flag `Approved Std Discount` in the sales export | Import mapping field `approvedStandardDiscount` |
| 9 | **RESOLVED (Finance, 2026-12-02)** — AS weekly cutoff: **Monday to Sunday**. | Old engine: run periods are free-form, the UI defaults to the last Mon–Sun. The worksheet has no payout batches yet | Pay-out batches (not built) |
| 10 | **Returns and credit memos** | Negative qty/liters raise a `NEGATIVE_QTY` exception (line held) | Engine. Needs a rule (net against the original invoice? claw back?) |
| 11 | **Definition of C&I, and the RSR minimum volume** | Not implemented | — |

## Raised during design (also unanswered)

| # | Question | Current behaviour | Where |
|---|---|---|---|
| 12 | **"Fully collected" basis:** are ERIC6 invoice totals and collections VAT-inclusive? Is there a peso tolerance for short payments (withholding tax, bank charges)? | Uses the exported `Invoice Total` if mapped, otherwise Σ qty × unit price. Tolerance ₱0.00 | Setting `collectionTolerance`, import field `invoiceTotal` |
| 13 | **Which date selects the rate version** when rates change: invoice date or collection (recognition) date? | Invoice date | Setting `rateDateBasis` (`INVOICE_DATE` / `RECOGNITION_DATE`) |
| 14 | **Non-standard stated terms** (e.g. 7, 15, 45 days): which bucket? | `UNMAPPED_STATED_TERM` exception | Setting `statedTermMap` (e.g. `{"45": "D60"}`) |
| 15 | **Which account types earn AS commission?** (e.g. do IN_HOUSE or SS_GENERATED accounts pay the AS?) | All three | Setting `asEligibleAccountTypes` |
| 16 | **Can agents see actual days-to-collect?** Showing "42 days" next to "30-day bucket" reveals the grace period | Hidden from everyone except Finance/Admin | `CONFIDENTIAL_KEYS` in `apps/api/src/common/redaction.ts` |
| 17 | **Missed recognitions:** if a line was recognized in a week that was never run, is it paid in a later run? | No. Only lines recognized inside the run's period are paid. Run the missed period | Engine `computeRun` |
| 18 | **RESOLVED — no approval step.** There is no Submitted/Approved stage and no separate approver role: Finance (or Admin) sees the actual computed commission as soon as a run is computed (`DRAFT`) and finalizes it directly by locking it. SSD and VP no longer have a reviewer role in this workflow. | Workflow is `DRAFT → LOCKED`. `runs:lock`: ADMIN, FINANCE only | `PERMISSIONS`, `TRANSITIONS` in `packages/shared/src/roles.ts` / `apps/api/src/compute-runs/transitions.ts` |
| 19 | **Payee visibility for SM/NSM:** see the whole team's lines? | Payee roles see only their own lines | `isPayeeScoped` in `apps/api/src/compute-runs/transitions.ts` |

## Raised by reviewing Finance's live commission workbook (2026-11-30)

| # | Question | Current behaviour | Where |
|---|---|---|---|
| 20 | **Approved discounts are 5 stacking categories** (`DR ONLY` 6%, `PREPAID` 3%, `MOQ` 1.5%, `FCL` 1.5%, `REGULAR FCL` 3%), not one yes/no flag. How do these combine, and do they affect the Standard/Non-Standard classification, the Price Commission base, or both? | A single `approvedStandardDiscount` boolean | `SALES_FIELDS` in `packages/shared/src/dto/imports.ts`; would need a new discount-category model |
| 21 | **Pricelists are per-channel, not flat.** Finance's `Pricelist` sheet has a distinct SRP per channel (EU/DL/DR/TB/PL/RM), each with a PER PKG and PER LITER price, plus a separate general SRP column. Which channel's price is "the SRP" for Standard/Non-Standard comparison on a given line — the line's own channel? | One flat `price` per product per pricelist (`PricelistItem.price`), no channel dimension | `apps/api/prisma/schema.prisma` `Pricelist`/`PricelistItem` |
| 22 | **There are at least three product code systems** (raw ERIC6 item number, Pricelist product code, "BizBox" code) that don't match 1:1 — Finance maintains a `Product Code Conversion` sheet just to reconcile them. Which code should `Product.eric6Code` actually be keyed on, and is the conversion table needed as import-time mapping? | `Product.eric6Code` assumes one code per product | `apps/api/prisma/schema.prisma` `Product` |
| 23 | **FURTHER RESOLVED** — Raw ERIC6 sales exports don't carry `statedTermDays` or a customer code at all, only `Customer Name` (free text), and sales/collection fields live on the same row. The Collection import (the one import — see `docs/commission-rules.md` "Import: one Collection import") now handles all of the mechanical part: `customerCode` is optional if `Customer Name` is mapped instead (matched case-insensitively; ambiguous/unmatched names are a row error, not a guess), `lineNo` is optional (auto-assigned in file order per invoice), `unitPrice` is optional if `Amount` is mapped instead, liters is derived from `Item Description` via the transcribed packaging/volume table (`packages/shared/src/packaging.ts`) when no explicit `Liters` column is mapped, AS/SS/SM are resolved from the `Salesman` column split on `/` against `Person.fullName`/`aliases` (unmatched text falls through to the Customer master, not forced to null), and a Collection is derived per invoice from its `OR / CR No.` + `OR / CR Date` (full collection only — the raw report can't represent a partial payment, a bounced check, or a PDC that hasn't cleared; those are no longer distinct states, they're just "not yet collected"). **Still open:** `statedTermDays` has no source anywhere in the raw report — a line without it is held as `UNMAPPED_STATED_TERM` (pays ₱0) rather than guessed. Where should the real stated term come from for a raw-report import — Customer master default, a separate terms file, something else? | `customerCode`/`customerName`, `lineNo`, `unitPrice`/`lineAmount`, `itemDescription`, `salesman`, `reference`/`collectionDate` in `COLLECTION_IMPORT_FIELDS`; missing `statedTermDays` → `UNMAPPED_STATED_TERM` | `packages/shared/src/dto/imports.ts`, `packages/shared/src/packaging.ts`, `apps/api/src/imports/parse.ts`, `packages/engine/src/term-bucket.ts` |

## Raised by the ERIC6 price list import (also unanswered)

The ERIC6 "Price List Item" export (Price Lists page) has 590 price lists. It is stored as
imported in `ErpPriceListItem` and shown in Price Lists → Saved prices, where Finance or Admin can correct a unit price. Nothing reads it for
commission yet.

| # | Question | Current behaviour | Where |
|---|---|---|---|
| 24 | **Which ERIC6 price list is the SRP for a sale?** There are SRP lists per brand (PLATINUM SRP, COMET SRP, BAGANI SRP, CHEMICAL PRICELIST SRP), each with a "DRO" twin, and the twins don't always agree (the same item, unit and date can have two prices). What does "DRO" mean? Should Dealer (DL) and Distributor (DR) sales be compared with the DEALER / DISTRIBUTOR lists instead? What about the lists named after a customer, and the DRO lists with a percentage in their name? | The SRP still comes from the sales export, or else from Rates & Pricelists → Pricelists (SRP). A missing SRP is a `MISSING_PRICELIST_PRICE` exception | Would need a setting that picks the list (per brand, channel or customer) and an SRP lookup on `ErpPriceListItem` |
| 25 | **Which unit of measure is an invoice line priced in?** ERIC6 prices an item per U/M, and 443 list + item pairs have more than one (e.g. BOX and BOTTLE). The sales export has no U/M column today, and the product master has one liters-per-unit. | Not used (see #24) | Sales import mapping (add a U/M field) and the SRP lookup |
| 26 | **Are ERIC6 item numbers the product codes in the sales export?** Price list items look like `AA0000-O`; the dev seed uses LUB-0001 | Price list items aren't linked to Products | `ErpPriceListItem.itemCode` vs `Product.eric6Code` |
| 27 | **What do Discount 1–3 and Price Break mean, and do they matter for commission?** In the current export they are all 0 / No | Stored, not used | `ErpPriceListItem` |
| 28 | **Are ₱0.00 prices real?** 148 rows (143 in SPECIAL PRICELIST, 1 each in COMET SRP and DRO COMET SRP) | Imported with a warning | Price Lists preview |

## Raised by the master data import (2026-12-01)

| # | Question | Current behaviour | Where |
|---|---|---|---|
| 29 | **Two packaging rows look like typos** in Finance's table: BOX (30X60ML) = 18 L (30 × 60 mL is 1.8 L) and CUP (36X50G) = 0.05 (36 × 50 g is 1.8). Correct them? | Kept as Finance has them, because the workbook computes with them | Commission rules page → Packaging (a new version) |
| 30 | **TPF remarks**: some TPF rows have remarks typed in the date or amount columns (HOLD, NO TP, NO COMMISSION, TP USED!!!, CASH). Does such an agreement still apply? | Imported **active**, the remark kept in Notes and flagged in the preview; Finance sets it inactive if it shouldn't apply | TP & SC page |
| 31 | **Duplicate customer names** in the Customer List (24, 14 of them with different channel / AS / SS / SM / structure). Which row is right? | The first row is used, as Excel's MATCH does; the others are shown as duplicates and not imported | Master data import preview, Customers page |
| 32 | **PARTLY RESOLVED (2026-12-02)** — Agent codes that name nobody (216, e.g. RSR.MLA, JKOS). The codes **are** the agents' names in Finance's system: commission is totalled under the code as written, and a People record is optional (sign-in, status). Still open: are look-alike codes (EIRC / ERIC, LOIUIE / LOUIE) typos of the same person? | Each code is paid as its own payee; adding a typo as an alias on the People page doesn't merge worksheet totals yet | People page, Commission worksheet |
| 33 | **Which is authoritative for AS / SS / SM: the Customer List or ERIC6's Salesman column?** The workbook uses the Customer List. | Customer List (as the workbook) | Customers page |
| 34 | **People with no role** in the AGENTS list (21, all RESIGNED) | Saved with the column they appear in most (AS / SS / SM), else AS; editable | People page |

## Raised by the commission worksheet (2026-12-02)

The worksheet reproduces the formulas of Finance's `Commission Computation` sheet. Run over Finance's 4,078 rows with
each row's own inputs, it gives Finance's AS / SS / SM / TP / SC amounts on every row whose formulas Finance left
intact, except where the items below apply.

| # | Question | Current behaviour | Where |
|---|---|---|---|
| 35 | **DR ONLY on OPC invoices.** Finance's rule (2026-12-02): DR ONLY (6%) applies to every invoice whose number doesn't start with "O". In Finance's sheet that matches every non-OPC row, but 401 of 1,004 OPC rows are marked YES. Are those exceptions, or is the rule different for OPC? | The rule as given: never on invoices starting with "O" | `drOnlyApplies` in `packages/shared/src/commission-worksheet.ts` |
| 36 | **MOQ, FCL and REGULAR FCL discounts** (1.5%, 1.5%, 3%): when do they apply? | Not applied (all NO in Finance's current sheet) | Same file, `discounts` |
| 37 | **Price excess overridden by hand.** Finance blanks or types over the PRICE EXCESS cell on some lines (about 1,800 of 4,078; 285 of them would otherwise pay price commission), which removes price commission from the AS and from the AMSI base. It isn't a fixed rule (e.g. 194 AMSI lines blanked, 1,292 kept). When should a line get no price commission? | The formula by default; Finance can switch price commission off per line ("No price commission" on the worksheet) | Commission worksheet |
| 38 | **Price commission on every channel?** The workbook's formula pays it on EU, DL, DR, TB and PL (not RM); open question 1 asked "EU only, or EU and TB". | Every channel but RM, as the workbook (the hidden engine's `priceCommissionChannels` isn't used by the worksheet) | Commission worksheet |
| 39 | **A product missing from the pricelist.** The workbook still pays TP and SC on such a line (its AS columns error out); the worksheet holds the whole line. | Whole line on hold (`MISSING_PRICELIST_PRICE`): 209 June 2026 lines | Pricelists page |
| 40 | **Credit memos (CM rows)** aren't in Finance's Commission Computation sheet. Should a CM reduce commission? | Ignored by the worksheet (listed on the report's Credit memos tab) | Imports page |
| 41 | **RESOLVED (Finance, 2026-12-02)** — SM payout schedule: **every end of the month**. | Not built (pay-out isn't built) | Pay-out batches |
| 42 | **TP payout on the 15th: which collections?** Finance confirmed the pay date (2026-12-02): the 15th of every month (Dec 15, Jan 15, Feb 15…). Still open: which collections a 15th payout covers, e.g. the previous calendar month's, or the 16th of last month to the 15th? **Workbook evidence:** Finance tags each Commission Computation line with a payout label (column E, headed INVOICE TERMS); "TP COMMISSION FOR JUNE 2026" holds the lines collected in June (158 of 161), "FOR JULY" those collected in July, "FOR AUGUST" those collected in August (34 of 36). That suggests a calendar month of collections, paid on the next 15th: to be confirmed by Finance. | Not decided (pay-out isn't built) | Pay-out batches |

## Raised by the Price Lists page (2026-12-03)

| # | Question | Current behaviour | Where |
|---|---|---|---|
| 43 | **Should a unit price corrected by hand survive the next ERIC6 import?** | No. If the import has a different price for the same list, item, unit and date, its preview shows Updated (edited price → ERIC6 price), and committing it replaces the edited price | `planPriceListRows` in `apps/api/src/imports/parse.ts` |
| 44 | **Which price lists belong together as a group?** The export has no group field | Only for filtering Saved prices: lists that start with the same word and come in several versions (Dealer, Distributor, SRP, %, days, size, month) are one group, with or without "DRO". Every other list is under Other price lists | `priceListGroups` in `apps/api/src/rates/price-list-groups.ts` |
