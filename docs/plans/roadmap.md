# Open Fin v1 roadmap

Goal: a self-hosted personal finance app, built as an original product (see
`docs/ARCHITECTURE.md`) with its own name, design, wording and category tree.

Owner priorities, in order:

1. **Spending tracking and extensive reports, categories, tags, automatic rules.**
2. **Bank connections**, especially RBC and other Canadian banks.
3. Planning features (recurring bills and income, monthly plan, goals) and the rest.

Deferred on purpose, recorded in "Deferred" below and not built in v1: **investments, asset
management (property, vehicles and other valued assets), tax functionality.**

Behaviour references are in `docs/research/`: `01`–`03` from public documentation, `04`
technical landscape, `05`–`07` observations of a live account, `08` Canadian bank connections.
Where a research note and this roadmap disagree, the roadmap wins.

Every feature is one pull request (or sequential parts), squash-merged to `main` after an
independent review. Size budget: about 1,500 changed lines per PR, not counting generated files
(lockfile, `components/ui/*`, `routeTree.gen.ts`, `drizzle/meta/*`).

## Product vocabulary

| Section (nav) | Purpose | Route |
|---|---|---|
| Overview | Customisable cards summarising everything | `/` |
| Transactions | The register across all accounts | `/transactions` |
| Spending | Where the money went this month and how that compares | `/spending` |
| Reports | Spending, income, net income, over time, comparisons, saved reports | `/reports` |
| Trackers | Watch spending for chosen categories, payees or tags against a target | `/trackers` |
| Accounts | Account list, balances, account detail | `/accounts` |
| Net worth | What the accounts hold less what is owed, over time | `/net-worth` |
| Recurring | Bills, subscriptions and income that repeat; upcoming; projection | `/recurring` |
| Calendar | The month day by day, projected balances and expected refunds | `/calendar` |
| Plan | Monthly plan: income, bills, goals, planned spending, the rest | `/plan` |
| Goals | Savings goals with a contribution ledger | `/goals` |
| Settings | Categories, tags, payees, rules, import, connections, data, preferences | `/settings/*` |

Locale defaults: currency CAD, dates ISO in data and locale-formatted in the UI. Each account
has a currency (CAD or USD to start); v1 does no FX conversion, and aggregates are per currency
with the default currency shown first.

## Must not regress

Once merged, these stay true for every later PR:

1. `pnpm typecheck && pnpm lint && pnpm test && pnpm build && pnpm e2e` pass on `main`.
2. `pnpm seed` builds a demo database from nothing, and every nav section renders with it
   without console errors at 1280 px and 390 px.
3. Money stays in integer minor units end to end; no float arithmetic on money.
4. All aggregates read through the ledger-lines helper and honour both exclusion flags.
5. No existing route, API endpoint or test is removed or weakened by a later feature.
6. No real financial data, and no third-party product names, logos or copied text, in the repo.
   Bank names appear only as import-profile and connection labels.

## Waves

| Wave | Theme | Features | Notes |
|---|---|---|---|
| 0 | Foundation | F00 docs, F01 scaffold, F02 data foundation, F03 shared UI | strictly sequential |
| 1 | Ledger basics | F04 accounts, F05 categories/tags/payees, F06 register | parallel |
| 2 | Priority 1 core | F07 rules, F08 import, F09 reports core, F10 splits + transfers, F11 search/export | 3 at a time, in this order |
| 3 | Priority 1 insight | F12 reports advanced, F13 reports insights, F14 spending, F15 trackers, F16 overview | F12/F13 after F09; F16 last |
| 4 | Priority 2 bank connections | F17 Canadian import profiles + watched folder, F18 sync framework + first provider, F19 second provider (if research supports one) | F17 after F08 |
| 5 | Planning and the rest | F20 recurring, F21 calendar + projection, F22 goals, F23 plan, F24 notifications, F25 data + preferences, F26 refunds, F27 net worth (cash and debt only) | 3 at a time; F23 after F20 + F22 |

Dev ports: feature `Fnn` uses web port `52nn` and API port `53nn` (`PORT`/`API_PORT` env).

## Status

As of 2026-12-25, `main` at `34e5858b`. Update it when a feature merges.
All six gates last passed on `main` at `stable-2026-12-25-7` (`26d3c6d`), before #108 and #117.

| id | slug | wave | deps | status | PR | merge sha |
|----|------|------|------|--------|----|-----------|
| F00 | docs | 0 | — | done | #1, #3 | `663489d`, `2b84a9a` |
| F01 | scaffold | 0 | F00 | done | #2 | `33fd378` |
| F02 | data-foundation | 0 | F01 | done | #5, #6 | `c29e3a0`, `c361e2e` |
| F03 | shared-ui | 0 | F02 | done | #4, #7, #8 | `0aa53ff`, `4af5180`, `040dedc` |
| F04 | accounts | 1 | F03 | done | #9 | `b7320d5` |
| F05 | categories-tags-payees | 1 | F03 | done | #11, #12 | `21c1c6c`, `ac488ce` |
| F06 | register | 1 | F03 | done | #10, #14 | `68bda8c`, `1f6c71c` |
| F07 | rules | 2 | F06 | done | #27, #30, #49, #63, #100, #102 | `4f060df`, `9b4cce3`, `f9b16cf`, `4dbd7e3`, `6b16ce2`, `6bc8527` |
| F08 | import | 2 | F06 | done | #16, #17, #18, #68, #71, #87, #99, #106 | `19c92ac`, `ca6570b`, `8ac3689`, `c1e74e6`, `cbd1988`, `d387702`, `4e71fb9`, `f7133ea` |
| F09 | reports-core | 2 | F06 | done | #15, #88 | `cea6da0`, `128f836` |
| F10 | splits-transfers | 2 | F06 | done | #23, #26, #45 | `6354638`, `bcacc16`, `be8b4cf` |
| F11 | search-export | 2 | F06 | done, with reading the app's own export back | #24, #25, #107, #114, #115, #116 | `f0cb1d7`, `24979c4`, `602bd35`, `748516b`, `e82a6ba`, `26d3c6d` |
| F12 | reports-advanced | 3 | F09 | done | #20, #31 | `2d0b5c8`, `8b1f474` |
| F13 | reports-insights | 3 | F09 | done | #35, #51 | `0255ade`, `a4bfa86` |
| F14 | spending | 3 | F09 | done | #19, #21, #83 | `8cd9843`, `c54cb82`, `c50276a` |
| F15 | trackers | 3 | F06 | done | #34, #74 | `04e139f`, `18913d1` |
| F16 | overview | 3 | F09, F14, F15 | done | #48 | `e34b0a5` |
| F17 | import-profiles-ca | 4 | F08 | done, with the watched folder; no profile is verified with a real file yet | #58, #96, #90, #95, #111, #113 | `1bdb7ea`, `b275f3b`, `4d1fc1e`, `26fb83d`, `89c4673`, `2a6b024` |
| F18 | bank-sync | 4 | F08 | done, with one provider; not tried with a real bank yet. See "Left open" | #37, #103, #108, #117 | `9b07c0f`, `965b755`, `3ce7c9b`, `34e5858` |
| F19 | bank-sync-provider-2 | 4 | F18 | not built: dropped for this run. The first provider has not been tried with a real bank yet either | | |
| F20 | recurring | 5 | F06 | done | #28, #32, #53, #66, #70, #77 | `37f40c2`, `dee4b94`, `c3f7d12`, `9402cc3`, `752c94e`, `93091da` |
| F21 | calendar-projection | 5 | F20 | done | #40, #43 | `3d8d28c`, `7b9c380` |
| F22 | goals | 5 | F04 | done | #38, #39, #64, #73 | `fecf2f8`, `799c0dc`, `54ae4a9`, `21aaa5c` |
| F23 | plan | 5 | F20, F22 | done | #60, #76, #72, #80, #86, #91, #98 | `a0c0c77`, `c45d48d`, `637da01`, `1df475d`, `decc2c8`, `1b2cfe6`, `f9e24ab` |
| F24 | notifications | 5 | F15 | partly: nothing tells of a failed import or a low projected balance | #47, #59, #64, #103 | `5e00ea2`, `5ba272c`, `54ae4a9`, `965b755` |
| F25 | data-preferences | 5 | F08 | done, with attached files and the password for use from other devices | #55, #93, #110, #104, #112 | `b97f791`, `702a1e5`, `4c0b5b2`, `098e602`, `c6a5a01` |
| F26 | refunds | 5 | F10 | done | #81, #89, #105 | `a4204d1`, `13c2f70`, `0be1111` |
| F27 | net-worth | 5 | F04 | done | #42, #84 | `e88f281`, `5b2da21` |
| — | investments | — | — | not built: out of scope by the owner's decision | | |
| — | asset management | — | — | not built: out of scope by the owner's decision | | |
| — | tax | — | — | not built: out of scope by the owner's decision | | |

At that commit every pull request was merged and none was open. One that belongs to two features is in both rows.
The last three rows are described under "Deferred" below.

Merged outside a feature: #13 (`44c031a`), #29 (`670ce1c`), #33 (`a396a94`), #36 (`6604e55`), #41 (`7f67ea6`),
#46 (`9f2908b`), #50 (`b403983`), #54 (`306f52c`), #56 (`a18d32c`), #57 (`36ef094`), #61 (`cb81555`), #62
(`35df87f`), #65 (`3d6770f`), #67 (`55eab9f`), #69 (`2c8dd03`), #75 (`d8267ed`), #78 (`57e83ad`), #79
(`cd6d8ce`), #82 (`d15676c`), #85 (`4dc88b8`), #92 (`14bf4a5`), #94 (`32436a2`), #97 (`954e5b1`), #101
(`ce89b7b`). They are repairs across features, a faster ledger, tests and their limits, the time limit of a CI
run, demo data and docs.

### Left open

- **Bank connections**: "Not done yet" at the end of "Bank connections" in `docs/ARCHITECTURE.md` lists what cannot
  be read or can go wrong.
- **Not tried with real data**: no import profile was checked with a real file of its bank, and no bank connection
  with a real bank.
- **A second provider (F19)**, for which the `SyncProvider` interface is there.
- **Notices (F24)** for a failed import and for a low projected balance.

---

## Wave 0 — foundation

### F00 docs
`docs/ARCHITECTURE.md`, this roadmap, `README.md`, `LICENSE` (AGPL-3.0-or-later).
Proves the PR and squash-merge path.

### F01 scaffold
Tooling and an empty but complete application shell.

- `package.json` with the stack in `docs/ARCHITECTURE.md` (versions per
  `docs/research/04-tech-landscape.md` §5.7), scripts `dev`, `build`, `start`, `typecheck`,
  `lint`, `test`, `e2e`, `seed`, `db:generate`.
- Hono server (`src/server/app.ts`, `/api/health`), serving the built SPA in production;
  Vite dev server proxying `/api`. `PORT` and `API_PORT` env. Binds to `127.0.0.1` by default.
- React app with TanStack Router file routes: one placeholder route per nav section in the
  vocabulary table plus `/settings` with sub-navigation placeholders (categories, tags, payees,
  rules, import, connections, data, preferences). Feature routers pre-mounted in `app.ts` as
  empty routers for: reference, accounts, categories, tags, payees, transactions, transfers,
  imports, rules, reports, spending, trackers, overview, sync, recurring, goals, plan,
  notifications, data, refunds, net-worth.
- Original visual identity: design tokens (light and dark), typography, app shell with a
  collapsible sidebar that becomes a drawer at 390 px, `PageShell`, empty/loading/error state
  components. Use the `frontend-design` skill; the look must be the project's own.
- shadcn primitives needed across the app (button, input, select, dialog, sheet, popover,
  command, dropdown-menu, tabs, table, checkbox, switch, badge, tooltip, calendar, sonner,
  chart, skeleton, separator, scroll-area).
- Vitest + happy-dom, Playwright with a `webServer` that seeds a scratch DB, Biome, GitHub
  Actions workflow running the five gates on pull requests.

Acceptance: `pnpm dev` shows the shell; every nav item opens a titled placeholder page; theme
toggle works; layout holds at 390 px; all five gates pass; CI is green on the PR.

### F02 data-foundation
- Complete Drizzle schema for every table used in v1 (see "Schema" below), initial migration,
  `src/db/client.ts` (pragmas, `migrate()` at start, `:memory:` for tests).
- `src/shared/money.ts` (parse, format, allocate), `dates.ts` (month keys, ranges, add months,
  days left, period bucketing), `ids.ts`.
- `src/server/lib/ledger.ts`: `ledgerLines(db, filter)` (the line abstraction with category
  kind, root category and inclusion flags resolved; filter by accounts, categories with
  descendants, tags, payees, dates, amounts, status, kind), `accountBalance(db, accountId,
  date)`, `balanceSeries`. Unit-tested with worked examples.
- `src/server/lib/hooks.ts`: extension points later features fill without touching each other:
  `registerListener('transactions.changed' | 'import.normalise' | 'daily', fn)` and the
  matching `emit` calls. Rules, recurring matching and notifications attach here.
- Seed infrastructure: `src/db/seed/index.ts` runs registered modules in order against a fresh
  file; `base.ts` creates synthetic data: 7 accounts (2 chequing, savings, 2 credit cards, a
  USD account, a loan), the original default category tree (about 12 groups, 60 categories),
  tags, payees and about 24 months of plausible transactions (around 5,000) generated
  deterministically from a fixed seed, including refunds, transfers, splits and a few
  uncategorised rows.
- `fail()` error helper, zod validator wiring, test helpers (`createTestDb`, `testApp`).

Acceptance: `pnpm seed` creates the database; unit tests prove balances, netting and exclusion
semantics; migration applies from empty.

### F03 shared-ui
- `GET /api/reference` (accounts, category tree, tags, payees — compact lists for pickers).
- Shared components: `AccountPicker`, `CategoryPicker` (tree, search, kind badges), `TagPicker`
  (multi, create inline), `PayeeInput` (autocomplete), `MoneyInput` (sign toggle), `DatePicker`,
  `MonthSwitcher`, `DateRangePicker` with presets and dynamic ranges, `FilterBar` (the shared
  account/category/tag/payee/date/amount filter model used by the register, reports and
  trackers, serialisable to URL search params), `DataTable` (TanStack Table + Virtual, column
  visibility, sort), `ConfirmDialog`, `FormDialog`, `Money` display (privacy-mode aware),
  `StatCard`, chart wrappers (`BarSeries`, `StackedBars`, `LineSeries`, `Donut`) on theme
  tokens with a consistent category colour assignment.
- A `/dev/components` route (dev only) showing each with seeded data, used by the e2e smoke.

Acceptance: the component gallery renders every component with seeded data; keyboard operable;
unit tests for MoneyInput parsing, DateRangePicker presets and FilterBar serialisation.

---

## Wave 1 — ledger basics

### F04 accounts
Account list grouped by kind (cash: chequing, savings, cash; credit: credit card, line of
credit; loans: mortgage, loan) with subtotals per currency; create/edit manual accounts (kind,
type, name, institution label, currency, opening balance and date, credit limit, interest
rate); reorder within a group; close and reopen; hide; per-account switches (exclude from plan,
exclude from reports); account detail page with balance chart and the register filtered to
that account (embed arrives with F06; until then a link). Deleting an account requires typing
its name and removes its transactions.
Reference: `01` §2, §16.2 rules 2, 15; `05`.

Acceptance: create a chequing account with an opening balance and see it in the list with the
right balance; close it and see it leave pickers; reopen it; reorder accounts and reload.

### F05 categories-tags-payees
Settings pages: category tree (max depth 3, kind on the root, add/rename/move within kind,
colour and icon, hide/unhide, delete with forced reassignment when in use, protected system
categories, merge two categories); tags (create, rename, colour, delete with usage count,
merge); payees (list with usage counts and last used, rename, merge, default category per
payee). Each list shows usage counts and links to the register filtered by that item.
Reference: `01` §5, §6; `05`.

Acceptance: add a sub-category and see it in the category picker; hide a category and see it
disappear from pickers but stay on old transactions; delete an in-use category and be asked for
a replacement; merge two tags; merge two payees.

### F06 register
`/transactions` and the embedded per-account register. Cursor-paginated, virtualised table;
columns date, payee, category, amount, account, tags, notes, status, reviewed, flag; column
chooser persisted locally; sort by date/amount/payee; `FilterBar` (accounts, categories, tags,
payees, date range, amount range, status, reviewed, flagged, kind, uncategorised, untagged)
with OR inside a type and AND across types, state in the URL; quick text search over payee and
notes; add/edit dialog (date, account, payee, amount with in/out toggle, category, tags, notes,
status, both exclusion switches); inline category, tag and reviewed edits; multi-select with
bulk edit (category, tags add/remove, payee, note, flag, reviewed, exclusions, delete), where
"select all" covers every row matching the current query, not just loaded rows, so bulk actions
run server-side over the query; pending rows grouped first in date sort; soft delete with
undo toast; "to review" quick view (unreviewed or uncategorised); optional running-balance
column in single-account date-sorted view; totals footer for the filtered set (count, in, out,
net). Reference: `01` §3, §4, §11; `05`.

Acceptance: add an expense and see the account balance change; filter by two categories and a
date range and see the footer total match; bulk-recategorise three rows; bulk-add a tag;
delete and undo; scroll through 5,000 seeded rows smoothly.

---

## Wave 2 — priority 1 core

### F07 rules
Settings → Rules. Ordered rules with conditions (payee or original bank text contains / is
exactly / starts with / regex; keyword groups where words in a group must all match in order
and groups are alternatives; one or more accounts; direction in/out with amount equals /
between / greater / less) and actions (rename payee, set category, add tags, add note, set exclusions,
mark reviewed). Evaluation: top to bottom, first rule to set a field wins, tags accumulate,
optional stop-processing. Runs on import and sync through the hooks module; optional "also on
manual entries". Dry-run preview with match count and sample rows; retroactive apply that
never overwrites hand-edited fields unless chosen (track `category_source`: manual/rule/import
on the transaction). "Create rule from this transaction" in the register; when the user
recategorises a transaction, offer "always categorise <payee> as <category>". Rule list shows
match counts and last matched. Pure engine in `src/shared/rules.ts`, unit-tested.
Reference: `01` §7; `05`.

Acceptance: create a rule from a seeded transaction, preview matches, apply retroactively and
see categories change; reorder rules and see precedence change in the preview; recategorise a
row and accept the offered rule.

### F08 import
Settings → Import and an "Import" action on accounts. Formats: CSV (column mapping step with
auto-detection, date format and sign convention detection, single amount or debit/credit
columns, multi-account files split by an account column, category path matching with optional
create, saved mapping profiles per account) and OFX/QFX. Pipeline: parse → normalise → rules
hook → dedupe (external id, then same amount within ±7 days against manual rows, then content
hash with occurrence index) → preview with per-row decisions → commit as a batch. Batches are
listed and undoable; deleted rows are not re-imported unless asked. The pipeline is a library
(`src/server/features/imports/pipeline.ts`) that F17–F19 reuse.
Reference: `04` §2; `01` §14; `05`; `08`.

Acceptance: import the fixture CSV with a mapping, see the preview flag two duplicates, commit,
undo the batch; import the fixture OFX twice and get zero new rows the second time.

### F09 reports-core
`/reports` with report types spending, income and net income (income vs expense per period).
Group by category (rolled up, expandable to sub-categories), payee, tag or account; date ranges:
month/quarter/year to date, last month/quarter/year, recent 2/3/6/12 months, all time, custom
fixed, and custom dynamic (since a date, last N full periods, recent N periods) stored as a
rule and re-evaluated on open; bucket by month/quarter/year for over-time charts;
`FilterBar` filters incl. uncategorised/untagged and exclude mode; refund policy net/separate;
chart (bars or donut for a period, stacked bars over time, line for net) plus a table with
share-of-total; drill-down from any bar, slice or cell to the exact lines in a side panel;
report state in the URL so any view is linkable. Aggregation in `src/shared/reports.ts` on top
of the ledger helper; multi-tag lines count once per tag with a distinct-line grand total.
Reference: `03` §3, §9.1–9.2; `07`.

Acceptance: spending by category for last month matches the register total for the same
filter; switch to payee grouping; switch to tag grouping; drill into a category and see its
lines; net income shows income, expense and net per month for the last 12 months.

### F10 splits-transfers
Split editor inside the transaction dialog (lines with category, amount, notes, tags,
per-line exclusions; remainder helper; must sum to the parent; mixed signs allowed); split rows
expandable in the register. Transfers: choosing "transfer to/from account" creates the peer
atomically; amount and date edits mirror; delete asks both-or-unlink; explicit unlink; link two
existing transactions; suggestions list for likely pairs (opposite amount, different accounts,
within 5 days) with accept/reject remembered; credit card payments are transfers. Transfer
lines default to excluded from plan and reports. Owns `features/transfers` and the split parts
of the editor. Reference: `01` §8, §9; `05`.

Acceptance: split a transaction three ways and see each line under its category in the
spending report; create a transfer and see both sides; unlink; accept a suggested pair.

### F11 search-export
Search grammar in the register search box (`field:value`, comparisons, `a..b` ranges, comma
lists, `is:`/`not:` states, relative dates), with a help popover; saved filters (name, pin to
the register toolbar); CSV export of the current filtered set with stable ids, split rows and
ISO dates; the export re-imports cleanly through F08. Parser is a pure, unit-tested module in
`src/shared/search/`. Owns: search box, saved filters, export. Does not touch the editor.
Reference: `01` §3.9, §14; `05`.

Acceptance: `category:groceries amount:>50 date:this-month` narrows the list; save it, reload,
re-apply; export and open the CSV.

---

## Wave 3 — priority 1 insight

### F12 reports-advanced
Over-time matrix (group × month/quarter/year with row and column totals, averages and inline
trend bars); comparison (prior period, prior year, custom range) with difference and percent
and a side-by-side chart; saved reports (name, pin, dynamic ranges re-evaluate); CSV export
(flat and nested) and a print view; show-excluded toggle. Reference: `03` §3, §9.2; `07`.

Acceptance: category × month matrix for the last 12 months; compare this month to last and to
the same month last year; save a report and reopen it from the reports home; export CSV.

### F13 reports-insights
Detail pages for one category, payee or tag (monthly history, average, share of total, top
payees or categories inside it, largest lines, the line list); monthly summary for any month
(income, spending, net, savings rate, top categories and payees, biggest changes against the
month before and against the 12-month average, largest transactions); year in review (totals
by month, by category, year over year); cash-flow view (income sources flowing to spending
categories). Reference: `03` §3, §9.2 R8/R10; `07`.

Acceptance: open a category detail from a report and see 12 monthly bars and its top payees;
the monthly summary for last month lists top categories and the biggest increases.

### F14 spending
`/spending`: the main analysis surface, for one period (month, quarter or year) with period
navigation. Group by category, payee or tag. Five views over the same data: stacked bars over
the last 12 periods; share-of-total donut; flow view (income sources to spending groups, shown
as a share of income); a 12-period grid (group × period with total, change indicator and inline
trend); and the matching transaction list. Compare against: same period last year, prior
period, year-to-date average, 3/6/12-period average, or none. For a period still in progress
"prior period" always means the same day-span of the prior period (day 1–N against day 1–N),
everywhere in the app. Header shows total spent, the comparison difference, and a cumulative
daily line for this period against the comparison. Uncategorised and unreviewed callouts link
to the register. Refunds net against their category. Reference: `03` §1–3; `07` §3.

Acceptance: the month total equals the spending report for the same month; each of the five
views renders for category, payee and tag grouping; switching comparison changes the
difference; clicking a group opens its detail (F13) or, before F13 lands, its transactions.

### F15 trackers
Trackers over categories, payees or tags (one kind, many items, optional account filter) with
an optional monthly target: this month, average of prior months, month-end projection, 12-month
bars, matching transactions; near/over-target state. Reference: `02` §7; `06`.

Acceptance: create a tracker for two categories with a target; see this month, average and the
bar history; open matching transactions.

### F16 overview
`/` built on a card registry (`src/web/features/overview/registry.ts`) so later features add
their own card in their own PR. Cards in this PR: spending this month, spending by month,
income by month, cash flow, top categories, recent transactions, to review, account balances,
trackers. Show/hide and drag reorder persisted on the server; each card links to its detail.

Acceptance: all cards render with seeded data; hide one, reorder two, reload and see it stick.

---

## Wave 4 — priority 2 bank connections

Based on `docs/research/08-canadian-bank-connections.md`. Live sync is optional and never
stores bank credentials; file import is the dependable path and is built first.

### F17 import-profiles-ca
Built-in import profiles, RBC first: `ca.rbc.csv` (multi-account file, account number routing,
CAD$/USD$ amount columns, `M/D/YYYY` dates, French-header variant) and OFX/QFX flags per bank
(`fitidUnstable`, `negateAmounts`, `preferMemoAsPayee`); then the other profiles listed in `08`
§3.3 (TD, CIBC, Simplii, Scotiabank, Desjardins, Tangerine, Wealthsimple, Amex, Capital One,
BMO, National Bank, EQ, PC Financial, Rogers), each marked verified or unverified. Detection by
header, or by column shape for headerless files (always previewed before commit). Account
routing memory keyed on the file's account number or OFX `ACCTID`. Starter clean-up rules for
common Canadian descriptors (e-Transfers, pre-authorised debits, bill payments) offered as
optional rule templates. Watched folder: files dropped into a configured directory are
detected, routed and queued as import previews; auto-commit only when the profile is confirmed
and every account is mapped. A per-account "imported through <date>" indicator with a nudge
when it is older than the bank's download window. Synthetic fixtures per profile.

Acceptance: drop the synthetic RBC CSV into the watched folder and see a queued preview routed
to the right accounts in both currencies; commit; drop it again and get zero new rows; import
the synthetic QFX for the same period and get zero new rows.

### F18 bank-sync
Settings → Connections. `SyncProvider` interface (connect, list remote accounts, fetch
transactions and balances since a date), connection storage with the access secret kept in the
local database and never logged, remote-to-local account mapping, manual "sync now" and a daily
schedule within the provider's request budget, sync history with errors and re-link prompts,
everything feeding the F08 pipeline. First provider: the SimpleFIN protocol (`04` §1, `08` §1),
which lists RBC bank and RBC credit card as separate institutions; the owner pastes one setup
token. Tests use recorded synthetic payloads only.

Acceptance: with the mock provider, connect, map two accounts, sync and see new transactions
deduplicated on a second sync and against an earlier file import of the same period; a failing
sync shows a clear error and retry.

### F19 bank-sync-provider-2
A second adapter behind the same interface. Dropped for this run, so it is not built: neither candidate in `08` can be
tested without the owner's own account. The first provider has not been tried with a real bank yet either.

---

## Wave 5 — planning and the rest

### F20 recurring
Series CRUD (kind income/bill/subscription/transfer, payee, amount, account, category,
schedule: one-time, weekly, monthly (one or several day numbers, or nth/last weekday), twice a
month, quarterly, yearly, every N days/weeks/months/years, or a list of fixed dates; end never
or on a date, plus an "end series" action that keeps history). Occurrence generation 13 months ahead; matching of
transactions to open occurrences (payee match, date window ±10 days, amount mode
auto/any/exact/range of ±15%); a paid occurrence shows the linked transaction's amount and
date; manual link/unlink, mark as paid (creates a transaction), dismiss and restore,
edit one occurrence vs the series; detection of likely series from history with dismiss memory.
`/recurring` list view: upcoming and overdue grouped by kind, monthly and yearly totals; adds
an "upcoming" overview card. Pure schedule engine in `src/shared/recurrence.ts`.
Reference: `02` §3, §4, §10; `06`.

Acceptance: seeded rent series shows upcoming occurrences; mark one paid and see the
transaction; add a matching transaction and see it link itself; accept a detected series.

### F21 calendar-projection
Calendar month view of occurrences and posted transactions; projected balance chart per account
or group for 2 weeks/1/2/3/6/12 months from current balance plus open occurrences and
future-dated transactions; lowest projected balance callout; list of events behind the chart.
Reference: `02` §4, §5; `06`.

Acceptance: the projection for seeded chequing dips on rent day; switching range updates it;
clicking a day lists its events.

### F22 goals
Goals with name, target amount, optional target date, funding account(s), monthly contribution
(auto from target date or manual), include-in-plan switch. Contribution ledger
(contribute, withdraw-spent, withdraw-released) optionally linked to transactions; account
"available" = balance − earmarks; status ahead/on track/behind; complete and archive; adds a
goals overview card. Reference: `02` §6, §10; `06`.

Acceptance: create a goal, contribute, see progress and the account's available balance drop;
withdraw; complete.

### F23 plan
`/plan` for a month with month navigation (12 back, 12 ahead). Sections and math per
`02` §10.2: income (occurrences + linked transactions + opted-in one-offs, or custom amount),
bills (bill/subscription occurrences + one-time bills), goals (included goal contributions),
planned spending items (category family, target, optional rollover, release), other spending
(actual, credits netted; future months none/custom/average of last N completed months plus
an optional percentage buffer), amount left and per-day pace (days remaining including today;
days in month for a future month; none for a past month). Planned total is the plain sum of
targets; a rollover item's negative carry shows next month as already spent. Each row
drills to its transactions. Pure plan engine in `src/shared/plan.ts` with worked examples;
adds a plan overview card. Reference: `02` §2, §10; `06`.

Acceptance: seeded month shows all five sections and `available = income − bills − goals −
planned − other` holds on screen; add a planned item for dining and see spending attributed;
turn on rollover and see next month's carry-in.

### F24 notifications
In-app notification centre with rules: large expense, large deposit, low balance, tracker
near/over target, uncategorised backlog, sync or import failure, plus (when present) bill due
soon, projected low balance, plan remaining low, goal reached. Evaluated after imports/sync and
on the daily hook; deduplicated; per-rule thresholds; global pause.
Reference: `03` §6, §9.6; `07`.

Acceptance: lowering the large-expense threshold produces notifications for seeded data; mark
read; pause all.

### F25 data-preferences
Settings → Data: full backup download (SQLite file copy), restore, full JSON/CSV export;
attachments on transactions (local file storage); preferences: default currency, first day of
week, privacy mode, theme; optional single password with session cookie for LAN use.

Acceptance: download a backup, change data, restore and see the old data; attach a file to a
transaction; toggle privacy mode and see amounts masked.

### F26 refunds
Expected refunds list (payee, amount, expected date, account, status expected/received/
overdue), manual or suggested match to an inflow, shown in the projection.

Acceptance: add an expected refund, see it in the projection; match it to a seeded credit.

### F27 net-worth
Cash and debt accounts only: assets, debts and net over 1M/3M/6M/1Y/5Y/YTD/all from derived
balance history; chart modes total and assets vs debts; breakdown table with per-account
inclusion; adds a net-worth overview card. Reference: `03` §4, §9.3; `07`.

Acceptance: seeded data shows a 24-month net line; excluding an account changes the total.

---

## Deferred (noted, not built in v1)

| Area | What it would cover | Notes for later |
|---|---|---|
| Investments | Securities, holdings, prices, value history, performance (time- and money-weighted return), allocation, investment transactions | Design sketch in `03` §5, §9.5 and `04` §4. Needs `securities`, `security_prices`, `holdings`, `holding_snapshots` tables and a price-provider interface. Investment accounts cannot be created in v1. |
| Asset management | Property, vehicle and other valued-asset accounts, manual valuations, valuation history, balance-history import | `03` §4, §9.3. Would extend F27 with valuation anchors and asset account kinds. |
| Tax | Category-to-tax-line mapping, tax summary report, TXF export | `03` §3, §9.2 R9. Would add `tax_line` to categories and one report. |
| Multi-currency conversion | FX rates and converted totals | v1 keeps per-currency totals. |
| Out of reach for self-hosting | Credit score, biller connections, automatic asset valuations, receipt OCR | Need commercial data providers. |

## Schema (created in F02)

`accounts`, `account_balance_anchors`, `categories`, `tags`, `payees`, `payee_aliases`,
`transactions` (parent/child split rows, soft delete, `original_description`,
`category_source`), `transaction_tags`, `transfers`, `transfer_rejections`, `import_batches`,
`import_profiles`, `import_tombstones`, `rules`, `saved_filters`, `saved_reports`, `trackers`,
`overview_layout`, `sync_connections`, `sync_account_links`, `sync_runs`, `recurring_series`,
`recurring_occurrences`, `recurring_dismissals`, `goals`, `goal_entries`, `plan_settings`,
`plan_months`, `planned_items`, `planned_item_months`, `notifications`, `notification_rules`,
`attachments`, `expected_refunds`, `settings` (key/value).
