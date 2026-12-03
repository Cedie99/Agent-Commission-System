# CLAUDE.md: Agent Commission Computation System (Oracle Petroleum)

Internal web app. Finance uploads ERIC6 (Jupiter Systems)'s raw deposit collection report (the `Page 1` sheet, Excel/CSV,
no API) and the app generates Finance's monthly sheet from it (e.g. `JUNE 2026`), cell for cell: see
`packages/shared/src/collection-report.ts` and "Import: the deposit collection report" in `docs/commission-rules.md`.
Commission computation (below) is **hidden from the menu for now**: the report doesn't carry the channel/product/payee
data it needs. Its code and tables are kept for when it's rebuilt on top of the report. That part computes
commissions for Account Specialists and Sales Personnel and (later) produces statements and a payout register.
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

Dev logins (password `SEED_DEFAULT_PASSWORD`, default `ChangeMe123!`): `admin@ocs.local`, `finance@ocs.local`,
`ssd@ocs.local`, `vp@ocs.local`, `as1@ocs.local` (AS-001), `ss1@ocs.local` (SS-001, Sales team) and `rsr1@ocs.local`
(RSR-001, RSR team). The last three have an empty dashboard for now (their menu: Dashboard, My weeks, Statements);
`GET /my-commission` still returns only their own commission.

## Conventions

- Shared enums live in `packages/shared/src/enums.ts` **and** `apps/api/prisma/schema.prisma`. `apps/api/test/enum-sync.test.ts` fails if they drift.
- Roles and permissions: `PERMISSIONS` in `packages/shared/src/roles.ts`, used by `@RequirePermission()` in the API and by `can()` in the web nav.
- Sign-in accounts: the Admin dashboard and the Users page (both use `components/app/user-dialogs.tsx`) / `apps/api/src/users` (Admin only). Sales and RSR team accounts must be linked to a
  person in People, and an Admin can't remove Admin from, or disable, their own account (`users/rules.ts`).
- Colors: the web theme (`apps/web/src/index.css`) uses the login page's palette: brand green (`primary`, `brand`,
  `brand-deep`), `gold` accents, near-black text. Use those tokens, not hex values; red/amber/green stay for status only.
- Calendar dates are `'YYYY-MM-DD'` strings in the engine and on the wire, and `@db.Date` in the DB. Don't do timezone math.
- After changing `packages/shared` or `packages/engine`, rebuild (`pnpm build:packages`), or keep `pnpm dev` running (tsup watch). The API consumes `dist/`.
- Long work (import validation, run computation) runs in pg-boss jobs (`apps/api/src/jobs`). The UI polls status.
- Imports: SALES and COLLECTIONS (Imports page) and PRICELIST (Price Lists page: the ERIC6 "Price List Item" .xlsm
  export, two header rows, ~46,000 rows). Both pages share the preview and history in `components/app/import-review.tsx`.
  Workbooks are streamed (`readWorkbookRows` in `imports/parse.ts`), falling back to ExcelJS's in-memory reader when a
  file can't be streamed. Price list rows go to `ErpPriceListItem` with ERIC6's 5 decimal places (`Decimal(18,5)`, the
  one exception to 4 dp). They are reference data only: the SRP still comes from `Pricelist` (open questions #24–#30).
  Re-imports (`planPriceListRows`): an item already saved with a new effective date is UPDATED and added as a new
  version (earlier versions are never overwritten); the same date with different values is UPDATED and replaces that
  row; identical rows are skipped; items not saved yet are NEW.
  Saved prices are filtered by group (`rates/price-list-groups.ts`): read from the list names, never a list of names in code.
  Saved prices can be corrected by hand (`PUT /rates/erp-price-lists/items/:id/price`, `rates:write`): only the unit price,
  refused if the saved price changed meanwhile, with before/after in `AuditLog`, which is also where the "Edited" mark
  comes from (`rates/erp-prices.ts`).
  Never commit a real ERIC6 export: they hold customer price lists and staff names.
- When adding an engine rule: add tests first (including grace/edge cases), keep explanations agent-safe, and bump `ENGINE_VERSION`.

## Not built yet (stubs/placeholders)

- Commission on top of the deposit collection report (Compute Runs, Rates, Exceptions, Statements, Ledgers are hidden;
  the Customers and Products pages/APIs and the People page were removed — `/people` stays for linking sign-in accounts)

- SP_MONTHLY components (SASI, AMSI, NOVI, Chemical, RSR)
- Statements and payout register
- Ledgers (SalesBond, Penalty, TPArrangement, VouchFund: tables only)
- Microsoft Entra SSO (TODOs in `common/auth.ts` and `auth.module.ts`)
- SM/NSM team visibility
- A dashboard for Sales and RSR team members (theirs is empty for now; `GET /my-commission` and its tests remain)
- Self-service password change and "forgot password" (Admin changes passwords from the Admin dashboard or the Users page)
