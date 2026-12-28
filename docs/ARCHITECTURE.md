# Architecture and conventions

Open Fin is a self-hosted, single-user personal finance app. It is an original product: its
name, visual design, icons, wording and default category tree are its own. Research notes in
`docs/research/` describe how comparable budgeting software behaves; they inform *what* the app
does, never how it looks or reads. No third-party product names, logos, screenshots or help text
belong in the product code or UI.

## Stack

| Layer | Choice |
|---|---|
| Runtime | Node 26, pnpm 10, single package (no workspace) |
| Language | TypeScript 7 (`erasableSyntaxOnly`, `.ts` import extensions on the server) |
| Server | Hono 5 on `@hono/node-server`, zod 4 validation |
| Database | SQLite via `better-sqlite3` 13 + Drizzle ORM 0.45, migrations by `drizzle-kit` |
| Web | React 19, Vite 8, TanStack Router (file routes) + Query + Table + Virtual |
| UI | Tailwind 4, shadcn components on Base UI, lucide icons, Recharts 3 |
| Tests | Vitest 5 (unit + API in-process), Playwright (e2e smoke per feature) |
| Lint/format | Biome 2 |

One Node process serves the API under `/api` and, in production, the built SPA.

## Layout

```
src/shared/            zod contracts + pure domain logic shared by server and web
  money.ts dates.ts    integer minor units, ISO date helpers and date ranges
  ledger.ts            the line and filter types, and the totals over lines
  lists.ts             fixed choices (account types, flags, colours) for server and web
  filters.ts           the filter of a page: its schema, URL format and `toLedgerFilter`
  reference.ts         the lists of accounts, categories, tags and payees behind the pickers
  reports.ts           report data from ledger lines; see "Reports"
  comparison.ts        what a period is compared with; see "Comparing periods"
  goals.ts             the arithmetic of goals; see "Goals"
  plan.ts plan-api.ts  the arithmetic of a month's plan, and what its API takes; see "Plan"
  search/              the text of the search box, to and from a filter; see "Search"
  csv.ts               writes CSV files that a spreadsheet reads safely
  names.ts             the keys that keep names unique, and accent-free text for searching
  rules.ts             what a rule is, and the engine that runs rules; see "Rules"
  text-pattern.ts      regular expressions that somebody typed, matched in linear time
  exclusions.ts        what a new category does to the exclusions of a line
  data.ts              the preferences, and what a backup and a restore say; see "Backup and restore"
  recurrence.ts        the dates on which something that repeats falls due; see "Recurring"
  notifications.ts     what a notice holds, and the settings of its kinds; see "Notices"
  projection.ts        what accounts will hold, day by day; see "Calendar"
  <feature>.ts         request/response schemas and types for one feature
src/db/
  schema/<feature>.ts  Drizzle tables (complete schema lands in the foundation PR)
  client.ts            open DB, pragmas, migrate()
  default-categories.ts  the category tree a new database starts with
  seed/<feature>.ts    synthetic demo data, one module per feature, registered in seed/index.ts
drizzle/               generated SQL migrations
src/server/
  app.ts               mounts every feature router (pre-mounted; do not edit per feature)
  features/<feature>/  routes.ts, service.ts, *.test.ts
  lib/                 the live database, ledger queries, transaction writes, merges, anchors, notices,
                       preferences, hooks, fail(), validate(), test helpers
src/web/
  routes/              TanStack file routes; thin, import from features
  features/<feature>/  components, queries, tests
  components/ui/       shadcn primitives (generated; edit sparingly)
  components/          shared app components (pickers, money input, data table, page shell)
e2e/                   Playwright specs, one file per feature
fixtures/              synthetic OFX/CSV samples (invented data only)
```

A feature owns `src/shared/<feature>.ts`, `src/server/features/<feature>/`,
`src/web/features/<feature>/`, its route files, its seed module and its e2e spec. Anything
outside that is a shared hotspot: change it only when the roadmap entry says so.

- `@/` points to `src/` in web code, for example `@/shared/money` or `@/web/components/ui/button`.
  Node runs the server and `src/db` directly and does not know the alias, so code there, and
  anything it imports from `src/shared`, uses relative imports with `.ts` extensions.
- `src/web/routeTree.gen.ts` is generated from the route files and git-ignored. `pnpm typecheck`,
  `dev`, `build` and `test` each write it. Never edit or commit it.

## Environment

`src/server/env.ts` reads these; nothing else reads `process.env` for settings.

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `5173` | Web port in development |
| `API_PORT` | `8788` in development, `8787` in production | API port; production serves the web app from it too |
| `OPENFIN_DB` | `./data/openfin.db` | Database file |
| `OPENFIN_HOST` | `127.0.0.1` | Address to listen on |
| `OPENFIN_ALLOWED_HOSTS` | none | Extra host names to answer to, separated by commas |
| `OPENFIN_DEMO_BANKS` | none | `1` offers made-up banks in place of real ones. Outside production this is always so |

Requests for any other host name are refused, and so are changes sent by another site's page.

## Domain rules every feature relies on

- **Money**: integer minor units (cents) in `INTEGER` columns, bank-native sign: negative is
  money out, positive is money in. Liability balances are negative. Never use floats for money.
- **Currency**: each account has a currency (CAD by default, USD supported). v1 does no FX
  conversion; aggregates are computed per currency. Another currency for an account with transactions,
  also when they are all in the bin, leaves every figure as it is, so the server answers 409 `currency_in_use`, with what it would change in the
  details, until the request has `currencyConfirmed: true`. An account without transactions changes freely,
  also when another account paid a bill of it: `settle` runs at once and lets go of that payment, and its
  date is open again.
- **Dates**: posted dates are `YYYY-MM-DD` text, compared lexically. Timestamps are ISO-8601 UTC
  text. A month key is `YYYY-MM`.
- **Ids**: UUIDv7 text primary keys.
- **Soft delete**: `deleted_at` on transactions; queries go through helpers that filter it. The
  row keeps its bank ids, so an import still recognises it. See "The bin" under "Working with the
  data".
- **Line**: the reporting unit. An unsplit transaction is one line; a split transaction
  contributes one line per split row and its parent is never a line. All aggregates (plan,
  reports, trackers, dashboard) read from `ledgerLines`, never from raw tables. A split row has
  its own amount, category, notes, tags and exclusions. Its account, date, payee, status,
  reviewed state, flag and recurring link are the parent's; tags and exclusions of the parent
  apply to every row as well.
- **Category kind**: `income`, `expense` or `transfer`; children inherit from the root.
  Uncategorized lines take their kind from their sign, and one of zero is spending. The category
  decides first, and the sign only where there is no category to decide: a line of zero in an income
  category still counts as income.
- **Inclusion flags**: accounts and lines each carry `exclude_from_plan` and
  `exclude_from_reports`. A line counts in reports when neither its own nor its account's
  reports flag is set; same for the plan. A line gets both flags with a transfer category, whether
  it is created, recategorised, linked or imported, and loses those again, but no others, when it
  stops being a transfer. The parent of a split has no category, so it gets none of this.
  When the owner clears one, the line counts there by its direction: out as spending, in as income. One
  of zero counts as spending, because `direction` finds it with `out`.
- **Netting**: spending for a group is `-sum(amount)` over expense-kind lines, so refunds reduce
  spending. Income is `sum(amount)` over income-kind lines.
- **Transfers**: two lines on two accounts linked through `transfers`, one with money out and one
  with money in. A side is a whole transaction or a part of a split, never a split itself, and has
  at most one link. A new amount goes to the other side only when both accounts have one currency
  and the two amounts were exact opposites before (`mirrorsAmount` in the API). Otherwise each side
  keeps its own: between two currencies, and also after an account got another currency, which never
  changes a link or an amount. A new date goes to both in every case, and to everything else that a
  split on the other side is linked to. Status, payee, notes and the like are each side's own. See "Transfers" under "Working with the data".
- **Deleting a side** keeps the row in `transfers`, but a link only counts while neither side, nor
  the split a side is part of, is deleted. Restoring brings the link back, unless an amount or a
  currency has changed since the first side was deleted or both sides are in one account by now;
  then the row goes. Other changes keep it. The row remembers the amounts and currencies
  (`rememberLinks`), so delete through `src/server/features/transactions`; what a row from before
  migrations `0001_transfer-amounts` and `0002_transfer-currencies` does not know is not checked.
- **Balances**: derived. `balance(account, D)` = latest anchor on or before D plus the
  transactions after the anchor up to D. An anchor is the balance at the end of its day.
  Before the first anchor the balance is worked out backwards from it. Pending transactions
  count. Anchors from a bank hold posted money only, so what was still pending at the end of that
  day is added; `cleared_at` on a transaction says when it stopped being pending.
  Nothing stores a running balance.

## API conventions

- Routes live under `/api/<feature>`; JSON in, JSON out; zod-validated with
  `@hono/zod-validator`; schemas come from `src/shared/<feature>.ts`.
- A body is sent as `application/json`; `validate('json', …)` answers 400 to any other.
- Validate with `validate(target, schema)` from `src/server/lib/validate.ts`, a `zValidator` whose
  failures use the error shape below. A thrown `HTTPException` is converted to it as well.
- Errors: `{ error: { code, message, details? } }` with 400 (validation), 404, 409 (conflict), 413
  (too large), 422 (business rule). Use the `fail()` helper.
  `fail(404, 'No such account')` ends the request; pass `{ code, details }` when the web app must
  tell the error from others with that status.
- Handlers read the database from `c.var.db`. There is no global connection, and no handler keeps
  this one after its answer: a restore replaces it. See "Backup and restore".
- Lists that can grow (transactions) are cursor-paginated: `{ items, nextCursor }`.
- A message with a date writes it with `formatDate()` from `src/shared/dates.ts`, as the pages do.
- Money crosses the wire as integer minor units; formatting happens in the web layer with
  `formatMoney()`. It writes no currency when that is not known; never guess one.
- `GET` and `HEAD` handlers never change state. The check that refuses other sites' requests does
  not cover them, so a link or image on any page could trigger the change.
- **What goes with every answer** is in `src/server/lib/serving.ts`. Text is compressed, unless it is sent as a file to
  save (`Content-Disposition`). Answers of the API are `no-store`. The files under `/assets/` have a hash in their name
  and are kept for good; the page and the rest are asked for each time, and answered with a 304 when they are the same.
- **The Content-Security-Policy** lets the page run only its own files and the script within `index.html`, which is
  known by its hash as the server starts. So nothing may use `eval` or come from another address. Zod would, and
  `lib/zod-setup.ts` stops it before any schema is made. An e2e test fails when the policy refuses something in any
  tab of its `context`, but not in one from `browser.newContext()`. A handler that sends a policy of its own, as for an
  attached file, keeps it.
- **What changed.** Every answer names the state of the records in `Open-Fin-Changes`, from what SQLite counts itself,
  so nothing has to report a change. The answer to a change names the state before and after. Answers that need no
  sign-in leave it out. What is read in several requests and has to fit together compares it, as
  `wholeListQuery` of the register does; `unsure` is no state and equals nothing.
- Never add permissive CORS headers to the API. The browser's refusal to let other sites read
  responses or send JSON is part of what protects the records.
- Feature routers are written as chained Hono calls so the typed client (`hc<AppType>`) works.

## Working with the data

**Totals.** `src/server/lib/ledger.ts` is the only way to read amounts for a total:

```ts
const lines = ledgerLines(db, { scope: 'reports', from, to, categoryIds: [food], untagged: true });
const totals = totalsOf(lines); // per currency: income, spending, refunds, net and count
```

- `scope` is required: `reports` and `plan` leave out what the owner excluded, `all` does not.
  A tracker uses `reports`.
- Figures per category, payee, tag, account or period come from `buildReport`, described under
  Reports. It also has the lines behind each figure, so what a page shows and what it opens agree.
- `totalsOf` is for a plain total without groups. `sumByCategory`, `sumByTag`, `sumByPayee`,
  `sumByAccount` and `sumByPeriod` are for sums that are no report: those of the plan, and those of
  lines read with scope `all`. Their `totals` count each line once, while `groups` repeats a line under
  each of its tags and under each level of its category.
- Rows and totals are per currency.
- `line.countsAs` says which total a line adds to, and is null when it is excluded. `line.kind` is
  only the category's kind, so filter by `countsAs` to list what a spending total is made of.
  With scope `all` it is judged for the reports; call `countsIn(line, 'plan')` for the plan.
- Totals over lines are pure and live in `src/shared/ledger.ts`, so the web app can use them.
- Read one range of dates and group it in memory with `buildReport`; never send one query per month or
  per card. A range is found by the index on the date, unless it holds about two thirds of the records:
  to read them all is faster then (`dayFor`).
- For a list that is paged, `latestLines(db, filter, { after, limit })` reads one page of lines and
  `sumLedger(db, filter)` what all of them come to. `within` in a filter is another one that has to match
  as well. `whileSame(db, key, work)` keeps such a sum until any record changes.
- To change what a filter finds, take the `id` of the lines for what each part of a split has of its
  own (category, notes, tags, exclusions), and their `transactionId` for what it shares (account,
  date, payee, status, reviewed, flag) and for deleting.
- Tags and exclusions of a split count for all of its parts. So whoever takes one from some parts by
  their line ids must also take it from the split, and give it to the parts that were not meant.
  `changeInBulk` in `src/server/features/transactions/bulk.ts` does this. It gives what all parts get
  to the split itself. A part never gets what its split holds already, nor a split what each of its
  parts holds, so neither counts as changed.
- **A bulk action on a row changes what the row shows.** A filter may find only some parts of a split;
  `matchedPartIds` on the row names them, and is null when the row is the whole transaction. A target
  names a whole transaction by its id and the parts of a split by theirs, so a row that shows two of
  three parts sends the ids of those two. "All matching" means the same without naming rows: the
  lines the filter finds. What parts share, and deleting, always reach the whole split. The answer
  counts the splits that changed only partly (`partly`).
- The categories of a whole split picked by hand stay as they are, because its parts were given
  different ones on purpose; "all matching" and parts that are named do change them.
- `POST /api/transactions/bulk` answers with `undo`: what each line had before and what it has since,
  with lines that changed alike together. The browser keeps it for as long as the message with Undo is
  there and sends it to `/bulk/undo`; nothing of it is stored. A transaction in which any of that has
  changed again since stays as it is, with all of its parts, and so does one that was linked as a transfer
  since. What counts as set by hand, and who chose the category, go back too, so a rule may change the
  row again as before. A recurring bill that a transaction pays only because the change gave it another
  payee is open again. The code is in `src/server/features/transactions/bulk-undo.ts`.
- `changeInBulk` is for one change to many rows, picked or found by a filter. Rules do not go through
  it, because they give each row a change of its own; see Rules.
- `toReview` finds the lines that are not reviewed or have no category. It is only in `LedgerFilter`;
  the register offers it as its own view, `?view=review`.
- `text` finds accents and capitals either way: "epicerie" finds "ÉPICERIE". Other searches do the
  same with the SQL function `fold(column)` and `foldText(text)`.
- Compare a column with a list of ids through `inIds`, not `inArray`, which fails on long lists.
- Balances come from `accountBalance` and `balanceSeries`, which ignore exclusions. For several
  accounts, `readBalances(db, accountIds)` reads all of them at once and then gives the balance of any
  day, and the day the records of each account begin. `balancesOf` is the same for a list of days.
  `postedBalance` leaves out what was pending, as a bank does, and can count movements to come.
- The register lists transactions, not lines: `parent_id is null and deleted_at is null`. A filter
  finds lines, so it may find only some parts of a split: the row then shows what those parts add up
  to (`matchedAmount`). `matchedTransactions(db, filter)` is that list as a subquery, to sort and page
  through in SQL.
- By date and with no filter but accounts and dates, the register does not go through all that matches:
  `findByDate` takes one page straight from an index. The account and the date are the two values that
  triggers keep on the parts of a split as well, so the ledger reads them from the row itself; read any
  other value of a split from the parent. `ledger-plans.test.ts` holds how SQLite goes about these
  queries, and `ledger-answers.txt` what they answer on made-up records. A faster query has to give the
  same answers.
- The foot of the register counts transactions and adds up the lines that match, per currency: in is
  every line above zero and out every line below, so a split with both kinds of parts adds to both.
  These are plain sums and not the `countsAs` totals. Transfers and excluded lines are in them, so
  the net at the foot is the net of a report with the same filter only when no excluded line matches.
- `/transactions/print` is the register on paper, with the same search params as `/transactions`, built like
  `/reports/print` (a `.paper`, see Reports). The register itself loads 200 rows at a time and draws those in
  sight, so on its own paper a line says that it has only those and where the whole list is; Print beside Export
  leads there. `wholeListQuery` in `print-query.ts` reads every page of the list, 500 rows each, and then the
  totals. Each answer must name the same state of the records (`Open-Fin-Changes`), and the rows must add up to the
  totals. If not, something changed on the way and it reads them again: the sheet has the whole list as it was at
  one moment, or an error. One that could not be refreshed stays, and says so on paper too. It has no limit, but the rows are in tables of 1,000, one right
  after the other, because Chromium crashes when it breaks one table of some 30,000 rows over pages. In
  headless Chromium 5,117 rows opened in 0.5 s and made 171 pages, and 50,720 in 5 s and made 1,693. In an order
  other than by date, 50,720 take over half a minute to load, as each page goes through all that match.

**Writing transactions.** Never insert, update or delete `transactions` directly. The exceptions are
undoing an import, explained under "Importing", and deleting for good from the bin. Use `createTransaction` (`createTransactions` for many),
`updateTransactions` and `setParts` from `src/server/lib/transactions.ts`, and say who makes the
change: `manual`, `rule` or `import`. For many rows that each change differently, `updateEach` does in
one go what `updateTransactions` does for one change. Only `putBack`, for undoing a bulk change, writes
former values as they are and goes around the rules, because they would take them for a new choice; its
caller checks them (`undoChange` in `src/server/features/transactions/bulk-undo.ts`). The others keep these rules:

- `manual_fields` lists what the owner set by hand: payee, category, tags, notes, reviewed and each
  of the two exclusions. Changes by a rule or an import skip those fields, unless `overwriteManual`
  is set; they may still add a tag. `category_source` says who chose the current category.
- Send only the fields that change. One that equals the stored value is ignored, so a form that
  sends everything does not mark everything as set by hand. To make a transaction a transfer and
  still count it, send the category first and the exclusion in a second change.
- A transfer category sets both exclusions, as described under the domain rules. Code that must
  write rows in bulk takes them from `defaultExclusions`. `derived_exclusions` records which ones
  came from the category, so that the owner's and the rules' own stay when it changes.
- A split has no category: `setParts` clears it, the owner gets a 422 for setting one, and rules and
  imports skip it. Give `setParts` the ids of the parts that stay, so they keep their transfer
  links and attachments. Parts it is not given are deleted for good.
- The amount of a split only changes together with its parts: give `setParts` the new `amount`.
  Work out what is left for the parts with `src/shared/splits.ts`, which is exact to the cent.
- A change made from what someone saw a while ago says so, and gets a 409 `split_changed` when the
  amount or the parts are others by now: `expected` for `setParts`, and in the API `amountBefore` and
  `partsBefore`, which `parts` cannot do without. The tags of an existing part go as `addTagIds` and
  `removeTagIds`, because they may have changed as well.
- The parts of a split add up to it, and share its account and date. A trigger copies those two, so
  a migration that rebuilds `transactions` must create the triggers again.

**The bin** (`src/server/features/transactions/bin.ts`, `/transactions/deleted`) lists the transactions with a
`deleted_at`, however they were deleted. Nothing leaves it by itself. `restoreTransactions` brings them back,
also from the message with Undo, and `purgeDeleted` deletes them for good:

- It takes only what is in the bin, and by id. So "Empty the bin" sends the ids that the page shows, and what
  was deleted since the question stays.
- Parts, tags, links and attachments go with the row in the database, and the files after that (`deleteUnused`).
  An entry of a goal and an expected refund only lose their link.
- It leaves tombstones (`tombstonesOf` in `src/server/features/imports/tombstones.ts`, which undoing an import uses
  too), so no import brings the row back. One that no bank ever had gets one with its own id only, for the app's
  own export.
- One that the owner is still asked about (`readAsked` in `sync/posted.ts`) stays, and `kept` counts it. Without
  the row, the answer "Leave deleted" would have nothing to remember the new id with, and the tombstone could
  leave out what "Add" lets in.
- A pending one that is gone for good and then posts under another id, on another day or with another amount,
  comes in as a new transaction. Nothing is left to compare it with, and nobody is asked.

**Transfers.** Link with `linkLines(db, [oneId, otherId], by)` from
`src/server/features/transfers/link.ts`, which checks the two sides, drops what is left of older
links and gives both a transfer category: "Card payment" when the money goes into a credit account,
else "Transfers", unless they have one. `transferLine` is for what the owner enters in a form, and
can add the other side too. `linkAdded` is only for lines that the same database transaction has just
added, and leaves their categories as they are. Never insert into `transfers` directly.

- `updateTransactions` and `setParts` know nothing of links. A feature that lets the owner change the
  amount, date or parts of a transaction calls `changeTransaction` from
  `src/server/features/transactions/write.ts`, which moves the other side along in the same database
  transaction, or refuses with the code `linked_transfer` and changes nothing.
- The other side follows also when it is cleared or in a closed account. It cannot follow when it is
  a part of a split, which would no longer add up: the amount is then changed from there.
- A new date can move the other side across a balance that was entered or came from the bank. As a
  balance holds what happened up to the end of its day, that changes what the other account holds
  from then on, like moving the transaction there by hand does.
- `transfer_rejections` holds the pairs that the owner turned down or unlinked, in the order they
  had then. `undoLink` takes a link back without that, and is only for Undo. It brings the categories
  back too, unless one was changed since. `linkWithUndo` links and returns what `undoLink` needs: the id
  of the link, the category each line had, and the one that linking gave it, which cannot be worked out
  later because the amounts may have turned round. Once that link is gone it answers 409 `link_gone`, also
  when the two are linked anew.
- `suggestTransfers` offers opposite amounts in one currency, on two accounts and at most five days
  apart, that are not linked and have no other category set by hand. Each line is in one suggestion
  at most: that of the closest date, whichever side came first, and then of the older line, which is
  the one with the lower id.

**Linking from an import.** An import or a rule that finds both sides of a transfer calls `linkLines`
with `import` or `rule`, inside its own database transaction if it likes. The ids it returns go into the
one `transactions.changed` that goes out for the whole batch, each once. It keeps what the owner decided:

- A category set by hand stays, also when it is not one for transfers; the line then keeps counting
  as that category. Any other is replaced by the transfer category.
- Two lines that are linked to each other already are done. It returns no ids and changes nothing.

Rules come first. They decide on the drafts, and then, in this order:

1. The rows are saved, and `linkLines` links them. The transfer category replaces that of a rule, and
   later runs leave it.
2. The link sets both exclusions, also one that a rule names as off. So for each linked side that has a
   draft: `updateEach(db, [{ id, changes: {}, exclusions: draft.ruleExclusions }], 'rule')`. What is set
   by hand stays, and a later run has nothing left to change on that side. One thing does wait for it:
   a side that was there already has no draft, and when a rule names an exclusion of it as off, the run
   takes it off again.
3. `transactions.changed` goes out once, on which no rules run.

It refuses any other pair that it does not link, always with a 422 and one of the codes below. A refusal
changes nothing, also inside a larger database transaction, so catch it and go on with the next pair.

| Code | The pair |
| --- | --- |
| `missing_side` | One of the two was deleted, or was never there |
| `rejected_pair` | The owner turned it down or unlinked it, in either order. Only for `import` and `rule` |
| `already_linked` | One of the two is linked to a third line |
| `is_refund` | One of the two, or the split it is a part of, is a refund the owner waited for |
| `split_side` | One of the two is a whole split. Give the part instead |
| `same_account` | Both are in one account |
| `same_direction` | Both are money out or both money in, or one of them is zero |
| `other_amount` | In one currency, the amounts are not each other's opposite |

A bank's own ids go in `transaction_external_ids`, one row per source, because a transaction can
have one from a file, one from a sync and a new one once it posts. Look rows up there by account,
source and id. They stay with the account that reported them, so when the sync feature maps a remote
account to another account, it must move that account's ids along.

**Clearing.** `cleared_at` is the day a pending transaction cleared. A bank's balance holds the
transaction from that day on, so a wrong day counts it twice or not at all. File imports and sync
give `clearedAt` whenever they set the status to `cleared`: the bank's posted date, or the date of
the balance that came with it when there is none. Without it, the day is the one already stored,
otherwise today. Leave it out for transactions that were never pending.

**Writing balances.** Use `saveAnchor` and `setOpeningBalance` from `src/server/lib/anchors.ts`. An
opening balance is what the account held when the day began: the helper stores it for the day
before, so that an expense entered on the same day still counts. It refuses to replace a balance
from the bank or the owner for that day unless `replace` is set.

The page of an account lists its anchors with the source `manual` or `import` under "Balance
corrections", as `corrections` in `readDetail`. A change to an older transaction does not reach past
such a day, so the running balance can jump there, and the list says why. Only the owner's own can be
removed there. That of an import goes, or gives way to the one before it, when the import is undone.
An import or a sync that gives a balance for the same day takes its place, and undoing the earlier import
leaves that of the sync alone, also when both say the same. Those of a sync are not listed.

**Writing names.** Payees, tags and categories have a unique `name_key` next to their `name`. Write
both with `named(name)` from `src/shared/names.ts`, for changes as well: `set(named(name))`.
Category names are unique within their parent. The key tells accents apart, because bank files can
hold both "Été" and "Ete", but takes any space between two words for one, as a page shows it.

A record from before the key did that keeps its name and key until its name is changed. So never
compare the stored `name_key` alone: look a name up with `byNameKey` from `src/server/lib/names.ts`,
or a payee with `payeeNamed` from `src/server/lib/payees.ts`. Both find such a record too, but give
the one with the right key when two look the same, and so does `categoryFinder` for the paths in a
file.

Adding or renaming a payee, tag or category goes through `refuseTakenName` from
`src/server/lib/names.ts` first. It is stricter than the key, as names that differ only by accents
are the same to it, and it finds the records from before as well. It answers 409 `name_taken` with
the record that has the name in the details. A payee typed on a transaction is never refused:
`payeeIdFor(db, name)` in `src/server/lib/payees.ts` finds the one with that name, or adds one. The
name of a payee has one limit wherever it is made or changed: `payeeNameSchema` and
`longestPayeeName` in `src/shared/payees.ts`. Accounts have no key, but `createAccount` and
`updateAccount` refuse a name that another one has, also a closed or hidden one.

**Unused payees.** `usedPayees` in `src/server/lib/usage.ts` gives those that anything refers to,
for `isUsed` in the list of payees. It counts as `readUsage` does, with the transactions in the
bin (`inBin`), which come back with their payee. `usedRecords` does the same for categories and tags, in a
few queries for all of them, and undoing an import asks it which of its records to leave. A new place that
keeps an id has to be in both it and `readUsage`; `usage.test.ts` compares the two.
`POST /api/payees/delete` deletes several, and refuses when one of them has a transaction. With `onlyUnused`, which the page sends when it says that nothing
uses them, it refuses when anything does by now. Otherwise the page sends as `usedIds` the ones it
showed as still used elsewhere, and it refuses when that goes for any other by now.

**Records of the bin.** Transactions in the bin come back with their payee, category and tags, so
`readUsage` counts them too, apart from the others, as `inBin`. A request that deletes a payee, a tag or a
category takes as `inBin` how many of them the owner was told of, and refuses when there are more
(`refuseUntold`). For a selection of payees that is one number for all of them, which `deletePayees`
checks itself. So none loses a record before the page has said how it comes back. A category that only
they have still asks what takes its place, which they then get.

**Periods.** "Prior period" always comes from `comparePeriod`, or `compareRange` for the dates of a
filter, which compare finished periods whole and the one in progress with the same days of its counterpart; see "Comparing periods".
Move a date with `addMonths` and a period key with `addPeriods`. Stored date ranges are a
`DateRangeSpec`, resolved when read.

**Hooks.** `src/server/lib/hooks.ts` lets a feature react to another without importing it. Call
`registerListener` once in the feature's `routes.ts`, with a name and a phase; phases run in the
order fetch, normalise, rules, match, notify. After saving a change to transactions, and
outside the database transaction, call `await emit('transactions.changed', …)`. Daily listeners run
when the server starts and then once a day. One that fails, is cut short or takes over ten minutes
runs again within the hour, so it must be safe to repeat.

**Notices.** `src/server/lib/notices.ts` tells the owner what is new, in the app only. A feature that has
something to tell adds a *kind* in a file of its own and registers it in its `routes.ts`. The list, the
count, the settings page and the housekeeping then work without another line. The steps are in "Adding a
kind of notice":

```ts
// src/server/features/recurring/notices.ts, without what it leaves out
export const billDue = defineKind({
  id: 'bill_due', // stored with what was told, so it never changes
  name: 'Bill due soon',
  summary: 'A bill, a subscription or a transfer that repeats falls due soon and is not paid yet.',
  tells: 'each',
  fields: {
    days: { type: 'number', label: 'This long ahead', unit: 'days', min: 0, max: 60, default: 3 },
  },
  look: ({ db, today, settings }) =>
    listOccurrences(db, { from: today, to: addDays(today, settings.days), status: 'open' }, today)
      .occurrences.filter(({ kind }) => kind !== 'income')
      .map(({ seriesId, name, dueDate, expected, currency }) => ({
        subject: seriesId,
        period: dueDate, // each date is news once, also when it is moved
        title: `Due soon: ${name}`,
        text: [{ amount: Math.abs(expected), currency }, ' on ', { date: dueDate }],
        link: '/recurring',
      })),
});
// src/server/features/recurring/routes.ts
registerNoticeKind(billDue);
```

- `look` only reads, and returns everything that is so now, the most important first. It does not have to
  know what was told before: `notification_marks` keeps that, also after a notice is cleared away.
- `tells: 'each'` tells every subject once and for good: a transaction, a due date.
  `tells: 'change'` tells that something became so, and again only after it was not so in between: a low
  balance, a tracker over its target, a goal that is reached. It must return the subjects where it is not so as well, with
  `holds: false`, and a subject that it sees for the first time is only remembered.
- `period` is for what starts afresh, such as `period: '2026-12'` for a tracker with a monthly target. A
  subject that was seen in an earlier period is told from the first day of the next one.
- "Near" and "over" are two pieces of news, so they need two subjects: `${id}:near` and `${id}:over`. When
  one look finds both, `isQuiet` on the lesser one remembers it without a word. `oncePer` limits a change
  that goes back and forth to once a day, or once a month. See `src/server/features/trackers/notices.ts`.
- **Amounts go in `text`, never in `title`**, and as `{ amount, currency }`, so that they are hidden when the
  owner hides amounts. Dates go there as `{ date }`.
- `fields` are the settings with their defaults: `amounts` (one for each currency), `number` and
  `accounts`. The API checks them and the settings page makes the form from them. It refuses an account
  that is not there or holds no money, and names chosen ones that were deleted since in
  `missingAccounts`. Read old settings with
  a new field, or damaged ones, without any care: `look` gets the default for what is missing.
- A kind that goes by the settings of another reads them with `settingsOf(db, kind)` and names it in `goesBy`,
  so that it looks again when those change. See `projected-low-balance.ts`.
- `link` goes to the page that shows the cause. Something can be deleted by the time it is pressed, so
  that page has to say so. `/transactions?open=<id>` opens a transaction. A link has to lead to one of
  the `linkedPages` in `src/shared/notifications.ts`: a kind that gives another one fails, and the API
  never hands one out.
- One look of a kind makes at most 20 notices, and one more for what is left over, or one for each currency
  where the amounts differ. So many news of one kind never push out those of another. Give `sumUp` to say
  something useful about the rest. A number in it has to be the one that its link shows.
- **What was added:** `newLines(look, { scope: 'reports', from })` in `src/server/lib/notices.ts` gives the
  ledger lines that were added since the kind is on, which `ledgerLines` does not say. After a change it
  gives only those of what changed, in every other look all of them. So a look that failed, or never
  came because of a crash, is made up for the next day. A kind that finds its news in another way has to do so too:
  look at the last days, not at today, and leave it to the marks to tell nothing twice.

The kinds look after `transactions.changed`, once for the whole batch and in the phase `notify`, and once a
day. `transactionIds` holds what changed, or null for another cause. When something else is the cause, such
as a sync that failed, call `checkNotices(db, { only: ['sync_failure'] })` once that is saved. A kind that
throws is logged and has changed nothing. Nothing that goes wrong here fails the request, nor the kinds after
it.

What is told, and when:

| Kind | Subject, told once for each | Looks at |
| --- | --- | --- |
| `large_expense`, `large_deposit` | The transaction, however often it changes | Lines that count in reports, without transfers, dated in the last 7 days (a setting) up to today and added since the kind was switched on. One dated ahead is told once its day has come |
| `low_balance` | Each time the account goes below the amount | Today's balance of open accounts of the kind `cash` |
| `projected_low_balance` | Each time an account that is not low today is expected to go below the amount of `low_balance` | What the calendar projects (`projectAccounts`) for the next 14 days (a setting), for the accounts that `low_balance` watches and with its amounts, also when that kind is off. It says the lowest balance and the first day below. A change to a series or a refund waits for the next transaction or the daily look |
| `uncategorised` | Each time there come to be more than 25 (a setting), and once a day at most | Transactions without a category that are not reviewed, as many as the register shows |
| `bill_due` | The series and the due date | Open occurrences of the next 3 days (a setting), and those of the last 7 days (a setting) that were never told, because the server was off. Not what was due before the series was entered, nor from the day one of its accounts was closed |
| `tracker_target` | Near, and over: each once for a tracker and month | What was spent this month, as on the tracker's page (`listSpent`), against its target. Near is from 80 % (a setting) of what is spent, so not where the month is heading. A bill that passes both is told as over |
| `goal_reached` | Each time what is saved comes to the target | Active goals, also right after a change to a goal or its entries. One that is completed or archived, or has money set aside in a closed account, is remembered without a word, so reopening it is no news |
| `plan_low` | Low, and over: each once for a currency and month | What is left in the plan of this month (`readPlan`), against its income. Low is at 10 % (a setting) of the income or less, and over is below zero. A bill that passes both is told as over. Without income in the plan nothing is told. It also looks right after a change to the plan. A change to a goal, a series or an account waits for the next transaction or the daily look |
| `sync_failure` | The connection and when its failures began | The syncs since the last one that worked. At once when only the owner can help: sign in again, link again or choose an account. Else after three daily tries, as a provider can be away for a day. Failures of syncs by hand are not counted, because the owner sees those. Also when what came cannot be imported |
| `import_folder` | A folder that cannot be read: each time that begins. A file that cannot be read: its name and size. A file that waits for the owner: its content, so not again when it is read anew after a restore | What the watched folder keeps about its files (`readFolderNeeds`), after each look that found something new. What may pass by itself, a folder that is away or a file that cannot be opened, is told once it has lasted ten minutes. Not what was saved by itself, nor what the owner uploaded |
| `refund_overdue` | The refund and its expected day, so a later day is news again | Refunds still expected 1 day (a setting) or more after their day, in open accounts. Not one whose day was over when it was entered, or when it was moved to that day (`markAsTold`) |

- *What is so already is not news.* The first look of a kind says nothing. That is so on the first day, when
  the kind is switched on, and after a pause: a low balance that began during the pause is not told until it
  has been above the amount again. A transaction that was added during it is never told.
- A new setting is applied at once. Raise the limit for a low balance, and the accounts that are now below it
  are told. Lower the amount for a large expense, and those of the last days that were added since the kind
  was switched on are told.
- A change to the settings of a kind needs the `version` they had when it was made. When they are others by
  now, the API answers 409 `settings_outdated`, so two open tabs do not undo each other.
- A notice is history. It stays as it was told when the transaction changes or goes.
- Notices are cleared away after 90 days, except the newest 500.
- The bell in the shell asks for the unread count alone. It asks again when a feature that can cause notices
  changes, and every five minutes for what the server finds by itself. A feature with a new kind adds its
  name to `causes` in `src/web/features/notifications/queries.ts`, if it is not there yet.
- Nothing is shown as read, on or off before the server has it. A change that fails says why, and the pages
  ask again how things are.
- `/transactions?open=<id>` opens a transaction that may be in no list. The register asks for it each time,
  takes `open` out of the URL once the dialog is there, and says so when it was deleted. Whoever opens
  something else meanwhile keeps that, and the link is dropped. Whatever opens the editor with an answer
  that it waits for goes through `open` or `expect` of `useTransactionEditor`, which see to that. Another
  page that waits like this takes `useLateGuard`.

**Rules.** A rule says what to look for and what to change. `src/shared/rules.ts` has their form and
the engine, which is pure and never throws: `prepareRules` makes stored rules ready, each then has
`matches` for one row, and `decide` takes the rules that match and says what changes, and which rule
decided on each field. Imports, new entries by hand, previews and runs over what is there already all go
through `findRules` and `decide` in `src/server/features/rules/run.ts`, so a run does exactly what its
preview showed. `runRules` does the same for a single row, without the pauses and limits below.

- From the top down, the first rule to name a field decides on it, and tags add up. A rule with
  `stopProcessing` that matches ends the run for that row. Every rule sees the row as it was before
  any of them, so a rule never matches the payee that another one has just given. For the same reason
  a second run can find more to do: a rule that looks for that payee only matches from then on.
- Asked for one rule only, a run writes what that rule decides. The rules above it still go first.
- Text is compared without case, accents and repeated spaces (`matchText`), and only its first 1,000
  characters. The samples of a preview show no more of it either. The words of a group must
  all be there in their order, and any one group will do. "Bank text" is `original_description`. An
  entry by hand has none, so the payee stands in for it. An entry by hand is a transaction with
  neither a bank text nor an import.
- A regular expression goes through `readPattern` and never through `RegExp`, which a short pattern
  can keep busy for years. It works on the text as it is compared, reads its first 200 characters,
  and has no references back and no looking around. Never build SQL from a pattern. `[À-Ö]` or `[가]`
  is refused, because the text has no such characters once it is folded.
- An amount is a direction and a size: "out, more than 50" is every amount below -50.00. `between`
  includes both ends. Zero is neither in nor out. Sizes are in the currency of the account.
- A field the owner set by hand stays as it is, whatever happens to the others, unless
  `overwriteManual` is set. A note is only added where there is none, also then. A side of a linked
  transfer keeps its category.
- `payeeFromText` takes the payee from what follows the text, so only with `starts_with`, and after the
  longest of the texts that fits. `payeeAfter` drops references and numbers around the name and writes
  capitals as an import does. When no name is left, or one with a number like that of a card or an account,
  the rule names no payee and one below may. `payeeNamed` in `KnownRecords` then finds the payee there is:
  by its name, by that of one merged into it, or by a name with other accents.
- An exclusion that a rule names wins over the one a transfer category brings, also when two
  different rules give them. One that is the same as what the category brings is the category's, and
  goes when that does.
- Rules leave splits alone, both the whole and its parts. Those were divided on purpose.
- Stored rules are read with `readRule`. One that it cannot read does not run, and the list says so. A
  category, tag or account that is gone is left out of the rule, and never makes it match more.
- `POST /api/rules/preview` gives counts, samples and a `token`. `POST /api/rules/apply` takes the
  token and the same `ruleId` and `overwriteManual`. It answers 409 `preview_outdated` when it would
  make other changes, or replace other values than the preview showed. A token of a draft also works
  for the rule it is saved as. There is no undo: the owner agrees to the counts first.
- `match_count` counts the transactions a rule decided something about, in real runs only, never in a
  preview. The demo data makes these counts up, like everything else in it.

In the browser, `src/web/features/rules/` has the page, the form and the preview. `useRuleFrom` opens
the form for a rule like a transaction, as does `/settings/rules?like=<transaction id>`, and
`/settings/rules?rule=<id>` opens that of a stored one, unless another dialog was opened meanwhile. The
form takes out accounts and tags that are gone only once the list of them has loaded. Whatever
changes existing transactions shows a preview first, and its button states the count; there is no undo.

- Every rule comes with a `version`, which stands for what its form holds. A change, a switch and a move
  send the one they were shown, and get a 409 `rule_changed` when the rule is another by now, so a form
  that is out of date never takes back what another window did. It keeps what was typed and offers to
  load the rule again. Moving a rule, using it or turning it on or off leaves its version as it is.
- What a rule does that the form has no field for (`otherActions`) goes back with the save as it came. Give
  a new action a field in the form, and its key in `shownActions`.
- The form never drops a condition by itself: when all accounts of a rule are gone, it asks which to look
  in now.
- `useOfferRule` gives a function to call after the owner has given a transaction another category, or
  taken it away. It asks `GET /api/rules/offer`, where `planOffer` in
  `src/server/features/rules/offer.ts` says what to offer.

**Rule templates.** Ready-made rules for texts that many Canadian banks write are in
`src/server/features/rules/templates.ts`: a name, how the bank text begins, in or out, what the rule
does, and a made-up example. None is on by itself. "Add from templates…" on the rules page lists them
(`GET /api/rules/templates`) with how many transactions each would match now, the same number as in a
preview of that rule. `POST /api/rules/templates` makes ordinary rules of those that were picked, below
the rules there are, and changes no transaction.

- A rule does not store that it came from a template. It is known by its texts: while any rule looks for
  one of them, the template shows as added and is not offered. So a rule stays known with another name,
  other actions or some other texts, a rule of the owner's own for the same text counts too, and a
  template is offered again once its rule is deleted. That is why no two templates may share a text.
- A category is named as in the default tree and looked up by name and kind, wherever the owner moved it.
  When it was deleted, merged, renamed or hidden, or several have the name, the rule is added without
  one and the list says so. It never gets another. So each template also does something else.
- Where the text goes on to say who was paid, as after "e-Transfer sent", the rule takes the payee from
  there and adds a note.
- To add one, use shapes that are publicly known, and give it a line in `templates.test.ts` that it finds
  and one that it must not.

**What an offer promises.** "Always" is only offered for a rule that was tried: `runOnDrafts`, the same
step an import goes through, runs with it over the bank's text of the transaction, once with each payee
that an import can give that text. A rule above it that also looks at the amount or the account must
not be able to decide otherwise for another amount. When nothing passes, the offer is the filled-in
form, and no message says "always".

- A rule there is only gets another category, and only when it is on, looks for a text alone, does not
  stop the others and does nothing else than give a category, or a name to the payee, which the message
  then says. Otherwise there is a new rule above all others. "Always" never turns a rule on or moves one.
- The new rule also wins over older ones. The message says that it goes to the top, and names those
  rules (`over`). `findOverruled` tries the amounts and accounts where the limits of a rule begin and end,
  so it only names one that decides on some of these now: it gives another category, or keeps the rules
  below from giving any. The rule that gave the transaction its category is not named, as changing that is
  the point. After an entry by hand, one that is only for imports is named too.
- Where a rule looks for a pattern in the payee that fits no name known by now, the message says "may". It
  is only named when the pattern has to do with the bank text: it fits some of the words, or shares one.
- A rule with a pattern is never changed, because a large import may leave it out. One that looks for a
  pattern in the payee is taken to fit, because the import can give a name that no one knows yet.
- With a bank text the rule looks for that. One for the payee is only made where there is no text.
- After an entry by hand the offer is about entries by hand, and says so. It changes no rule that names
  payees for imports; the next import that files such a row otherwise has an offer of its own.
  The rule also files imports that come with that name, and the message says that too. A rule that is
  changed stays where it is, so there the message only says it once it was tried (`filesImports`).
- An imported row without any text gets the form: the next one like it has no payee to go by.
- It is worked out again when the owner says yes. If another rule is needed by then, it asks once more.

**Rules never hold up the server.** They run over every transaction, on the one thread there is.

- What a rule costs is counted in steps (`Work`), not in time, so it does not depend on how busy the
  machine is. After every slice of about 20 ms other requests get their turn.
- One rule may take a second or two and all of them together some ten. A rule that needs more is left
  out for all rows, not only for those that were left, and the others go on: in an import, a preview
  and a run alike. `slowRuleIds` names it. Only when it is the one that is previewed or run by itself is
  the answer 422 `rule_too_slow`, with its id in `details.ruleId`; that one always gets its own second
  or two, whatever the others took.
- A preview stops when whoever asked for it has left. Give `previewRules` the signal of the request.
- A rule is refused when it is saved with patterns that are too large, by themselves or together. There
  is room for 300 rules, and the lists in a rule have limits too. It adds at most 10 tags, because each
  of them makes the write below longer.
- A run works out its changes while others may write, and saves them in one database transaction, only
  if nothing was written in between. Otherwise it starts over. That one write cannot be cut into
  slices, so it is made of few statements, however many rules and rows there are. It is the longest
  that others wait: under a second for 30,000 rows, and one to three when each of them gets 10 tags.
  Tags of several rules add up, and so does that time.
- A pattern on long texts in a script other than Latin takes more time for each step than others. A rule
  with such patterns is refused too, only later.

**Rules on an import or a sync.** *Before saving*, emit `import.normalise` with `{ db, drafts, slowRuleIds: [] }`. That runs the rules,
in the phase `rules`, over the drafts as earlier phases left them.

- Rules may change `payeeName`, `categoryId`, `tagIds`, `notes`, `reviewed` and the two exclusions. They
  replace what the file said, except a note. They never change the account, date, amount, status, ids
  or `originalDescription`.
- A category from a rule comes with `categorySource: 'rule'`. One that you fill in yourself, before or
  after, is `'import'`.
- **Leave the exclusions undefined**, unless the file or the owner says something about them.
  `createTransaction` works them out from the category, and what is given wins over that. A rule that
  changes one that was given updates it, so what is on the draft afterwards is always right to save.
- Nothing is saved or counted, so a preview can be made as often as needed, each time from fresh
  drafts. A rule that changes in the meantime only counts once the preview is made again.
- `slowRuleIds` has the rules that were left out because they took too long. Show the owner their
  names: in the preview, in the result of the import once it is saved, and for a sync, which has no
  preview, with its result.
- `ruleExclusions` has the exclusions that rules name themselves, apart from what a category brings. It
  is for `fillFromDraft` below and for a side of a transfer that the import links. Leave it as it is.
- A listener that fails makes the emit fail. Let it: the preview is not made, nothing is saved, and
  the owner sees the error and can try again. Never go on without the rules, because rows without
  their categories look just like rows that no rule is for. A sync does the same and leaves its cursor
  where it was, so the next one brings the same rows.

*What the owner chose in the preview* is set by hand. Put the value on the draft and its field in
`manualFields`, for example `{ categoryId: null, manualFields: ['category'] }` for "no category". Rules
leave such a field alone when the preview is made again, and `createTransaction` saves it as set by hand
(`manual_fields`, and `category_source` `manual`) although the import adds the row. So a run of the rules
keeps it later on. Tags are the exception, because they add up: a draft with `tagIds: []` as the owner's
choice is saved without any, but a later run adds the tag of a rule. A choice for a whole category of the
file, such as "their Groceries is our Food", is a mapping and no such choice. To tell whether the owner
has worked on a row since, compare its `manual_fields` with those of the draft.

*From a draft to a new row*, call `createTransaction(db, values, 'import')`, also for a sync, with the
draft as `values` except:

| On the draft | In the row |
|---|---|
| `payeeName` | `payeeId`: from `payeeIdFor(db, name)`, or null without a name |
| `externalId` | `externalIds: [{ source, externalId }]` |
| `ruleIds` | nothing; keep them for `transactions.changed` |
| `ruleExclusions` | nothing; a new row takes the exclusions of the draft |
| nothing | `importBatchId`: the batch. A sync has one for each run |

A row with neither a batch nor a bank text counts as entered by hand. Most rules then skip it.

*A draft that matches a transaction* that is there already, such as a pending one that has cleared
or one the owner entered, never replaces what that has. In the database transaction of the import, in
this order:

1. What the owner chose for it in the preview, if anything, as `manual`:
   `updateEach(db, [{ id, changes, exclusions, manualFields: draft.manualFields }], 'manual')`, with only
   the chosen fields in `changes` and `exclusions`. `manualFields` marks them as set by hand also when
   the transaction has that value already, so no rule changes them later.
   A split has its categories on its parts and answers 422 `split_category`, so leave the category out
   for one, and do not offer it in the preview.
2. `const ruleIds = fillFromDraft(db, id, draft)` from `src/server/lib/drafts.ts`, also without any
   rules. It writes the category if there is none, as `import` or as `rule`, whichever it came from; the
   tags, added to those there are; `reviewed`; and the exclusions. Those that the draft has because of
   its category only come along with that category, and one that a rule names always does. A side of a
   linked transfer gets no category, as in any run of the rules. It leaves alone what is set by hand,
   on the transaction or in the draft, and everything on a split or a part. So an empty transaction
   ends up just like a new row from the same draft.
3. `updateTransactions(db, [id], …, 'import')` with the bank's own facts, and with a payee and a note
   where there is none.
4. The bank's id: insert `{ source, externalId, accountId, transactionId: id }` into
   `transaction_external_ids`, so that the next sync knows the row. `createTransaction` does this for a
   new row, and nothing else does it for a matched one.

The row counts as a match for the rules that step 2 returns, which are none when nothing changed. To
undo it later, keep the columns and the tags as they were before step 1. A draft that is a duplicate
changes nothing and counts for nothing.

So rules do run again when a pending row clears, on the text the bank posts, but the category they
chose the first time stays.

*After saving*, outside the database transaction, emit `transactions.changed` once for the batch, with
`source: 'import'` or `'sync'`, never with `newIds`, and with `ruleIds`: those on the draft of every new
row and those that `fillFromDraft` returned for every match, one after another with repeats, which is how
they are counted. Rules do not run on this event, except on what the owner has just entered (`newIds`),
and then only those with `applyToManual`. That includes the other side of a transfer when it is made
along with the entry, but not one that was there already, which is only in `transactionIds`. An edit
never runs them: it would bring back a tag that the owner has just taken off.

*Undoing an import* does not lower `match_count`. It says how often a rule was of use, not how many
transactions it stands for now. Emit `transactions.changed` without `ruleIds`.

**Merging and deleting.** The database refuses to delete a category or payee that is in use. First
call `reassignCategory`, `reassignPayee` or `reassignTag` from `src/server/lib/reassign.ts`, with the
replacement or null. They change every record that refers to it, soft-deleted transactions
included, and also the ids kept in JSON (rules, trackers, saved filters and reports, settings,
import batches), which the database does not check. A new JSON column that keeps ids goes in
`storedIds` there, which also says what `readUsage` of `src/server/lib/usage.ts` counts it as: that
tells the owner what refers to a record before it goes. Merge a category only into one of the same
kind, because the exclusions of a transfer differ, and never take a transfer category away without
another in its place. A filter with a category also covers what is under it. When that moves
elsewhere, give its ids as `released`, and the filters name them from then on. Rules hold a
payee's name, not its id: call `renamePayeeInRules` when it changes. A rule that gives this payee then
gives the new name, and one that looks for exactly this payee looks for both, because the bank goes on
sending the old one. An account that is deleted
stays in the rules for it: such a rule finds nothing there, and the owner is told. Tell others with
`emitChanged(db, ids)`. Ids inside longer text, such as a `dedupe_key`,
are not replaced.

*Two transactions that become one*, as when an import finds that a row is there twice: what points to the one that
goes has to move to the one that stays before it is deleted. That includes the link of a goal's entry
(`goal_entries.transaction_id`), which the database would otherwise only empty. Nothing merges transactions so
far: an import fills in the one that is there, so a link to it stays. Whatever merges two first has to do this,
with a test.

**Seed modules.** Add `src/db/seed/<feature>.ts` exporting `(context: SeedContext) => void` and list it
in `seedModules` in `src/db/seed/index.ts`. Use `context.today` and `context.random`, never the clock
or `Math.random()`, and look up earlier records by name. A module may link the base transactions to
its own records through `updateTransactions`, for example to a recurring occurrence, but may not
change their amounts, dates or categories, because the other modules rely on them.

## Bank connections

`src/server/features/sync` fetches from a bank through a provider that the owner signed up for. The
app never asks for a bank password and never signs in to a bank by itself.

- **Providers** implement `SyncProvider` (`provider.ts`): `connect`, `listAccounts` and `fetchSince`.
  A new one goes in `setup.ts` and in `syncProviderIds`. It sends every request through the
  `access.http` it is given, which counts it, and throws a `ProviderError`, whose messages are
  fixed. Amounts leave it as minor units with the sign that the bank sent.
- **The network** is reachable only in production. Everywhere else `configureSync({ http: null })`
  leaves just the `mock` provider, so no test and no development server can contact a bank. Its
  tokens are in `mock.ts`. `http.ts` calls public `https` hosts only, and follows no redirect.
- **The secret** is in `sync_connections.secret`, **as plain text**. Anyone who can read the database
  file, or a backup of it, can read the bank data that the provider gives. `openDatabase` therefore
  lets only the owner of the file read it (mode 600, with its `-wal` and `-shm`), and has SQLite
  overwrite what is deleted. Whatever writes a copy of the database must give it mode 600 too.
- **An old secret** is erased when its connection is deleted or linked again. Overwriting is not enough
  for that: the row grows with what waits, and when SQLite moves a row that grew to another page, a copy
  stays behind in the old one. So `clearLeftovers` writes the file anew (`vacuum`) and empties the
  write-ahead log. A mark in `settings`, saved along with the change, makes the next start do it when
  this was cut short, before the server answers anyone. **When the app is killed in between, the old
  secret can still be in the file until that next start.** It also stays, with a warning in the log,
  while another process keeps reading the database for more than five seconds just then. The daily work
  tries again. The file has mode 600 all along. `openDatabase` does not empty the log, because that
  would break a change that another process has under way.
- **Two copies of the app** can use one database, so whatever reads before it writes goes through
  `inOneStep`, which takes the write lock first. Otherwise SQLite refuses the write, and a token that
  works only once would be used up with nothing saved.
- Only `readSecret`, `isCurrentSecret` and `saveSecret` (`store.ts`) touch the secret. Whatever handles it runs in
  `guarded`, because errors of the database, of `URL` and of `JSON.parse` quote what they were given.
  An answer that repeats it anywhere, an id included, is refused. `sync.test.ts` looks for it in every
  log line, every answer and every file of the database.
- **Requests** of the last 24 hours are counted per connection, before they are sent. A few are kept
  for the daily sync, so syncs by hand cannot use them all.
- **A sync** saves all of an answer or nothing. It asks again for the last days before the previous
  sync, because banks post late, and leaves out the rows it had already, unless they changed. What it
  brings waits in `sync_connections.state` until it is imported, see the hand-over below. An account of which anything may
  be missing asks for the same days again the next time.
- **A complete answer also clears up what waits** (`withoutOutdated`): rows that have another form by now,
  and rows that the bank no longer has, such as a pending one that posted under another id. An answer that
  may lack something never does, nor does one without any rows. A row that posted more than 27 days ago
  goes only when the bank sent something as old, because a bank can stop going back that far. For
  pending rows that wait, the bank is asked as far back as they are.
- **After "Link again" to another host** the ids say nothing: the same one can be someone else's account.
  What waits from the old host stays, marked with its host, and is not handed over until the owner has
  agreed with what the new one sends and that has been complete once. Then the new host's rows take the place of the old ones
  from the first day on that its complete answers had (`sentFrom`), and before it those of the same day and
  amount as one of its own (`dropReplaced`). Each of its rows replaces one, once (`replacedBy`), because two
  that look the same can both be real. A pending row of the old host goes too when it is no older than 27
  days. Older ones stay. When the owner sends the account at the bank to another account here, rows and ids
  of the old host do not go along.
- **Answers without rows** prove nothing. Until a complete answer had rows, each sync asks for all the days
  again, and later on for those since a week before the last one that had some (`rowsAt`), but for no more
  than a first sync does.
- **The owner's check** is for one reading (`readingOf`): host, account at the bank, account here,
  currency and switches. Whatever changes any of them calls `dropCheck`, and the owner is asked again.
  An account whose currency at the bank differs from the one here gets nothing until it is mapped
  again.
- **How the bank writes money out** (`signs.ts`): some write it above zero, and nothing that they send proves it. So the
  owner is asked with the first rows of each account, and until then nothing is imported (`sign_unknown`). It is never
  guessed. The answer is kept in `invertAmounts` for each link and host, since a new host can do it the other way.
  State (`waiting`, `handedOver`, `posted`) has each amount as the bank sent it. `asHere` gives it as Open Fin has it, and every
  place that shows an amount, imports it or compares it with one of another host or of a transaction must use it.
- **When the owner changes that answer**, it holds for what comes next, and the next rows are checked again. No transaction is
  turned round. The imports from before are in `importedOtherwise`, and the Amounts dialog leads to them, to be undone. After
  that, the next sync asks for all days again and brings the rows back the right way round (`readUndoneAgain`). A correction
  of a row from before is read as that row was. A pending one from before posts the new way, and the run says so.
  Rows from before have the other sign, so they are found by it too: a known id with exactly the opposite amount is the
  same row whatever its text is now (`eitherSign`), and a row with a new id is also compared the other way round with what
  those imports added (`noteOtherwise`, and `findPosted` for what the owner deleted). An import that has rows of
  both signs, because one posted after the change, is in `importedBothWays` and stays named after a change back.
  An import that was undone before the change is another matter: the change brings back its rows of that account only. The
  dialog names it and says so (`readUndone`), until its rows were asked for again (`broughtBack`).
- **Ids** of transactions are stored as `host/account at the bank/id`, because a provider's id is
  unique within one account only. Their `source` is `provider:host` (`idSourceOf`). So for the import each
  host is another source, and it knows a purchase that an earlier host sent by its day and amount. It then gets the
  id of the new host as well (`noteIds`), or the next equal purchase would be taken for it and never be added. When
  the account at the bank is mapped to another account here, its ids go along (`moveIds`): what was
  imported stays where it is and does not come again.
- **The hand-over**: `nextHandover(db, connectionId)` gives the oldest waiting result as parsed rows
  with their routes, for the accounts whose first rows the owner has agreed with. `importWaiting`
  (`import.ts`) saves them with `createFromSource` and `commitBatch`, right after each sync and as soon as
  the owner agrees. What the sync changes itself (`saveOwn`: ids, corrected amounts, what waits) goes through
  `alongside`, which gets the transaction of the import and the rows as they were reviewed, so both are saved or
  neither is. It runs before the import changes anything and is not in `BatchChanges`, so an undo of the import
  leaves it. The last step is `finishHandover`, which throws when an account or its check has changed since, and
  then all is read again. What cannot be imported goes on waiting, `lastError` says so, and the next sync tries again.
- **A row that comes again under its id** is skipped by the import, even with another amount. `correctRows`
  changes the transaction first, but only when it still has the amount that the bank sent before and is
  not split or linked, and gives it the content key of the new amount. Otherwise it stays as the owner left it, and the run says so (`changed`).
  With another text too it changes nothing, because the bank can have used the id for another purchase, and the run
  says that. The correction belongs to no import: undoing the one of that sync leaves the new amount, and the run says
  so. Undoing the import that added the transaction removes it, without asking about the amount.
- **An amount that the owner gave a pending transaction** stays when it posts with the amount that the bank had before
  (`settleAmounts`). When the bank posts a new amount, that one counts, also when it had changed it while the
  transaction was pending: `correctRows` notes the content of such an amount. The run says so in both cases.
- **Rows that the bank still has** go along at the end of the hand-over (`knownBeside`), although nothing about
  them changed: what is pending, and what a new row looks the same as. The import gives one transaction to
  one row, so another purchase at the same shop, or a second equal one of the same day, is not taken for one of
  them. That goes for those that were deleted for good too, by their tombstones, and `noteIds` gives those the
  id of another host as well. `findImported` reads all of them at once, as an answer can have thousands.
- **One that posts with another amount while it is split or linked** keeps its amount and gets the id, but is
  no longer pending (`postBlocked`). Otherwise the next purchase at that shop would be taken for it.
- **Two ids of one transaction in one answer** are two purchases (`tellApart`). That comes about when an answer
  lacked a pending row, and one that posted with the same amount was taken for it. The first is new again then.
- **The balance** of a bank is from the middle of a day, and `account_balance_anchors` holds the end of one. So
  the hand-over takes off what posted on that day and gives the balance of the day before. It gives none when
  some rows of that day may be missing, and never replaces one that the owner entered. A balance that is
  only "available" is not read at all.
- **A pending row that the bank no longer has**, such as a cancelled hold, is noted in `missing` (`vanished.ts`)
  by each complete answer that has rows, and forgotten when the bank has it again. For these, too, the bank is asked
  as far back as they are. When it is missing on a second day, it is deleted, and the run says so. The transaction
  gives up its bank ids and its content key then, so that a purchase which posts later is a new one, and not one that
  the owner had deleted. Undoing the import works as before.
- **One that posts late**, with a day before those that are asked for again, is let through (`postedLate`) when it has the
  id of a transaction that is pending here and no longer at the bank, or an unknown id with the same amount or text.
- **Never by itself** goes one that the owner changed, flagged, reviewed, split, linked, gave a file or entered by hand,
  nor one that only an earlier host knows. The owner is asked on the Connections page (`SyncLink.vanished`), and
  `POST /api/sync/links/:id/vanished` removes or keeps it.
- **A pending transaction that the owner deleted** stays deleted when it posts under its own id. Under another id, nothing
  says for sure that it is the same purchase. So a row that the import would take for it, if it were not deleted, is
  held back in `posted` (`posted.ts`): it is in no account and in no figure, and the owner is asked beside the ones above
  (`SyncLink.posted`). `POST /api/sync/links/:id/posted` brings the transaction back as it posted, or leaves it deleted
  and has it known by the new id and content. Nobody is asked while the bank still has the deleted one, because then
  the row is another purchase. The import looks a week around a row, but for a deleted one `findLate` looks up to 31 days
  (`HOLD_DAYS`) after its day, because holds of hotels and car rentals last that long. Each is asked about once: after the
  answer, or once it posts under its own id, it is no longer pending.
- **What the bank posts or corrects for a transaction that is in an account of another currency by now** is held
  back in `posted` as well (`findInOtherCurrency`), before the import or `correctRows` can touch the transaction, which
  stays as it is. The bank's id says which transaction it is, also when the row looks the same as another purchase by now.
  The owner is asked in the same place (`SyncLink.otherCurrency`) and answers through the same call.
  - "Add" gives the bank's id to the row, which comes in as another transaction (`asAnother`). It is compared with
    nothing, so it never takes the place of one that looks the same. "Leave out" has the transaction known by that id
    and content, so the row does not come as a new one later, nor from another host. Either way the question is over, and
    only another change of the bank asks again, when the row was left out.
  - While it is open, only a later form of the same row, or that row from another host, takes the place of the earlier
    one. Another purchase that looks the same comes in for itself (`Handover.asked`). When two rows for the transaction
    change at once, the one with its own id is the question, and the other comes in for itself. When the bank takes a
    correction back (`takeBack`), there is nothing to ask any more. The same goes when another host still has the row
    as it was: unless it sends the changed row too, one like the transaction is the transaction (`byContent`).
  - A row that was left out for one that is still pending there is shown to the import beside an equal new one
    (`knownBeside`), so that the new one is not taken for it.
  - When the owner moves the transaction back, or deletes it, the question goes and the import takes the row as any
    other, in the last form that the bank sent. `before` keeps what the bank had sent until then, so a correction still
    counts as one. When the account at the bank is mapped to another account here, the question goes along.
- **Not done yet**: a bank that writes some purchases above zero and others below it cannot be read. When purchases of nearly the same amount at one shop are
  pending just while the owner moves to another host, one can be taken for the other, and then one can be there twice. With
  three amounts at one shop, one can also be lost: in 2 of 200 made-up histories. A transaction that the owner
  deleted comes again when another host sends it with another text. A bank that moves a row to another day under the
  same id does not move the transaction. When the owner moves a pending transaction to a later day than the bank has, the
  bank is not asked as far back as it needs to be, and the owner can be asked about one that the bank still has. Once no rows of
  an earlier host wait, the answer about how that one writes money out cannot be changed.

## Adding a kind of notice

For a feature that has something to tell the owner. "Notices" above says how it all works and has a whole
kind as an example. The steps:

1. **Write the kind** with `defineKind` in `src/server/features/<feature>/notices.ts`. `look` reads what is so
   today and returns it; it never writes, and does not ask whether it was told before. Take the figures from
   the function that the feature's own page uses, so that the two agree.
2. **Choose what makes it the same news**, by `tells`, `subject` and `period`:

   | It is | `tells` | `subject` | `period` |
   | --- | --- | --- | --- |
   | news once and for good: a large expense | `each` | the transaction's id | none |
   | news for each date: a bill is due | `each` | the series' id | the due date |
   | news for each time it begins, and what went before is stored: a sync fails | `each` | the connection's id | when these failures began |
   | news each time it becomes so: a goal is reached | `change` | the goal's id | none |
   | news when it becomes so within a month: the plan runs low | `change` | what runs low, with `:near` or `:over` for two levels | the month |

   With `change`, also return what is not so, with `holds: false`, and add `oncePer` when it can go back and
   forth. A subject seen for the first time is only remembered then, so a connection that fails from its
   first sync on would never be told: use `each` for that.
3. **Say it**: the title without amounts, amounts and dates in `text` as `{ amount, currency }` and `{ date }`,
   and a `link` to a page in `linkedPages` that shows the cause.
4. **Register it** once in the feature's `routes.ts` with `registerNoticeKind`. The settings page, with the form
   for its `fields`, needs nothing more.
5. **Make it look** when its cause is saved. A change to transactions and the daily work do that by themselves.
   After anything else, call `checkNotices(db, { only: ['goal_reached'] })` in the route or the job, outside
   the database transaction. It never throws.
6. **Add it to the table** "What is told, and when" above, and test it as below.

What goes wrong most easily:

- **The first look of a kind says nothing.** It only learns how things are, so that an update of the app does
  not tell what is old. A test therefore calls `checkNotices(db)` before it makes the news.
- **A day can be missed**, because the server was off. Look at the last days, not at today alone. The marks see
  to it that nothing is told twice.
- **New transactions** come from `newLines(look, { scope: 'reports', from })`, never from `ledgerLines`, which
  does not know what is new.
- **A closed account** gives no news from the day it was closed on, `toIsoDate(new Date(closedAt))`. Leave it out
  in `look`; `listOccurrences` does so already. A subject that is left out keeps what was remembered.
- **At most 20 notices** come out of one look, the first ones that `look` returns, and one more says how many
  are left. Return the most important first. Give `sumUp` when that last one should have a link or say more.

The test is `src/server/features/<feature>/notices.test.ts`, and goes through the API:

```ts
const { db, app } = testApp();
const call = requester(app, '/api');
const told = async () => {
  const { items } = (await call('GET', '/notifications')).body as NoticeList;
  return items.filter(({ kind }) => kind === 'goal_reached');
};

checkNotices(db); // the first look says nothing
// … reach the goal through the API
expect(await told()).toHaveLength(1);
checkNotices(db, { isDaily: true });
expect(await told()).toHaveLength(1); // told once
```

Test also what must not be told: what was so before the first look, the day an account was closed, and the
same news after a day without a look, with `checkNotices(db, { now })`. The tests of all kinds together
only name those they know, so a new one changes nothing there. The demo data need not show it.

## Reading bank files

`src/server/features/imports/` turns a file into rows and says what each row is. These parts write
nothing to the database:

- `decode` finds the encoding and the format, and refuses what is not a bank file.
- `detectCsv` proposes which column holds what, and `examine` lists as `questions` what the file does
  not prove about that, or about any other mapping.
- `parseCsv` and `parseOfx` both give a `ParsedSource`, so nothing after them depends on the format.
- `compareRows` says of each row whether it is new, seen before, deleted by the owner, or the same
  as a transaction that is already here in another form.

**Detection proposes. Only proof or the owner decides.** A wrong sign turns spending into income, so
whatever is not proven is a question, with a reason, the number of rows it is about and some of their
lines. The sign is examined for each account in the file, with that account's own kind, and proof for
one account says nothing about another. It is proven in three cases and no others:

- A column that is called a balance goes up with money in, in an account that holds money. A card or a
  loan can show what is owed or what is left, so no balance proves it there. Neither does a column
  with another name: a total of what was spent moves with the amounts too, the other way. A balance
  checks the rows whose steps it follows, once the dates and the order of the rows are certain. It
  proves nothing while it could as well be the balance *before* each row, or that of the start or the
  end of the day, with other signs than the file seems to have.
- A profile states it: a built-in one, or the owner's answer for this account.
- The file is OFX, where the specification defines the sign. A type such as `DEBIT` on a positive
  amount is a question, and so is every amount when the mapping turns the signs around.

**A row that the balance did not check** (the oldest one, a pending one, one without a balance) is
proven only by a witness: a checked row of the same account, with the amount in the same column, the
same words and the same marks, where that column, word or mark is what says the direction. An amount
that is only a number, with a minus or without, is never proven this way. A pending purchase without
a minus looks exactly like a deposit, so such a row is always asked about, which means that the oldest
row of most files with one amount column is. The answer is kept for the account, so this costs one
question per account.

Names of columns, words such as "Debit", the share of minus signs and the kind of account shape the
proposal. They never prove a sign and never take a question away. What else can be wrong:

- `amount`: another column holds money too, whatever it is called, and no balance moves by the chosen
  one. Rows with more or fewer cells than the others are a question of their own. A balance settles
  the rows it checked. It settles the others only if no other column, or pair of columns, says the
  same as the chosen one in every row it checked: an amount in another currency can be the same for
  years, and differ in the one row that no balance reaches. A column that is called a balance is
  never taken for the amount without this question.
- `date`: another column has other dates, and the chosen one is not the only one called posted.
- `dateOrder`, `decimal`: another way reads the column just as well.
- `words`: a type column has a word that nobody placed. Its rows cannot be read until then.
- `rows`: rows that hold money and cannot be read, such as one that is shifted by a cell, and every
  row with a day and no amount, unless it says that it is a balance or a total. An amount that cannot
  be read is never taken from another column. **Every row of a file is read, or is named by a question,
  or has no money in it and is counted.**

**An amount can name its currency** (`currenciesIn`): "US$5" and "5 USD" do, and a plain "$" does not. That
is the currency of the row, as one from a column is, so it only goes to an account in it. A balance names
that of its account in the same way. A mark is about its own row alone: the rows of the account that have
none stay without a currency, go where they would without it, and have a route of their own
(`mainCurrencies`). A row whose column, amount and balance do not name the same one cannot be read.
Marks alone never split a running balance: all rows that go to one account are followed together, as
without marks, and only a row that goes to another account is passed over (`followAccounts` in `csv.ts`).

**Where rows of another account stand between them, nothing is compared across those,** so a file of two
accounts in turn could go against its balances unseen, and a saved answer would settle its signs. The
balances of each account are therefore also followed alone (`isAgainst` in `csv.ts`). When they clearly go
down with money in, in an account that holds money, its sign is `contradicted`, which no saved answer
settles. That is all it does: it never proves a sign, and how the file is read, its rows and its balances
do not depend on it, because one balance that both accounts share can look the same by chance. What stays
open:

- The first reading of such a file still has the signs the wrong way round, until the owner says that it
  went the other way in every account.
- A saved answer still settles the question when no account has balances that can be followed alone, as with
  one or two rows, all rows on one day, a row missing among them, a balance that is wrong, balances from
  before each row, or amounts that the balance before each row explains as well, such as all of one size.
- A right file with one shared balance that is sent to two accounts can get the stronger question by
  chance, and so can one of two accounts whose days run one way and the rows within a day the other, with
  small amounts that repeat. It then gets it each time, as "This is right" against a balance is never kept
  for the next file.

The reasons are `missing` and `several` for columns, `unproven` when nothing in the file can check it,
`contradicted` when the file also says otherwise, `reversal` for single rows that go against their
column, and `unread`.

`generator.ts` writes files of which the truth is known, and `detect.test.ts` fails when one is read
wrongly without a question about that very row, or when a wrong row counts as proven. A new layout
belongs in there.

**What makes two rows the same,** in the order in which it is tried. Each transaction is claimed by
one row at most, and the order of the rows in the file does not matter:

1. The bank's id. It is not trusted when a file has it twice, when both the amount and the text
   differ, when the amount differs and the days are more than 7 apart, or when the mapping says that
   the ids are not stable.
2. The content: account, date, amount and text, counting repeats. This also recognises rows that
   were deleted for good.
3. The same amount in the same account, the same payee first and then the nearest day: within 7 days
   for a transaction entered by hand or still pending, and within 3 days for one that came from
   another kind of file, if this file covers its day and their ids do not say otherwise.
4. A pending transaction of the same payee within 7 days whose amount changed when it posted, such
   as by a tip.

**A row whose content is recorded never claims a transaction entered by hand.** Content is therefore
compared before amounts, although such a match would otherwise come first. If not, importing a file
again could take a hand-entered purchase of the same amount in the same week for a row that is
already there, and the purchase would disappear into it.

**OFX is read by our own code** (`ofx.ts`), not a library. Banks write files that break the standard,
and the library we tried, `ofx-js`, rejects the whole file over one empty element. It also makes the
names of elements into the keys of objects, which is not safe with files from elsewhere. Ours reads
the few elements we need, in one pass, and skips the rest. A file without its closing tag is refused,
because the last amount could be cut short, or an account could be missing.

**A transaction in OFX can be in another currency than its statement.** Section 5.2 of the OFX
specification (2.3) has two elements for that: `CURRENCY` means that the amount was not converted,
so the row is in the currency it names, and `ORIGCURRENCY` that it was, so the row stays in the
currency of the statement. A row in another currency is never added to an account as if it were in
its own: it needs an account of its currency, or is left out.

## Importing

Whatever rows come from, they take the same way through `src/server/features/imports/`:

1. `createFromFile` reads a file, and `createFromSource` takes rows that a sync has read already.
   Both keep a preview in `import_batches` and change nothing else. The text of a file is kept there
   too, to read it again with another mapping, and goes when the import is saved or thrown away.
2. `setUp` and `decide` change the preview. What each row is gets worked out again every time it is
   shown or saved, because the records change in between.
3. `commitBatch` saves it, all or nothing, and then emits `transactions.changed`.
4. `undoBatch` takes it back.

Mappings and saved profiles are described in [`import-profiles.md`](import-profiles.md).

**An import is saved only when nothing is open, and only as the owner saw it.** `blockers` in the
preview lists all that is open: questions about the reading, an account to choose, or no rows. A
commit is refused with 422 while it has anything in it, and a page goes by that list and decides
nothing itself. `plan` stands for how the file is read, for which kinds of account, and for what will
happen to each row: its values, what is done with it and the transaction it is matched with. **Every
change to a preview names the plan that the owner had in view, in `expect`:** the setup with its
answers, the decisions on rows, and the commit. If the plan is another by now, the answer is 409
`preview_changed` with the preview as it is, and nothing is stored. Otherwise someone could agree to
the sign of a bank account that has just become a card. In the same way, a decision about a row counts
only while the row is what it was when the owner decided.

Each page of rows names the plan it is of. The import page offers the button only when `blockers` is
empty and all rows on screen are of the plan it would send, so what the page adds can only hold an
import back: a change that is half made or on its way, and rows that did not come. A question it
does not know is shown and cannot be agreed to. Each change is made from the latest preview when its
turn comes, so two quick ones never undo each other. It names the plan that was on screen when it was
made, moved on only by the owner's own changes in between. A choice for a row goes by the plan of the
rows, and a change to how the file is read ends that: the rows are others then.

The rules run when a file is read. So when somebody comes back to a waiting import, the page sends its
setup again with nothing changed, and a rule that was added since counts too.

Two calls take no `expect`, because neither can change the ledger, whatever the owner overlooked.
Throwing away a preview is refused once the import is saved; it loses the choices made in it, and
uploading the file again gives a new preview. Deleting a profile only means that the next file of
that kind is asked about again.

**An answer counts for one question, one reason and one reading** (`answers.ts`), and one about the sign
or the bank for one account in the file and the account it goes to. Another payee column leaves an
answer about the sign alone, and another amount column opens the question again. No answer is taken
while a question that it depends on is open, which the blocker says in `waitsFor`. The next file finds
the answers in the profile. Insisting against proof is never kept, or it would silence the proof in
every file to come.
[`import-profiles.md`](import-profiles.md) says what a profile keeps.

**The watched folder does what an owner who uploads each file would do** (`folder.ts`). Every five
seconds `scanFolder` lists the `.csv`, `.ofx` and `.qfx` files in the folder itself, and gives each new
one to `createFromFile`. It looks rather than wait to be told, because a network drive tells nothing.

- A file is read once two looks in a row find it with the same size and time, so not while it is
  still written. The folder's state is in `settings` (`imports.folder` and `imports.folderFiles`), so
  a restart or a drive that was away reads nothing twice. Files that are gone stay known for a while,
  as a drive can look empty for a moment. A name is kept with its long numbers cut.
- A file with the bytes of an import that waits or is in place becomes no import. One that was undone
  or thrown away comes back only when its time or its name is another one, and then waits for the
  owner whatever the switches say. A file that changed takes the place of
  its own preview, unless the owner has been there.
- It saves by itself only when the owner has switched that on *and* there is nothing left to agree to:
  no blocker; the way it is read comes from a saved profile or a verified one, or it is an OFX file with
  the signature of the last one that the owner saved for the account by hand, and read alike (`byHand` in
  the changes of that import, which counts until it is undone, and not when a saved profile had a part in
  it: forgetting that one means looking again); the columns have names;
  the file gives every account by a number that is known for it, as two banks can both have an account
  called "Chequing"; a CSV file ends with a whole line, as a copy can stop within an amount; and there
  is nothing that the page would point out, such as a row that cannot be read, a match, a balance that is
  not the owner's own for that day, a remark on a row, or a category or tag that is not here. A match only
  says that two rows are probably the same, so somebody has to look.
- One thing that the page points out does not hold a file: a gap between its balance and what the records
  come to (`ledger`, below). The preview shows it to a person who imports by hand. In the folder, records
  that lag behind the bank would otherwise hold every later file. Of balances, only these hold one: a
  balance that is not the owner's own for that day, one that is not used (`balancesLeftOut`), and ones that
  disagree with the amounts in the file. The saved import still shows the gap (`gaps`).
- Files stay where they are. When the owner wants that, an imported one is moved to `Imported` in the
  folder, under a name that is free. Links are followed neither to files nor to that folder.
- When the owner stops watching, the choices to save by itself and to move files are off again for the
  next folder. Watching another one instead keeps them.
- The folder that holds the database is refused. One inside it is fine, as a container may share no other.
- A folder or a file that cannot be opened is an error on the import page, and is tried again. The notice
  `import_folder` tells of what lasts, and of each file that waits.
- Each look takes the database anew, and not before the folder has answered: a drive that hangs would
  keep a restore waiting. A restore brings back what was known about the folder at the time, so files
  that came since and are still in it come in again.

An account that was deleted, or that has another currency by now, is no longer chosen. Its rows leave
the preview until someone chooses another one.

- A match fills in what is empty and never replaces what the owner entered. A pending row gets the
  posted amount, unless it is split or linked to a transfer: then the owner decides.
- **What the bank sends for a transaction that is in an account of another currency by now changes nothing
  on it.** The bank's id or content still finds the transaction after the owner moved it, but an amount in
  one currency says nothing in the other. So one that looks like the row there does not outweigh the bank's id
  either. `compareRows` compares the currency of the account that the
  transaction is in now with that of the account the row is for (`inOtherCurrency`). Such a match has the note
  `other_currency` and is left out unless the owner adds the row as another transaction. A row that only
  corrects the amount of one that has posted has the note too. A file keeps no answer, so the next one with the
  row shows it again, unless it was added: then its content is found first. One that was deleted there is not
  brought back for a row of this account: whoever adds the row gets a new transaction. A move between two accounts of
  one currency changes nothing here. For a sync, see `SyncLink.otherCurrency` above.
- `transactions.fingerprint` holds the content key and how many equal rows came before it. A
  transaction that was seen with another content too has that key in `transaction_external_ids`,
  under the source `content`.
- The name of a payee that was merged or renamed stays as an alias, so the next file finds the one there is.
- A balance from a file never replaces one the owner gave for the same day. It is the one after all
  rows, so it gets the latest day among them, whichever row is last.
- A balance in a file that can be something else than what the account holds is not kept, and
  `balancesLeftOut` says why. `left`: a card or a loan in a CSV file with one above zero, as what is
  left to spend is. A card that was overpaid looks the same. `available`: the only balance is called
  that, so it can leave out what is on hold or add a credit limit.
- `ledger` in a balance of the preview is what the records come to on its day with the rows that come in
  (`movementsOf`), without pending money. So the gap that the page shows is one that these rows do not
  explain. A balance of the bank from before is of some moment in its day, so these count on top of it:
  new rows of that same day, and a match that was still pending then, whatever its day is. When the bank
  still had that balance at the end of the day, which is that of the file without its rows from after the
  day (`balanceBefore`), it holds them already. A balance that
  the owner entered holds the whole day. The account hides the gap once the balance is saved, so the import
  keeps `ledger` in its changes. It is no part of `plan`: a transaction added elsewhere changes it, and
  does not change what the import does.
- A row dated more than a year from now has the note `far_ahead`, and `rowsFarAhead` counts those that come
  in. It is only a remark, but one that the watched folder waits for.
- The days of a saved import, `firstDate` and `lastDate`, are those of the rows that it added. One that
  added nothing has those of the rows that it found here.
- Some banks use an id again. A row that is skipped for its id, although its day, text or amount is
  not that of the transaction it is taken for, has the note `id_reused`, and `reusedIds` counts them.
  When the owner adds one of them, it comes in as a row of its own, and later files find it by its
  content before its id.
- Whether the id of a deleted transaction came back for the same purchase goes by what the bank sent,
  which the content key says, and not by what the owner made of it. The same content restores the
  transaction with all that the owner changed. Other content only does so when it differs by a few days
  or some words and nobody changed the day or the amount since; without a content key it has to be the
  same in all. Any other row that the owner adds is a new one, and the deleted one stays deleted.
- A match also gets what the rules decided and the category and tags of the file, by `fillFromDrafts`,
  as under "A draft that matches a transaction" above. For a single row, the owner only chooses
  whether it is saved, so no draft has `manualFields`.
- A row that the owner deleted stays deleted. One that is gone for good leaves tombstones with the
  bank's ids and its content, one for each time the bank reported it. `import_tombstones.row_id` says
  which are of one transaction, because together they hide one row of a file and no more. So undoing
  an import does not remember again what a row that it added had been known by, when that row was
  deleted for good since and a later import added it once more (`findHeirs` in `undo.ts`). When the
  owner adds it again after all, the new row takes over all those ids and content keys (`inherit` in
  `commit.ts`), and the id that the earlier one had here as an id of `formerSource`, so every file
  that had the purchase goes on finding it, also when it is deleted again. A transaction that is
  still in the bin can have tombstones too, for what an import that was undone had known it by, and
  `loadKnown` counts them as its own. `bin-walk.test.ts` tries all of this in many orders.
  Imports from before `inherit` are repaired at the start of the server and in a backup that is restored
  (`repairInherited`), from what each of them noted in `unburied`. It changes no transaction, takes no lock
  when there is nothing to do, and only warns when a case fails, and goes on with the others. It leaves a
  case alone when another row has one of its ids by now, or got the same content after that import, as that
  can be the same purchase, and when the row has an id that was noted for another purchase. An equal one that
  was there all along does not matter. When a file has two equal purchases whose ids are both of
  one that was added again, only one of them is here, and the other is called deleted (`isOtherOfTwo` in
  `dedupe.ts`).
- `accounts.imported_through` is the last day that any import still in place covers: the end of the
  period in the file, or its last row. Rows more than a year ahead do not count. `readProgress`
  (`progress.ts`) turns it into the last day on which a new download still joins up, by how far back the
  bank lets the owner go. The account pages
  remind the owner in the two weeks before that day, and say that days may be missing after it. A bank
  of which nobody wrote that down counts as 90 days. Dismissing the reminder keeps the last day imported
  in `settings` (`imports.dismissedReminders`), and it stays away until an import covers a later day.
  So undoing an import, or one of older days, does not bring it back.
- An import of a bank's file links no transfers. No such file names both sides of one, and two amounts that
  fit are a suggestion for the owner, which the page for transfers makes. The app's own export does name
  them: `linkSides` (`own-transfers.ts`) links two lines with the same `Transfer ID` that were both added by
  that import, and they count as untouched for undo until the owner changes something.
- Restoring and deleting one side of a transfer go through
  `src/server/features/transactions/links.ts`, as everywhere else.

**The app's own export is a format of its own** (`own.ts`, `{ "format": "open-fin" }`), known by the names of
its columns. The app wrote all of it, so there are no questions, no profile and nothing to change about the
reading. `docs/transaction-export.md` says what comes back and what does not. It differs from the file of a
bank in this:

- The lines of a split are one row with `parts`, whose id is the `Split ID`.
- `compareOwn` goes by the ids first: the row is the transaction with that id, or the one that an import made
  of it (`transaction_external_ids`, source `open-fin`), whatever was changed since and in any account. All
  others go through `compareRows`. A row with another day, amount or account has the note `differs`, and
  adding it makes a new transaction, so no file can bring back a deleted one that it does not describe.
- A split of which the file has only some parts has the note `split_part`, and `splitParts` counts those that
  come in.
- An account is found by its id, then by an earlier import, then as the only one with that name and
  currency, here and in the file.
- Categories that are missing are added unless the owner says otherwise. Rules (`import.normalise`), the
  usual category of a payee and `cleanPayee` are left out, because the file has what became of each
  transaction.
- It does not move `accounts.imported_through`: a filter made the file, so it says nothing about what a bank
  has.
- `BatchChanges.made` keeps `readWork` of rows that came with parts or a flag. For the rows of a bank, having
  those means that the owner has worked on them, and undo asks; here it only does when they have changed.
- In the folder it always waits for the owner, because no profile or bank stands for it.
- It may have 100,000 lines and 25 MB, where any other file has 50,000 and 10 MB.

**Undo asks before it removes edited rows, and refuses when a later import builds on this one.** An
import can be undone long after it was made. By then the owner may have split, linked or annotated
what it added, and deleting that without asking would lose work that no file can bring back. A later
import may have posted a pending row that this one added, so the earlier values are only right once
that one is undone. The answers are 409 `edited_since` and 409 `later_import`, with details. Whoever
says what happens to the edited ones names them as they were shown (`editedPlan`), so nobody removes
work that was done after the question. Rows that this import had brought back count too, and so do rows that
an entry of a goal names or that are the credit of a refund: `goalEntries` and `refunds` in the plan say how
many. `payments` counts those that pay an occurrence which matching would not give them again
(`linksToLose`), such as one that was linked by hand to the bill of another payee. A link that the next
import would make by itself is no reason to ask. All of these count also when the owner had deleted the
row, and so does any other work on it, such as a receipt or a note, because restoring it brings all of that
back. Kept ones stay in the bin. `removed` counts every other row that goes for good, those in the bin
included. What the owner changed since on a matched row stays, and so does a payee, category or tag they
have worked on.

Everything else that an import leaves follows from the imports that are still in place: the profile
(a wrong mapping is a good reason to undo), how far an account is imported, and its numbers. When all
are undone, the ledger is as it was. `ledger.test.ts` checks that for every table an import touches.
`way` in the plan says what the profile loses (`planRelearning`), so the question before undo can name it.
A profile that no import gave a name is called after its account or bank, which others can be too:
`unnamed` in the list gives the first file and the day it was saved, to tell them apart.

**Undo writes to `transactions` directly in three places**, in `restoreRows`. They are an exception to the
rule about writing transactions, and there because the helper keeps from happening what undo needs:

| Columns | The helper | Undo needs |
|---|---|---|
| `status`, `cleared_at` | keeps the day a row cleared when it goes back to pending | that day as it was before |
| the exclusions and `derived_exclusions` | takes a given exclusion for a choice | an exclusion that came with the category to do so again |
| `category_source` | lets nobody say who chose no category | no source, as the import had filled in an empty one |

## Web conventions

- Data fetching through TanStack Query. A query key starts with the name of its feature, one of
  those in `src/shared/features.ts`: `['transactions', 'list', filter]`. Queries are made with `featureQuery` from
  `src/web/lib/invalidation.ts`, which is `queryOptions` plus `dependsOn`: the other features whose
  records the answer is made from.

  ```ts
  export const recentQuery = featureQuery({
    queryKey: ['transactions', 'recent'],
    dependsOn: ['accounts', 'categories', 'tags', 'payees', 'transfers'],
    queryFn: () => send(api.transactions.recent.$get()),
  });
  ```

  A change says what it changed: `onSuccess: () => invalidate(queryClient, 'transactions')`, or
  several at once with `invalidate(queryClient, 'transactions', 'payees')`. That marks the queries of
  those features and every query that depends on them. No list says what depends on what: a feature
  adds its routes, queries and invalidations without touching a shared file. Name every feature the answer
  reads from, as `dependsOn` is not followed any further. A query made without the helper, such as an
  infinite one, gives the same list in `meta: { dependsOn: [...] }`.
  `invalidate` is done once the queries on the page have their new answers, and forms wait for that. Give
  `isBackground: true` to one that every page has, such as the count on the bell, so that no form waits
  for it.
  - **Without the lists that show an edit already.** The register can have a hundred pages loaded, and a refresh
    asks for each of them again. `features/transactions/loaded-lists.ts` therefore says of an edit in which loaded
    lists it can move a row or change a balance, and `invalidateExcept` leaves the others alone. A new filter of the
    register belongs in its table `looksAt`; without that, every edit refreshes the lists that use the filter.
  - **When it is asked for again.** Opening a page or a dialog always asks. A return to the tab asks only for what may
    have changed: `lib/data-version.ts` looks at `Open-Fin-Changes` on each return and every 15 seconds, and loads
    what is on the page again after a change made elsewhere or when another day begins. After a change made here,
    `invalidate` does that. A query about something that is not in the database, such as a file, sets
    `refetchOnWindowFocus: true`; `false` keeps it out of all this.
  - `featureQuery` refuses `skipToken`. A query that has to wait uses `enabled`.
  - Define a query once and share its options. A second one with the same key but without `meta`
    takes the dependencies away from the first.
- Requests go through the typed client in `src/web/lib/api.ts`: `send(api.reference.$get({ query }))`
  gives what a success holds: its JSON, its text, or null when it has no body, as with a 204. An endpoint with several
  successful answers gives a union of them. Every failure is an `ApiError` with a `message` fit to
  show, a `code`, the `details` if there are any, and the `status`, which is 0 (`unreachable`) when
  the server did not answer. Queries try again by themselves, except after a 4xx. Requests are also
  sent while the browser is offline, because the server is often the same machine. A download is a
  plain link to the endpoint, `<a href="/api/…" download>`, not a `send()`. Only one that has to say
  more than a URL holds, such as the selected rows, is a POST: see `useExport` in the queries of the
  register.
- Accounts, categories, tags and payees for pickers and names come from `useReference()`, one query
  for the whole app; never fetch these lists again. It includes closed and hidden records, so that
  an old transaction can name them: leave those out wherever something new is chosen.
- What the owner chose under Settings → Preferences is on the server, for every browser. The web app
  reads it with `useDefaultCurrency()` for the currency of something new and `useAmountsHidden()`; the
  calendars know the first day of the week themselves (`useWeekStart()` for anything else). A choice shows
  from the press on: those still being saved go over every answer that comes meanwhile. Each browser keeps
  the theme for its next first paint, by the script in `index.html`. One that has none yet stays blank until the
  preferences are there, for 1.5 s at most (the class `theme-unknown`). On the server it is `readPreferences(db)`. In an
  answer with several currencies the default one comes first: sort with `byCurrency`.
- Forms: `react-hook-form` + zod resolver using the shared schema. The form of a rule is an exception and
  keeps its values itself: they are texts and choices that `readValues` turns into the nested conditions
  and actions of a rule, and the preview needs that whole rule after every keystroke.
- Search params are text: `?page=2` gives `'2'`, and nothing is taken for JSON. Keep them as text in
  `validateSearch` too, and convert them in the page: after a conversion there, a `Link` to the same
  URL is no longer marked as active. A page declares its own params with `ownSearch`
  (`src/web/lib/search-params.ts`). Whatever `validateSearch` refuses must be `undefined` in its
  result, not missing, or the router keeps the refused text.
- Every page renders inside `PageShell` (title, actions, content) and must work at 390 px width.
- Empty states, loading states and error states are required for every list and chart.
- Every page with figures treats the states of their query alike, with `src/web/components/figures.tsx`:
  - The first load runs, or failed: `LoadingState`, or an `ErrorState` titled "The report could not load", with the
    reason that the server gave and "Try again".
  - The figures are still those of the filter or period before (`isPlaceholderData`): they stay, faded and `inert`.
    What chooses the filter stays in use.
  - A refresh failed: the figures stay in use, and one notice at the top of the page says so, with "Try again", until
    a refresh succeeds. A page never replaces figures that it has by an error. `lib/failed-refreshes.ts` remembers per
    query that its refresh failed, as `isError` goes with a next page that loads or an edit that shows at once.
    "Try again" there also asks for what is missing on the page, as its first load failed.
- Charts use the shared `chart` wrapper and theme tokens; no hard-coded colours.
- The value axis of a chart takes cents: it writes them with `formatTick`, or with `formatValue` when a step
  is no whole amount. Bars that are all zero give the empty state, and so do lines with `isZeroEmpty`,
  for amounts spent. A balance of zero is still drawn.
- Accessibility: every control reachable by keyboard, labelled inputs, visible focus. What has many
  controls is one Tab stop, with the arrow keys inside: a list of records is a `DataTable`, and another
  grid of figures takes its keys from `useGridFocus()` in `src/web/lib/use-grid-focus.ts`, or from
  `gridMove()` in `src/web/lib/grid-keys.ts` when it keeps the place itself, as the report table does.
- After a change of the path, `PageChange` in the app shell puts the focus on the page and announces its
  title. A page that has a better place for the focus takes it as it appears, and then keeps it. When a
  control goes away with what it did, `useKeptFocus()` says where the focus goes. A dialog gives the
  focus back only once it has faded out. `DialogContent` and `SheetContent` do not ask its `finalFocus`
  when a menu or something else that the owner went to has the focus by then. A menu that moves the focus
  itself gets the same from `useFinalFocus()`. What the page gave the focus
  as a stand-in, with `focusInstead()`, does not count: `finalFocus` can move it on.
  A question that a form asks goes inside its `FormDialog`: beside it, it counts as a dialog that was opened
  later, and the two can lose the focus when they close together.

## Shared components

In `src/web/components/`. Use these before building another one. They are a shared hotspot: a feature
that needs a change makes it in its own PR, as a small, backwards-compatible commit with its own
tests, and lists it in the PR body. In development, `/dev/components` shows each of them with
invented data in all its states.

| Component | Use it for |
|---|---|
| `DataTable` | Every list of records: sorting, selection, sections, sub-rows, loading on scroll, cards below 640 px. When the selected rows go and none are left, the focus goes to the first link or button of its empty state |
| `FormDialog` | Creating and editing. `variant="sheet"` for long forms or editing beside a list. One press counts at a time (`useOnePress`), if `onSubmit` returns the promise of `handleSubmit`. `pending` while the record is saved: the dialog is held and its fields are locked (`FormFields`), as what is typed by then would be lost. After "Discard changes" nothing may be written, so a form that waits for something before it sends the record gives `checking={formState.isSubmitting}` too, which holds the dialog but leaves the fields in use. A form outside of a dialog puts its fields in `FormFields` itself. With `dirty`, closing asks first, and so does Back in the browser. What the server refused goes once something is changed: a control without a `change` event of its own tells that with `useFormEdited()`, and a button that changes a value is an `EditButton` |
| `Field` | A control in a form with its label, a hint, and what is wrong with it. An amount or a date that cannot be read says so there by itself |
| `ConfirmDialog` | Asking before an action; `typeToConfirm` when it cannot be undone |
| `Figures` | The figures of a page in every state of their query: the first load, one that failed, those of the filter before, and those that could not be refreshed. What it is made of is there for a page that needs only a part: `FirstLoad`, `Kept`, and `FailedRefresh`, which has the notice of the page shown. `PageShell` has the place for that notice; a panel with figures of its own is wrapped in `RefreshNotices` |
| `StatCard`, `DeltaBadge` | One headline figure; how a figure compares, and whether that is good |
| `OverviewCard`, `OtherCurrencies` | The frame of a card on the overview; its figures in further currencies. See "Overview" below |
| `MoveHandle` | Moving a row of a list by dragging, by touch or with the arrow keys, and to either end with Home and End. Each key press is one move to save. The row carries `data-row`. In a `DataTable` it gets a `shortcut`. Leave it out while a search hides some of the list |
| `ProgressBar` | A figure against a target: a `limit` such as a tracker, or a `goal` |
| `SegmentedControl` | Switching between two to five views of the same thing |
| `LabelledSelect` | One choice out of a list too long for that, without a search |
| `InlineEdit` | Editing one piece of text in place, for example in a table cell |
| `ColorSwatchPicker`, `IconPicker` | The colour and icon of a category or tag. Store the keys they return |
| `Money` | Every amount on a page. `tone="direction"` colours money in |
| `MoneyInput` | Typing an amount, with a button for in or out. `onDirectionChange` tells which, also before there is an amount. `signed={false}` for sizes such as a limit |
| `DatePicker` | One date, typed or taken from a calendar |
| `MonthSwitcher` | The month a page is about, within `min` and `max`. Give it `thisMonth` from the server's answer |
| `DateRangePicker` | The dates a report or filter covers: presets, two dates, or a range that moves |
| `AccountPicker`, `CategoryPicker`, `PayeePicker` | Choosing one record, or several with `multiple` |
| `TagPicker`, `SingleTagPicker` | Choosing tags, shown as chips; `onCreate` lets the owner add one, with `useCreateTag()` from `features/tags/api.ts`; the form then blocks its Save with `useIsCreatingTag()`, as the tag is not in it until it is made. Choosing one tag |
| `TransactionChoice` | Choosing the transaction to link something to, with a search. `useTransactionSearch()` holds what is typed and chosen: a change of the search takes the choice back, and the rows cannot be used until those of the new search are there. The query, and what can be linked, stay with the dialog |
| `PayeeInput` | The payee of a transaction: completes known names, accepts new ones |
| `FilterBar` | The filters of a page, with a chip for each active one. See "Filters" below |
| `ChipRow` | Chosen things, each with a button to take it off |
| `charts/`: `BarSeries`, `StackedBars`, `LineSeries`, `Donut` | One figure over time; its make-up over time; movement; shares of one total. The table that stands for a chart is one Tab stop, and Enter opens a figure |
| `charts/`: `Flow` | What came in on the left and where it went on the right, as shares of one total. Each side is one Tab stop |
| `charts/`: `Heatgrid`, `Sparkline` | Groups against periods, as one Tab stop when its cells open something, with only the rows in view drawn when there are more than 60; a trend inside a card or table row |

- Charts take plain numbers and a `formatValue` callback. Colours come from
  `src/web/lib/chart-colors.ts` only. Pass a record's stored colour with its series, so that it looks
  the same in every chart; a series without one gets a colour from its key.
- `GET /api/reference` lists what pickers offer, in display order: accounts by kind, the category
  tree depth first, tags by name, payees by use. A category comes with the kind of its root, its
  inherited colour, and `hidden` when one above it is. Closed and hidden records need
  `?include=hidden`. The contract is `src/shared/reference.ts`.
- The pickers load their own records. They leave out closed and hidden ones unless `includeHidden` is
  set, but always show one that is already chosen. `CategoryPicker` adds transfer categories with
  `includeTransfers`; with `withDescendants` a chosen category covers everything under it. `allowNone`
  offers "Uncategorised", "Untagged" or "No payee", whose value is `none` from `src/shared/filters.ts`.
  `offers` leaves out more, for example the record that is being replaced.
  They take all that a `Controller` gives, like the fields below. To let one take the place of a
  text that was pressed, for example in a table cell, give it `defaultOpen` and `onClose`; a
  `TagPicker` fits in there with `compact`.
- `MoneyInput` and `DatePicker` give null for an empty field and for text they cannot read. In the
  second case the browser also refuses to submit the form around them, so do not set `noValidate`.
- In a form they take everything a `Controller` gives, and its error state:
  `<MoneyInput {...field} aria-invalid={fieldState.invalid} />`. Whoever holds the value may store it
  later, but must store it.
- To empty a form that stays open, call `reset(values)` and give its fields another `key`, as the
  "Form" section of the gallery does, and then `setFocus` on the first field: the one that had the
  focus is gone, and the keyboard would start at the top of the page. Text a field could not read is null to the form, so a reset
  from null to null does not reach the field. Outside a form, another `key` on the field clears such
  text too. A bare `reset()` is only enough in a form that also has a `register`ed input.
- `DatePicker` takes `min` and `max`. A date from before that lies outside them is kept. `MoneyInput` refuses an amount typed in another currency than
  its `currency`.
- The value of `DateRangePicker` is a rule (`DateRangeSpec`), such as "the last 3 full quarters". Store
  the rule, and call `resolveRange(rule, useToday())` each time it is used. `describeRange` names it.
- **The server decides what day it is.** Every answer of the API has it in the header `Open-Fin-Today`, and
  `useToday()` from `src/web/lib/today.ts` gives it to a component (`today()` from there to other code). `today()` from
  `src/shared/dates.ts` is the clock of the machine it runs on: in the web app that is the browser's, which can be
  in another time zone, so nothing there decides a figure, a period or a link by it, and the linter refuses it
  there. An answer that has a `today` of its own comes first, as its figures are of that day. A query whose figures
  move with the day takes it as `on` and has it in its key: `useQuery(planQuery(useToday()))`. A page left open
  overnight then asks again once it is another day to the server; `server-day.test.tsx` in `src/web/features` has every
  such page. `browserAhead()` from `src/web/lib/testing.tsx` puts a test on a day the two disagree on.
- A test file that closes messages calls `letMessagesGo()` from the same file once. A message is removed 200 ms after
  it closes, and one that is still waiting when the file has ended fails the run.
- Amounts are hidden under a `PrivacyProvider`, and until the preferences are known. An amount that
  `Money` cannot show, for example in a chart, a label or a field, asks `useAmountsHidden()` and gives
  `hiddenAmount` instead. Files that are downloaded always have the amounts. `e2e/privacy.spec.ts` opens
  every page there is a route for, and `privacy.test.ts` finds code that writes an amount without asking.
- `DataTable` selection is a `RowSelection`: either row ids, or `matching`, which means every row of
  the current query except some. Send the query and the exceptions to the server for the second kind.
  Give `matchingCount` once the total is known: the header box then selects `matching` as soon as all
  rows are loaded, and before that the table offers it.
- A control in a cell gets a key with `aria-keyshortcuts="T"`, which presses it in the active row, and
  `tabIndex={-1}`, because the table is one Tab stop. Say what the keys do in `keyHelp`, which screen
  readers read out with the table, and in the control's `title`. The cards of a narrow screen have
  controls of their own, so say in `cardKeyHelp` which keys those take.
- Records that are under each other, such as the categories, give `DataTable` a `tree` along with
  `getSubRows`. The page holds which are open.
- Reset the selection when the query changes, and call `pruneSelection` when a complete list
  refreshes without some of its rows. A list with pages may do so too if a refresh loads as many pages
  as before. Give the query as `queryKey` too, so that the table goes back to
  its top when it changes. While the rows are still those of the query before (`isPlaceholderData`),
  give `stale`: the rows and the header box are then faded and `inert`, and the headings stay in use.
- A list with pages gives `more={moreRows(list)}`, from `src/web/lib/more-rows.ts`. The next page waits while the
  list refreshes (`isFetching`, not `isFetchingNextPage`): asking for it would stop the refresh and leave the rows
  above as they were. A button for more is disabled for that long too. Only the earlier imports work it out
  themselves (`imports-page.tsx`), because they say that more could not load after any failed request.
- Category and tag icons are stored under their lucide name. `src/web/lib/category-icons.ts` lists
  the ones the app can draw, which must include every icon of the default category tree.
- Say what was done with `toast` of sonner. `Messages` in `app.tsx` shows it at the bottom of the
  window. A bar with buttons that can be at the bottom too gets the attribute `data-bottom-bar`, as
  the foot of a dialog and the selection bar have, and messages stay above it.
- A development-only route returns `notFound()` unless `import.meta.env.DEV`, and loads its page with
  a dynamic import behind the same check, which keeps the page out of the build.

### Filters

One model, `Filter` in `src/shared/filters.ts`, serves the register, reports, spending and trackers. Its
fields are those of `LedgerFilter`, except that `dates` is a rule and `toReview` is missing. Parts combine with AND, values
inside a part with OR. `exclude` names the lists of ids that are turned around: everything but these.
`except` leaves out records beside the ones a list includes. Read and change both through `pickedIn` and
`withPicked`, which hide the two ways to say it.

A page keeps its filter in the URL:

```tsx
// route
validateSearch: filterSearch,
// page
const [filter, setFilter] = useUrlFilter();
<FilterBar value={filter} onChange={setFilter} types={['account', 'category', 'date']} />;
useQuery(
  featureQuery({
    queryKey: ['transactions', 'list', filter],
    dependsOn: ['accounts', 'categories', 'tags', 'payees'],
    queryFn: () => send(api.transactions.$get({ query: filterToParams(filter) })),
  }),
);
// server
validate('query', ownQuery.and(filterQuery)); // then toLedgerFilter(filter, 'reports', today())
```

| Param | Example | Meaning |
|---|---|---|
| `q` | `coffee` | Text in the payee, notes or bank text |
| `account`, `category`, `tag`, `payee` | `<id>.<id>` | Any of these; a category includes all under it |
| | `<id>.none` | Also what has no category, tag or payee. Not for `account` |
| | `own_<id>` | Only what is directly in the category. `category` only |
| | `not.<id>`, `<id>.not.<id>` | Everything but these; the first but not the second |
| `date` | `2026-01-01..2026-03-31`, `2026-01-01..` | Between two dates; since a date |
| | `last-3-month`, `recent-2-quarter`, `all` | Full periods; the current one and those before it; up to today |
| `amount` | `1000..5000`, `1000..`, `..5000` | Size in minor units, whichever way the money went |
| `status`, `kind` | `pending`, `income.transfer` | |
| `reviewed`, `flagged` | `yes`, `no` | |
| `files` | `yes`, `no` | Whether files are attached. A part of a split has those of the whole |
| `direction` | `in`, `out` | Above zero, or not |
| `counts` | `income`, `expense` | What a line counts as in reports, so nothing that is left out of them |
| `reports` | `yes`, `no` | Whether a line is in reports |

- A page must not use these names for anything else. The same filter always gives the same text.
- The page leaves out a part it cannot read. The API refuses it with a 400, because without it the
  request would match more records than were asked for. Use `filterQuery` for a query and
  `filterSchema` for a body or a stored filter; never `filterFromParams` on the server.
- The register says which parts it left out, from `unreadableParams`: a link with dates the wrong way
  round must not pass for a list of every date. Its route keeps their names in a param `ignored`.
- `types` chooses what the panel offers. Without it, that is everything but Direction, Counts in
  reports as, and In reports, which are in `allFilterTypes`. A chip shows every active part all the
  same, so nothing filters a page unseen.
- No `date` means every date, also future ones; `all` ends today.
- A filter in a query names at most 300 records and has 300 characters of text, so that it fits in a
  URL. Over that, `filterQuery` answers 400 with the reason, and `tooMuchFor(filter)` gives it to a form
  beforehand. A schema for a filter to store has the same limit, with `.superRefine(refuseTooMuch)`. What
  is stored is read whatever its length: deleting a category puts the ones under it in its place.
  Longer lists of ids, for example the rows of a bulk action, go in the body of a request. The server
  takes headers up to 64 KB, or Node would drop such a request without a word.
- On the page of an account, `inAccount(filter, id)` puts the account in every request, whatever the
  filter says about accounts. The panel, the chips and the search do not offer any there.

A new field of `Filter` needs a param in `src/shared/filters.ts`, and a type, a chip and a control in
`filter-chips.ts` and `filter-bar.tsx`. It is a type error until it has them. What only one page
filters by stays out of `Filter`. It is a search param of that page, which `FilterBar` shows, applies
and clears with the others:

```tsx
// route: `paid` is 'card', 'cash' or undefined, whatever the URL says
const ownParams = ownSearch({ paid: ['card', 'cash'] });
validateSearch: (search) => ({ ...filterSearch(search), ...ownParams(search) }),
// page
const { paid } = Route.useSearch();
<FilterBar
  value={filter}
  onChange={setFilter} // of useUrlFilter: it stores `paid` in the same step
  extra={[{ key: 'paid', label: 'Paid with', value: paid, chip: (paid) => `Paid with ${paid}`,
    control: (value, onChange) => <PaidPicker value={value} onChange={onChange} /> }]}
/>;
useQuery(
  featureQuery({
    queryKey: ['transactions', 'list', filter, { paid }],
    dependsOn: ['accounts', 'categories', 'tags', 'payees'],
    queryFn: () => send(api.transactions.$get({ query: { ...filterToParams(filter), paid } })),
  }),
);
// server
const ownQuery = z.object({ paid: z.enum(['card', 'cash']).optional() });
validate('query', ownQuery.and(filterQuery));
```

`onChange` of `FilterBar` gets a filter or a function that makes one from the filter there is by then,
like the setter of `useState`. The changed values of `extra` are its second argument.

### Search

The search box of the register is the whole filter as text, for example
`tea category:groceries amount:>50 date:this-month`. The box, the chips and the URL are three views of
one `Filter`. `src/shared/search/` has no state and no requests:

- `parseSearch(text, { names, today })` takes any text and gives `{ filter, problems }`. A problem has a
  `start`, an `end` and a message. What it does not understand is always a problem, never left out or
  searched for as text. That goes for what is next to a term as well: `(category:food)`,
  `category :food`, `amount:1 234`, `amount:50 to 100` and `amount:>50 <100`. In quotation marks, all of
  these are text. Do not run a search that has problems.
- `printSearch(filter, names)` writes a filter, and reading that gives the same filter. A name that is
  not unique gets the category above it, or `#<id>` when that does not help either. A closed or hidden
  record is only meant when no visible one can be.
- `searchNames(reference)` is the index of names. `suggest(text, caret, …)` completes what is typed.

| Term | Meaning |
|---|---|
| `tea`, `"note: tea"` | Text, found as one piece. A quotation mark inside quotes is written twice |
| `category:`, `payee:`, `tag:`, `account:` | Names, with commas for any of them. `none` is without one, but not for `account:` |
| `category:"Food > Other"`, `category:=food` | By its place in the tree; only what is directly in it |
| `-category:fuel` | Everything but these. It can stand beside `category:` |
| `amount:50`, `>50`, `<=20`, `50..100` | A size without a sign. Several terms narrow each other. `12,50` is 12.50 |
| `date:this-month`, `last-3-months`, `recent-3-months`, `ytd`, `all` | Stored as a rule that moves with today |
| `date:today`, `2026-03`, `2026-q1`, `2026`, `>2026-03-01`, `2026-01-15..` | Stored as dates. An open end is today, or has no limit when it starts later than that |
| `kind:income`, `spending`, `transfer` | The kind of category |
| `is:pending`, `not:reviewed` | The states in `states` of `fields.ts`, which has every word there is |
| `has:file`, `-has:file` | With files attached, or without |

A new field of `Filter` needs a term here too, or `printSearch` would lose it. Add it to `randomFilter` in
`search.test.ts`, which then fails until the parser and the printer agree.

**Saved filters** are kept in `saved_filters` as `registerFilterSchema` has them: dates as a rule, and with
the view of what is left to review. One that can no longer be read is listed with `filter: null`, to be
replaced or deleted. `storedIds` in `src/server/lib/reassign.ts` keeps their ids up to date; a deleted
account goes from them with `forgetAccount`. A merge can make a filter ask for what it leaves out, as in
"Food but not Food", which finds nothing. `withoutConflicts` in `src/server/lib/filter-conflicts.ts` then
takes one of the two out, also where a category above or below is the cause. It is what the filter leaves
out, unless the filter asks for all around that as well: then it would find more than it should. The answer
to the merge names these filters and reports in `adjusted`, and the app tells the owner to look at them.
What was under a part that goes stays left out by its own name: "Food but not Chips". Only lines that are now
directly in the target can come back. A filter that keeps all its parts and yet finds less, as "all but Snacks"
does once it is "all but Food", is named with `findsLess`; one that finds more is not. Moving a category changes no filter, because the owner can move it
back; the answer names in `emptied` those that find nothing any more, and the app says so.
The page of one account does not offer them, because they are for all
accounts. `NameDialog` in `src/web/components/` asks for the name of a filter or a report.

**The export** is described in `docs/transaction-export.md`. `exportTransactions` takes a filter and
`exportTarget` the target of a bulk action. `src/shared/csv.ts` writes every CSV file of the app.

## Reports

`src/shared/reports.ts` turns ledger lines into report data. It is pure, so any feature can use it, on
the server or in the web app. Every report, and every card about spending or income, takes its groups
and periods from here: these figures and the lines behind them always agree.

```ts
// server: one read of the whole range, grouped in memory
const lines = ledgerLines(db, toLedgerFilter(filter, 'reports', today()));
const report = buildReport(lines, config, reference, { from, to });
reportLines(lines, config, reference, { currency: 'CAD', period: '2026-03', group: { keys: [id] } });
// web
const { data } = useReport({ type: 'income', by: 'payee' }, { dates });
<LinesPanel title="Groceries" config={config} filter={filter} drill={drill} onClose={close} />
```

- A `ReportConfig` has a `type` (`spending`, `income`, `net`), a grouping `by` (`category`, `payee`, `tag`,
  `account`), a category `level` (1 is the top), a `bucket` (`month`, `quarter`, `year`) and a policy for
  `refunds`: `net` takes them off their group, `separate` leaves them out of the amounts and gives them
  as a figure of their own. For net income only `spending` changes with it: `amount` is what was left,
  refunds included, either way. Money paid back out of an income always nets against that income.
- **The server decides which day it is.** The answers of `/api/reports`, its `/detail` and `/summary`, and
  `/api/spending` have it as `today`. A page works with that, and until the first answer with
  `useToday()`: `dayOf(report)`.
- Lines outside the range are left out, so several reports can come from one read of a longer range.
  Give `reportLines` the same range then, as its last argument.
- A range of more than 240 periods is shown from its first line to its last. By day, that is more than
  366. A report with averages takes its periods from `periodsShown` instead: without a limit, or with
  too many, they go from the day the records begin until today, so that months before the first line
  of a filter count as zero. A line from before that day makes them begin earlier, and one dated after
  today makes them end later. The limits that the range does have still cut them off.
- Code can also ask for the bucket `day`, for a running total. The API and `/reports` do not offer it.
- A `Report` has a section per currency and none for a currency without lines. Those with a figure in the
  period come first, and the default one before the others (`leadingFirst` in `src/shared/money.ts`).
  `leads` names the one to begin with for each side: null when no currency has a figure. In a compared
  report, a figure in either of the two periods will do.
  Each has a `total`, one figure per period, and `groups` with a figure per period and their
  sub-categories as `children`. `groups × periods` is a matrix; a null in it is a period without lines.
- The key of a group is the id of its record, or `none`. `own_<id>` is the lines directly in a category
  that has others under it.
- A line with several tags is in several groups, and once in the totals. So tags are no shares of a
  whole: do not stack them or draw them as a donut. `canBeDonut(report)` checks this, and that no group
  is below zero, with more money back than spent. `ReportChart` then draws bars.
- `share` is null for every group, and for all inside them, when the total is zero or less, or when one of
  them is below zero or more than the total, as a tag can be. The others would add up to more than the
  whole. The same goes for the
  sub-categories of one category. On `/spending`, a share of the income is missing only beside or
  inside a group below zero, and without income.
- A sub-category has a colour in a report only when it has one of its own. In the colour it takes from
  the category above, it could not be told apart from its neighbours.
- A `Drill` names one figure. `reportLines` gives exactly its lines and `sumLines` their amount.
  `registerFilter` makes the `filter` that shows them in the register. The register always lists
  splits whole. `isExact` is false when the filter finds other lines still: for two conditions on tags
  that do not fit in one list, and for a figure without lines because the filter contradicts it. True
  is a promise: the list has exactly the lines behind the figure. It gives null, and there is no link to
  offer, for a figure the report cannot have (a quarter in a report by month, refunds of income), for a
  period outside its range, and for a filter with more records than the API takes. Offer no link for a
  figure without lines either. `register-links.test.ts` checks this for every kind of figure.
- `GET /api/reports` takes the config and the shared filter as its query and gives a `Report`.
  `GET /api/reports/lines` takes a drill-down as well (`currency`, `period`, `part`, `group`), with
  `cursor` and `limit`. A report reads the ledger once. A page of lines does not build the report:
  `figureFilter` says in a filter what `reportLines` picks, and `line-pages.test.ts` holds that both find
  the same. So change the two together. Without a `date` they cover every date, also those to
  come; the page fills in last month, or the last 12 for net income.
- `GET /api/reports` and its export also take `compare`, and then read the ledger once more for the other
  dates. That needs a `date`, which may be `all`: without one it answers 400, because a report of every
  date also counts what is still to come, and a comparison stops at today.
- The server says which dates a figure covers, and the browser never works them out again: its day or time
  zone may be another. To open the lines of a compared figure, take `range` or `comparison.other` of
  the report, as `drillFilter` does.
- `excluded: 'show'` counts what is normally left out as well: lines of accounts or transactions that are
  out of reports, transfers among them. A transfer counts as spending when money goes out and as income
  when it comes in. Only then does a figure have `leftOut`, the number of such lines among those of its
  `amount`, and `leftOutRefunds`, the same for refunds shown apart. The page says so above the figures
  and beside each group. `registerFilter` then finds what is left out too: by the `kinds` of the lines, so
  give it those of `ReportLinesPage`. With transfers on one side of a report it is only exact when the
  filter also says which way the money went.
- A share or a change in percent comes from `shareOf` in `src/shared/rounding.ts`, and is shown with
  `shareText`. It is rounded once, from the exact ratio to the tenth of a percent that is shown, halves
  away from zero. Never round it on the way. Only the donut works out its own, in whole percents, also
  rounded once. A column of shares sorts by `shareOrder`, as two that differ can look the same.
- Averages come from `src/shared/report-table.ts`, for the screen, the file and paper alike.
  `fullPeriods` gives the periods that are over, and that both the dates and the records cover from the
  first day to the last: a month in progress, cut short by the dates, or from before the records begin
  is not in an average. The day they begin is `since` in the answer: that of the first line in the
  accounts that the report counts, so with `excluded=show` also in those left out of reports. A period
  without lines counts as zero. The result is rounded to the nearest cent, halves away from zero.
- The `period` of a drill-down may be several, `2026-01..2026-11`. That opens the lines behind an average.
- `GET /api/reports/export` takes the same query with a `layout`. `flat` has a row per group and period,
  `nested` a row per group and sub-category with a column per period. Files are UTF-8 with a byte order
  mark, so that spreadsheets read accents, with CRLF line ends (RFC 4180), ISO dates, plain decimals and
  the currency in a column. `src/shared/csv.ts` puts an apostrophe before text that a spreadsheet would
  run as a formula; amounts are written as numbers and never get one. A spreadsheet shows the apostrophe:
  a payee called "-Fees" is "'-Fees" there. `readCsvText` takes it off again when the app reads such a
  file. Use `toCsv` from there for any other CSV file the app writes, or `csvStart` and `csvLine` for one
  written bit by bit.
- Two sub-categories can have one name, so both layouts have a `Parent` and a `Group id` beside `Group`.
  Net income has no groups, so there both are empty on every row, as they are on `Refunds` and `Total`.
  Refunds shown apart are a row of their own in `nested`, of the kind `Refunds`, and a column in `flat`.
- A saved report (`/api/reports/saved`) holds the settings of a report with its dates as a rule, so
  "recent 12 months" moves along. `src/shared/saved-reports.ts` has its schema, checked when it is read:
  one that no longer fits, or is no JSON, has `config: null`, and the page says so. Its filter must have
  `dates`, because without them the page would choose some. A merge or deletion changes the
  category, tag and payee ids in its filter (`reassign.ts`). The id of a deleted account stays, and
  matches nothing.
- `/reports/saved` is the home of reports, `/reports/print` a sheet for paper with the same search params
  as `/reports`. Anything in a `.paper` is light whatever the theme, and prints on landscape pages.
  `/reports` itself prints its totals, what they cover and a line that points there, because its tables only draw the
  rows in sight.
- `compare` sets a report beside one of other dates: `prior`, `last-year`, or two dates of the owner's
  choice, `2025-01-01..2025-03-31`. The API, the URL and a saved report write it the same way
  (`rangeComparison`), so the first two move along with the dates. Two dates in the wrong order are a 400.
  The answer then has a `comparison`, with the `other` dates or why there are none (`missing`), and every
  group and total has the same figure of those dates as `other`. Groups and currencies that only the
  other dates have are there too. Without `compare` the answer is as it always was.
- `compareReports` in `src/shared/compared-report.ts` puts two reports of the same settings together, and
  `alignGroups` in `aligned-groups.ts` the groups of any number of them. The spending page uses it too.
- A drill-down is always about one period. For the other one, ask for the lines with its dates as the
  filter; the page has `of=other` in its URL then. So `registerFilter` works for both alike.
- While two periods are compared, one chart and one table show both, and the settings for other charts,
  tables and periods are not offered. They come back with the comparison off, or when there is nothing
  to compare with. In a file, `flat` has a row per group and period, `nested` both in one row.
- `/reports` keeps all of this in its URL under the same names, with `chart` for the drawing,
  `view=matrix` for a table with a column per period and `saved` for the saved report it came from.
  `src/web/features/reports/` has `useReport` and `reportLinesOptions` in `queries.ts`, `LinesPanel` in
  `lines-panel.tsx` with the `RegisterLink` from a figure to the register, and `ReportChart`,
  `GroupTable`, `ReportMatrix` and `NetTable`, which draw one currency of a report. `ComparisonChart`,
  `ComparisonTable`, `ComparisonCards` and `ComparisonNote` in `comparison.tsx` do the same for one that
  is compared. There a figure opens its lines, also that of a whole group: the page of a group has no
  comparison.

### One category, payee or tag

`/reports/category/<id>`, `/reports/payee/<id>` and `/reports/tag/<id>` show everything about one group.
In place of an id there can be any other key of a group: `none`, or `own_<id>`. To open the page use
`useOpenDetail` from `src/web/features/reports/detail-search.ts`, which remembers where it came from in
`back`, or `detailLink` for a link on the page itself.

- `GET /api/reports/detail` takes `by`, `key`, `type`, `excluded` and the shared filter. `buildDetail` in
  `src/shared/detail.ts` makes the answer from one read of the ledger, with `buildReport` for every
  figure. The item itself is no part of the filter: the share needs everything beside it.
- The figures are for the chosen dates. The bars are whole months: those of the dates, but at least
  twelve that are over, and the month in progress when the dates reach it. Dates without a first day, or
  of more than 240 months, have the months from the day the records begin. The answer has them as
  `months` and, as dates, `bars`: do not work them out again in the browser. The average is over the full
  months among them from the day the records begin, those without lines included; `span` says which.
- A category has its sub-categories in it, and each of them has a page as well. Its kind says whether it
  is about spending or income. For a payee, a tag or no category, `type` does, and is spending without.
- Refunds always come off here, also when the report it was opened from has them apart.
- The shares of sub-categories, payees and categories inside it are of the item, not of everything.
- `isDetailKey` checks a key. An account has no page: pressing one opens its lines.

### The summary of a month or a year

`/reports/summary` shows how one month or one year went. Without `period` in its URL it is the last month
that is over, or with `per=year` the year so far, and a link moves with today. A period that was chosen is
always in the URL and stays, also when it is the usual one. Only one that is still to come is replaced in
the URL by the current one, and the page says so (`PeriodToCome`). `/spending` does the same.

- `GET /api/reports/summary` takes a `period` (`2026-05` or `2026`) and no filter. Without one the server
  chooses (`summaryPeriod`): the page sends none, and shows the `period` and `today` of the answer, not
  those of its own clock. `buildSummary` in
  `src/shared/summary.ts` makes the answer from one read of the ledger (`summaryRange`): the net income,
  the spending and the income of the period, as the reports of `summaryConfigs`. A section has these for
  one currency. `reportIn(summary, 'spending')` puts one of them together again, for the components
  that draw a report.
- The period before is that of `comparePeriod`, set beside the figures by `compareReports`. So a year is
  compared as on `/spending`: on its day N with the first N days.
- `changes` has the three top categories that rose and the three that fell most, by the size of the
  difference in money: against the period before, and for a month also against the average of the twelve
  before it. Null means that there is nothing to compare with, and empty that nothing is different.
- `savingsRate` is what was left of the income, as a share. There is none without income. Its difference
  is in percentage points, and is not shown when the records cover only a part of either period.
- The flow from income to spending is that of `/spending`. It is not drawn when a group is below zero.
- A category, payee or source of income opens its page. A month, a total and "Everything else" open lines.

## Recurring

A series is a schedule with an amount, a payee and an account. An occurrence is one due date of it.

- **Dates** come only from `src/shared/recurrence.ts`, which is pure: `occurrencesBetween(series, range)`
  and `nextOccurrences(series, from, count)`. The rules for short months, weeks and ends are at its top.
- **Generation** keeps a row for each date up to 13 months ahead. It runs when a series is saved and in
  the `daily` hook. The setting `recurring.horizon` holds the day every series has got to, and `extendAll`
  starts after it. So nothing is missing when the app did not run for years, and a date that was dropped,
  dismissed or moved never comes back. Whatever makes or changes a series calls `extendAll` first, and
  then makes dates up to that same day, which is later than 13 months ahead after the clock was wrong. A
  series that is entered or changed while the clock is years ahead takes that day for today: its dates
  begin then, or every date before it keeps the old values as its own. Another date repairs one that was
  entered then, but nothing repairs one that was changed: delete it and enter it again.
- A new series also gets the past 12 months, and keeps of those what matching finds paid and what is at
  most 10 days late.
- **A bill that falls due once has exactly one occurrence**, however far off that is, and a change of the
  bill changes it (`changeOnce`). It takes the new day, and a new amount or exclusion also where it had its
  own; its notes stay. Once paid it keeps its day and its payment, and nothing new falls due. A dismissed
  one moves and stays dismissed. Ending the bill dismisses it, and taking the end away opens it again,
  also when the owner had dismissed it before. A bill that used to repeat also keeps what was paid,
  dismissed or overdue by then: with four overdue months and the new date, five are open.
- **An occurrence that was paid early** is open again when its payment is unlinked or deleted, on the day
  it is due, which can still be to come.
- **A change of a series** applies to what is open and due from today on. An open occurrence is made
  again from the schedule unless it has values of its own. What is paid, dismissed, overdue or changed by
  hand stays, and the nearest new date gives way to it. What was due before today keeps its old amount,
  and `amountIsKept` says that nobody set that one. Amounts from before migration `recurring-kept-amount`
  count as set by hand.
  An amount set by hand is never changed by a new amount of a series that repeats. `edited` stops counting it once
  its date has passed, because every amount of then is stored the same way. An occurrence with only a
  note is `edited` too: it keeps its date, but follows a new amount.
  Ending a series removes every open occurrence that is due after the end; the due date counts, and not
  the scheduled one. A payment for a date after the end can still be unlinked or deleted: that date is
  then dismissed instead of open.
- **Nothing is due on a closed account**, on either side of a transfer, from the day it was closed. Lists,
  `next` and totals leave those dates out, and the `problem` is `account_closed`. A closed account's
  dates from before the closing stay open and count in their month until they are linked or dismissed.
  Later ones are kept and only left out when they are read (`closed-accounts.ts`), so opening the account
  again brings them back with what the owner changed about them. The ones whose day passed meanwhile are
  dropped then, and also when the series moves to another account or gets another schedule, so that no new
  date gives way to them. A bill that fell due once meanwhile is dismissed, and the owner can restore it;
  a day chosen in the same save as an open account is due, even when it has passed.
  A date from the closing day on cannot be restored (409 `account_closed`, and `accountClosed` says so
  beforehand). Unlinking its payment dismisses it. A series cannot be given a closed account that it did
  not have (422 `account_closed`).
- **Kind and exclusions are not kept per date.** An occurrence reads them from its series, so changing them
  there also changes how the past ones read, paid ones included. Only an `excludeFromPlan` of its own stays.
- **A date moved by hand past the end** of its series stays until the schedule, the start or the end of the
  series changes, or the series is ended. If it is dismissed, it can be restored. What the schedule itself
  had after the end cannot (409 `after_end`), and `afterEnd` says so beforehand.
- **A payment the owner unlinked** is refused by the whole series, and that is noted with an occurrence.
  When a change removes every occurrence, one of those that were refused stays as dismissed to keep the
  note. It stays dismissed when the series goes on again.
- **A stored schedule is checked whenever it is read.** One that cannot be read is null, gets no more
  dates and has the `problem` `schedule_unreadable`. Every other series goes on, and it can still be ended,
  deleted or given another schedule. A start or end date that cannot be read has the same effect. A new
  schedule alone does not repair it; send the date as well.
- **A transfer** that repeats needs two accounts in the same currency (422 `other_currency`).
- **Marking a transfer as paid** also links the side that arrives (`other-side.ts`): the nearest that is
  there already, at most five days away, or else a new one. What the owner turned down, waits for as a
  refund or gave another category than one for transfers is not that side, however many of those are
  nearer. It is linked with `rule`, which counts for none of the owner's rules, and a refusal leaves the
  payment alone. What it adds is announced in `newIds`, like any entry by hand. The answer says in `undo`
  what to take back besides the payment. Only the side that leaves is recorded when the other account is
  closed, or has another currency by now. The same goes for a payment that matching finds or the owner
  links: that links no other side, which is left to the suggestions.
- **A credit that is an expected refund** pays nothing here: matching passes it by, and linking it is a 409
  `already_linked`.
- **Matching** is `settle(db)`, in the phase `match` of `transactions.changed` and `daily`. It looks at
  all open occurrences, so it needs no list of what changed and may run at any time. Rules are in
  `matching.ts` and in `amountFits` of `src/shared/recurring.ts`: same payee, same account, 10 days, the
  amount of the occurrence. A split is matched by its total. The closest date goes first, then the closest
  amount, the oldest occurrence and the oldest payment. What is still equal goes by id, older first. What is
  left out because an account is closed only gets a payment that nothing else can have.
- The link is `transactions.recurring_occurrence_id`, written with `linkOccurrences`. `status` is `paid`
  exactly when a live transaction has the link. The owner takes a link away, which the whole series
  remembers, and so does deleting the transaction. **Matching itself only adds links**, with one exception:
  it lets go of a transaction that is in another currency than the series, because it was moved or an account
  got another currency. On a deleted transaction the link stays only if it was made by hand, so that
  restoring it brings the link back, unless the currencies differ by then.
- A linked transaction changes in nothing else: its category and exclusions stay what they were.
- **Detection** is `detectSeries(db, today)`, worked out anew for each `GET /api/recurring/detected` and
  stored nowhere. It looks at the last 37 months of transactions without a link, by payee, account and
  direction. The rules are in `patterns.ts`, which is pure; they prefer missing something over nonsense.
  Nothing is proposed that a series is about, ended ones too, or that was dismissed: one payment as near to
  that amount as `auto` matching allows is enough, so a new price brings nothing back. The side of a
  linked transfer that arrives is left out, whatever its category. What the owner leaves out of the plan
  or of reports, or whose account is, is proposed all the same, and the form starts with the same
  exclusions. `recurring_dismissals` keeps `payeeId:accountId:in|out:amount`, or `any` for an amount that
  varies. `reassignPayee` moves those along.
- Totals per month and year count occurrences by due date, with the real amount once paid.
  `totalRanges` says which: this month, and the 12 full months after it.
- Read occurrences with `listOccurrences` or `GET /api/recurring/occurrences?from&to&settledFrom&status&seriesId`.
  The answer is `{ horizon, occurrences }`. No dates are made after `horizon`, so a list for a later range is
  incomplete: work those dates out with `occurrencesBetween`. Ask for what is overdue without `from`,
  because it can be from any time before.
  `settledFrom` limits only what is settled: paid ones by the day they were paid, whatever day they were
  due, also after `to`, and dismissed ones by the day they were due.
- `POST /api/recurring/occurrences/:id/unlink?transactionId` refuses with `other_payment` when another
  transaction pays it by now. Send it from an Undo, which can come late.
- The card "Upcoming" on the overview has `GET /api/recurring/upcoming`: what is open and due in the next
  `upcomingDays`, overdue ones first, with the first few and how many there are. The server says which day
  it is.
- `amount` is what to count, and `overdue` is worked out from the day it is read. `excludeFromPlan` and
  `excludeFromReports` are what the occurrence and its series say. Whoever counts them, such as the plan,
  also applies the exclusions of the account and of the transaction that paid it.
- **Deleting an account** deletes the series from and into it for good, with their dates, and what was
  dismissed about its payments. There is no way to restore an account. The transactions on other accounts stay and lose their link. Closing
  one deletes nothing: see "Nothing is due on a closed account".
- In the web app, `describeSeries` says in words when a series falls due, also when its schedule cannot
  be read, and `useRecurringDialogs` draws every dialog about a series or a date. Everything that changes a link invalidates `recurring` and `transactions`.

## Calendar

`GET /api/calendar/projection` takes a `span` (`2w`, `1m` to `12m`), `account` (ids with a dot between
them) and `overdue=out`. It answers what those accounts will hold on each day from today, from what is
known to come. Everyday spending is not in it. The dates are the server's: the answer carries the range,
and the web app never works one out.

- **The engine** is `project(range, accounts, events)` in `src/shared/projection.ts`: pure, without a
  clock, and blind to where an event comes from. `lowestPoint` gives the first of the lowest days. Each
  currency has a projection of its own, and nothing is added up across them.
- **It starts** from the balance at the end of today, as the accounts pages show it, so what is dated
  today or earlier is in it already. Balances are signed as everywhere: what is owed is below zero. A
  month ends the day before the same date.
- **An open occurrence** counts on its due date, with its own amount or else that of its series. It is
  marked as an estimate (`isEstimate`) when the amount is that of a series that accepts any amount or a
  range, also one it kept from before the series changed. Paid ones count through their transaction only, and dismissed ones not at all.
- **An overdue one** counts as due today and comes first (`day` is today, `date` keeps the real one),
  unless `overdue=out`.
- **A transaction dated after today** counts on its date, a split once with its total, a deleted one not.
- **A transfer** that repeats gives an event on both sides. In a group with both they cancel, and the list
  shows the pair. When either account is closed it counts on neither side, like any series of a closed
  account: the series then has the `problem` `account_closed`, which means that nothing falls due
  any more. That includes what was overdue before the closing: it stays open in the lists, but is no
  money to come. The dates still to come count again once the account is open. When the accounts no
  longer have the same currency, only the side that the amount belongs to counts: what arrives is not
  known. Once a transfer is paid ahead, its transactions count and no longer what was expected. Mostly
  those are both sides; see "Marking a transfer as paid" under "Recurring" for when only one is
  recorded. That one then counts alone until the other is entered.
- **A known balance** for a day to come is an event with the source `balance` when it differs from what
  leads up to it. The owner cannot give one (`future_date`), but a bank can report one ahead of its day.
  So each day is what the accounts pages will show, plus what is only expected: an amount expected by
  then still counts on top of that balance.
- **Which accounts**: the open cash accounts, or all open ones when there is none. Hidden and closed ones
  count only when asked for by id. Being left out of the plan or reports makes no difference here.
- **Running short** (`shortfall`) is the first day an account ends below zero, or a credit account past
  its limit. A loan, and a card without a limit, never does.
- When `horizon` is before the end of the range, repeating items are missing after it. The page says so.
- **An expected refund** counts as money in on its day, or as due today once that is over, like anything else
  overdue. In a closed account it counts nothing. See "Refunds".
- **To add a source**: add a member to `ExpectedEvent` in
  `src/shared/calendar.ts`, read its events in `readProjection`, and say what it is in
  `src/web/features/calendar/event-text.tsx`. The engine stays as it is.
- A request reads the balances once with `balancesOf(db, accountIds, dates)`, the occurrences once with
  `listOccurrences`, and the later transactions once. Use the same two functions for any other view of
  what is to come.

`GET /api/calendar/month` takes a `month`, this one when it is left out, and `account`, all of them when it is
left out. It gives full weeks, from the first day of the week in the preferences on, with what is due and
what happened on each day. It has the years of `isUsualYear` (`dates.ts`), 1900 to 2199, and answers
another one with 422 (`unusual_year`): a mistyped year would ask for thousands of years of days.

- **Each thing is there once.** An open or dismissed occurrence stands on its due date, also when it is
  overdue. A paid one stands on the day it was paid, as its transaction, with the name of its series.
- **An expected refund** stands on its expected day, and once received only as its transaction.
- **Transactions** are those of the register for the same day and accounts, so the link to it shows exactly
  them: a split once, nothing deleted, hidden and closed accounts included.
- **Totals** are of transactions, open occurrences and expected refunds, per currency (`counted`). Those of
  transactions are the register's: a split counts line by line, so 50.00 in and 3.00 out, not 47.00 in. Two things differ.
  Dismissed occurrences do not count, nor does what moves between two of the chosen accounts and cancels
  out there. Between currencies nothing cancels out, so there both sides count. Days outside the month have
  totals of their own and are not in those of the month.
- **A repeating transfer that is paid** counts through its transactions. When only one side is recorded,
  that one counts alone until the other is entered; see "Marking a transfer as paid" under "Recurring".
- **A closed account** has nothing due from the day it was closed (`accountClosed`), on either side of a
  transfer. What fell due before stays on its day and counts until it is linked or dismissed, unlike in a
  projection.
- **Known balances** are not in the month. They are no money in or out, only a level that a projection
  starts from again.
- **Without a choice of accounts** the month has all of them, because it stands beside the register, which
  has them too. A projection has the cash accounts, because it asks how long the money lasts. So the picker
  says "All accounts" in one tab and "Cash accounts" in the other.
- **The URL** has no month while it is this one, so that the page turns with it. An open day comes with its
  month, or it would close when the month turns. A day outside the weeks of the month in a link shows its
  own month (`monthToShow`).
- As above, nothing falls due when an account of the series is closed, only the side of the amount counts
  when the accounts have different currencies, and the page says when `horizon` is before the end of the
  month.

## Refunds

Money the owner waits for: `GET /api/refunds` lists it, and the same path adds, changes and deletes. The
contract is `src/shared/refunds.ts`.

- **The amount** is above zero and in the currency of the account. Another account in another currency needs
  the amount along with it (422 `other_currency`).
- **Received is not stored** but read from the credit (`readRefunds`): a transaction that is not deleted, is
  money in, and is in the currency of the refund. So a refund is expected again while its credit is deleted,
  and received once that is restored. The column `status` is not used. Overdue is an expected one after its
  day.
- **Only the owner links a credit** (`POST /:id/link`). `GET /:id/suggestions` offers up to five: money in, in the
  same account, at most 90 days from the expected day, of the same payee or of exactly the amount. They go
  by payee, then amount, then day. The owner can also link any other credit in that currency, which
  `GET /:id/credits?text=` finds by its payee or notes: up to 20, the nearest to the expected day first.
- **One credit is one thing**: not a part of a split, not the side of a transfer, not what pays a recurring
  item, and not two refunds. A split is a transfer when a part of it is linked, or when all of its parts have
  a category for transfers. Use `isRefundCredit` in a query that must leave a refund alone, and
  `forgetCredits` where a transaction becomes something else, or an expected refund that still remembers it
  could claim it back.
- **A credit settles the whole refund**, also when the amounts differ.
- **What was unlinked is not suggested again** for that refund (`refund_rejections`), but the search still finds
  it. Undo of a link sends `isUndo`, which remembers nothing.
- **Linking changes nothing in the credit**, with one exception: with `fileCredit` one without a category gets
  that of the refund, as a choice of the owner. Unlinking leaves it.
- **A linked credit can still be filed as a transfer**, by hand or by a rule. The refund stays received, and
  `isLeftOut` says that reports do not count its credit. The page shows that on the row.
- **A `version`** goes with each change, link and deletion. An outdated one is a 409 `refund_changed`. One that
  was received has to be unlinked before it can be changed, but not before it can be deleted.
- **The credit of a refund is left alone** by what works by itself: it pays no recurring item, is not proposed as
  one, and is not suggested, offered or linked as the side of a transfer, nor is a part of it. Undoing the import it came with asks first
  (see "Importing"), and then the refund is expected again.
- Deleting a refund leaves its transaction. Deleting an account deletes its refunds, and the question before
  that says how many. Those of a closed account stay, for a credit from before it was closed.
- To count what is still to come, use `listExpected(db, today)`.
- **The page** is `/calendar/refunds`, under the calendar and not in the main navigation. The names in the
  calendar and the notice `refund_overdue` lead to it. Its link dialog selects nothing by itself, also when
  only one credit fits.

## Comparing periods

One rule holds everywhere in the app: a finished period is compared with whole periods, and one in
progress on its day N with the first N days of the others. `src/shared/comparison.ts` has it for a month,
quarter or year, and `compareRange` there for the dates of a filter, on top of `priorRange` and
`lastYearRange` in `dates.ts`. All take the dates from `sameDays`. None reads the clock: the caller gives
today.

```ts
const since = recordsBegin(db); // the day the records begin, or null
currentSpan('2026-05', '2026-05-17'); // { from: '2026-05-01', to: '2026-05-17' }
const { spans, partlySince, missing } = comparePeriod('2026-05', 'prior', today(), since);
const before = averageOf(spans.map(amountIn)); // null without spans
changeFrom(amount, before, { isPartly: partlySince !== null }); // { amount, share }, or null
// the same for the dates of a filter, with one other range
const { range, other, missing } = compareRange(filter.dates, 'prior', today(), since);
```

- A `Comparison` is `prior`, `last-year`, `year-average` (the earlier periods of the same year),
  `average-3`, `-6` or `-12`, or `none`. `comparisonsFor(unit)` lists those that a length of period has.
- Averages follow the rule too: day N of a month is compared with the average of the first N days.
- **Records that begin inside a period.** An average takes only the periods that the records cover from
  their first day. Name the periods it did take. The rule for a single other period is symmetric: when
  records only partly cover **either** period, this one or the other, show both amounts and the
  difference in money, but no percentage, and say from which day there are records; nothing is marked
  "new". `partlySince` is that day, and null otherwise. When records begin inside this period, `prior`
  and averages have nothing to compare with, because their periods were over before. Dates of the
  owner's choice can, and so can `last-year` for a range longer than a year, which overlaps the one a
  year earlier.
  A period counts as covered from its first day when there is a transaction on or before that day, so
  a first transaction on 2 January leaves January out of averages and without a percentage.
  A report never says "new". The spending page does, with `marksNew` of `useChange`, for a group that had
  nothing in a covered period.
- A covered period without lines counts as zero.
- Groups that only the other dates have come last: by their exact amount there, in all the periods of an
  average together, largest first, and equal ones by name (`alignGroups`).
- For the dates of a filter, "recent 3 months" is compared by months and "year to date" by its year. Fixed
  dates that start on the first of a month are taken as months, and the last of them may be cut short:
  1 to 15 March goes with 1 to 15 February. Any other dates go with as many days just before them.
  `range` is what to count on this side: fixed dates that go on after today are cut there, `cutFrom` is
  the last day that was asked for, and the page says that the period was cut.
- Two dates of the owner's choice are compared as they are, whole, also with a period in progress. Then
  `inProgress` says which of the two is not over on the day of the server, and the page says it as well:
  on 25 December, less in December than in November need not be a drop.
- The page says so whenever the two are not equally long: 1 to 31 March goes with the whole of February.
- A report that shows what is left out takes `recordsBegin(db, 'all')`, the first day in any account.
- `useChange` in `src/web/features/reports/use-change.ts` makes the `DeltaBadge` for all of this.
- Without spans there is nothing to compare with, which is not the same as zero. `missing` says why:
  `no-records`, `first-of-year` for a `year-average` in January or the first quarter, `not-begun` for
  a period that is still to come, on either side, or `all-time` for a filter without a beginning. Say
  it on the page.

## Spending

`GET /api/spending` takes a `period` (`2026-05`, `2026-Q2`, `2026`), `by`, `compare` and the shared
filter. The period takes the place of the filter's dates. `buildSpending` in `src/shared/spending.ts`
makes the whole answer from one read of the ledger: `current` is the spending report of the period,
`income` the income report of the same days, by the categories under the top one, and `history` the
spending of the twelve periods up to it. `current` has a section for each currency in any of these or
in the comparison. Each also has what it is compared with, the running total per day, and what is
uncategorised or not reviewed. Without a `period` it is about the current month, or with `per` the
current quarter or year. `period` and `today` in the answer say which that is.

`/spending` keeps its settings in its URL. Without `period` a link moves with today: the day it is to
the server, not to the browser. Pressing a group
goes through `groupTarget` in `src/web/features/spending/spending-search.ts`, whichever view it is in,
and opens [its page](#one-category-payee-or-tag) with the dates of the period, or of all twelve from the
grid. Everything else, and figures of a single one of the twelve, open their lines.

## Trackers

A tracker follows the spending on a few categories, payees or tags, month by month, with or without a
target. `src/shared/trackers.ts` has the rules and `/api/trackers` the answers. Its figures come from
`buildReport` and `buildSpending`, as those of `/spending` do, and a test compares the two for the same
items, month and accounts. The ledger is read once, for `trackersRange`, and not at all without a
tracker. `trackerLines` picks the lines of each tracker from it.

- What counts is what counts as spending in reports: lines, so parts of a split on their own, with
  refunds taken off, and without what is left out of reports. A category includes everything under
  it. A line that several items match, such as one with two of the tags, counts once in the total
  and once in each item. Income categories are refused, and uncategorised lines cannot be tracked.
- One currency per tracker, and nothing is converted. `figures.others` says what was left out.
- `average` is of the last 3, 6 or 12 finished months, and `averageSoFar` of the same days of those
  months. Both only use months that the records cover from their first day (`comparison.spans`).
- `projectMonth` says where the month is heading: what is spent, plus the days that are left at the
  daily average of the same days in the months before. Without such months it is the pace so far. On
  the last day it is what was spent. `basis` says which.
- Days before the records begin are not days without spending. The pace is that of the days from the
  first of the month or the day the records begin, whichever is later.
- `trackerState` is the one place that decides between `under`, `near` and `over`. Near is from
  80 % of the target on, or once the month is heading over it. Exactly the target is not over.

What is stored is checked with `storedTrackerSettings` each time it is read. A row that no longer
passes has the problem `unreadable`, and the others still load. The limit of 100 items is only for what
is sent, because the parts of a deleted category take its place and can be more. The id of a deleted item stays in the list
(`keepsGone` in `reassign.ts`), as that of a deleted account does, so that the page can say what is
missing: a tracker with none of its items or accounts left has a problem instead of figures, and
never turns into one that counts everything. The form asks which accounts to use when none are left, and
when the row is unreadable.

`TrackersCard` in `src/web/features/trackers/trackers-card.tsx` is for the overview: the first four, with
what is spent in other currencies and what was deleted, so that no figure is lower than expected without
a word. Each leads to its own page, which has the lines of this month and the way to the register.

## Attached files

`src/server/features/attachments/`. A transaction can have up to 20 files of 20 MB each; its parts and new
transactions that are not saved yet have none. They are added and deleted at once, not when the form is saved.

- **Where.** In `<database>.files/`, each named after the SHA-256 of its contents, so a file never changes
  and two attachments can share it. `storage_key` is that name, a dot, and the id of the attachment.
  `contentOf` in `storage.ts` is the only way from a key to a path, and gives null for any other text. The
  name that the owner's file had is only shown, and never used as a path.
- **What.** PDF and images, told by their first bytes (`names.ts`) and not by what the upload says. No SVG
  and nothing that a browser would run.
- **Out.** `GET /api/attachments/:id/file` is always a download, with a type from the list, `nosniff` and a
  sandbox, because a file that opens under the app's own address could act for the owner. Do not
  show one in a page.
- **Deleting.** Whatever deletes transactions for good takes the contents of their files first and calls
  `deleteUnused` after its database transaction, as undoing an import and the bin do. A deleted transaction keeps
  its files, which count towards the 2 GB for all. Settings → Data says how much that is, and deletes them on request. `deleteUnused` and `cleanUp` leave a file alone when these records or any that a restore
  replaced refer to it, and do nothing when one of those, or their folder, cannot be read.
- **`cleanUp`** runs at the start and once a day. It takes access to the files away from other accounts. It renames a file that nothing refers to, to
  `<sha256>.unused`, deletes it thirty days later, and gives it its name back when it is needed again. So an owner
  who puts another database in place by hand does not lose every file at once.
- **In lists.** Each transaction of the API has `files`, how many it has, which the register shows as a
  paperclip. `hasFiles` of `Filter` finds them (`has:file`). So a query that takes a filter names
  `attachments` in its `dependsOn`.
- Adding a file and cleaning up both hold the write lock of the database, for two copies of the app.

## Backup and restore

`docs/data-export.md` describes the files for the owner. The code is in `src/server/features/data/`.

- **The live database.** `LiveDatabase` in `src/server/lib/live-db.ts` holds the open database, and each
  request borrows it through `use`. Work outside a request borrows it the same way, as the daily timer
  does. Never keep a `Db` between two pieces of work, nor anything in memory that was read from it, unless
  a `WeakMap` has the database as its key.
- **A backup** is a copy that SQLite makes with its online backup, never a copy of the file: what was
  written last can still be in the `-wal` file. It is a `.tar.gz` with a manifest, the database and the
  attached files, which are given a second name (a hard link) first, so that none goes during the download.
  A new kind of file raises the version of the format, which older versions of the app refuse.
- **The text of a waiting import stays here.** It has whole account numbers, so `leaveOutWaiting` in the import
  feature takes it out of the copy that the backup and the JSON export are made from. It writes the copy anew
  (`vacuum`), or text of earlier imports could be in its unused parts. The import comes back as `failed`, which
  means that the file is needed again: uploading it, or finding it in the watched folder, replaces that import.
- **A restore has two steps.** The upload is unpacked and checked in a folder beside the database:
  whether it is sound, has the tables, indexes and triggers that this app's own migrations make, and is
  not from a newer version. An older one is brought up to date there. An attached file has to match its name. The second step waits up to ten
  seconds for other work to end, puts the attached files in place, keeps the current database under `<database>.replaced/` and renames the
  checked one into its place. A server that is cut off at any moment starts with either the old records or the new ones.
- **Work in progress** has a folder of its own under `<database>.work/`, from `newWorkFolder`, and only `removeFolder`
  deletes it. The process holds a lock on the file `lock` in it, which ends with the process. So `removeLeftovers`, at
  the start, deletes what a server that was cut off left there, and nothing that another copy of the app has in use.
- **No name from an upload is ever used as a path**, and an id in a request is only looked up in a list.
- **Open pages.** Every answer has the header `Open-Fin-Data`, which changes with a restore. A page that
  sees another value forgets everything it loaded and starts again, and takes away the messages with a
  button, such as "Undo". A change sent by a page that has not
  seen it yet is refused with a 409 and the code `data_replaced`. An operation of several requests takes
  `recordsNow()` as it begins and gives that with each of them (`send(api.….$post({ json }, records))`), or those
  after a restore would change the restored records. `fetchData` makes the same refusal of an answer that
  comes from the records of before once others are there, and of a request that got none by then. After it
  (`isForReplaced`), offer no "Try again", and put no value of before back into a list.
- **A new table** needs nothing for the backup. The JSON export has every table by itself; leave out what is secret in
  `export.ts`, and add the table to the list in `docs/data-export.md`.

## Password

Optional, and off until the owner sets one. `features/access` has it all, apart from two checks for every request in
`app.ts`: `onlySameOrigin` and `guard`.

- **Closed by default.** `guard` refuses everything with 401 `login_needed`, apart from the short list `open` in
  `access/service.ts` and the files of the web app, which `app.ts` serves before it. A new endpoint needs nothing, and
  must not go on that list. It belongs under `/api`: the cookie goes nowhere else. A test asks for every route there is. No other answer may have the status 401: the web app shows the login page for it. The built
  web app itself is public, so never put records in it.
- **The file.** `<database>.access.json` (mode 600, put right at each start) holds the scrypt hash (N = 2^17, r = 8, p = 1, 16 bytes of salt) and
  the SHA-256 of each session token. It is not in the settings table, because a backup would then carry the hash
  along, and restoring an old one would bring back an old password or none. No file means no password. A file
  that cannot be read keeps everyone out. It is looked at for each request, so `pnpm reset-password` works at once.
- **The cookie** is `HttpOnly`, `SameSite=Strict` and for `/api` only, and `Secure` when the browser came by HTTPS. Its name
  has an id from the file, as browsers share cookies between the ports of a machine.
- **How long.** A browser stays signed in for 30 days after it was last used, and 90 days after signing in at most.
- **Guessing.** An answer that starts a wait, or comes during one, has `waitSeconds` in its details (`waitDetails`). The
  login page counts them down, but only to tell: the server alone refuses. `attempts.ts` counts wrong passwords for each address, and for all together at most 100 an hour. An
  attempt counts from when it begins. `X-Forwarded-For` is not used, since anyone can send it. Hashes are made one
  at a time, for the memory they take.
- **Never** put what someone typed as a password in a message, an error or the log.

In the web app, `fetchData` sees a 401 and `lib/sign-in.ts` tells `App`, which forgets everything loaded and shows the
login page in place of the app. The login page asks `GET /api/access` every 15 s and shows the app once the browser is
signed in or no password is asked any more. On a first load nothing of the app is there until the preferences, which
every page needs, are answered (`waits` of `PreferencesProvider`): whoever is signed out gets a 401 for them, and so
sees the login page and nothing before it. When no answer comes, `Opening` offers to load the page anew. No message is shown
while signed out, as it could name a record: a change can end after signing out. A mutation that takes a password goes through `usePasswordMutation`, which does not
keep it.

## Installing the app

`src/web/public/manifest.webmanifest`, the icons beside it and the tags in `index.html` make the web app installable.
They are files of the web app, so they need no sign-in, which matters: a browser asks for the manifest without a
cookie. `useInstallState()` in `src/web/features/install/install.ts` says which of the texts on Settings → Install is
shown. It listens for `beforeinstallprompt` from the moment `main.tsx` loads and keeps the event for the button, as the
browser sends it once and at a time of its own choice. Nothing about installing appears by itself.

- **There is no service worker, and none is needed to install.** One that kept pages or answers would leave records
  behind in the browser, which `secured()` rules out.
- **The page reaches under the notch and the bar at the bottom of a phone** (`viewport-fit=cover`). What is fixed to an
  edge adds `--safe-top`, `--safe-right`, `--safe-bottom` or `--safe-left` of `app.css` to its padding, as the top bar,
  the sheets and the bar of selected rows do. A dialog is no higher than `100dvh - 2 * var(--window-edge)`.
- **The colour around the page** is `--sidebar`. `<meta name="theme-color">` holds it for both themes, for the script in
  `index.html` and for `lib/theme.ts`; an e2e test compares it with `app.css`. The manifest can hold only one colour,
  which shows while the app opens: the ground of the icon, which suits both themes.
- **The installed app has no Back button.** Every page is in `AppShell`, whose menu leads out of it. A new page outside
  that frame needs its own way back.
- The PNG icons were made from `icon.svg`. The `apple-touch-icon` has no round corners, as iOS cuts them itself, and
  in the maskable one the mark is at 85 %, within the circle that no phone cuts into.

## Overview

`/` is a list of cards from `src/web/features/overview/registry.ts`. A feature adds a card in its own PR:
a component and its test in the feature's own folder, and one line in the registry.

```ts
{ id: 'accounts', title: 'Account balances', detail: '/accounts', Card: AccountsCard },
```

- `id` is stored with the layout, so it never changes. `title` names the card and `detail` is the page
  its heading leads to. `size: 'wide'` takes two columns where there are two. The place in the list is
  the default place.
- `Card` gets its `title` and nothing else (`CardProps`), and draws the whole card in `OverviewCard` from
  `src/web/components/overview-card.tsx`. That frame has the heading, and shows the card while it loads,
  takes long, fails or has nothing. Give it `reserve`, a class for about the height the card has at
  390 px, so that the cards under it do not move far when it is there.
- **Data.** A card makes at most one request, with `featureQuery`. What it depends on is in the
  `dependsOn` of that query and not in the registry. Two cards on the same figures use the same query, so
  they share the request: ask for what the detail page asks for, as that page is then ready as well. The
  answer holds all the card shows: a card that would need `/api/reference` for a name or a currency gets
  that from its own endpoint, as `GET /api/transactions/recent` does.
- **Figures** equal those of the page the card links to, for the same period. "Reports" and "Comparing
  periods" hold here too, and so does `useAmountsHidden()`.
- **Currency.** A card draws one currency, says which one, and lists the others that have a figure with
  `OtherCurrencies`. The server decides which one leads, with `leadingFirst`: the default currency if it
  has any figure in the period of the card, otherwise one that has. The page behind the card then begins
  with the same one. In a report it is `leads`, for each side.
- **Width.** At 390 px a card has the whole width, in one column. Nothing in it scrolls sideways.
- A card that throws takes only its own place on the page, where it can be tried again.

**Tests.** `registry.test.tsx` runs what every card has to do over the whole registry: the id, the heading
and its link, one request, the height it keeps, and a failure. The tests of the page use cards of their
own, and `e2e/overview.spec.ts` reads which cards there are from the page. So a new card changes none of
these. It adds one test in its own folder, with `loadCard(id)` from
`src/web/features/overview/testing.tsx`: its figures, what it says without any, a period that has only
refunds or another currency, and hidden amounts, for which `anyAmount` also looks at the axes of a chart.
Its figures against separate SQL go in `src/server/features/overview/cards.test.ts` when no test of the
endpoint has them.

The layout is in `overview_layout`: `GET` and `PUT /api/overview/layout` hold every card in its order and
whether it is shown. The server does not know which cards there are; `arrange` in
`src/shared/overview.ts` puts the two together. A stored id that no longer exists is left out. A card the
layout does not know shows right after the one it follows by default. An empty list puts everything back.

A layout has a `version`, made from what is stored. A `PUT` names the version that was changed and gets
the new one; when another tab was faster it gets a 409 with the code `layout_changed` and the layout there
is, which the page then shows. When the layout cannot be read, the cards show in their default order,
nothing can be arranged, and the page says so.

## Net worth

`GET /api/net-worth?range=1y` (`1m`, `3m`, `6m`, `1y`, `5y`, `ytd`, `all`) gives, for each currency, what
the accounts held and owed at the end of each day to draw, and each account at both ends of the range.
Two currencies are never added together. `buildNetWorth` in `src/shared/net-worth.ts` makes the whole
answer from one read of the balances.

- It covers cash, cards, lines of credit and loans. Investments, property and other valued assets are
  not part of the app yet.
- An account is an asset or a debt by its kind, not by the sign of its balance, so an overdrawn account
  lowers the assets, below zero if need be. Debts leave `buildNetWorth` as what is owed, so a card with
  300 to pay is 300, and one that was paid ahead is below zero. Nothing changes sign after.
- `exclude_from_net_worth` of the account decides what counts. The flags for reports and the plan, and
  hiding an account, do not matter here.
- A range starts at the end of a day: "past month" on 17 May compares with the end of 17 April, and
  "year to date" with the end of 31 December. So the change holds every transaction since.
- History begins for each currency on its own, on the day of the first balance or transaction of an
  account that counts. That is not `recordsBegin`, which looks only at transactions, and only in accounts
  that reports include. An account whose records begin later counts from that day, and the page names it
  with that day. For an opening balance this is the day the owner entered, although the balance is known
  from the end of the day before.
- `partlySince` of a currency says that its records cover only part of the range: they begin after the
  day that was asked for, or an account that counts begins later than the range. That holds also when it
  was closed since, because its money can be in another account by now. It is the day from which they are
  complete. The page, the table and the card then show both amounts and the
  difference, no percentage, and a note.
- A closed account counts up to the day before it was closed, whatever balance it was closed with.
- Points are a day apart for up to 3 months, a week for up to a year, the ends of months for up to 20
  years, and a year beyond, always with the first and the last day.

The first currency is the one with figures to begin with (`leadingFirst`). `beginsLate` of an account says
that it counts only from a day during the range, which the note names; one that was closed on the day it was
opened never counts. The card on the overview has the past year, as the page does without settings.

## Goals

A goal is an amount to save in one currency, that of its accounts. Its entries set money aside in an
account or free it again. Nothing here moves money: no entry creates or changes a transaction, and
balances, reports and spending do not know about goals. `src/shared/goals.ts` has the arithmetic, all of
it pure and given today by the caller.

| Entry | Set aside | Saved |
|---|---|---|
| `opening` (already saved), `contribute` | more | more |
| `withdraw_spent`: spent on the goal | less | same |
| `withdraw_released`: back for something else | less | less |

**Available.** `available` = balance − what all goals have set aside in the account. `/api/accounts` gives
`setAside`, `available` and the names of the `goals` for each account.

- Money goes only into an active goal, an open account of the kind `cash` in the goal's currency, and never
  more than the account has available. What comes out needs neither an active goal nor an open account.
- Every change that sets more aside in an account follows the rules of a new entry. So does undoing a
  withdrawal: to lower, move or delete one of a completed goal or from a closed account, the owner first
  reopens the goal or the account, and the refusal says so.
- A withdrawal can change into the other kind, for money that was taken back and then spent on the goal after
  all, or grow, whatever the state of either. No other kind changes.
- An account that goals use keeps its currency and kind, until another usual account or none (null) is
  chosen and no entry is left there. An archived goal blocks nothing.
- When the balance later falls below what is set aside, no entry changes. `available` is negative, the goal
  says how much is missing, and more can go in only when there is money again. Taking out always works.
- An entry is not in the future nor before the goal starts, and on no day does a goal have less than
  nothing in an account. `opening` entries are always on the day the goal starts, and move with it.

**The amount a month** is the owner's own (`manual`), or is worked out (`auto`): what was missing as the month
began, shared over the months up to that of the target date, both included, and rounded up. So
it stays the same during a month, however much goes in, and is worked out again for the next.

**Ahead, on track or behind** (`goalPace`) compares two months: that of the target date, and the one in which the
goal gets there at an even amount a month, from what is still missing this month. For `auto` the even amount is
the target without the opening amount, shared over all months from the start to the target date.

- The same month is on track, an earlier one ahead and a later one behind, by the months between.
- It is worked out from the terms as they are now. A target that doubles halfway asks more of the months before
  too, so the goal may be months behind at once, and that is right.
- Past its target date a goal is behind by at least one month. At or over its target it is `reached`, also
  without a target date. Otherwise it is null without one, and always null once the goal has ended.
- A withdrawal for the goal itself changes nothing, and one for something else puts it back.

**When it gets there** (`goalFinish`) takes it that the owner puts in what is due from now on. For `auto` that
always is the month of the target date, until it has passed, also for a goal that is behind. The two do not
disagree: `goalPace` says how the past went, and `goalFinish` where the amount that is due now leads. A goal that
missed a month stays behind while the owner pays what is due, until the last payment, because it never has what the
even amount would have saved by then. Where both are shown, the page has to say so: "from now on" with the
amount of a goal that is behind.

**In the plan.** `goalMonth(goal, entries, month, on)` gives one month of one goal:
`{ due, contributed, released, counted }`. `counted` is what the plan takes off.

| Month | `counted`, never below zero |
|---|---|
| over | `contributed` − `released`, what really went in |
| this one and later | the larger of `due` and `contributed`, − `released` |

- **A month that is over is a fact.** No change to the target, a date, the monthly amount or the state of a goal
  changes it, and nothing is due in it any more. What a missed month left out is part of what is due later.
- Only its entries are the facts, so a month that is over still changes in two ways: when one of its entries is
  corrected, deleted or added with an earlier date, and when an account is deleted, which takes the entries
  there along: six months of 100.00 are then 0.00.
- **Releases** come off in full, not only up to the amount of the month: with 200.00 due, 500.00 in and 350.00 out,
  150.00 counts. They do not have to go in again in the same month; the months after it make up for them.
- For months to come, those before are taken to go as planned. The opening amount is in no month.

`goalsInPlan(db, month, on)` in `src/server/lib/goals.ts` gives that of every goal with `includeInPlan`, and its
`purchases` in the month. Give it those of a longer range when they are read already, as the plan does.

- **Spending from a goal.** The plan took the money off when it was set aside, so a purchase paid from it must
  not count as spending again. `purchases` has the transactions that `withdraw_spent` entries are linked to, by
  the date of the transaction, each with the amount to leave out of other spending. A purchase without a link
  counts twice; nothing else can tell. Neither a deleted transaction nor one in another currency is in it.
- **Never more than was spent.** All amounts of one transaction together, over all goals in the plan, are at
  most what it counts as spending in the plan: 30.00 for a purchase of 30.00 with 100.00 linked to it, and
  50.00 for one of 50.00 linked to two entries of 50.00, of which the first has it all. Income, a
  transfer that the plan leaves out and anything else it leaves out are not in it at all. A transfer that the
  owner counts in the plan is spending there, so it is.
- **A split** is named as a whole, with at most what its spending parts add up to. Which parts the plan
  takes it off is under "What was paid from a goal" in "Plan".
- **Only the switch of the goal decides** whether it is part of the plan, for past months too. The switch only
  changes what is shown: off and on again gives the same figures. That the account of a goal is left out of
  the plan (`excludeFromPlan`) changes nothing in what the goal takes.

**The end of a goal.** A completed goal keeps what is set aside until it is withdrawn, and takes no more.
Archiving needs nothing set aside, and closes the entries. Reopening undoes either.

**What goals refer to.** Deleting an account deletes its entries, after a question that names the goals with
entries there; a goal that only took its money from there stays, without a usual account. An entry may point to a
transaction (`transactionId`), only to remember it by: a change to the transaction never changes the entry.

- `transaction` has `deleted` while it is in the bin. The link stays and is good again once it is restored, so a
  form sends `transactionId` only when the owner chose another.
- A link starts in the goal's currency. When the transaction later moves to an account in another one, its
  `currency` says so: mark it as in another currency, and do not use its amount.
- A whole transaction can be linked, not a single part of a split.
- When the transaction goes for good, as with an import that is undone, the entry stays with its amount and date
  and only loses the link, so no figure of the goal changes. Undo asks first (see "Importing"). If the
  same purchase is imported again, it is not linked by itself: until the owner does that, the plan counts it as
  other spending.

The card `goals` on the overview (`GoalsCard`) shows the first four active goals, each in its own currency and never
added up, with the figures of the goals page. It uses the query of that page.

## Plan

`GET /api/plan?month` gives the plan of one month, from 12 months back to 12 ahead (422 `out_of_reach`):

    available = income - bills - goals - planned - other

`src/shared/plan.ts` does the arithmetic. It is pure: `buildPlan(source, { month, on })` gets the records and
the day. `src/server/features/plan/read.ts` reads them, with one read of the ledger over `planRange`. Each rule
below has a worked example in `plan.test.ts`, which also checks a few thousand made-up plans against a second
way of working them out. Every currency has a plan of its own. One with figures comes first, and
among equals the owner's default (`leadingFirst`). With nothing at all it is an empty plan in the default
currency, or in that of the first account when the owner has none in the default one.

**Each line has one place** (`placeOf`), so nothing counts twice. The first that fits decides:

1. A line that is out of the plan, itself or by its account, is not in it.
2. One that pays an occurrence counts with that series, whatever its category: `income` as income, the others
   as bills. All parts of a split go there. When the owner left the occurrence or its series out, the line is
   listed under `leftOut` and does not count.
3. One that the owner counts in (`plan_section`) is income or a bill, on its own.
4. A transfer is out of the plan by its category. Once the owner counts one in, it is a bill when money goes out
   and income when it comes in.
5. Other income is listed under `leftOut` as `one-off` and does not count until the owner counts it in.
6. The rest is spending. It belongs to a planned item, or else to other spending. Money that came back for it
   comes off, also below zero.

**Income and bills**

| Occurrence | Counts |
|---|---|
| paid | with the amount and in the month of its transaction, however early or late that was |
| open | with its expected amount, in the month it is due |
| open and overdue | the same, also in a month that is over, until it is linked or dismissed |
| dismissed | not at all |

- So a bill for 1 June that is paid on 30 May is a bill of May, and June has none.
- `earlier`, only in the current month, says what is still open from the months before. It does not count here,
  because it counts in its own month.
- **The projection is another view.** It asks what accounts will hold, so it takes everything overdue as due today,
  has both sides of a transfer, and drops what was overdue on an account that was closed since. The plan asks what a
  month costs. What is open in the current month is the same in both, but for those three and for what the owner
  left out of the plan.
- An open transfer never counts, because the transaction that pays it would not. It is listed as left out.
- A custom amount (`PATCH /api/plan/months/:month`) takes the place of all income of one month and currency.
  `calculated` still says what it would be.

**Goals** come from `goalsInPlan`; see "Goals".

**What was paid from a goal** was taken off when it was set aside. It comes off the spending of its transaction,
in planned items, other spending and bills alike. Of a split, it comes off the parts with money going out, in the
order they are stored, each to nothing before the next. Income and refunds among the parts stay as they are:
with 50.00 linked to a split of -50.00 for food and +20.00 of income, food counts nothing and the income is
still 20.00. `fromGoals` says how much it was.

**A transfer into a goal** that the owner counts in is one thing with the contribution that names it, by either
side (`transfersToGoals`). The goal counts it, so it comes off the transfer: of 500.00 with 200.00 for a goal,
300.00 is a bill. `toGoals` says how much it was. What the goal released in that month stays with the transfer.
Nothing is guessed: a contribution without a link, or a transfer with both sides in the plan, changes nothing.

**A planned item** covers its category and everything under it, for one currency, from its first month to its last.

- Only categories of spending (422 `not_spending`). Another item in the same months cannot have the same category,
  one above it or one under it (409 `category_planned`). So a line never fits two items.
- A category with an item cannot be deleted without a replacement (409 `category_in_plan`), so an item never
  loses its category and never becomes one for everything. A merge moves the item along: it is then about the
  category that the owner merged into, with all of its spending. `usage` counts the items beforehand. Two items
  can overlap after that, or after a category was moved. Nothing is added up: a line goes to the nearest category,
  and to the first of two items for the same one. `overlaps` names the other item, and the page says so
  until the owner takes one out or changes it. The answer to a merge names in `planned` every item that covers
  more by then, also one that was planned for the category above, and whether it overlaps another.
  It names an item with `carriesOn` when that goes on from one that had ended, with what was left of it or over.
- **It counts** with its target, or with what was spent when that is more. `targets` is the plain sum of the
  targets, and `total` = `targets` + `overCounted` - `givenBack`. What is not spent stays reserved, also once the
  month is over.
- **Release** gives back what is not spent: the item counts with what was spent. Not in a month that has
  not begun (422 `not_begun`), and not with rollover (422 `rolls_over`).
- **Rollover**: what goes on to the next month is target + what was brought along - spent, above or below zero. The
  item always counts with its plain target. What it is over shows in the next month as already spent, and is not
  taken off twice. The current month passes on what is left by now. Months to come are taken to go as planned and
  pass on only what they are over. The owner can give the amount brought into a month. A month that is left
  out passes it on.
- **A change from a month on** ends the item in the month before, and a new row goes on (`updateItem`). The
  months before keep what they had. Rows of one item share their `position`. The new row takes over what is left when it has rollover too, the same category and
  the same currency (`carriesOnFrom`). For another category it starts afresh. The answer has the `id` of the
  row from then on. Only a new name changes it in place. `once` is for an item that has one month in all. A
  month between two changes cannot turn on rollover (422 `changes_next`).
- What an item was over in the months before counts nowhere when it ends, moves to another category or stops
  rolling over. The page says so before.
- `PATCH /api/plan/items/:id/months/:month` changes one month alone: another target, what it brings along,
  released, or left out. Removing an item from a month on also removes what later changes made of it.

**Other spending** is what no item covers, less what came back.

- For a month to come it can be nothing, an amount, or the average of the last months with a percentage on
  top. What is entered there already counts when it is more.
- **An average** takes the last completed months, up to the number asked for, and only those that the records cover
  from their first day. `recordsBegin(db, 'plan')` says when they begin. `months` says which they are. Without any,
  `amount` is null and nothing is estimated.
- It leaves out what has an item in the month it is for, so nothing is estimated on top of its target. It is
  rounded once from the sum, with and without the percentage; `buffer` is the difference. It is never below zero.

**Per day** is `available` over the days that are left with today, over all days of a month to come, and null
for a month that is over. It is below zero when `available` is.

**A month that is over is a fact.** Neither the day it is seen on, nor the settings, nor a change from a later
month on changes it. What still does is a change to its own records: a transaction, a link, an entry of a goal.
Before the records begin a month has no lines; `records.covers` says `none` or `partly`, and the page has to
say so.

**Changes** carry the `version` of what they were made from, and get a 409 `plan_changed` when that is outdated:
that of the row for an item, of the plan for its custom income, and of `settings`. The versions are made from the
contents (`src/server/lib/version.ts`). `PUT /api/plan/transactions/:id` sends `before` instead.
Such a mark is for a whole split, so whether money came in or went out is judged by all its parts together:
`canCount` of a one-off and `canBeBill` of a line say whether the owner can be offered it.

**Opening a figure.** `GET /api/plan/lines?month&currency&section&key` has the lines behind it, with what each
counts for, and they add up to it. Rows of planned items and groups of other spending also have a `register` link.
It is `isExact` when the register shows just those lines with those amounts. It is not when the category also has
a line that is out of the plan, counts as a bill, or was paid from a goal: show the lines in a panel then.

**The page** is `src/web/features/plan/plan-page.tsx`. The URL holds the month, the currency and the figure that is
open (`plan-search.ts`), so each of them can be linked to. `Summary` shows the sum with the totals of the server and
adds nothing up itself. Every change goes through `usePlanChange` in `queries.ts`, which refreshes the plan also
when something was refused, because the page is usually out of date then. A dialog keeps the month and
the figures it was opened with. When those are outdated (`plan_changed`) it says to open it again. The figures
wait for the names of the categories.

**On the overview**, `PlanCard` shows `available` and `perDay` of this month, with the query of the page
(`plan-query.ts`). Spending alone is no plan: without income, bills, goals and planned items it says that there is
none yet.

## Testing and gates

### Test modes

- **Quick** runs `pnpm test:quick` against files Vitest finds affected since the common ancestor with
  the local `origin/main`, including staged, unstaged and untracked changes. Without that reference it
  uses `HEAD`. On a clean checkout at the base it checks money, import detection and sync histories.
  A change with no related tests can select zero. Changes to the package or Vite config can select
  every file. Use `pnpm test:quick goals` to select matching files directly. Browser tests stay separate.
- Quick samples the first, middle and last seeds of each sync, recurring and import ledger series.
  It keeps every opening of the transaction bin walks and uses smaller bulk and undo datasets.
  CSV detection checks a sample plus every file where the balance proves the sign, so the rate of
  unnecessary questions is measured on the same cases. Quick skips the 50,000-row import limit,
  the SQLite parameter limit for rules and the complete ledger snapshot. Pass a filename to
  `pnpm test` to run it at full size.
- **Full** runs `pnpm test:full` for all Vitest tests followed by `pnpm e2e` at both widths. The first
  failure stops the sequence. CI runs the same suites in separate jobs. The ordinary `pnpm test`
  and CI commands never opt into sampling.
- **Stress** runs `pnpm test:stress` with one Vitest worker. The file list in `scripts/tests.sh`
  covers import limits, repeated edits, sync histories, bulk operations, rule evaluation and ledger
  queries with all their original cases. The overlapping reads test uses two accounts with 1,000 rows
  each and 25 rounds of four requests. It targets a private in-memory app. Regular runs check one
  round with 25 rows per account. Neither mode generates unrelated CPU load.

### Verification gates

The six gates:

```
pnpm typecheck    # tsc --noEmit
pnpm lint         # biome check
pnpm db:check     # the committed migrations match the schema
pnpm test         # vitest run (unit + API)
pnpm build        # standalone production build, already included in pnpm e2e
pnpm e2e          # build once, then run Playwright with seeded scratch databases
```

- **A new worktree has no `node_modules`**, and neither has one that was made again. Run
  `pnpm install --frozen-lockfile` before anything else.
- **Call every tool with `pnpm <script>` or `pnpm exec <tool>`, never with `npx` or `pnpm dlx`.** `pnpm exec`
  stops when a tool is not installed. The other two download and run whatever package has that name: `biome` on
  npm is not our linter, which is `@biomejs/biome`.
- **Before a push** run typecheck and lint. Add `db:check` for schema or migration changes. Run only
  affected tests once, selecting files explicitly. For example, use `pnpm test:quick goals` and
  `pnpm e2e goals.spec --project=desktop`. Choose the relevant device. Playwright builds `dist/` itself.
- **After merging `main` into a branch**: typecheck and the touched tests. A merge without conflicts may still not
  compile, for example when one side moved a file that the other imports.
- **After merging** use the CI result for the merged commit on `main` as full verification.
  Only tag a green commit as `stable-YYYY-MM-DD-N`. Investigate failures with focused local
  tests and `git diff <last stable tag>..main`. [Agent review rules](../CLAUDE.md) apply throughout the run.
- **CI** runs all six on a PR and on `main`, in jobs beside each other (`.github/workflows/ci.yml`). The job `gates`
  passes when all of them did, and a PR is merged only then. Its machines can be five times slower
  than a fast desktop: a test that needs long there sets its own limit in its file.
- On macOS, use the package scripts above. `scripts/check.sh` queues them and `pnpm routes` across all
  checkouts under the same user. One job per checkout protects generated files and build outputs.
  Up to two checkouts run at once. Locks in the user's temporary directory release on exit.
  Direct tool invocations bypass this queue. A nested step must call its underlying tool directly.
- Each admitted job samples CPU usage over one second and checks macOS memory pressure. It waits
  15 seconds between retries until at least 40% of CPU is idle and pressure is normal. Once started,
  the job runs at background priority with two Go and Rayon threads per pool. New load does not suspend it.
  Cancel a queued check with Ctrl-C.
- Local defaults are 2 Vitest workers and 1 Playwright worker, including on a Mac with `CI` set.
  `OPENFIN_TEST_WORKERS` and `OPENFIN_E2E_WORKERS` override them. The Linux CI runners keep their defaults.
  Each Playwright worker has its own server, database and browser, about 0.7 GB together.
- Pure domain logic (money, recurrence, matching, plan math, report aggregation) gets unit tests
  with worked examples.
- API routes are tested in-process with `app.request()` against an in-memory database that runs
  the real migrations once per test file and gives each caller an independent copy. Use
  `const { app, db } = testApp()` from `src/server/lib/testing.ts`, which also
  has `createTestDb()` and helpers that add accounts, categories, payees, tags and transactions, and
  `requester(app, '/api/tags')` for sending JSON.
- Each feature adds one Playwright spec covering its acceptance checks with seeded data.
- Specs import `test` and `expect` from `e2e/test.ts`, never from `@playwright/test`. It gives each
  Playwright worker its own server on a free port and its own copy of the seeded database, so
  specs may change data while others run. Never use a fixed port or a shared file.
- Specs in the same worker still share that copy, one after another. A spec creates the records it
  changes, under names no other spec uses, and does not assert totals that another spec could
  move. Seed code closes the database, because only the main file is copied.
- A spec that changes seeded records, app-wide settings or the whole database (restore, reset) uses
  the `freshApp` fixture instead: its own server and database for that one test, opened with
  `page.goto(freshApp.url)`. It costs a server start, so use it only for those cases.
- For cases that apply to just one project, import `desktopOnly` or `phoneOnly` from `e2e/test.ts`
  and pass it as the second argument to `test`. The other project filters it out before starting fixtures.
- One e2e run per checkout: a second one at the same time would delete the first one's databases.
- `e2e/crawl.spec.ts` opens every page of the router at both widths, and fails on an error, a failed request,
  a missing record or heading, and sideways scroll. A new page is in it without being listed. One with a
  parameter needs a line in `e2e/pages.ts` that says which record of the demo data to open.
- `settle(page)` in `e2e/pages.ts` waits until a page is done: its requests are answered, what they brought is
  drawn, and nothing moves. `quiet(page)` in `e2e/quiet.ts` is the part about the requests, for a page that is
  open already. It also waits for each `setTimeout` that runs out within half a second, but not for longer ones,
  for `setInterval`, for a chain of animation frames, or for the timers of a page after `clock.install`: a test
  about what those do waits for its result. Do not wait for `networkidle`: it takes half a second for each page,
  and does nothing on a page that was idle before.
- `page.goto('/path')` opens the built app. Routes that exist only in development are opened
  through the `devUrl` fixture.
- Unit, API and e2e tests all run in the time zone `America/Toronto` (`vite.config.ts` and
  `playwright.config.ts`), so that a date that shifts by a time zone fails on every machine. In UTC,
  as in CI, it would not show.
- Tests pass on any date. The seeded records end today, so what a month has, how many there are and
  how many are pending all change from day to day. Compare with what the database has, or with records
  the test adds, and find a row by a filter instead of its place in the whole register. If a change is
  about dates, run its own tests once on another date, such as the last day of a year or 29 February:
  `OPENFIN_TEST_DATE=2028-02-29 pnpm test goals`, or `pnpm e2e goals.spec`. It moves the clock of Node
  and the browser to noon of that day.
- A test in `src/web` waits up to 15 s for what it looks for (`src/web/test-setup.ts`) and any Vitest
  test may take 30 s, as a machine that runs several checkouts can be very slow. Do not set shorter
  times in a test, except to show that something does not appear, and do not assert that work takes less
  than 30 s.
- Test data is synthetic. Real financial data never enters the repository.

## Schema changes

The foundation PR creates the complete schema. A later feature that needs a schema change adds
its own migration after rebasing on current `main`: edit `src/db/schema/<feature>.ts`, run
`pnpm db:generate --name <what-changes>`, read the SQL, and commit the whole `drizzle/` change. Never
edit a merged migration. If two open PRs both generate, the second one to merge regenerates its
migration on top of the first. Opening a database applies its migrations, in tests as well.
