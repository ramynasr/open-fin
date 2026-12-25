# 06 — Live observation: plan, recurring, goals, watchlists

Read-only walk through the reference product's web app (desktop layout, 1440x900) on
2026-12-24, plus the read-only data connector for object shapes (field names and enum
values only). Nothing in the account was changed: editors and menus were opened and then
closed with Cancel / X / navigation.

All payees, account names, institutions, balances and amounts are replaced by placeholders
("Bill A", "$X"). Arithmetic is stated as relationships. Only function is recorded: no help
copy, colours, artwork or branding. Short control labels and option names are quoted as facts.

Legend: "verified" = checked against on-screen figures to the cent; "seen" = present on
screen; "connector" = learned from the data connector's object shape, not from the UI.

Contents
1. Spending plan page (current, future, past month)
2. Plan sections: Income, Bills, Planned Spend, Other Spend
3. Reminder menu and Edit Reminder drawer
4. Series editor (create / edit) and frequency forms
5. Bills & Income page: Overview, Cash Flow, All Series, View Series, Refunds
6. Savings goals: list, detail, edit, contribute
7. Watchlists
8. Connector object shapes
9. Answers to open questions (02 §10.4, numbered 1–31)
10. Still unknown

---

## 1. Spending plan page

URL scheme: `/spending-plan` (income section), `/spending-plan/bills`,
`/spending-plan/planned-spending`, `/spending-plan/spent-so-far`, each with
`?date=YYYY-MM-01`. The month is therefore addressable and bookmarkable.

### 1.1 Layout (current month)

Two panes.

Left pane (summary, always visible):
- Month title with previous / next arrows. Current month uses the full month name; other
  months use an abbreviated month and gain a "Today" button that jumps back.
- Five stacked, selectable rows, each with a sign and a total:
  Income (+), Bills (−), Planned Spend (−), Other Spend (−), Goals (−).
- An "equals" block: the "Left this month" figure, a donut of the parts, and a
  "$X left per day" line.
- There is no intermediate "income after bills & savings" line.

Right pane (detail): the section selected on the left. Common header: section name, section
total, a help (?) button, an add button named after the section ("+ Income", "+ Bills",
"+ Expense"), and a kebab menu.

### 1.2 Arithmetic (verified)

- `left = income − bills − planned − other − goals`, exact to the cent, in the current
  month, a future month and a past month.
- Current month: `per_day = left / days_remaining`, where days remaining INCLUDES today
  (on the 24th of a 31-day month the divisor was 8).
- Future month: `per_day = left / days_in_month`.
- Past month: no per-day line at all. "Left" may be negative and is shown as such; the
  donut degrades to a single ring.

### 1.3 Future month

- Fourth row is renamed "Projected Spend"; its pane is "Projected Other Spend" with three
  radio options:
  1. Don't project (the selected default here).
  2. Use a custom amount — one currency field.
  3. Use my average spending from the last [N] completed months — N is a select, showing
     12; plus a checkbox "Plus a buffer of [20] %".
- The buffer is a PERCENTAGE, default 20. The lookback default is 12 completed months.
- Below: a bar chart of the last 12 completed months with a dashed reference line, its
  amount, and a note that spending is at or below that line 50% of the time (i.e. the line
  is the median month, not the mean).
- The pane has only a help button, no kebab.
- Income, Bills, Planned Spend and Goals are populated from reminders / targets as usual.

### 1.4 Past month

- A banner asks the user to resolve outstanding items to see how the month really went,
  with the instruction to link or delete past scheduled payments, a "Show me" link, counters
  per section ("n Income", "n Bills") and a dismiss (×) button. It was present on a past
  month that still had past-due unlinked reminders.
- "+ Expense" and the planned-item row kebabs are still present in a past month.

### 1.5 Month range

- Months several years ahead render when addressed by URL (3.5 years ahead was tried).
- Reminders ("Upcoming" rows) exist in month +13 but not in month +14 or later, so the
  reminder horizon is about 13 months; later months show only non-reminder content.

---

## 2. Plan sections

### 2.1 Income

- Two groups: "Included this month" and a collapsible "Excluded this month (n)".
- Row: name | day-of-month chip | status chip | category (inline picker) | recurring icon
  when the row comes from a series | signed amount (inline-editable field) | row kebab.
- Status chips:
  - Received — linked to a posted transaction.
  - Past — expected transaction was not found near the expected date (tooltip says so).
  - Upcoming — not linked yet (tooltip says so).
- Posted income that belongs to no series (interest, one-off deposits) appears in
  "Included" automatically.
- Verified: section total = sum of all included rows = received + past-due unlinked +
  upcoming. A past-due unlinked reminder keeps counting at its reminder amount.

### 2.2 Bills

- "Included this month" contains three collapsible groups, each with a subtotal:
  Regular Bills, Subscriptions, Transfers & Credit Card Payments. Then "Excluded this
  month (n)", collapsed.
- Row shape as for income; chips are Paid / Past / Upcoming.
- Verified: section total = sum of group subtotals = sum of rows.
- Verified: a PAID row shows the LINKED TRANSACTION's amount and date, not the reminder's.
  Example pattern: a weekly bill whose posted payments fall on a different weekday and for
  a slightly different amount than the series; paid rows carry the posted weekday and
  amount, open rows carry the series weekday and series amount.
- Past-due unlinked rows still count at the reminder amount.

### 2.3 Planned Spend

- Header: help, sort select (showing "Name"), list / grid toggle, "+ Expense", kebab.
- Row: name; "N transactions in: <category chip>"; recurring icon; a bar "Spent $x of
  $target"; an optional "+$rollover-in" label; a rollover icon with the "available with
  rollover" amount; row kebab.
- Below the rows: suggested categories (each with dismiss × and add +) and a
  "New expense" link.
- Row kebab: Release unspent funds (disabled on a rollover item) | Edit this month's
  expense | Change rollover amount | Edit expense series.
- Verified: section total = plain sum of item TARGETS, regardless of how much was spent
  (all items observed have rollover on; checked in the current and a past month).
- Verified on a past month: `available = target + rollover_in − spent`.
- A row with "0 transactions" but a non-zero, differently drawn "spent" portion: a NEGATIVE
  rollover carried in is shown as already-spent at the start of the month.
- Bill-linked transactions are not counted in a planned item of the same category: an item
  showed 0 transactions in a month where same-category bills were paid, and counted the
  same category's unlinked transactions in another month.
- Current-month rows showed available == target with no rollover-in label although the
  previous month ended with a large positive available. Cause not determined (manual
  rollover reset vs carry not applied until month close).

"Edit expense series" modal:
- Note that changes apply to all future months.
- Name (optional), Target Amount, category select, hint "average spend in this category
  each month: $x", toggle "Roll remaining balance over each month" (with info), buttons
  Delete Series | Update.
- Category select: single choice, searchable, "Most Used Categories" then "All Categories"
  as a tree with fly-out chevrons; a parent category is selectable.

"Add Planned Expense" modal ("+ Expense"):
- Radio: Recurring expense | "<Mon YYYY> only" (the month being viewed).
- Name (optional), Target amount, category select (default Uncategorized), the same
  average hint, rollover toggle (default off), Create.

Not opened: "Edit this month's expense", "Change rollover amount".

### 2.4 Other Spend (slug `spent-so-far`)

- Bubble chart by top-level category (rounded amount and percent).
- "Transaction Activity" grid: search with shortcuts, export, "+ New"; columns: select,
  Date, Account, status, Payee, Category, Exclusion, Amount, column settings.
- Section kebab: only "Hide excluded transactions".
- Verified: total = sum of expenses − sum of credits. A rebate row (shown with "+")
  reduces the total.
- Rows come from every spending-capable account type seen (chequing, card, savings,
  credit line).

### 2.5 Goals (slug `goals`, pane title "Savings Goals")

- Header: total, help, "+ Goal", kebab.
- Groups "Included this month" and collapsible "Excluded this month (n)", as in the other
  sections.
- Row: icon; goal name; a sub-line "$saved / $target by <Mon YYYY>"; a status chip
  ("Not contributed" seen); "$contributed-this-month of $monthly-target"; the amount
  counted in the plan as an inline-editable field; row kebab.
- Verified: the section total is the goal's PLANNED monthly contribution, counted in full
  from the start of the month even though nothing had been contributed yet. The plan
  reserves the intention, not the actual transfer.
- The edit-goal dialog (6.3) holds the switch that decides whether a goal's planned
  contribution is subtracted in the plan at all.

---

## 3. Reminder menu and Edit Reminder drawer

Reminder row menu (plan rows; the same reminder rows appear on Bills & Income):
- Link to transaction (match with recent activity)
- Mark as paid (states that it adds to transactions)
- Edit reminder
- "Exclude from:" with a checkbox Spending Plan
- View Series
- Dismiss reminder

The product's term for removing one occurrence is "dismiss"; no "skip" wording was seen.

Edit Reminder drawer:
- Read-only header: payee and account.
- Amount; Date (picker); "Already received? Link transaction"; Assign Splits (applies when
  transactions match the series).
- Exclude From: [ ] Spending Plan (affects the plan); [ ] Reports (affects reports,
  watchlists and the bills & payments summary).
- Footer: Dismiss reminder | Edit Series | Update.

---

## 4. Series editor

### 4.1 Entry points

- Plan "+ Bills" / "+ Income" and Bills & Income "+ Series".
- First step is a drawer "Add bill": pick an existing transaction to make recurring
  (search box + recent transactions: date, payee, category, amount). Footer:
  "Couldn't find? Add manually" | Cancel | Create.
- "Add manually" opens "Create Series" with the same two tabs as the edit drawer.
  Defaults: Type from the entry point (Bill), Category Uncategorized, Amount 0.00, Match
  Criteria Auto Match, Frequency "Every month" on today's day number, next due = today, no
  end. Footer: Cancel | Create.
- All Series row menu (5.3) and "Edit Series" in the reminder drawer open the edit form.

### 4.2 Tab "Basic Details"

- Name; Account (select); Type (select: Bill, Subscription, Transfer, Income); Category;
  Tags; "Assign Splits" button; "Exclusions" button.
- Amount (described as an estimate until the actual arrives) with "Match Criteria":
  - Auto Match (system chooses the tolerance; value not disclosed)
  - Any Amount
  - Exact Amount
  - Limited Range — shows the computed range; verified = amount × 0.85 … amount × 1.15.
- Summary card: Next due date / Frequency / End date ("No end") with an Edit link and a
  generated sentence (e.g. "Repeats every 2 weeks on Monday.").
- "End Series": stops generating reminders, keeps the record.
- Footer (edit): Delete | Cancel | Update.

### 4.3 Tab "Frequency & Occurrence"

- Frequency select; a sub-form that depends on it; the generated sentence; Next due date
  (picker); End date (optional) (picker); a live "Next 6 payments" preview (date, account,
  signed amount; shows a "specify account" placeholder until an account is chosen).
- End condition: an optional end DATE only. No "after N occurrences".
- On an existing series the "next due date" was a date already in the past: it is the
  oldest unresolved occurrence, and the preview starts there.

Frequency options, in menu order with the menu's dividers:
1. One-time payment
2. Every week | Every month | Every year
3. Twice a month | Every quarter
4. Every X days | Every X weeks | Every X months | Every X years
5. Multiple fixed dates

Sub-forms opened:
- Every X weeks: "Every [n] weeks" number + weekday chips Mon…Sun, multi-select.
- Every month: segmented choice
  - "Day of the Month": multi-select of day numbers (one or more days).
  - "Day of the Week": weekday select (defaults to today's weekday) + multi-select of
    occurrences in the month; the default chip was "Last".
- Twice a month: "Select two days" multi-select, default 1st and 15th; the next due date
  jumps to the next matching day.
- Multiple fixed dates: day select + month select ("Repeats every 24th of December");
  next-due and end fields were not shown in that state.

Not opened: One-time payment, Every week, Every year, Every quarter, Every X
days / months / years.

---

## 5. Bills & Income page (`/upcoming`)

Tabs: Overview (`/upcoming`) | Cash Flow (`/upcoming/cash-flow`) | All Series
(`/upcoming/recurring`) | Refunds (`/upcoming/refund-tracker`). "+ Refund" and "+ Series"
buttons sit top right on the first three.

### 5.1 Overview

- Layout toggle List | Calendar (Calendar not opened).
- Range select (showing "Next 30 days") with the resolved date range next to it
  (today → today + 30).
- Summary card for the range: Income, Expenses, Net; an info tooltip explains it projects
  from known items. Verified: Net = Income − Expenses. A note reports how many reminders
  are excluded by the user's settings.
- Reminders list: sort select ("By due date"), group header "NEXT"; row = logo, payee,
  relative due text ("tomorrow", "In 4 days", then "on <date>"), account name and account
  type, amount ("+" for income), kebab.
- Side card "Past due" with a count and info: payee, relative date ("yesterday",
  "2 days ago", then "on <date>"), amount, a past-due chip, exclusion icons, kebab.
- Past-due items are not part of the range summary (the range starts today).

### 5.2 Cash Flow (projected balances)

- Range select presets: Next 2 weeks | Next 1 month (default) | Next 2 months |
  Next 3 months | Next 6 months | Next 12 months. The resolved range is shown beside it
  (today → today + 1 calendar month). Longest horizon offered: 12 months.
- Chart: one line per selected account on a shared currency axis.
  - The x axis starts about six days BEFORE today; history is a solid line.
  - A vertical marker shows today; everything after is drawn dashed.
  - Each account line carries a marker on every date that has reminders: income days use
    a distinct marker from expense days. Several reminders on one day share one marker.
  - Hover tooltip: account name and its projected balance that day; one line per reminder
    that day (payee, signed amount); the date; the label "Projected".
- Account panel: master checkbox "Accounts" with "n of n selected"; collapsible groups
  with their own checkbox — Cash & Checking, Credit, Savings — and one checkbox per
  account, which doubles as the legend entry for that line. Credit cards and a line of
  credit are selectable alongside chequing and savings.
- Below the chart: the same Reminders list as on Overview (sort, "NEXT" group).
- No Income / Expenses / Net card on this tab.
- What is plotted: actual balance history, then starting balance ± reminders (income,
  bills, subscriptions). No plan targets or "other spending" estimate appeared as events.

### 5.3 All Series

- Search icon; sub-tabs All Active | Bills | Subscriptions | Income | Transfers |
  Canceled | Suggested.
- Row: logo; payee; "Next: $X on <date>" (the date may be in the past — oldest unresolved
  occurrence); account name and type; category and type label (Bill / Income); amount with
  frequency text ("Every month", "Every 2 months", "Every 2 weeks"); a second amount
  labelled "Yearly"; kebab "Series options".
- The "Yearly" figure is NOT amount × periods per year: monthly series showed ×1, ×3, ×4,
  ×7 and ×8 of their amount, a fortnightly one ×16. It behaves like a total of this
  calendar year's occurrences for the series (so it depends on when the series started),
  not an annualised rate. Exact rule not determined.
- Series options menu: View series | Edit series | Connect biller | End series (keeps
  history, stops future reminders) | Delete series (permanently removes the series and
  its reminders).

### 5.4 View Series drawer

- Header: logo, payee, frequency text, "Manage series" button.
- Optional promo to connect a biller (dismissible).
- Bar chart of the last six months for the series with an "Average" reference line, and
  "Total in last 6 months: $X".
- "Coming Up": the next reminder (payee, relative date, account, amount, status chip, kebab).
- "Linked Transactions": payee, full category path ("Parent:Child:Leaf"), account,
  "on <date>", amount, kebab — the series' matched history.

### 5.5 Refunds

Empty state with a single "Track a Refund" action. Not explored further.

---

## 6. Savings goals (`/goals`)

### 6.1 List

- Heading "Active goals"; view switch "By goal" | "By account"; "+ Goal" button; a
  "new goal" placeholder card after the goal cards.
- Goal card: icon, name, a "goal settings" kebab; a progress bar with a percent label;
  "$X saved so far"; legend rows Available / Spent / Left to save (whole currency units);
  on the right "Goal $target", "Target <Mon YYYY>", and a status chip.
- Verified: percent = saved ÷ target (rounded); left to save = target − saved.
- Status chip seen: "Behind N months" on a goal whose target month had already passed.
  A goal past its target date and not fully funded stays in "Active goals".

### 6.2 Detail (`/goals/<id>`)

- Back arrow, icon, name, kebab. Same progress bar, legend and target block as the card.
- "Monthly contributions": This month | On average | Target.
  - Verified: "On average" = saved so far ÷ number of calendar months from the goal's
    start month through the current month, inclusive.
  - "Target" is the goal's stored monthly contribution.
- "Available by account": a 100% stacked bar and one row per funding account with the
  amount earmarked there.
- Kebab: Edit goal | Contribute to goal | Withdraw from goal | Delete goal.

### 6.3 Edit goal dialog

- Title = goal name. Read-only "Saved so far".
- Goal name; Target amount.
- "Target goal date" SWITCH (on here) with Month select and Year select — the target is a
  month, not a day, and the date is optional.
- Monthly contribution (currency field, editable).
- "Subtract your planned contribution in your spending plan": radio
  "Yes, subtract it" (selected here) | "No, ignore it".
- Cancel | Save.
- Not in this dialog: goal type / icon, funding account, start date, priority.

### 6.4 Contribute dialog

- Goal name; three read-only figures: Saved this month, Monthly Target, Left to save
  (exact, = target − saved).
- "Amount to contribute" (currency, starts at 0.00).
- "Take from account" select (no default chosen).
- Single button "Contribute". No date field: a contribution is dated when made.

### 6.5 Withdraw dialog (first step)

A choice between two different operations:
1. "Spend a custom amount" — spends from the goal's available balance; the total amount
   saved is NOT affected (money moves from Available to Spent, progress is kept).
2. "Withdraw for something else" — reduces both the goal's progress and the amount saved.

Each leads to a second step that was not opened. So "saved so far" = available + spent,
and only a true withdrawal lowers it.

### 6.6 Create a goal ("+ Goal")

- Step 1, "what are you saving for": six tiles — Emergency Fund, Car, Vacation, Home,
  Wedding, Custom. (The stored type enum has two more values, college and home
  improvement, that are not offered here.)
- Step 2: Goal Name (pre-filled with the tile's name), Goal Amount, then "amount saved
  for this goal so far" as one or more rows of [Saved in: account select] +
  [Amount saved], with "+ Add Account" to add rows. An info tooltip explains that money
  saved toward goals is shown separately from the available balance of those accounts.
  Back arrow and "Continue".
- Later steps (target date, monthly contribution, plan option) were not reached because
  they require typing into the form.

### 6.7 Not opened

"By account" view; second steps of Withdraw; delete and completion flows.

---

## 7. Watchlists

### 7.1 List (`/watchlist`)

- Heading "Active Watchlists"; a sort select (showing "Alphabetical"); "+ Watchlist"
  button; a "new watchlist" placeholder card after the cards.
- Card: name and a "Watchlist options" kebab; two figures — "12 month … Monthly average"
  and "Year to date … <year> total"; then a "This month" strip with Spent so far |
  Projected | Target.
- No status chip was shown on a watchlist whose spend and projection were both under
  target, so the "nearing / over" wording was not observed.

### 7.2 Detail (`/watchlist/<id>`)

- Back arrow, name, kebab (Edit | Delete).
- The same five figures as the card in one strip.
- "Over time" bar chart: one bar per month of the current calendar year, the selected
  (current) month emphasised, and a horizontal line at the target amount with its label.
- "Breakdown · <Month YYYY>" for the selected month with a grouping toggle
  Category | Payee | Tag; one tile per group (ring with percent, name, amount). With
  category grouping the sub-categories rolled up into their top-level category.
- "Bills & Income" (collapsible): tiles for the month's reminders that match the watchlist
  — date or relative due text, payee, amount, account, and a "Past" chip when overdue.
- "Transaction Activity": a month selector, search with shortcuts, and a grid with
  Date, Account, Payee, Category, Exclusion, Amount.
- Verified: the current-month bar and the breakdown tile both equal
  `actual + upcoming reminders`, while "Spent so far" is actual only and "Projected" is the
  pace figure below. The three numbers for one month therefore differ, and the pace
  projection can be LOWER than actual + known upcoming bills.

### 7.3 Edit Watchlist dialog

- "Type" select with exactly three options: By Category | By Payee | By Tag. One kind per
  watchlist; kinds are not mixed in the editor.
- Emoji picker and Name.
- Item multi-select whose label follows the type ("Select Categories"): chosen items are
  removable chips. A parent category appears as ONE chip although it is stored expanded
  (see below).
- "Time range" switch, off by default: turns the watchlist into one that tracks a
  specific period such as a trip. Its date fields were not revealed (switch not toggled).
- "Target amount": radio Don't Set | Set, and an Amount field when set.
- Save (disabled until something changes); close with X. No other filters (accounts,
  amounts, text) are offered.

### 7.4 Stored model and formulas (connector, section 8.3)

- A watchlist has a name, optional emoji, a period (MONTH seen), optional start / end
  dates, an optional target amount, and a saved filter made of typed criteria.
- The card's figures are the stored values: monthly trend, year to date, month to date,
  month projection, target.
- The one observed is category-based: its criterion lists a parent category AND each of
  its sub-categories as explicit ids. Sub-category inclusion is therefore stored expanded,
  not implied.
- Stored figures: month to date, year to date, a monthly trend with the number of months
  it covers (12), and a month-end projection.
- Verified: `monthly_trend = (sum of the 12 calendar-month buckets ending with the current
  month, current month counted to date) ÷ 12`. (Observed in December, so "trailing 12
  months including the current one" and "this calendar year ÷ 12" could not be told apart.)
- Verified: `month_projection = month_to_date ÷ day_of_month_today × days_in_month`.
  It is a pure pace projection and ignores upcoming reminders.
- The activity series per month has three numbers: actual, upcoming, net. "Upcoming"
  comes from open reminders whose category matches; posted bill payments linked to a
  series count in "actual". So recurring bills ARE included in a watchlist (unlike a
  planned-spend item in the plan).
- Contributors are listed per line with split id / index, amount, category id and tag
  ids: split lines contribute individually.

---

## 8. Connector object shapes (structure only)

### 8.1 Recurring series

`id, payee, type (BILL | SUBSCRIPTION; absent for income and transfers), recurringType
(bills | subscriptions | income | transfers), isUserVerified, isActive, isCompleted,
accountId, accountName, currency, category / categoryName, amount (signed), dueOn,
nextDueOn, frequency, modifiedAt, destinationAccountId (transfers)`.

Frequency values seen: `MONTHLY, TWICE_A_MONTH, WEEKLY, EVERY_WEEK, EVERY_X_WEEKS`. A
series shown in the UI as "every 2 weeks" came back as `WEEKLY`, so the enum alone does
not carry the interval.

### 8.2 Goal

`id, name, type, isCompleted, completedOn, targetAmount, savedSoFar, targetOn, startOn,
accountId / accountName, tagId, currency, progressPercent, spent, contributionAmount,
contributionOverride, contributedThisMonth, fundingAccounts[{accountId, accountName,
netAmount, transactionIds}], linkedTransactions[…]`.

- `type` enum: `SAVE_FOR_CAR, SAVE_FOR_COLLEGE, SAVE_FOR_EMERGENCY_FUND, SAVE_FOR_HOME,
  SAVE_FOR_HOME_IMPROVEMENT, SAVE_FOR_VACATION, SAVE_FOR_WEDDING, SAVE_FOR_OTHER`.
- Every goal owns a hidden ledger account named after the goal (`accountId`) and a hidden
  tag (`tagId`). Money "in the goal" is a set of entries on that ledger account whose
  counterpart is the real funding account.
- The opening balance is an entry of type `CASH_FLOW`, subtype `GOAL_STARTING_AMOUNT`,
  state `CLEARED`, source `USER_ENTERED`, pointing at the funding account.
- `fundingAccounts[].netAmount` is net (starting amount + transfers in − out) per account.
- `targetOn` and `completedOn` may be unset. No priority / order field exists.
- In the one goal seen, `contributionAmount` = target ÷ 12 truncated to whole currency
  units, with exactly 12 months between `startOn` and `targetOn`. It had not been
  re-spread although the target date had passed with a shortfall.

### 8.3 Watchlist

`id, name, emoji, period, startDate, endDate, targetAmount, monthToDate, yearToDate,
spentSoFar, filterId, criteria[{type, chartOfAccounts[{id, type}]}], monthlyTrend,
numMonthlyTrendMonths, monthSpendingProjection`.

- `criteria[].type` seen: `CHARTOFACCOUNT` with entries of type `CATEGORY`. Criteria is a
  LIST of typed criteria, so the model allows more than one kind per watchlist.
- Spending is stored negative. `spentSoFar` was null for a monthly watchlist (likely used
  only for date-bounded ones).
- Activity: `timeStep MONTH`, `buckets[{dateFrom, dateTo, totals{actual, upcoming, net}}]`,
  totals per currency, `contributors[{transactionId, accountId, type, source, seriesId,
  postedOn, dueOn, effectiveDate, upcoming, amount, lines[{splitId, splitIndex, amount,
  coaId, coaType, tagIds}]}]`. Sources seen: `SCHEDULED_TRANSACTION_PENDING` (open
  reminder, `upcoming: true`) and `SCHEDULED_TRANSACTION` (posted, linked to a series).

---

## 9. Answers to open questions (02 §10.4)

Format: question → answer → how observed.

### Spending plan

1. Is "income after bills & savings" still a line? → No. Five parts (Income, Bills,
   Planned Spend, Other Spend, Goals) lead straight to "Left this month". → Seen on
   current, future and past months.
2. Does days-remaining include today; ≤ 0; future / past? → Includes today. Future month
   divides by days in the month. Past month shows no per-day figure. A negative "left" is
   displayed as negative (seen on a past month; not seen on the current month). →
   Verified arithmetic on three months.
3. Paid bill: linked amount or reminder amount? → Linked transaction amount AND its date.
   Unlinked past-due reminders keep the reminder amount. → Verified on a weekly bill whose
   posted amounts and weekday differ from the series; section totals re-added. Income rows
   use the same row component; a differing paycheque was not available to verify.
4. Month of a linked transaction that crosses a month boundary? → Not proven. The paid row
   shows the transaction date, which suggests the transaction's month, but no
   cross-boundary case was found.
5. Scope of the income / bills custom amount? → Not observed (section kebabs not opened).
   What exists per row: an inline-editable amount on each month's row, and Edit Reminder
   (one occurrence) vs Edit Series (all future).
6. Options for future non-recurring income? → Not observed. Posted non-recurring income is
   added to the current month's "Included" list automatically.
7. Rollover item overspent: is the plan total the plain target? → Yes. Section total =
   sum of targets regardless of spend; available = target + rollover_in − spent; a
   negative carry shows up next month as pre-spent. → Verified on current and past month
   (all items had rollover on; a non-rollover item was not available).
8. Do credits reduce spend? → In Other Spend, yes: total = expenses − credits. → Verified
   with a rebate row. Not observed for a planned item.
9. Buffer amount or percent; default lookback? → Percent, default 20, optional checkbox.
   Lookback is a select defaulting to 12 completed months. The three modes are: no
   projection / custom amount / average. → Seen on a future month.
10. Past-month editability; when does the banner show? → "+ Expense" and row kebabs remain
    in a past month. The banner shows on a past month with unresolved (past-due, unlinked)
    reminders, lists counts per section, and can be dismissed. Saving an edit in a past
    month was not attempted.
11. One-time planned expense: fields; category reuse? → Same modal as recurring, switched
    by a radio "<Mon YYYY> only"; fields Name (optional), Target, Category, rollover
    toggle. Category reuse not tested (would require saving).
12. Split lines attributed individually? → Not observed in the plan. In watchlists, yes
    (contributors are per split line). → Connector.

### Recurring

13. Frequency list and custom forms? → Eleven options (section 4.3) and the sub-forms
    described there. "Custom" is four "Every X <unit>" options plus multi-day monthly,
    nth-weekday monthly (including "Last"), twice-a-month and fixed day-of-year forms.
    Numeric limits and month-end clamping not tested.
14. End options? → Optional end date only, plus an explicit "End Series" action and a
    "One-time payment" frequency. No occurrence count.
15. How far ahead; weekend / holiday? → About 13 months of reminders. No weekend or
    holiday shifting was seen in generated dates; matching absorbs the difference (paid
    rows take the posting date).
16. Auto tolerance; single-reminder influence? → Match Criteria: Auto Match (undisclosed),
    Any Amount, Exact Amount, Limited Range (±15% of the series amount, verified).
    Whether an edited single reminder amount changes matching was not observed.
17. What does "mark as paid" create? → The menu states it adds a transaction; not executed.
18. Restore a skipped reminder; does a series edit rewrite open reminders? → Not observed.
    The action is called "Dismiss reminder"; ended series move to a "Canceled" tab.
19. Detection thresholds and suggestion actions? → Not observed. A "Suggested" tab exists
    in All Series, and planned spend shows suggested categories with dismiss / add.
20. Account-level plan exclusion? → Not observed. Exclusion exists per reminder and per
    series ("Exclude from: Spending Plan / Reports"), and each plan section has an
    "Excluded this month (n)" group.

### Projection

21. Range presets, horizon, account types? → 2 weeks, 1 / 2 / 3 / 6 / 12 months; maximum
    12 months; default 1 month. Selectable: cash & chequing, credit (cards and a line of
    credit), savings, grouped with group-level checkboxes. No loan or investment account
    was offered here (this dataset may simply have none eligible).
22. Does a card's projection include its payment? → Not determined: the dataset has no
    transfer / card-payment series (that plan group was empty).
23. Low projected balance alert? → Not observed on the page.

### Goals

24. Templates; priority? → Six tiles at creation (Emergency Fund, Car, Vacation, Home,
    Wedding, Custom); eight stored type values (section 8.2). The template only pre-fills
    the name and icon. No priority or ordering field in the object or the edit dialog.
    List can be grouped "By goal" or "By account". → Create dialog opened and closed.
25. Automatic monthly amount rule? → Stored per goal and directly editable; an override
    flag exists. In the goal seen it equals target ÷ 12 (12 months start → target),
    truncated to whole units, and stayed FIXED after a shortfall (no re-spread).
26. Status chip formula; no target date? → Chip "Behind N months". Two formulas fit the one
    observation and could not be separated: (a) months between the target month and the
    month the goal would complete at the stored monthly contribution; (b) months elapsed
    since start minus months-worth already saved (saved ÷ monthly contribution). The
    target date is optional (a switch); the chip without a date was not observed.
27. Does spending release the earmark; over-funding? → Yes, by design there are two
    operations: "spend" lowers Available and raises Spent while "saved so far" and
    progress stay; "withdraw for something else" lowers saved and progress. → Withdraw
    dialog's first step. Over-funding not observed.
28. On completion / delete? → Not observed. Fields `isCompleted` / `completedOn` exist.

### Watchlists

29. Mixed kinds; sub-categories; refunds; range vs average? → Not mixed: the editor has
    one Type select (By Category | By Payee | By Tag) and one item multi-select. Choosing
    a parent category includes its sub-categories (shown as one chip, stored as explicit
    ids). Refund netting not observed. The average is always labelled "12 month" and
    counts the current month to date; a "Time range" switch makes a date-bounded
    watchlist, whose figures were not observed. → Edit dialog opened and closed; connector.
30. Nearing-target threshold; projection formula? → Projection = month-to-date ÷ day of
    month × days in month; reminders are NOT part of it, although the month's bar and
    breakdown DO add upcoming reminders to actual spend. Threshold and status wording not
    observed (the one watchlist was well under target and showed no status). → Verified
    against card figures and connector buckets.

### Dashboard

31. Tile contents? → Not observed (outside this walk).

---

## 10. Still unknown

Not reached or not safely observable without changing data:

- Watchlists: status wording and thresholds (nearing / over target); the date fields
  behind "Time range" and how a date-bounded watchlist reports; payee and tag pickers;
  refund netting; the list's other sort options.
- Goals: creation steps after the first form (target date, monthly contribution, plan
  option); second steps of Withdraw; "By account" view; row kebab and other status chips
  in the plan's Goals section; completion and delete behaviour; over-funding.
- Bills & Income Calendar layout; range options of the Overview select; reminder kebab
  on that page (assumed the same as in the plan).
- Plan: Income and Bills section kebabs (custom amount scope, non-recurring income
  options), "Edit this month's expense", "Change rollover amount", "Release unspent
  funds" semantics, a non-rollover planned item, credits inside a planned item.
- Series editor: One-time, Every week / year / quarter, Every X days / months / years
  sub-forms; numeric limits; month-end clamping; the "Exclusions" and "Assign Splits"
  sub-dialogs; Auto Match tolerance.
- Effects of mutating actions: mark as paid, link, dismiss / restore, end / delete series,
  contribute / withdraw, release funds.
- Cross-month linking (question 4), card payment in projections (22), alerts (23),
  detection rules (19), account-level exclusion (20), dashboard tiles (31).
- Exact rule for the All Series "Yearly" figure and for the "Behind N months" chip.
- Whether the lookback select offers values other than 12, and its option list.
