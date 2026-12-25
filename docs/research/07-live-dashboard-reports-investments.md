# 07 — Live observation: navigation, Dashboard, Spending, Net Worth, Reports, Investments, alerts

Observed 2026-12-24 in the reference web app (version string in the page footer: 6.50.1), signed in to a personal-tier dataset. Read-only: nothing was saved, exported, synced or toggled. All figures, payees, account names and institutions are deliberately left out; where arithmetic was checked the relationship is stated without the numbers.

Conventions:

- "Observed" = seen on screen. "Checked" = recomputed from on-screen numbers and matched to the cent.
- "Not present in this dataset" = the dataset has no investment, property, vehicle or loan accounts, so those screens showed their empty states only.
- Labels in quotes are short control labels recorded as facts. Everything else is paraphrase.
- This doc answers the open questions in `03-reports-investments-dashboard.md` section 11; see "Answers to open questions" near the end.

---

## 1. Navigation map

### 1.1 Shell

| Region | Observed |
|---|---|
| Left rail | Icon-only rail, expands on hover to show labels. Three visual groups separated by dividers (see 1.2). A refresh-all control is pinned at the bottom. |
| Top bar | Page title on the left. On the right, in order: AI assistant button, notifications bell with an unread badge that caps at "99+", help centre, Settings (gear), profile avatar (initials). |
| Accounts panel | Only on the Dashboard (left column, about 30% width). Not shown on Spending, Net Worth or Reports. |
| Floating button | An AI chat launcher sits bottom-right on every page. Out of scope. |
| First-visit tours | Spending and Net Worth each show a dismissible "take a tour" card bottom-right on first visit. Escape closes it. |

### 1.2 Left rail sections and URL paths

| Group | Section | Path |
|---|---|---|
| 1 | Dashboard | `/` |
| 1 | Transactions | `/transactions` |
| 1 | Health Score (flagged "New") | `/health-score` |
| 1 | Spending | `/spending` |
| 1 | Net Worth | `/net-worth` |
| 2 | Spending Plan | `/spending-plan` (sub-paths such as `/spending-plan/bills?date=YYYY-MM-01` exist) |
| 2 | Savings Goals | `/goals` |
| 2 | Bills & Income | `/upcoming` |
| 2 | Planning Tools | `/planning-tools` |
| 3 | Investments | `/investing` |
| 3 | Watchlist | `/watchlist` |
| 3 | Reports | `/reports` |

Notes:

- Deep links work: loading any path directly lands on that section after a brief sign-in check.
- The rail order differs from the help-centre order: Health Score, Spending and Net Worth sit in the first group with Dashboard and Transactions; planning features are the second group; Investments, Watchlist and Reports are the third.
- No QBP sections appear on the personal tier.

### 1.3 Accounts panel (Dashboard only)

- Header: title, a Privacy Mode toggle (eye icon) right next to the title, a "New" button (add institution), and a three-dot "balance options" menu.
- Tree, all collapsible: "All Accounts" total row, then "Banking" with sub-groups "Cash & Checking", "Credit" (flagged "New"; holds the credit card and the line of credit together), "Savings". Each account row shows a connection-status icon (tooltip gives the sync cadence) and its balance.
- An account that funds savings goals shows two indented sub-rows under it: amount reserved for goals, and available balance. Checked: reserved + available = the account balance.
- Empty groups are shown as cards with an add button each: "Investments", "Assets", "Liabilities", each with a one-line hint of what belongs there.
- Checked: "All Accounts" = sum of the group totals.
- The panel total did not equal the Net Worth page total. The whole difference sat on one credit account, whose balance differed between the two screens (see 4.6).

---

## 2. Dashboard (`/`)

### 2.1 Layout model

- Greeting line with the user's first name, and a "Customize" button top-right.
- Two-column tile grid to the right of the accounts panel. Tiles are either half-width or full-width; height is fixed per tile type and not user-resizable. Half-width tiles pair up in order; a half-width tile with no partner leaves a gap.
- Full-width tiles in this layout: Net Worth, Spending Plan, Savings Goals, Watchlist. All others are half-width.
- The page scrolls as one long column; with all 16 tiles on it is roughly five screens tall at 900 px.

### 2.2 Tiles, in default order

All 16 were enabled in this dataset. "Window" is the fixed period the tile covers; none has a per-tile period control except Net Worth.

| # | Tile (title on tile) | Width | Window | Contents | Footer / click-through | Empty state |
|---|---|---|---|---|---|---|
| 1 | Recent Transactions | half | Current week, Monday to today | Subtitle: total spent this week. Then rows: payee, category, amount, short date. Only this week's rows were listed (two in this dataset), so it is week-scoped, not "latest N". | Button to all transactions | Not seen |
| 2 | Review Transactions | half | Mixed | Header link "Review all (N)" with the total count of unreviewed transactions. Four sub-cards, each a count plus a signed total: "Last 30 days" (to review), "Uncategorized" (need a category), "Large amount(s)", "Bills & Subscriptions". | Each sub-card opens the register with that filter | Not seen |
| 3 | Health Score | half | n/a | Gauge of three nested arcs, overall score, a rating chip, the three pillar scores (Control, Growth, Resilience), one line of advice. | Health Score page | Not seen |
| 4 | Net Worth | full | Dropdown, default "1 year" | Current value, change in currency and percent with a direction icon, "N / N accounts" count, area-line chart. | Net Worth page | Not seen |
| 5 | Bills & Income | half | Recent past and upcoming | Paged carousel, four cards per page (2 x 2): date, payee with icon, amount (income prefixed with "+"), status chip (for example "Past"). Prev/next arrows. | Button to all bills and income | Not seen |
| 6 | Income | half | "Recent 6 Months" | One bar per month, six months including the current partial month. | Income report | Not seen |
| 7 | Spending | half | "Recent 6 Months" | One bar per month, same window. | Spending report | Not seen |
| 8 | Top Spending Categories | half | "This Month" | Donut plus a legend of the top six top-level categories with amounts. | Spending | Not seen |
| 9 | Potential Recurring | half | n/a | Subtitle "N potential items found". Carousel of cards: payee, amount, detected frequency, with "Dismiss" and "Create New" actions. | Actions on card | Not seen |
| 10 | Spending Plan | full | Current month | Left: donut split into Available, Bills, Planned, Other, Goals, with the available amount and a per-day figure. A prompt to finalize last month's plan. Right ("Planned Spend"): cards per planned item with amount available, a progress bar and "Spent X of Y". | Spending Plan | Not seen |
| 11 | Savings Goals | full | Current month | One card per goal: name, progress bar with percent, saved so far, "contributed this month X of Y", left to save. A second slot invites creating a goal. | Goals | Second slot is the empty state: prompt plus "Create Goal" |
| 12 | Watchlist | full | Month, 12 months, YTD | One card per watchlist: name; 12-month monthly average; year-to-date total; and for this month: spent so far, projected, target. A second slot invites creating one. | Watchlist | Prompt plus "Create Watchlist" |
| 13 | Holdings | half | n/a | Not present in this dataset. | — | Illustration, one line, add-investment-account button |
| 14 | Investments | half | n/a | Not present in this dataset. | — | Illustration, one line ("market value over time"), add-investment-account button |
| 15 | Achievements | half | n/a | "Collected N/24". "Recently earned" badge row. "Up next" list of four badges, each with a progress bar and a current-streak or count line. | Achievements | Not seen |
| 16 | Credit Score | half | n/a | Not enrolled. | — | Gauge illustration, one line, "Get Started" |

Checks made on dashboard numbers:

- Top Spending Categories: the six amounts equal the top six rows of the Spending page for the current month to date. So the web tile is month-to-date, not "last 30 days" as the help page says.
- Net Worth tile value and change equal the Net Worth page at the same range.
- Recent Transactions: the subtitle total equals the sum of the listed rows, and the rows are exactly those dated from this week's Monday.
- Watchlist card, for a watchlist on one top-level category:
  - "spent so far" this month equals that category's row on the Spending page;
  - "year to date" equals that category's Total in the Spending table view;
  - "12 month monthly average" equals that total divided by 12 (the window is the 12 calendar months ending with the current one, partial month included);
  - "projected" = spent so far / days elapsed in the month x days in the month (straight-line extrapolation).
- Spending Plan tile: the per-day figure = available amount / days left in the month, counting today.
- Savings Goals card: percent = saved so far / (saved so far + left to save).
- Review Transactions totals are signed sums (expenses negative), unlike the Spending views, which show spend as positive.

### 2.3 Customize panel

- Opens as a right-side drawer titled "Customize Dashboard" over a dimmed page.
- One row per tile: drag handle, on/off switch, tile name. 16 rows, in current display order: Recent Transactions, Review Transactions, Health Score, Net Worth, Bills & Income, Income report, Spending report, Top spending categories, Potential Recurring, Spending Plan, Savings Goals, Watchlist, Holdings, Investments, Achievements, Credit Score.
- Footer: "Reset to defaults" on the left; "Cancel" (and a confirm button) on the right. So edits are staged in the drawer and applied on confirm, not live per switch.
- No up/down arrow buttons were visible at this width; ordering is by drag handle.
- No per-tile size, period or content options. Tiles for features with no data cannot be auto-hidden; they show their empty state until switched off.
- Escape closes the drawer without applying.

---

## 3. Spending page (`/spending`)

This is a separate analysis page, distinct from the Spending report under Reports.

### 3.1 Header controls

| Control | Options / behavior |
|---|---|
| "View spend by" | Month, Quarter, Year (segmented; default Month). |
| Accounts | Dropdown, default "All accounts". |
| Page options (three dots) | One item: "Hide cents" (checkbox). |

### 3.2 Period chart

- Title is the selected period (for example the current month) with its exact date range underneath. An asterisk marks a period still in progress, both in the range text and on the axis label.
- Bar chart of total spend per period: 12 bars in Month mode (the calendar year so far, January to December), selected bar emphasized. Months with no data are simply empty.
- The bar chart is the period picker: the rest of the page reflects the selected bar.

### 3.3 Summary cards

| Card | Definition (checked) |
|---|---|
| Income | Total income for the period, shown with "+". Clickable: opens the income breakdown. |
| Total spent | Shown as a negative number. Equals the sum of the category rows below. |
| Remaining | Income minus total spent. |
| Savings rate | Remaining divided by income, as a percent with one decimal, plus a rating chip (a word such as "Fair") and an info tooltip. |

### 3.4 Breakdown views

Five views (icon buttons, tooltips give the names), and a grouping switch Tags / Payees / Categories (default Categories).

| View | What it shows | Extra controls |
|---|---|---|
| Stacked chart (default) | One row per top-level category: a solid bar for the current period and, when comparing, a hatched bar for the comparison period, each with its amount. Right column "Difference" with a "%" / "$" switch: a chip with direction arrow and value. When the comparison amount is zero the chip reads "New spend". Column header states the comparison span, and is sortable. | Compare menu; search box for categories |
| Pie chart | Donut with a legend: name, amount, share of total spend in percent. Each legend entry is a button (drill-down). | Sort dropdown (default "Largest spent") |
| Flow chart | Sankey, left to right: income categories → total income → two branches, total spent and remaining → expense categories. Every node shows amount and percent of total income. | Sort dropdown |
| Table view | Heat-map matrix: rows are categories; columns are all 12 months of the year (current one marked in progress), then "Total", then a last-month-versus-this-month change chip ("%" / "$" switch) with a sparkline. Category column is pinned; month columns scroll horizontally. Cell shading intensity follows spend ("Less … More spend" legend). Empty cells show a dash. Rows with nothing this month show "No spend yet". | Search box; column sort |
| Transactions | "Transaction Activity" grid for the selected period: checkbox, Date (default sort, newest first), Account, Payee, Category (the actual subcategory), Exclusion, Amount. A line above the grid says how many excluded transactions are hidden, with an eye toggle to reveal them. Search box with a "Shortcuts" helper, an export button, and a gear for columns. | — |

Observed rules:

- Categories roll up: the chart, pie, flow and table views list top-level categories only, while the Transactions view shows each line's own subcategory.
- "Uncategorized" is an ordinary row among the categories.
- Amounts are positive magnitudes for spending. A credit inside an expense category is shown with a leading "+" in the transaction grid.
- Refunds net. In the table view one category had a month whose cell was a "+" amount (credits exceeded charges that month). Checked: that row's Total equals the sum of the other months minus that credit. So category totals are signed sums of charges and credits, not charges only.
- Percent shares: the pie uses total spend as the base; the flow chart uses total income as the base for every node.

### 3.5 Compare menu (Stacked chart view, Month mode)

Options: "Same period last year", "Prior month" (the active one here), "Year to date average", "3-month average", "6-month average", "12-month average", and "Don't compare". A dot on the button marks an active comparison and an X clears it. Hovering the button shows the two spans being compared.

Checked behavior:

- Prior month on a partial month compares like with like: the 1st through today's day-of-month against the 1st through the same day of the previous month. The column header and tooltip state both spans.
- Difference percent = (current − comparison) / comparison. The chip shows the magnitude with an arrow; direction is by arrow, not by sign.
- The table view's change column does not use the same base: it compares the current partial month against the whole previous month. The same category therefore showed two different percentages in the two views. Worth avoiding in SimplyOpen: pick one rule and label it.

---

## 4. Net Worth page (`/net-worth`)

### 4.1 Controls

| Control | Observed |
|---|---|
| Range | 1M, 3M, 6M, 1Y, 5Y, QTD, YTD, All (segmented; 1Y was selected on arrival and the dashboard tile showed the same range). |
| Accounts included | Text "Accounts included: N of M" with an info icon. |
| Add account | Primary button. |
| Page menu | Three dots (contents not opened; see Still unknown). |
| Graph view | Dropdown: "Total net worth" and "Assets vs. debt" as a radio pair; then "Assets" and "Debt", each opening a sub-menu. |
| Collapse | Chevron that folds the chart away. |

### 4.2 Chart block

- Label, current net worth, then change over the range as currency and percent with a direction icon, and the range in words.
- Area-line chart. At 1Y the line is plainly daily (individual day steps are visible across the year), so daily points are kept for at least a year. Stretches without new data are drawn flat (last value carried forward).
- The y-axis spans negative values when net worth is negative.
- A row of AI question chips sits under the chart. Out of scope.

### 4.3 Accounts panel

- Two collapsible sections, "Assets" and "Debt". Each header: change over the range (currency and percent, direction icon, range label) and the section total.
- Under each, one collapsible row per account type with the number of accounts, the change over the range, and the type total. Types seen: Cash & Checking, Savings (assets); Credit Cards, Line of Credit (debt).
- "Line of Credit" is its own debt type here, separate from credit cards and loans.
- Debt totals and debt account balances are shown as negative numbers.

### 4.4 Debt to Asset Ratio

- Percent, a rating chip (a word; "Critical" in this dataset, where debt exceeds assets many times over), a horizontal bar, and one line of advice. So the app does attach bands and advice to the ratio, contrary to the help page.
- Checked: ratio = |total debt| / total assets, rounded to a whole percent. It is not capped at 100%.

### 4.5 Breakdown

- Tabs "Assets" / "Debt"; a "$" / "%" switch.
- Shows the side's total, one stacked horizontal bar, and a legend row per account type with its amount (or share).

### 4.6 Arithmetic checked

- Net worth = total assets − |total debt|.
- Section total = sum of its type rows.
- Percent change = |change| / |value at start of range|, shown unsigned; the direction icon and colour carry the sign. This holds for net worth, assets and debt, including when the starting value is negative.
- For debt, a growing balance is shown as a negative change with a "down" icon (it is treated as net worth getting worse, not as "debt up").
- The credit card balance on this page was not the one in the Dashboard accounts panel. The gap between the two page totals equals that one account's difference. The accounts panel has a "balance options" menu, so the two screens appear to use different balance bases for the same account (most likely with and without pending items). Not confirmed which is which.

---

## 5. Reports (`/reports`)

**Limitation that shapes this whole section.** Report bodies are computed on the server: opening a report fires a "generate report" request, and in the embedded browser used for this session that request was blocked (cross-origin error), so every report body showed its empty state. Every control around the body was observable; the tables, charts, totals and drill-downs were not. Nothing below about report *content* is confirmed.

### 5.1 Reports home

| Element | Observed |
|---|---|
| Tab strip | "Home" plus one tab per open report, each with a close control. A bookmark icon marks a saved report; a dot marks unsaved changes. Open tabs persist across visits (three were already open on arrival). |
| Right-hand icons | "Saved reports" (toggles a side panel) and "Search reports". |
| New-report gallery | Eight cards, each a name plus a one-line purpose: Spending, Spending Summary, Income, Income Summary, Income & Expense, Net Worth, Taxes, Savings. Below them one full-width row, Monthly Summary, tagged "Snapshot" (it is a fixed-format digest, not a configurable report). |
| Saved reports panel | One row per saved report: name, the saved date range as a subtitle (the range is stored as a preset name such as "Recent 6 months", not as two dates), and a per-row options menu (not opened). |
| Report URL | `/reports/<numeric id>`: an open report, saved or not, is a server-side object with its own id. |

### 5.2 Report page chrome (seen on an already-open Spending report)

- Title row actions: "Reset report", "Save", export (download icon), print, and a three-dot actions menu (not opened).
- Toolbar, left: date-range button showing the current preset; "Filters"; "Compare".
- Toolbar, right: "Report type" dropdown (showed "Transaction"; the other value was not opened, presumably the summary form) and "Group rows" dropdown (showed "Category").
- Body: a section title built from the settings ("Expense transactions by category") with a gear for table settings (not opened).
- Empty state: a "no data" message with a hint to widen the date range or clear filters.
- All three popups (date, filters, compare) are staged: nothing changes until an explicit apply button; "Cancel" discards.

### 5.3 Date-range popup

Left column of presets, in four groups:

| Group | Options |
|---|---|
| To-date | Month to date, Quarter to date, Year to date |
| Last full period | Last month, Last quarter, Last year |
| Rolling | Recent 2 months, Recent 3 months, Recent 6 months, Recent 12 months |
| Custom range | Fixed, Dynamic |

- **Fixed**: start and end date fields (each clearable) over a two-month calendar with previous/next arrows. Today is outlined; future days are greyed out.
- **Dynamic** (an auto-updating range), three modes:
  - "Since": a fixed start date through today. Shows the resulting span as "start – Today".
  - "Last": the previous N complete periods (for example the previous full week).
  - "Recent": from the start of a period N periods back through today.
- Footer: "Cancel" / "Apply Dates".
- No "All time" preset and no "This week" preset were listed.

### 5.4 Filters popup

Three columns: a dimension list on the left, a value picker in the middle, a running summary of what is selected on the right ("No filters selected" when empty). Footer "Cancel" / "Apply".

| Dimension | Picker |
|---|---|
| Categories | Search box, "Select all", checkbox tree with expanders. The tree includes "Uncategorized" as an ordinary selectable value, and also the transfer-like system categories (transfer, credit card payment, balance adjustment, opening balance) and the income categories. |
| Payees | Search box, "Select all", flat checkbox list. |
| Tags | Same pattern. No "untagged" value was found (this dataset may simply have no tags; inconclusive). |
| Accounts | Same pattern. |
| Advanced | Four "show only" radio pairs: bills & subscriptions / not; excluded in reports / not; excluded in spending plan / not; reviewed / not reviewed. |

Not present: amount range, date-within-range, flag or note filters, text search over memo, and any include/exclude switch per dimension (filters are include-only).

### 5.5 Compare menu

Options found: "Prior period", "Prior year", "Custom". The tooltip describes it as comparing the same report across date ranges. What the comparison adds to the body (extra columns, a second series) could not be seen.

### 5.6 Related: the Spending page is the richer analysis surface

Most of what the desk research attributed to reports (stacked chart, pie, flow diagram, heat-map table, transaction list, tag/payee/category grouping, six compare modes) lives on the Spending page (section 3), not in Reports. Reports adds saving, export, print, custom and dynamic ranges, and multi-dimension filters.

---

## 6. Investments (`/investing`)

Not present in this dataset: there are no investment accounts, so only the frame was visible.

- Four tabs under the page title: "Portfolio", "Balances", "Performance", "Transactions".
- With no accounts, the Portfolio tab is a single centred empty state: a heading, one sentence, and an add-account button. The sentence mentions accounts, holdings, market data and news, so a news feed is part of the page.
- The Dashboard has two separate tiles for this area, "Holdings" and "Investments", both in their empty state with an add-account button.
- Script bundle names loaded with the page suggest a manual holding form, a balance graph and symbol normalisation. That is a hint only.
- Holdings columns, performance metrics and ranges, allocation views and the transaction form were not observable. Section 8 gives the field and type lists learned from the data connector instead.

---

## 7. Notification settings (`/settings/notifications`)

### 7.1 Settings tree (left list on every Settings page)

General, an AI-assistant page, Accounts, Categories & tags, Notifications, All recurring, Rules, Spaces & sharing, Transfer activity. Only Notifications was opened. (Profile, security and billing are reached from the avatar menu and were out of bounds.)

### 7.2 Page layout

- A highlighted "pause all notifications" row at the top with one switch (off).
- A "Customize" list: one card per notification type, sorted alphabetically.
- Each card: name; a one-sentence trigger description with the threshold value inline; a pencil next to the sentence when the threshold is editable; one chip per delivery channel the type supports ("Email", "Push", "In app"), each chip a toggle; a divider; a master on/off switch for the type.
- Editing a threshold is inline: the value in the sentence becomes a numeric spinner field and "Save" / "Cancel" buttons appear under it. Explicit save; cancelled without change.
- Thresholds are one global value per type. There is no per-account, per-category or per-payee threshold, no quiet hours, no digest frequency, and no way to add a custom alert.

### 7.3 The complete list (22 types)

All 22 master switches were on and every offered channel chip looked enabled, so the "default state" below is what this account showed, not a confirmed factory default. Threshold values are the ones displayed; they are round numbers and are presumed to be the defaults.

| # | Type | Fires when | Threshold (editable) | Channels offered |
|---|---|---|---|---|
| 1 | Achievement badge earned | A badge is earned | none | Email, Push, In app |
| 2 | Available to spend low | The spending plan's remaining amount is at or below a floor | amount, 10 | Email, Push, In app |
| 3 | Bank fee | A bank fee of at least the amount posts | amount, 5 | Email, Push, In app |
| 4 | Bill paid | A recurring bill or subscription is matched as paid | none | Email, Push, In app |
| 5 | Bills to income percentage | Reports the share of the month's expected income that goes to bills | none (informational) | Email, Push, In app |
| 6 | Credit Score: New Alert | A new alert appears in the credit file | none | Email only |
| 7 | Credit Score: New Credit Report | The monthly credit report is ready | none | Email only |
| 8 | Extra paycheck month | The current month is expected to contain an extra paycheck | none | Email, Push, In app |
| 9 | Goal contribution | Reminder to contribute to goals | none | Push, In app |
| 10 | High credit card balance | A credit card balance rises above the amount | amount, 5000 | Email, Push, In app |
| 11 | Income received | A recurring income item is matched as received | none | Email, Push, In app |
| 12 | Large deposit | Any deposit of at least the amount | amount, 500 | Email, Push, In app |
| 13 | Large transaction | Any transaction of at least the amount | amount, 500 | Email, Push, In app |
| 14 | Low bank account balance | A bank account's available balance drops below the amount | amount, 200 | Email, Push, In app |
| 15 | Monthly summary | Month-end digest of income and expenses | none | Email, Push, In app |
| 16 | Planned expense nearing or over limit | A planned expense is within a percentage of its limit, or over it | percent, 10 | Push, In app |
| 17 | Projected low bank account balance | The projected available balance is forecast to drop below the amount | amount, 500 | Email, Push, In app |
| 18 | Refund status | An expected refund arrived, or did not arrive by its expected date | none | Push, In app |
| 19 | Spending update | Difference between this month's and last month's spending | none | Push, In app |
| 20 | Uncategorized transactions | Count of new uncategorized transactions | none | Email, Push, In app |
| 21 | Upcoming bills | Count of bills due in the coming week | none (lead time fixed at one week) | Email, Push, In app |
| 22 | Watchlist approaching or over target | Watchlist spending is within a percentage of its target, or over it | percent, 10 | Push, In app |

Patterns worth copying into the model:

- Nine types have an editable threshold: seven amounts (2, 3, 10, 12, 13, 14, 17) and two percentages (16, 22).
- Five types are in-product only, with no email channel (9, 16, 18, 19, 22): the reminders and nudges. Two are email only (credit bureau). The other fifteen offer all three channels.
- The two "nearing or over" types combine a warning band and a breach in one type; there is no separate "over" alert.
- Low balance exists twice: on the actual available balance and on the projected balance, with separate thresholds.
- Several types are digests or counts (5, 15, 19, 20, 21), not per-event alerts.
- No investment alerts (price move, large holding change) and no net-worth milestone alert exist.

### 7.4 Not observed

The bell list itself (read/unread handling, dismissal, retention, deep links) was not opened: it would have put real payees and amounts on screen for no structural gain beyond what the badge already shows (an unread counter that caps at "99+").

---

## 8. Structure learned from the read-only data connector

No data was requested. The following comes from the connector's own tool descriptions and parameter schemas, which document the product's data model. Treat them as strong hints about server rules, not as observed web behaviour.

### 8.1 Transaction summaries (the engine behind spending totals and watchlists)

- Group dimensions: account, category, payee, tag, month. A group can be "without a value", so uncategorized, untagged and no-payee buckets are first-class groups.
- Category kind is an enum: ordinary category, transfer, balance adjustment, uncategorized.
- Transaction state is an enum: pending, cleared, reconciled.
- Defaults for a general summary: pending excluded, transfers and balance adjustments excluded, report-excluded accounts and lines excluded. Each is an opt-in flag.
- Defaults for a watchlist replay are different: pending included, transfers included, report-excluded lines always excluded.
- Splits: only the split lines that match the filter contribute. Totals are line-level, not transaction-level.
- Results carry income, spending, net and counts per group, plus an optional second date range computed with the same filters and groupings (the comparison is "same query, other dates").
- A watchlist returns signed actual, upcoming and net activity in chart buckets: the projection on a watchlist includes scheduled items.
- Amount minimum/maximum, keyword and reviewed filters exist in the engine even though the report Filters popup exposes no amount range.

### 8.2 Net worth and balance history

- Net worth sums assets and signed liabilities per currency. No cross-currency conversion: each currency is its own bucket.
- Accounts left out: deleted, closed, report-excluded, and savings-goal accounts. A missing balance, currency or classification makes the affected total unavailable (not zero).
- Balance history is a per-account daily series. The server can step it by day, week (Saturday), month (month end), quarter or year. Balances may be carried forward; estimated points are flagged; missing points are returned as gaps.

### 8.3 Investments

- Holding fields: account, security id, name, symbol (may be missing), quantity, market value, cost basis (when available), currency, price, price timestamp. No lot fields.
- Investment transaction types (23): add shares, buy, buy bonds, cover short sale, margin interest expense, miscellaneous expense, long-term capital gain, short-term capital gain, dividend income, interest income, miscellaneous income, reinvest long-term capital gain, reinvest short-term capital gain, reinvest dividend, reinvest interest, remove shares, return of capital, sell, sell bonds, short sale, stock dividend, stock split, unknown.
- Investment activity is searched by account, security, posting-date range and type. Miscellaneous investment income and expense can flow into watchlists and cash-flow summaries.

### 8.4 Client sync shape (from the page's own network log)

- The web client keeps a local copy of each resource (transactions, scheduled transactions, goals, watchlists, filters, holdings, report configurations, plan data) and refreshes each one incrementally by "modified after" timestamp.
- Transactions are loaded for the last five years only; the earliest transaction date is fetched separately (presumably to bound the "All" range; not confirmed).
- Saved filters are their own resource, shared by watchlists and reports.
- Reports are the exception: generated on the server per request, with the configuration stored as a server object.

---

## 9. Answers to open questions

Numbering follows `03-reports-investments-dashboard.md` section 11. Format: answer, then how it was observed. "Connector" means section 8 (documented rule, not seen on screen).

### Reports

1. **Refunds.** Netted against the category. Category totals are signed sums; a credit shows with a "+" and reduces the row total; a month where credits exceed charges shows as a "+" cell. The Dashboard top-categories tile and the Watchlist figures equal the Spending-page figures, so the same rule applies there. *How:* Spending page table view, row total recomputed from its month cells including one "+" cell; tile and page figures compared. The Spending *report* body was not visible.
2. **Savings report.** Not answered. The gallery only says it tracks savings progress over time. *How:* gallery card; body blocked.
3. **Pending.** Not confirmed on screen. Connector: pending is excluded from general summaries by default and included in watchlist activity. The Dashboard accounts panel and the Net Worth page show different balances for the same credit account, consistent with one including pending and the other not. *How:* connector schema; totals compared in 4.6.
4. **Income & Expense.** Not answered (body blocked). The Spending page has the net view: income, total spent, remaining and a savings rate with a rating chip.
5. **Summary reports' buckets.** Not answered (body blocked). The Spending page offers month, quarter and year buckets, and its table view has twelve period columns, a total, a change chip and a sparkline, but no average column.
6. **Prior period on a partial range.** Two behaviours in the same product. The Spending page's "Prior month" compare on an in-progress month uses the same day span of the previous month (day 1 to today's day number). Its table view's change chip compares the partial month with the full previous month. Percent = (current − comparison) / comparison. *How:* both recomputed on the Spending page. Reports' "Prior period" not verifiable.
7. **Filters.** No amount range and no exclude mode. "Uncategorized" is a selectable category value. No untagged value found. Advanced holds four yes/no pairs: bills & subscriptions, excluded in reports, excluded in spending plan, reviewed. *How:* Filters popup opened and cancelled.
8. **Tags.** Not answered on screen (no tag data seen). Connector: tag is a group dimension, a "no value" group exists, and contribution is per split line. Whether a two-tag line counts in both groups is still open.
9. **CSV export.** Not answered. Export was never clicked (it downloads a file).
10. **Tax report mapping.** Not answered. A Taxes report exists in the gallery; the connector exposes a tax-mapping list, so the mapping is a stored object.
11. **Monthly Summary.** Not answered beyond: it is a separate "Snapshot" entry, not a configurable report, and a matching notification delivers it by email, push and in-app.
12. **Transfer split inside an expense.** Not confirmed on screen. Connector: exclusion of transfers and balance adjustments is per line, and only matching split lines contribute, which points to "yes, the transfer line drops out and the rest stays".

### Dashboard

13. **Tiles.** Answered in section 2.2: sixteen tiles with their window, contents and empty state. Formulas checked: week-to-date sum for recent transactions; watchlist projection = spent ÷ days elapsed × days in month; twelve-month average = total ÷ 12; spending-plan daily amount = available ÷ days left including today.
14. **Layout.** Two-column grid; each tile is half or full width; order is a single list. Customize is a drawer with one row per tile (drag handle plus visibility switch), "Reset to defaults", and staged changes with cancel and confirm. Whether web and mobile share the layout was not observable.
15. **Exclusions.** Yes, by inference: the Spending transaction view hides excluded transactions (and says how many), and the tiles equal the Spending totals. Connector confirms report-excluded accounts and lines are left out by default.

### Net worth

16. **Account inclusion.** Shown as "N of M" on the page and "N / N accounts" on the tile. Persistence and web/mobile sharing not tested (would require changing it). Connector: closed, deleted, report-excluded and savings-goal accounts never count.
17. **Daily to monthly switch.** Still daily points at one year. The five-year and all-time ranges were not opened. Connector: the server can step by day, week, month, quarter or year, so coarser steps for long ranges are available.
18. **Account added mid-range.** Not answered. Connector: missing history is a gap, not zero.
19. **Editing a manual asset.** Not answered (no manual assets, and it would be a write).
20. **Balance-history import.** Not answered.
21. **Percent change sign.** Percent = |change| ÷ |start value|, shown unsigned with a direction icon, also when the start value is negative. Debt is shown as a negative number and growing debt as a negative change. Zero start value not seen.

### Investments

22. **Holdings columns.** Not on screen. Connector fields: name, symbol, quantity, price, price time, market value, cost basis, currency.
23. **Allocation view / securities watchlist.** Top level has four tabs (Portfolio, Balances, Performance, Transactions) and no allocation tab. Inside Portfolio unknown. The "Watchlist" in the rail is a spending watchlist, not a securities one.
24. **Transaction types.** 23 types, listed in 8.3. Type-specific form fields not seen.
25. **Performance tab.** Exists; contents not seen.
26. **Market stats block.** Not seen.
27. **Tax lots.** Not on screen. The connector's holding record has no lot fields.

### Alerts and settings

28. **Notification list.** Answered in 7.3: 22 types, nine with editable thresholds, channels per type. All were on in this account.
29. **Bell list behaviour.** Not opened. Only the unread badge (caps at "99+") was seen.
30. **Lead times.** Upcoming bills: a count of bills due in the coming week, not editable. Watchlist and planned-expense warnings: within 10% of the target, editable.
31. **Settings tree.** Top level in 7.1 (nine entries). Sub-pages other than Notifications not opened; Profile out of bounds.
32. **Shared member rights.** Not answered. A "Spaces & sharing" settings page exists.
33. **Two-factor.** Not answered (security pages out of bounds).

### Other

34. **Retirement planner.** Not answered (outside this brief's screens).
35. **Health score.** The tile shows an overall score, a rating chip and three pillar scores. Scale, bands and weights not captured; the full page was not opened.
36. **Attachments.** Not answered.

### New findings the desk research did not have

- The Spending page, not Reports, carries the five visualisations (stacked bars, pie, flow diagram, heat-map table, transaction grid) and six compare modes including three rolling averages and a year-to-date average.
- Savings rate (remaining ÷ income) and debt-to-asset ratio (|debt| ÷ assets) are both shown with a qualitative rating chip and a line of advice.
- "Line of credit" is its own debt type next to credit cards.
- Report date ranges can be dynamic ("since", "last N", "recent N"), and a saved report stores the range as a rule, not as dates.
- Open report tabs persist as server objects, each with an unsaved-changes marker.
- Goal-reserved money is shown as a sub-row under an account, and savings-goal accounts are kept out of net worth.

---

## 10. Still unknown

Blocked by the embedded browser (report generation request failed):

- The body of every report type: columns, totals, subtotal rows, charts, drill-down, summary versus transaction form, what "Compare" adds.
- The Savings, Net Worth, Taxes, Income & Expense and Monthly Summary reports entirely.
- The option lists of "Report type" and "Group rows", and the table-settings gear.

Not present in the dataset:

- Everything inside the four Investments tabs, holding detail, performance metrics and ranges, the manual holding and investment transaction forms.
- Property, vehicle, loan and other manual asset or liability behaviour on Net Worth.
- Tag grouping and the untagged bucket.

Deliberately not done (would write, download or expose private data):

- Export formats and CSV columns; print layout; saving a report; the saved-report row menu.
- Changing net worth account inclusion, tile layout or any notification switch, so persistence and cross-device sharing are untested.
- The bell list, profile, security, billing and sharing pages.

Simply not reached:

- Net Worth: the page menu, the account picker, the "Assets" and "Debt" sub-menus of the graph view, the 5Y and All ranges, and where history starts.
- Spending: quarter and year modes in detail; tag and payee grouping.
- Health Score page; Watchlist page; Planning Tools.
- Whether pending transactions count in spending totals (only the connector's default is known).
- Whether a two-tag transaction is counted in both tag groups.

---

## 11. Read-only audit

What was touched, so the owner can confirm nothing changed:

- Switched the Spending page between its five views and put it back on the stacked chart. The compare mode was already "Prior month" and was left as found.
- Dismissed the first-visit tour cards on Spending, Net Worth and Reports with Escape (this may mark the tours as seen).
- Opened and cancelled: the Dashboard customize drawer, the Spending options and compare menus, the Net Worth graph-view menu, the report date popup (including the dynamic mode), the report filters popup, and one notification threshold editor.
- Opened one already-open report tab. No report was created, saved, reset, exported or printed.
- Never clicked: save, export, refresh, add account, any switch or channel chip.
- The data connector was used only for its tool definitions; no account, transaction or balance data was requested through it.
