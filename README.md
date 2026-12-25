# Open Fin

A self-hosted, single-user personal finance app. Your data stays in one SQLite file on your own
machine.

Status: early development. See [`docs/plans/roadmap.md`](docs/plans/roadmap.md) for what is
built and what is next.

## What it does (v1 scope)

- **Transactions**: one register across all accounts with filters, search, bulk edits, splits
  and transfers.
- **Categories, tags and payees**: your own tree, with merge, hide and clean-up tools.
- **Automatic rules**: rename payees and assign categories and tags as transactions arrive.
- **Spending and reports**: spending, income and net income by category, payee, tag or account;
  over time; compared with earlier periods; saved reports; drill-down to the transactions.
- **Trackers**: watch chosen categories, payees or tags against a monthly target.
- **Import and bank connections**: CSV and OFX/QFX files with profiles for Canadian banks, a
  watched import folder, and optional live sync through a provider you sign up for.
- **Planning**: recurring bills and income, balance projection, a monthly plan and savings
  goals.

Not in v1: investments, valued assets such as property and vehicles, and tax reports.

## Run it

Requires Node 26 and pnpm 10.

```
pnpm install
pnpm seed      # optional: build a demo database with synthetic data; --force replaces one
pnpm dev       # web on http://localhost:5173, API on http://localhost:8788
```

Production: `pnpm build && pnpm start`, then open http://localhost:8787.

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `5173` | Web port in development |
| `API_PORT` | `8788` in development, `8787` in production | API port; in production it serves the web app too |
| `OPENFIN_HOST` | `127.0.0.1` | Address to listen on. There is no login yet, so keep the default |
| `OPENFIN_ALLOWED_HOSTS` | | Extra host names to answer to, separated by commas |
| `OPENFIN_DB` | `./data/openfin.db` | Database file |
| `OPENFIN_DEMO_BANKS` | | `1` offers made-up banks in place of real ones. Development always does |

### Keep the database file private

Everything is in the database file, unencrypted. If you connect a bank, that includes the access
secret from your provider as plain text: anyone who can read the file, or a backup of it, can read the
bank data that the provider gives. Open Fin lets only your own user account read the file. Give your
backups the same care. Deleting a connection removes its secret from the file, but not from backups
made before. If Open Fin is killed at that moment, the secret can stay in the file until the next start.
To end the access for good, remove it at your provider too.

## Develop

Read [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) first. Run `pnpm exec playwright install chromium`
once before the first `pnpm e2e`. Every change must pass:

```
pnpm typecheck && pnpm lint && pnpm db:check && pnpm test && pnpm build && pnpm e2e
```

## Licence

AGPL-3.0-or-later. See [`LICENSE`](LICENSE).
