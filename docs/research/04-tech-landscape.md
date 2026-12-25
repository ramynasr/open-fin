# 04 — Technical landscape and architecture inputs

Research date: 2026-12-24. Scope: bank data ingestion, file formats, how other OSS finance apps model the domain, security prices, stack choice, license.

How to read this file:

- Version numbers come from the npm registry (`registry.npmjs.org`) queried on 2026-12-24, unless noted.
- "Verified live" means I ran the request myself on 2026-12-24 (public demo data or public tickers only).
- "(unverified)" marks claims I could not confirm against a primary source today. Treat them as leads, not facts.
- Local machine facts: Node v26.13.1 (LTS "Lithium"), pnpm 10.32.1, bun 1.5.0, bundled SQLite 3.54.1.

Contents: 1 Ingestion · 2 File formats and import UX · 3 Domain models in other apps · 4 Security prices · 5 Stack · 6 License · 7 Decision summary · 8 Open questions

---

## 1. Bank data ingestion (US, self-hosted, single user)

### 1.1 Comparison

| Option | Cost for one person | Setup burden | Data | Fit |
|---|---|---|---|---|
| File import (CSV, OFX/QFX, QIF) | Free | None | Whatever the bank exports | Always on. The baseline. |
| SimpleFIN Bridge | $1.50/month or $15/year | Paste one token | Balances, transactions, holdings (observed) | Recommended optional sync |
| Plaid | Free Trial: 10 Production Items (new US/CA teams) | Developer account, Link widget, per-institution OAuth access | Transactions, Investments, Liabilities | Optional later adapter |
| Teller | Free developer tier: 100 live connections | Developer account, mTLS client certificate, Connect widget | Accounts, balances, transactions | Optional later adapter |
| GoCardless Bank Account Data (ex-Nordigen) | n/a | Closed to new accounts | EU/UK banks only | Not applicable |

Sources: SimpleFIN pricing <https://beta-bridge.simplefin.org/>; Plaid billing <https://plaid.com/docs/account/billing/>; Teller pricing <https://teller.io/>; GoCardless status as stated by Actual <https://actualbudget.org/docs/advanced/bank-sync/> ("not accepting new accounts") and Firefly III docs (registration closed, per search summary of <https://docs.firefly-iii.org/how-to/data-importer/import/gocardless/>).

### 1.2 SimpleFIN Bridge — enough detail to write a client

Primary sources: protocol spec <https://www.simplefin.org/protocol.html> (source: <https://github.com/simplefin/simplefin.github.com/blob/master/protocol.md>), Bridge developer guide <https://beta-bridge.simplefin.org/info/developers>, and a live call against the public demo token published in that guide.

**Commercial terms**

- $1.50 + tax per month or $15.00 + tax per year. Up to 25 institutions and 25 apps per subscription. (<https://beta-bridge.simplefin.org/>)
- The user pays SimpleFIN directly. SimplyOpen needs no developer account, no app registration, and holds no API key of its own.
- Upstream aggregator is MX, per Actual's docs (<https://actualbudget.org/docs/advanced/bank-sync/simplefin>). Coverage is North American banks.
- `bridge.simplefin.org` currently redirects (302) to `beta-bridge.simplefin.org`. Do not hard-code the host; always use the host inside the Access URL.

**Token and claim flow**

1. User signs up at the Bridge, links banks, then creates an app connection and copies a **Setup Token** (`https://bridge.simplefin.org/simplefin/create`).
2. The Setup Token is a Base64-encoded URL. Decode it to get the **claim URL** (shape: `https://<host>/simplefin/claim/<token>`).
3. `POST` to the claim URL with an empty body (`Content-Length: 0`). Response body (200) is the **Access URL**: `https://<user>:<password>@<host>/simplefin`.
4. A Setup Token works once. A second claim returns 403 ("does not exist or has already been used").
5. Store the Access URL as a secret. It is the long-lived credential. Losing it means the user must generate a new Setup Token.

Verified live: claiming the demo token returned HTTP 200 and an Access URL of exactly that shape.

**Endpoints** (all relative to the Access URL, HTTP Basic auth from the URL's userinfo)

| Method and path | Purpose | Notes |
|---|---|---|
| `GET /info` | Protocol versions | Returns `{"versions":[...]}`. Live demo returned `["1.0"]` although the spec example shows `["1","2"]`. Do not gate on this. |
| `GET /accounts` | Accounts, balances, transactions | See parameters below. |
| `POST /claim/:token` | Exchange Setup Token | 200 or 403. |
| `GET /create` | User-facing page to make a token | Browser page, not an API. |

`GET /accounts` query parameters (spec):

| Parameter | Meaning |
|---|---|
| `start-date` | Unix epoch seconds. Include transactions on or after this time. |
| `end-date` | Unix epoch seconds. Include transactions before (not on) this time. |
| `pending=1` | Include pending transactions. Excluded by default. |
| `account=<id>` | Restrict to an account. Repeatable. |
| `balances-only=1` | Omit transactions. |
| `version=2` | Request the v2 shape (`errlist`, `connections`, `conn_id`). The Bridge guide's examples use it. |

Status codes for `/accounts`: 200 OK; 402 payment required (subscription lapsed); 403 authentication failed (access revoked — ask the user for a new Setup Token).

**Limits** (Bridge developer guide)

- Expect **24 requests or fewer per day**. Quota replenishes through the day. Some leeway during first setup.
- `GET /accounts` and `GET /accounts?account=...` have separate quotas.
- At most **90 days** between `start-date` and `end-date` per request. Available history varies by institution.
- Going over produces warnings in the error list first; continuing gets the Access Token disabled.
- The Bridge refreshes each account roughly once every 24 hours (Actual docs), so polling more than a few times a day gains nothing.

**JSON shapes** (v2; spec plus live demo response)

Account Set (top level):

| Field | Type | Notes |
|---|---|---|
| `errlist` | Error[] | Required. Must be shown to the user (guide's instruction). |
| `errors` | string[] | Deprecated v1 field. Absent in the live v2 response. |
| `connections` | Connection[] | Required. |
| `accounts` | Account[] | Required. |

Error: `code` (string), `msg` (string), optional `conn_id`, optional `account_id`. Documented codes: `gen.auth`, `con.auth`, `act.failed`, `act.missingdata`.

Connection: `conn_id`, `name`, `org_id`, `sfin_url` (required); `org_url` (optional). The live response also carries `org_name`, which the spec table omits.

Account:

| Field | Type | Notes |
|---|---|---|
| `id` | string | Unique within the connection, not globally. |
| `name` | string | |
| `conn_id` | string | Links to Connection. |
| `currency` | string | ISO 4217 code, or a URL for custom currencies. |
| `balance` | numeric string | e.g. `"113985.51"`. |
| `available-balance` | numeric string | Optional. |
| `balance-date` | integer | Unix epoch seconds. |
| `transactions` | Transaction[] | Optional. |
| `holdings` | Holding[] | **Not in the spec.** Present in the live response (empty array for non-investment accounts). |
| `extra` | object | Optional, free-form. |

There is **no account type field**. The user must pick the type (checking, credit card, brokerage…) when linking a SimpleFIN account to a SimplyOpen account.

Transaction:

| Field | Type | Notes |
|---|---|---|
| `id` | string | Unique **within the account only**. The demo returns the same id in two accounts. |
| `posted` | integer | Unix epoch seconds. May be `0` while pending. |
| `amount` | numeric string | Signed. Negative = money leaving the account (`"-30.00"`). |
| `description` | string | |
| `transacted_at` | integer | Optional. |
| `pending` | boolean | Optional, default false. |
| `extra` | object | Optional. |
| `payee`, `memo`, `mcc` | string | **Not in the spec.** Observed live (`"payee":"John's Fishin Shack"`, `"memo":"JOHNS FISHIN SHACK BAIT"`, `"mcc":"5812"`). Treat as optional. |

Holding (observed live, undocumented; treat every field as optional):

```json
{"id":"25bc4910-…","created":345427200,"cost_basis":"55.00","currency":"USD",
 "description":"Shares of Apple","market_value":"105884.8","purchase_price":"0.10",
 "shares":"550.0","symbol":"AAPL"}
```

Sure's SimpleFIN holdings processor reads many alternative key names (`shares`/`quantity`/`qty`/`units`, `market_value`/`current_value`, `cost_basis`/`basis`/`total_cost`, `purchase_price`/`price`/`unit_price`/`average_cost`) and keeps an allowlist of institutions that report cost basis as a total instead of per share. That is evidence the field set is inconsistent across institutions. Source: <https://raw.githubusercontent.com/we-promise/sure/main/app/models/simplefin_account/investments/holdings_processor.rb>.

**Client implementation notes**

1. Parse the Access URL with `new URL()`. Move `username`/`password` into an `Authorization: Basic …` header and strip them from the URL. Node's `fetch` throws on URLs that embed credentials (verified locally: "Request cannot be constructed from a URL that includes credentials").
2. Parse `amount`, `balance`, `market_value` as decimal strings straight into integer minor units. Never go through a float.
3. Key transactions by `(simplyopen_account_id, id)`, never by `id` alone.
4. Sync window: `start-date` = last successful sync minus an overlap (7–10 days), capped at 90 days; always pass `pending=1` and `version=2`. First sync: 90 days.
5. Schedule: 3–4 automatic syncs per day plus a manual button with a client-side cooldown. That stays far below 24 requests.
6. Persist the raw JSON per account per sync. Sure does this (`raw_payload`, `raw_transactions_payload`, `raw_holdings_payload`), and it makes parser fixes replayable.
7. Pending rows can change id or amount when they post. Match pending to posted by fuzzy rules (section 2.5), then replace.
8. Balance sign for liabilities differs by institution. Sure stores a per-account `balance_sign_override`. Offer an "invert balance" toggle per linked account.
9. Surface every `errlist` entry in the UI, attached to its connection or account.
10. Encrypt the Access URL at rest (key from an env var or the macOS Keychain). Never log it.
11. Actual maps SimpleFIN's payee into the payee field and the bank description into notes (<https://actualbudget.org/docs/advanced/bank-sync/simplefin>). Keep both: `payee` → payee, `description`/`memo` → original description.

### 1.3 Plaid

- **Trial plan**: free, capped at 10 Production Items, for new US/Canada teams created on or after 2026-04-15. Removing an Item does not free a slot. Includes Transactions, Investments, Liabilities, Balance, Auth, Identity, Assets, Statements. (<https://plaid.com/docs/account/billing/>)
- **Pay-as-you-go**: no minimum. Transactions is a monthly subscription per Item while a valid access token exists; fees are not prorated and apply even when the Item is in an error state. Prices are shown only inside the Production request flow.
- Plaid describes Trial as suited to "a hobby project". The page lists no personal-use prohibition.
- After upgrading you may need to request access to specific OAuth institutions (the page names Fidelity). Whether large OAuth banks work on Trial is (unverified).
- Engineering cost: the Link widget in the browser, a `client_id`/`secret` held by the server, `/transactions/sync` cursors, webhooks or polling.
- Verdict: workable for one person (10 Items covers most households), but every user of an open-source app needs their own Plaid developer account. Second-tier adapter.

### 1.4 Teller

- Developer tier is free with 100 live connections. Production list prices: Transactions $0.30 per enrollment per month, Balance $0.10 per call. (<https://teller.io/>)
- Auth: mTLS client certificate issued by Teller, plus the access token as the Basic-auth username with an empty password. Sandbox needs no certificate. (<https://teller.io/docs/api/authentication>)
- Access tokens are created when the user completes Teller Connect (a browser widget).
- Free tier has undisclosed rate limits (<https://teller.io/docs/api>).
- Investment holdings support: (unverified); the site only describes bank accounts. US-only coverage: (unverified).
- Verdict: clean API, but certificate handling and a developer account per user. Second-tier adapter.

### 1.5 GoCardless Bank Account Data (Nordigen)

Closed to new accounts and focused on EU/UK banks. Not useful for a US user. Skip.

### 1.6 Recommendation

1. **File import is always available** and is the first ingestion feature built: OFX/QFX first (stable ids), then CSV with saved mappings, then QIF.
2. **SimpleFIN is the one optional live sync** in v1. One pasted token, no developer account, $15/year, and it returns holdings.
3. Define a small `SyncProvider` interface now (`listAccounts`, `fetch(accountIds, since)` returning normalized accounts, transactions, holdings, errors) so Plaid or Teller can be added later without touching the import pipeline.
4. All sources (file or sync) feed **one** normalization → rules → dedupe → preview/commit pipeline.

---

## 2. File formats and import UX

### 2.1 OFX and QFX

Specification: OFX Banking 2.3 from the FDX OFX Work Group, <https://financialdataexchange.org/about-fdx/ofx-work-group/> (2.2 PDF: <https://financialdataexchange.org/wp-content/uploads/2025/12/OFX-2.2.pdf>). I did not open the PDFs today; the element lists below are from working knowledge of OFX 1.02–2.2 and are standard, but check edge cases against the spec.

**Two encodings**

- OFX 1.x: colon-separated header lines (`OFXHEADER:100`, `DATA:OFXSGML`, `VERSION:102`, `ENCODING:USASCII`, `CHARSET:1252`), blank line, then SGML where leaf elements usually have **no closing tag**. Most US bank downloads are still this.
- OFX 2.x: XML with a `<?OFX … ?>` processing instruction. Well-formed.
- QFX is OFX plus Intuit tags (`INTU.BID`, `INTU.USERID`) inside the sign-on block. Ignore the extras.
- Text is frequently Windows-1252. Decode with `new TextDecoder('windows-1252')` when the header says `CHARSET:1252`.

**Structure and the fields SimplyOpen needs**

| Area | Path | Fields |
|---|---|---|
| Bank statement | `BANKMSGSRSV1 > STMTTRNRS > STMTRS` | `CURDEF`; `BANKACCTFROM` (`BANKID`, `ACCTID`, `ACCTTYPE`); `BANKTRANLIST` (`DTSTART`, `DTEND`, `STMTTRN*`); `LEDGERBAL` (`BALAMT`, `DTASOF`); `AVAILBAL` |
| Credit card | `CREDITCARDMSGSRSV1 > CCSTMTTRNRS > CCSTMTRS` | Same, with `CCACCTFROM` (`ACCTID`) |
| Transaction | `STMTTRN` | `TRNTYPE`, `DTPOSTED`, `DTUSER`, `TRNAMT`, `FITID`, `CHECKNUM`, `REFNUM`, `NAME` (or `PAYEE`), `MEMO`, `SIC` |
| Investment statement | `INVSTMTMSGSRSV1 > INVSTMTTRNRS > INVSTMTRS` | `DTASOF`, `CURDEF`, `INVACCTFROM` (`BROKERID`, `ACCTID`) |
| Investment activity | `INVTRANLIST` | `BUYSTOCK`/`SELLSTOCK`/`BUYMF`/`SELLMF`/`INCOME`/`REINVEST`/`TRANSFER`/`INVBANKTRAN`, each with `INVTRAN` (`FITID`, `DTTRADE`, `DTSETTLE`, `MEMO`), `SECID`, `UNITS`, `UNITPRICE`, `COMMISSION`, `FEES`, `TOTAL` |
| Positions | `INVPOSLIST` | `POSSTOCK`/`POSMF`/`POSDEBT`/`POSOPT`/`POSOTHER`, each with `INVPOS` (`SECID`, `HELDINACCT`, `POSTYPE`, `UNITS`, `UNITPRICE`, `MKTVAL`, `DTPRICEASOF`) |
| Cash balances | `INVBAL` | `AVAILCASH`, `MARGINBALANCE`, `SHORTBALANCE` |
| Securities | `SECLISTMSGSRSV1 > SECLIST` | `STOCKINFO`/`MFINFO`/… with `SECINFO` (`SECID` = `UNIQUEID` + `UNIQUEIDTYPE` usually CUSIP, `SECNAME`, `TICKER`, `UNITPRICE`, `DTASOF`) |

**Parsing rules that matter**

- `FITID` is the institution's id for a transaction and is the dedupe key. It is unique per account at best, so key on `(account, FITID)`. Some banks regenerate FITIDs between downloads, so fuzzy matching must still run as a second line (section 2.5).
- `TRNAMT` is signed from the account holder's view: negative = debit. Same convention as SimpleFIN.
- Dates are `YYYYMMDD[HHMMSS[.XXX]][[offset:TZ]]`, for example `20261224120000.000[-5:EST]`. Use the date part as the posted date; do not shift it by timezone.
- Prefer `NAME` for payee and keep `MEMO` separately. Several banks put the useful text in `MEMO` and a generic string in `NAME`.
- `LEDGERBAL` gives a balance snapshot with a date. Store it as a balance anchor and offer reconciliation against it.
- Positions join to securities through `SECID.UNIQUEID` (CUSIP), not ticker. `TICKER` lives only in `SECLIST`.

**JS/TS parsers (npm, 2026-12-24)**

| Package | Version | Published | License | Weekly downloads | Notes |
|---|---|---|---|---|---|
| `ofx-js` | 1.1.2 | 2026-09-30 | MIT | ~89k | Zero dependencies, ships types. Converts the document to a generic object tree (`parse`, `parseSync` per README), so investment sections arrive untyped but present. <https://github.com/bradenmacdonald/ofx-js> |
| `ofx-data-extractor` | 1.6.0 | 2026-11-15 | MIT | ~11k | Zero dependencies, TypeScript. SGML and XML. Typed helpers for bank and credit-card lists, strict and lenient modes, `validate()`. Investment support not documented (unverified). <https://github.com/Fabiopf02/ofx-data-extractor> |
| `node-ofx-parser` | 0.5.1 | 2021-03-01 | MIT | ~3.6k | Stale. |
| `ofx` | 0.5.0 | 2020-02-13 | MIT | ~1k | Stale. |

Recommendation: depend on **`ofx-js`** only for turning SGML/XML into a tree, behind our own `parseOfx(bytes): OfxDocument` function with typed extractors for bank, credit card, positions and security list. If `ofx-js` misbehaves on a real file, the tokenizer is about 150 lines to replace (insert closing tags for leaf elements, then XML-parse). Keep real-world sample files as test fixtures.

### 2.2 QIF

- Plain text. `!Type:Bank|CCard|Cash|Invst|…` header, one field per line keyed by its first character, records end with `^`. Fields: `D` date, `T` amount, `P` payee, `M` memo, `N` check number, `L` category (or `[Account]` for a transfer), `C` cleared flag, `S`/`E`/`$` split category/memo/amount.
- No transaction ids, no currency, ambiguous dates (`MM/DD'YY`, `DD/MM/YYYY`). Dedupe must be content-based.
- npm parsers are abandoned: `qif2json` 0.4.0 (2019), `qif-ts` 1.0.0 (2020). **Write our own** (about 100 lines) and reuse the CSV date-format detection.
- Priority: last. It matters mostly for migrating out of old Quicken files.

### 2.3 CSV parsing

- `papaparse` 5.7.2 (MIT, zero dependencies, published 2026-12-14) runs in the browser, auto-detects the delimiter, and streams. Parse in the browser for instant preview; send the parsed rows plus the mapping to the server. `@types/papaparse` 5.5.3.
- Server-side alternative: `csv-parse` 7.0.3 (MIT). Not needed if parsing happens in the browser.

### 2.4 CSV import UX in other apps

**Actual Budget** (<https://actualbudget.org/docs/transactions/importing>)

- Accepts CSV, QIF, OFX, QFX, CAMT. Recommends OFX/QFX because of the richer data.
- One dialog: file preview table, a dropdown per target field (date, payee, notes, amount, category) listing the CSV columns, date-format dropdown, delimiter choice.
- Amount options: flip sign; split into separate inflow and outflow columns; multiply by a factor.
- The preview shows the parsed date in green so the user can confirm the chosen format.
- "Merge with existing transactions" toggle, plus "reimport deleted transactions".
- Header-row toggle, skip-lines option, and per-account remembered mappings: (unverified, not on the page I read).

**Firefly III Data Importer** (official docs via search summaries; the docs site blocks automated fetches: <https://docs.firefly-iii.org/references/data-importer/roles/>, <https://docs.firefly-iii.org/references/data-importer/duplicate-detection/>, <https://docs.firefly-iii.org/references/data-importer/json/>)

- Each column is assigned a **role** (date, amount, description, opposing account name, category, external id, "ignore"…).
- A **mapping** step links distinct values in a column (account names, categories) to existing objects.
- Date format is explicit (PHP format string, optional locale prefix).
- The whole configuration is saved as a JSON file and reused for the same bank.
- Duplicate detection has three modes: none; content-based (a hash of the transaction after roles and mapping are applied, before rules run); identifier-based (a column holds a unique id). Changing roles changes the hash, so re-imports with a different config are not caught.

**Sure / Maybe** (<https://raw.githubusercontent.com/we-promise/sure/main/app/models/import.rb>)

- Import types include transactions, trades, accounts, and migrations from Mint, YNAB, Actual, Monarch.
- Stored configuration per import: a column label per field (`date_col_label`, `amount_col_label`, `name_col_label`, `category_col_label`, `tags_col_label`, `account_col_label`, `notes_col_label`, `currency_col_label`…), `date_format`, `number_format`, `signage_convention`, `rows_to_skip`, column separator (comma or semicolon).
- Number formats offered: `1,234.56`, `1.234,56`, `1 234,56`, `1,234`. Parenthesised negatives `(1,234.56)` are understood.
- Sign handling: `inflows_positive` or `inflows_negative`; or a "custom column" strategy where a separate type column says which rows are inflows.
- Date format detection: try every candidate format on up to 50 distinct sample values; formats that parse all samples win; ties go to the format whose dates land between 1970 and five years ahead.
- Rows are staged in an `import_rows` table (strings), validated, and published in a job. Limit 10,000 rows, 10 MB.
- **Templates**: the most recent completed import for the same account pre-fills the configuration.
- **Revert**: an import can be undone; it deletes the entries it created.
- CSV duplicate detection: none, per a third-party docs mirror (<https://www.mintlify.com/we-promise/sure/integrations/csv-import>) (unverified against code).

### 2.5 Recommended import pipeline for SimplyOpen

Stages, identical for CSV, OFX, QIF and SimpleFIN:

1. **Parse** into `RawTxn { externalId?, date, amountMinor, payeeRaw, memo?, pending?, checkNumber?, raw }`.
2. **Configure** (CSV only): choose the account, map columns, pick date format, number format, sign convention. Auto-detect all of them, show the result in a live preview, let the user override. Save the mapping per account, keyed by a hash of the header row, and reapply it silently next time.
3. **Normalize**: clean the payee, apply rules (rename, categorize, tag).
4. **Match** against existing rows (below).
5. **Preview**: each row is New, Matched (will update), Duplicate (will skip), or Invalid. The user can force-add or skip a row.
6. **Commit** inside one database transaction and record an `import_batches` row so the whole batch can be undone.

CSV auto-detection rules:

- Delimiter and header: let papaparse detect; treat the first row as a header when no cell parses as a date or number.
- Columns: match header names against synonyms (`date|posted|posting date|transaction date`, `amount|amt`, `debit`/`credit`, `description|payee|name|merchant`, `memo|notes`, `category`, `balance`).
- Date format: Sure's sampling method. Day-first versus month-first is decided by any sample with a value above 12; if still ambiguous, default to US month-first and flag the field for confirmation.
- Sign convention: a single signed column, or debit/credit column pair, or amount plus a type column (`debit`/`credit`, `DR`/`CR`). For credit-card exports where purchases are positive, default to "flip" when the target account is a liability and most rows are positive. Always show the totals for money in and money out so the user can sanity-check.

Matching (dedupe) order, adapted from Actual's `sync.ts` (<https://raw.githubusercontent.com/actualbudget/actual/master/packages/loot-core/src/server/accounts/sync.ts>):

1. **Exact id**: same account and same `external_id` (OFX `FITID`, SimpleFIN `id`). Include soft-deleted rows, so a transaction the user deleted is not re-imported.
2. **Fuzzy**: same account, exactly the same amount, date within ±7 days, candidate not already claimed in this batch. Under strict id checking a candidate that already has an `external_id` is only eligible when the incoming row has none. Rank by nearest date; first pass requires the same payee, second pass accepts any payee.
3. **No-id sources (CSV, QIF)**: compute `import_hash = sha256(account | date | amount | normalized description | n)` where `n` is the occurrence index of that identical tuple within the file. Two real coffees on one day survive; re-importing the same file is a no-op. This is Firefly's content-hash idea made safe against legitimate repeats.
4. **On match**: keep the user's payee, category and notes; fill `external_id` if missing; refresh the stored original description; set cleared/posted. Leave the date alone by default (Actual's `updateDates` defaults to off). Skip rows the user has reconciled.
5. **Pending → posted**: a pending row with no stable id matches by the fuzzy rule and is flipped to posted. Pending rows from a feed that vanish without posting for more than about 10 days are removed.
6. One incoming row never matches two existing rows, and the reverse.

---

## 3. How existing OSS apps model the domain

### 3.1 Actual Budget (MIT; TypeScript; SQLite in the browser with CRDT sync)

Sources: <https://raw.githubusercontent.com/actualbudget/actual/master/packages/loot-core/src/server/sql/init.sql>, <https://actualbudget.org/docs/api/reference>, license <https://raw.githubusercontent.com/actualbudget/actual/master/LICENSE.txt>.

- **Money**: integers, currency units × 100 (`$120.30` → `12030`). No currency column; single-currency by design.
- **Accounts**: `id`, `name`, `offbudget`, `closed`, `balance_current`, bank link. No rich account types.
- **Transactions**: one table. `acct`, `amount` INTEGER, `date` INTEGER (YYYYMMDD), `description` (payee id), `category`, `notes`, `imported_description`, `financial_id`/`imported_id`, `cleared`, `reconciled`, `tombstone`, `sort_order`.
- **Splits**: parent and child rows in the same table (`isParent`, `isChild`, `parent_id`). The parent holds the total; children hold categories. Views hide the bookkeeping.
- **Transfers**: **two rows**, one per account, cross-linked by `transferred_id`. Each account owns a "transfer payee" (`payees.transfer_acct`); assigning it creates the mirror row.
- **Categories**: two levels, `category_groups` → `categories`, `is_income` flag. `category_mapping` lets merged or deleted categories redirect.
- **Payees**: first-class table; `payee_mapping` for merges; `imported_payee` keeps the raw bank text.
- **Rules**: `stage` (`pre`/`default`/`post`), `conditionsOp` (`and`/`or`), arrays of `{field, op, value}` conditions and actions stored as JSON.
- **Schedules**: a schedule is a rule plus a recurrence config `{frequency, interval, start, patterns, skipWeekend, weekendSolveMode, endMode, endOccurrences, endDate}`; amount operator `is`/`isapprox`/`isbetween`; optional auto-post.
- **Budgets**: per-month per-category amounts (`zero_budgets` for envelope mode, `reflect_budgets` for tracking mode).
- **Investments**: none.
- **Deletes**: tombstones everywhere; import respects them (`reimportDeleted`).

### 3.2 Firefly III (AGPL-3.0; PHP/Laravel; MySQL/Postgres/SQLite)

Sources: first migration <https://raw.githubusercontent.com/firefly-iii/firefly-iii/main/database/migrations/2016_06_16_000002_create_main_tables.php>, license <https://raw.githubusercontent.com/firefly-iii/firefly-iii/main/LICENSE>, docs summaries from <https://docs.firefly-iii.org/explanation/financial-concepts/transactions/>.

- **Double entry**. Every money movement is between a source account and a destination account.
- **Accounts** are typed: asset, expense, revenue, liability, plus internal types. "Payees" are just expense or revenue accounts, created on the fly.
- **Three levels**: `transaction_groups` → `transaction_journals` → exactly two `transactions` rows per journal (negative on the source account, positive on the destination). A split is a group with several journals.
- **Transfers**: **one journal** between two asset accounts. Clean for manual entry, awkward for bank feeds that deliver each side separately.
- **Money**: `decimal(32,12)` on `transactions.amount`. Every journal has a `transaction_currency_id`, with optional foreign amount and currency.
- **Categories** (flat), **budgets** with `budget_limits` per period, and **tags** are three independent classification axes.
- **Bills** (`amount_min`, `amount_max`, `repeat_freq`, `skip`, matching rule) track expected recurring expenses. **Recurring transactions** are a separate feature that creates transactions on a schedule (later migration; not in the file I read).
- **Rules**: `rule_groups` → `rules` → `rule_triggers` + `rule_actions`, each row a `(type, value, order)` tuple, with `stop_processing`.
- **Piggy banks**: savings goals attached to an asset account (`targetamount`, `targetdate`, events).
- **Investments**: none.

### 3.3 Sure, the community fork of Maybe (AGPL-3.0; Rails; Postgres)

Sources: <https://raw.githubusercontent.com/we-promise/sure/main/db/schema.rb>, <https://raw.githubusercontent.com/we-promise/sure/main/app/models/entry.rb>, license <https://raw.githubusercontent.com/we-promise/sure/main/LICENSE>. Maybe Finance, Inc. stopped work and is selling its assets (<https://maybefinance.notion.site/asset-sale>); Sure continues the codebase.

- **Accounts** use a delegated type (`accountable_type`: Depository, Investment, CreditCard, Loan, Property, Vehicle, Crypto, OtherAsset, OtherLiability). `classification` (asset/liability) is a generated column. `balance` and `cash_balance` are `decimal(19,4)`.
- **Entries** are the ledger: `account_id`, `date`, `amount decimal(19,4)`, `currency`, `name`, `notes`, `excluded`, `external_id` + `source` (unique per account), `import_id`, `reconciled_status`, `user_modified`, `import_locked`. Each entry delegates to a `Transaction`, `Trade` or `Valuation`.
- **Sign convention is the opposite of banks**: positive amount = expense/outflow, negative = income (`amount.negative? ? "income" : "expense"`).
- **Transactions**: `category_id`, `merchant_id`, `kind` (default `standard`; other kinds mark transfers, card payments and so on), `extra` JSON, `locked_attributes` JSON (fields the user edited that sync must not overwrite).
- **Splits**: the parent entry is marked `excluded` and child entries carry the parts.
- **Transfers**: **two transactions** linked by a `transfers` row (`inflow_transaction_id`, `outflow_transaction_id`, `status` default `pending`, `notes`). A `rejected_transfers` table remembers pairs the user said are not transfers, so the auto-matcher stops proposing them.
- **Categories**: self-referencing `parent_id`, colour, icon. **Merchants** play the payee role. **Tags** through polymorphic `taggings`.
- **Rules**: `rules` (`resource_type`, `position`, `active`, `stop_processing`, `effective_date`) with normalized `rule_conditions` (nestable through `parent_id`) and `rule_actions`.
- **Recurring**: `recurring_transactions` with `amount`, `amount_tolerance_pct` (default 7.5), expected min/max/avg, `expected_day_of_month`, `next_expected_date`, `last_occurrence_date`, `match_days_early` (2), `match_days_late` (7), `weekend_adjust`, `autopay`, `bill_type`, `status`, `end_mode`.
- **Budgets**: `budgets` (date range, `budgeted_spending`, `expected_income`) and `budget_categories` (`budgeted_spending`, `rollover_enabled`, `rolled_over_amount`).
- **Investments**: `securities` (`ticker`, `exchange_operating_mic`, `offline`), `security_prices` (`date`, `price decimal(19,4)`, `currency`, `carried_forward`, `provisional`), `trades` (`qty decimal(34,18)`, `price decimal(19,10)`, `fee`), `holdings` daily snapshots (`qty`, `price`, `amount`, `cost_basis`; unique on account + security + date + currency), plus lot tables.
- **Balances**: a daily `balances` table per account with cash and non-cash components, computed from entries. `valuations` are manual balance anchors.
- **Multi-currency**: `currency` on accounts and entries; `exchange_rates (from_currency, to_currency, date, rate)`.

### 3.4 Ledger-style tools (plain-text accounting)

Sources: Beancount language docs <https://beancount.github.io/docs/beancount_language_syntax/>; licenses: Beancount GPL-2.0, hledger GPL-3.0, Ledger BSD-style (raw LICENSE files on GitHub). hledger: <https://hledger.org/>.

- Five account roots: Assets, Liabilities, Equity, Income, Expenses. Categories are accounts.
- A transaction is a date, payee, narration and two or more **postings that sum to zero**. A transfer is two postings; a split is three or more. Neither is a special case.
- Amounts are arbitrary-precision decimals paired with a commodity (USD, AAPL, points). Multi-currency and securities use the same mechanism.
- Lots and cost basis are part of the posting (`10 AAPL {150.00 USD}`); price history is separate `price` directives.
- Balance assertions check an account against a known balance on a date; `pad` inserts the correcting entry.
- Lesson to borrow: the balance assertion (a "balance anchor") and securities as commodities with a price table.
- Lesson to skip: full double entry. It is the wrong mental model for a Simplifi-style consumer app and makes bank-feed import harder to explain.

### 3.5 Side-by-side

| Concern | Actual | Firefly III | Sure/Maybe | Ledger tools |
|---|---|---|---|---|
| Money | INTEGER cents | decimal(32,12) | decimal(19,4) | arbitrary decimal |
| Sign | negative = outflow | negative on source, positive on destination | positive = outflow | per posting |
| Transfer | 2 linked rows | 1 journal | 2 rows + link table | 1 transaction |
| Split | parent/child rows | group of journals | excluded parent + children | postings |
| Categories | group → category | flat, plus budgets and tags | tree (`parent_id`) | account tree |
| Payee | payees table | expense/revenue accounts | merchants | string |
| Rules | JSON conditions/actions, stages | normalized triggers/actions, groups | normalized conditions/actions | none |
| Recurring | schedule = rule + recurrence | bills + recurrences | recurring_transactions with tolerances | none |
| Investments | none | none | securities, prices, trades, holdings | commodities, lots |
| Multi-currency | no | yes | yes | yes |

### 3.6 Recommended model for SimplyOpen

Decisions (D1–D14):

- **D1 Money**: INTEGER minor units (`amount_minor`) with an ISO currency on the account. JS numbers are exact up to 2^53 (about 90 trillion dollars in cents). `node:sqlite` throws on integers above that unless BigInt reads are enabled (verified locally), which is a useful safety net. One shared `money.ts` does parsing and formatting with `Intl.NumberFormat`. No floats anywhere in storage or arithmetic.
- **D2 Non-money decimals** (share quantities, unit prices, FX rates): canonical decimal strings in TEXT columns, arithmetic with `big.js`. Derived values (market value, cost basis) are rounded once and stored as integer minor units.
- **D3 Sign**: bank-native. Negative = money leaves the account. Matches SimpleFIN, OFX and Actual, so importers never flip. Liability balances are negative, so net worth is a plain sum.
- **D4 Dates**: posted date as TEXT `YYYY-MM-DD` (no timezone). Audit timestamps as INTEGER epoch milliseconds.
- **D5 Ids**: TEXT UUIDv7 (time-ordered, generated anywhere, safe for parallel work and merges).
- **D6 Transactions**: one row per account-side movement. Columns include `account_id`, `date`, `amount_minor`, `payee_id`, `description`, `original_description` (immutable bank text), `category_id`, `notes`, `status` (pending/posted), `reviewed`, `kind`, `external_id`, `import_hash`, `import_batch_id`, `source`, `user_modified_fields` (JSON), `raw` (JSON), `deleted_at`. Unique index on `(account_id, external_id)` where not null.
- **D7 Splits**: parent and child rows in the same table (`parent_id`), as Actual and Sure do. The parent keeps the bank amount and is what dedupe matches; children carry category, amount, notes. All reports read through one SQL view that exposes leaf rows only (children, plus unsplit parents) and hides deleted and excluded rows. Enforce "children sum to parent" in the service layer.
- **D8 Transfers**: two rows plus a `transfers` link table (`outflow_txn_id`, `inflow_txn_id`, `status` auto/confirmed), and a `rejected_transfer_pairs` table. Bank feeds deliver each side independently, so a one-row model cannot be imported into. Auto-detect: opposite amounts, different accounts, dates within about 4 days. Transfer rows are excluded from income and spending totals by `kind`. One-sided transfers (other account not tracked) are just `kind = transfer` with no link row.
- **D9 Categories**: self-referencing tree limited to two levels in the UI, `type` income/expense/transfer, seeded defaults, `archived_at`. **Payees**: a table with display name plus alias patterns. **Tags**: many-to-many.
- **D10 Rules**: one table with `position`, `enabled`, `stop_processing`, and JSON `conditions` and `actions` validated by zod (Actual's shape). Normalized trigger/action tables buy nothing for one user.
- **D11 Recurring**: `recurring_series` (type bill/subscription/income/transfer, payee, account, category, amount, amount tolerance, frequency struct `{freq, interval, byMonthDay|byWeekday, anchor}`, end mode, `next_due_date`, autopay flag, match window early/late days) and `recurring_occurrences` (`due_date`, `expected_amount_minor`, `status` upcoming/paid/skipped/overdue, `matched_txn_id`). Occurrence rows are needed because a user can edit or skip a single instance. Sure's tolerance and match-window defaults (7.5%, 2 days early, 7 days late) are sensible starting values.
- **D12 Budget/plan**: `plan_amounts (month, category_id, planned_minor, rollover)` plus the recurring tables above. The exact spending-plan arithmetic belongs to the product research documents, not this one.
- **D13 Investments**: snapshot-first. `securities` (symbol, name, type, currency, cusip, price provider + provider symbol), `security_prices` (`security_id`, `date`, `close` TEXT, `source`, unique on security + date + source), `holdings` (`account_id`, `security_id`, `as_of`, `quantity` TEXT, `price` TEXT, `market_value_minor`, `cost_basis_minor`, `source`; unique on account + security + date). SimpleFIN and OFX both deliver positions, not reliable trade history, so trades (`investment_transactions`) are phase two.
- **D14 Balances**: `account_balances (account_id, date, balance_minor, source)`. Feed-reported balances and OFX `LEDGERBAL` are anchors. History between anchors is reconstructed by walking transactions backward from the latest anchor. Manual accounts compute forward from an opening-balance anchor. Net worth over time reads this table.

Supporting tables: `institutions`/`connections` (provider, encrypted secret, status, last error), `import_batches` (source, file hash, mapping used, counts, undo state), `csv_mappings` (per account, keyed by header hash), `exchange_rates` (optional), `settings`.

Multi-currency stance: keep `currency` on accounts and securities from day one, report in one base currency, and convert with `exchange_rates` only when an account's currency differs. Do not build per-transaction foreign amounts in v1.

---

## 4. Security prices without paid APIs

### 4.1 Sources

| Source | Key | Free limits | Coverage | Terms / reliability | Status today |
|---|---|---|---|---|---|
| Manual entry | none | n/a | anything | Always works | Baseline |
| Feed-implied (SimpleFIN holdings, OFX `INVPOS`) | none | with each sync | what you hold | `market_value / shares` is a price as of the sync | Free with data you already fetch |
| Yahoo Finance chart endpoint (unofficial) | none | undocumented; throttles by IP with 429 | US stocks, ETFs, **mutual funds**, indices, FX, crypto | Reverse-engineered, no contract, personal use only per third-party readings of Yahoo's terms (unverified); can break without notice | **Verified live** |
| Stooq CSV | now needs a key obtained through a captcha (third-party reports, March 2026) | undisclosed daily cap | global EOD | No official API docs | **Verified live: blocked.** `/q/d/l/` returns a JavaScript browser-check page; `/q/l/` returns "page does not exist" |
| Alpha Vantage | free key | 25 requests/day | stocks, ETFs, funds, FX, crypto | Official page; real-time and 15-minute-delayed US data are premium | Usable for ≤25 symbols/day |
| Tiingo | free key | 500 unique symbols/month, 50 requests/hour, 1,000/day | EOD with 30+ years of history | "Internal use… your own personal use" | Good fit. Mutual fund coverage (unverified) |
| Twelve Data | free key | 8 credits/minute, 800/day | US equities, ETFs, funds, FX, crypto | Basic plan is "internal non-display usage", not for commercial use | Usable; display restriction is awkward for an app |
| Finnhub | free key | 60 calls/minute per third-party comparisons (unverified; the pricing page did not render) | US quotes | Historical candles may be premium (unverified) | Secondary |
| Frankfurter (FX) | none | none stated | ECB reference rates | Open API | **Verified live** |
| CoinGecko (crypto) | none for public endpoint | low, undocumented here (unverified) | crypto | Demo key recommended (unverified) | **Verified live** |

Source links: Alpha Vantage <https://www.alphavantage.co/support/>; Tiingo <https://www.tiingo.com/about/pricing>; Twelve Data <https://twelvedata.com/pricing>; Stooq key requirement <https://github.com/pydata/pandas-datareader/issues/1012> and <https://qiita.com/katafuchix/items/c74793e5041e1b5e3051>; Yahoo behaviour <https://github.com/ranaroussi/yfinance/issues/2128>, <https://scrapfly.io/blog/posts/guide-to-yahoo-finance-api>; Frankfurter <https://api.frankfurter.dev/v1/latest?base=USD>.

Yahoo specifics, from today's probes:

- `GET https://query1.finance.yahoo.com/v8/finance/chart/{SYMBOL}?range=1mo&interval=1d&events=div,splits` returned JSON with `meta.regularMarketPrice`, `meta.currency`, `meta.instrumentType`, `timestamp[]`, `indicators.quote[0].close[]`, `indicators.adjclose`, and dividend events. No cookie or crumb needed.
- It worked for a mutual fund (`VTSAX`, `instrumentType: "MUTUALFUND"`). This matters because many free APIs are weak on mutual fund NAVs.
- A request **without a browser-like `User-Agent` returned 429**. With one, 200.
- `v7/finance/quote` returned "Unauthorized" without a crumb. Avoid it; the chart endpoint is enough.
- `GET https://query2.finance.yahoo.com/v1/finance/search?q=…` works keyless and returns symbol, name, type, exchange. Useful for the "add security" picker.
- `yahoo-finance2` 4.1.0 (MIT, ~199k weekly downloads) wraps all this but pulls in a cookie jar, a Deno shim and an MCP SDK. A 60-line adapter over the chart endpoint is lighter and easier to fix when Yahoo changes something.

### 4.2 Recommendation: pluggable providers, manual baseline

```ts
interface PriceProvider {
  id: string;                       // 'manual' | 'feed' | 'yahoo' | 'tiingo' | 'alphavantage' | …
  requiresKey: boolean;
  search?(query: string): Promise<SecurityMatch[]>;
  latest(symbols: string[]): Promise<Quote[]>;               // { symbol, date, close, currency }
  history(symbol: string, from: string, to: string): Promise<Quote[]>;
}
```

1. Every price lands in `security_prices` with its `source`. Precedence when reading: manual > feed-implied > API provider. A manual entry is never overwritten.
2. Ship with `manual` and `feed` providers on by default. They need no network and no terms of service.
3. Ship `yahoo` as an **opt-in** provider with a plain warning: unofficial, may break, personal use.
4. Ship one keyed provider as the "proper" option. **Tiingo** first (generous for one portfolio, long history, terms that explicitly allow personal use); Alpha Vantage second.
5. Each security stores `price_provider` and `provider_symbol` so one odd fund can be manual while the rest update automatically.
6. Fetch once a day after the US close, plus on demand. Batch, back off on 429, and carry the last price forward with a "stale since" marker (Sure keeps `carried_forward` and `provisional` flags for this).
7. Securities with no ticker (CUSIP-only bonds, 401(k) collective trusts) stay manual or feed-implied. Design the holdings UI so a missing price is normal, not an error.
8. FX, when needed: Frankfurter. Crypto, when needed: CoinGecko. Both behind the same interface.

---

## 5. Stack check

### 5.1 Ecosystem state, late 2026 (all checked on npm today)

| Area | Finding |
|---|---|
| Node | 26.x is the active LTS ("Lithium"); 26.15.1 is the newest 26 release, local is 26.13.1. Native TypeScript type-stripping is on (`process.features.typescript === 'strip'`). `Temporal` is a global. |
| `node:sqlite` | Stability "1.2 – Release candidate" in the Node 26 docs (<https://nodejs.org/docs/latest-v26.x/api/sqlite.html>). Synchronous only. `Database`/`Statement` are the current names; `DatabaseSync`/`StatementSync` are deprecated aliases. Local build has FTS5, JSON and math functions; no warning printed on use. Foreign keys on by default; double-quoted string literals rejected by default. |
| TypeScript | 7.1.2 is `latest` (the Go-native compiler; 7.0 shipped 2026-07-08, <https://devblogs.microsoft.com/typescript/announcing-typescript-7.0/>). `strict` is the default. **`typescript-eslint` 8.77.0 declares `typescript >=4.8.4 <6.1.0`**, so type-aware ESLint does not support TS 7. |
| Vite | 8.4.6 (Rolldown bundler; 8.0 stable 2026-03-12, <https://vite.dev/blog/announcing-vite8>). `@vitejs/plugin-react` 6.4.0 requires Vite 8. |
| Vitest | 5.1.2, engines `^22.12 \|\| ^24 \|\| >=26`, works with Vite 6–8. |
| Hono | 5.0.5 (2026-12-22). Needs Node ≥ 22.12, ESM-only, runtime adapters moved to `@hono/*` packages (<https://raw.githubusercontent.com/honojs/hono/main/docs/MIGRATION.md>). `@hono/node-server` 2.2.0. A 4.x line is still maintained (`latest-4` = 4.13.28). |
| Drizzle | `drizzle-orm` **0.45.4** is `latest` (2026-10-08). **1.0 is still a release candidate** (`rc` = 1.0.0-rc.6, 2026-11-20; rc.1 was 2026-04-30). `drizzle-kit` 0.31.11 stable, 1.0.0-rc.6 rc. |
| Drizzle + SQLite drivers | 0.45.4 ships `better-sqlite3`, `libsql`, `bun-sqlite` drivers and **no `node-sqlite` driver** (checked the published file list). 1.0.0-rc.6 adds `drizzle-orm/node-sqlite` with a migrator; the official docs install it with `drizzle-orm@rc` (<https://orm.drizzle.team/docs/get-started-sqlite>). |
| better-sqlite3 | 13.2.0 (2026-11-14), MIT, engines Node ≥ 22. Depends on `node-addon-api`, has **no install script**, and ships prebuilt binaries inside the tarball (`prebuilds/darwin-arm64.node`, linux, win). So pnpm 10's blocked-install-scripts default is not a problem and no compiler is needed. |
| libsql | `@libsql/client` 0.18.0. Adds remote/replica features a single local file does not need. |
| TanStack | `@tanstack/react-router` 1.172.1, `@tanstack/router-plugin` 1.170.3 (Vite ≥ 6), `@tanstack/react-query` 5.108.9, `@tanstack/react-table` **9.3.7**, `@tanstack/react-virtual` 3.15.4, `@tanstack/react-form` 1.33.6. |
| Next.js | 16.5.3. Official docs still say Vitest cannot unit-test async Server Components and point to E2E instead (<https://nextjs.org/docs/app/guides/testing/vitest>). |
| React | 19.3.1. |
| Tailwind | 4.3.5 with `@tailwindcss/vite` 4.3.5 (supports Vite 5–8). |
| shadcn/ui | CLI `shadcn` 4.24.1, MIT. Base UI became the default primitive layer in July 2026 (changelog title, <https://ui.shadcn.com/docs/changelog>); `@base-ui/react` 1.10.0. Vite install: `pnpm dlx shadcn@latest init -t vite` (<https://ui.shadcn.com/docs/installation/vite>). Its `chart` component is built on **Recharts v3** (<https://ui.shadcn.com/docs/components/chart>). |
| Charts | `recharts` 3.11.3 MIT (~73M weekly); `echarts` 6.1.0 Apache-2.0 (~12.6M); `@visx/*` 4.0.0 MIT; `@observablehq/plot` 0.6.19 ISC. |
| Tests | `@playwright/test` 1.66.1 Apache-2.0; `@testing-library/react` 16.3.3; `happy-dom` 21.0.4; `jsdom` 31.3.0. |
| Lint/format | `@biomejs/biome` 2.6.12 (MIT OR Apache-2.0); `eslint` 10.17.0; `oxlint` 1.99.0. |

### 5.2 Option (a) Vite SPA + Hono API versus option (b) Next.js App Router

| Criterion | (a) Vite + React + TanStack Router/Query + Hono + Drizzle | (b) Next.js 16 monolith |
|---|---|---|
| Parallel work by many agents | A hard HTTP contract (zod schemas) separates UI and API work. Features are folders on both sides. Shared hotspots are few and known (route mount file, schema, generated route tree). | Server components, server actions and client components interleave in the same route folders. Agents touching one feature collide more, and the client/server boundary is easy to get subtly wrong. |
| Testability | API tested in-process with `app.request()` against an in-memory SQLite. Components are plain client React under Vitest. Playwright drives the whole thing. | Async Server Components cannot be unit-tested with Vitest (official docs). More weight falls on slower E2E tests. |
| Background work | A long-lived Node process naturally hosts the sync scheduler, price fetcher and recurring roll-forward. | Request-oriented. Schedulers need `instrumentation.ts` hooks or a second process. |
| SQLite | One process owns the file. Any driver works. | Works, but native modules need bundler configuration, and dev-mode module reloading can open duplicate connections. |
| Need for SSR/SEO | None. Single user behind a login on a home server. | Its main advantages go unused. |
| Mental overhead | Explicit: fetch → cache → render. | Caching and revalidation semantics to learn and keep straight. |
| Deployment | `vite build`, then one `node` process serves the API and the static files. | `next build && next start`. Equivalent. |

**Pick (a).** Next.js buys nothing here and costs testability and clean parallel ownership. TanStack Start (1.170.3) is a middle path, but it reintroduces server functions and SSR for no benefit in a single-user local app.

### 5.3 SQLite driver choice on Node 26

| Driver | For | Against |
|---|---|---|
| `better-sqlite3` 13 | Mature. Supported by **stable** Drizzle 0.45 and stable drizzle-kit. Prebuilt binary, no install script. Transaction helper, backup API. | A native addon (prebuilt, so low practical risk). |
| `node:sqlite` | Zero dependencies. Built into the LTS runtime. | Node marks it release-candidate. Drizzle supports it only in 1.0 RC, so both the driver and the ORM would be pre-release. |
| `@libsql/client` | Async API, optional remote replicas. | Features not needed. Extra moving part. |

**Recommendation: `better-sqlite3` 13 + `drizzle-orm` 0.45 + `drizzle-kit` 0.31 now.** All three are stable releases and mutually supported. Keep the driver behind a single `db/client.ts` so moving to `drizzle-orm/node-sqlite` after Drizzle 1.0 is final is a contained change. Agents were trained mostly on Drizzle 0.x examples, which is one more reason to stay on 0.45 for the build.

Pragmas to set at open: `journal_mode = WAL`, `foreign_keys = ON`, `busy_timeout = 5000`, `synchronous = NORMAL`. Declare tables `STRICT` where Drizzle allows it.

Migrations:

- `drizzle-kit generate` produces SQL files from the TypeScript schema; no database connection needed.
- Apply at server start with `migrate()` from `drizzle-orm/better-sqlite3/migrator`. Take a file copy backup before applying when the schema version changes.
- Tests: open `:memory:`, run the same migrator, seed. Each test file gets its own database, so tests run in parallel safely.
- **Parallel-agent hazard**: drizzle-kit's numbered migrations and snapshot/journal files conflict when two branches both generate. Mitigation: one foundation task defines the whole schema before feature work starts; afterwards schema changes go through one owner at a time; before the first real release, squash to a single initial migration.

### 5.4 Charts

- **Recharts 3** through shadcn's `chart` wrapper. Declarative React components, themed by CSS variables, `accessibilityLayer` for keyboard and screen readers. Covers bar, stacked bar, line, area, pie/donut, composed, treemap and Sankey, which is the whole Simplifi-style report set. SVG is fine at personal-finance data sizes (a few thousand points at most).
- **ECharts 6** (Apache-2.0) is the escape hatch for something Recharts cannot draw well. Do not adopt it up front: larger bundle, imperative option objects, separate theming.
- **visx 4**: low-level primitives; every chart is custom code. Slow for a broad report suite.
- **Observable Plot 0.6**: excellent grammar but renders outside React and has thinner interaction support.

### 5.5 Components

- **shadcn/ui (CLI 4) + Tailwind 4 + Base UI.** Components are copied into the repo, so agents can read and edit them. MIT. Ships data-table (TanStack Table), date picker, combobox, sidebar, command palette and chart patterns.
- Alternatives considered: `@mantine/core` 9.9.2 (MIT; complete, but its own styling system and requires React ≥ 19.2); `react-aria-components` 1.23.0 (Apache-2.0; excellent accessibility, unstyled, more assembly work).
- Transaction register: TanStack Table 9 + TanStack Virtual 3 for tens of thousands of rows.

### 5.6 TypeScript 7 and linting

- Use `typescript` 7.1 for type-checking (`tsc --noEmit`). It is the default `latest`, and the speed helps a large agent-written codebase.
- Lint and format with **Biome 2.6**. It does not depend on the TypeScript API, so the typescript-eslint gap does not matter.
- If any tool turns out to need the JS compiler API, pin `typescript@~6.0` for that tool only. This is a known possibility, not an observed failure.
- Server runtime: Node 26 runs `.ts` directly. Keep `erasableSyntaxOnly` on (no `enum`, no parameter properties, no namespaces) and write relative imports with `.ts` extensions. Fallback if that proves awkward: `tsx` 4.23.16.

### 5.7 Recommended stack (exact packages, current majors)

Runtime and tooling

| Package | Version | License |
|---|---|---|
| Node.js | 26 LTS | MIT |
| pnpm | 10 | MIT |
| `typescript` | ^7.1 | Apache-2.0 |
| `@biomejs/biome` | ^2.6 | MIT OR Apache-2.0 |
| `vite` | ^8.4 | MIT |
| `@vitejs/plugin-react` | ^6.4 | MIT |
| `vitest` | ^5.1 | MIT |
| `@vitest/coverage-v8` | ^5.1 | MIT |
| `@testing-library/react` | ^16.3 | MIT |
| `happy-dom` | ^21 | MIT |
| `@playwright/test` | ^1.66 | Apache-2.0 |
| `concurrently` | ^10 | MIT |

Server

| Package | Version | License |
|---|---|---|
| `hono` | ^5.0 | MIT |
| `@hono/node-server` | ^2.2 | MIT |
| `@hono/zod-validator` | ^0.9 | MIT |
| `zod` | ^4.6 | MIT |
| `drizzle-orm` | ^0.45 | Apache-2.0 |
| `drizzle-kit` (dev) | ^0.31 | MIT |
| `better-sqlite3` | ^13.2 | MIT |
| `@types/better-sqlite3` (dev) | ^9.6 | MIT |
| `croner` | ^11 | MIT |
| `ofx-js` | ^1.1 | MIT |
| `big.js` | ^7 | MIT |
| `uuid` | ^14 | MIT |

Web

| Package | Version | License |
|---|---|---|
| `react`, `react-dom` | ^19.3 | MIT |
| `@tanstack/react-router` | ^1.172 | MIT |
| `@tanstack/router-plugin` (dev) | ^1.170 | MIT |
| `@tanstack/react-query` | ^5.108 | MIT |
| `@tanstack/react-table` | ^9.3 | MIT |
| `@tanstack/react-virtual` | ^3.15 | MIT |
| `tailwindcss`, `@tailwindcss/vite` | ^4.3 | MIT |
| `shadcn` (CLI, via `pnpm dlx`) | 4.x | MIT |
| `@base-ui/react` | ^1.10 | MIT |
| `recharts` | ^3.11 | MIT |
| `lucide-react` | ^1.96 | ISC |
| `react-hook-form` | ^7.94 | MIT |
| `@hookform/resolvers` | ^7 | MIT |
| `date-fns` | ^4.4 | MIT |
| `papaparse` | ^5.7 | MIT |
| `sonner` | ^2 | MIT |

Deliberately not used: Next.js, an auth framework (single user: one password, a session cookie, bind to localhost or LAN), a money library (integer cents plus `Intl.NumberFormat`), `rrule` 2.8.1 (last published 2023; our recurrence needs are small), `yahoo-finance2` (own thin adapter).

### 5.8 Repository shape for parallel agents

- **One package, not a workspace**: a single `package.json` and lockfile. Fewer version-drift and resolution problems for agents.
- Layout:
  - `src/shared/<feature>.ts` — zod schemas and types for each API contract, plus `money.ts`, `dates.ts`.
  - `src/db/schema/<feature>.ts`, `src/db/client.ts`, `drizzle/` migrations.
  - `src/server/features/<feature>/{routes.ts, service.ts, repo.ts, *.test.ts}` and `src/server/app.ts` that mounts every feature router.
  - `src/web/features/<feature>/…` (components, queries, tests) and `src/web/routes/…` (TanStack file routes that import from features).
  - `e2e/` Playwright specs, `fixtures/` sample OFX/CSV/QIF and SimpleFIN JSON.
- Pre-create the hotspots in a foundation task so feature agents only fill in their own folders: all router mounts in `app.ts`, the navigation shell, the full database schema, shared UI primitives.
- `routeTree.gen.ts` from TanStack Router is generated. Regenerate it instead of hand-merging; never resolve conflicts in it manually.
- API client: Hono's typed RPC client (`hc<AppType>`) gives end-to-end types if feature routers are written as chained calls. If type-checking gets slow, fall back to plain `fetch` wrappers typed by the shared zod schemas.
- Test layers: pure domain functions (money, recurrence, dedupe, parsers) under Vitest with fixtures; API routes with `app.request()` and in-memory SQLite; a small Playwright smoke suite per feature against a seeded database.

### 5.9 License compatibility of the stack

- Everything above is MIT, ISC, BSD or Apache-2.0. All are compatible with shipping SimplyOpen under either MIT or AGPL-3.0.
- Apache-2.0 dependencies (Drizzle ORM, TypeScript, Playwright, optional ECharts) combine with AGPL-3.0 without issue. If the project is MIT, keep their NOTICE obligations when redistributing.
- Code reuse from other projects: Actual is MIT, so its algorithms and even code can be adapted with attribution under either license. Sure and Firefly III are AGPL-3.0; copying their code is only possible if SimplyOpen is AGPL-3.0. Beancount and hledger are GPL; study, do not copy.
- SimpleFIN is a protocol; writing a client creates no license obligation.

---

## 6. License recommendation

1. **Use AGPL-3.0-or-later.** It is the norm for self-hosted finance apps (Firefly III, Sure) and stops someone from running a closed, hosted fork of the owner's work.
2. It keeps the option to adapt code from AGPL projects (Sure's importers, Firefly's rule engine) as well as MIT ones (Actual). MIT would allow only the latter.
3. Costs: some companies will not touch AGPL, and anyone who offers a modified version over a network must publish their changes. Neither matters for a personal, single-user tool.
4. The owner keeps full rights over his own code and can also release it under MIT later, as long as outside contributions are not merged without a contributor agreement.
5. Independent of license: do not use Quicken or Simplifi names, logos, screenshots or copied help text in the product or repository; describe features in our own words.

---

## 7. Decision summary

| Topic | Decision |
|---|---|
| Ingestion | File import always (OFX/QFX → CSV → QIF). SimpleFIN Bridge as the one optional live sync. Plaid and Teller left as future adapters behind a `SyncProvider` interface. |
| Dedupe | `(account, external_id)` exact match, then ±7-day same-amount fuzzy match, then content hash with occurrence index for id-less files. Soft-deleted rows still match. Preview before commit; batches are undoable. |
| Money | Integer minor units, bank-native sign (negative = outflow). Decimal strings + `big.js` for quantities, prices, FX rates. |
| Transfers | Two rows plus a link table, with remembered rejections. |
| Splits | Parent/child rows in one table, read through a leaf-rows view. |
| Rules | JSON conditions and actions, ordered, with stop-processing. |
| Recurring | Series plus materialized occurrences with amount tolerance and a match window. |
| Investments | Securities, daily prices, position snapshots. Trades later. |
| Prices | Pluggable providers. Manual and feed-implied by default; Yahoo chart endpoint opt-in; Tiingo as the keyed option. Stooq dropped. |
| Stack | Vite 8 + React 19 + TanStack Router/Query/Table + Hono 5 + Drizzle 0.45 + better-sqlite3 13 + Tailwind 4 + shadcn (Base UI) + Recharts 3 + Vitest 5 + Playwright + Biome 2 + TypeScript 7, on Node 26. |
| License | AGPL-3.0-or-later. |

## 8. Open questions and unverified items

- Whether Plaid's Trial plan can reach the large OAuth banks without extra per-institution approval.
- Whether Teller covers brokerage holdings, and its geographic coverage.
- Finnhub's current free limits and which endpoints are free; Tiingo's mutual fund coverage.
- SimpleFIN `holdings` is undocumented. Field names and the per-share versus total meaning of `cost_basis` vary by institution. Build the parser defensively and keep raw payloads.
- The sign of SimpleFIN balances for credit cards and loans across institutions.
- Whether Drizzle 1.0 final changes the migration folder format enough to require a conversion step (the 1.0 pre-releases include an `up-migrations` module, which suggests yes).
- Node type-stripping: a two-file `.ts` import ran correctly on the local Node 26.13.1, but it has not been exercised with Drizzle schema files, Vitest and the Vite build sharing the same sources; `tsx` is the fallback.
- OFX element lists in section 2.1 come from working knowledge of the format, not from re-reading the 2.3 PDF today.
- Actual's CSV dialog details beyond the documented options (header toggle, skip lines, saved mappings).
