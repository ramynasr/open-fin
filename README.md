# Open Fin

Open Fin is an original personal finance app that you run on your own computer, for one user. It is
local-first: there is no account to make and no cloud service behind it. Your records stay in one SQLite
file on your machine.

Status: early development. Nothing has been released, and the format of the database can still change.
[`docs/plans/roadmap.md`](docs/plans/roadmap.md) says what is built and what is left open.

## What it does

On `main` today:

- **Transactions**: one register across all accounts with filters, search by field, bulk edits, splits,
  transfers, saved filters, CSV export, and attached receipts (PDF and images). What you delete waits in a bin.
- **Categories, tags and payees**: your own tree, with merge, hide and clean-up tools.
- **Automatic rules**: rename payees and assign categories and tags as transactions arrive. There are ready-made
  ones for texts that many Canadian banks write.
- **Spending and reports**: spending, income and net income by category, payee, tag or account; over
  time; compared with other periods; saved reports; drill-down to the transactions.
- **Trackers**: watch chosen categories, payees or tags against a monthly target.
- **Recurring bills and income**, and the balance they lead to.
- **Savings goals**: set a part of an account aside, and see what is left to spend.
- **A monthly plan**: expected income, less bills, savings goals and what you plan per category, and what is
  left to spend this month and per day. What came in and went out opens the transactions behind it.
- **Expected refunds**: what you wait for, in the calendar until you link the transaction it came with.
- **Net worth** of cash and debt accounts.
- **Import** of CSV, OFX and QFX files, with a preview, a check for duplicates and undo. The files of 15 banks in
  Canada are recognised. None of that was checked with a real file yet, so the first import for each account asks
  whether the rows are right. New files can also be read from a folder you choose. The app's own CSV export can be
  imported too, with its splits and transfers ([`docs/transaction-export.md`](docs/transaction-export.md)).
- **Bank connections** through a provider you sign up for, which works with the SimpleFIN protocol. You check the
  first rows of each account and say how your bank writes money out, and from then on a daily sync adds what is new.
  A pending transaction that the bank drops is removed, or you are asked when you have worked on it. None of this was
  tried with a real bank yet. A bank that writes some purchases above zero and others below it cannot be read, and
  pending purchases can come twice, or rarely get lost, when you move to another provider.
  [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) lists what is not done yet.
- **Overview and notices**: cards you can arrange, and news such as a large expense, a low balance now or
  ahead, or a statement that waits for you.
- **Backups** that can be restored from inside the app, an export of everything, and a switch that hides amounts.

Not in v1: investments, valued assets such as property and vehicles, and tax reports.

## Where your data is

Your records are in one SQLite file, `./data/openfin.db` unless `OPENFIN_DB` says otherwise. While the app runs
there are two side files next to it, `-wal` and `-shm`, which belong to it. Files that you attach to transactions
are in the folder `openfin.db.files` beside it.

- **Nothing is encrypted.** Whoever can read these files can read all your records.
- **Only your own user account can read them.** The app sees to that each time it starts, also for the files
  you attached (mode 600), and warns in its log when it cannot, as on some external disks.
- **A connected bank** adds the access secret from your provider, as plain text. Whoever reads the file can then
  also read the bank data that the provider gives.
- **Backups** hold all of that too, so give them the same care. Settings → Data downloads one while the app runs,
  and restores it. [`docs/data-export.md`](docs/data-export.md) has the details. A copy of the database
  file alone lacks what you attached, is only good when the app is stopped, and can have wider access than the
  original.
- **Deleting a connection** removes its secret from the file, but not from backups made before, nor from records
  that a restore replaced, which stay beside the file. If the app is killed at that moment, the secret can stay in
  the file until the next start. To end the access for good, remove it at your provider too.
- **No password by default.** The app then answers only on this machine. Set one before you let other devices reach
  it: see [Password](#password).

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
| `OPENFIN_HOST` | `127.0.0.1` | Address to listen on. Set a [password](#password) before you change it |
| `OPENFIN_ALLOWED_HOSTS` | | Extra host names to answer to, separated by commas |
| `OPENFIN_DB` | `./data/openfin.db` | Database file |
| `OPENFIN_DEMO_BANKS` | | `1` offers made-up banks in place of real ones. Development always does |

## Password

Open Fin asks for a password once you set one, under Settings → Password. Without it, whoever can reach the app can
see and change everything.

To use the app from other devices on your network:

1. Set the password while the app still answers only on this machine.
2. Choose how they reach it. **HTTPS is the safe way:** put a proxy that has a certificate on this machine, let it pass
   on the `Host` header and set `X-Forwarded-Proto` to `https`, and add the name you open to
   `OPENFIN_ALLOWED_HOSTS`. `OPENFIN_HOST` stays as it is. The other way is to set `OPENFIN_HOST` to this
   machine's address on the network. That is plain HTTP, so others on the network can read the password and your
   records on their way.
3. Restart the app, and sign in on each device. It stays signed in for 90 days at most, or until you
   sign out there, change the password, or leave it unused for 30 days.

After five wrong passwords a device has to wait, first 30 seconds and in the end 15 minutes each time. Browsers that
are signed in go on working.

Behind a proxy all devices share one count. So someone who can reach the app and guesses without a pause can keep you
from signing in for as long as they go on. If that happens, keep them from reaching the proxy.

**If you forget it,** run this in the folder of the app, on the machine that it runs on. The app can stay on. Set
`OPENFIN_DB` as you do for the app itself:

```
pnpm reset-password
```

It takes the password away and signs everyone out. Set a new one at once, as the app is open to everyone until then.

**If the app says that the file with the password cannot be read,** it is damaged, or the app may not read it. Nobody
gets in until that is put right. Your records are not in this file, so run the same command, and set a password again.

The password is not kept anywhere. A hash of it is in `openfin.db.access.json` beside the database, and not in
backups: a restore keeps the password that is set now. It does not encrypt your records.

## Install on your phone

Open Fin can sit on the home screen of your phone and open like an app, with its own icon and without the bars of the
browser. Open the menu and tap **Install Open Fin**, or go to Settings → Install. That page says what to do on the
device you are on:

- **Android, in Chrome:** tap the button **Install Open Fin** and say yes when Chrome asks. The button is there after
  about half a minute of use. Until then there is also Install in the menu of Chrome.
- **iPhone or iPad, in Safari:** tap the menu button beside the address, then Share, then **Add to Home Screen**. Leave
  **Open as Web App** on and tap **Add**. This is how iOS 27 has it.
- **A computer, in Chrome or Edge:** the same button as on Android.
- **Another browser:** it may have Install or Add to Home screen in its own menu. Safari on a Mac has File, then Add to
  Dock.

It needs an address that starts with `https`: see [Password](#password) for how to reach the app from other devices. The
only other address that will do is `localhost` or `127.0.0.1`, on the machine itself. You may have to sign in once more
in the installed app.

The installed app is the same web app in a window of its own. It keeps no records on the phone, so it does not work when
it cannot reach the machine that Open Fin runs on.

## Develop

Read [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) first. Before the first `pnpm e2e`, run
`pnpm exec playwright install chromium` once.

| Check | What it does |
|---|---|
| `pnpm typecheck` | TypeScript, after writing the route tree |
| `pnpm lint` | Biome; `pnpm format` repairs what it can |
| `pnpm db:check` | The committed migrations match the schema |
| `pnpm test:quick` | Vitest tests affected by changes on this branch, with smaller generated samples. Pass a filename or feature such as `pnpm test:quick goals` to select tests yourself. |
| `pnpm test:full` | All Vitest tests, then the production build and both Playwright projects |
| `pnpm test:stress` | One worker running large datasets, complete generated histories and a bounded in-memory API load test |
| `pnpm test` | All Vitest tests at full size. `pnpm test goals` selects matching files. |
| `pnpm build` | The web app for production |
| `pnpm e2e` | Builds the app and runs browser tests. `pnpm e2e goals.spec` runs one file |

On macOS up to two checks run at background priority per user, one per checkout.
They wait for at least 40% idle CPU and normal memory pressure before starting. The defaults are
two Vitest workers and one Playwright worker. See [Testing and gates](docs/ARCHITECTURE.md#testing-and-gates).

During development, run typecheck, lint and the tests for the changed area. Include
`pnpm db:check` for schema or migration changes. GitHub Actions runs the full suite on PRs
and pushes to `main`. To reproduce all six checks locally with one build, run

```
pnpm typecheck && pnpm lint && pnpm db:check && pnpm test:full
```

**Stable versions.** Tags named `stable-<date>-<n>` mark commits that passed all six checks on
`main`. To use the last one, run

```
git fetch --tags && git switch --detach "$(git tag --list 'stable-*' --sort=-creatordate | head -n 1)"
```

The first tags are `stable-2026-12-25-1` and `stable-2026-12-25-2`.

## Licence

Copyright (C) 2026 the Open Fin contributors.

Open Fin is free software under the GNU Affero General Public License, version 3 or, at your option, any later
version (`AGPL-3.0-or-later`). It comes without any warranty. The full text is in [`LICENSE`](LICENSE).
