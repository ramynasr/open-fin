# Open Fin

Open Fin is an original personal finance app that you run on your own computer, for one user. It is
local-first: there is no account to make and no cloud service behind it. Your records stay in one SQLite
file on your machine.

Status: early development. Nothing has been released, and the format of the database can still change.
[`docs/plans/roadmap.md`](docs/plans/roadmap.md) says what is built, what is in review and what is next.

## What it does

On `main` today:

- **Transactions**: one register across all accounts with filters, search by field, bulk edits, splits,
  transfers, saved filters, CSV export, and attached receipts (PDF and images).
- **Categories, tags and payees**: your own tree, with merge, hide and clean-up tools.
- **Automatic rules**: rename payees and assign categories and tags as transactions arrive.
- **Spending and reports**: spending, income and net income by category, payee, tag or account; over
  time; compared with other periods; saved reports; drill-down to the transactions.
- **Trackers**: watch chosen categories, payees or tags against a monthly target.
- **Recurring bills and income**, and the balance they lead to.
- **Savings goals**: set a part of an account aside, and see what is left to spend.
- **A monthly plan**: expected income, less bills, savings goals and what you plan per category, and what is
  left to spend this month and per day. What came in and went out opens the transactions behind it.
- **Expected refunds**: what you wait for, in the calendar until you link the transaction it came with.
- **Net worth** of cash and debt accounts.
- **Import** of CSV, OFX and QFX files, with a preview, a check for duplicates and undo.
- **Bank connections** through a provider you sign up for, which works with the SimpleFIN protocol. You check the
  first rows of each account, and from then on a daily sync adds what is new.
- **Overview and notices**: cards you can arrange, and news such as a large expense or a low balance.
- **Backups** that can be restored from inside the app, an export of everything, and a switch that hides amounts.

Still to come in v1: profiles for more Canadian banks.

Not in v1: investments, valued assets such as property and vehicles, and tax reports.

## Where your data is

Your records are in one SQLite file, `./data/openfin.db` unless `OPENFIN_DB` says otherwise. While the app runs
there are two side files next to it, `-wal` and `-shm`, which belong to it. Files that you attach to transactions
are in the folder `openfin.db.files` beside it.

- **Nothing is encrypted.** Whoever can read these files can read all your records.
- **Only your own user account can read them.** The app sees to that each time it starts (mode 600), and warns in
  its log when it cannot, as on some external disks.
- **A connected bank** adds the access secret from your provider, as plain text. Whoever reads the file can then
  also read the bank data that the provider gives.
- **Backups** hold all of that too, so give them the same care. Settings → Data downloads one while the app runs,
  and restores it. [`docs/data-export.md`](docs/data-export.md) has the details. A copy of the database
  file alone lacks what you attached, is only good when the app is stopped, and can have wider access than the
  original.
- **Deleting a connection** removes its secret from the file, but not from backups made before, nor from records
  that a restore replaced, which stay beside the file. If the app is killed at that moment, the secret can stay in
  the file until the next start. To end the access for good, remove it at your provider too.
- **No login.** The app answers only on this machine by default. Keep it that way.

## Run it

Requires Node 26 and pnpm 10.

1. Install what it needs: `pnpm install`
2. Optional, to look around with invented records: `pnpm seed`. It builds a demo database and leaves one that
   is there already alone. `pnpm seed --force` **replaces your database**, so stop the app and make a copy first.
3. Build and start it: `pnpm build && pnpm start`, then open http://localhost:8787.

To work on the code, use `pnpm dev` in place of step 3. The web app is then on http://localhost:5173 and the API
on http://localhost:8788. Both ways use the same database file unless you set `OPENFIN_DB`.

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `5173` | Web port in development |
| `API_PORT` | `8788` in development, `8787` in production | API port; in production it serves the web app too |
| `OPENFIN_HOST` | `127.0.0.1` | Address to listen on. There is no login yet, so keep the default |
| `OPENFIN_ALLOWED_HOSTS` | | Extra host names to answer to, separated by commas |
| `OPENFIN_DB` | `./data/openfin.db` | Database file |
| `OPENFIN_DEMO_BANKS` | | `1` offers made-up banks in place of real ones. Development always does |

## Develop

Read [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) first. Before the first `pnpm e2e`, run
`pnpm exec playwright install chromium` once.

| Check | What it does |
|---|---|
| `pnpm typecheck` | TypeScript, after writing the route tree |
| `pnpm lint` | Biome; `pnpm format` repairs what it can |
| `pnpm db:check` | The committed migrations match the schema |
| `pnpm test` | Unit and API tests; `pnpm test goals` runs only the files with that in their name |
| `pnpm build` | The web app for production |
| `pnpm e2e` | Browser tests against the built app, so build first; `pnpm e2e goals.spec` runs one file |

All six together are the full gates:

```
pnpm typecheck && pnpm lint && pnpm db:check && pnpm test && pnpm build && pnpm e2e
```

**Stable versions.** The full gates run on `main` after every few merges, not for each one, so the latest commit
can be broken for a while. A commit that passed all six gets a tag `stable-<date>-<n>`. To use the last one:

```
git fetch --tags && git switch --detach "$(git tag --list 'stable-*' --sort=-creatordate | head -n 1)"
```

The first tags are `stable-2026-12-25-1` and `stable-2026-12-25-2`.

## Licence

Copyright (C) 2026 the Open Fin contributors.

Open Fin is free software under the GNU Affero General Public License, version 3 or, at your option, any later
version (`AGPL-3.0-or-later`). It comes without any warranty. The full text is in [`LICENSE`](LICENSE).
