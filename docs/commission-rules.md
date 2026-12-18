# Commission rules (first pass)

This document states the rules the engine (`packages/engine`) implements today, in plain language.
Anything not settled is listed in [open-questions.md](open-questions.md) and kept configurable.
**Nothing on this page is a guess.** If a rule is undefined, the line becomes an **EXCEPTION** and pays ₱0 until Finance resolves it.

> **Source of truth update:** Finance's live commission workbook (`...OPC_Commissionv.2.xlsx`, sheets
> `Commission Reference`, `Commission Computation`, `Customer List`, `Pricelist`) was reviewed and confirms
> most of what's below (grace days, the volume/price rate tables, Standard/Non-Standard classification).
> Rows marked **[CONFIRMED]** are read directly off that workbook's rate tables. Rows marked **[NEW]** are
> real mechanics the workbook uses that this system doesn't implement yet — see
> [open-questions.md](open-questions.md) for the follow-up items raised by this review.

> **CONFIDENTIAL.** This page states the grace period. Do not share it with agents. The app never shows the
> grace period, or the actual day counts that would reveal it, to any role except Finance and Admin.

## Who is paid

| Component | Paid to | Run |
|---|---|---|
| Volume Commission | Account Specialist (AS) assigned to the line | AS weekly |
| Price Commission | Account Specialist (AS) assigned to the line | AS weekly |
| SASI, AMSI, NOVI, Chemical, RSR incentives | Sales Personnel (SS, RSR, SM, RSRM, NSM, VP-S&M) | SP monthly. **Not built yet** |

**Payout schedule (stated by Finance, 2026-12-02):**

| Who | Paid |
|---|---|
| AS (Account Specialist) | Weekly, Monday to Sunday |
| TP (Third Party) | Every 15th of the month, for the previous calendar month's collections (Dec 15 pays November) |
| SS (Sales Specialist) and RSR | Monthly |
| SM (Sales Manager) | Every end of the month |
| SC (Special Commission) | Monthly (Finance, 2026-12-07) |

The payout register follows this schedule, all on the commission worksheet: AS on the Weekly (AS) tab (never from a
month); SS, RSR, SM, TP and SC from a month (By agent tab), locked when Finance pays them (TP on the 15th, from the previous month: open question
#42). Statements and payments aren't built yet.

**[CONFIRMED]** A person's role (AS/SS/SM/...) is **nominal, not a restriction on who they can be
assigned as.** Finance's `JUNE 2026` sheet shows the same real person acting as AS on one customer,
SS on another, and SM on a third — e.g. "Joyce Mejarito" and "Mdos" each appear in all three
columns across different rows. `Customer.asId`/`ssId`/`smId` already allow any `Person` in any
slot, independently per customer — there's no code-level constraint tying a person to one role.
`GET /my-commission` sums whatever a person is owed across *every* run type they appear as payee
in (not just the run type implied by their nominal `Person.role`), so someone who's AS on some
accounts and SS on others sees both.

**[TRACED, not yet implemented]** SASI and AMSI, from the formulas of Finance's `Commission Computation` sheet
(columns BG–BY, checked against its computed rows; correcting an earlier reading of the column layout):

- **SASI is ₱ per liter, not a percentage**: liters × ₱0.50 (EU, DL), ₱0.25 (DR, TB, PL), ₱0.10 (RM). It is paid
  to the SS when the customer's sales structure is AS-SS-SM or SS-SS-SM.
- **AMSI** is paid only when the AS is not (structures SS-SS-SM and IH-SS-SM). Its base is what the AS would
  have netted: the larger of (Volume + Price − TP) and the Non-Standard volume floor. The SS gets 50% of that
  base and the SM gets 10% of the **same** base (parallel, not 10% of the SS's share).
- On a line with a special commission (SC) code, the SS and SM get nothing; the SC is paid instead.

These values are the first version of the commission rules (Commission rules page,
`packages/shared/src/commission-rules.ts`). The commission worksheet (below) computes them.

The AS is taken from the customer master when the invoice is imported. An `AS Code` column in the export overrides it.
That value is then **frozen on the invoice line**, so later changes to the customer master don't change past results.

## Master data: what computing commission needs (steps 1–5)

Finance uploads their commission workbook (`…OPC_Commissionv.2.xlsx`, ~46 MB, read in about 20 s) on the
**Master data import** page. Four sheets are read; every other sheet is skipped. Each row is compared with what is
saved (new / changed, with the changed fields / same / duplicate) and nothing is saved until Finance commits the
lists they choose. An import never deletes anything. **Deleting an upload** (Master data import page, Admin/Finance)
removes what its commit saved: its customer assignments, pricelist, TPF and SC records, the customers left with no
assignment and the people it added (except those linked to a sign-in or used elsewhere). Records it changed are removed,
not put back to their earlier values; it is meant for starting over, and the audit log records it. Code: `packages/shared/src/master-data.ts` (parsers),
`apps/api/src/master-data` (import, pages' APIs).

| List | Sheet | Matched by | Saved as |
|---|---|---|---|
| Customers | `Customer List` (header row 4) | Name: trimmed, upper case, single spaces (Excel MATCH ignores case) | `CustomerAccount` + a version per change |
| People | `AGENTS / NAME / STATUS` beside the Customer List | Code (nickname) or alias | `Person` (code, aliases) |
| Pricelist | `Pricelist` (headers on rows 8, 10, 11) | Product code | `ChannelPricelist` (one version per import) |
| TP agreements | `TPF Listing` (header row 6) | TPF no. | `TpfAgreement` |
| Special commissions | `Special Comm Listing` (header row 6) | SC code | `SpecialCommission` |

Rules, following the workbook's own lookups:

1. **A key listed twice: the first row wins**, as in Excel's VLOOKUP / MATCH. Later rows are shown as duplicates
   and not imported (Finance's list has 24 duplicate customer names, 44 duplicate product codes, 4 duplicate SC codes).
2. **Customer assignments are versioned.** The channel, AS / SS / SM, sales structure, comm type and "with TP"
   are saved from a date Finance chooses at commit (or when changing a customer in the app). An invoice uses the
   version in force on its invoice date; an invoice older than every version uses the first one. A change can't
   be dated before a customer's latest version.
3. **Agent codes are Finance's nicknames**, upper-cased ("IH" = in-house, nobody is paid). They're kept as written,
   not forced onto a person. A code that matches no person's code or alias is listed on the People page (216 in
   Finance's current list, e.g. RSR.MLA, JKOS, typos such as EIRC), where Finance adds it as a person or as an
   alias of an existing one. A code or alias can name only one person.
4. **People the list gives no role** get the column they appear in most (AS, SS or SM), else AS, and the preview
   says so. A role is nominal (anyone can be AS on one customer and SS on another).
5. **Values that aren't valid aren't guessed.** A channel or structure that isn't one of the six is saved blank
   and flagged ("dl" → DL and "ih-SS-SM" → IH-SS-SM are just case and spacing). Remarks Finance typed in TPF
   date or amount cells ("HOLD", "NO TP", "TP USED!!!", product names) are kept as notes and flagged. Finance
   decides whether such an agreement stays active.
6. **Pricelist**: prices per package per channel (EU, DR, DL, TB, PL, RM); price per liter = price ÷ liters per
   package from the rules' packaging table (the workbook's PER LITER formula). A packaging not in the table is
   flagged and has no per-liter price. Where the package price is blank but Finance **typed a price per liter** (8
   products in the September workbook, e.g. 953 PL ₱139/L), that typed price is used (and flagged in the preview).
   A blank price is never read as ₱0: the line goes on hold instead.
   **After the first upload the app is the master** (Finance no longer maintains the workbook's lists): on the
   Channel pricelists page Finance or Sales Support (whose account opens only the price list pages) adds a **new version from a date** (a copy of an existing version, or empty) and changes
   the prices that change, or adds, changes and removes a product in a version. A change made in place re-prices every
   month that version covers, since the worksheet is computed when read; a price change from a date is a new
   version. Liters per package come from the packaging table of the rules in force on the version's date, as on
   import. A version created in the app has no upload, so deleting an upload never removes it; items changed in an
   imported version go when that upload is deleted. Every change is in the audit log.
7. **Commission rules** (Commission rules page) are one versioned document: volume rates (Standard and
   Non-Standard), price commission rates, SASI, AMSI, the six sales structures, the approved discounts and
   the packaging table. The seed's first version is Finance's `Commission Reference` sheet, value for value
   (including two packaging rows that look like typos: BOX (30X60ML) = 18 L and CUP (36X50G) = 0.05 L).
   A change is a new version from a date; a version is never edited. The term limits / grace period are not
   here: they stay in the confidential engine settings.

### Master data from ERIC6 (Customer Master, Employee Master)

The same page reads ERIC6's own exports, uploaded as they come out of ERIC6, as often as they change (open question
#33: AS / SS / SM come from ERIC6). Code: `packages/shared/src/erp-masters.ts`.

1. **Employee Master first.** Only its **salesman team records** are read: rows whose name columns are written
   "AS / SS / SM" (First Name = AS, Middle Name = SS, Last Name = SM), e.g. 000007 = IN HOUSE / JOYCE MEJARITO /
   M. SANTOS (237 teams). Saved as `ErpSalesman`, keyed by that code. Names are compared ignoring case, dots and
   "/" (J.Mejarito = J. MEJARITO).
2. **Customer Master.** Matched to saved customers by name (as Finance's list and the deposit report are; ERIC6's
   names cover 98.8% of the deposit report's lines against 88% for Finance's list). Each customer's:
   - channel from Customer Type: DEALER → DL, END USER → EU, DISTRIBUTOR → DR, PRIVATE LABEL → PL, TOLL BLEND → TB
     (another type is left blank and flagged);
   - AS / SS / SM from its Salesman team, each name paid under the **agent code Finance links it to** (below);
     "IN HOUSE" is IH. The worksheet pays the team **on the invoice** instead (next section), so this team is used only
     for a line whose Salesman column is blank;
   - sales structure from who is in house: IH / IH / IH, IH / IH / SM, IH / SS / SM, AS / IH / SM, and AS / SS / SM,
     or SS / SS / SM when AS and SS are the same code. An in-house SM under a paid AS or SS takes the structure it would
     have with an SM, and nobody is paid the SM share ("no SM, no SM commission", Finance 2026-12-17, #87);
   - NO# = ERIC6's customer code; Active from ERIC6;
   - comm type and With TP aren't in ERIC6: a saved customer keeps its own, a new one is STANDARD without TP (#84).
   As with Finance's list, changes are a new assignment version from the date chosen at commit.
3. **Salesman names → agent codes** (`ErpAgentName`, `PUT /master-data/erp-names`, audited). The preview lists every
   name the customers' teams use, with the codes Finance's saved assignments give the same customers (most first)
   and a person in People with that name, alias or code. Finance enters a code per name once (prefilled with the
   most used one) and the file is read again; later uploads reuse the links. Customers can't be committed while a
   name has no code. A name Finance's assignments pay under several codes is marked **Split** (#83).

## Import: the deposit collection report

There is one import: ERIC6's raw deposit collection report, uploaded exactly as exported (the `Page 1` sheet: Customer
Name, Invoice No., Invoice Date, Item Number, Item Description, Quantity, Unit Conversion, Amount, OR/CR Date, OR No.,
Salesman, Price List). There is no column mapping. From it the system generates Finance's monthly sheet (e.g.
`JUNE 2026`) with the same 19 columns, and exports it as .xlsx. Code: `packages/shared/src/collection-report.ts` and
`packaging.ts`.

These rules were derived by regenerating Finance's own `JUNE 2026` sheet from its `Page 1` (2026-12-01): 2,428 of its
2,441 rows come out identical in every column. The other 13 are lines Finance edited by hand.

1. **CM rows** (OR No. starting "CM": credit memos, i.e. deductions, *kaltas*) are not payments. They are kept
   **separate** from the monthly sheet: they are never in it or its export, and the sheet doesn't mark the lines
   they apply to. They are listed on their own **Credit memos** tab, by the month of their CM date (the row's OR/CR
   Date), with Quantity and Amount exactly as ERIC6 exports them. ERIC6 repeats the line's Quantity / Amount on a CM
   row, not the credited amount. A CM repeated for the same line under another price list is listed once. The June
   2026 upload has 7,963 CM rows (1,808 CM numbers) across all months; 2,932 of them are for lines with no payment
   at all. Finance can still adjust or exclude any sheet line by hand (audited; kept with the upload).
2. **Quantity 0** lines (price-adjustment debit memos) are dropped.
3. ERIC6 repeats an invoice line once per payment applied to it, and once per price list. Only the line's **latest
   payment** is kept (on a tie, the first in file order); its OR/CR Date decides the report month. A line part-paid in
   June and finished in July is in July's sheet. **Payments are CR and AR receipts only** (Finance, 2026-12-10): TR
   rows (temporary receipts) are left out, so the collection date, the term and the month all come from the CR/AR
   date. Finance's sheets never show a TR (June 2026: 1,359 CR, 1,082 AR). A line with only TR receipts is **not
   collected yet**: it is in no month until its CR/AR arrives in a later upload (October 2026 upload: 34,789 TR rows,
   961 lines with only TRs).
4. Rows are sorted by OR/CR Date, newest first, file order within a date.

Columns: Item Number drops ERIC6's "-O" suffix and all-digit codes become numbers (`000000002350` → 2350). AS/SS/SM
are Salesman split on "/" (untrimmed). Packaging/Volume replicate the sheet's `Sheet1` lookup and Volume formula, plus
Finance's hand-entered volumes for 24X650ML, 24X250ML and 6X2KG. Official = ROUND(Amount × 1.12, 0) for OPC invoices,
else " ". TP looks Customer Name up in the AGENT / TYPE list (Settings), else #N/A; that list is also printed down the
AGENT / TYPE columns.

## The commission worksheet

Menu **Every month → Commission worksheet** (`/commission`; Finance and Admin only, because lines show the days to
collect, which reveal the grace period). It is Finance's `Commission Computation` sheet, computed when read for one
month of a deposit collection upload: one line per report line (excluded lines left out). Math:
`packages/shared/src/commission-worksheet.ts` (each step names the sheet's columns); API: `apps/api/src/worksheet`.

- Each line uses the customer version, channel pricelist and commission rules version in force on its **invoice
  date**, and the term limits / grace from the confidential engine settings.
- **AS / SS / SM: the salesman at the time of the sale** (Finance, 2026-12-17). The line's Salesman column
  ("Maria Cedro/ Maria Cedro/ E. Onnagan") is ERIC6's team on the invoice; each name is paid under the agent code
  linked to it (`ErpAgentName`, "IN HOUSE" = IH) and the structure follows from who is in house (`saleTeam` in
  `erp-masters.ts`). A customer later moved to another salesman keeps paying the old one on older invoices. Channel and
  comm type still come from the customer. A blank column: the customer's team. A name with no agent code holds the line
  (SALESMAN_NOT_LINKED) until Finance links it, on the worksheet page or in a master data upload.
- **Term**: days from the invoice to the line's OR/CR date. Before the invoice date is PREPAID; otherwise the first
  term whose limit + grace covers it, else beyond 120 days (the workbook's TERMS table).
- **What Finance picked by hand in the workbook**: credit approval is always YES; DR ONLY (6%) applies unless the
  invoice number starts with "O"; PREPAID (3%) when the term is PREPAID (Finance, 2026-12-02). FCL / REGULAR FCL are NO
  unless Finance ticks them on a line (open question 36). MOQ was dropped (commission meeting, 2026-12). The TPF no. and SC code are picked per line on the worksheet (one or many lines at
  once); a code must be in its listing.
- **Manual columns** (any line, or many selected lines at once, audited): credit approval (NO makes the term
  Non-Standard), any of the 4 discount flags (YES / NO, or back to automatic), an **SRP per liter** typed by Finance
  (a MEMO deal's price, e.g. ₱110/L; it replaces the pricelist's, so a product missing from the pricelist can still be
  computed), and **no price commission** (Finance's blanked PRICE EXCESS cell, e.g. "No Overprice" MEMO deals; it also
  leaves price commission out of the AMSI base). A MEMO deal's flat ₱/L commission is an SC code.
- **Suggested TPF**: a line without a TPF no. whose customer has an active **recurring** TP agreement (or a TPF
  written for its invoice) shows it as suggested ("TPF?", filter "TPF suggested"); Finance sets it per group of lines in
  one click. Never applied on its own: Finance left the TPF blank on 184 lines of such customers in June–July 2026
  (open question 75).
- **Import Finance's inputs** (worksheet header): copies Finance's TPF NO., SC CODE, CREDIT APPROVAL (NO only), the four
  discount flags (as overrides only where they differ from the automatic ones) and a blanked PRICE EXCESS (no price
  commission) from the Commission Computation sheet of a **master data upload** (the workbook upload reads that sheet
  too; it needn't be committed) onto the matching lines of the chosen deposit upload, every month. Lines match on
  invoice + item + OR no. (closest liters), then invoice + item. Preview first; lines whose paid commission would change
  are left alone. Typed pricing compliance and a different total sales aren't imported, only counted (questions 69, 72).
  Pure: `packages/shared/src/finance-inputs.ts`; API: `apps/api/src/worksheet/finance-inputs.ts`.
- **SRP from ERIC6 price lists** (rules → "Where the SRP comes from", `srpFromErpList`): a channel can take its SRP
  from an ERIC6 brand list (PLATINUM / COMET / CHEMICAL PRICELIST + DISTRIBUTOR, DEALER or SRP; not the DRO or % copies,
  not a customer's own list) on the Price Lists page, the price **in force on the invoice date** ÷ the liters of the
  unit the line was sold in: the packaging read from the deposit report's item description (`12X1` → ERIC6 unit BOX ÷ 12 L,
  `P18` → PAIL ÷ 18 L, `D200` → DRUM ÷ 200 L; `erpUnitOf`), so **no channel pricelist is needed** for such a channel
  (ERIC6-only setup, December 2026). If the line's packaging has no unit or price, the channel pricelist item's packaging is
  tried, if there is one. Found on Finance's September 2026 sheet (SS JOYZ): every DR SRP = PLATINUM
  DISTRIBUTOR's on the invoice date (13 of 14 products, to the centavo, e.g. ATF DX III ₱2,208 ÷ 12 L = 184 from
  2026-06-01), the DL SRP = PLATINUM DEALER's. EU matched the brand SRP list on only 5 of 10 lines, so EU, TB, PL and RM
  stay on the channel pricelist. Rules version from 2026-01-01 (local data): DR → DISTRIBUTOR, DL → DEALER. A product
  not in a brand list keeps the channel pricelist's SRP, or is held (MISSING_PRICELIST_PRICE, naming the list) when there
  is none, e.g. BAGANI (only "(TERMS)" / "(CASH)" lists), ATLAS SMALL PACKS and customer-list brands; Finance's typed SRP always wins. Pure:
  `packages/shared/src/erp-srp.ts`. Open question 80.
  **Decided 2026-12-11 (ERIC6 only):** EU → SRP lists, PL and TB → "Invoice's own list" (`INVOICE`: the deposit line's
  Price List without its DRO / 6% / 30D copy prefix, then as written; `invoiceListNames`, `erpListSrp`), and
  `srpInvoiceListFallback`: a product not in its channel's brand list takes the invoice's own list. Lines that still hold:
  non-products (stickers, labels, printing fees) and items the invoice's list doesn't price in the line's unit.
- **SRP date: the SO date** (decided 2026-12-11, rules `srpDate`, default `SO_DATE`; `INVOICE_DATE` = the earlier rule).
  Every SRP above (ERIC6 brand lists, the invoice's own list, the channel pricelist) is the price **in force on the order
  date of the Sales Order the invoice was billed from**, not the invoice date. The SO comes from ERIC6's **Sales Register
  by invoice (CU010)**, uploaded on the Sales orders page (menu 2, a SALES_ORDERS import; legacy .xls read with SheetJS,
  its "Page 1 part…" sheets read as one): each row has the Document No. (= the deposit report's Invoice No.), SO Number
  and Order Date. The worksheet finds a line's SO by invoice no. (trimmed, any case) in the latest upload that has the
  invoice, matching the item when the invoice has several SOs (CU010 has one SO per invoice). No SO found, or several and
  none for the item: **MISSING_SO_DATE**, the line pays nothing until its Sales Register is uploaded or Finance types the
  SRP (never a guess: open question 85). RM lines (no SRP) don't need it. The customer and rules versions stay on the
  invoice date, and so does the term (actual days). Pure: `packages/shared/src/sales-orders.ts`, `srpLookupDate` in
  `commission-worksheet.ts`.
- **PL: the SRP is the customer's own ERIC6 price list** (decided 2026-12-18; Finance: a PL line can be Non-Standard): the
  list on the invoice (Price List column, e.g. "DRO SOLAR-FLEX (CDO) (PL)") in force on the SO date, rules versions
  2024-07-04 and 2026-01-05 (`INVOICE`). A PL line sold below it is Non-Standard. A PL item not in that list, or an invoice
  with no Price List, is held (MISSING_PRICELIST_PRICE) until Finance types the SRP.
- **ERIC6 "-N" / "-N2" item codes are priced as their "-O" code** (`erpPriceKey`, 2026-12-18): invoices from Feb to Oct
  2025 bill "FGE0456-N2", which ERIC6's price lists only have as "FGE0456-O" (same product; 647 of 667 pairs have the same
  description). Before this, ~4,500 such lines were held for no SRP.
- Before 2026-12-18 — **PL: the SRP was the SO's price** (decided 2026-12-14: "PL = amount in SO, that is the SRP price"; rules → "Where the
  SRP comes from" → **SO unit price**, `SO_PRICE`). The SRP per liter = the item's UNIT PRICE on the invoice's row in the
  Sales Register (per unit, before discount) ÷ its Liters (liters in the unit). ERIC6's Liters is 0 for some items (about
  4,500 rows of the Jan 2025–Dec 2026 export): then ÷ the liters of the deposit line's own packaging (12X1 → 12 L), as
  for ERIC6 price list SRPs, and the line says so. Credit memo rows are left out. Held (MISSING_PRICELIST_PRICE, with the
  reason) when the item isn't on the invoice's rows, it has two different prices there, or no liters can be found
  (stickers, promo items). The Sales Register export Finance calls the "Sales Order Status Report" (e.g. Jan-DecSO.xls)
  has the same columns as CU010. Uploads read before 2026-12-14 have no prices: upload them again.
- **ERIC6 is the master for SRP** (confirmed 2026-12-15, the company's stated practice): a Platinum / Comet item takes its
  ERIC6 brand list price for the line's channel in force on the SO date; any other item takes a similar Platinum / Comet
  item's (below). The Pricelist sheet inside Finance's commission workbook is NOT a source: the Jun–Jul 2026 trace found it
  static and out of date (e.g. HYFLO AW 68 DR ₱113 = ERIC6's 2023 price; FP0621 DL ₱148 in every month), and 74 items priced
  at SRP 0. Where Finance's numbers differ for those reasons, the app is right.
  No fallback to the invoice's own list for DR / DL / EU any more (rule versions from 2024-07-03 and 2026-01-04,
  `srpInvoiceListFallback: false`; decided 2026-12-15: Finance has always found a similar item): an item with no Platinum /
  Comet price and no similar item is held until Sales Support names one. Effectivity checked 2026-12-15 on every Jun–Jul
  line priced from a Platinum / Comet list (3,166, own or similar item): the price in force on the SO date, per liter of
  the right package, in all of them.
- **Similar items** (decided 2026-12-14, the company's current practice): an item that isn't in the Platinum / Comet
  price lists (e.g. a customer brand's engine oil) takes the SRP of a **similar Platinum / Comet item** named by **Sales
  Support** (menu Set up → Similar items (SRP); `pricelists:write` = Sales Support, Finance and Admin, like the price lists). The SRP is the
  similar item's ERIC6 brand list price for the line's channel (`srpFromErpList`) in force on the SO date, in the **same kind of
  package** as the line (box, pail, drum), **per liter of the similar item's own package** (its D200 drum price ÷ 200 L; a
  12X800ML line named like a 12X1 item: the 12X1 box ÷ 12 L, not ÷ 9.6 L). A similar item must be a Platinum or Comet item
  (in a PLATINUM … or COMET … list) sold in the item's kind of package; the reference itself counts from its date.
  Used only when the item has no price of its own in the channel's brand list, and before the invoice's-own-list fallback
  (`srpInvoiceListFallback`; confirmed 2026-12-15: Finance priced WHARFSLUBE CORPORATION's food grade hydraulic oils at the
  COMET SRP of COMET FOOD GRADE HYDRAULIC OIL 46 / 68 P18, not at the customer's own list, and the app now matches those
  lines to the peso); not for channels priced from the SO (PL) or the invoice's own list (TB). The similar item
  has no price in that packaging: held (MISSING_PRICELIST_PRICE, naming it). Standard / non-standard as for any line.
  The page lists sold items with no brand list price and no similar item, most sold first. **Download sheet to fill**
  gives Sales Support all of them, each with a suggested similar item: a GUESS from the descriptions (same grade, same
  main type such as 4T / gear oil GL-4 / hydraulic, same kind of package; `suggestSimilarItem`), never applied on its
  own. They fill ONE column, “Similar item (Y or code)”: Y = the suggestion, another code, or blank (stays held), and
  upload it back: every row is checked first (NEW / changes / already saved / error) and nothing is saved while a row has
  an error. A similar item applies to every order (From `SRP_REFERENCE_FROM_START`); a later change is added from its SO date. "No similar item exists" has
  not happened so far (Finance): such a line is held. Sales Support's own price books (`samples/SalesSupportPriceList`,
  never committed) are not read by the app: checked 2026-12-14, they agree with ERIC6 on ~95% of prices on the same date,
  and 752 of their 1,186 item codes are old or renamed.
  ERIC6's "-N" / "-N2" item codes with exactly the description of a Platinum / Comet item (FP0621-N2 = FP0621, 4T SPEED
  SAE 40 12X1; 274 items) were named as similar to that item on 2026-12-15, as the same product under a second code.
- **Finance's column titles**: the worksheet's agent panel, its Excel / PDF files and the Lines tab use Finance's sheet
  titles (VOLUME, SELLING PRICE, TOTAL SALES, VOLUME RATE, VOLUME AMOUNT, SRP PER LITER, PRICE EXCESS, PRICE COMMISSION
  RATE / AMOUNT, TOTAL P&V COMMISSIONS, LESS TP COMMISSION, TOTAL P&V COMMI, AMSI AMOUNT (50%), SASI AMOUNT, TOTAL
  OVERRIDE COMMI, COLLECTION PERIOD), from `packages/shared/src/finance-sheet.ts`. COLLECTION PERIOD (actual days) is on
  screen only; the files show the collection date and TERMS instead.
- **Pricing compliance** compares total sales with the SRP less discounts **rounded to the centavo**: a per-liter SRP
  that repeats (pack price ÷ liters, e.g. 215.555…) would otherwise make a sale at exactly the SRP Non-Standard.
- **Credit memos** (deductions, *kaltas*): Finance types TOTAL SALES net of the CM in their sheet, and ERIC6's CM rows
  repeat the line's full Amount, not the credited amount (checked 2026-12-04: on 5,032 of 5,032 CM rows with a payment;
  Finance's sheet lowers 15 of 40 such invoices by amounts such as ₱1,000 and ₱1,155.50, and has no CM column). So
  Finance enters **Less credit memo (₱)** on a line: total sales = the Amount (the Official for OPC) − the CM, and
  everything (pricing, price excess, commission) is computed on what is left. The worksheet marks lines with a CM row in
  the upload ("CM", filter "With credit memo") but deducts nothing by itself. A CM equal to or larger than the sale holds
  the line (`CM_WHOLE_SALE`): exclude such a line on the deposit report instead.
- **Exceptions** are fixed on the Set up pages (the worksheet recomputes when opened), or **resolved with a
  reason**: the line still pays nothing, but leaves the on-hold count; who and when are kept.
- **Total sales** (the sheet's TOTAL SALES): for **OPC invoices** the report's Official (Amount × 1.12, rounded to the
  peso), because ERIC6 exports their amount before VAT; for every other invoice the Amount. Checked on Finance's sheet:
  975 of 1,002 OPC rows (the rest typed by hand). The selling price per liter is total sales ÷ liters.
- **Pricing**: RM is always Non-Standard; otherwise Standard when total sales ≥ SRP per liter × liters − discounts.
  **Term compliance**: Standard for Prepaid to 120 days.
- **AS** (P&V structures only): liters (0 for comm type SPECIAL and IH-IH-SM) × the volume rate (the Standard table only
  when pricing and term are both Standard) + price commission on Standard pricing, **END USER lines only** (rules
  `priceExcessChannels`, decided 2026-12-16: other channels earn volume commission only) (liters × (selling price per liter −
  SRP per liter, **rounded to 2 decimals, half-up**, as Finance does: e.g. 597.7778 − 372.50 = 225.28) × the term's
  price rate, never below 0), less TP; at least the Non-Standard floor. (Rounding decided 2026-12-15, so totals equal
  Finance's to the centavo: MICO PORTE Oct 2026.)
- **IH / IH / MIKE and IH / IH / ERIC** (decided 2026-12-16, rules `inHouseSmTakesSs`): M. Santos (MIKE) and E. Onnagan
  (ERIC) also take the SS share on their in-house customers: computed as IH / SM / SM (IH-SS-SM, AMSI: SS 50% of the base),
  as Finance's sheet does. Other IH / IH / SM customers (MDOS, JKOS…) stay NONE.
- **SM who is also the SS** (decided 2026-12-18, rules `noSmShareWhenSs`, default on): when a line's SM and SS are the same
  agent code (IH / ERIC / ERIC, ERIC / ERIC / ERIC, IH / IH / MIKE computed as IH / MIKE / MIKE…), that agent gets the SS
  share only and no SM share. Finance's Jun–Aug 2026 workbook pays it that way on every such line.
- **SS**: SASI = liters × ₱/L (P&V and SASI, SASI and AMSI). **AMSI** (SASI and AMSI, AMSI) only when the AS isn't paid:
  the SS gets 50% and the SM 10% of the AS's would-be net (at least the floor). A line with an SC code pays no SS / SM.
- **TP / SC**: ₱ per liter × liters, to the TP codename / SC person.
- **Payees are agent codes**: commission is totalled by code; a People record isn't needed. "IH" is in-house: its share
  isn't paid. A blank code with commission owed holds the line.
- Each payout is rounded to centavos; the line total is their sum. **A line with an exception pays nothing**: customer
  not in the list or incomplete, no liters, no SRP (except RM), no rate, unknown or inactive TPF / SC, no payee.
- **Download Excel** (top right of the page) saves the upload and month shown as an .xlsx with two sheets, like the
  page's tabs: **By agent code** (each code's total by commission type, then the month's total) and **Lines** (every
  line with each code's commission, and why a line is on hold). Values, not formulas. **Download PDF** beside it saves
  the same month to print or send: the totals by role and by agent code, then every line in fewer columns (each code
  with its amount under it). Each agent code's lines panel (click the code) has its own **Excel** and **PDF**: only the
  lines that pay that code (as that role), its share of each by commission type, and its total, ready to send to them.
  **Agent names**: wherever an agent code shows (page and files), the name of the person in People with that code or
  alias is shown with it ("JUAN · JUAN DELA CRUZ"; a Name column on By agent code, AS / SS / SM / TP / SC name columns on
  Lines, the name under each code in the PDF, and in the title of an agent's file and of each Account Specialist's block in
  the weekly files). A code that matches nobody shows alone ("not in People" on the page); the file names keep the code.
  Every file leaves out the days to collect, because they reveal the grace period and a file is easily passed on; the
  term is there. Every file ends with **Prepared by** and **Approved by**, each with a line to sign (signature over
  printed name), no date lines, side by side in the middle: under the table on each Excel sheet, and at the end of each
  PDF. The files' titles, and the PDFs' summary figures (Total commission and the rest), are centered too. Each line has a name printed on it (centered), set by Finance or Admin on the Settings page (**Names on downloaded files**). With no Prepared by set,
  it has the name of the account that downloaded the file (the Name an Admin gives the account on the Users page;
  without one, the linked person's name; never the email: with no name, the line is left blank to write on). With no
  Approved by set, that line is left blank for the approver to sign and write their name. The PDFs
  say when they were prepared: the worksheet is computed when read, so later data changes aren't in a file already
  saved. Paying out (by Finance's payout schedule) isn't built yet: this is the month as
  computed.

Checked against Finance's sheet (4,078 rows, 2026-12-02), matching each row to the uploaded June and October reports:
rules, term, liters, SRP, customer channel / structure and total sales agree; on rows Finance didn't edit by hand and
with no TPF / SC, 41 of 42 give Finance's AS / SS / SM amounts (the other is an OPC row where Finance used the Amount).
Differences elsewhere come from Finance's hand edits, the DR ONLY / PREPAID rule and products missing from the
pricelist (open questions 35–39).

## Carrying Finance's work forward to a new upload

Every ERIC6 report repeats the earlier months, so a month is in several uploads. When a deposit collection report is
read (`apps/api/src/worksheet/carry-forward.ts`), each of its lines takes Finance's entries from the **latest earlier
upload with the same invoice line** (`invoiceLineKey`): the worksheet's manual columns (TPF no., SC code, credit
approval, discount flags, SRP override, no price commission, less credit memo, resolved exception, "not the same line")
and the deposit report's adjustments (quantity, amount, exclusion, note). Only Finance's own entries are copied, nothing
is decided. The line shows "carried" (filter *Carried forward*, and the source file in the line's detail), the upload
gets a note with the count, and it is audited (`worksheet.carry-forward`). The entries can be changed afterwards; a
change in one upload isn't copied back to the others. A line whose invoice line changed in ERIC6 doesn't match, so its
entries must be made again.

## Paying out: the payout register

Menu **Pay out → Payouts** (`/payouts`, step 10). Pure rules: `packages/shared/src/commission-payouts.ts`; API:
`apps/api/src/worksheet/payouts.ts` (`commission:lock` to lock or reopen, Finance and Admin). It keeps commission from
being paid twice, and lets Finance pay **agent by agent**.

- **Why it's needed.** The worksheet is computed when read, per upload. Every deposit report repeats the earlier
  months, and a line belongs to the month of its **latest** payment: an invoice part-paid in November and finished in
  December is in November in one upload and in December in the next. Without a record of what was paid, both would pay.
- **Lock agents for payment** (Commission worksheet → *By agent*: tick one, several or all agents → *Lock for
  payment*): saves the chosen agents' **unpaid** shares of the month, as computed now (role, agent code, amount and
  its commission types), as one **payout batch** (`CommissionPayout` + `CommissionPayoutShare`). Agents can be paid
  on different dates, and a month can have many batches: shares that become payable later (late collections, lines
  fixed after being on hold) go in a later batch. Lines on hold owe nothing and aren't saved.
- **An invoice line's share is paid once.** Each share is keyed by the invoice line (`invoiceLineKey`: customer,
  invoice no., invoice date, item, quantity and amount as ERIC6 exports them, the same in every upload) and its role
  (AS, SS, SM, TP, SC). The database refuses a second share with the same key, so neither a later upload, another
  month, another batch nor two locks at once can pay it again.
- **On the worksheet**, each agent shows *Total*, *Paid* and *To pay* (filter *To pay* / *Paid*). A share paid from
  this month keeps the amount that was paid (lock icon), even if the data changed since. A share paid from another
  month isn't paid again here: the line shows "paid <month>" (filter *Paid before*). If the amount or agent computed
  now differs from what was paid, the difference isn't paid (open question 63).
- **Changing a line** (worksheet inputs, or the deposit report's quantity / amount / exclusion): a change that would
  alter a paid share (its agent or amount) is refused; the line is computed with the change first. A change that only
  affects unpaid agents is saved.
- **Reopen** (Payouts page, a batch, with a reason): deletes the batch and its shares, so they can be paid again and
  their lines changed. Audited (`payout.lock` / `payout.reopen`). Only for a batch that wasn't paid out (open
  question 65).
- **Uploads.** A deposit report covering a month with payout batches gets a warning when read. Deleting the upload a
  batch was locked from keeps the batch and its shares.
- **Weekly payout of Account Specialists** (Commission worksheet → *Weekly (AS)* tab, open questions 9 and 67): AS are paid weekly,
  Monday to Sunday, **by collection date** (the OR/CR date). The week shows each AS's unpaid AS commission on lines
  collected that week, from every month of the upload; it opens on the latest full week the upload covers, and warns
  when the upload doesn't reach the week's Sunday yet. *Also pay earlier unpaid collections from* adds lines collected
  before the week that are still unpaid (fixed after being on hold, or missed), shown apart. Ticking Account
  Specialists and *Lock for payment* saves a **weekly payout batch** (the week and the earliest collection date are
  kept on it; each share keeps its line's month). Its Excel export starts with Finance's WEEKLY COMMISSION sheet: one
  block per Account Specialist (invoice, customer, class, product, collected, volume, selling price, total sales,
  volume rate and commission, SRP, overprice, price rate and commission, total P&V, less TP, floor top-up, net), a
  grand total, Prepared by (who locked it) and Noted by. SS, RSR, SM and SC are paid monthly and TP on the 15th,
  all locked from a month of the worksheet (By agent tab). Account Specialists **can't** be locked from a month: their
  rows can't be ticked on the By agent tab and the API refuses it (`WEEKLY_PAID_ROLES`). Clicking an Account Specialist
  on the Weekly (AS) tab lists their lines for the week (to pay, paid, on hold and why). *Download Excel* / *Download PDF*
  on the tab (`GET /commission-payouts/weekly/export.xlsx|.pdf`, `worksheet/weekly-export.ts`), and *Excel* / *PDF* in an
  Account Specialist's lines panel (with `code`), save the week before or after locking, in the same WEEKLY COMMISSION
  layout: each Account Specialist's lines collected in the range, **to pay and already paid** (a Status column), their
  totals, then To pay / Already paid / Grand total. Lines on hold pay nothing and aren't listed; actual days are left out.
  They end like the worksheet files with Prepared by and Approved by (the names from Settings). The Payouts page is the register
  (By month, payout batches, export, reopen); nothing is locked there. The same share can't be paid by a weekly and a monthly batch: one payment per invoice line and role.
- **Possibly paid before.** ERIC6 may show the same invoice line with different details in a later upload (customer
  renamed, quantity or amount corrected), so its key changes. If a share was paid on a line with the **same invoice no.,
  item and role** whose line isn't in the upload any more, that role is **held** on the matching line ("possibly paid",
  filter *Possibly paid*) instead of being paid. Finance checks it and clicks *Not the same line: pay it*
  (`paidBeforeCleared`), or leaves it held.
- **By month** (Payouts page): every month of an upload with what is owed, paid and left to pay, the agents paid and to
  pay, and the lines on hold or possibly paid; *Not finished* shows only months with something left. A month links to
  the worksheet. It computes the whole upload, so it takes a few seconds.
- **Export**: the Payouts page downloads a batch as Excel (totals by agent, and every share).

## 1. When commission is earned

- Commission is earned only when the **whole invoice** is collected, not line by line.
- Only **cleared** payments count. Post-dated checks that haven't cleared and bounced checks don't.
- The **recognition date** is the cleared date of the payment that completes full collection, i.e. the last check or cash payment. Payments after that don't move the date.
- An invoice that isn't fully collected is `PENDING_COLLECTION` and pays nothing yet.
- The invoice total is the exported `Invoice Total` if present. Otherwise it is the sum of qty × unit price over the invoice's lines.
  See open question 12 (VAT and tolerance).

## 2. Term bucket

Buckets are COD (0), 30, 60, 90, 120 and "beyond 120".

1. **Actual days** = recognition date − invoice date, in calendar days.
2. If actual days ≤ stated term + **grace (12 days)**, use the **stated** term's bucket.
3. Otherwise, use the smallest bucket where actual days ≤ bucket days + grace. If none fits, use **beyond 120**.

**[CONFIRMED]** Grace = 12 days flat is exactly what Finance's workbook uses (its day→bucket lookup breaks
at 12/42/72/102/132 — each is stated term + 12). This was previously an assumption; it's now verified against
Finance's own table, not guessed.

**[NEW]** The raw ERIC6 sales report (`Page 1` in Finance's deposit/collection file) has **no payment-terms
column at all**. The Collection import doesn't require `statedTermDays` — if it's absent, the line is held as
`UNMAPPED_STATED_TERM` (status `EXCEPTION`, pays ₱0) instead of rejecting the whole row at import time. Where
the real stated term should come from for a raw-report import is still open — see open question 23.

| Stated term | Collected on day | Bucket |
|---|---|---|
| 30 | 42 | 30 days |
| 30 | 43 | 60 days |
| COD | 12 / 13 | COD / 30 days |
| 120 | 132 / 133 | 120 days / beyond 120 |

The grace days, the bucket limits and the mapping from stated ERIC6 terms to buckets are settings. A stated term
that isn't in the mapping (e.g. 45 days) raises the exception `UNMAPPED_STATED_TERM` (open question 14).

## 3. Pricing type

- **Standard**: sold at or above the pricelist price (SRP), or below it with an **approved standard discount**.
- **Non-Standard**: sold below SRP without an approved discount.
- **RM (Raw Material) is always Non-Standard.** It doesn't need an SRP.
- A missing SRP on any other channel raises the exception `MISSING_PRICELIST_PRICE`.
- The SRP comes from the export if it is there. Otherwise it is looked up in the pricelist effective on the invoice date.

**[CONFIRMED]** This matches Finance's workbook exactly: Standard/Non-Standard is a *computed* classification
(selling price vs. SRP), and RM is hardcoded to always Non-Standard regardless of price.

**[NEW]** Finance's "approved discount" isn't one flag — it's **distinct categories**, each with its own
percentage, that can stack: `DR ONLY (6%)`, `PREPAID (3%)`, `FCL (1.5%)`, `REGULAR FCL (3%)`. (The sheet
also had `MOQ (1.5%)`; Finance dropped it in the 2026-12 commission meeting.) Our
single `approvedStandardDiscount` boolean can't represent this. See open question 20.

**[NEW]** Finance's `Pricelist` sheet carries a **separate SRP per channel** (EU/DL/DR/TB/PL/RM), each with
PER PKG and PER LITER prices, plus one more general SRP column — not one flat price per product. Our
`PricelistItem` model has exactly one `price` per product per pricelist. See open question 21.

## 4. Volume Commission (₱ per liter)

Amount = liters × rate, rounded to centavos (half-up). Example: `900.00 L × ₱3.50/L = ₱3,150.00 (EU, Standard, 30 days)`.

| Term | Standard EU/DL | Standard DR/TB/PL | Non-Std EU/DL | Non-Std DR/TB/PL/RM |
|---|---|---|---|---|
| COD | 4.00 | 2.00 | 2.00 | 1.00 |
| 30 | 3.50 | 1.75 | 1.50 | 0.75 |
| 60 | 3.00 | 1.50 | 1.00 | 0.50 |
| 90 | 2.50 | 1.25 | 0.50 | 0.25 |
| 120 | 2.00 | 1.00 | 0.25 | 0.125 |
| beyond 120 | **FORFEIT (₱0, shown with explanation)** | **FORFEIT (₱0, shown with explanation)** | 0.25 | 0.125 |

The rates are stored per channel, not per channel group, so regrouping is a data change.

**[CONFIRMED]** All of the above, including the Standard/Non-Standard split, matches Finance's workbook
rate-for-rate. One correction from this review: Standard beyond 120 days is a deliberate, **known** forfeit in
Finance's own table (the cell is intentionally blank), not an undefined rate someone forgot to fill in. It
should be configured as a `FORFEIT` rate table entry (paying ₱0 with an explanation), the same way Price
Commission beyond 120 already is — **not** left absent to raise `UNDEFINED_RATE`, which implies something is
broken and needs fixing. Non-Standard correctly never forfeits; it stays flat at the 120-day rate forever.

## 5. Price Commission

- **Applies to EU only** (`priceCommissionChannels` setting; adding `TB` is the flag in open question 1).
- Only when the line sold **above** SRP: overprice = unit price − SRP.
- Amount = overprice × qty × rate. Example: `Overprice ₱50.00 × 50.00 qty × 80% = ₱2,000.00 (EU, 30 days)`.

| Term | COD | 30 | 60 | 90 | 120 | beyond 120 |
|---|---|---|---|---|---|---|
| Rate | 80% | 80% | 60% | 40% | 20% | **forfeited** (₱0, shown with explanation) |

**[CONFIRMED]** This exact rate schedule (80/80/80/60/40/20/0 across Prepaid/COD/30/60/90/120/beyond-120) is
in Finance's workbook. Note it's the same rate regardless of channel — only *eligibility* for Price Commission
is channel-gated (open question 1), the rate itself isn't.

## 6. Exceptions: held, never guessed

| Code | Meaning |
|---|---|
| `UNDEFINED_RATE` | No rate is defined for that channel, pricing type, bucket and date (e.g. Standard beyond 120) |
| `MISSING_PRICELIST_PRICE` | No SRP for the product on the invoice date |
| `UNKNOWN_CHANNEL` | The channel isn't EU/DL/DR/TB/RM |
| `UNMAPPED_STATED_TERM` | The stated term isn't mapped to a bucket |
| `MISSING_PAYEE` | No AS on the line |
| `NEGATIVE_QTY` | Return or credit memo (open question 10) |
| `OVERLAPPING_EFFECTIVE_RATES` | Two rate versions cover the same date |
| `INVALID_INVOICE_TOTAL` | The invoice total is ≤ 0, or the lines disagree on it |

A line with any exception pays **nothing**, even if one of its components could have been computed.
Fix the data, then recompute the draft run.

## 7. Rates are effective-dated

- Each rate table, pricelist and engine setting has an effective-from date (and optionally an effective-to date).
- Rates are chosen by **invoice date** by default (`rateDateBasis`, open question 13).
- Each run stores the full RuleSet it used (`rulesetSnapshot`) and its hash, so a past period always recomputes the same way.
- A rate version used by an approved or locked run can't be edited. Create a new version instead.

## 8. Runs and finalizing (no approval step)

- A run includes:
  - every line **recognized** within [period start, period end], computed or held as an exception
  - every line invoiced on or before the period end that is still pending collection
- Payments cleared after the period end are ignored.
- Lines already paid in a locked run of the same type are skipped.
- Workflow is **Draft → Locked**. There is no separate submit/approve step — Finance (or Admin) sees
  the actual computed commission the moment a run is computed (`DRAFT`), and finalizes it directly
  by locking it. SSD and VP no longer have a reviewer role in this workflow.
  - A run isn't visible to the people it pays (AS/SS/SM/RSR/...) until it's `LOCKED` — there's no
    intermediate "approved, not yet locked" preview anymore.
  - Locked runs can't be edited, but **can be deleted** (`DELETE /compute-runs/:id`, `runs:create`) —
    there's no DB-level immutability guard anymore. Deleting a run removes all of its result lines
    and commission components. Deleting a **committed** import (`DELETE /imports/:id`, `imports:write`)
    cascades the same way: every sales/collection line it created is removed, and so is every result
    line of any run — including locked ones — that was computed from them. Neither is reversible; the
    audit log records that the delete happened, not the amounts that existed before it.

## 9. Money

All money, liters and rates are decimals (`NUMERIC(18,4)` in the database, `decimal.js` in code), never floating point.
Each component is rounded to centavos half-up, and totals are sums of the rounded components, so statements foot.
