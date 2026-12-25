# 02 — Spending Plan, Recurring Series, Savings Goals, Watchlists, Projected Cash Flow

Research notes for SimplyOpen. This is a behavior spec written in our own words from public
help pages, product pages and community search results about Quicken Simplifi. It describes
*what the reference product does*, not how it looks. No screenshots, icons or copy were taken.

Conventions used below:

- **(doc)** — stated in an official help article.
- **(community)** — stated by staff or users on the public forum; seen only through search-result
  excerpts because the forum requires sign-in for full threads. Treat as likely but unverified.
- **(inferred)** — our reading between the lines; must be checked against the live app.
- All numeric examples are constructed by us unless a line says otherwise.
- Research date: 2026-12-24. Source list is in section 12.

---

## 1. Mental model in one page

The reference product does **not** use an envelope budget. Its core object is a monthly
"spending plan" that answers one question: *given what I expect to earn this calendar month and
what is already committed, how much is left for discretionary spending?*

Five inputs feed one output:

| Section | What it holds | Source of numbers |
|---|---|---|
| Income | Expected + received income for the month | Recurring income series, plus opted-in one-off deposits |
| Bills | Recurring bills and subscriptions, optional transfers | Recurring series reminders and the transactions linked to them |
| Goals (savings) | Money to be set aside this month | Monthly contribution of each included savings goal |
| Planned spending | User-defined category budgets (monthly or one-time) | Targets and matching transactions |
| Other spending | Everything else spent this month | Non-excluded expense transactions not claimed above |
| **Left / Available** | The result | Formula in section 2 |

Three supporting ideas hold everything together:

1. **Recurring series generate reminders.** A series (bill, subscription, income, transfer) is a
   schedule; each scheduled occurrence is a *reminder*. A reminder is a placeholder until a real
   transaction is linked to it. Reminders are what make the plan and the balance projection
   forward-looking.
2. **Each transaction is counted in exactly one section.** A transaction linked to a reminder is
   counted in Bills or Income and nowhere else; otherwise it falls into a planned-spending item
   if its category is tracked there; otherwise into Other spending. (doc)
3. **Exclusion flags.** Every transaction (and split line, series, account) can be excluded from
   the plan and, separately, from reports. Transfers and credit-card payments start excluded. (doc)

Separate from the plan, but fed by the same reminders:

- **Projected cash flow** — per-account running balance: current balance plus/minus reminders.
- **Watchlists** — lightweight trackers for a set of categories, payees or tags.
- **Savings goals** — virtual set-asides that reduce an account's "available" figure without
  moving money.

---

## 2. Spending Plan

### 2.1 The monthly equation

The help pages describe the result in two steps (the older page layout names the intermediate
line; the newer layout shows sections and a single "left this month" figure). (doc)

```
income_after_bills_and_savings = income
                               - bills            (bills + subscriptions + included transfers)
                               - savings          (goal contributions counted for the month)

available = income_after_bills_and_savings
          - planned_spending
          - other_spending
```

Equivalent single line: `available = income - bills - goals - planned - other`.

- The plan is strictly **calendar-month** based. There is no custom cycle (pay-period or
  mid-month start). Custom cycles are a long-standing user request. (community)
- The plan looks only at **the month's transactions and reminders**; account balances are not an
  input. Leftover "available" from one month does **not** flow into the next. (doc)
- `available` may be negative; the docs describe that as committed outflows exceeding expected
  income for the month. (doc)
- The figure updates live as transactions arrive and get linked/categorized. (doc)
- The plan begins in the month the user starts using the product; earlier months are not
  back-filled. (doc)

### 2.2 Per-day pacing figure

Shown next to `available` for the current month. (doc: "average daily allowance based on
remaining funds and days left"; community staff: available divided by days remaining.)

```
per_day = available / days_remaining_in_month
```

- Whether "days remaining" includes today is not documented. We assume inclusive. (inferred)
- For future months a reported bug divided the future month's available by the *current*
  month's remaining days; staff said the per-day figure might be hidden for future months.
  (community) Sensible rule for us: future month uses the full day count; past months show none.
- Behavior when `available <= 0` is undocumented.

### 2.3 Income section

What counts (doc unless marked):

- Every **recurring income series** contributes its reminders that fall in the month. Received
  paychecks are represented by the linked transaction; not-yet-received ones by the reminder.
  So the total is "received + still expected".
- **Non-recurring income** (a deposit not linked to an income series) is listed in a separate
  "excluded this month" group and is **not counted by default**. The user can include a deposit
  by clearing its exclude-from-plan flag; it then moves to an "included this month" group.
  During setup the user also chooses how future one-off income should be treated (the exact
  choices are not listed in the docs).
- **Custom amount override.** The user may replace the computed income total with a typed
  figure (bonus months, fixed income, carrying leftover funds, irregular income). Documented
  quirk: setting a custom amount in the current month also changes it for past and future
  months, whereas switching back to "use calculated amount" affects only the current month.
- **Gross pay with deduction splits.** If a paycheck is entered as a split (gross income line
  plus negative lines for tax, retirement, insurance), the Income section shows the gross
  figure and the deduction lines appear in Other spending, so the net effect on `available`
  equals net pay.
- **Paycheck series with a savings-transfer split.** If part of the paycheck is a split line
  pointing at another own account, that line is a transfer: it is excluded, the plan counts only
  the net deposit, and two reminders are generated (deposit in checking, transfer into savings).
- When an actual paycheck differs from the reminder amount, the linked transaction's amount is
  what the month shows. (inferred; the docs say linking makes the reminder "accounted for" and
  marketing copy says the plan recalculates on actual income.)

Early / late paychecks (community):

- Income is assigned to the month of the **transaction's posted date**. A paycheck due on the
  1st that posts on the 30th counts in the earlier month, and the later month then looks short.
- There is no "count this in next month" control. Workarounds users report: edit the
  transaction date, use the custom income amount, or schedule the series on the real early date.
- Months with an extra paycheck (three bi-weekly paydays) simply show higher income.
- Open: when an early transaction is linked to next month's reminder, which month's income total
  does it land in — the transaction's month or the reminder's month?

### 2.4 Bills section

- Holds reminders (and linked transactions) of series typed **Bill** or **Subscription**, for
  occurrences dated in the month. Bill vs Subscription is only a user-chosen label for grouping
  and filtering; behavior is identical. (doc)
- Total = paid (linked transaction amounts) + still due (reminder amounts). (inferred from the
  "upcoming bills reduce available before they are paid" wording)
- **Transfers and credit-card payments** appear in the same section but greyed, under an
  "excluded this month" group, and are not counted. (doc)
  - Rationale: paying a card is moving money; the purchases on the card were already counted
    as spending.
  - The user can include a transfer per transaction or per recurring-transfer series by
    clearing its exclude-from-plan flag. Typical use: a recurring transfer to a savings or
    brokerage account that the user wants treated as a committed outflow.
  - A linked transfer has two sides; each side's flag is independent. For a recurring linked
    transfer the money-out side follows the series' account field and the money-in side follows
    the account chosen in the category field.
- **One-time bill.** Any posted transaction can be marked as a one-time bill: no series is
  created, but the transaction is shown and counted in Bills for its month. This is also the
  documented way to record a bill in a prior month (series cannot start in the past). (doc)
- **Custom amount** is available for a bills group, analogous to income. (doc; scope not stated)
- A series using a business category (in the business edition) still makes reminders but stays
  out of the personal plan. Out of scope for us.

### 2.5 Goals (savings) section

- Lists savings goals. A goal is either **included** in the plan or shown greyed and ignored. (doc)
- For an included goal the plan counts that goal's **monthly contribution amount** as soon as
  the month starts, whether or not the user has clicked "contribute" yet. (doc)
- Contributions beyond the monthly amount made during the month are counted as well. (doc)
- A withdrawal recorded as *spent toward the goal* has no effect on the plan. (doc)
- A withdrawal recorded as *used for something else* gives money back to the plan, but only up
  to the regular monthly contribution amount. (doc)
- Contributions can be recorded for the most recently closed month from inside the plan; an
  opt-in preview setting allows earlier closed months. (doc)
- Deleting a goal deletes its contribution history and therefore changes past months. (doc)

Rule as we read it (inferred):

```
goal_counted(month) = max(monthly_contribution, contributions_in_month)
                    - min(released_withdrawals_in_month, monthly_contribution)
```

### 2.6 Planned spending section

A planned expense is a named budget line. Fields: **name, target amount, category, kind
(recurring every month | one-time for a specific month), rollover toggle, opening rollover**. (doc)

Category rules (doc):

- An item tracks a category *including its sub-categories*.
- A top-level category family may be used **once**. If "Food" is tracked, neither "Food" nor
  "Food: Groceries" can be added again, for monthly or one-time items alike. Conversely, when a
  parent is tracked its children cannot be tracked separately.
- Transactions are attributed by category only (no payee or tag targeting) (community).
- A transaction linked to a recurring reminder is *not* attributed here, even when its category
  matches, to avoid counting it twice.

How much each item contributes to the plan total:

| Situation | Amount counted in `planned_spending` |
|---|---|
| Spent less than target, nothing released | the **target** (the whole target stays reserved) |
| Spent more than target | the **actual spend** (overspend reduces `available`) |
| Unspent funds released | the **actual spend** (remainder returns to `available`) |
| Rollover enabled | the **target**, regardless of actual; the difference carries (see 2.7) |

Display and warnings:

- An item whose spend exceeds its target is flagged as overspent; the section total shows a
  warning marker if *any* item is over, and the "over" figure on the section is the **sum of
  per-item overages**, not net of other items' underspend. (community)
- An unspent remainder after month end is an "outstanding item" (section 2.9).

Releasing funds (doc):

- **Release unspent funds** on one item, for one month: counted amount drops from target to
  actual. Not offered when rollover is on.
- **Auto-release** (section-level switch): on the last day of every month, release the unused
  remainder of every item *except* rollover items.

Editing scope: an item can be edited or deleted for **one month only** or for the **whole
series**; "edit this month's expense" changes just that month's target. (doc/community)
One-time items are added by navigating to the target month first. (community)

### 2.7 Planned-spending rollover

Per-item switch ("roll the remaining balance over each month"). (doc)

- Remainder = (target + incoming rollover) − spent. It may be **positive or negative**; both
  carry to the same item next month. There is no "positive only" mode.
- The carried amount changes what the *item* shows as available to spend; it does **not**
  change the plan total. The plan always counts the plain target for a rollover item, so
  `available` is unaffected by rollover balances.
- Rollover items cannot be released, and auto-release skips them.
- **Opening rollover**: optional signed starting balance entered when switching rollover on.
- **Change rollover amount**: the user may overwrite the current month's incoming rollover;
  entering 0 resets it. Editing replaces the computed value for that month.
- Rollover settings can be viewed/changed only for the current and future months.

Worked example (ours), item "Fuel", target 150, rollover on, opening rollover 0:

| Month | Rollover in | Item budget (target + in) | Spent | Rollover out | Counted in plan |
|---|---|---|---|---|---|
| May | 0 | 150 | 130 | +20 | 150 |
| June | +20 | 170 | 185 | −15 | 150 |
| July | −15 | 135 | 120 | +15 | 150 |

Consequence to verify: with rollover on, overspending in June (185 vs 150) does not reduce
June's `available`; it shrinks July's item budget instead. (inferred from the docs' contrast
between rollover and non-rollover items)

### 2.8 Other spending

- Sum of the month's expense transactions that are **not excluded**, **not linked to a
  reminder**, and **not in a category claimed by a planned item**. (doc)
- Presented grouped by category (largest groups individually, the tail merged into one "other"
  group); selecting a group lists its transactions. (doc)
- Manual transactions can be added from here. (doc)
- Paycheck deduction split lines land here (see 2.3). (doc)
- **Expected refunds** from the refund tracker are folded into this section's total even though
  they do not appear as rows in the groups; users have reported this as a "phantom" amount and
  staff called it intended. (community) Direction: an expected refund lowers other spending.
  (inferred)
- Treatment of a *received* refund categorized to a spending category (does it net against that
  category's spend?) is not documented. (open)

### 2.9 Month boundaries: outstanding items, past months

- There is no explicit "close month" action. A month is simply past once the calendar moves on.
- At the start of a new month the product flags **outstanding items** from the previous month:
  planned entries with no matching actual. (doc/community) Examples:
  - a bill or income reminder that never got linked (shows as overdue),
  - a planned-spending item with unspent funds,
  - a planned-spending item that is overspent.
- Ways to settle each kind (doc):
  - **Link** the reminder to the transaction that did arrive.
  - **Dismiss** the reminder (the bill/income did not happen); it leaves that month's plan.
  - **Release** the unspent planned funds.
  - **Edit that month's target** to equal what was spent (clears an overspent state).
- Until settled, a past month's totals still include the unlinked reminder amounts and the full
  planned targets. (inferred)
- Past months remain navigable. Explicitly restricted in past months: rollover settings.
  Explicitly allowed: goal contributions for the latest closed month. Whether income custom
  amounts and planned targets of older months are freely editable is undocumented, apart from
  the per-month target edit above. (open)

### 2.10 Future months and projection of Other spending

- The user can page forward up to **12 months**. A future month shows recurring income, bills,
  subscriptions, included transfers, goal contributions and planned spending. (doc)
- Other spending for future months is a setting with three modes (doc):
  1. do not project (0),
  2. a fixed custom amount,
  3. the average of the last *X* completed months (X up to 12), plus an optional buffer.
- Whether the buffer is an amount or a percentage is not documented. (open)
- New users are told to gather a few months of history before trusting the average. (doc)

### 2.11 Exclusions

- Flags: **exclude from spending plan** and **exclude from reports**, independent. (doc)
- Settable on: a transaction, one line of a split, a recurring series (inherited by its
  reminders/linked transactions), a whole account, and by transaction rule (condition on payee,
  amount, etc. → action "exclude from"). (doc)
- Defaults: transfer and credit-card-payment categories are excluded; investment accounts are
  created with both account-level flags on, and inside them only cash-like transactions
  (deposits, payments) can be re-included — buys/sells cannot. (doc)
- Excluded transactions stay visible in plan drill-downs (greyed, with a marker) and can be
  hidden with a view option. (doc)
- Excluding from *reports* also removes a transaction/account from **watchlists**. (doc)

### 2.12 Worked example — one month (ours)

Setting: June (30 days), today is June 12.

Income
- Paycheck series, 2,600 twice a month: June 5 received and linked (2,600.00); June 20 still a
  reminder (2,600.00).
- One-off deposit 150.00 from a marketplace sale: excluded by default.
- Income = 2,600.00 + 2,600.00 = **5,200.00**

Bills
- Rent 1,500.00 — paid, linked.
- Electricity — reminder 120.00, actual 134.50 paid and linked → 134.50.
- Internet 70.00 — due June 22, still a reminder.
- Streaming subscription 15.99 — paid, linked.
- Credit-card payment 900.00 — excluded (transfer).
- Recurring transfer to brokerage 300.00 — user included it.
- Bills = 1,500.00 + 134.50 + 70.00 + 15.99 + 300.00 = **2,020.49**

Goals
- "Holiday" 250.00/month, included, nothing contributed yet → 250.00.
- "Buffer" 200.00/month, included, 300.00 contributed this month → 300.00.
- Goals = **550.00**

`income_after_bills_and_savings = 5,200.00 − 2,020.49 − 550.00 = 2,629.51`

Planned spending
- Groceries: target 600, spent 410 → 600.00 (target reserved).
- Eating out: target 200, spent 236 → 236.00 (overspent by 36).
- Fuel: target 150, rollover on (+20 in), spent 95 → 150.00.
- One-time "Birthday": target 80, spent 0 → 80.00.
- Planned = **1,066.00**; section shows an overspend warning of 36.

Other spending: unclaimed expenses so far = **312.40**

```
available = 2,629.51 − 1,066.00 − 312.40 = 1,251.11
per_day   = 1,251.11 / 19 (June 12..30 inclusive) = 65.85
```

What-ifs:
- User includes the 150.00 deposit → income 5,350.00 → available 1,401.11.
- Month ends with Groceries at 540 and the user releases → counted 540 → available +60.00.
- User dismisses the Internet reminder (bill skipped this month) → bills −70.00 → available +70.00.
- User records a 120.00 "used for something else" withdrawal from "Holiday" → goal counted
  250 − min(120, 250) = 130.00 → available +120.00.

---

## 3. Recurring series and reminders

### 3.1 Concepts

- **Series**: a schedule with a type, payee, amount, account, category and frequency.
- **Reminder**: one dated occurrence of a series. Lifecycle: upcoming → (linked to a
  transaction | marked paid | dismissed) or, if its date passes untouched, past-due.
- Reminders show up in: the bills/income overview list and calendar, the top of account
  registers, the projected-cash-flow chart, the Spending Plan, and watchlists' "this month".

### 3.2 Detection

- After accounts are connected, history is scanned and series are created/suggested
  automatically for repeating bills, subscriptions and deposits. (doc)
- New candidates are surfaced as a prompt/card ("potential recurring" on mobile; "new recurring
  item found" on web) with confirm / dismiss. Users report repeated prompts for items already in
  a series, and duplicates when confirming a card payment. (community) Lesson: de-duplicate
  against existing series and remember dismissals permanently.
- During plan setup the user ticks which suggested income and bill series to adopt. (doc)
- Resetting a bank connection re-presents the checklist; un-ticking an item deletes its series. (doc)
- The detection algorithm (minimum occurrences, interval tolerance) is not published. (open)

### 3.3 Creating a series

Routes (doc):

1. From the recurring list: pick an existing transaction as the template (date, payee,
   category, amount pre-filled, all editable) or "add manually".
2. From a transaction's menu: create a new series, **link to an existing series**, or mark as a
   one-time bill.

Constraint: a new series' start date must be today or later. (doc)

### 3.4 Series fields

| Field | Notes |
|---|---|
| Name / payee | Used for matching downloaded transactions. |
| Amount | Expected amount; sign implied by type. |
| Type | Income, Bill, Subscription, Transfer. Bill/Subscription is a label only. |
| Account | Paying (or receiving) account. |
| Category | A category, a split (see below), or — for a linked transfer — the other account. |
| Tags | Applied to linked transactions. (inferred) |
| Match criteria | Auto, any amount, exact amount, limited range (section 3.6). |
| Exclude from | Spending plan and/or reports. |
| Frequency | See 3.5. |
| Start date, end date | End date optional. |
| Specific days | Day(s) of month or weekday the occurrences fall on. |
| Website / logo | Cosmetic. |
| Biller link | Optional connection that refreshes amount/due date from the biller or card statement. Out of scope for a self-hosted app, but note the amount options: statement balance, minimum due, total balance, or keep the series amount. |

Splits on a series (doc): multiple category lines each with amount, tags, exclusion flags and
note; a "divide evenly" helper; and one mandatory **overflow line** that absorbs the difference
between the expected total and the actual transaction amount (it can be re-categorized but not
removed). This is how a paycheck with deductions, or a loan payment with principal/interest,
is modelled.

### 3.5 Frequency options

The help articles do not enumerate the list. Pieced together from the forum (community):

- weekly, every two weeks, twice a month, monthly, every two months, quarterly, yearly;
- a later **custom** mode (every N days / weeks / months / years); one report says a
  day-based custom interval was capped at 30 days for newly created series;
- "twice a month" generates two fixed dates roughly 15 days apart;
- requests still open at various times: every 4 weeks (covered by custom), "15th and last day",
  intervals longer than a year.
- End-of-series options (never / on date / after N occurrences) are not documented; only an
  end date field is mentioned. (open)
- Weekend/holiday shifting of due dates is not documented. (open)

### 3.6 Matching transactions to reminders

Automatic (doc):

- A downloaded transaction is linked when the **payee matches** the series and the transaction
  date is within **10 days before or after** the reminder date, subject to the amount rule:

| Match mode | Amount rule |
|---|---|
| Auto | Product's own heuristic (unpublished). |
| Any amount | Payee/date only. For utilities and other variable bills. |
| Exact amount | Must equal the series amount. For payees that also produce unrelated charges. |
| Limited range | Within a fixed 30% band around the series amount: 15% below to 15% above. Not adjustable. |

- The range is measured against the **series amount**, not an edited single reminder's amount.
- **Credit-card payment** series use a wider window: 26 days before to 15 days after the due
  date, and a detected payment toward the card is linked regardless of payee/amount.
- The product reserves the right to override these rules based on date, payee, category or
  series type.

Manual (doc):

- From a reminder: "link to transaction" → choose from that account's downloaded transactions
  (manual transactions are not offered; the account can be switched).
- From a transaction (including manual ones): "link to existing series".
- Unlink from the transaction's menu → the reminder reappears as open in lists and in the plan.

Effects of a link (doc unless marked):

- The reminder leaves the open-reminders lists; the transaction becomes that occurrence.
- The transaction's **payee and category are overwritten** with the series' values (splits
  applied, overflow line taking the difference).
- The plan counts the transaction's actual amount in Bills/Income for its month. (inferred)
- A notification can report that a bill posted for more/less than expected. (community)
- Manual links teach the matcher (stated as "improves future matching").

Worked example (ours): series "Water", 60.00 monthly on the 15th, limited range.
Accepted amounts 51.00–69.00; accepted dates the 5th–25th. A 72.10 charge on the 14th is not
auto-linked and the reminder becomes past-due on the 16th until linked by hand or dismissed.

### 3.7 Actions

On one reminder:

- **Edit reminder** — change this occurrence's date/amount etc. without touching the series.
- **Dismiss / skip** — delete this occurrence only; it leaves the plan, the calendar and the
  balance projection. No documented undo.
- **Link to transaction** — see 3.6.
- **Mark as paid** — creates a completed transaction from the reminder (doc). Presumably a
  manual entry meant for cash or unconnected accounts (inferred).

On the series:

- **Edit series** — any field; changes apply to future reminders.
- **End series** — stop generating reminders but keep history; listed under a cancelled filter;
  documented as irreversible.
- **Delete series** — remove it entirely. Deleting from inside the plan deletes it everywhere.

### 3.8 Past-due handling

- An unlinked reminder whose date has passed is listed as past-due and stays until acted on. (doc)
- Only the **most recent** past-due reminder per series is kept; the older one is removed when
  the next occurrence becomes current. (doc)
- In the plan, an unlinked reminder from a finished month is an outstanding item (2.9).

### 3.9 Series list view

Columns: payee, account, category, amount + frequency, yearly total. Filters: all active,
bills, subscriptions, income, transfers, cancelled. (doc)

`yearly_total = occurrences_in_calendar_year × amount` (not monthly × 12). (doc)
Ours: 85.00 bi-weekly with 26 occurrences → 2,210.00; 420.00 twice a year → 840.00.

---

## 4. Bills & income overview and calendar

Tabs: overview, cash flow, all series, refunds. (doc)

Overview:

- **Summary** for a chosen range: expected income, expected expenses and net, computed from
  reminders in the range. Range presets are not listed; 30/60/90 days are mentioned as examples.
- **Upcoming list**: reminders, future-dated manual transactions and expected refunds.
- **Past-due list**, plus a panel for past-due items outside the chosen range.
- **Calendar**: list or calendar display; calendar by week, month or year; shows upcoming and
  already paid/received occurrences; filter by type (income, bills, subscriptions, transfers,
  refunds).
- Clicking a reminder opens its series; a per-reminder menu acts on the single occurrence.
- Marker colors distinguish income, bills/subscriptions/future-dated, and refunds; a connected
  biller shows its logo. (We will choose our own visual language.)

Expected refunds (doc): payee, amount, expected date, account, optional category/note/
attachment; status expected → completed when linked to the incoming transaction (auto or
manual; manual transactions cannot be linked); linking rewrites the transaction's payee and
category; only expected ones are editable.

Weekly digest (doc): a "bills due this week" notification every Sunday covering bills and
subscriptions due Monday–Sunday of the coming week.

---

## 5. Projected cash flow / projected balances

Where: a collapsible chart at the top of each banking account's register, and a multi-account
chart on the cash-flow tab (one line per account, account picker, range picker). (doc)

Computation (doc):

```
balance(day 0)  = account's current balance   (with or without pending, per the account's balance-type setting)
balance(day d)  = balance(day d-1)
                + income reminders dated d in this account
                - bill and subscription reminders dated d in this account
                ± transfer reminders touching this account
                ± future-dated manual transactions dated d
                + expected refunds dated d
```

Explicitly **not** included: planned-spending targets, projected other spending, savings-goal
contributions. (doc) One marketing page claims planned spending feeds the projection; the help
article contradicts it and we follow the help article.

Transfers and card payments (doc):

- A payment series categorized only as "credit card payment"/"transfer" affects just the paying
  account's line.
- A **linked transfer** series (other account chosen as category) affects both accounts:
  down in the source, up (debt reduced) in the destination.

Interaction (doc): points on days with events; hovering lists that day's items and the
resulting balance; selecting a point scrolls the list beneath to that day; the list offers the
same per-reminder actions (edit, skip, delete, link).

Horizon: user-selectable. Forum staff said up to 6 months; a product page says up to a year;
a user mentions a "next 1 month" preset. (community/marketing — verify)

Alerts: no projection-based alert is documented. A dip below zero is simply visible. A separate
notification exists for the *current* balance falling under a user threshold. (marketing)

Worked example (ours), checking balance 1,840.00 on June 12:

| Date | Event | Change | Projected balance |
|---|---|---|---|
| Jun 12 | start | — | 1,840.00 |
| Jun 15 | Card payment (linked transfer) | −900.00 | 940.00 |
| Jun 20 | Paycheck | +2,600.00 | 3,540.00 |
| Jun 22 | Internet | −70.00 | 3,470.00 |
| Jun 25 | Expected refund | +45.00 | 3,515.00 |
| Jul 1 | Rent | −1,500.00 | 2,015.00 |
| Jul 1 | Transfer to brokerage | −300.00 | 1,715.00 |

Lowest point 940.00 on Jun 15. Groceries and other day-to-day spending are absent by design,
which is why users describe the chart as trustworthy only 2–3 weeks out. (community)

---

## 6. Savings goals

### 6.1 Fields

| Field | Notes |
|---|---|
| Goal type | Picked from templates or "custom" (template list not documented). |
| Name, target amount | Required. |
| Saved so far + account(s) | Optional opening amount and where it sits; several accounts allowed. |
| Target date | Optional ("don't set"). |
| Start date | Editable only while nothing has been saved. |
| Monthly contribution | Derived from the target date, or typed when no date is set; can be customized. |
| Include in spending plan | Yes/no. |
| Auto-created tag | One tag per goal so related spending can be tagged. |

### 6.2 Contributions — virtual set-asides

- "Contribute": amount + source account. Allowed sources: checking, savings, investment;
  not credit or loan accounts. (doc)
- **No money moves** and nothing is posted to the register. A contribution only earmarks part
  of that account's balance. (doc)
- Each account shows an extra **available** figure:
  `account_available = account_balance − Σ goal amounts earmarked in that account`. (doc)
- A goal may hold earmarks in several accounts; an account may back several goals. (doc)
- Earmarking more than the account holds is not allowed, yet "available" can still go negative
  if real money later leaves the account without a matching goal withdrawal. (community)
- Contributions are **not linkable to transactions** and there is **no visible ledger**; past
  entries cannot be viewed or edited. Corrections (current month only) are done by reversing:
  withdraw then re-contribute from the right account. Both gaps are popular feature requests.
  (doc/community) We should keep a real ledger.
- A goal cannot be bound to "the whole account"; the suggested workaround is contributing the
  full balance. (doc)

### 6.3 Withdrawals

| Mode | Saved so far | Left to save | Spending plan |
|---|---|---|---|
| Spend toward the goal | unchanged (tracked as "spent") | unchanged | no effect |
| Use for something else | decreases | increases | counted goal amount drops, capped at the monthly contribution |

Both ask for an amount and a "withdraw to" account, i.e. the earmark on that account is
released. (doc; the earmark release for the first mode is inferred)

### 6.4 Monthly contribution, expected date, status

- With a target date: `monthly = (target − saved_so_far) / contribution_months`. (inferred;
  matches user-described expectation of 12,000 over 6 months → 2,000)
- Month counting (community, from staff replies): the **current month counts** as a
  contribution month, and the "goal month" is the month in which the final contribution is
  made, not the month the money is needed. A past bug used one month too many.
- Without a target date the user types the monthly amount; an **expected completion date** is
  shown and moves earlier when extra is contributed. (doc)
- A status chip reports on track / N months ahead / N months behind. Its exact formula is
  unpublished and has a history of bug reports (goals with an opening balance; non-round
  monthly amounts). (community)
- Reaching the target moves the goal to a "completed" group; docs advise keeping rather than
  deleting it because deletion erases contributions and rewrites past plan months. (doc)
- Editing a goal's monthly amount or date is not applied retroactively to earlier months.
  (community feature request implies this)

Worked example (ours):

- Goal "Bike": target 6,000.00, saved so far 1,200.00, created in March, target date November.
- Contribution months counting March through November = 9 →
  `monthly = (6,000 − 1,200) / 9 = 533.33` (last month absorbs rounding: 533.36).
- If the app instead excluded the creation month: 8 months → 600.00. (open question)
- March: contribute 533.33 → saved 1,733.33.
- April: contribute 533.33 + 1,000.00 extra → saved 3,266.66; April's plan counts 1,533.33.
- Remaining 2,733.34 at 533.33/month → 6 more months (May–October) → expected date moves from
  November to October; status "1 month ahead". (inferred behavior)
- Account view: checking balance 3,400.00 with 500.00 ("Bike") and 250.00 ("Holiday") earmarked
  → available 2,650.00. A 100.00 "use for something else" withdrawal → available 2,750.00.
- Plan effect of an over-sized release: monthly 200.00, withdraw 350.00 for something else →
  plan's goal amount reduced by min(350, 200) = 200.00 → counted 0.00 that month.

---

## 7. Watchlists

Purpose: a focused tracker ("mini-budget") independent of the plan. Unlimited count. (doc)

Fields (doc): **kind** (category | payee | tag — one kind per watchlist), **name**, **emoji**,
**items** (one or more of that kind), optional **time range** (start/end dates), optional
**monthly target**.

Figures on each card (doc):

- **This month** = posted matching transactions this month **+ upcoming reminders** that match
  and fall later this month.
- **Monthly average** = mean of monthly totals over up to the last 12 months including the
  current one, counting only "full" months: a past month counts if data begins on or before the
  5th of that month; the current month is always shown.
- **Year to date** = total for the calendar year.
- **Projected** for the month:

```
daily_rate = this_month_total / days_elapsed
projected  = this_month_total + daily_rate × days_remaining
```

  The article says the daily rate "includes reminders", which appears to extrapolate lump-sum
  future bills as if they were daily spending. (open: confirm; we may prefer
  `posted + posted/days_elapsed × days_remaining + reminders`.)

Detail view (doc): bar per month, a line for the average, a line for the target; selecting a
bar lists that month's transactions.

Alerts (doc): optional notification when spending is **nearing** or has **reached** the
monthly target; the "nearing" threshold is not published.

Inclusion rules: follows the **reports** exclusion flag (transaction- and account-level), not
the plan flag. (doc) Refund/credit netting is undocumented. (open)

Worked example (ours), watchlist "Coffee" (payee kind, two cafés), target 90.00, 31-day month,
day 10: posted 62.00, no reminders. daily 6.20; projected = 62.00 + 6.20 × 21 = 192.20 →
over target; "reached" alert would fire at 90.00.

---

## 8. Dashboard cards related to these features

Web default tiles (doc): spending plan, net worth, recent transactions, bills & income, top
spending categories (last 30 days), savings goals, watchlist, spending by month (6 months),
income by month (6 months), achievements, investments, credit score. Each tile is a shortcut
into its section. Tiles can be reordered, hidden, and reset to default.

Mobile default cards (doc) add: review transactions, notifications, account summaries,
**potential recurring** (detected series awaiting confirmation), holdings, top spending (this
month).

Contents of the relevant tiles are not itemized in the docs; from product imagery and
descriptions (inferred):

- Spending plan tile: ring/bar split into bills, planned, goals, other, available; the
  "left this month" amount; per-day figure.
- Bills & income tile: next few upcoming reminders and any past-due count.
- Savings goals tile: progress per goal (saved vs target).
- Watchlist tile: this-month amount vs target per watchlist.
- Accounts list: balance plus "available" where goals earmark money; an option hides goals and
  closed accounts from the list.

There is also a separate spending overview page (income, total spent, remaining, savings rate /
spending rate, period comparison, breakdown by category/payee/tag) which is report-like and
belongs to the reporting research area.

---

## 9. Notifications touching this area

Documented or mentioned: bills due this week (Sunday digest); paycheck received; bank fee
charged; low spending-plan availability; planned-expense limit reached; watchlist target
nearing/reached; high credit-card balance; bill paid for more/less than expected; expected
refund overdue. Channels: e-mail, push, in-app; each toggled separately, plus a global pause.
Only alerts with a currency or percentage threshold are configurable; frequency is not. (doc)

---

## 10. Design implications for SimplyOpen

### 10.1 Proposed entities

```
RecurringSeries
  id, type {income|bill|subscription|transfer}, payee_id/name, amount (signed, minor units),
  account_id, category_id | splits[] (one flagged overflow), counter_account_id (linked transfer),
  tags[], note, website,
  schedule { unit {day|week|month|year}, interval, anchor_date, month_days[] (for twice-monthly),
             weekday?, month_end? }, start_date, end {never | on_date | after_count},
  match_mode {auto|any|exact|range}, range_pct (default 15 each side), date_window_days (default 10),
  exclude_from_plan, exclude_from_reports, status {active|ended}, created_from_transaction_id

Reminder                      (materialized occurrence; generate ~13 months ahead)
  id, series_id, due_date, amount_override?, field_overrides?,
  status {upcoming|past_due|linked|marked_paid|skipped},
  linked_transaction_id?, resolved_at

Transaction additions
  reminder_id?, one_time_bill (bool), exclude_from_plan, exclude_from_reports (also per split),
  refund_expectation_id?

ExpectedRefund
  id, payee, amount, expected_date, account_id, category_id?, status {expected|completed}, transaction_id?

PlanSettings (per household)
  other_spend_projection {none|custom|average}, custom_amount, average_months (1..12), buffer,
  auto_release (bool), one_off_income_default {exclude|include|ask}

PlanMonth (per month, sparse)
  month, income_mode {calculated|custom}, custom_income?, bills_custom?, notes

PlannedExpense
  id, name, category_ids[] (one top-level family, exclusive), kind {monthly|one_time},
  month (one_time), target, rollover (bool), opening_rollover, start_month, end_month?

PlannedExpenseMonth (override row)
  planned_expense_id, month, target_override?, released (bool), rollover_in_override?, deleted (bool)

Goal
  id, name, kind, target_amount, start_date, target_date?, monthly_mode {auto|manual},
  monthly_amount, include_in_plan, status {active|completed|archived}, tag_id

GoalEntry (ledger — improvement over the reference product)
  id, goal_id, account_id, date, amount, kind {opening|contribute|withdraw_spent|withdraw_released},
  transaction_id? (optional link), note

Watchlist
  id, name, emoji, kind {category|payee|tag}, item_ids[], monthly_target?, range_start?, range_end?,
  notify (bool), near_threshold_pct (our default: 80)
```

### 10.2 Computation rules (pseudo-formulas)

```
in_plan(t)      = not t.exclude_from_plan and not account(t).exclude_from_plan
                  # transfers / card payments are created with exclude_from_plan = true;
                  # the user clears the flag to opt one in

INCOME(m)
  calculated    = Σ amount(linked txn) for income reminders linked in m
                + Σ amount(reminder)   for open income reminders due in m
                + Σ amount(t)          for unlinked income txns in m explicitly included
  income(m)     = PlanMonth.custom_income if income_mode == custom else calculated

BILLS(m)        = Σ |amount(linked txn)|  for bill/subscription reminders linked in m
                + Σ |amount(reminder)|    for open bill/subscription reminders due in m
                + Σ |amount(t)|           for one_time_bill txns in m
                + same three terms for transfer series/txns whose plan-exclusion was cleared
                (skipped reminders contribute 0)

GOALS(m)        = Σ over included goals g:
                    max(monthly(g, m), contributed(g, m))
                  - min(released(g, m), monthly(g, m))

PLANNED(m)      = Σ over planned items p active in m:
                    target(p, m)                          if p.rollover
                    spent(p, m)                           if released(p, m)
                    max(target(p, m), spent(p, m))        otherwise
  spent(p, m)   = Σ |amount| of in-plan expense txns/splits in m with category in family(p)
                  and reminder_id is null and not one_time_bill
  rollover_in(p, m)  = override if present else opening (first month) else rollover_out(p, m-1)
  rollover_out(p, m) = target(p, m) + rollover_in(p, m) - spent(p, m)        # signed
  item_left(p, m)    = target(p, m) + (rollover_in if p.rollover else 0) - spent(p, m)
  over(p, m)         = max(0, -item_left(p, m));  section_over(m) = Σ over(p, m)

OTHER(m)
  actual        = Σ |amount| of in-plan expense txns/splits in m not counted in BILLS or PLANNED
                  - Σ expected refunds dated in m still open            # per forum; verify
  other(m)      = actual                                   if m <= current month
                  0 | custom | avg(actual over last N completed months) + buffer   if m is future

AVAILABLE(m)    = income(m) - BILLS(m) - GOALS(m) - PLANNED(m) - other(m)
PER_DAY(m)      = AVAILABLE(m) / days_left(m)     # current: today..month end inclusive;
                                                  # future: days in month; past: not shown

AUTO-RELEASE    : on the last day of m, set released = true for non-rollover items with spent < target
OUTSTANDING(m)  : for m < current: open reminders due in m  ∪  unreleased non-rollover items with
                  spent != target

MATCH(txn, reminder)
  same account, payee matches series payee (normalized / alias rules),
  |txn.date - reminder.due_date| <= window (10; card payments: -26..+15),
  amount rule by match_mode (range: within ±range_pct of SERIES amount),
  choose nearest open reminder by date; on link overwrite payee/category/tags from series,
  apply splits with overflow line = txn.amount - Σ fixed lines.

PROJECTED_BALANCE(account, d)
  = balance_now(account)
  + Σ signed amounts of open reminders, future-dated txns and expected refunds
    for this account with today < date <= d
  (linked-transfer reminders post to both accounts; no planned/other/goal amounts)

GOAL monthly(auto)   = (target - saved) / months_between(current_month, target_month, inclusive)
GOAL expected_date   = current_month + ceil((target - saved) / monthly) - 1 months
GOAL status          = months(target_date) - months(expected_date)  → ahead (>0) / on track (0) / behind (<0)
ACCOUNT available    = balance - Σ GoalEntry net amounts earmarked in that account

WATCHLIST this_month = Σ matching posted spend in month + Σ matching open reminders later in month
WATCHLIST average    = mean of monthly totals over last ≤12 months with data starting by the 5th
WATCHLIST projected  = this_month + (this_month / days_elapsed) × days_remaining
SERIES yearly_total  = count(occurrences in calendar year, paid or scheduled) × amount
```

### 10.3 Deliberate deviations worth considering

1. **Goal ledger with optional transaction links** (most-requested gap).
2. **Income month reassignment**: a per-transaction "count in plan month" override, solving
   early/late paychecks without changing the posted date.
3. **Optional custom plan cycle** (start day of month) — design the month key as a period id so
   this can be added later.
4. **Honest watchlist projection** that does not extrapolate lump-sum reminders.
5. **Explicit month close** snapshot so later edits (goal deletion, recategorization) do not
   silently rewrite history; keep it optional.
6. **Rollover that can optionally feed `available`** (positive-only mode), since users expect
   overspend in a rollover item to hurt somewhere.
7. **Dismissed-suggestion memory** in recurring detection to avoid repeat prompts.
8. **Projection overlay option**: allow adding planned/other pacing to the balance projection
   as a separate, clearly labelled line.

### 10.4 Open questions only the live app can answer

Spending plan
1. Exact on-screen structure today: is "income after bills & savings" still shown as a line?
2. Does "days remaining" for the per-day figure include today? What is shown when available ≤ 0,
   and for future/past months?
3. For a paid bill, does the plan show the linked transaction amount or the reminder amount?
   Same for a paycheck that differs from its reminder.
4. Which month does a linked transaction count in when its date and the reminder's due date are
   in different months?
5. Scope of the income custom amount (one month vs all months) and of the bills custom amount.
6. Options offered for handling future non-recurring income.
7. Rollover item overspent: is the plan total really the plain target (no hit to available)?
   What if spend exceeds target + rollover?
8. Do refunds/credits in a planned category reduce that item's spend? In other spending?
9. Is the other-spending buffer a currency amount or a percentage? Default lookback?
10. Which past-month fields remain editable; when exactly does the outstanding-items banner show?
11. One-time planned expense: fields, can it reuse a category already tracked monthly?
12. Are split lines attributed individually to planned items?

Recurring
13. Full frequency list and the custom-frequency form (units, limits, month-end, weekday rules).
14. End options (date only, or after N occurrences).
15. How far ahead reminders are generated; weekend/holiday behavior.
16. "Auto" match tolerance; whether an edited single reminder amount influences matching.
17. What "mark as paid" creates (date, cleared state, later reconciliation with a download).
18. Whether a skipped reminder can be restored; whether editing a series rewrites open reminders.
19. Detection thresholds and the suggestion card's actions.
20. Does an account-level plan exclusion hide that account's series from the plan?

Projection
21. Range presets and maximum horizon; which account types are selectable (cards, loans?).
22. Does a card account's projection include its own payment reminder as a balance reduction?
23. Any low-projected-balance alert?

Goals
24. Goal type templates; whether priority/order exists.
25. Month-count rule for the automatic monthly amount; rounding; recalculation after a missed
    or extra month (fixed vs re-spread).
26. Exact status-chip formula; behavior with no target date.
27. Does "spend toward goal" release the account earmark? Can a goal be over-funded?
28. What happens on completion (auto-move, plan contribution stops?) and to earmarks on delete.

Watchlists
29. Can kinds be mixed? Sub-category inclusion? Refund netting? Does the time range change
    which months count in the average?
30. "Nearing target" threshold; whether projection really divides reminder amounts by days.

Dashboard
31. Exact contents and ranges of the spending plan, bills & income, goals and watchlist tiles.

---

## 11. Source conflicts noted

- Projection inputs: a product page lists planned spending as an input; the help article says
  planned spending and goals are excluded. Followed the help article.
- Projection horizon: "up to a year" (product page) vs "up to 6 months" (forum staff).
- Cash-flow tab availability: one help article labels it a preview-only feature, a newer help
  site presents it as standard.
- Transfer exclusion wording: one passage says transfers are excluded from reports "always",
  another describes both flags as user-changeable. For the plan they are clearly changeable.
- Unmatched transfer side: one passage says the counter-transaction is created automatically,
  another says the user is prompted.

---

## 12. Sources

Official help centre (support.simplifi.quicken.com; older host help.simplifimoney.com redirects here):

- https://support.simplifi.quicken.com/en/articles/4212702-understanding-your-spending-plan
- https://support.simplifi.quicken.com/en/articles/14893966-how-to-set-up-the-spending-plan
- https://support.simplifi.quicken.com/en/articles/14982841-how-to-set-up-a-spending-plan-on-the-mobile-app
- https://support.simplifi.quicken.com/en/articles/3620741-using-the-spending-plan-on-the-mobile-app
- https://support.simplifi.quicken.com/en/articles/5528672-how-do-i-set-a-custom-income-amount-in-the-spending-plan
- https://support.simplifi.quicken.com/en/articles/9029030-using-rollover-in-the-planned-spend-section-of-your-spending-plan
- https://support.simplifi.quicken.com/en/articles/9091749-using-rollover-in-planned-spend-on-the-mobile-app
- https://support.simplifi.quicken.com/en/articles/5735189-resolving-outstanding-items-in-the-spending-plan
- https://support.simplifi.quicken.com/en/articles/16645438-resolving-outstanding-items-in-the-spending-plan-in-the-quicken-simplifi-mobile-app
- https://support.simplifi.quicken.com/en/articles/5142441-planned-spending-expenses-versus-recurring-expenses
- https://support.simplifi.quicken.com/en/articles/5142302-handling-transfers-in-the-spending-plan
- https://support.simplifi.quicken.com/en/articles/3352152-how-do-transfers-work
- https://support.simplifi.quicken.com/en/articles/3569626-how-to-exclude-and-include-transactions-from-reports-and-the-spending-plan
- https://support.simplifi.quicken.com/en/articles/5167615-how-to-exclude-and-include-transactions-from-reports-and-the-spending-plan-on-the-mobile-app
- https://support.simplifi.quicken.com/en/articles/5160316-how-to-exclude-accounts-from-reports-and-the-spending-plan
- https://support.simplifi.quicken.com/en/articles/8241194-how-investment-transactions-are-handled-in-reports-and-the-spending-plan
- https://support.simplifi.quicken.com/en/articles/5983781-how-to-track-pre-deposit-paycheck-deductions
- https://support.simplifi.quicken.com/en/articles/3625912-managing-recurring-transactions
- https://support.simplifi.quicken.com/en/articles/3597876-managing-recurring-transactions-on-the-mobile-app
- https://support.simplifi.quicken.com/en/articles/9174873-amount-matching-for-recurring-transactions-in-quicken-simplifi
- https://support.simplifi.quicken.com/en/articles/4436514-linking-transactions-to-reminders
- https://support.simplifi.quicken.com/en/articles/5541878-how-to-skip-an-instance-of-a-recurring-reminder
- https://support.simplifi.quicken.com/en/articles/5416541-what-s-the-difference-between-bills-and-subscriptions
- https://support.simplifi.quicken.com/en/articles/5669799-what-do-the-colored-icons-for-reminders-mean
- https://support.simplifi.quicken.com/en/articles/4109588-using-the-bills-income-section
- https://support.simplifi.quicken.com/en/articles/4775646-using-the-bills-income-section-on-the-mobile-app
- https://support.simplifi.quicken.com/en/articles/3357429-using-projected-cash-flow
- https://support.simplifi.quicken.com/en/articles/5274786-using-projected-cash-flow-on-the-mobile-app
- https://support.simplifi.quicken.com/en/articles/4606217-tracking-refunds-in-quicken-simplifi
- https://support.simplifi.quicken.com/en/articles/4962798-using-bill-connect-to-track-monthly-bills
- https://support.simplifi.quicken.com/en/articles/14465511-using-bill-connect-to-track-credit-card-bills
- https://support.simplifi.quicken.com/en/articles/3676756-using-quicken-simplifi-s-savings-goals
- https://support.simplifi.quicken.com/en/articles/4773028-using-savings-goals-on-the-mobile-app
- https://support.simplifi.quicken.com/en/articles/3472367-using-watchlists-on-the-web-app
- https://support.simplifi.quicken.com/en/articles/4637231-using-watchlists-on-the-mobile-app
- https://support.simplifi.quicken.com/en/articles/3357180-getting-to-know-your-dashboard
- https://support.simplifi.quicken.com/en/articles/4564905-getting-to-know-your-dashboard-on-the-mobile-app
- https://support.simplifi.quicken.com/en/articles/16648530-using-the-spending-dashboard-in-quicken-simplifi
- https://support.simplifi.quicken.com/en/articles/12832042-using-the-spending-and-income-tabs-in-quicken-simplifi
- https://support.simplifi.quicken.com/en/articles/4720196-managing-notifications-in-quicken-simplifi
- https://support.simplifi.quicken.com/en/articles/4715000-managing-notifications-on-the-mobile-app
- https://support.simplifi.quicken.com/en/articles/8174820-what-is-early-access-and-how-to-enable-it-in-quicken-simplifi
- https://support.simplifi.quicken.com/llms.txt (article index; every article also has a `.md` variant)

Newer help site (info.quicken.com/sim):

- https://info.quicken.com/sim/spending-plan
- https://info.quicken.com/sim/understanding-your-spending-plan
- https://info.quicken.com/sim/using-the-spending-plan-with-popular-budgeting-methods
- https://info.quicken.com/sim/including-a-savings-transfer-in-your-paycheck-seri
- https://info.quicken.com/sim/bills-income-your-financial-preview
- https://info.quicken.com/sim/bills-income-overview-managing-cash-flow-and-upcom
- https://info.quicken.com/sim/using-the-bills-income-cash-flow-tab
- https://info.quicken.com/sim/using-the-bills-income-all-series-tab
- https://info.quicken.com/sim/using-watchlists-to-monitor-your-spending
- https://info.quicken.com/sim/planning-tools

Product pages:

- https://www.quicken.com/features/manage-your-budget
- https://www.quicken.com/features/projected-cashflow

Community forum (community.simplifimoney.com) — read only as search-result excerpts; full
threads need sign-in, so these are lower-confidence:

- https://community.simplifimoney.com/discussion/comment/15000/ (per-day figure for future months)
- https://community.simplifimoney.com/discussion/comment/29207/ (planned-spending overage total)
- https://community.simplifimoney.com/discussion/comment/13343/ (expected refunds inside other spending)
- https://community.simplifimoney.com/discussion/4849/month-with-three-paychecks-one-should-be-in-the-next-month-spending-plan
- https://community.simplifimoney.com/discussion/11015/ability-to-allocate-income-from-this-month-to-next-month-in-the-spending-plan-edited
- https://community.simplifimoney.com/discussion/15253/when-dfas-deposit-comes-in-early-how-do-you-add-in-simplifi-and-not-change-my-january-spending-plan
- https://community.simplifimoney.com/discussion/comment/9033/ (custom budget cycle request)
- https://community.simplifimoney.com/discussion/comment/16050 (additional frequency options; custom frequencies)
- https://community.simplifimoney.com/discussion/comment/30833 (custom frequency limits)
- https://community.simplifimoney.com/discussion/comment/29162 (repeated recurring prompts)
- https://community.simplifimoney.com/discussion/comment/27294/ (bill-paid more/less notification)
- https://community.simplifimoney.com/discussion/comment/149/ (projection time range)
- https://community.simplifimoney.com/discussion/comment/15184/ (goal monthly amount month count)
- https://community.simplifimoney.com/discussion/comment/14352/ (goal ahead/behind calculation)
- https://community.simplifimoney.com/discussion/comment/18312/ (goal "behind 1 month")
- https://community.simplifimoney.com/discussion/comment/14455/ (goal contributions vs account balance)
- https://community.simplifimoney.com/discussion/2532/ability-to-close-out-prior-months-spending-plans
- https://community.simplifimoney.com/discussion/11451/merged-ability-to-move-planned-spending-item-to-another-month

Not reachable during research (403/404): several quicken.com blog posts on the spending plan
and savings goals, and the `info.quicken.com/sim` pages for recurring management, amount
matching, notifications and the setup guide.
