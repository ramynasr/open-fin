# 03 — Dashboard, Reports, Investments, Net Worth, Alerts, Settings, Navigation

Research date: 2026-12-24. Scope: functional behavior of Quicken Simplifi (web first, mobile where it differs), written as a behavior spec for SimplyOpen. Everything here is paraphrased from public help pages, plus a few community thread titles and reviews where the help pages are silent.

Conventions used in this document:

- "(inferred)" marks a conclusion that no source states outright.
- "(undocumented)" marks behavior that no public source describes; these feed the open questions in section 11.
- "QBP" means the higher tier, Quicken Business & Personal, which shares the same app shell. QBP-only items are listed so we can recognize and skip them.
- Community threads require sign-in to read; only their titles and search snippets were visible, so anything taken from them is low confidence.

---

## 1. Navigation and information architecture

### 1.1 Screen regions (web)

| Region | Position | Contents |
|---|---|---|
| Navigation menu | Far left, expands on hover | Links to each work area (1.2). A Refresh action sits at the bottom. |
| Accounts list | Left, next to the menu | Accounts grouped by type (banking, credit cards, investments, loans/liabilities, property/assets). Selecting one opens its register. A "+ New" control adds an account; a three-dot menu next to it opens "Customize Account List" to reorder groups and accounts. |
| Main area | Centre | The selected section. On the Dashboard this is a grid of tiles. |
| Controls | Top right | AI assistant, notifications, help centre, Settings (gear), Profile. |

### 1.2 Top-level sections

| Section | Purpose |
|---|---|
| Dashboard | Landing page of summary tiles; each tile links to its section or report. |
| Transactions | Registers per account or across all accounts; search, filter, categorize, export. Web also has Spending and Income tabs here: a trend chart, grouping by category or payee, a date filter, and the transaction list below. |
| Net Worth | Assets minus debt, history chart, per-account changes, ratio, breakdown (section 4). |
| Spending | A "spending dashboard": Month/Quarter/Year, trend chart, income vs spent vs remaining, savings or spending rate, period comparison, grouping by category/payee/tag, several chart styles including heat map and Sankey. |
| Spending Plan | The budget view (covered by another research doc). |
| Savings Goals | Goal targets and progress (other doc). |
| Bills & Income | Recurring reminders, a Cash Flow tab (projected balances), and a Refunds area (section 3.9). |
| Planning Tools | Tabs for Retirement Planner and Credit Score (section 8). |
| Investments | Portfolio with Holdings, Balances, Performance, Transactions tabs, and a news feed (section 5). |
| Watchlist | Spending monitors for a category, category group, payee or tag (other doc; alert tie-in in section 6). |
| Reports | Report gallery, saved reports, open report tabs (section 3). |
| Health Score | A composite score built from three pillars and nine indicators (section 8.6). |
| QBP only | Clients & Projects, Sales & Billing, Expense Receipts, Mileage, Tax Planner. |
| Refresh | Asks connected institutions for new balances and transactions. |

### 1.3 Top-right controls

- Assistant: an AI chat over the user's data. Opt-in, owner only, not available in shared spaces.
- Notifications: the in-app alert list (section 6).
- Help: search of help articles and support contact.
- Settings: General, Accounts, All Recurring, Transaction Rules, Categories, Tags, Notifications, Spaces & Sharing (section 7).
- Profile: account management, appearance, Achievements, "Reset Dashboard Layout", sign out.

### 1.4 Mobile differences

- A hamburger menu holds the same sections. Profile is a separate icon.
- The mobile dashboard has more default cards than web (section 2.1).
- Home-screen widgets exist: available-to-spend (iOS only), investment daily change, investment balance, and investment top movers.
- No export, no printing, no balance-history import, no retirement planner on mobile.

---

## 2. Dashboard

### 2.1 Tiles

The help pages name the tiles but mostly do not define their maths. Definitions marked (inferred) come from the name, the stated window, and the linked feature.

| Tile | What it shows | Clicks through to |
|---|---|---|
| Spending Plan | Income after bills for the month, planned spending, amount left to spend. | Spending Plan |
| Net Worth | Current net worth with a small trend (inferred). | Net Worth |
| Recent Transactions | The latest few transactions across accounts. | Transactions |
| Review Transactions | Count or list of transactions not yet marked reviewed. Default on mobile; available on web. | Transactions, filtered |
| Bills & Income | Upcoming recurring reminders in date order. | Bills & Income |
| Potential Recurring | Detected candidates for a recurring series, to confirm or dismiss. | Recurring setup |
| Top Spending Categories | Largest expense categories over the last 30 days (web). Mobile's equivalent is "Top Spending - This Month". | Spending report |
| Spending By Month | Bar per month of total spending, last 6 months. | Spending report |
| Income by Month | Bar per month of total income, last 6 months. | Income report |
| Spending Report / Income Report | A report preview tile (named in the customization help). | The report |
| Savings Goals | Each goal's saved amount against target. | Savings Goals |
| Watchlist | Each watchlist's month-to-date spend, average, year-to-date and month-end projection. | Watchlist detail |
| Investments | Total market value and today's change (inferred from the Investments banner). | Investments |
| Holdings | Top holdings with today's change and market value. | Investments |
| Account Summaries (mobile) | Balance totals per account group. | Accounts |
| Notifications (mobile) | Latest alerts. | Notification list |
| Achievements | Badges earned. | Achievements |
| Credit Score | Latest score, if enrolled. | Planning Tools |
| QBP only | Business Profit & Loss, Invoices Overview, Tax Planner, Top Products & Services, Recent Trips. | — |

Counts quoted by the docs: 12 default tiles on web, 15 on mobile. Availability depends on tier and on which features are set up.

### 2.2 Customization

- A Customize control opens a panel listing every tile with a show/hide switch and a drag handle; up and down arrow buttons are an alternative to dragging.
- Hiding a tile hides only the tile. The underlying feature and its data stay.
- A reset action restores the default set and order. It lives at the bottom of the panel in one description and under Profile in another.
- Mobile: a pencil icon by the user's name opens "Manage cards" with the same switch and drag model; Settings also links to it.
- Whether the web layout and the mobile layout are one shared setting is (undocumented). A community thread title about customizations not saving on a tablet suggests the layout is stored server-side per user (inferred).
- The accounts list order is customized separately (1.1).

### 2.3 Behavior notes

- Tiles are read-only summaries. Every number, chart segment and row is a link into the detailed view.
- Tile time windows are fixed, not configurable: 30 days for top categories, 6 months for the by-month tiles.
- Tiles follow the same inclusion rules as Reports (inferred): transactions and accounts excluded from reports do not count. The spending dashboard help says this explicitly for that page.
- Privacy Mode masks balances, amounts, net worth and credit score on every tile.

---

## 3. Reports

### 3.1 Reports home

- A gallery of report types. Opening one creates a tab along the top; recently opened reports stay as tabs until closed, and a Home tab returns to the gallery.
- A Saved Reports panel lists saved configurations.
- Tab markers: a bookmark for a saved report, a dot for unsaved changes.
- Changes to view, filters and columns persist automatically and sync between web and mobile. "Reset Report" returns to defaults. For a saved report, "Undo Changes" returns to the last saved state.

### 3.2 Report catalogue

| Report | Computes | Group by | Views and charts | Compare | Export |
|---|---|---|---|---|---|
| Spending | Expense totals for a date range. Income is not shown. | Category (default), payee, tag, account | Summary or Transactions; donut/pie or bar; chart collapsible | Yes | PDF, CSV |
| Spending Summary | Expense totals per category across consecutive periods, to show trend. | Category (inferred) | Table over time | Yes | PDF, CSV |
| Income | Income totals for a date range, by source. | Category (default), payee, tag, account | Summary or Transactions; pie or bar | Yes | PDF, CSV |
| Income Summary | Income totals across consecutive periods. | Category, tag, payee, account | Table over time | Yes | PDF, CSV |
| Income & Expense | Total income beside total expense per period; the difference is net income (cash flow). | Time period and account | Bars per period (inferred) | Yes | PDF, CSV |
| Net Worth | Assets, liabilities and their difference at each interval. | Interval (month and so on); account filter | Chart plus table (inferred) | No | PDF, CSV |
| Savings | Described two ways: change in savings-account balances over time, and progress toward savings goals. Probably savings-account balances with goal progress overlaid (inferred). | — | Overview | No | PDF, CSV |
| Taxes | Totals of transactions whose categories map to tax lines, for a tax year. | Category / tax line | Transaction list by category | No | PDF, CSV, TXF, TXJ |
| Monthly Summary | Fixed snapshot of the previous calendar month: total income, total expense, top categories, top payees, savings-goal progress. | None | Fixed layout | No | None; cannot be printed or filtered |
| QBP only | Profit & Loss; Balance Sheet; Business Tax; Schedule C, E, F views. | — | — | P&L only | — |

Notes:

- Older material and reviews also list "Net Income" and a "Refund Tracker" among reports. Net income is now the Income & Expense report. Refund tracking lives under Bills & Income (3.9), not in the gallery.
- The Spending chart shows the top 11 categories plus an "Everything Else" bucket; a control reveals all categories.
- There is no separate subcategory report. A parent category row expands to show its subcategories with their own totals; the parent total is the sum of its own lines and its children (inferred).
- Uncategorized transactions are counted and flagged for review.

### 3.3 Date ranges

- Presets seen across reports: month to date, quarter to date, year to date, last month, last quarter, last year, last or recent 3, 6, 12 months, and custom start and end dates.
- Dynamic ranges, which re-evaluate each time the report opens and survive saving:

| Kind | Meaning |
|---|---|
| Since | A fixed start date through today. |
| Last N full periods | The N most recent completed days, weeks, months, quarters or years. The current partial period is left out. |
| Recent N periods | From the start of the period N back through today, so the current partial period is included. |

- A fixed custom range never moves.
- Web date pickers accept keyboard shortcuts for jumping dates. One documented key jumps to December 31 and steps a year per extra press; the rest are shown only in an image.
- Monthly Summary ignores all of this and always shows the previous month.

### 3.4 Filters

- Filter types: accounts, categories (including individual subcategories), payees, tags, flags, and "advanced" status filters such as not-reviewed. QBP adds clients and projects.
- Semantics: several values within one filter type are OR-ed; different filter types are AND-ed.
- Filters never change data. Each chosen value can be removed singly, or all cleared.
- An account-scope selector sits separately at the top left: all accounts, one account, or (QBP) business versus personal.
- Amount-range filters, explicit "exclude these" filters, and handling of untagged or uncategorized as filter values are (undocumented).
- One page says filters reset on leaving the report; another says they persist automatically. The auto-persist statement is from the primary support article and is the one to trust (inferred).

### 3.5 Comparison

- Supported in Spending, Spending Summary, Income, Income Summary, Income & Expense (and QBP Profit & Loss). First on web; on mobile behind an early-access switch.
- Modes: prior period (the comparable span immediately before), prior year (same dates one year back), custom (both ranges chosen by hand). The app fills in the comparison dates for the first two and shows them under "Current" and "Compare to" for checking.
- Columns, shown singly or together: difference in currency, and difference in percent using the comparison period as the base. Example from the docs: 400 rising to 600 is +200 and +50%.
- Arrows show direction only; there is no good/bad colouring logic described.
- A "clear comparison" action returns to the normal view.
- The exact boundary rule for "prior period" on a partial range such as month-to-date is (undocumented).

### 3.6 Drill-down and the transaction grid

- Clicking a chart segment, category, payee or any other row opens the underlying transactions ("Transaction Activity").
- Columns available: date, payee, account, tags, amount, plus optional ones such as notes. A gear menu adds or removes columns; headers support resize, pin and per-column filter.
- Table options: alternate row shading, row height, expand or collapse all groups, hide cents, show expenses as negative numbers.
- A transaction can be opened and edited from the grid, and can be excluded from reports from there.

### 3.7 Saving, exporting, printing

- Save stores the date range (fixed or dynamic), filters, grouping and view settings under a name. "Save as new" keeps the original. Saved reports can be renamed and deleted (deletion is permanent). They are available on all devices.
- Export, web only: PDF; CSV in a nested layout that keeps the grouping; CSV in a flat layout. The tax report adds TXF and TXJ (a JSON variant) for tax software. Tax-software export is unavailable in the schedule-style view.
- Transaction grid export is separate, CSV only. Notes are included only if the Notes column is visible. Split lines are included only if the grid is set to show split items, in which case each split is its own row.
- Print, web only, produces a formatted copy. Nothing else in the app prints.
- Investment transactions cannot be exported.

### 3.8 Inclusion rules: transfers, refunds, exclusions, splits, account types

This is the part that most affects correctness. Documented rules first.

**Exclusion flags**

- Each transaction has two independent flags: exclude from Spending Plan, and exclude from Reports. They are set from the row's three-dot menu, from the transaction editor, in bulk by a transaction rule (a rule action can set or clear either flag), or on a recurring series.
- Each account has the same two flags, applying to all of its transactions.
- Excluding from Reports also removes the item from Watchlists. There is no separate watchlist flag.
- Excluding an account from Reports does not remove it from the Net Worth report. Net worth uses its own account selection.
- Excluded rows are hidden in reports by default. A "show excluded transactions" option lists them greyed out; they still never count toward totals.
- The register can be filtered by each flag in either state.
- Neither flag is described as changing an account balance, so balances and net worth are unaffected (inferred).

**Transfers**

- A transfer is either a transaction in a transfer-type category (generic Transfer, Credit Card Payment) or one side of a linked pair between two of the user's accounts.
- Transfers are excluded from Reports by default, on the reasoning that moving money between one's own accounts changes neither income nor expense.
- The exclusion is the same per-transaction Reports flag, pre-set. The user can clear it on one side or both of a linked pair, or on a recurring transfer series (independently for the money-out and money-in sides).
- Once included, a negative transfer is treated as an expense and a positive one as income.
- The Income report help says transfers may appear in the list but net to zero and are not treated as income.

**Account types**

- Liability (loan) accounts: their transactions are not in Reports at all. Connected loan accounts do not download transactions anyway. "Other liability" account transactions are also left out of Watchlists.
- Investment accounts: created with both account-level exclusion flags on. Only cash-flow style investment transactions (the Payment/Deposit type) can be opted into Reports and the Spending Plan. Buys, sells and similar can never be included; their flags are locked.
- Credit card accounts: purchases count as spending when they happen. The card payment is a transfer and does not count again (inferred from the transfer rule).
- Closed accounts keep their history, so past transactions should still report (inferred).

**Splits**

- A split transaction contributes each split line to that line's own category. A report filtered to one category shows only the matching portion, so totals reconcile.
- A single split line can be excluded from Reports or the Spending Plan without excluding the rest.
- The register's show-split-items switch only changes display; report maths is the same either way.
- A split line categorized as a transfer inside an otherwise expense transaction: one community thread title suggests it could not be ignored separately in the Spending Plan at some point. Current behavior is (undocumented).

**Refunds**

- No help page defines how a positive amount in an expense category is treated by the Spending report.
- Community evidence conflicts. Older threads describe refunds appearing as offsets that reduce the category total, and staff advice to keep a refund in the original purchase category. A 2026 thread title reports the Spending report leaving out positive transactions in expense categories. Treat as unknown and test in the live app.
- A refund placed in an income category counts as income.
- The expected-refund tracker (3.9) changes only payee and category on the matched transaction. It has no documented special effect on report totals.

**Pending and future items**

- Whether pending transactions count in reports is (undocumented). The docs say only "recorded" transactions appear. Future-dated manual transactions and reminders are forecasts and belong to cash-flow projection, not reports (inferred).

### 3.9 Refund tracker

- Lives under Bills & Income, in a Refunds area.
- An expected refund has: payee, amount, expected date and receiving account (all required); category, notes and attachments (optional).
- Statuses: Expected and Completed. Only expected refunds can be edited or deleted.
- When a downloaded credit matches an expected refund, the app can link them automatically. The matching criteria are (undocumented). Manual linking is offered from the transaction editor, from the Refunds list, and from the refund's reminder. Linking moves the refund to Completed (inferred).
- Linking overwrites the bank transaction's payee and category with the refund's. Unlinking restores them.
- Manually entered transactions cannot be linked to an expected refund.
- Expected refunds feed projected cash flow as incoming money on their expected date, with their own marker colour.
- A refund-status notification exists (section 6).

### 3.10 Tax report

- Sums transactions by category, with categories mapped to tax line items. Personal categories map to personal tax lines; QBP maps business categories to schedule lines.
- There is no dedicated tax-year picker; the user sets a January-to-December range.
- Filters: accounts, tags, categories.
- Accuracy depends on categorization. Mixed purchases should be split so only the deductible part lands in a mapped category.
- Where the mapping is viewed or edited is (undocumented); the docs point at category management.
- QBP adds a cash versus accrual switch. Irrelevant for personal use.

---

## 4. Net worth

### 4.1 Definition

- Net worth = total of included asset accounts minus total of included debt accounts.
- Asset groups: Cash & Checking, Savings, Brokerage, Retirement, Property, Vehicle, Other assets.
- Debt groups: Credit Cards, Mortgage, Vehicle Loan, Other Loans, Other Liabilities.
- An account's group comes from its account type. The wrong type puts it in the wrong bucket.

### 4.2 Page layout

1. Range selector: 1M, 3M, 6M, 1Y, 5Y, QTD, YTD, All. Next to it, a count of included accounts with a menu for choosing them, and an add-account shortcut.
2. Main chart with the current value and the change (amount and percent) over the selected range.
3. An AI question box (out of scope).
4. Accounts panel: groups by type. Each group shows combined balance, amount change, percent change and number of accounts, and expands to its accounts, each with current balance and change for the range.
5. Debt-to-asset ratio panel.
6. Breakdown panel: toggle Assets or Debt; toggle currency or percent of that side's total.

### 4.3 Chart modes

- Total net worth: one series.
- Assets vs debt: both sides plus net worth per period.
- Assets, then a type (or total assets); Debt, then a type (or total debt): history for that slice.
- When a single type is selected, a second toggle switches between the combined total and one series per account.
- Points are daily for short ranges and monthly for long ones. The switch-over range is (undocumented).
- Preferences: hide cents; y-axis from zero or zoomed to the data; collapse the chart.

### 4.4 Account inclusion

- Per-account checkboxes decide what counts. The selection drives everything on the page: total, chart, group totals, ratio, breakdown.
- It is independent of the exclude-from-reports account flag.
- Whether the selection is a saved setting or a session filter is (undocumented). The always-visible count of included accounts suggests it is saved (inferred).
- Guidance in the docs: include an asset together with the debt secured on it, or the ratio is distorted.

### 4.5 Debt-to-asset ratio

- Ratio = total included debt divided by total included assets, shown as a percent. Example: 50,000 against 200,000 is 25%.
- No bands or ratings are attached.

### 4.6 History and reconstruction

- History starts when the user begins using the app, or for each account on the day it is added. It is not rebuilt backwards from transaction history.
- So the app records periodic balance snapshots per account and plots those (inferred). Before an account's first snapshot it contributes nothing, which makes total net worth step up on the day an account is added (inferred).
- Earlier history is supplied by a balance-history import, web only, one account at a time:
  - CSV with exactly two columns, Date and Amount; dates as M/D/YY; amounts without currency symbols or thousands separators; negatives with a leading minus.
  - Mint balance exports are accepted unchanged.
  - Reached from the account's register through the import menu, on a tab for historical balances. Investment accounts are supported.
  - Imported balances do not touch transactions.
  - Overlap handling, undo and limits are (undocumented).
- Investment accounts: on first add, about 30 days of history are back-filled as estimates (current holdings multiplied by historical prices). Those points are labelled as estimated in the chart tooltip.
- Closing an account sets its balance to zero, disconnects it, keeps its history, and cannot be reversed.
- The Net Worth report in Reports shows the same data at selectable intervals and is exportable.

### 4.7 Manual assets and liabilities

**Generic manual asset**

- Created as a manual account of an asset type with a usage type, a name and a current value.
- Later value changes are made either by adding a transaction for the change in value, or by editing the opening-balance transaction to the new value. After unlinking from a valuation service, the docs describe "balance adjustment" transactions.
- Editing the opening balance rewrites the starting point instead of recording a change. Whether already-recorded daily snapshots keep the old values is (undocumented).
- Selling: close the account, and record the proceeds as a deposit in the receiving account.

**Real estate**

- Created by entering an address and choosing the matching property from a lookup. The account balance becomes the estimated market value from a third-party property-value service.
- Auto-refresh every 30 days. Manual refresh allowed at most once every 7 days, via a "last updated" control. Refreshing one linked property refreshes all linked properties. If the value is unchanged, no adjustment is recorded.
- An existing manual property can be linked later, and a linked one can be turned back to manual, keeping its balance.
- The mortgage is a separate liability account. There is no documented link between a property and its loan.

**Vehicle**

- Created by make, model, trim and year, or by VIN, plus mileage, postal code and condition grade. The value comes from a third-party vehicle-valuation service, usually the trade-in figure.
- Auto-refresh every 30 days. Mileage auto-advances from an estimate by default, or by a fixed increment per 30 days, or not at all. Editing mileage, location or condition triggers a re-valuation.
- Can be switched to manual at any time. The loan is a separate liability account.

**Manual liability**

- Created with a subtype, a name, an opening balance and an opening date.
- Payments are entered as transactions. A payment can be split into principal and interest lines with their own categories.
- No amortization schedule, rate or term modelling is documented for loans.

**Credit cards (related)**

- A details panel shows statement balance, minimum due, due date, interest rate (from the institution, or typed by the user) and credit used versus limit.
- A credit overview page totals balance, limit, available credit and overall usage, and shows a payment calendar built from recurring series.

---

## 5. Investments

### 5.1 Portfolio page

- Banner: total market value, today's change, total gain.
- Account selector: all investment accounts by default; multi-select with apply. A single account's portfolio also opens from the accounts list.
- Tabs: Holdings, Balances, Performance, Transactions. A news feed for held securities sits alongside.

### 5.2 Holdings

- One row per security, aggregated across the selected accounts (inferred from the per-account breakdown in the detail view).
- Documented columns and values: name or ticker, market value, today's change in amount and percent, total cost (cost basis), total gain. Quantity and price are entered for manual holdings and so presumably shown (inferred).
- Mobile: rows show today's change and market value; a sort control exists, options not listed.
- Holding detail: market statistics for the security, and a breakdown of the position by account.
- Cost basis: editable through a pencil on the total-cost value, or an "edit holding" action. Used when the institution sends none or a wrong one. Gain depends on it; a holding without cost has no gain figure (inferred).
- Tax lots are not exposed. Cost basis is one total per holding (inferred from the single editable figure).
- Cash is a special holding per account: a single amount, added, edited or deleted like a holding.
- Derived values (inferred): market value = quantity x latest price; total gain = market value - total cost; day change = quantity x (latest price - previous close).

### 5.3 Manual investment accounts

- Holdings can be added and edited only in manual accounts. Connected accounts are read-only mirrors of the institution.
- Add holding: choose account; search the security by name or ticker; enter quantity and price per share; total cost optional. Picking a recognized ticker fills in the latest quote.
- A holding typed without a recognized ticker gets no price updates and no day change. Its value stays as entered.
- Crypto is added the same way, from a fixed list of about 60 supported coin tickers quoted in USD. Connected accounts that report a coin without a ticker get no quote.
- Brokerage-like cash accounts (money market, some high-yield savings, short CDs) may be classified as investments and so fall out of the Spending Plan and Reports by default.
- An investment account cannot be converted to a banking type. Only its investment subtype can change.

### 5.4 Price and balance updates

- Connected accounts: quantities and prices refresh in a nightly job, possibly as often as every four hours. The accounts-list balance is the institution's last reported balance and can lag. The Investments page values holdings at the latest quotes. The two numbers can differ.
- Manual accounts: holdings with valid tickers re-price nightly for the accounts list; the Investments page shows a live valuation.
- Mutual funds price once a day after market close.
- Quotes and derived figures come from a third-party investing data provider.

### 5.5 Balances tab ("balance over time")

- A history chart of account value for the selected accounts and range, with current balance and change over the range.
- History starts when the account is added and is kept until the account is deleted. The first ~30 days before that are estimates, flagged in the tooltip.
- Fed by snapshots, not by transactions. Can be extended backwards with the balance-history import.

### 5.6 Performance tab

- Two return measures with a switch: time-weighted return (TWR), which neutralizes the effect of deposits and withdrawals, and internal rate of return (IRR), which reflects them.
- Range from 30 days up to custom. Account filter: one account or all.
- TWR has alternative chart views, not named.
- Shows an "insufficient data" state when the range has too little history.
- No benchmark comparison and no per-security performance are documented.
- Computed by the data provider from aggregated holdings and positions. Explicitly not derived from the investment transaction list (see 5.7).

### 5.7 Investment transactions

- A record-keeping list only. Adding, editing or deleting one never changes holdings, cash, portfolio value, the balances chart or performance. Holdings must be adjusted separately.
- Types include buy, sell, dividend, transfer, and a Payment/Deposit type for ordinary money in or out. The full type list is not published.
- Manual entry fields: account, date, type, security, total amount, quantity, commission, type-specific extras, tags, notes, attachments, and the two exclusion flags.
- Ordinary categories apply only to the Payment/Deposit type. That type is also the only one that can be opted into Reports and the Spending Plan.
- A linked transfer to another account can be created from an investment transaction.
- CSV import into investment accounts is supported. Export is not.

### 5.8 Not found

- Securities watchlist: no public source shows a watchlist of securities the user does not own. "Watchlist" in this product means spending watchlists. The mobile "top movers" widget ranks the user's own holdings by daily move.
- Allocation views: no help page documents an asset-class or sector allocation view. One vendor blog claims an allocation breakdown. Unconfirmed.
- Dividend or income tracking, realized gains, and lot-level tax reporting: absent, per the docs and reviews.

---

## 6. Alerts and notifications

### 6.1 Model

- Three channels: email, push (mobile) and in-app. Each notification type has an independent on/off per channel, plus a row-level switch for all its channels.
- A master "pause all" switch sits at the top of the settings page.
- Types tied to a currency amount or a percentage have an editable threshold. Frequency and timing are not configurable.
- Settings are shared between web and mobile.
- The in-app list is opened from the top-right control; on mobile there is also a dashboard card. Read and dismiss behavior is (undocumented).

### 6.2 Notification types

Collected from help articles, a vendor guide (seen only through search snippets) and reviews. Thresholds are examples from those sources, not confirmed defaults.

| Type | Trigger | Threshold |
|---|---|---|
| Large transaction | A posted expense at or above an amount. | Editable; an example uses 500 |
| Large deposit | A deposit at or above an amount. | Editable |
| Low bank account balance | An account balance falls below an amount. | Editable; examples range from 200 to 2,000 |
| Projected low balance | The cash-flow projection dips below an amount on a future date. | Editable; an example uses 500 |
| Available-to-spend low | The Spending Plan's remaining amount falls below an amount or percent. | Editable |
| Bank fee charged | A transaction categorized as a fee is detected. | None |
| Income received ("paid") | An expected paycheck or income item arrives. | None |
| Upcoming bill | A recurring bill is about to fall due. | Lead time (undocumented) |
| Bills due this week | Sent every Sunday; lists bills and subscriptions due the following Monday to Sunday. | None |
| Watchlist near or at target | Watchlist spending approaches or reaches its target. | Uses the watchlist target; the "near" percentage is (undocumented) |
| Refund status | An expected refund arrives or is matched. | None |
| Savings goal | Goal reached; reminder when no contribution has been made this month (per a review). | None |
| Achievement earned | A badge is unlocked. | None |

Community thread titles report wrong figures in low-balance and projected-low-balance emails, a sign that these are evaluated server-side on a schedule, not at the moment a transaction lands (inferred).

---

## 7. Settings and preferences

| Area | Contents |
|---|---|
| General | Privacy Mode (masks balances, amounts, net worth and credit score everywhere; shows a banner while on; syncs across devices), AI on/off, appearance (light/dark), early-access features switch. |
| Accounts | Per institution and per account: rename, change type or subtype, the two exclusion flags, mark closed (irreversible), make manual (disconnect but keep), delete, edit valuation inputs for linked property and vehicles. An option hides closed accounts from the accounts list. |
| All Recurring | Every recurring series (bills, subscriptions, income, transfers); edit a series, including its exclusion flags and biller connection. |
| Transaction Rules | If-conditions on payee, amount and so on; actions include rename, categorize, tag, and set or clear the exclusion flags. |
| Categories / Tags | Create, edit, nest, hide, delete. Detailed in another research doc. |
| Notifications | Section 6. |
| Spaces & Sharing | Below. |
| Customize Dashboard (mobile) | Section 2.2. |
| Profile menu | Sign-in details, appearance, Achievements, reset dashboard layout, biometric unlock on mobile, sign out. |

**Currency and region**

- Supported: US dollar and Canadian dollar. One currency per dataset; mixing the two gives wrong totals. There is no multi-currency conversion. The space carries a postal code.

**Sharing**

- Data lives in a "space". The personal tier has one shareable space; QBP has up to three.
- The owner invites one additional member by name and email. The invitee uses their own login and needs no subscription. On the personal tier the invitee must use the web app.
- The member works on the same live data with effectively full access. Per-account or per-feature restrictions are not available. One overview page says access can be limited but gives no detail.
- Owner-only features: credit score, AI chat.
- The owner can resend or revoke an invitation and remove a member (who is told by email). A member can leave a space and switch between spaces shared with them.

**Security**

- One vendor identity (email plus password) for web and mobile. Passwordless email-link sign-in is offered.
- A six-digit code by email, text or voice call is required in some sign-ins. It is risk-triggered, not a user-configured second factor (inferred). Temporary lockout follows repeated failures.
- Mobile supports biometric unlock.
- Sharing exists so that a partner does not need the owner's password.

**Data export and deletion**

- Export is limited to the transaction-grid CSV (reflecting current filters, visible columns and the split display setting) and report exports. There is no full-dataset backup or export, and no investment transaction export.
- Import: transaction CSV, and balance-history CSV.
- Starting over: delete institutions one by one (custom categories and tags remain), or ask support to wipe the dataset. Cancelling the subscription keeps the data.

**Achievements**

- Badge families with escalating tiers: setup steps completed; consecutive weekly logins (2 to 52 weeks); consecutive months within the spending plan (1 to 12); savings goals completed (1 to 10); consecutive months with all bills paid (1 to 12); net-worth milestones (10K to 1M). Cannot be turned off.

---

## 8. Extras, with third-party dependency

### 8.1 Credit score — third party, out of scope

- Opt-in under Planning Tools. The owner enters identity details and verifies by a link sent by text. Enrollment cannot be undone.
- Shows a bureau-supplied score on a 300 to 850 style scale, refreshed monthly as a soft inquiry, with last and next refresh dates and a rating label.
- Six "ingredient" panels with impact levels: usage, payment history, age of credit, total accounts, inquiries, derogatory marks. A history tab charts past scores.
- US residents only. Depends entirely on a credit bureau data contract.

### 8.2 Tax report and tax planner — partly feasible

- Tax report: section 3.10. Purely local data plus a category-to-tax-line mapping. No third party. TXF is a published plain-text format.
- Tax planner is QBP only: a filing profile (status, wages, withholding, age and blindness flags) combined with year-to-date business profit estimates annual federal tax and splits the remainder into four quarterly payment reminders that can be marked paid.
- The planner needs maintained tax tables and is jurisdiction-specific. Out of scope.

### 8.3 Retirement planner — feasible, no third party

- Web only, under Planning Tools. Starts from current investment balances when available.
- Basic inputs: current age, current investments, annual contribution, retirement age, life expectancy, annual living expenses in retirement, annual after-tax retirement income, expected return, pre- and post-retirement tax rates.
- Advanced adds: separate already-taxed and tax-deferred balances and contributions, annual contribution growth, separate pre- and post-retirement returns, editable inflation (default 3%).
- Output: a projected balance line by age with high and low bands described as the 90th and 10th percentiles, which implies a simulation or a volatility assumption (inferred). An inflation-adjusted view is available. Recalculates instantly on any input change.
- No saved scenarios are documented.

### 8.4 Receipts and attachments — attachments feasible, OCR optional

- Any transaction, investment transaction or expected refund can carry one or more attachments (JPG, PNG, PDF), added in the detail view and viewable or removable there. Size and count limits are (undocumented).
- Members of a shared space cannot yet view or add attachments.
- Expense Receipts is a QBP section: upload a receipt, the service extracts merchant, date, amount and line items, then the user creates a transaction from it or attaches it to an existing one. Line items can become split lines. Receipts are "needs review" until attached, then "reviewed".
- The extraction is a hosted service (inferred).

### 8.5 Bill connect — third party, out of scope

- Links a recurring bill series to the biller through a bill-data provider, using the biller account number and postal code.
- When a new statement appears, the reminder's amount can update to statement balance, minimum due or current balance, or stay fixed; the due date can update or stay fixed. Each series has its own preferences.
- Not all billers are supported. No bill payment. Connected reminders carry a link marker and an "updated" tick.
- The manual fallback is an ordinary reminder with an estimated amount. That is all a self-hosted app needs.

### 8.6 Health score — feasible, except its credit component

- One overall score from three pillars with three indicators each:
  - Control: spending rate (last month's spending over income); cash-flow consistency over six months; credit utilization (card balances over limits).
  - Growth: net-worth growth over six months; debt position (debt over assets, 60% current level and 40% six-month change once history exists); credit score.
  - Resilience: cushion (months of essential expenses covered by cash and savings, using a six-month average); liquidity (liquid versus illiquid assets); flexibility (essential bills over income).
- Each indicator shows a recommendation. Indicators without data are marked unavailable. Score scale and pillar weights are (undocumented).

### 8.7 Others

- Projected cash flow (Bills & Income, and per banking account): starts from the current balance and applies upcoming income reminders, bill and subscription reminders, expected refunds and future-dated transactions over an adjustable horizon. Planned spending and savings goals are not applied. Linked transfers show on both accounts; category-only transfers on the paying account only. Whether pending items are in the starting balance depends on an account balance-type setting. Hovering a day shows that day's items and projected balance. Fully local.
- AI assistant: answers questions over the user's data and can bulk-edit up to 50 transactions with confirmation. Hosted model. Out of scope.
- Property and vehicle auto-valuation: third-party services (4.7). Out of scope; manual valuation replaces them.

---

## 9. Design implications for SimplyOpen

### 9.1 Shared reporting definitions

Fix these terms once and use them in every report and dashboard card.

- **Line**: an unsplit transaction, or each split line of a split transaction. The parent of a split is never a line. Each line has amount (negative = money out), date, account, category, payee, tags, and its own `exclude_from_reports` flag.
- **Category kind**: every category is `income`, `expense` or `transfer`. Uncategorized lines take their kind from their sign: negative is expense, positive is income.
- **Reportable line**: a line for which all of these hold:
  1. its own `exclude_from_reports` is false;
  2. its account's `exclude_from_reports` is false;
  3. its account type is cash, checking, savings or credit card; or it is an investment-account line of cash-flow type that the user has opted in;
  4. it is not a scheduled or future reminder. Pending bank lines count (proposed; see open question 3).
- **Default flags**: a line created with a transfer-kind category, or linked as one side of a transfer pair, gets `exclude_from_reports = true` and `exclude_from_budget = true` automatically. The user may clear either. Investment accounts are created with both account-level flags on. Loan and other-liability accounts are never reportable.
- **Included transfers**: if a transfer-kind line is reportable because the user cleared its flag, it counts as expense when negative and income when positive.
- **Sign convention**: store signed amounts. Reports show spending as positive magnitudes by default, with a display option to show expenses as negative.
- **Refund policy** (a per-report setting, default "net"):
  - `net`: positive lines in expense-kind categories reduce that category's spending;
  - `separate`: they are shown in a Refunds row and left out of category totals;
  - `ignore`: they are dropped.
  - Negative lines in income-kind categories always net against income.
- **Parent categories**: parent total = own lines + all descendants. Children are shown when the parent is expanded.

### 9.2 Proposed reports and exact aggregation rules

| # | Report | Rule |
|---|---|---|
| R1 | Spending | Over reportable lines dated in range with effective kind expense: `spend(group) = -sum(amount)`, grouped by category (rolled up), payee, tag or account. A line with several tags counts once under each tag, and the grand total is computed from distinct lines, not by adding tag rows. The chart shows the top N groups plus "Everything else". |
| R2 | Spending over time | R1 bucketed by month, quarter or year: a matrix of group x period with row and column totals and a per-row average. |
| R3 | Income | Over reportable lines with effective kind income: `income(group) = sum(amount)`. Same groupings as R1. |
| R4 | Income over time | R3 bucketed by period. |
| R5 | Income and expense (net income) | Per period: `income = R3 total`, `expense = R1 total`, `net = income - expense`, `savings_rate = net / income` (blank when income <= 0). Optional split by account. |
| R6 | Net worth | For each interval end date D: `assets(D) = sum(balance_at(a, D))` over included asset accounts, `debt(D) = sum(abs(balance_at(a, D)))` over included debt accounts, `net(D) = assets - debt`. Also `ratio(D) = debt / assets`. Uses the net-worth inclusion flag, never the reports flag. |
| R7 | Savings | For savings-type accounts: balance at each period end, plus `net_contribution = sum of non-interest inflows minus outflows` and `interest = sum of lines in interest categories`. Goal progress is overlaid when goals exist. |
| R8 | Monthly summary | Fixed to the previous calendar month: R5 totals, top 5 expense categories, top 5 payees by spend, the same figures for the month before with the change, and goal contributions. No filters. |
| R9 | Tax summary | Over reportable lines in a calendar year whose category has a `tax_line`: totals per tax line and per category within it. Export CSV, and TXF if cheap. |
| R10 | Category / payee / tag detail | R1 or R3 restricted to one value, with a monthly bar history and the transaction list. This is the drill-down target for every report and card. |
| R11 | Refund tracker | A list, not an aggregate: expected refunds with payee, amount, expected date, account, status (expected, received, overdue = expected and past date), and the linked transaction. |
| R12 | Investment performance | See 9.5. |

Cross-cutting rules:

- **Date ranges**: presets, custom, and the three dynamic kinds. `last N full` = the N completed periods before the current one. `recent N` = from the start of the period N-1 back through today. `since D` = D through today.
- **Comparison** (R1 to R5):
  - `prior period` = the span of equal length ending the day before the current start. When the current range is a whole calendar month, quarter or year, use the previous whole unit instead.
  - `prior year` = both endpoints shifted back one year.
  - `custom` = any range.
  - `diff = current - compare`; `diff_pct = diff / abs(compare)`, blank when compare is 0.
- **Filters**: accounts, categories, payees, tags, flag, reviewed state, amount range. OR within a type, AND across types. Add an explicit "none" value for tags and categories, and an exclude mode per filter type; the reference app appears to lack both.
- **Drill-down**: every aggregate cell resolves to the exact set of lines that produced it. For split lines the grid shows the split amount and a link to the parent.
- **Show excluded**: optional greyed rows that never count.
- **Saved reports**: store type, range spec (fixed or dynamic), filters, grouping, comparison, display options and name.
- **Export**: CSV flat, CSV nested, and print-friendly HTML. The browser's print-to-PDF covers PDF.

### 9.3 Balance history design (net worth, R6)

- Keep a table `account_balance_snapshot(account_id, date, balance, source)` with sources `sync`, `manual_valuation`, `import`, `derived`, `estimated`.
- `balance_at(a, D)`:
  1. the latest snapshot on or before D, if any; otherwise
  2. for transaction-bearing accounts, derive it as current balance minus the sum of transactions dated after D, back to the account's opening date; otherwise
  3. null before the account's start date. The account is then left out of that date's total, not counted as zero.
- Step 2 goes beyond the reference app, which starts history at the date the account was added. A self-hosted app with imported transaction files can give full history at no cost. Mark derived points so the UI can distinguish them.
- Manual assets (property, vehicle, other): a dedicated "update value" action writes a dated valuation snapshot. Value between valuations is a step function. Offer linear interpolation as a display option. Do not require fake transactions.
- Manual loans: balance from the opening balance plus transactions, where the principal split line reduces the balance. An optional amortization helper proposes the principal and interest split.
- Balance-history CSV import (date, amount) per account. Imported rows replace same-day non-sync snapshots.
- Closing an account writes a zero snapshot on the close date and stops updates. Make it reversible, unlike the reference app.
- A nightly job writes one snapshot per open account.

### 9.4 Proposed dashboard cards

All cards are hideable and reorderable. The layout is stored per user on the server. Each card links to its detail view.

| Card | Computation |
|---|---|
| Net worth | R6 now; change over the last 30 days; sparkline over 12 months. |
| Budget / left to spend | From the budget module for the current month. |
| Spending this month | R1 total month-to-date against the same day-count last month; top 5 categories as bars. |
| Spending by month | R2 totals for the last 6 months. |
| Income by month | R4 totals for the last 6 months. |
| Cash flow | R5 for the current and previous month: income, expense, net, savings rate. |
| Recent transactions | The latest 10 lines across accounts. |
| To review | Count and first few unreviewed or uncategorized transactions. |
| Upcoming bills and income | The next 14 days of recurring items, with a projected lowest balance. |
| Account balances | Totals by account group. |
| Watchlists | Per watchlist: month-to-date, target, month-end projection. |
| Savings goals | Progress bars. |
| Investments | Total value, day change, total gain; top 3 movers among own holdings. |
| Expected refunds | Open expected refunds and overdue count. |
| Alerts | Unread notifications. |

Left out on purpose: credit score, achievements, AI assistant.

### 9.5 Investments design

- **Model**: `security(symbol, name, type, currency)`, `holding(account, security, quantity, cost_basis)`, `price(security, date, close)`, and a daily `holding_value_snapshot`. Cash is a pseudo-security at price 1.
- **Decision to make**: should investment transactions drive holdings? The reference app keeps them as notes, and holdings are edited or synced separately. For manual accounts in a self-hosted app, transaction-driven holdings (buy, sell, dividend, reinvest, split, transfer, fee) are more useful and make lots and realized gains possible.
  - Recommended v1: holdings edited directly, as in the reference app, with a transactions list whose contribution and withdrawal entries supply external cash flows.
  - v2: optional derived holdings and lots.
- **Metrics**:
  - `market_value = qty x last_price`
  - `day_change = qty x (last_price - prev_close)`
  - `total_gain = market_value - cost_basis`, and `gain_pct = total_gain / cost_basis`
  - TWR over a range: chain daily sub-period returns `r_t = (V_t - F_t) / V_(t-1) - 1`, where `F_t` is that day's net external flow; `TWR = product(1 + r_t) - 1`.
  - IRR: money-weighted XIRR over the dated flows `{-V_start at start, -contributions, +withdrawals, +V_end at end}`; annualize only for ranges of a year or more.
  - Show "insufficient data" when fewer than two valued days exist.
- **Allocation**: by security type (stock, fund, bond, crypto, cash), by account, and by security, as a share of market value. This goes beyond anything the reference app documents.
- **Securities watchlist**: optional — a list of symbols with last price and day change. The reference app does not appear to have one, so it is low priority.
- **Prices**: a pluggable provider interface. Default to free end-of-day sources that need no key or a free key; crypto from a free public price API. Fetch once a day and on demand. A manual price entry always works. Securities without a recognized symbol keep their manual price.
- **Back-fill**: on creating a holding, optionally estimate the past N days from historical prices, flagged as estimated.
- **Reports**: investment accounts are excluded from R1 to R5 by default; cash-flow lines can be opted in.

### 9.6 Alerts design

- An in-app notification centre, with optional email (SMTP) and optional push through a generic webhook or web push.
- Each rule has: enabled per channel, optional threshold, optional account scope.
- Evaluate after each import or sync and once nightly. Deduplicate per (rule, entity, period).
- v1 rules: large expense; large deposit; low balance (per account); projected low balance within N days; bill due in N days; weekly bills digest; budget remaining low; watchlist at 80% and 100% of target (percentage configurable); expected refund received or overdue; goal reached; uncategorized backlog.
- A global pause.

### 9.7 Feasibility without paid data providers

| Feature | Feasible self-hosted | Notes |
|---|---|---|
| Dashboard and customization | Yes | Local. |
| All reports R1 to R11, comparison, saved reports, CSV export | Yes | Local. |
| Net worth with history, ratio, breakdown | Yes | Better history than the reference via derivation and import. |
| Manual property and vehicle valuation | Yes | Manual entry replaces the valuation services. |
| Investments: holdings, gain, allocation, TWR/IRR | Yes | Needs free end-of-day quotes or manual prices; intraday is not a goal. |
| Crypto prices | Yes | Free public APIs, with rate limits. |
| Alerts in-app and by email | Yes | The user supplies SMTP. |
| Push notifications | Partial | Web push or a user-chosen relay. |
| Refund tracker, projected cash flow | Yes | Local. |
| Retirement planner | Yes | Deterministic projection plus a simple volatility band. |
| Health score | Mostly | All indicators except credit score; publish our own weights. |
| Tax summary and TXF export | Yes | The user maintains the category-to-line mapping. |
| Attachments | Yes | Local file storage. |
| Sharing with a second user | Yes | Multi-user with roles (owner, editor, viewer) — more than the reference offers. |
| Privacy mode, dark mode | Yes | Client-side. |
| Automatic bank sync | Not without an aggregator | File import (CSV, OFX, QFX) by default; an optional aggregator plugin the user pays for. |
| Credit score | No | Needs a bureau contract. |
| Bill connect | No | Needs a biller-data provider. |
| Receipt OCR | Optional | A local OCR library could be added later; not core. |
| Automatic property and vehicle values | No | Proprietary valuation services. |
| Tax planner (quarterly estimates) | No | Tax tables are jurisdiction-specific. |
| AI assistant | Out of scope | — |

---

## 10. Summary of documented versus uncertain behavior

| Topic | Confidence |
|---|---|
| Report catalogue, groupings, compare modes, dynamic ranges, export formats | High (several help pages agree) |
| Transfers excluded by default through a per-transaction flag; included transfers treated by sign | High |
| Excluded items never count, even when shown; the reports flag also governs watchlists | High |
| Liability-account and investment-account treatment in reports | High |
| Net worth ranges, chart modes, ratio formula, type groupings | High |
| Net worth history starts when the account is added; balance CSV import format | High |
| Investment transactions do not drive holdings or performance | High |
| TWR and IRR offered, without formulas | Medium |
| Split lines reported per category | Medium (announcement title and search snippet; no help page) |
| Refund treatment in the Spending report | Low (conflicting community reports) |
| Full notification list and default thresholds | Low to medium |
| Savings report definition | Low (two different descriptions) |
| Allocation views and a securities watchlist | Low (probably absent) |

---

## 11. Open questions that only the live app can answer

Reports

1. Spending report and refunds: is a positive amount in an expense category netted against the category, shown separately, or dropped? Does the answer differ between the Spending report, the dashboard tiles, watchlists and the spending dashboard?
2. What exactly does the Savings report plot: savings-account balances, goal progress, or income minus expense?
3. Do pending transactions count in reports and dashboard tiles?
4. Income & Expense: which groupings and chart does it offer? Does it show a net row and a savings rate?
5. Spending Summary and Income Summary: what are the bucket sizes (month only, or also quarter and year)? Are there average and total columns?
6. Prior-period comparison on a partial range (for example month-to-date on the 10th): is it compared with the previous full month or with the first 10 days of it?
7. Filters: is there an amount range, an exclude mode, or a "no tag / uncategorized" value? What sits under "Advanced"?
8. With tag grouping, how is a transaction with two tags counted, and how are untagged ones shown?
9. What are the exact columns of each CSV export, flat versus nested, and does the export respect "show excluded"?
10. Tax report: where is the category-to-tax-line mapping edited, and what does the default mapping look like?
11. Monthly Summary: exact sections, how many top items, and is there a comparison with the prior month?
12. Does a split line with a transfer category inside an expense transaction get excluded automatically?

Dashboard

13. Exact content and formula of each tile, and each tile's empty state.
14. Is the layout shared between web and mobile, and what is the grid model (fixed columns, tile sizes)?
15. Do tiles honour the account-level and transaction-level report exclusions?

Net worth

16. Is account inclusion saved per user, and is it the same list on web and mobile?
17. At which range does the chart switch from daily to monthly points?
18. When an account is added mid-range, does the total jump on that day, or is earlier history back-filled?
19. Does editing a manual asset's opening balance rewrite past snapshots or only the current value? Is there a dedicated "update value" action anywhere?
20. Balance-history import: how are overlaps resolved, can an import be undone, and does it work for every account type?
21. How is percent change shown when the starting value is zero or negative, or for debt accounts (sign convention)?

Investments

22. Full list of holdings columns and sort options; whether quantity, price, day change in percent and gain in percent are shown.
23. Is there any allocation view (asset class, sector, account) or a watchlist of securities not owned?
24. Full list of investment transaction types and the type-specific fields.
25. Performance tab: the TWR view options, whether results are annualized, the minimum history required, and whether manual accounts get performance at all.
26. Contents of the holding detail "market stats" block.
27. Are tax lots visible anywhere for connected accounts?

Alerts and settings

28. The complete notification list with default thresholds and default channel states; which have editable thresholds.
29. Notification list behavior: read and unread, dismiss, retention, deep links.
30. Lead time of the upcoming-bill alert, and the "near target" percentage for watchlists.
31. The full Settings tree on web, including everything under General and Profile.
32. What a shared member can and cannot do in practice (settings, deleting accounts, inviting others).
33. Is there any user-configurable two-factor option?

Extras

34. Retirement planner: how are the high and low bands generated, and what are the selectable return and contribution-growth options?
35. Health score: the scale, the banding, and the pillar and indicator weights.
36. Attachments: size and count limits; whether they can be listed or filtered across transactions.

---

## 12. Sources

Primary help centre. Each item below is an article under `https://support.simplifi.quicken.com/en/articles/` (an older host, help.simplifimoney.com, serves the same articles). The article index is at https://support.simplifi.quicken.com/llms.txt.

- Dashboard and navigation: `3357180-getting-to-know-your-dashboard`, `4564905-getting-to-know-your-dashboard-on-the-mobile-app`, `11366249-quicken-simplifi-mobile-app-widgets`
- Reports: `4592676-using-reports-on-the-quicken-simplifi-web-app`, `4730541-using-reports-on-the-quicken-simplifi-mobile-app`, `14812140-handling-transfers-in-reports`, `4606217-tracking-refunds-in-quicken-simplifi`, `12832042-using-the-spending-and-income-tabs-in-quicken-simplifi`, `16648530-using-the-spending-dashboard-in-quicken-simplifi`, `3404263-how-to-export-transactions-from-quicken-simplifi`, `7855762-can-i-print-in-quicken-simplifi`
- Inclusion rules: `3569626-how-to-exclude-and-include-transactions-from-reports-and-the-spending-plan`, `5160316-how-to-exclude-accounts-from-reports-and-the-spending-plan`, `3352152-how-do-transfers-work`, `8241194-how-investment-transactions-are-handled-in-reports-and-the-spending-plan`
- Net worth and assets: `13337631-using-the-net-worth-feature`, `17039469-using-the-net-worth-feature-on-the-mobile-app`, `8912157-how-to-import-historical-balances-not-transactions-in-quicken-simplifi`, `3469358-asset-tracking-in-quicken-simplifi`, `4593261-how-to-track-loans-and-liabilities-in-quicken-simplifi`, `9406300-using-zillow-to-track-real-estate-values`, `13172060-using-kelley-blue-book-to-track-automobile-values-on-the-web-app`, `5149428-marking-accounts-as-closed`, `14624970-using-credit-card-details`, `3357429-using-projected-cash-flow`
- Investments: `4474538-tracking-investments-in-quicken-simplifi`, `4776195-tracking-investments-on-the-mobile-app`, `5624731-investing-balance-over-time`, `6542812-investing-performance-over-time`, `6540220-managing-investment-transactions`, `7919674-tracking-cryptocurrency-in-quicken-simplifi`, `5167335-how-do-my-investment-balances-update`
- Alerts: `4720196-managing-notifications-in-quicken-simplifi`, `4715000-managing-notifications-on-the-mobile-app`, `3472367-using-watchlists-on-the-web-app`
- Settings: `6443103-how-to-use-spaces-sharing-in-quicken-simplifi`, `13172063-using-privacy-mode`, `5518419-earning-achievements-in-quicken-simplifi`, `9664353-how-to-use-date-commands-in-quicken-simplifi-s-date-picker-calendars`, `3828353-what-currencies-does-quicken-simplifi-support`, `5488767-why-can-t-i-sign-in-to-quicken-simplifi`, `5672765-can-i-delete-my-data-and-start-over`
- Extras: `8981687-using-the-credit-score-feature`, `10339048-retirement-planner`, `19013202-understanding-your-quicken-health-score`, `4962798-using-bill-connect-to-track-monthly-bills`, `11408337-improved-bill-connect`, `12277458-using-the-tax-planner`, `16222411-using-expense-receipts-in-quicken-business-personal`, `13343650-using-quicken-ai-chat`, `13929605-what-you-can-do-with-quicken-ai-chat-in-simplifi`

Secondary vendor help site. Each item is a page under `https://info.quicken.com/sim/`.

- Dashboard: `navigating-your-dashboard`, `customizing-your-dashboard`
- Reports: `essential-business-reports`, `spending-report`, `income-report`, `comparing-your-finances-over-time`, `using-filters-in-reports`, `saving-exporting-and-printing-reports`, `tax-preparation-and-reporting`, `running-tax-reports`, `tax-planner`, `displaying-split-transaction-details`
- Net worth: `tracking-your-net-worth`, `net-worth-dashboard`, `exploring-changes-in-net-worth`, `reviewing-your-asset-and-debt-breakdown`, `including-or-excluding-accounts-from-net-worth`, `understanding-your-debt-to-asset-ratio`, `tracking-a-vehicle-as-an-asset`, `tracking-business-and-personal-asset-accounts`
- Planning and other: `planning-tools`, `planning-for-retirement`, `understanding-and-tracking-your-credit-score`, `sharing-your-finances-with-partners-family-or-acco`, `attaching-receipts-to-transactions`
- `managing-notifications-in-quicken-simplifi` returned not-found on direct fetch; its contents were seen only as search snippets.

Community threads under `https://community.simplifimoney.com/discussion/` (titles and search snippets only; bodies need sign-in):

- `9799/new-feature-alert-split-transactions-in-reports-watchlists-and-the-spending-plan`
- `16353/spending-report-excludes-positive-transactions-with-expense-categories-edited`
- `8835/tax-refund-should-not-be-included-in-spending-report`
- `7726/returns-credits-should-cancel-out-and-be-reflected-in-spending-after-credits`
- `14988/new-feature-alert-customize-dashboard`
- `9931/new-feature-alert-notification-settings-future-transaction-changes`

Reviews:

- https://robberger.com/simplifi-review/
- https://www.tomsguide.com/reviews/simplifi-by-quicken (search snippet only)
