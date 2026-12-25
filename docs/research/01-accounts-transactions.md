# Research 01 — Accounts and Transactions

Functional behavior study of Quicken Simplifi's accounts and transactions area, written as a
behavior spec to inform SimplyOpen (an original, self-hosted app with its own name, design and
wording). Everything below is paraphrased from public help pages, community threads and reviews.
No screenshots, icons or doc text are reproduced.

Research date: 2026-12-24. Sources are listed in section 17.

**Legend**

- Plain statements: read in an official help article.
- `(community)`: reported by users or forum staff, not in official docs.
- `(inferred)`: my deduction; not stated in any source.
- `(conflict)`: two official sources disagree; see section 15.
- "Web only" means the help pages say the mobile app lacks it.

**Out of scope for a self-hosted clone** (noted so nobody chases them): bank aggregation and its
4–6 hour refresh cadence, real-money account-to-account transfers, AI statement reconciliation,
Zillow / Kelley Blue Book valuations, credit score, and the Business & Personal tier (usage type,
clients, projects, invoices).

---

## 1. Summary of the model

1. A user has one dataset holding accounts, transactions, categories, tags and rules. `(community: an unofficial API client describes "datasets own transactions and accounts")`
2. Accounts are either **connected** (bank-fed, balance comes from the bank) or **manual** (balance is the sum of entered transactions).
3. Every transaction lives in exactly one account, has one signed amount, and carries either one category or a set of split lines.
4. A **transfer** is modeled as two transactions in two accounts linked to each other; the category field of each side shows the other account.
5. Income vs expense is driven by the category type plus the amount sign. Transfers are neither.
6. Two independent per-transaction switches remove a transaction from the budget view (Spending Plan) and from reports. Accounts have the same two switches.
7. Rules run on downloaded and CSV-imported transactions, not on manually typed ones.

---

## 2. Accounts

### 2.1 Account type taxonomy

Four personal groups, each with sub-groups and concrete types. A fifth business-only group exists
in the higher tier and is ignored here.

| Group | Sub-group | Types |
|---|---|---|
| Banking | Cash & Checking | Checking, Cash Management |
| Banking | Digital Cash | Digital Cash |
| Banking | Credit | Credit Card, Line of Credit, Other Credit |
| Banking | Savings | Savings, CD, Money Market |
| Banking | Other Banking | Other Banking |
| Investments | Brokerage | Brokerage |
| Investments | Retirement | IRA, Roth IRA, SEP IRA, Simple IRA, Keogh, 401(k), Roth 401(k), 403(b) |
| Investments | Other Investments | UGMA/UTMA, 529 Plan, Other Investment |
| Property (assets) | Real Estate | Real Estate |
| Property (assets) | Vehicle | Vehicle |
| Property (assets) | Other Property | Other Asset |
| Loans (debt) | Home | Mortgage, Home Equity Loan, Construction Loan, Other Liability |
| Loans (debt) | Vehicle | Auto Loan |
| Loans (debt) | Personal | Consumer Loan, Student Loan, Military Loan |
| Loans (debt) | Other Loan | Small Business Loan, Other Loan |

Notes:

- Credit cards sit under **Banking**, not under debt, for navigation purposes. For net worth they count as debt `(inferred)`.
- A manual "cash" account is the recommended way to track physical cash; a checking-type account works too.
- Type can be edited after creation. Investment accounts may only change to another investment type; they cannot become a non-investment type. Whether non-investment types can move freely between Banking / Property / Loans is not documented `(open question)`.

### 2.2 Connected vs manual

| Aspect | Connected account | Manual account |
|---|---|---|
| Transactions arrive by | Automatic download; user may also add manual entries | User entry or CSV import only |
| Balance source | Reported by the institution | Sum of all transactions in the account, any status |
| Effect of a manual entry on balance | None on the bank figure, except while the entry is Pending under the "with pending" display mode | Always changes the balance |
| Default status of a new manual entry | Pending | Cleared |
| Opening balance | Not applicable | Optional opening balance + date, stored as a transaction |
| Loans | Balance updates, **no transactions download** | Full transaction tracking by hand |
| Assets | Only via external valuation link | Default for all property |

Behavior details:

- When connecting, the user sees the discovered accounts and can deselect, rename, or retype each before adding. Afterwards the system scans the new accounts for recurring patterns.
- **Linking**: on (re)connection each discovered account gets an action: link to an existing in-app account, add as new, or skip. Linking keeps the existing history and avoids a duplicate account. Leaving it at "add as new" creates a duplicate account. Used for manual-to-connected conversion and for repairing a lost connection.
- **Switch to manual**: a connected account can be detached. Downloads stop, existing transactions stay, the account moves to the manual section of the settings list, and the user owns balances from then on. Going back requires reconnecting and linking.
- How overlapping transactions are de-duplicated after linking a manual account to a feed is not documented `(open question)`.

### 2.3 Account fields

Documented fields:

| Field | Applies to | Notes |
|---|---|---|
| Name | all | Editable in settings or inline at the top of the account register |
| Type | all | See 2.1; investment types locked to the investment group |
| Institution name | connected | Editable separately at institution level |
| Opening balance, opening date | manual non-investment | Creates an opening-balance transaction; manual investment accounts have none (holdings/cash are added separately) |
| Current value | manual asset | Entered at creation; behaves as the opening balance `(inferred)` |
| Exclude from Spending Plan | all | Per-account switch |
| Exclude from Reports | all | Per-account switch; also removes the account from Watchlists |
| Balance resolution (include pending or not) | connected | Per-account override, web only, under advanced options |
| Closed flag | all | One-way |
| Statement balance, minimum due, due date | credit card | Bank-provided when available |
| Interest rate | credit card | Bank-provided (read-only) or user-entered (editable) |
| Credit limit, credit used, available credit | credit card | Shown as a utilization indicator |
| Connection status / last refresh | connected | `(inferred)` |

Not documented: loan-specific fields (rate, term, original amount, payment). Loan payments are
modeled only through transactions and categories.

### 2.4 Balances

- **Two global display modes**, chosen from the account-list menu:
  - *Balance with pending*: cleared plus pending transactions dated today or earlier, both downloaded and manually entered.
  - *Bank balance*: exactly what the institution reports; whether that already includes pending items depends on the bank.
- A per-account override exists for connected accounts (web only). The documented default for that override is "do not include pending".
- Known failure mode: if the bank's figure already includes pending items and the app adds them again, the balance is double-counted. The fix is switching mode.
- **Manual accounts**: balance = sum of every transaction regardless of status. A "re-sync balance" action at the top of the account recomputes from transactions if the cached figure drifts.
- **Future-dated transactions** do not count toward today's balance (the "today or earlier" rule above); they feed the projected-balance feature instead `(inferred for manual accounts)`.
- **No running-balance column.** The stated reason: the app anchors on the bank's current balance while letting users freely add, delete, or back-date history, so a per-row running figure would shift constantly.
- **Balance Adjustment** is a protected built-in category. In a connected account, an adjustment entry only moves the displayed balance while it is Pending; once Cleared the bank figure wins again `(community)`. In a manual account it behaves like any other transaction `(inferred)`.
- **Opening balance** is an editable transaction. For manual assets, the documented way to revalue is either to add a transaction for the change or to edit the opening-balance transaction to the new value.
- **Historical balance import** (web only): a two-column CSV (`Date`, `Amount`) of dated balance snapshots per account. Dates `M/D/YY`, amounts without currency symbol or thousands separator, minus sign for negatives. Snapshots feed net-worth history only; transactions are untouched. Overwrite behavior for an existing date is undocumented.
- Net-worth history otherwise starts the day an account is added.

### 2.5 Closing, deleting, excluding, hiding

| Action | Effect | Reversible |
|---|---|---|
| Mark as closed (account) | Disconnects, keeps history, shows a zero balance, stays in the list, stops updating | No (documented as permanent) |
| Mark as closed (institution) | Applies the above to every account at that institution | No |
| Delete account | Removes the account, all its transactions and any recurring series bound to it | No |
| Delete institution | Deletes all its accounts at once; manual accounts are deleted one by one | No |
| Exclude from Spending Plan | Account's transactions ignored by the budget view | Yes |
| Exclude from Reports | Account's transactions ignored by reports and Watchlists; **not** removed from the net-worth report (that has its own account filter) | Yes |
| Hide closed accounts | List-level toggle "show closed accounts" | Yes |
| Hide savings-goal breakdown | List-level toggle; removes goal contribution and "available after goals" figures | Yes |

Rules and edge cases:

- An **open** account cannot be hidden from the account list; only closed ones can.
- Closing is the recommended path for sold assets: close the asset account and record the proceeds as a deposit in the receiving account.
- How the zero balance of a closed account is produced (adjustment transaction vs display override) is undocumented `(open question)`. Closed credit cards remain listed on the card dashboard but stop contributing to totals.
- Whether the far side of a linked transfer survives when its partner account is deleted is undocumented `(open question)`.
- New **investment** accounts default to excluded from both Spending Plan and Reports. Only cash-flow style investment transactions (deposits, payments) can be individually re-included; buys and sells cannot.
- Transactions in "Other Liability" accounts are left out of Watchlists and expense reports.
- Export before delete is the documented advice, since deletion is unrecoverable.

### 2.6 Account list grouping and order

- The list is grouped by the type groups in 2.1, with Banking first; within Banking the day-to-day sub-groups (checking, credit) precede savings `(community)`.
- Within a group, order is roughly alphabetical; users prefix names with digits or letters to force an order `(community)`. Manual reordering of individual accounts is not offered in the personal tier `(community)`. The business tier has a "customize account list" drag-and-drop dialog, mainly to put business or personal accounts first.
- In the settings accounts page, accounts are grouped by institution, with a manual-accounts section at the end `(community)`.
- Selecting a group (for example Banking) opens a combined register for its accounts; selecting one account opens that account's register.
- Group subtotals and a net-worth summary with an account count are shown alongside the list.

### 2.7 Type-specific notes

- **Credit cards**: detail panel with statement balance, minimum due, due date, interest rate and a utilization indicator; data availability depends on the bank. A card dashboard aggregates total balance, total limit, available credit and upcoming payments (only payments that belong to a recurring series appear).
- **Loans**: to track principal vs interest, the documented approach is a manual liability account plus a split payment using principal and interest categories.
- **Assets**: manual by default; value changes are entered by hand (see 2.4).
- **Investments**: separate register columns (description/category, action, security, quantity, price, fee). Out of scope for this document beyond the exclusion defaults above.

---

## 3. Transaction register

### 3.1 Views

- One combined register across accounts by default; choosing an account or group narrows it.
- Three tabs at the top: **All**, **Spending** (expenses only), **Income** (inflows only). Spending and Income tabs add a trend chart that can be grouped by category or payee, with the matching transactions listed under it (web only).
- Quick filters above the list: *this month*, *uncategorized*, *unreviewed*.
- Controls: search, date range, filter panel, new transaction, a settings (gear) menu for columns and display, and a "more" menu (bulk edit, import, export).
- For performance only the last few years load by default; older history appears after widening the date range.
- Toolbar shows the count and net total of the currently filtered set.

### 3.2 Columns

| Column | Default | Removable | Notes |
|---|---|---|---|
| Selection checkbox | yes | yes | Enables bulk actions |
| Date | yes | no | |
| Account | yes | yes | Useful in combined view |
| Reviewed | yes | yes | Circle toggle, filled when reviewed |
| Payee | yes | no | Display (possibly renamed) payee |
| Category | yes | no | Shows a split placeholder when the row has splits; shows the other account for transfers |
| Exclusion | yes | yes | Indicator when excluded from plan and/or reports |
| Amount | yes | no | Signed; inflows shown with a plus sign and a distinct color |
| Bank Payee | no | yes | Raw merchant string from the bank |
| Status | no | yes | Pending / Cleared / Reconciled |
| Source | no | yes | Downloaded, manual, manual-matched, or generated from a recurring series (early access) |
| Flag | no | yes | Color marker |
| Tags | no | yes | |
| Notes | no | yes | |
| Attachments | no | yes | Indicator |
| Check # | no | yes | |
| Split | no | yes | Indicator |
| Recurring | no | yes | Indicator that the row belongs to a series |

Display settings in the same menu: row height (small / medium / large), "show split items", and
"reset columns to defaults". Column choices persist across sessions and apply to every banking,
asset and liability register at once; investment registers keep a separate column set.

### 3.3 Sorting and keyboard

- Default sort: date descending, with pending rows grouped at the top.
- Clicking a header sorts by that column; multi-column sort via modifier-click on headers.
- Grid-style keyboard model: arrows move between cells; Tab / Shift-Tab jump between editable cells; Enter starts editing, then commits and moves down one row; Shift-Enter opens the full detail dialog; Esc cancels.
- Selection: Shift-Space toggles a row, Shift-Arrow and Shift-click extend a range, Ctrl/Cmd-A selects all, Ctrl/Cmd-click deselects one.

### 3.4 Status: pending, cleared, reconciled

- **Pending**: authorized but not posted. Downloaded when the bank exposes pending items; some banks never do.
- **Cleared**: posted by the bank, or set by the user.
- **Reconciled**: only produced by the statement-reconciliation flow (section 13). Reconciled rows are locked against deletion and against amount or date edits.
- Manual entries in connected accounts start Pending and stay so until the user flips them or a downloaded transaction matches them. Manual entries in manual accounts start Cleared.
- A downloaded Cleared row cannot be set back to Pending; a Pending row can be set to Cleared `(community)`.
- When a pending download later posts, the system matches the posted row to the pending row and replaces it. **Editing a pending row can break this match** and leave a pending/posted duplicate pair. Official advice: avoid editing pending rows and wait for posting before marking them reviewed, because amount, payee and category may still change.
- Whether user edits (category, notes, tags) on a pending row carry over to the posted row when the match succeeds is undocumented `(open question)`.
- Splitting a pending transfer makes the partner row pending too; clearing the original clears both.

### 3.5 Source and matching of manual entries

- Source values: downloaded, manual, manual matched to a download, generated by a recurring series.
- A manual entry in a connected account is auto-matched to a later download when their details agree; the pair collapses to one row carrying a link badge. Matching criteria (amount tolerance, date window, payee) are not published `(open question)`.
- The detail dialog of a downloaded row shows an "appears on your statement as" line with the raw bank text; its absence identifies a manual row.

### 3.6 Reviewed and flags

- **Reviewed** is a boolean per transaction, toggled inline, in bulk, by rule action, or from a dashboard review card.
- The review card offers queues: last 30 days, uncategorized, large amounts, review all. Each queue supports "mark selected" and "mark all", followed by a short-lived undo prompt.
- New downloads arrive unreviewed and new manual entries can be created either way via an icon in the entry form `(inferred from the form description)`.
- The threshold for "large amount" is unpublished `(open question)`.
- Suggested dual use: review inbox, or a lightweight reconciliation tick against a statement.
- **Flags**: optional column; five colors plus none; one flag per transaction; filterable; settable in bulk edit and at creation.

### 3.7 Notes, attachments, check numbers

- **Notes**: free text per transaction, and per split line.
- **Attachments**: one or more files per transaction (JPG, PNG, PDF named as supported). Added in the detail dialog by upload or drag-and-drop. Kept as long as the transaction exists. Size limit unpublished. Only statement PDFs for reconciliation have a stated cap (10 MB).
- **Check #**: optional field; searchable; present in the import template.
- A separate receipts feature can scan a receipt and attach it to an existing transaction or create a new one (not studied here).

### 3.8 Payee naming

- Each downloaded transaction keeps two names: the **bank payee** (raw statement text, immutable) and the **display payee** (cleaned by the service, then by user rules, then by manual edits).
- The service applies its own automatic cleanup before user rules; users report occasional over-eager cleanup (for example, dropping a leading word) and no switch to disable it `(community)`.
- Editing a payee inline offers a checkbox to create a renaming rule for future transactions.
- Rules can match on either name (section 7).
- Whether the statement text differs between the pending and posted versions of the same charge depends on the bank `(community)`.

### 3.9 Search

Search is case-insensitive, covers the visible text of a row (payee, category, notes, tags, check
number, amounts including split-line amounts, dates), and is scoped to the current account or
combined view. Space-separated criteria are ANDed. A shortcut menu in the search box inserts
common expressions. Results for split-amount matches are identical whether or not split rows are
expanded.

**Field syntax (current help reference)**

| Form | Meaning | Example |
|---|---|---|
| `word` | Appears anywhere in the row | `groceries` |
| `"two words"` | Exact phrase | `"costco gas"` |
| `field:value` | Field contains | `payee:walmart` |
| `field=value` | Field equals | `category=Food` |
| `field!=value` | Field does not equal | `category!=Food` |
| `field:a,b,c` | Any of (OR inside one field) | `payee:walmart,target` |
| `field!=a,b` | None of | `category!=Food,Travel` |
| `field>v`, `<`, `>=`, `<=` | Comparison | `amount>100` |
| `field:min..max` | Range; may cross zero | `amount:-50..+100` |
| `field~v` or `field=vish` | Approximate | `amount~100` |
| `amount=50` | Magnitude 50, either direction | |
| `amount=-50` / `amount=+50` | Exactly an outflow / inflow of 50 | |
| `expense>v`, `income>v` | Direction-limited amount | `expense>100` |
| `is:x` / `not:x` | State or presence test | `is:pending`, `not:reviewed` |

- Fields named: `payee`, `category`, `amount`, `date`, `usage` (business); investment-only `action`, `qty`, `price`, `fee`.
- `is:` / `not:` keywords named: `pending`, `cleared`, `reviewed`, `reconciled`, `tags`, `notes`, `check`, `flag`, `uncategorized`, plus business-only ones.
- A `tag:` prefix is not documented; tag presence is tested with `is:tags` and tag names presumably match as plain words `(inferred)`.
- No OR between different fields and no parentheses.

**Date values**

| Form | Meaning |
|---|---|
| `date=today`, `yesterday` | Single day |
| `date=this-month`, `last-month`, `this quarter`, `last quarter`, `this year`, `last year` | Calendar periods |
| `date=ytd` | Jan 1 through today |
| `date=q1` .. `q4`, `date=2026-q1` | Quarter of this or a named year |
| `date=2026-04`, `date=2026` | Whole month, whole year |
| `date=-30d`, `date=-3m` | Rolling window ending today |
| `date>-30d`, `>=today` | Relative comparison; a bare comparison is auto-detected as a date |
| `date:a..b` | Range; bounds may be literal, relative, partial or keywords, in either order |

**Legacy shorthand (older help article, still described)**

| Form | Meaning |
|---|---|
| `-23.50` | Expenses of that amount |
| `+400` | Income of that amount |
| `23` | Either direction |
| `23ish`, `~-23` | Near that amount |
| `+>1000`, `->1000`, `+<1000`, `-<1000` | Income or expense above / below |
| `$23` | Stricter amount match |
| `2/3/2022`, `2/3/2022ish`, `>2/3/2022`, `<2/3/2022` | Exact date, near date, on-or-after, on-or-before |

Mobile search accepts a single term only.

### 3.10 Filters

- A filter panel with filter types on the left, selectable values (with a value search box) in the middle, and a running summary of selections.
- Filter types: **Categories** (parent or specific child), **Payees**, **Tags**, **Accounts**, **Flags** (a color, or "no flag"), and **Advanced**.
- Advanced options: bills and subscriptions; excluded / not excluded in reports; excluded / not excluded in spending plan; reviewed / not reviewed.
- Logic: values inside one filter type are ORed; different filter types are ANDed.
- A separate date-range control (presets plus custom start/end) sits beside search.
- Search is applied first; filters then narrow the search result.
- A badge on the filter control shows the number of active selections. Filters reset when the user leaves the transactions screen. Saved filters are not documented.
- An older UI variant exposes filters as column / operator / value rows from a column-header menu; treat the panel above as current.

### 3.11 Bulk actions

- Select rows by checkbox (or keyboard), then choose bulk edit from the "more" menu.
- Bulk-editable properties: reviewed status, payee name, category, tags, notes, flag, exclusion status (plus client/project in the business tier).
- The user picks which properties to change; unpicked ones are left alone. Applies to every selected row on confirmation.
- Other bulk actions: delete (with confirmation), a quick "edit category" button, and **merge** when exactly two rows are selected (section 12).
- Whether bulk tag edits add to or replace existing tags is undocumented `(open question)`.

---

## 4. Manual entry, editing, deletion

### 4.1 Creating

Entry form fields:

| Field | Required | Behavior |
|---|---|---|
| Payee | yes | Free text with suggestions `(inferred)` |
| Date | yes | May be up to one year in the future |
| Amount | yes | Sign follows the category type: income category gives a positive amount, expense category a negative one. With no category, a leading plus sign makes it an inflow; otherwise it is an outflow `(last clause inferred)` |
| Account | yes | Pre-filled from the current register |
| Category | no | Defaults to uncategorized; can be created inline; choosing an account name here makes it a transfer |
| Split lines | no | See section 8 |
| Tags | no | Multiple; can be created inline |
| Notes | no | |
| Attachments | no | |
| Status | — | Defaults per 3.4; editable |
| Check # | no | |
| Review marker, flag color | no | Two icons at the top of the form |
| Exclude from Spending Plan / Reports | no | Two checkboxes |
| Mark as recurring | no | Starts a recurring series from this entry |

- Rules do not run on manual entries, and manual entries cannot be linked to tracked refunds.
- Per-user sign display: inflows show a plus sign and a distinct color; outflows show no sign.

### 4.2 Editing

- Inline cell editing for date, payee, category, amount and other visible editable cells; saved on Enter or blur.
- Everything else goes through the detail dialog (open from the row menu), saved with an explicit update button.
- Which fields are locked on downloaded rows is not documented. Date, payee, category and amount are described as editable without a stated exception `(open question: can the amount of a downloaded, cleared row really be changed?)`.
- Changing a category inline offers "also create a rule" (section 7).
- Row menu also carries: exclude from plan / reports, create a rule, link to a bill reminder, track as refund `(last one inferred)`.

### 4.3 Deleting

- Single delete from the detail dialog; bulk delete from the selection toolbar; both ask for confirmation.
- **A deleted downloaded transaction is never downloaded again.** A deleted CSV-imported transaction is not restored by importing the same file again. So the system keeps a tombstone of external identifiers per account `(inferred)`.
- Deleting one side of a linked transfer removes both sides (documented for card payments).
- Reconciled rows cannot be deleted.
- A user reported that deleting a completed tracked refund also deleted its matched bank transaction `(community)`.

---

## 5. Categories

### 5.1 Structure and types

- Up to three levels: category, subcategory, sub-subcategory.
- Each top-level category has a type: **Income** or **Expense**. Children inherit the parent's type, so one parent cannot mix income and expense children.
- Transfers are not a third user-selectable type; they are expressed through protected system categories and through account-as-category linking (section 9).
- Optional tax metadata per category: a "tax related" switch plus tax form and line.
- Business tier adds a personal/business usage attribute, inherited by children.

### 5.2 System categories

| Category | Listed in settings | Editable / deletable | Role |
|---|---|---|---|
| Transfer | yes | no | Neutral; marks money moving between own accounts without needing a partner row |
| Credit Card Payment | yes | no | Neutral; same as Transfer but for card payments |
| Balance Adjustment | yes | no | Corrections and opening balances `(second part inferred)` |
| Investment | yes | no | Investment activity; has hidden internal children `(community)` |
| Uncategorized | no `(community)` | no | Default when nothing is assigned; has its own quick filter and `is:uncategorized` |
| "Split" placeholder | n/a | n/a | Display value only, shown when a row has split lines |

### 5.3 Default tree

No public source publishes the full default list; official help pages name only examples and forum
staff say no list exists. The table separates what public sources confirm from a reconstruction.

**Names confirmed by public sources**

| Name | Level / parent | Where seen |
|---|---|---|
| Fees & Charges > Finance Charge | parent > child | Forum thread |
| Loan Principal, Loan Interest | children of a loans parent `(parent inferred)` | Loan help article |
| Paycheck | income child | Paycheck-deductions article |
| Home | expense parent (example with Maintenance below it) | Mobile categories article |
| Groceries, Restaurants, Shopping, Veterinary | names shown in marketing / help examples | Product pages, help examples |
| Miscellaneous Expense | unknown level | Forum thread snippet |
| Rent | example | Help example |

**Reconstructed default tree `(inferred — widely used US personal-finance taxonomy that the product appears to follow; verify every name in the live app before relying on it)`**

| Top-level group | Type | Typical subcategories |
|---|---|---|
| Auto & Transport | Expense | Auto Insurance, Auto Payment, Gas & Fuel, Parking, Public Transportation, Service & Parts |
| Bills & Utilities | Expense | Home Phone, Internet, Mobile Phone, Television, Utilities |
| Education | Expense | Books & Supplies, Student Loan, Tuition |
| Entertainment | Expense | Amusement, Arts, Movies, Music, Newspapers & Magazines |
| Fees & Charges | Expense | ATM Fee, Bank Fee, Finance Charge, Late Fee, Service Fee |
| Financial | Expense | Financial Advisor, Life Insurance |
| Food & Dining | Expense | Alcohol & Bars, Coffee Shops, Fast Food, Groceries, Restaurants |
| Gifts & Donations | Expense | Charity, Gift |
| Health & Fitness | Expense | Dentist, Doctor, Eyecare, Gym, Health Insurance, Pharmacy, Sports |
| Home | Expense | Furnishings, Home Improvement, Home Insurance, Home Services, Home Supplies, Lawn & Garden, Mortgage & Rent |
| Kids | Expense | Allowance, Baby Supplies, Babysitter & Daycare, Child Support, Kids Activities, Toys |
| Loans | Expense | Loan Fees and Charges, Loan Insurance, Loan Interest, Loan Payment, Loan Principal |
| Personal Care | Expense | Hair, Laundry, Spa & Massage |
| Pets | Expense | Pet Food & Supplies, Pet Grooming, Veterinary |
| Shopping | Expense | Books, Clothing, Electronics & Software, Hobbies, Sporting Goods |
| Taxes | Expense | Federal Tax, Local Tax, Property Tax, Sales Tax, State Tax |
| Travel | Expense | Air Travel, Hotel, Rental Car & Taxi, Vacation |
| Misc / Cash & ATM / Check | Expense | Catch-alls |
| Income | Income | Bonus, Interest Income, Paycheck, Reimbursement, Rental Income, Returned Purchase |
| Transfer, Credit Card Payment, Balance Adjustment, Investment | System | See 5.2 |

SimplyOpen should ship its own original default tree rather than copy this one (section 16.3).

### 5.4 Custom categories

- Create from settings (name, optional parent, type, optional tax info) or inline from any category picker (type a new name, choose top-level or child-of).
- Choosing a parent locks type (and usage) to the parent's.
- Edit: rename, re-parent, change tax info `(re-parenting inferred)`. Renames propagate to all transactions because rows reference the category, not its name `(inferred)`.
- Delete: allowed for most built-ins and all custom categories. Deleting a parent deletes its children. If any transaction uses the category, the user must pick a replacement and confirm "reassign and delete".
- Deleted built-ins: whether they can be restored is a recurring forum question with no documented restore action `(community)`.

### 5.5 Hiding

- Help pages advise "hide instead of delete" to preserve history, but no article documents a hide control. Treat hiding as present but unverified `(open question: where the control is, and whether hidden categories still appear on old transactions, in reports and in the budget)`.

### 5.6 Auto-categorization

- Downloads are categorized automatically from the payee name, crowd-sourced mappings, location hints, and the user's past choices. Accuracy is imperfect; mixed-merchandise retailers are the usual failure.
- User rules override the automatic guess for matching downloads `(inferred from "ensure the right category every time")`.

---

## 6. Tags

- Flat labels, many per transaction and per split line. Independent of categories; used to total things that cut across categories (a trip, a reimbursable set, a person).
- A few default tags ship with a new dataset; names unpublished.
- Create inline in the tags field of a transaction, or in settings (name only).
- Rename in settings; propagates everywhere `(inferred)`.
- Delete in settings with confirmation; the tag is stripped from its transactions, which otherwise remain.
- Tags created by savings goals are system-owned: not editable or deletable from the tag list.
- Usable in: filter panel, search, rule actions ("add tags"), spending reports, watchlists, bulk edit, CSV import.
- No tag hierarchy, colors, merge action, or documented limit.

---

## 7. Transaction rules

### 7.1 Shape

A rule is "if conditions, then actions". Rules are managed on a settings page (create, edit,
duplicate, disable, reorder, delete) and can be started from a transaction's row menu or from the
inline checkbox that appears when a payee or category is edited.

**Conditions**

| Condition | Required | Options |
|---|---|---|
| Payee keywords | yes | One or more keywords, matched as "contains" against either the **original statement name** or the **display name** (user picks which). Partial keywords are encouraged. |
| Account | no | Limit to one account |
| Amount | no | Greater than, less than, equal to, or within a range |

- How several keywords combine (all vs any) is not stated. The help example uses fragments of one merchant name, which suggests "all must be present" `(inferred; open question)`.
- An "is exactly" match type is mentioned by users `(community)` but not in help pages.
- Matching ignores direction: users report a rule cannot tell "transfer to X" from "transfer from X" by keyword alone `(community)`.

**Actions (any combination)**

| Action | Notes |
|---|---|
| Rename payee | Sets the display payee |
| Update category | One category |
| Add tags | Additive |
| Add note | |
| Exclude from | Reports and/or Spending Plan |
| Mark as reviewed | Reviewed or not reviewed |

### 7.2 When rules run

- On each newly **downloaded** transaction and on **CSV-imported** transactions.
- Never on: manually entered transactions, transfers, balance adjustments, or rows generated by recurring series.
- **Retroactive application** is an explicit choice on the review step when creating or editing a rule ("apply to existing transactions"). If declined, only future transactions are affected.
- Editing or deleting a rule does not undo what it already changed `(community: "rules apply but don't un-apply")`.
- Whether a rule overwrites a field the user edited by hand, during a retroactive run, is undocumented `(open question)`.

### 7.3 Ordering and conflicts

- Rules are evaluated top to bottom; order is user-controlled. Advice: specific rules above general ones.
- Whether evaluation stops at the first match or accumulates actions from every match is not stated `(open question)`.
- Older help text says only one category rule may exist per payee; to vary the category for one merchant, use different keywords or add an amount or account condition. Newer pages drop the statement but still steer the same way.

---

## 8. Splits

- A split divides one transaction's amount across several lines inside the same account and date. The parent amount never changes.
- Line fields: category (required), amount (required), and optionally tags, notes, and its own exclusion switches (plan / reports). Line-level optional fields are revealed per line from a small menu.
- Editor shows a "left to split" remainder and offers "divide among splits" to spread the total evenly. The help text tells the user to make lines sum to the total; hard enforcement is implied by the remainder indicator but not stated `(inferred: save is blocked or remainder becomes an uncategorized line; open question)`.
- Lines cannot carry their own date or account.
- **Mixed income/expense lines** `(conflict)`: two articles say a transaction cannot be split across income and expense categories; the paycheck article instructs exactly that (gross pay as a positive income line, deductions as further lines summing to net pay). Forum reports say entering negative line amounts was historically blocked, and that line sign follows category type but can be overridden `(community)`.
- Transfers as a split line: the pending-transfer caveat in 3.4 shows a split line can be a transfer to another account; the partner row then mirrors that line's amount `(inferred)`.
- Register display: collapsed mode shows one row with a split placeholder in the category cell; with "show split items" on, the parent row is replaced by one row per line, each with its own category and amount. This is display only; totals and reports are identical in both modes.
- Reports and the budget always attribute each line to its own category.
- Export includes split lines only when split display is on; line rows then lack some parent details `(community)`.
- Search matches line amounts in both display modes.

---

## 9. Transfers

### 9.1 Model

- **Linked transfer**: two transactions, one per account, opposite signs, each showing the other account in its category cell (rendered as a transfer to/from that account). A "go to other side" action jumps between them.
- **Unlinked transfer**: a single transaction given the Transfer or Credit Card Payment category. It is neutral without any partner, which is how transfers to accounts not tracked in the app are handled.

### 9.2 Detection and linking

- Automatic: downloads that look like transfers between two tracked accounts are detected and linked. The algorithm is unpublished. Forum evidence: it keys mainly on equal and opposite amounts; date gaps of a few days can prevent a link, while at other times rows weeks or months apart with the same amount get linked wrongly; it cannot be switched off `(community)`.
- Manual: set a transaction's category to another account (accounts appear under a transfer section of the category picker). The app then links it to a matching row in that account, or, when none exists, creates the partner row `(conflict: one passage says created automatically, another says the user is prompted)`.
- Unlinking: no documented action. Users report that re-categorizing one side either re-links or tries to delete the partner; the practical workaround is to give the row the plain Transfer category `(community)`.
- Deleting one side removes both.
- Editing amount or date on one side presumably mirrors to the other `(inferred; open question)`.

### 9.3 Treatment in totals

| Surface | Linked transfer | Unlinked (Transfer / Credit Card Payment category) |
|---|---|---|
| Account balances | Both sides count in their own account | Counts in its account |
| Net worth | Nets to zero when both accounts are tracked | Changes net worth by its amount |
| Spending / Income tabs and reports | Excluded | Excluded |
| Spending Plan | Excluded by default; each side can be included separately (one, both or neither) | Excluded by default; can be included |
| Rules | Skipped | Skipped |

- Excluded transfers still appear in the budget's bills area, greyed, under an "excluded this month" heading.
- Recurring transfers follow the same defaults; for a recurring linked transfer the outflow side is tied to the "account" field and the inflow side to the "category" field.
- Credit card payments are transfers: the purchase was the expense; treating the payment as an expense double-counts. Interest and fees post as their own expense rows on the card.
- Loan payments: either a transfer to the loan account, or a split into principal and interest categories inside a manual liability account. Only the second gives interest as an expense.
- Checking-to-investment moves can be linked transfers through the investment transaction feature.

---

## 10. Refunds and reimbursements

- **Plain refund**: an inflow categorized with the original expense category. Because category totals are net sums, the refund reduces that category's spending for the period in which the refund lands `(netting stated for shared expenses; generalized to refunds)`.
- **Shared expenses**: someone repays you — categorize the inflow like the original purchase so only your share remains. You repay someone — record only what you paid, in the purchase's category.
- **Refund tracker** (expected refunds), found alongside bills and income:
  - Fields: payee, amount, expected date, receiving account (all required); category, notes, attachments (optional).
  - States: **Expected** (editable, deletable) and **Completed** (locked). An alert fires when the expected date passes without completion.
  - Auto-match: downloads are watched for a matching inflow; criteria unpublished.
  - Manual match: from the downloaded transaction's detail dialog ("match refund") or from the refunds list ("mark as received").
  - On match, the bank transaction's payee and category are overwritten with the tracked refund's values. An "unmerge" action on the transaction reverts those two fields.
  - Limits: manual transactions cannot be matched; one refund maps to one transaction, so partial or multi-part refunds are not supported `(community)`.
- Applying a refund against a specific split line is not possible `(community)`.

---

## 11. Excluding ("ignoring") transactions

- Two independent booleans per transaction and per split line: **exclude from Spending Plan** and **exclude from Reports**.
- Excluding from Reports also removes the row from Watchlists. Neither switch affects account balances or net worth `(inferred; never contradicted)`.
- Set from the row menu, the detail dialog, the entry form, bulk edit, or a rule action.
- An exclusion indicator appears next to the amount and in the Exclusion column.
- Excluded rows remain visible in the register; in the budget's drill-down lists they are greyed, with a per-section "hide excluded transactions" toggle.
- Filterable through the four advanced filter options (3.10).
- Automatic exclusions: transfers and card payments (both surfaces; transfers are described as *always* excluded from reports, while the budget exclusion is a default that can be lifted); everything in investment accounts by default; everything in accounts whose account-level switch is on.
- Precedence between account-level and transaction-level switches is undocumented `(inferred: account-level exclusion wins and row-level switches are moot while it is on; open question)`.
- There is no "ignore everywhere / hide" state: a transaction always counts toward its account balance unless deleted.

---

## 12. Duplicates and merge

- Causes: (a) a manual entry plus the later download that failed to auto-match; (b) an edited pending row that no longer matches its posted version; (c) two genuine downloads of the same item (rare; support case).
- Diagnosis uses the "appears on your statement as" line: present means downloaded.
- **Merge** (web only): select two rows, press merge, confirm. Designed for one manual + one downloaded row. Which values win is undocumented; the refund "unmerge" wording suggests the merged row remembers its manual and bank halves `(inferred)`.
- Otherwise delete one row. For a pending/posted pair, delete the pending one, or delete the posted one and set the pending one to Cleared `(community)`.
- No automatic duplicate scan exists in the register; the reconciliation flow has a "possible duplicates" filter.

---

## 13. Reconciliation

- Baseline tier: no formal reconciliation; the Reviewed tick is the suggested substitute.
- Newer flow (rolling out): upload a statement PDF; the system compares it with the account's transactions and proposes fixes.
  - Summary figures: statement balance, app balance, selected suggestions, remaining difference (target zero).
  - Problem filters: not on statement, possible duplicates, amount mismatch, date outside statement period.
  - An edit mode allows changing date, amount, status, deleting, or adding rows; edits commit only when the reconciliation is applied.
  - A last-resort "add adjustment" forces the difference to zero.
  - On completion, covered rows become Reconciled and are locked (no delete, no amount or date change). Only the most recent reconciliation can be undone, and only from the results screen.
  - The first reconciliation sets the starting point; earlier statements cannot be reconciled afterwards.
- A statement-free variant (enter ending date and balance by hand) is not described.

---

## 14. CSV import and export

### 14.1 Transaction import (web only)

- Entry point: an account's register, "more" menu, import transactions. One account per import. Banking and credit card accounts are the stated targets.
- Sources offered: generic CSV (template), and presets for files exported from two competing apps (imported unmodified; one preset caps at 10,000 rows per file).
- **Template columns, in this order, with these exact headers:**

| # | Header | Required | Format |
|---|---|---|---|
| 1 | `Date` | yes | `M/D/YY` (for example `1/1/22`); four-digit years appear in third-party examples `(community)` |
| 2 | `Payee` | yes | Text |
| 3 | `Amount` | yes | Decimal; outflows need a leading minus; no minus means inflow. No currency symbol or thousands separator `(stated for the balance template; assumed same here)` |
| 4 | `Category` | no | Must match an existing category or subcategory name; otherwise, or when blank, the row is uncategorized. Syntax for addressing a child under a parent is undocumented `(open question)` |
| 5 | `Tags` | no | Comma-separated list inside the cell `(community)`; whether unknown tags are created is undocumented |
| 6 | `Notes` | no | Text |
| 7 | `Check_No` | no | Text |

- Rows missing required values are skipped or reported as errors.
- Rules run on imported rows.
- **Idempotence**: a given set of transactions imports once. Re-importing the same file into the same account adds nothing, even if the earlier rows were deleted. So imported rows get a stable fingerprint (account + row content) that survives deletion `(inferred)`.
- How imported rows are de-duplicated against *downloaded* rows is undocumented `(open question)`.
- Imported rows count as cleared `(inferred)`. In a connected account they do not alter the bank-reported balance; in a manual account they do `(inferred from 2.2)`.
- No undo; remove by filtering and bulk-deleting.
- The app cannot re-import its own export without reshaping columns `(community)`.

### 14.2 Balance-history import

See 2.4: headers `Date`, `Amount`; one account at a time; web only.

### 14.3 Export (web only)

- Format: CSV only. Reports can additionally export as CSV or PDF.
- Scope: whatever the register currently shows — current account or combined view, after search, filters, date range, and checkbox selection.
- Split lines appear as separate rows only if split display is on; by default splits are omitted or collapsed.
- **Columns are not documented.** Evidence from forum posts: camelCase-style headers including `account`, `state`, `postedOn`, `payee`, `usage`, `category`, `tags`, `notes`, `amount`, plus investment columns `action` and `security`; later reports say the export follows the visible register columns, so `Check #` and others appear when shown `(community; exact header row is an open question)`.
- Known gaps reported by users: no stable transaction id, no separate subcategory column, no original statement text, notes missing from report-based exports `(community)`.
- Transfers export as ordinary rows whose category names the other account `(inferred)`.

---

## 15. Conflicts found between sources

| Topic | Source A says | Source B says | Working assumption |
|---|---|---|---|
| Mixed-sign splits | A transaction cannot be split across income and expense | Paycheck guide splits gross income and deductions in one transaction | Allowed in practice; line sign defaults from category type |
| Missing transfer partner | Created automatically | User is prompted to create it | Prompt, then create |
| Transfers in the budget | "Always excluded" (reports) | "Typically excluded", and can be included per side | Reports: always out. Budget: out by default, per-side opt-in |
| Split exclusion | Older text: only whole transactions can be excluded | Newer text: a single split line can be excluded | Per-line exclusion exists |
| Reconciliation | No reconciliation feature | Statement-upload reconciliation with locked rows | Newer flow is rolling out by tier |
| Export of splits/tags/notes | Third-party guide: not exported | Help page: splits exportable when displayed | Third-party guide is outdated |
| Filter UI | Column/operator/value rows from a header menu | Panel with filter types and OR/AND logic | Panel is current |

---

## 16. Design implications for SimplyOpen

### 16.1 Proposed entities and fields

**Account**

| Field | Type | Notes |
|---|---|---|
| id | uuid | |
| name | text | |
| group | enum | banking, investment, property, loan |
| subgroup | enum | cash_checking, credit, savings, other_banking, brokerage, retirement, real_estate, vehicle, ... |
| type | enum | checking, savings, credit_card, cash, mortgage, ... (2.1) |
| mode | enum | manual, connected (connected reserved for future feeds/imports) |
| institution_id | fk, nullable | Groups accounts in settings |
| currency | text | Not in the studied product; needed for a general-purpose app |
| opened_on | date, nullable | |
| closed_at | timestamp, nullable | Closed is a state; make it reversible in SimplyOpen |
| exclude_from_plan | bool | Default true for investment accounts |
| exclude_from_reports | bool | Default true for investment accounts |
| include_pending_in_balance | bool, nullable | Null means follow the global setting |
| sort_order | int | Offer manual ordering (a top community request) |
| credit_limit, interest_rate, statement_balance, minimum_due, due_day | nullable | Credit and loan metadata |
| external_balance, external_balance_at | nullable | Only for fed accounts |

**Transaction**

| Field | Type | Notes |
|---|---|---|
| id | uuid | Stable; expose in exports |
| account_id | fk | |
| date | date | Posting date |
| amount | decimal (minor units) | Signed: negative out, positive in |
| payee | text | Display name |
| bank_payee | text, nullable | Raw imported text, immutable |
| category_id | fk, nullable | Null means uncategorized; ignored when splits exist |
| status | enum | pending, cleared, reconciled |
| source | enum | manual, import, feed, recurring |
| external_id / fingerprint | text, nullable | For idempotent import and delete tombstones |
| matched_manual_id | fk, nullable | Keeps the manual half of a merge so it can be undone |
| transfer_peer_id | fk, nullable | Other side of a linked transfer |
| reviewed | bool | |
| flag | enum, nullable | Five colors |
| notes | text | |
| check_number | text, nullable | |
| exclude_from_plan, exclude_from_reports | bool | |
| recurring_series_id, refund_id | fk, nullable | Owned by other modules |
| created_at, updated_at, deleted_at | timestamps | Soft delete enables tombstones and undo |

**SplitLine**: id, transaction_id, position, category_id (or transfer_account_id), amount (signed),
notes, exclude_from_plan, exclude_from_reports; tags via join table.

**Category**: id, parent_id (max depth 3), name, type (income / expense / system), system_key
(transfer, card_payment, balance_adjustment, investment, null), hidden, tax_related, tax_line,
sort_order.

**Tag**: id, name, system_owner (for goal-owned tags). Join tables: transaction_tags, split_tags.

**Rule**: id, position, enabled, match_field (bank_payee / payee), match_type (contains /
exact / starts_with), keywords[], keyword_mode (all / any), account_id?, amount_op?, amount_min?,
amount_max?, set_payee?, set_category_id?, add_tag_ids[], add_note?, set_exclude_plan?,
set_exclude_reports?, set_reviewed?.

**Attachment**: id, transaction_id, filename, mime, size, storage_key.

**BalanceSnapshot**: account_id, date, amount, origin (import / computed / feed).

**ImportBatch**: id, account_id, filename, row_count, created_at; transactions reference it, which
gives SimplyOpen an "undo import" the studied product lacks.

### 16.2 Business rules to adopt

1. **Signs**: one signed amount per transaction. Entry UI derives the sign from category type, with an explicit in/out toggle so uncategorized entries are unambiguous.
2. **Manual balance** = sum of non-deleted transactions dated today or earlier, with pending included per setting. Opening balance is an ordinary transaction with the balance-adjustment system category. No stored balance to drift, so no "re-sync" action is needed.
3. **Running balance**: feasible for manual accounts because balance is derived; offer it as an optional column in single-account, date-sorted view (the studied product omits it because it anchors on bank balances).
4. **Transfers**: creating a transaction whose category is another account creates the peer row atomically (opposite sign, same date). Edits to amount/date mirror; deleting one side asks whether to delete both or unlink. Provide an explicit unlink action.
5. **Transfer matching on import**: candidate = opposite amount in a different account within ±N days (start with 5), unmatched, not excluded by the user. Present as suggestions to confirm rather than auto-linking silently; let users disable auto-suggest.
6. **Netting**: spending for a category in a period = −(sum of signed amounts of expense-typed lines), so refunds reduce spending. Income mirrors this. Transfers and system categories contribute to neither.
7. **Report inclusion** = not excluded at row/line level AND account not excluded AND not a transfer. **Plan inclusion** = same, except a transfer side can be opted in individually.
8. **Splits**: line amounts must sum exactly to the parent amount; offer "distribute remainder evenly" and "assign remainder to last line". Allow mixed-sign lines (needed for paychecks). Lines may target a transfer account.
9. **Category type inheritance**: children take the parent's type; moving a child across types is rejected. Depth capped at 3.
10. **Category deletion**: require reassignment when in use; deleting a parent cascades to children after the same check. Prefer **hide** (kept on history, removed from pickers) and make it a first-class, documented switch.
11. **Rules**: run on import and on feed rows, in user order. Recommended semantics: evaluate all enabled rules top to bottom; for each field the first rule to set it wins; tags accumulate. Offer a dry-run preview with match count before retroactive application, and never overwrite a field the user edited by hand unless asked. Offer "also apply to manual entries" as an option (requested by users of the studied product).
12. **Idempotent import**: fingerprint = hash(account, date, amount, normalized payee, occurrence index within the file). Keep tombstones so deleted rows do not return, but give the user an explicit "re-import deleted rows" override.
13. **Manual vs imported matching**: when an import row equals an existing manual row (same amount, date within ±3 days), merge and keep user-entered category, tags, notes; store the bank payee. Make merges undoable.
14. **Pending rows**: user edits on a pending row must survive when its posted version arrives (the studied product's main duplicate source). Match on external id first, then amount + date window.
15. **Closed accounts**: keep history, drop from pickers and default lists, allow reopening. Do not synthesize a zeroing transaction; warn if the computed balance is non-zero.
16. **Deletion**: soft delete with a short undo, except reconciled rows, which stay locked.
17. **Search**: implement the field grammar in 3.9 (`field:`, `=`, `!=`, comparisons, `..` ranges, comma lists, `is:` / `not:`, relative dates) and add `tag:` and `account:` explicitly.
18. **Filters**: OR within a type, AND across types; persist the last filter per view and allow named saved filters.
19. **Export**: every visible column plus id, parent id for split lines, bank payee, status, reviewed, flag, both exclusion booleans, transfer peer account. ISO dates. Guarantee that SimplyOpen can re-import its own export.
20. **Import**: accept the 7-column layout in 14.1 for easy migration, but add a column-mapping step, ISO and locale date detection, separate debit/credit columns, and `Parent:Child` category paths with optional auto-create.

### 16.3 Things to deliberately do differently

- Original default category tree, names and icons; keep it short (about 12 groups) and let users start from an empty or minimal set.
- Reversible close; explicit unlink for transfers; saved filters; running balance; undoable imports and merges; stable ids in exports; manual account ordering.
- No dependence on a bank-reported balance: all balances are derived, with optional reconciliation checkpoints (date + expected balance) to catch drift.

### 16.4 Open questions only the live app can answer

1. The exact default category and subcategory list, the default tags, and where the hide-category control lives and what hiding affects.
2. The exact header row, date format and amount format of the transaction export, in both account and combined views, with and without split rows.
3. Whether the import template accepts four-digit years, ISO dates, quoted commas, and how a subcategory is addressed in the `Category` column; whether unknown tags are created.
4. Which fields of a downloaded, cleared transaction are editable (especially amount and date).
5. Split editor enforcement: can a split be saved with a non-zero remainder; are negative or mixed-sign lines accepted today; can a line be a transfer.
6. Transfer behavior: the date window and tolerance for auto-linking; what happens on edit of one side; what the UI offers to unlink; what happens to the peer when one account is deleted or closed.
7. Rule semantics: keyword all-vs-any, available match types, first-match vs cumulative, and whether retroactive application overwrites hand-edited fields.
8. Merge outcome: which row's date, payee, category, notes and tags survive; whether a merge can be undone outside the refund flow.
9. Pending-to-posted transition: do category, notes, tags, splits and the reviewed tick carry over.
10. Bulk edit of tags: append or replace; whether "select all" covers unloaded rows.
11. Account list: exact group order, sub-group headings, subtotal sign conventions for credit and loans, and collapse persistence.
12. How a closed account reaches a zero balance, and how closed accounts appear in net-worth history and reports.
13. Precedence between account-level and transaction-level exclusion switches.
14. Thresholds for the "large amount" review queue and the fuzzy `~` / `ish` search operators (percent or absolute window).
15. Whether future-dated manual transactions affect a manual account's displayed balance before their date.

Note for whoever continues: authoritative answers to items 1, 7 and 11 may also be readable
through an authenticated, read-only data connector for the product if the owner has one configured
(category, tag, rule and account listings). It was not used for this document, which relies on
public sources only.

---

## 17. Sources

Official help center (support.simplifi.quicken.com; older host help.simplifimoney.com):

- https://support.simplifi.quicken.com/en/collections/2721937-managing-your-accounts
- https://support.simplifi.quicken.com/en/collections/2721961-managing-your-transactions
- https://support.simplifi.quicken.com/en/articles/6060379-what-account-types-are-supported-in-quicken-simplifi
- https://support.simplifi.quicken.com/en/articles/4295304-adding-accounts-in-quicken-simplifi
- https://support.simplifi.quicken.com/en/articles/3453445-how-to-edit-your-bank-account-names-and-types
- https://support.simplifi.quicken.com/en/articles/3453929-how-to-delete-accounts-in-quicken-simplifi
- https://support.simplifi.quicken.com/en/articles/5160316-how-to-exclude-accounts-from-reports-and-the-spending-plan
- https://support.simplifi.quicken.com/en/articles/5149428-marking-accounts-as-closed
- https://support.simplifi.quicken.com/en/articles/5321064-switch-a-connected-account-to-manual-mode
- https://support.simplifi.quicken.com/en/articles/4959544-how-to-link-accounts
- https://support.simplifi.quicken.com/en/articles/3569750-how-to-add-and-remove-columns
- https://support.simplifi.quicken.com/en/articles/4705661-does-quicken-simplifi-have-a-running-balance-column
- https://support.simplifi.quicken.com/en/articles/8218379-reconciling-accounts-in-quicken-simplifi
- https://support.simplifi.quicken.com/en/articles/19257838-how-to-reconcile-your-accounts
- https://support.simplifi.quicken.com/en/articles/8392725-how-to-hide-closed-accounts-and-savings-goals-from-the-accounts-list
- https://support.simplifi.quicken.com/en/articles/3469358-asset-tracking-in-quicken-simplifi
- https://support.simplifi.quicken.com/en/articles/4593261-how-to-track-loans-and-liabilities-in-quicken-simplifi
- https://support.simplifi.quicken.com/en/articles/5784052-how-do-i-track-cash-in-quicken-simplifi
- https://support.simplifi.quicken.com/en/articles/14624970-using-credit-card-details
- https://support.simplifi.quicken.com/en/articles/13337631-using-the-net-worth-feature
- https://support.simplifi.quicken.com/en/articles/3357180-getting-to-know-your-dashboard
- https://support.simplifi.quicken.com/en/articles/4202003-how-to-resolve-balance-discrepancies-in-quicken-simplifi
- https://support.simplifi.quicken.com/en/articles/8912157-how-to-import-historical-balances-not-transactions-in-quicken-simplifi
- https://support.simplifi.quicken.com/en/articles/3348103-managing-transactions-in-quicken-simplifi
- https://support.simplifi.quicken.com/en/articles/3359548-how-to-create-an-income-deposit-transaction
- https://support.simplifi.quicken.com/en/articles/4413430-how-to-manually-import-transactions-in-quicken-simplifi
- https://support.simplifi.quicken.com/en/articles/3404263-how-to-export-transactions-from-quicken-simplifi
- https://support.simplifi.quicken.com/en/articles/6354977-searching-and-filtering-transactions-in-quicken-simplifi
- https://support.simplifi.quicken.com/en/articles/5654045-does-quicken-simplifi-download-pending-transactions
- https://support.simplifi.quicken.com/en/articles/4378958-managing-categories-and-subcategories
- https://support.simplifi.quicken.com/en/articles/4712014-managing-categories-and-subcategories-on-the-mobile-app
- https://support.simplifi.quicken.com/en/articles/10175272-managing-business-categories
- https://support.simplifi.quicken.com/en/articles/3348227-how-to-recategorize-a-transaction
- https://support.simplifi.quicken.com/en/articles/4378963-using-tags-to-organize-transactions-in-quicken-simplifi
- https://support.simplifi.quicken.com/en/articles/4792733-how-to-use-transaction-rules-in-the-web-app
- https://support.simplifi.quicken.com/en/articles/5662568-flagging-transactions-in-quicken-simplifi
- https://support.simplifi.quicken.com/en/articles/3569626-how-to-exclude-and-include-transactions-from-reports-and-the-spending-plan
- https://support.simplifi.quicken.com/en/articles/5167615-how-to-exclude-and-include-transactions-from-reports-and-the-spending-plan-on-the-mobile-app
- https://support.simplifi.quicken.com/en/articles/3352152-how-do-transfers-work
- https://support.simplifi.quicken.com/en/articles/6467914-how-do-transfers-work-on-the-mobile-app
- https://support.simplifi.quicken.com/en/articles/5142302-handling-transfers-in-the-spending-plan
- https://support.simplifi.quicken.com/en/articles/5225070-using-the-reviewed-column
- https://support.simplifi.quicken.com/en/articles/16634251-how-to-review-your-transactions-in-quicken-simplifi
- https://support.simplifi.quicken.com/en/articles/17221639-how-to-check-whether-a-transaction-was-downloaded-or-manually-entered-in-quicken-simplifi
- https://support.simplifi.quicken.com/en/articles/8229807-tracking-shared-expenses
- https://support.simplifi.quicken.com/en/articles/5983781-how-to-track-pre-deposit-paycheck-deductions
- https://support.simplifi.quicken.com/en/articles/12832042-using-the-spending-and-income-tabs-in-quicken-simplifi
- https://support.simplifi.quicken.com/en/articles/13893145-why-is-quicken-simplifi-not-showing-all-my-transactions
- https://support.simplifi.quicken.com/en/articles/4606217-using-the-refund-tracker
- https://support.simplifi.quicken.com/en/articles/4901071-how-to-resolve-duplicate-transactions
- https://support.simplifi.quicken.com/en/articles/8241194-how-investment-transactions-are-handled-in-reports-and-the-spending-plan

Newer help site (info.quicken.com/sim):

- https://info.quicken.com/sim/working-with-transactions
- https://info.quicken.com/sim/reviewing-transactions
- https://info.quicken.com/sim/searching-transactions
- https://info.quicken.com/sim/search-syntax-quick-reference
- https://info.quicken.com/sim/filtering-transactions
- https://info.quicken.com/sim/customizing-your-transaction-columns
- https://info.quicken.com/sim/displaying-split-transaction-details
- https://info.quicken.com/sim/splitting-a-transaction-across-categories
- https://info.quicken.com/sim/editing-multiple-transactions
- https://info.quicken.com/sim/keyboard-navigation-in-the-transactions-view
- https://info.quicken.com/sim/attaching-receipts-to-transactions
- https://info.quicken.com/sim/using-categories
- https://info.quicken.com/sim/managing-categories
- https://info.quicken.com/sim/how-to-categorize-credit-card-payments
- https://info.quicken.com/sim/using-transaction-rules
- https://info.quicken.com/sim/using-transaction-rules-to-automate-your-banking
- https://info.quicken.com/sim/creating-good-transaction-rules
- https://info.quicken.com/sim/creating-editing-and-deleting-payee-rules
- https://info.quicken.com/sim/creating-editing-and-deleting-category-rules
- https://info.quicken.com/sim/tracking-a-refund
- https://info.quicken.com/sim/transfer-money-between-accounts

Community and third-party (search-result summaries; most thread bodies require sign-in, so these
are lower confidence and marked `(community)` above):

- https://community.simplifimoney.com/discussion/8431/built-in-categories-list
- https://community.simplifimoney.com/discussion/3640/any-system-categories
- https://community.simplifimoney.com/discussion/12655/how-to-get-default-categories-back-edited
- https://community.simplifimoney.com/discussion/5898/import-export-csv-format-confusing
- https://community.simplifimoney.com/discussion/15662/csv-file-format
- https://community.simplifimoney.com/discussion/5844/more-detailed-csv-exports-original-name-and-description-flags-reviewed-check-number
- https://community.simplifimoney.com/discussion/comment/29840 (split rows in export)
- https://community.simplifimoney.com/discussion/comment/16362 (usage column in export)
- https://community.simplifimoney.com/discussion/comment/21638/ (unique id in export)
- https://community.simplifimoney.com/discussion/comment/43374 (balance adjustment only effective while pending)
- https://community.simplifimoney.com/discussion/10526/new-behavior-with-manually-added-transactions-matching-pending
- https://community.simplifimoney.com/discussion/11613/manual-sorting-of-accounts-list
- https://community.simplifimoney.com/discussion/14740/is-it-possible-to-rearrange-the-order-of-accounts-within-an-institution-edited
- https://community.simplifimoney.com/discussion/7361/ability-to-disable-the-automatic-linking-of-transfers-edited
- https://community.simplifimoney.com/discussion/comment/13315/ (transfers with different dates not linking)
- https://community.simplifimoney.com/discussion/comment/17509 (unlinking mis-linked transfers)
- https://community.simplifimoney.com/discussion/comment/26517 (negative amounts in split rows)
- https://community.simplifimoney.com/discussion/comment/31444 (splits across category types)
- https://community.simplifimoney.com/discussion/comment/48188 (multiple refunds per return)
- https://community.simplifimoney.com/discussion/11767/deleting-a-completed-linked-tracked-refund-deletes-the-transaction
- https://community.simplifimoney.com/discussion/comment/9974/ (payee rules and statement name)
- https://community.simplifimoney.com/discussion/comment/23963/ (rules do not un-apply)
- https://community.simplifimoney.com/discussion/comment/59180/ (rename rules and direction)
- https://community.simplifimoney.com/discussion/15372/ability-to-create-a-transaction-rule-to-not-modify-the-payee-name-sent-by-the-bank-edited
- https://community.simplifimoney.com/discussion/comment/66256 (pending and cleared duplicates)
- https://tiller.com/how-to-export-simplifi-transactions-to-a-spreadsheet/
- https://github.com/pointdexter3/simplifi-csv-formatter
- https://github.com/rijn/simplifiapi
