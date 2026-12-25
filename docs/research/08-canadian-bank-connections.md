# 08 — Canadian bank connections (RBC first)

Research date: 2026-12-24. Scope: how a private individual in Canada, with no business entity, keeps RBC and other Canadian accounts current in a self-hosted app. Builds on `04-tech-landscape.md` sections 1–2 (SimpleFIN protocol, OFX/CSV parsing, dedupe pipeline); nothing from there is repeated.

How to read this file:

- **Verified live** = I ran the request myself on 2026-12-24 (public pages and public repositories only).
- **Community config** = taken from a machine-readable import configuration that other people use against real files (Firefly III `import-configurations`, `bank2ynab`, a converter script). Column positions are trustworthy; header spellings may not be.
- **(unverified)** = I could not confirm against a primary source today. Bank help pages for RBC, PC Financial, Wealthsimple, Monarch and Quicken's forum refused automated fetches (403/404/login wall), so several export details rest on secondary sources or working knowledge. Each is marked.
- All sample files are invented. No real account numbers, names or amounts.

Contents: 1 Live connections · 2 RBC exports · 3 Other institutions and preset table · 4 Canadian data-model specifics · 5 Ranked recommendation · 6 Open items

---

## 1. Live connection options for an individual in Canada

### 1.1 Summary

| Option | Individual can sign up? | Cost | RBC personal chequing/savings/cards | Verdict |
|---|---|---|---|---|
| SimpleFIN Bridge | Yes, self-serve | US$1.50/mo or US$15/yr | Listed (bank and credit card as separate entries) | **First live adapter** |
| Lunch Flow | Yes, self-serve | US$2.92/mo or US$34.99/yr for 2 connections; extra connections US$10 each | Canada served through MX/Finicity; RBC listing not confirmed on its own site | Second adapter (same upstream family, different broker) |
| Plaid | Yes, as a "team"; free Trial plan | Trial free (10 Items); pay-as-you-go after | RBC supported; credential-based in Canada per Plaid's docs | Third adapter; heavier |
| Flinks | No (sales contract) | From $500/mo (currency not stated), 1-year term | Yes (business customers) | Not usable |
| MX, Yodlee, Finicity, Salt Edge | No (enterprise) | Contract | Yes via partners | Not usable directly |
| Wealthica | Consumer app yes; API sales-only | App tiers $50–250/yr; API unpublished | Investments-first; RBC listed | Not a transactions source for us |
| Teller | Developer tier, but US institutions | Free tier | No Canada mention | Not applicable |
| GoCardless, Akahu, Enable Banking, Pluggy | n/a | n/a | No (EU/UK, NZ, EU, Brazil) | Not applicable |
| Tiller, Fintable-style relays | Yes | Subscription | Tiller stopped supporting Canadian feeds in 2024 | Not useful |
| Consumer-Driven Banking (open banking) | Not yet live; individuals cannot be accredited | n/a | RBC will be a mandated participant once in force | Wait; design for it |
| Browser userscripts/extensions | Yes | Free | Yes (RBC, Wealthsimple, Desjardins, Koho) | Do not ship; document as user-side option only |

### 1.2 SimpleFIN Bridge

- Pricing and limits are unchanged from `04` §1.2: US$1.50/month or US$15/year, 25 institutions, about 24 requests/day, 90 days per request. Source: <https://beta-bridge.simplefin.org/>.
- The Bridge states it supports US and Canadian banks only, and only the US/Canadian versions of international institutions. Source: <https://beta-bridge.simplefin.org/search-institutions>.
- **Verified live** against the public institution search (`GET /search-institutions?query=…`) on 2026-12-24:

| Institution | SimpleFIN listing |
|---|---|
| RBC | "Royal Bank of Canada", "Royal Bank of Canada Credit Card", "Banque Royale du Canada (Français)", plus RBC Express/Business/Dominion Securities |
| TD | "TD Canada Trust" |
| Scotiabank | "Scotiabank", "Banque Scotia (Français)" |
| BMO | "BMO (Canada)", "Banque de Montréal (Français)" |
| CIBC | "CIBC", "CIBC (Français)", Investor's Edge, Wood Gundy |
| National Bank | "National Bank Of Canada", "Banque Nationale du Canada (Français)" |
| Desjardins | "Desjardins Group", "Caisse Desjardins (Français)", "Desjardins VISA", "Desjardins - Internet Banking" |
| Tangerine | "Tangerine Bank (CA)", "Banque Tangerine (Français)" |
| Simplii | "Simplii Financial" |
| EQ Bank | "EQ Bank" |
| Amex Canada | "American Express (Canada)" |
| Koho | "Koho" |
| Capital One Canada | "Capital One Canada" |
| Canadian Tire Bank | "Canadian Tire Bank" |
| Wealthsimple | **Not yet supported** (known, on the unsupported list) |
| PC Financial | **Not yet supported** |
| Neo Financial | **Not yet supported** |
| Rogers Bank | **Not yet supported** |

- Being listed means the upstream aggregator has a connector. It does not prove the connector is healthy today. I found no public, RBC-specific reliability reports for SimpleFIN (unverified). Expect the same failure pattern as other aggregators (§1.9).
- Upstream: MX, per Actual's docs (cited in `04`). Lunch Flow's docs say North America is served by "MX / Finicity" (<https://lunchflow.app/docs/>), consistent with MX being the usual route.
- English and French entries are separate institutions. The user should pick the entry matching the language of their online-banking profile; picking the other one is a likely cause of login failures (unverified, inferred from the split).
- RBC bank accounts and RBC credit cards are **separate SimpleFIN institutions**. The owner must link both; each counts toward the 25-institution cap.
- Data shape: identical to `04` §1.2 (`accounts[].currency` will be `CAD` or `USD`; signed decimal strings; optional `pending`). Nothing Canada-specific in the protocol.
- History on first link: unverified; plan for 90 days at most and backfill older history from files.

### 1.3 Plaid

- **Coverage**: Plaid describes 10,000+ institutions across the US and Canada (<https://plaid.com/docs/institutions/>). Canadian Link sessions need `country_codes: ['CA']` (<https://plaid.com/blog/plaid-expands-presence-in-canada/>).
- **RBC connection type**: RBC and Plaid announced a data-access agreement in June 2022 that was meant to replace credential sharing with an API (<https://www.finextra.com/pressarticle/93056/rbc-connects-with-plaid>). Yet Plaid's current OAuth guide says OAuth connections "are not currently used by financial institutions in Canada" (verified live in <https://plaid.com/docs/link/oauth/index.html.md>, line 55). Treat RBC through Plaid as a credential-plus-MFA connection inside Plaid Link until Plaid's docs say otherwise. Whether the 2022 API ever went live for all RBC clients is (unverified).
- **Access for a hobby developer**: the free Trial plan is open to new US and Canadian teams created on or after 2026-04-15, is described as suited to a hobby project, and allows 10 Production Items that are never returned to the pool. Pay-as-you-go is described as suited to individuals and solo developers, with prices shown only in the dashboard. Source: <https://plaid.com/docs/account/billing/>. Nothing on that page restricts Canadian institutions on Trial; I could not test it (unverified in practice).
- **Products on Trial**: Transactions (with refresh), Balance, Liabilities, Investments, Statements, Identity, Auth, Assets.
- **Re-auth**: Plaid sends `PENDING_DISCONNECT` a week before consent expiry for US/CA Items and moves an Item to `ITEM_LOGIN_REQUIRED` when access lapses; update mode repairs it (same OAuth guide). No Canadian expiry interval is published.
- **Reliability**: PocketSmith publishes per-bank feed outcomes for its Canadian users, dated 2026-02-05 (<https://learn.pocketsmith.com/article/1374-canadian-banks-with-the-best-feeds>):

| Bank | Plaid success / auth-failed | Yodlee success / error / auth-failed |
|---|---|---|
| RBC Royal Bank | 63% / 37% | 46% / 9% / 45% |
| TD Canada Trust | 53% / 47% | 67% / 3% / 30% |
| Scotiabank | 61% / 39% | 54% / 6% / 40% |
| BMO | 73% / 27% | 15% / 7% / 78% |
| CIBC | 3% / 97% | 41% / 6% / 53% |
| National Bank | 59% / 41% | 50% / 13% / 38% |
| Desjardins | 71% / 29% | 50% / 10% / 40% |
| Tangerine | 33% / 67% | 21% / 24% / 55% |
| Simplii | 0% / 100% | 53% / 13% / 33% |
| EQ Bank | 0% / 100% | 13% / 50% / 38% |
| Amex | 70% / 29% | 61% / 5% / 34% |
| PC Financial | 11% / 89% | 0% / 0% / 100% |

  "Auth failed" there means the login or MFA step did not complete. Roughly one RBC sync in three fails on authentication through either aggregator. That is the baseline to design around.
- **Data shape**: `/transactions/sync` with cursor; `amount` is **positive for outflows** (opposite of our convention, flip on ingest), `iso_currency_code`, `pending`, `pending_transaction_id`, `merchant_name`, `name`, `payment_channel`, `personal_finance_category`; up to 24 months of history depending on institution (working knowledge of the Plaid API; check <https://plaid.com/docs/api/products/transactions/> when implementing).
- **Burden**: a Plaid developer account per Open Fin user, the Link widget in the browser, `client_id`/`secret` on the server, webhooks or polling.

### 1.4 Lunch Flow

- A consumer bank-sync broker that routes each region to an aggregator: UK/EU GoCardless, **US & Canada MX/Finicity**, NZ Akahu, Brazil Pluggy, Asia-Pacific Finverse, brokerages SnapTrade. Syncs at least daily. Source: <https://lunchflow.app/docs/>.
- Price for individuals: US$2.92/month or US$34.99/year, two connections included, US$10 per extra connection, 7-day trial. Source: <https://www.lunchflow.app/>.
- Destinations include Actual, Lunch Money, YNAB, Sure, Google Sheets, CSV/OFX export, an MCP server, and a **REST API destination** whose key is created under Destinations → Add Destination → REST API and sent as an `x-api-key` header (third-party description, <https://glama.ai/mcp/servers/jmtrj85nzr>; endpoint paths unverified). Firefly III's Data Importer has a Lunch Flow source (<https://docs.firefly-iii.org/tutorials/data-importer/lunchflow/>).
- A separate "Platform API" for app developers exists but new apps are paused behind a waitlist. Open Fin does not need it; the per-user REST API key is enough, in the same spirit as a SimpleFIN token.
- Canadian institution list: the coverage page loads dynamically and I could not read it. RBC and TD pages exist on a third-party tracker (<https://www.openbankingtracker.com/lunchflow/royal-bank-of-canada>), which is not confirmation (unverified).
- Value to us: a second, independently operated route to the MX/Finicity connectors when SimpleFIN's RBC link is down, and a possible route for institutions SimpleFIN lacks.

### 1.5 Flinks, MX, Yodlee, Finicity, Salt Edge

- **Flinks** (Montreal; majority-owned by National Bank, from working knowledge): no self-serve trial beyond a sandbox; production contracts carry a monthly minimum and a one-year term; public entry prices are $500/month for Connect and $250/month for Enrich (currency not stated). Source: <https://flinks.com/pricing/>, <https://docs.flinks.com/docs/environments>. Not viable for one person.
- **Yodlee (Envestnet)**: RBC signed a direct data-access agreement with Yodlee in June 2022 (<https://www.yodlee.com/company/rbc-and-envestnet-data-and-analytics>). No individual tier. Tiller, a Yodlee customer, stopped troubleshooting Canadian institutions in March 2024 because of failure rates and said in May 2026 it expected another 6–12 months before open banking improved things (<https://community.tiller.com/t/open-banking-arrives-in-canada-will-tiller-re-start-account-connections/34237>).
- **MX** and **Finicity (Mastercard)**: enterprise contracts only. Reachable by an individual only through SimpleFIN or Lunch Flow. TD signed a data-access agreement with Finicity in 2020 (<https://betakit.com/rbc-pens-private-open-banking-partnerships-with-plaid-yodlee/>).
- **Salt Edge**: partner programme for companies; no evidence of an RBC connection or individual access (unverified).

### 1.6 Wealthica, Teller, GoCardless and relays

- **Wealthica**: the consumer app aggregates 150+ Canadian institutions with an investment focus; paid tiers run about $50–250/year and Premium ($150/year) adds Google Sheets/Excel sync of balances, positions and transactions (<https://wealthica.com/pricing>). The developer API is sold through sales with unpublished pricing (<https://wealthica.com/developers/>). No documented personal API key. Out of scope while investments are deferred.
- **Teller**: 7,000+ institutions with US-style ACH features and no mention of Canada (<https://teller.io/>). Treat as US-only (unverified).
- **GoCardless Bank Account Data**: EU/UK and closed to new accounts (`04` §1.5). **Akahu**: New Zealand. **Enable Banking**: Europe. **Pluggy**: Brazil. Actual's provider list confirms SimpleFIN is its only North American option (<https://actualbudget.org/docs/advanced/bank-sync/>).
- **Synci**: a broker that now exposes itself as a SimpleFIN-protocol server, but only names GoCardless and Akahu upstreams (<https://synci.featurebase.app/changelog/connect-your-bank-to-actual-budget-and-simplefin-powered-apps>). Relevant only as evidence that "SimpleFIN protocol" is becoming a de-facto interface: our SimpleFIN client should accept any SimpleFIN-compatible host, not just the Bridge.

### 1.7 Consumer-Driven Banking (Canada's open banking), status at 2026-12-24

- The Consumer-Driven Banking Act received royal assent in March 2026 (Bill C-15 completed the framework); most of it is not yet in force. Source: Osler, 2026-12-02, <https://www.osler.com/fr/articles/rapports/perspectives-juridiques-osler-2026/open-banking-in-canada-the-framework-is-in-place-the-work-begins-now/>.
- Draft Consumer-Driven Banking Regulations were pre-published on 2026-06-27 with comments closing 2026-08-26 (<https://gazette.gc.ca/rp-pr/p1/2026/2026-06-27/html/reg3-eng.html>). Final regulations are not out.
- On 2026-11-20 the Minister designated **FDX** (through a Canadian council) as the technical standards body and **OBSI** as the external complaints body; the **Bank of Canada** supervises participants and keeps the public registry (<https://www.canada.ca/en/department-finance/news/2026/11/canada-takes-next-steps-in-implementing-the-consumer-driven-banking-framework.html>).
- Timeline: implementation is staggered, accreditation first, and is intended to happen within a year of final publication (DLA Piper, <https://www.dlapiper.com/en/insights/publications/2026/08/preparing-for-open-banking-key-takeaways-from-canadas-draft-consumer-driven-banking-regulations>). Osler's reading is that phase 1 (read-only, deposit and payment accounts) could take effect before the end of 2027. No official go-live date exists.
- Draft rules that matter to us: large banks above a retail threshold are mandated; data scope covers deposit, payment, investment and lending accounts; at least **24 months** of data on request; consent lasts up to 12 months; MFA required; no fees to the consumer; 99.5% monthly availability.
- **Individuals cannot plug in directly.** Accreditation is for entities: a Canadian place of business, insurance or equivalent, a C$2,500 application fee and at least C$10,000/year in assessments. A self-hosted app would reach the APIs only through an accredited intermediary. Expect SimpleFIN-style brokers or Plaid to become that intermediary; the `SyncProvider` interface already fits.
- The Act allows a screen-scraping ban but it will not be enforced until further consultation; no deadline (Osler). About nine million Canadians share data through screen scraping today (Finance Canada release above).
- **RBC's position**: bilateral API agreements with Plaid and Yodlee since 2022; the public developer portal (<https://developer.rbc.com/>) offers informational APIs such as branch locator and product catalogues, not personal account data (<https://apis.io/providers/rbc/>, a directory, so treat as a lead). On 2026-10-27 RBC announced it blocks third-party personal AI agents from its authenticated properties, and its Digital Banking Security Guarantee excludes clients who share passwords (<https://www.rbcroyalbank.com/en-ca/my-money-matters/money-academy/cyber-security/understanding-cyber-security/understanding-third-party-ai-agents-and-your-rbc-banking/>). RBC is actively hostile to unsanctioned automation.

### 1.8 Community tools that pull from Canadian banks

| Tool | What it does | How | License / state | Risk |
|---|---|---|---|---|
| "RBC export transactions as CSV" userscript, <https://greasyfork.org/scripts/512540-rbc-export-transactions-as-csv> | Adds This Month / 3 Months / All links inside RBC Online Banking; one CSV per account (`Date,Payee,Notes,Category,Amount`, UTF-8 BOM) | Runs in the user's logged-in tab and calls RBC's internal JSON endpoints with the session XSRF token; "All" asks for 7 years (bank) or 4 years (cards) | MIT, v1.0.1 | Undocumented endpoints; breaks on RBC redesigns; automated access RBC does not sanction |
| "RBC Bank Transactions to CSV" Chrome extension, <https://chromewebstore.google.com/detail/obkoikladhgjkdpanffpoogbobhmegoa> | CSV export | Reads page content | Closed source, 64 users, last update 2025-06 | Unauditable code inside a banking session |
| `mominoes/monarch-import`, <https://github.com/mominoes/monarch-import> | Converts RBC's own CSV for Monarch | Offline file conversion | MIT | None (file-based). Useful as evidence of the RBC column names |
| `smankoo/wealthsimple-export`, <https://github.com/smankoo/wealthsimple-export> | Firefox add-on, exports Wealthsimple activity (`Date,Payee,Memo,Amount`) | Reads the session OAuth token and calls Wealthsimple's GraphQL API | MIT, 5 commits | Same class of risk as the RBC userscript |
| `dashed/wealthsimple-export-transactions`, <https://github.com/dashed/wealthsimple-export-transactions> | Userscript, 9-column CSV | Automates the Activity page DOM | MIT, small | Fragile |
| Budget Exporter (Firefox), <https://addons.mozilla.org/firefox/addon/budget-exporter/> | Desjardins accounts and cards, Koho | In-page export | Details unverified (page did not load) | Unverified |
| `Bizzaro/Teller`, <https://github.com/Bizzaro/Teller> | Parses credit-card **PDF e-statements** (RBC Visa/MC, TD Visa, BMO MC, Amex) to SQLite/CSV | `pdfplumber` + regex, checks opening/closing balance | No license stated; last dated change 2022 | None for ToS (offline); cannot reuse code without a license |
| `Friendseeker/BMODataExporter` | Saved BMO HTML page → CSV | Offline HTML parse | GPL-3.0, last push 2021 | Stale |
| Firefly III `import-configurations/ca`, <https://github.com/firefly-iii/import-configurations/tree/main/ca> | CSV mappings for RBC, TD, CIBC, Scotiabank, Simplii, Tangerine, Desjardins, Wealthsimple, Amex CA, Capital One CA, Questrade | Config only | CC BY-SA 4.0 (verified from the repo's LICENSE) | None. Facts about layouts are reusable; do not copy the JSON files verbatim into an AGPL codebase without attribution |
| `bank2ynab`, <https://github.com/bank2ynab/bank2ynab> | One Canadian entry (TD chequing + Visa) | Config only | MIT | None |

ToS reading: tools that run inside the user's own authenticated browser tab do not hand credentials to anyone, but they still drive undocumented bank endpoints. RBC's October 2026 notice shows it will block automated access it detects. Open Fin should neither bundle nor depend on such tools.

### 1.9 What "reliable" means for RBC

- Every aggregator route to RBC is a login-with-MFA connection today. RBC's two-step verification (push approval in the RBC app, or a code) is the usual break point: a QuickBooks user reports RBC connections dropping after repeated refreshes when the app prompt was not approved (<https://quickbooks.intuit.com/community/other-questions-72/rbc-2fa-affecting-accounts-disconnected-when-bookkeeper-tries-to-update-142526>). Quicken and Simplifi forums show recurring RBC re-authorisation errors (OL-294-A, FDP-102).
- No source gives a fixed re-auth interval for RBC. Budget for "re-approve whenever asked, possibly weekly" (unverified).
- Aggregated RBC data has had quality incidents: Monarch's status page recorded inverted RBC transaction signs after an RBC change in September 2025 (secondary, from a search summary of <https://help.monarch.com/hc/en-us/articles/21805499595156>; the page itself refused my fetch).
- Design consequence: live sync is a convenience layer. File import must stay a first-class, low-friction path, and dedupe must tolerate the same transaction arriving from both.

---

## 2. RBC file exports in detail

### 2.1 Formats and where to find them

- RBC Online Banking (desktop site, not the mobile app) has a download action on the account activity page. Confirmed formats: **CSV** and **QFX** (Quicken). Source: <https://invoicedataextraction.com/blog/rbc-bank-statement-to-excel> (updated 2026-11-18).
- Users also report a plain **OFX** file and a "Quicken" software option (<https://lists.gnucash.org/pipermail/gnucash-user/2022-January/099307.html>). My recollection of the classic download page is a software list of Quicken, QuickBooks (`.qbo`), Microsoft Money (`.ofx`), Sage/Simply Accounting (`.aso`), Makisoft, and Excel CSV, with a choice between "all transactions on file" and "only new since last download" (unverified; labels change between site versions).
- Scope of one download: one account, or all accounts at once. CSV keeps every account in **one file**, distinguished by two leading columns.
- PDF eStatements are kept for up to 7 years and are the only bank-side source for older history.

### 2.2 CSV layout

Header row (three independent sources agree on names and order: the `monarch-import` code reads these column names, Firefly III's RBC config maps eight columns in this order, and two converter guides list them):

```
"Account Type","Account Number","Transaction Date","Cheque Number","Description 1","Description 2","CAD$","USD$"
```

| # | Column | Meaning | Notes |
|---|---|---|---|
| 1 | Account Type | Product family: `Chequing`, `Savings`, `Visa`, `MasterCard` | Exact value spellings unverified |
| 2 | Account Number | Transit-account for deposit accounts (`01234-1234567`), card number for cards | Use as the routing key to an Open Fin account; store only a hash plus last four digits |
| 3 | Transaction Date | Month-first, `M/D/YYYY` | Firefly parses with `n/j/Y` (no leading zeros); `monarch-import` uses `%m/%d/%Y`. Accept both |
| 4 | Cheque Number | Cheque serial, usually empty | Map to `checkNumber` |
| 5 | Description 1 | Deposit accounts: the transaction-type label. Cards: the merchant line | |
| 6 | Description 2 | Deposit accounts: the counterparty or reference. Cards: often empty | Payee = D2 when present, otherwise D1 |
| 7 | CAD$ | Signed amount when the account is in Canadian dollars | Negative = money leaving. Card purchases are negative too |
| 8 | USD$ | Signed amount when the account is in US dollars | Exactly one of columns 7 and 8 is filled per row |

- French-profile downloads use French headers. Firefly's RBC readme lists them as Type de compte, Numéro du compte, Date de l'opération, Numéro du chèque, Description 1, Description 2, CAD, USD (<https://github.com/firefly-iii/import-configurations/blob/main/ca/rbc/readme.md>). Exact French spellings and whether `$` is kept are unverified, so detect French files by position and by the two fixed strings `Description 1` and `Description 2`.
- No running balance, no transaction id, no pending flag, no posting-vs-transaction date pair.
- Encoding: RBC's own Excel guide tells users to import as UTF-8 (<https://www.rbcroyalbank.com/bcrms/CSV-user-guide.pdf>). Whether a BOM is present is unverified; strip one if found. Fall back to Windows-1252 if UTF-8 decoding fails.
- Quoting and trailing commas vary between reports (unverified). Parse leniently: ignore empty trailing fields, trim whitespace inside fields.
- Excel damage: account numbers lose leading zeros and long card numbers turn into scientific notation if the user opened and re-saved the file. Detect `E+` in column 2 and warn.

Synthetic sample (`fixtures/ca/rbc-multi.csv`):

```csv
"Account Type","Account Number","Transaction Date","Cheque Number","Description 1","Description 2","CAD$","USD$"
Chequing,01234-1234567,12/1/2026,,"Payroll Deposit","NORTHWIND LTD",2450.00,
Chequing,01234-1234567,12/2/2026,,"e-Transfer sent","JORDAN A K7P2QX",-85.00,
Chequing,01234-1234567,12/2/2026,,"Contactless Interac purchase - 4410","MAPLE GROCER",-64.27,
Chequing,01234-1234567,12/3/2026,,"Online Banking payment - 7781","CITY HYDRO",-120.55,
Chequing,01234-1234567,12/3/2026,,"Contactless Interac purchase - 4410","MAPLE GROCER",-64.27,
Chequing,01234-1234567,12/5/2026,1042,"Cheque - 1042",,-300.00,
Chequing,01234-1234567,12/15/2026,,"Misc Payment","ACME INSURANCE",-48.10,
Chequing,01234-1234567,12/17/2026,,"e-Transfer - Autodeposit","SAM LEE R3T9MB",40.00,
Chequing,01234-1234567,12/18/2026,,"Monthly fee",,-11.95,
Savings,01234-7654321,12/4/2026,,"Online Banking transfer - 2290",,500.00,
Savings,04321-4001234,12/9/2026,,"Deposit interest",,,1.12
Visa,4510123412341234,12/6/2026,,"CAFE BOREAL TORONTO ON",,-5.75,
Visa,4510123412341234,12/8/2026,,"PAYMENT - THANK YOU / PAIEMENT - MERCI",,250.00,
Visa,4510999912345678,12/10/2026,,"HARBOR BOOKS SEATTLE WA",,,-23.40
```

The two identical `MAPLE GROCER` rows on different days and any two identical rows on the same day must both survive; `04` §2.5 rule 3 (content hash with occurrence index) handles that.

### 2.3 History depth, pending, cadence

- Deposit accounts: the download reaches roughly the last 90–120 days. Credit cards: only back to the last statement. Source: `monarch-import` README. Other guides say 90–180 days. RBC publishes no figure.
- Downloads contain only items **posted as of the last business day**. "Authorized" (pending) card items are absent.
- Practical cadence to avoid gaps: download at least twice a month with "all transactions on file", and for cards make sure one download falls between each statement date and the next. The overlap is harmless because of dedupe.
- The on-screen history is longer than the download (the userscript in §1.8 asks the same backend for 4–7 years), but that path is not sanctioned.
- Migration backfill for this owner: the fastest source of multi-year history is an export from the finance app being replaced, then RBC files going forward.

### 2.4 OFX / QFX

- Structure is standard OFX 1.x SGML (`04` §2.1): `BANKMSGSRSV1` for deposit accounts, `CREDITCARDMSGSRSV1` for cards, `CURDEF` of `CAD` or `USD`, `LEDGERBAL` present. Multi-account downloads put several `STMTTRNRS` blocks in one file (unverified for RBC; standard practice).
- **FITID stability is unverified.** Quicken Canada users report duplicate transactions on repeated RBC downloads, with RBC support advising them to narrow the date range, and one report of an RBC Mastercard's currency flipping from CAD to USD in the file (search summaries of <https://community.quicken.com/discussion/comment/20536989>; the forum is behind a login). First task with a real file: download the same range twice and diff the FITIDs.
- Until proven stable, import RBC OFX with FITID as the first key **and** always run the fuzzy match, which `04` already specifies.
- OFX is still preferable to CSV when available: it carries `CURDEF`, `ACCTID`, `ACCTTYPE`, a balance anchor, and a date range, and it has no Excel-damage risk.

Synthetic sample (`fixtures/ca/rbc-chequing.qfx`):

```
OFXHEADER:100
DATA:OFXSGML
VERSION:102
SECURITY:NONE
ENCODING:USASCII
CHARSET:1252
COMPRESSION:NONE
OLDFILEUID:NONE
NEWFILEUID:NONE

<OFX><SIGNONMSGSRSV1><SONRS><STATUS><CODE>0<SEVERITY>INFO</STATUS>
<DTSERVER>20261224120000[-5:EST]<LANGUAGE>ENG<INTU.BID>00000</SONRS></SIGNONMSGSRSV1>
<BANKMSGSRSV1><STMTTRNRS><TRNUID>1<STATUS><CODE>0<SEVERITY>INFO</STATUS>
<STMTRS><CURDEF>CAD
<BANKACCTFROM><BANKID>900000100<ACCTID>012341234567<ACCTTYPE>CHECKING</BANKACCTFROM>
<BANKTRANLIST><DTSTART>20261201<DTEND>20261223
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261201120000[-5:EST]<TRNAMT>2450.00<FITID>90000010020261201C0001<NAME>Payroll Deposit<MEMO>NORTHWIND LTD</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261202120000[-5:EST]<TRNAMT>-85.00<FITID>90000010020261202D0001<NAME>e-Transfer sent<MEMO>JORDAN A K7P2QX</STMTTRN>
<STMTTRN><TRNTYPE>POS<DTPOSTED>20261202120000[-5:EST]<TRNAMT>-64.27<FITID>90000010020261202D0002<NAME>Contactless Interac purchase - 4<MEMO>MAPLE GROCER</STMTTRN>
<STMTTRN><TRNTYPE>CHECK<DTPOSTED>20261205120000[-5:EST]<TRNAMT>-300.00<FITID>90000010020261205D0001<CHECKNUM>1042<NAME>Cheque - 1042</STMTTRN>
</BANKTRANLIST>
<LEDGERBAL><BALAMT>3141.59<DTASOF>20261223120000[-5:EST]</LEDGERBAL>
</STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>
```

Notes: `NAME` is capped at 32 characters in OFX 1.x, so the type label can be truncated and the useful payee sits in `MEMO` (the "prefer MEMO when NAME is generic" rule from `04` matters for RBC). `BANKID`, `INTU.BID` and the FITID pattern here are invented placeholders.

### 2.5 Pitfalls checklist for the RBC importer

1. One file, many accounts: split rows by `(Account Type, Account Number)` and route each group to its mapped Open Fin account; ask once, remember the mapping.
2. One file, two currencies: read the amount from whichever of `CAD$`/`USD$` is non-empty; refuse a row with both filled.
3. Identical rows are common (two coffees, two transit fares): never dedupe within a file by content alone.
4. Type label in Description 1 for bank accounts, merchant in Description 1 for cards: the payee rule differs by account kind.
5. No pending rows in files, pending rows in aggregator feeds: the pending-to-posted matcher must work across sources.
6. Card downloads only reach the last statement: surface "last imported through" per account and nag when a card's gap risk is near.
7. Dates carry no time and no posted/transaction distinction; aggregator dates may differ by a day or two. Keep the ±7-day fuzzy window.
8. French headers and the French institution entry are the same data with different labels.

---

## 3. Other institutions

### 3.1 What each bank offers

Confidence column: **C** = positions confirmed by a community config; **S** = secondary source only; **U** = unverified working knowledge. A real file from the owner or a contributor must confirm every **S**/**U** row before its preset is marked stable.

| Institution | Formats offered | CSV shape | Conf. | Quirks |
|---|---|---|---|---|
| TD Canada Trust (EasyWeb) | CSV "Spreadsheet", Quicken/QuickBooks/Money variants | **No header.** 5 columns: date `MM/DD/YYYY`, description, withdrawal, deposit, running balance. File `accountactivity.csv` | C | Fixed-width descriptions padded with runs of spaces. Periods of 30/60/90/120 days or one month. Same layout for TD Visa per bank2ynab; some cards PDF-only. Sources: bank2ynab, Firefly, <https://beancount.io/tools/csv-to-beancount/td-canada-trust> |
| Scotiabank | New site: QBO and QFX per statement period documented; CSV/Excel reported by users | Legacy chequing, no header: date `M/D/YYYY`, signed amount, dash, type, description. Legacy card, no header: date, description, signed amount. Newer export has a header along the lines of `Filter,Date,Description,Sub-description,Status,Type of Transaction,Amount,Balance` with ISO dates | C (legacy), U (new) | Two different column orders by account type. History from 2018 on screen; statements 24 months, archive 7 years. Source: Firefly, <https://invoicedataextraction.com/blog/scotiabank-statement-to-excel> |
| BMO | CSV, Quicken, QuickBooks, Simply Accounting, Money for deposit and Mastercard accounts | Bank: `First Bank Card,Transaction Type,Date Posted,Transaction Amount,Description`; single signed amount; date `YYYYMMDD`. Card: `Item #,Card #,Transaction Date,Posting Date,Transaction Amount,Description`, purchases positive | S, U | A preamble line ("Following data is valid as of …") and a blank line may precede the header; some exports have no header. Loans and mortgages not downloadable. Sources: <https://bmo.com/olbb/help-centre/en/my-accounts/bank-account/account-details.html>, <https://ledgerbridge-2ja.pages.dev/convert/bmo-bank-of-montreal> |
| CIBC | CSV, OFX/QFX | **No header.** date `YYYY-MM-DD`, description, debit, credit; cards add a fifth column with the masked card number | C | Debit and credit are both positive numbers in separate columns |
| National Bank | CSV; QBO/OFX/QFX for accounting software | Likely semicolon-delimited with header `Date;Description;Category;Debit;Credit;Balance` | U | Up to 25 months and 10,000 rows per CSV (secondary, <https://invoicedataextraction.com/blog/releve-banque-nationale-excel>). French number format possible |
| Desjardins (AccèsD) | "CSV Accentué" from Relevés; OFX | **No header.** 14 columns: caisse/account name, account number, account type code, date `YYYY/MM/DD`, sequence number, description, (cheque), debit, credit, …, balance | C | One file per month; users concatenate months. Likely Windows-1252/Latin-1 ("accentué"). Account identity in columns 1–2 allows multi-account routing |
| Tangerine | QFX, Microsoft Money (OFX), Excel CSV | Header `Date,Transaction,Name,Memo,Amount`; date `M/D/YYYY`; single signed amount | C + S | Website only, not the app. `Transaction` holds a type word; `Name` is the payee. Reports that Tangerine FITIDs repeat, so OFX can drop real rows. Source: <https://www.tangerine.ca/en/faq/how-do-i-download-transactions> |
| Simplii | CSV, OFX/QFX | Header, 4 columns: date `MM/DD/YYYY`, description, funds out, funds in (header text approximately `Date, Transaction Details, Funds Out, Funds In`, with spaces after commas) | C (positions), U (names) | CIBC back end. Trim header cells before matching |
| EQ Bank | Statements as PDF; CSV export unconfirmed | If present: `Transfer date,Description,Amount,Balance`, dates like `24 DEC 2026`, amounts with `$` | U | No official export documentation found. Treat as generic-CSV until a file is seen |
| Wealthsimple (chequing/Cash) | Monthly statement CSV; "custom activity statement" CSV named `chequing-activities-<date>.csv` | Header, 5 columns: date `YYYY-MM-DD`, transaction code, description, signed amount, balance (header approximately `date,transaction,description,amount,balance`) | C (positions), U (names) | Transaction codes such as `AFT_IN`, `E_TRFOUT`, `SPEND`, `INT` (unverified). Newer activity CSV adds payee columns; layout unverified. Statements only from 2023-09 |
| Amex Canada | CSV, Excel; QFX/OFX reported | Legacy, **no header**: date `MM/DD/YYYY`, reference, amount, description, extra detail. Newer Excel/CSV has a header along the lines of `Date,Date Processed,Description,Cardmember,Amount,Foreign Spend Amount,Commission,Exchange Rate,Merchant,…` with dates like `24 Dec 2026` | C (legacy), U (new) | **Charges are positive.** Flip. The reference column is a usable external id |
| PC Financial (Mastercard, PC Money) | CSV; QFX | Header approximately `"Description","Type","Card Holder Name","Date","Time","Amount"`; date `MM/DD/YYYY`; purchases negative | U | Past reports of reversed `TRNAMT` signs in QFX. Export covers everything the site still holds. Source: <https://www.pcfinancial.ca/en/learning-hub/faqs/managing-your-account/can-i-download-my-pc-financial-mastercard-transactions-to-a-file-that-can-be-used-with-third-party-software> (fetch refused; search summary) |
| Rogers Bank | CSV or OFX, one month at a time | Wide header (dates, reference number, activity type, status, card number, merchant name/city/province/country/postal code, amount, rewards, name on card) | U | CSV includes pending authorisations and holds; one label (`Purchase`) is used for both charges and cashback credits; foreign amounts may differ from the statement. Source: Rogers community forum threads |
| Capital One Canada | CSV; QFX/QBO reported mislabeled | Header, 7 columns: transaction date `YYYY-MM-DD`, posted date, card number, description, category, debit, credit | C (positions) | Bank-assigned category column: import as a hint, never as the category |
| Koho, Neo | In-app statements; third-party exporters | Unknown | U | Use generic CSV mapping |

### 3.2 Import-profile schema

```ts
interface ImportProfile {
  id: string;                         // 'ca.rbc.csv'
  institution: string;
  accountKinds: Array<'depository' | 'credit'>;
  stability: 'confirmed' | 'community' | 'unverified';
  detect: {
    headerAll?: string[];             // every string must appear in the header row (case/space/accents normalised)
    headerAlt?: string[][];           // alternative header sets (French, new/old layouts)
    shape?: {                         // for headerless files
      columns: number | [min: number, max: number];
      dateColumn: number; dateFormats: string[];
      numeric?: number[]; emptyOrNumeric?: number[]; pattern?: Record<number, string>;
    };
    filename?: string;                // weak hint only, e.g. '^accountactivity'
    preamble?: string;                // regex for junk lines before the header
  };
  csv: { delimiter: ',' | ';' | 'auto'; hasHeader: boolean; encoding: 'utf-8' | 'windows-1252' | 'auto' };
  date: { column: number | string; formats: string[] };
  amount:
    | { kind: 'signed'; column: number | string; negate?: boolean }
    | { kind: 'debitCredit'; debit: number | string; credit: number | string }
    | { kind: 'perCurrency'; columns: Record<string, number | string> };
  payee: Array<number | string>;      // first non-empty wins
  memo?: Array<number | string>;
  externalId?: number | string;
  checkNumber?: number | string;
  accountKey?: Array<number | string>; // multi-account files: route rows by this tuple
  balance?: number | string;           // running balance, used only as a sanity check
  bankCategoryHint?: number | string;
}
```

Detection order: exact header match → alternative header match → shape match on the first 20 rows → saved per-account mapping (header hash, `04` §2.5) → generic wizard. A shape match is a guess: show the detected profile name and a preview before committing, and let the user override. When two headerless profiles match, prefer the one tied to the institution of the target account.

### 3.3 Preset table

| Profile id | Detect | Header | Delim / encoding | Date | Amount | Payee ← | Other | Stability |
|---|---|---|---|---|---|---|---|---|
| `ca.rbc.csv` | `headerAll: Description 1, Description 2` + 8 columns; alt: French header | yes | `,` / utf-8 → 1252 | col 3 `M/D/YYYY` | `perCurrency {CAD: 7, USD: 8}` | 6, then 5 | `accountKey [1,2]`, `checkNumber 4`, memo 5 | community |
| `ca.td.csv` | shape: 5 cols, date col 1 `MM/DD/YYYY`, cols 3–4 empty-or-numeric and mutually exclusive, col 5 numeric; filename `^accountactivity` | no | `,` / auto | col 1 | `debitCredit {3, 4}` | 2 (collapse space runs) | `balance 5` | community |
| `ca.cibc.csv` | shape: 4–5 cols, date col 1 `YYYY-MM-DD`, cols 3–4 empty-or-numeric, col 5 matches `^\d{4}\*+\d{4}$` when present | no | `,` / auto | col 1 | `debitCredit {3, 4}` | 2 | col 5 → card last four | community |
| `ca.simplii.csv` | header has 4 cells containing `funds out` and `funds in` | yes | `,` / auto | col 1 `MM/DD/YYYY` | `debitCredit {3, 4}` | 2 | trim header cells | community |
| `ca.scotia.legacy-bank.csv` | shape: 5 cols, date col 1 `M/D/YYYY`, col 2 numeric, col 3 `-` or empty | no | `,` / auto | col 1 | `signed 2` | 5 | memo 4 | community |
| `ca.scotia.legacy-card.csv` | shape: 3 cols, date col 1, col 3 numeric | no | `,` / auto | col 1 `M/D/YYYY` | `signed 3` | 2 | confirm sign on preview | community |
| `ca.scotia.csv` | `headerAll: Sub-description, Type of Transaction` | yes | `,` / auto | `Date` ISO | `signed Amount` | `Description` | memo `Sub-description`; skip rows with pending status | unverified |
| `ca.bmo.bank.csv` | `headerAll: First Bank Card, Date Posted`; preamble `^Following data is valid` | yes (maybe none) | `,` / auto | `Date Posted` `YYYYMMDD` | `signed Transaction Amount` | `Description` | memo `Transaction Type` | unverified |
| `ca.bmo.card.csv` | `headerAll: Item #, Card #, Posting Date` | yes | `,` / auto | `Transaction Date` `YYYYMMDD` | `signed`, `negate: true` | `Description` | | unverified |
| `ca.nbc.csv` | `headerAll: Date, Description, Debit, Credit` with `;` delimiter | yes | `;` / auto | `Date` (`YYYY-MM-DD` or `DD/MM/YYYY`, sample-detect) | `debitCredit` | `Description` | French decimal comma possible; bank category hint | unverified |
| `ca.desjardins.csv` | shape: 14 cols, date col 4 `YYYY/MM/DD`, cols 8–9 empty-or-numeric | no | `,` / windows-1252 | col 4 | `debitCredit {8, 9}` | 6 | `accountKey [1,2]`, `balance 14` | community |
| `ca.tangerine.csv` | header exactly `Date,Transaction,Name,Memo,Amount`; alt first cell `Transaction date` | yes | `,` / auto | col 1 `M/D/YYYY` | `signed 5` | 3 | memo 4, type 2 | community |
| `ca.eq.csv` | `headerAll: Transfer date, Description, Amount, Balance` | yes | `,` / auto | `DD MMM YYYY` | `signed`, strip `$` and `,` | `Description` | | unverified |
| `ca.wealthsimple.csv` | header lowercased equals `date,transaction,description,amount,balance` | yes | `,` / utf-8 | col 1 `YYYY-MM-DD` | `signed 4` | 3 | type code 2, `balance 5` | community |
| `ca.amex.legacy.csv` | shape: 5–6 cols, date col 1 `MM/DD/YYYY`, col 2 starts with `Reference`, col 3 numeric | no | `,` / auto | col 1 | `signed 3`, `negate: true` | 4 | `externalId 2`, memo 5 | community |
| `ca.amex.csv` | `headerAll: Date Processed, Cardmember, Amount` | yes | `,` / auto | `Date` `DD MMM YYYY` | `signed`, `negate: true` | `Description` | memo `Merchant`, foreign amount to memo | unverified |
| `ca.pcfinancial.csv` | `headerAll: Card Holder Name, Type, Time, Amount` | yes | `,` / auto | `Date` `MM/DD/YYYY` | `signed Amount` (confirm sign on preview) | `Description` | type `Type` | unverified |
| `ca.rogers.csv` | `headerAll: Merchant Name, Activity Type, Reference Number` | yes | `,` / auto | posted date, fallback transaction date | `signed`, strip `$`, sign by activity type | `Merchant Name` | `externalId Reference Number`; pending by status column | unverified |
| `ca.capitalone.csv` | `headerAll: Transaction Date, Posted Date, Debit, Credit` | yes | `,` / auto | col 1 `YYYY-MM-DD` | `debitCredit {6, 7}` | 4 | `bankCategoryHint 5`, card last four from 3 | community |
| `generic.csv` | fallback | detect | detect | sample-detect; **day-first ties resolve to month-first only if the account's institution is a known month-first bank, else ask** | wizard | wizard | saved per account | n/a |

Sign self-check for every profile with `negate` or "confirm on preview": if the target account is a liability and more than about 70% of rows would be inflows after mapping, flag the sign as probably inverted (`04` §2.5 already calls for this).

OFX/QFX needs no per-bank profile, only per-bank flags: `fitidUnstable` (use fuzzy first for Tangerine; RBC until tested), `negateAmounts` (PC Financial files that arrive reversed), `preferMemoAsPayee` (RBC).

---

## 4. Canadian specifics for the data model

### 4.1 CAD and USD side by side, without FX

- `accounts.currency` is mandatory and immutable after the first transaction. Default `CAD`. RBC clients commonly hold a US-dollar chequing or savings account and a US-dollar Visa alongside CAD accounts, and one RBC CSV can contain both.
- An amount is always in its account's currency. Never add minor units across currencies.
- Reports: group by currency by default and show one total per currency. Offer a "convert to CAD" toggle that is off until rates exist. Net worth needs a rate; spending reports can stay per-currency.
- Rates when wanted: the Bank of Canada Valet API is free and keyless. `GET https://www.bankofcanada.ca/valet/observations/FXUSDCAD/json?recent=2` returned the daily average USD/CAD rate (1.4339 for 2026-12-24) (**verified live**). Store in `exchange_rates(from, to, date, rate, source)` as planned in `04` D14. Rates are published on business days only: carry the last one forward.
- Cross-currency transfers (CAD chequing → USD savings) produce two rows with different magnitudes. The transfer matcher must pair on opposite signs, different currencies, dates within about 4 days, and an implied rate within a tolerance band (for example ±5% of the stored daily rate when one exists; otherwise suggest only, never auto-link). The `transfers` row should record `implied_rate`.
- Foreign purchases on a CAD card post in CAD with the 2.5% conversion fee folded in; the original foreign amount appears only as text in some feeds. Keep it in `raw`/memo; do not model per-transaction foreign amounts in v1.
- Formatting: `Intl.NumberFormat('en-CA', {style:'currency', currency})` renders `$1,234.56` for CAD and `US$1,234.56` for USD; `fr-CA` renders `1 234,56 $`. Parsing must accept both conventions, including non-breaking and narrow non-breaking spaces as thousands separators.

### 4.2 Interac e-Transfer

- An e-Transfer is a person-to-person or person-to-business payment addressed by email or phone. In bank descriptions the counterparty is a **person or business name, often truncated, followed by a short reference code**; the email/phone never appears.
- Patterns seen for RBC on sample statements: `e-Transfer sent <NAME> <REF>` and `e-Transfer - Autodeposit <NAME> <REF>`. Other banks use forms such as `SEND E-TFR`, `E-TRANSFER`, `INTERAC ETRNSFR SENT/RECVD`, `Interac e-Transfer From:`/`To:`, and French `Virement Interac` (bank-by-bank spellings unverified).
- Model consequences:
  1. Add a transaction `channel` (or reuse `kind`) value `etransfer`, detected by regex at normalisation. Reports can then show "e-Transfers" as a slice, and rules can target it.
  2. The payee is the person. Extract `<NAME>`, strip the trailing reference token (`[A-Z0-9]{6,12}` at the end), and title-case. Keep the reference in `memo`.
  3. The same person appears with spelling and truncation variants. Payee aliases (already in `04` D9) need prefix matching.
  4. e-Transfers are not transfers between the user's own accounts unless both sides are tracked. Do not classify them as `kind = transfer` by default. Category is unknown by nature (rent, splitting a bill, a gift), so mark as needs-review unless a per-payee rule exists.
  5. e-Transfer fees appear as separate small rows; a seeded rule can categorise them as bank fees.
- Seeded detector: `/\b(e-?transfer|e-?tfr|etrnsfr|virement interac|interac e-?transfer)\b/i`.

### 4.3 Pre-authorized debits and direct deposits

- Recurring pulls by billers (insurance, utilities, gym, mortgage, loan) and pushes (payroll, government benefits) travel over Payments Canada's AFT rails. RBC states that the recipient's statement shows the originator's short name plus a description derived from the Payments Canada transaction code (<https://rbcroyalbank.com/ach/cid-212525.html>).
- So Description 1 carries a **generic class label** (`Misc Payment`, `Payroll Deposit`, `Insurance`, `Mortgage`, `Utility Bill Pmt`, `Loan`, `Investment`, and similar) and Description 2 carries the **originator short name** (15 characters or so, upper case, abbreviated).
- Model consequences: treat the class label as a category hint and recurring-series hint, never as the payee; PADs are the best seed for recurring detection (fixed day of month, stable originator); payroll deposits seed income series.
- Federal benefits and tax refunds arrive with originator names such as `CANADA`, `CANADA FED`, `GST`, `CPP`, `EI`, `CRA` (unverified spellings). Seed income rules for them.

### 4.4 RBC description patterns for payee cleanup

From sample statements and working knowledge; confirm against the owner's real data before freezing rules.

| Description 1 pattern | Description 2 | Cleanup |
|---|---|---|
| `Contactless Interac purchase - NNNN` / `Interac purchase - NNNN` / `Visa Debit purchase - NNNN` | Merchant | Payee = D2; strip `- NNNN` (last digits of the client card); channel = card |
| `Online Banking payment - NNNN` | Biller short name | Payee = D2; kind = bill payment; if the biller is one of the user's own cards, propose a transfer |
| `Online Banking transfer - NNNN` / `Online transfer sent/received` | empty or reference | kind = transfer candidate |
| `e-Transfer sent` / `e-Transfer - Autodeposit` / `e-Transfer received` | Name + reference | §4.2 |
| `Misc Payment`, `Insurance`, `Mortgage`, `Utility Bill Pmt`, `Loan payment`, `Investment` | Originator | §4.3 |
| `Payroll Deposit` | Employer | Income |
| `ATM withdrawal - XXNNNNNN` / `ATM deposit` | empty | Payee = "Cash"; kind = cash |
| `Monthly fee`, `Multiproduct rebate`, `Deposit interest`, `Overdraft interest`, `INTERAC e-Transfer fee` | empty | Payee = RBC; category bank fees or interest |
| `Cheque - NNNN` | empty | checkNumber from the suffix |
| Card rows: `MERCHANT NAME CITY PR` | empty | Strip trailing city + two-letter province/state; strip processor prefixes (`SQ *`, `TST*`, `PAYPAL *`, `AMZN Mktp CA*…`, `UBER* `); strip trailing store numbers (`#1234`) |
| `PAYMENT - THANK YOU / PAIEMENT - MERCI` | empty | Card-payment leg of a transfer; pair with the chequing-side `Online Banking payment` |

Normalisation pipeline for matching (never for display of the original): Unicode NFKD and strip accents → upper-case → collapse whitespace → drop processor prefixes → drop trailing `CITY PR` and store numbers → drop trailing reference tokens. Always keep `original_description` byte-for-byte.

### 4.5 Credit card statement cycles

- Canadian cards bill monthly with a statement date and a payment due date at least 21 days later (the federal minimum interest-free grace period; working knowledge, confirm against FCAC before putting it in UI copy).
- Add to credit accounts: `statement_close_day` (1–31), `payment_due_day`, optional `credit_limit_minor`. Useful for: "current cycle" spending views, expected card-payment occurrences in the recurring engine, and the RBC-specific warning that a card download only reaches the last statement (§2.3).
- The card payment shows up twice (outflow on chequing, inflow on the card), usually one to three days apart: a standard transfer pair, excluded from spending.
- Rewards redemptions, cashback credits and annual-fee rebates are inflows on a liability account that are not payments. Do not auto-link them as transfers.

### 4.6 Bilingual descriptors

- Institutions expose English and French variants of the same export (RBC headers; SimpleFIN's separate "(Français)" entries; Desjardins and National Bank default to French).
- Header matching must be accent-insensitive and synonym-aware. Add French synonyms to the generic detector from `04` §2.5: `date|date de l'opération|date de transaction|date d'inscription`, `montant`, `débit|retrait`, `crédit|dépôt`, `description|libellé`, `solde`, `numéro du compte`, `type de compte`, `numéro du chèque`, `catégorie`.
- Descriptor vocabulary for seeded rules: `achat` (purchase), `retrait` (withdrawal), `dépôt` (deposit), `virement` (transfer), `paiement de facture` (bill payment), `frais mensuels` (monthly fee), `intérêts` (interest), `paie` (payroll), `remboursement` (refund).
- Some strings are bilingual in one line (`PAYMENT - THANK YOU / PAIEMENT - MERCI`). Match on either half.
- Encoding: French exports are where Windows-1252 versus UTF-8 goes wrong. Decode as UTF-8 with `fatal: true`, fall back to Windows-1252, and show the preview before commit so mojibake is visible.
- Numbers: `1 234,56` with a (narrow) non-breaking space, a decimal comma and often a `;` delimiter. The number-format detector from `04` §2.4 covers it; make sure `;`-delimited files do not get comma-split first.
- Dates: Canada officially prefers `YYYY-MM-DD`, but bank exports use all of `M/D/YYYY`, `DD/MM/YYYY`, `YYYYMMDD`, `YYYY/MM/DD`, `DD MMM YYYY`. The generic detector must not default to month-first for a Canadian user without evidence; presets remove the guesswork for known banks.

---

## 5. Recommendation for Open Fin

### (a) Build first: RBC by file, with almost no friction

1. `ca.rbc.csv` preset: multi-account split by `(Account Type, Account Number)`, per-currency amount column, French header variant, lenient parsing, Excel-damage warning.
2. OFX/QFX import with multi-statement files, `preferMemoAsPayee`, and fuzzy matching always on until RBC FITIDs are proven stable.
3. **Account routing memory**: the first time an account key (CSV account number, OFX `ACCTID`) is seen, ask which Open Fin account it belongs to or create one with the right currency and kind; afterwards route silently.
4. Per-account "imported through" date with a staleness nudge (14 days for bank accounts; statement-cycle-aware for cards).
5. Seeded RBC payee-cleanup and e-Transfer/PAD detectors from §4.
6. One-time history backfill from the app being replaced, then RBC files forward.

This alone makes the owner's routine "download all accounts, drop the file" in under a minute, twice a month, with no third party involved.

### (b) Live sync behind `SyncProvider`

1. **SimpleFIN Bridge** (already the planned adapter). It lists RBC bank accounts, RBC credit cards, and 13 of the other 17 institutions checked. The owner must:
   1. Create a SimpleFIN Bridge account at <https://beta-bridge.simplefin.org/> and subscribe (US$15/year).
   2. Link "Royal Bank of Canada" and, separately, "Royal Bank of Canada Credit Card" (English entries unless the profile is French), approving RBC's two-step prompt.
   3. Create an app connection, copy the Setup Token, paste it into Open Fin once.
   4. Map each discovered account to an Open Fin account (currency comes from the feed; kind is chosen by the user).
2. **Lunch Flow** as the second adapter (REST API key, US$34.99/year for two connections). Same normalised output; useful when the SimpleFIN RBC connector is broken, and a hedge against a single broker.
3. **Plaid** third, for owners willing to register a developer team: free Trial with 10 Items, Canadian teams eligible. Remember the sign flip and the permanent Item cap.
4. Requirements on every adapter: surface provider errors per connection with a "re-authenticate at provider" link; never treat a failed sync as "no new transactions"; store raw payloads; pending rows on; cross-source dedupe with file imports.
5. Keep the interface ready for an accredited Consumer-Driven Banking intermediary in 2027–2028; nothing to build now.

### (c) Fallback: watched import folder

- A configurable inbox directory (for example `~/OpenFin/inbox`), watched by the server process (`fs.watch` plus a periodic rescan, wait for the file size to settle).
- For each file: hash it (skip exact re-drops) → sniff type (OFX header, CSV) → detect profile → route rows by account key → run the standard normalise/rules/dedupe pipeline.
- Auto-commit only when all hold: profile stability is not `unverified`, every account key is already mapped, zero invalid rows, and the sign self-check passes. Otherwise park the batch in "needs review" with the same preview UI as manual import.
- Move handled files to `processed/YYYY-MM/` (or delete, by setting) and failures to `failed/` with a sidecar reason. Each batch stays undoable.
- Point the browser's download location for the bank site at the inbox and the loop is: log in, click download, done. Add drag-and-drop anywhere in the app and a mobile-friendly upload for the same pipeline.

### (d) Avoid

1. **Storing bank credentials or automating the RBC login** (headless browser, scripted scraping, an AI agent driving online banking). RBC blocks automated agents, its security guarantee excludes shared passwords, and MFA makes it brittle anyway.
2. **Calling RBC's or Wealthsimple's internal web APIs** from Open Fin or bundling a userscript/extension that does. Mention such tools in docs at most as "use at your own risk; output can be imported as CSV".
3. **Flinks, Yodlee, MX, Finicity, Salt Edge directly**: contracts and minimums built for companies.
4. **Promising reliable Canadian live sync.** One in three RBC aggregator syncs fails on authentication in published data. Market live sync as optional.
5. **Waiting for open banking.** No go-live date, read access no earlier than late 2027, and individuals will still need an accredited intermediary.
6. **Copying community config files or unlicensed code.** Layout facts are free to use; Firefly's configs are CC BY-SA, `Bizzaro/Teller` has no license.
7. **PDF statement parsing in v1.** High effort, per-bank regexes, only needed for deep history that a one-time migration export already covers.

---

## 6. Open items and unverified claims

- Real RBC files are needed to settle: header quoting and trailing commas, BOM, exact `Account Type` values, French header spellings, credit-card sign, Description 2 content for foreign purchases, multi-statement OFX layout, and **FITID stability** (download the same range twice and diff).
- RBC's current download menu (format names, "new since last download" option) and the exact history window per account type.
- Whether Plaid's Trial plan reaches RBC without extra approval, and whether RBC via Plaid is API-based or credential-based for end users today (the 2022 press release and Plaid's current OAuth guide disagree).
- SimpleFIN and Lunch Flow reliability for RBC specifically; first-link history depth; re-auth frequency.
- Lunch Flow REST endpoint paths, rate limits and JSON fields (only a third-party description found).
- Header names and layouts marked S/U in §3.1: Scotiabank's new export, BMO, National Bank, EQ Bank, PC Financial, Rogers Bank, newer Amex and Wealthsimple files; whether Simplii, Wealthsimple and Capital One Canada header spellings match the positions confirmed by Firefly's configs.
- e-Transfer and PAD description spellings at banks other than RBC; federal benefit originator names.
- The 21-day grace-period statement in §4.5.
- Final Consumer-Driven Banking Regulations: publication date, the list of mandated banks, phase dates, and whether a retail-facing intermediary will offer individual access.
