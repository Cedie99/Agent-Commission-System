# CLAUDE.md: Agent Commission Computation System (Oracle Petroleum)

Internal web app. Finance uploads ERIC6 (Jupiter Systems)'s raw deposit collection report (the `Page 1` sheet, Excel/CSV,
no API) and the app generates Finance's monthly sheet from it (e.g. `JUNE 2026`), cell for cell: see
`packages/shared/src/collection-report.ts` and "Import: the deposit collection report" in `docs/commission-rules.md`.
Commission is computed by the **commission worksheet** (Finance's `Commission Computation` sheet) from that report plus
Finance's commission master data: see "The commission worksheet" in `docs/commission-rules.md`. The older engine
(`packages/engine`, compute runs, rates, statements; described below) is **hidden from the menu**: it predates the
report and its code and tables are kept until statements and a payout register are rebuilt on top of the worksheet.
Currency is PHP (₱), volumes are liters.

Business rules: `docs/commission-rules.md`. Unanswered questions: `docs/open-questions.md`. **Never invent
answers to open questions.** Keep them configurable and raise an EXCEPTION when a rule is undefined.

## Layout (pnpm monorepo)

```
packages/shared   enums, money helpers (D, formatPHP), Zod DTOs, roles/permissions. Used by api, web and engine
packages/engine   PURE commission engine + Vitest (test/golden/ = Finance hand-computed cases)
apps/api          NestJS + Prisma + PostgreSQL + pg-boss. prisma/ (schema, migrations, seed), scripts/ (samples, smoke)
apps/web          React + Vite + TanStack Router/Query/Table + Tailwind v4 + hand-rolled shadcn-style ui/
docs/             rules and open questions
samples/          sample raw ERIC6 deposit collection reports (`Page 1` format)
```

## Non-negotiable rules

1. **Money, liters and rates are `Decimal`, never JS numbers.**
   - Construct with `D('3.50')` from `@ocs/shared` (numbers are a type error *and* a runtime error).
   - Spreadsheet cells go through `D.fromExcel()` only.
   - DB columns are `Decimal @db.Decimal(18,4)`. Wire format (JSON) is a string. Prisma ↔ engine conversion is in `apps/api/src/common/convert.ts`.
   - Round with `roundMoney()` (2 dp, half-up) at the component level. Totals are sums of rounded components.
   - ESLint bans `parseFloat`, `.toNumber()`, `Math.round`, `D(1.5)`, `new Decimal(1.5)` and `isPositive()` (it is TRUE for zero in decimal.js; use `gt(0)`).
2. **The engine is pure.**
   - `packages/engine/src` must not import Prisma, Nest, pg, zod, node:* or anything with IO (ESLint enforces this).
   - The API resolves a `RuleSet` (`apps/api/src/rates/ruleset.resolver.ts`) and passes it in with the data. Results come out.
   - Every component carries a human-readable `explanation` that traces the peso.
   - Undefined rate, missing SRP or unknown channel → `EXCEPTION`, never a guessed number.
3. **The grace period is confidential.**
   - It must never reach an agent-facing response or screen. That includes `actualDays`, which reveals it.
   - `explanation` text must not mention grace or actual days. Put that reasoning in `internalNotes`.
   - `RedactionInterceptor` (`apps/api/src/common/redaction.ts`) strips `graceDays`, `actualDays`, `internalNotes`, `rulesetSnapshot` and `isConfidential` settings for every role outside `CONFIDENTIAL_VIEWER_ROLES` (ADMIN, FINANCE). It is a whitelist.
   - Tests cover this: `apps/api/test/redaction.test.ts`, the engine confidentiality tests, and the smoke test.
4. **Rates are effective-dated, and runs snapshot their RuleSet.**
   - Never edit a rate version used by a LOCKED run. Create a new version.
   - There is no approval step: a run goes `DRAFT → LOCKED` directly (Finance/Admin via `runs:lock`); Finance already sees a `DRAFT` run's real computed totals.
   - LOCKED runs can't be *edited* in place — but committed imports and locked runs **can be deleted** (by design; `imports:write` / `runs:create`), which cascades away everything computed from them, including from other runs. There is no DB-level immutability guard anymore. `AuditLog` is still append-only: a delete is recorded, not reversible, and doesn't preserve what was deleted.
5. **Every write is audited.**
   - `AuditInterceptor` logs all POST/PUT/PATCH/DELETE.
   - Services also call `AuditService.log()` with before/after for domain events.

## Commands

```bash
pnpm install
pnpm db:migrate          # prisma migrate dev (apps/api/.env → DATABASE_URL)
pnpm db:seed             # roles, users, sample master data, rate tables, engine settings
pnpm db:reset            # drop + migrate + seed (dev only)
pnpm dev                 # builds packages, then runs tsup --watch, Nest (:3000) and Vite (:5173) in parallel
pnpm test                # shared + engine + api unit tests (Vitest)
pnpm lint                # ESLint incl. money and engine-purity rules
pnpm samples             # regenerate /samples
pnpm --filter @ocs/api smoke   # end-to-end check against a running API on a freshly reset DB
```

- Engine only: `pnpm --filter @ocs/engine test` (or `test:watch`).
- Golden cases: drop JSON/CSV into `packages/engine/test/golden/cases/` (format in its README).

Dev logins (password `SEED_DEFAULT_PASSWORD`, default `ChangeMe123!`): `admin@ocs.local` (every page), `finance@ocs.local`,
`ssd@ocs.local` (Sales Support: only the price lists), `vp@ocs.local`, `as1@ocs.local` (AS-001), `ss1@ocs.local` (SS-001, Sales team) and `rsr1@ocs.local`
(RSR-001, RSR team). The last three have an empty dashboard for now (their menu: Dashboard, My weeks, Statements);
`GET /my-commission` still returns only their own commission.

## Conventions

- Shared enums live in `packages/shared/src/enums.ts` **and** `apps/api/prisma/schema.prisma`. `apps/api/test/enum-sync.test.ts` fails if they drift.
- The sidebar (`NAV` in `components/app/app-shell.tsx`) follows the commission workflow: 1 Set up (master data, people,
  customers, pricelists, rules, TP & SC), 2 Every month (deposit report, commission worksheet), 3 Pay out (Payouts;
  statements and payments listed as "soon"), then Reference and Admin. Each item is tagged with its step number; put a new page in its stage.
- Roles and permissions: `PERMISSIONS` in `packages/shared/src/roles.ts`, used by `@RequirePermission()` in the API and by `can()` in the web nav.
  Admin has every permission. **Sales Support (SSD) has only `pricelists:read` / `pricelists:write`**: the Channel pricelists
  and Price Lists pages (versions and items, the ERIC6 import, correcting a saved price); it has no dashboard and starts on
  the first page it may open (`firstAllowedPage` in `app-shell.tsx`). `/imports` routes check the import's type
  (`importPermission`: PRICELIST → `pricelists:*`, the deposit report → `imports:*`) with `assertPermission`
  (`common/auth.ts`); `@RequirePermission([...])` with a list lets any of them through first. Tests: `roles.test.ts`, `permissions.test.ts`.
- Sign-in accounts: the Admin dashboard and the Users page (both use `components/app/user-dialogs.tsx`) / `apps/api/src/users` (Admin only).
  An account has an optional name (shown after signing in; Prepared by on downloaded worksheet files when Settings names no one) and is
  **Admin, Finance or Sales Support only**, one role per account (the Role dropdown; `ACCOUNT_ROLES` in `roles.ts`, widest first:
  each opens everything the next one does; the DTO refuses any other role, or two). Accounts aren't
  linked to People: there's no Linked person box, and saving an older linked account unlinks it (an older account's
  other roles are shown and dropped on save; one with several account roles opens with the widest). An Admin can't remove Admin from, or disable or delete, their own account (`users/rules.ts`).
  **Deleting** (`DELETE /users/:id`) is a soft delete: `User.deletedAt` is set, roles removed, the account leaves the list and
  can't sign in, and `AuthGuard` refuses its open session at the next request (it checks every request that the account is
  active and not deleted, so disabling is immediate too). The row stays so the history (uploads, locks, audit log) still shows
  its email; adding a user with the same email brings it back (`restore`, audited as `user.create`).
  The seed still creates the Sales and RSR team dev logins below, for the hidden agent view and the smoke test.
- Colors: the web theme (`apps/web/src/index.css`) uses the login page's palette: brand green (`primary`, `brand`,
  `brand-deep`), `gold` accents, near-black text. Use those tokens, not hex values; red/amber/green stay for status only.
- Calendar dates are `'YYYY-MM-DD'` strings in the engine and on the wire, and `@db.Date` in the DB. Don't do timezone math.
- After changing `packages/shared` or `packages/engine`, rebuild (`pnpm build:packages`), or keep `pnpm dev` running (tsup watch). The API consumes `dist/`.
- Long work (import validation, run computation) runs in pg-boss jobs (`apps/api/src/jobs`). The UI polls status.
- Imports: SALES and COLLECTIONS (Deposit report page, `/imports`) and PRICELIST (Price Lists page: the ERIC6 "Price List Item" .xlsm
  export, two header rows, ~46,000 rows). Both pages share the preview and history in `components/app/import-review.tsx`.
  Workbooks are streamed (`readWorkbookRows` in `imports/parse.ts`), falling back to ExcelJS's in-memory reader when a
  file can't be streamed. Price list rows go to `ErpPriceListItem` with ERIC6's 5 decimal places (`Decimal(18,5)`, the
  one exception to 4 dp). They are reference data only: the SRP still comes from `Pricelist` (open questions #24–#28, #43, #44).
  Re-imports (`planPriceListRows`): an item already saved with a new effective date is UPDATED and added as a new
  version (earlier versions are never overwritten); the same date with different values is UPDATED and replaces that
  row; identical rows are skipped; items not saved yet are NEW.
  Saved prices are filtered by group (`rates/price-list-groups.ts`): read from the list names, never a list of names in code;
  every list is in exactly one group (a product line, a list with its DRO copy, or on its own). The Group and Price list
  boxes are searchable (`components/ui/search-select.tsx`).
  Saved prices can be corrected by hand (`PUT /rates/erp-price-lists/items/:id/price`, `pricelists:write`): only the unit price,
  refused if the saved price changed meanwhile, with before/after in `AuditLog`, which is also where the "Edited" mark
  comes from (`rates/erp-prices.ts`).
  Never commit a real ERIC6 export: they hold customer price lists and staff names.
- Commission master data (menu "1 Set up"; "Master data" in `docs/commission-rules.md`): Finance's commission
  workbook is uploaded on the Master data import page (`apps/api/src/master-data`, MASTER_DATA batches, its own upload
  limit `MASTER_UPLOAD_MAX_MB`, default 100). Parsers are pure, in `packages/shared/src/master-data.ts`; staged rows go to
  `MasterDataRow` until Finance commits. Customers are `CustomerAccount` + effective-dated `CustomerAccountVersion`
  (old `Customer`/`Product`/`Pricelist`/`RateTable` stay for the hidden engine); the channel pricelist is
  `ChannelPricelist` (an upload can be deleted: `DELETE /master-data/imports/:id` removes what its commit saved;
  after the first upload the app is the master: Finance adds a pricelist version from a date, copied from another, and
  adds / changes / removes its items in the app, `pricelistItemFromInput` in `master-data.ts`); the rules are versioned JSON in `CommissionRuleVersion` (`packages/shared/src/commission-rules.ts`,
  seeded from Finance's Commission Reference); TPF and SC are `TpfAgreement` / `SpecialCommission`. Agent codes
  (Finance's nicknames, "IH" = in-house) are matched to `Person` by code or alias; never commit Finance's workbook.
- Commission worksheet (menu "2 Every month", `commission:read` / `commission:write`, Finance and Admin only: it shows
  actual days): Finance's Commission Computation sheet, computed on read from a month of a deposit collection upload
  and the master data. Pure math in `packages/shared/src/commission-worksheet.ts` (tests reproduce workbook rows);
  API `apps/api/src/worksheet`. Finance's manual columns per line (TPF no., SC code, credit approval, discount flags, SRP
  override, no price commission, less credit memo, exception resolved with a reason) are columns on `CollectionReportLine`.
  Payees are agent codes (People records optional); "IH" is never paid. The page and its files show each code with the
  name of the person in People with that code or alias (`agentNames` in the worksheet and weekly views).
  **Download Excel / Download PDF** (`GET /commission-worksheet/export.xlsx|.pdf`, `worksheet/worksheet-export.ts`,
  `worksheet/worksheet-pdf.ts`): the upload and month shown (totals by agent code, then every line); with `role` + `code`,
  only that agent code's lines and total (the Excel / PDF buttons in an agent code's lines panel). PDFs are made with
  pdfmake (`common/pdf.ts`, A4 landscape, its own Roboto font for the ₱ sign; it may read no other file or URL). The files
  leave out actual days (a file gets passed on). Every file ends with "Prepared by" / "Approved by" lines to sign
  (`signatures()` in `common/pdf.ts`, `addSignatures()` in `common/xlsx.ts`; no date lines), each with the name saved on
  the Settings page ("Names on downloaded files", `GET/PUT /settings/file-signatures`, one `EngineSetting` row with key
  `fileSignatures`; `settings/file-signatures.ts`). Real names live in the database only, never in code (the repo is
  public). With no Prepared by saved, it carries the downloading account's name (`accountName()` in `users/rules.ts`:
  `User.name`, else the linked person's name; never the email, the line is left blank instead); with no Approved by
  saved, that line is left blank.
- Payout register (menu "3 Pay out → Payouts", `commission:lock` to lock / reopen): Finance locks **agents** for payment
  from a month of the worksheet (By agent tab), as payout batches; their unpaid shares are saved (`CommissionPayout` /
  `CommissionPayoutShare`). A share is keyed by the invoice line (`invoiceLineKey`, the same in every upload) and role,
  **unique in the DB**: an invoice line's share is never paid twice, from any upload, month or batch. Pure rules in
  `packages/shared/src/commission-payouts.ts`; API `apps/api/src/worksheet/payouts.ts`. A change to a line that would
  alter a paid share is refused (worksheet inputs and deposit report adjustments); reopening a batch deletes it, with a
  reason, audited. A paid share on the same invoice no. + item + role whose line left the upload holds the matching line
  ("possibly paid") until Finance confirms (`paidBeforeCleared`). The Payouts page's By month view shows each month's
  paid / to pay. Account Specialists are paid **weekly**, never from a month (worksheet → Weekly (AS) tab,
  `components/app/weekly-payout.tsx`, `POST /commission-payouts/weekly`; `WEEKLY_PAID_ROLES` refuses them in a month lock):
  Monday to Sunday by collection (OR/CR) date, across months; a weekly batch keeps its week (`periodStart`/`periodEnd`)
  and each share its line's month and a snapshot for the WEEKLY COMMISSION export. The Weekly (AS) tab and an AS's lines
  panel download the week as Excel / PDF (`worksheet/weekly-export.ts`, `weeklyFileAgents`: to pay and already paid), with the
  worksheet files' helpers and Prepared by / Approved by. Open questions 63–67.
- Carry forward (`apps/api/src/worksheet/carry-forward.ts`): when a deposit report is read, each line copies Finance's
  manual columns and adjustments from the latest earlier upload with the same `invoiceLineKey` (`carriedFromBatchId`).
  A new manual column on `CollectionReportLine` must be added there too.
- When adding an engine rule: add tests first (including grace/edge cases), keep explanations agent-safe, and bump `ENGINE_VERSION`.

## Not built yet (stubs/placeholders)

- Statements and payments on top of the payout register (a payout batch can be exported to Excel; nothing marks it as
  disbursed yet). Compute Runs, Rates, Exceptions, Statements and Ledgers (the old engine) stay hidden.

- SP_MONTHLY components (SASI, AMSI, NOVI, Chemical, RSR)
- Statements (per agent, from the payout register)
- Ledgers (SalesBond, Penalty, TPArrangement, VouchFund: tables only)
- Microsoft Entra SSO (TODOs in `common/auth.ts` and `auth.module.ts`)
- SM/NSM team visibility
- A dashboard for Sales and RSR team members (theirs is empty for now; `GET /my-commission` and its tests remain)
- Self-service password change and "forgot password" (Admin changes passwords from the Admin dashboard or the Users page)
