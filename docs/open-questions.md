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
| 4 | **AMSI shares:** 10% of the commission or 10% of the AMSI? Are SM, NSM and VP shares on top of the SS 50%? | **Mostly resolved, needs final confirmation.** Finance's workbook gives: SASI (SS's override on AS's Volume Commission) = 50% EU/DL, 25% DR/TB/PL, 10% RM. AMSI paid to SS (override on AS's total Volume+Price Commission) = flat 50%. AMSI paid to SM = flat 10%. The sheet's column layout reads as SM's 10% being parallel to SS's 50% (both off the AS's total), not 10% of the SS's AMSI — but this is inferred from column grouping, not a traced formula. **Confirm with Finance before encoding into the engine.** NSM/VP shares still not found anywhere in the workbook. | — (SP_MONTHLY run type is a stub) |
| 5 | **Sales Bond:** what does "half (5%)" mean, and what is the 105% rule? | Not implemented. `SalesBond` table placeholder only | — |
| 6 | **Penalty recovery tier ranges** | Not implemented. `Penalty` table placeholder only | — |
| 7 | **Day count from the invoice date or the delivery date?** | Invoice date | Engine (`compute-line.ts`). Would need a delivery-date column in the sales import |
| 8 | **How are "standard discounting conditions" recorded?** | A per-line Y/N flag `Approved Std Discount` in the sales export | Import mapping field `approvedStandardDiscount` |
| 9 | **AS weekly cutoff:** Mon–Sun? | Run periods are free-form. The UI defaults to the last Mon–Sun | Run creation dialog |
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
| 29 | **Should a unit price corrected by hand survive the next ERIC6 import?** | No. If the import has a different price for the same list, item, unit and date, its preview shows Updated (edited price → ERIC6 price), and committing it replaces the edited price | `planPriceListRows` in `apps/api/src/imports/parse.ts` |
| 30 | **Which price lists belong together as a group?** The export has no group field | Only for filtering Saved prices: lists that start with the same word and come in several versions (Dealer, Distributor, SRP, %, days, size, month) are one group, with or without "DRO". Every other list is under Other price lists | `priceListGroups` in `apps/api/src/rates/price-list-groups.ts` |
