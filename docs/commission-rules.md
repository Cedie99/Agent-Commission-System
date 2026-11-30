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

**[CONFIRMED]** A person's role (AS/SS/SM/...) is **nominal, not a restriction on who they can be
assigned as.** Finance's `JUNE 2026` sheet shows the same real person acting as AS on one customer,
SS on another, and SM on a third — e.g. "Joyce Mejarito" and "Mdos" each appear in all three
columns across different rows. `Customer.asId`/`ssId`/`smId` already allow any `Person` in any
slot, independently per customer — there's no code-level constraint tying a person to one role.
`GET /my-commission` sums whatever a person is owed across *every* run type they appear as payee
in (not just the run type implied by their nominal `Person.role`), so someone who's AS on some
accounts and SS on others sees both.

**[CONFIRMED, not yet implemented]** Finance's workbook gives concrete SASI/AMSI percentages, read off the
`Commission Reference` sheet (same rows as the Volume Commission table above — these don't vary by term):

| | EU | DL | DR | TB | PL | RM |
|---|---|---|---|---|---|---|
| SASI (SS's override on AS's *Volume* Commission) | 50% | 50% | 25% | 25% | 25% | 10% |

| | Flat rate |
|---|---|
| AMSI paid to SS (override on AS's *Volume + Price* Commission) | 50% |
| AMSI paid to SM (override on AS's *Volume + Price* Commission) | 10% |

The SM figure reads, from the column layout, as 10% of the **same base** as SS's 50% (i.e. parallel overrides
on the AS's total, not 10% of the SS's AMSI) — but that's inferred from the sheet's column grouping, not a
traced formula. **Still needs Finance confirmation before this goes into the engine** — see open question 4.

The AS is taken from the customer master when the invoice is imported. An `AS Code` column in the export overrides it.
That value is then **frozen on the invoice line**, so later changes to the customer master don't change past results.

## Import: one Collection import

There is a single import (`ImportType.COLLECTIONS` in the API, "Collection import" in the UI), not separate
Sales and Collection imports. The real raw ERP export (`Page 1` of Finance's deposit/collection workbook)
already carries sales fields (`Customer Name`, `Invoice No.`, `Item Number`, `Item Description`, `Quantity`,
`Amount`) and collection fields (`OR/CR Date`, `OR No.`) on the same row, so one upload creates both
`SalesInvoiceLine`s and their `Collection`s.

- **AS/SS/SM** come from the export's `Salesman` column, split on `/` into three names (e.g. "In House/ In
  House/ M. Santos" → AS, SS, SM). Each name is matched against `Person.fullName` or `Person.aliases`
  (case-insensitive). A name that matches no one (commonly "In House" — Finance's placeholder for "no
  specific person") is treated as **not provided**, falling through to the Customer master's `asId`/`ssId`/
  `smId`, exactly like an absent `AS Code` column — it is never forced to null over a Customer master
  default. An ambiguous match (two People share the same name/alias) is a row error, same severity as an
  unknown customer or product code. An explicit `AS Code`/`SS Code`/`SM Code` column, if mapped, still wins
  over the `Salesman` split. `Person.aliases` exists specifically so `fullName` can stay a real name while
  still matching the ERP's abbreviated `Salesman` tokens (e.g. "M. Santos", "Mdos").
- **Liters** are derived from `Item Description`, transcribed verbatim from Finance's `<MONTH>` sheet's
  `Packaging`/`Volume` columns (`packages/shared/src/packaging.ts`: `PACKAGING_TOKENS` is the sheet's token
  list in search order, `PACKAGING_MULTIPLIERS` is the `Volume` column's token → multiplier table). A
  description that matches no known token (or matches one of the three tokens the original sheet's `Volume`
  formula never had a branch for — `6X2KG`, `24X650ML`, `24X250ML`, a gap in Finance's own sheet, not a bug
  introduced here) holds the line as an import error rather than guessing a number. An explicit `Liters`
  column, if mapped, always wins over this lookup.
- **Collections** are derived at commit time, one per invoice, from the rows that have both an OR / CR No.
  and an OR / CR Date mapped and present: amount = Σ(qty × unit price) over that invoice's lines in the file
  (i.e. the file's one row-per-line always represents full collection of the invoice, never a partial
  payment), cleared date = paid date = that OR / CR Date. An invoice with neither column populated gets no
  Collection at all — it stays `PENDING_COLLECTION` until a later import supplies them. The raw report has no
  way to represent a partial payment, a bounced check or a post-dated check that hasn't cleared yet (open
  question 23) — those are no longer distinct import-time states; they all collapse to "not yet collected."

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

**[NEW]** Finance's "approved discount" isn't one flag — it's **five distinct categories**, each with its own
percentage, that can stack: `DR ONLY (6%)`, `PREPAID (3%)`, `MOQ (1.5%)`, `FCL (1.5%)`, `REGULAR FCL (3%)`. Our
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
