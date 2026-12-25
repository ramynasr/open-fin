# 05. Live observation: transactions, accounts, categories, tags, rules

Scope: how the studied product behaves on its Transactions page, account panel, account settings, category/tag settings, rule settings and the import/export entry points. Observed read-only in the owner's signed-in web session on 2026-12-24 at a 1440x900 viewport, plus a read-only data connector used for structure only (field names, enums, tree shape).

Method and limits:

- Nothing was saved, created, deleted, exported, imported, synced or toggled. Editors and menus were opened and then cancelled. Text was typed only into search boxes and cleared afterwards.
- All personal data is replaced by placeholders ("Account 1", "Payee A", "$X"). Category and tag names are listed only where they are generic.
- The dataset has 7 connected accounts (checking, savings, one credit card, one line of credit), no manual, closed, investment, asset or loan accounts, and no split transactions. Anything that needs those is in "Still unknown".
- "Not observed" means the control was not reachable without mutating data or was absent from this dataset. It does not mean the feature is missing.
- Section numbers like "01 §5.2" refer to `01-accounts-transactions.md`.

Layout: sections 1 to 23 cover one screen or dialog each, section 24 answers the open questions of 01 §16.4, section 25 lists what is still unknown.

---

## 1. Transactions page layout

- Two-pane page: a collapsible account panel on the left, the register area on the right.
- Register area, top to bottom: page title with a help icon; tabs "All", "Spending", "Income"; a scope header card; a collapsible "Reminders" strip of upcoming/past recurring items (horizontally scrolling cards: date, payee, amount, status badge, account); the register card.
- Register card toolbar, left to right: search icon, "Date" button, "Filter" button, a "more" menu (two items, see §16), primary "+ New" button.
- Under the toolbar: a chip row captioned "Quick filters" with "This month", "Uncategorized", "Unreviewed". The same row is reused for result summaries, active-filter chips and the selection bar (§6 to §8).
- Selecting a node in the account panel changes the URL to `/transactions?displayNode=<node>` where the node is a sub-group key (for example `CREDIT`) or a numeric account id. Tabs are addressed by `?tab=spending|income`.

## 2. Account panel (left column)

Header: title "Accounts", a privacy-mode icon button (masks amounts; not clicked), "+ New" (starts the add-account flow, §17), a "more" menu (§2.2), and a button that collapses the panel.

### 2.1 Rows and grouping

Order observed, top to bottom:

1. "All Accounts" with the grand net total.
2. Group "Banking" (expand arrow, subtotal), containing sub-groups in this fixed order: "Cash & Checking", "Credit", "Savings". Each sub-group has its own arrow and subtotal.
3. Empty groups are shown as three separate cards, each with a caption and a "+" button: "Investments", "Assets", "Liabilities". They have no subtotal or arrow while empty.

Rules observed:

- Group order is by family, not by user choice: Banking, then Investments, Assets, Liabilities.
- Accounts inside a sub-group are alphabetical by display name. There is no drag handle, sort option or "customize" entry anywhere (panel menu, settings page, edit panel).
- Account row = status icon (sync state; hover text names the update interval) + name + balance. No account number or institution name in the row.
- Sign conventions: credit accounts show negative balances. The "Credit" subtotal is negative. "Banking" subtotal = cash + savings + credit, netted. "All Accounts" = net of everything and can be negative.
- A line of credit sits in the "Credit" sub-group next to credit cards, under Banking, not under Liabilities.
- Group, sub-group and account rows are all selectable; the arrow only expands or collapses.
- A savings account that funds savings goals gets two indented sub-lines: "Savings Goals" ($G) and "Available Balance" (account balance minus $G, can be negative). The account row itself still shows the full balance.

### 2.2 Panel "more" menu

Two captioned sections of check-style menu items:

| Section | Item | Meaning |
|---|---|---|
| Show/Hide | "Show Savings Goal Breakdown" | Toggles the two sub-lines above |
| Show/Hide | "Show Closed Accounts" | Toggles closed accounts in the list |
| Balance Type | "Current balance" | Bank-reported balance plus pending |
| Balance Type | "Bank balance" | As reported by the bank |

- Balance Type is a single global choice. The chosen name is echoed as a caption under the balance in the single-account header.
- No reorder, sort or hide-open-account entry exists.

## 3. Register header by selection

| Selection | Tabs | Header content |
|---|---|---|
| All Accounts | All, Spending, Income | Scope name, "N accounts", net total, plus "Savings goals $G" and "Available $A" |
| "Credit" sub-group | Summary (default), All, Spending, more behind a scroller | Credit overview, see below |
| Single bank / savings / line-of-credit account | All, Spending, Income | Account header card, then a cash-flow card |
| Single credit card | All, Spending | Header not captured (product error toast) |

Credit sub-group "Summary" tab:

- "Card summary" card with a sort dropdown (current "Card name") and a list/tile view toggle.
- Four stat tiles: "Total balance", "Total credit limit", "Credit remaining", "Total credit used" (percent, bar, rating chip). Totals covered the credit card only, not the line of credit that shares the sub-group.
- One tile per card: name, masked number (last 4), balance, utilisation percent and rating, bar, limit, interest rate (a dash when unknown); then a tile to add a card.
- "Card payments" card: total due for a period (dropdown, current "Next 30 days"), empty state when nothing is due, and a month calendar with "Today" and previous/next.

Single-account header card:

- Left: institution logo, account name, a line with connection label and masked number, a chip "Updated N days ago", a chip with the update interval.
- Right: current balance, a "more" menu, and a caption naming the balance type in use.
- "More" menu items: "Edit account"; a transfers item (disabled with an eligibility hint on a line of credit); caption "Exclude account transactions from:" with check items "Spending Plan" and "Reports".
- No reconcile button, no edit pencil, no balance-adjust button in the header.
- Below it: "Projected Cash Flow" card (range dropdown, current "Next 12 months"; collapsible) with a projected-balance line chart and a strip of upcoming items for that account.
- With a single account selected the register drops the Account column.

Product glitch seen (a lesson, not a feature): the header card rendered and then unmounted when an unrelated background request failed. A header should not depend on secondary requests.

## 4. Register grid

### 4.1 Columns

"Customize Columns" popover (gear at the right end of the header row). One row per column with a show/hide eye; locked columns cannot be hidden. Full list in display order:

| # | Column | Locked | Shown in this dataset |
|---|---|---|---|
| 1 | Date | yes | yes |
| 2 | Account | | yes (dropped in single-account view) |
| 3 | Check # | | no |
| 4 | Flag | | no |
| 5 | Reviewed | | yes |
| 6 | Status | | no |
| 7 | Source | | no |
| 8 | Payee | yes | yes |
| 9 | Statement name | | no |
| 10 | Category | yes | yes |
| 11 | Split | | no |
| 12 | Tags | | no |
| 13 | Notes | | no |
| 14 | Attachments | | no |
| 15 | Exclusion | | yes |
| 16 | Recurring | | no |
| 17 | Amount | yes | yes |

- The shown/hidden state is this user's current setup; whether it equals the factory default is not known.
- Below the list: "Row height" with SM / MD / LG; a "Show split details" switch; "Reset columns to defaults".
- There is no running-balance column.
- Per-column header menu (appears on hover): "Fit to Contents", "Switch to Fixed Width", "Reset Width", "Pin to Right", "Filter". No sort or hide entries there.

### 4.2 Sort and grouping

- Default sort: Date descending. Clicking a header sorts ascending, a second click descending. Only one sort key is active (the arrow leaves the previous column).
- Under the default date sort the list is grouped: a collapsible "Pending" group first, then month groups headed "<Month YYYY>".
- The Pending group holds every row still marked pending, including rows many months old. It is a status bucket, not a recency bucket.
- Under any non-date sort the list is flat: no Pending group, no month headers.
- Paging model (infinite scroll, page size, footer) was not observed. No footer total exists for the unfiltered list.

### 4.3 Amount display

- Outflows are shown unsigned; inflows carry a leading "+".
- The Exclusion column shows up to two small icons (plan exclusion, reports exclusion).
- The Category cell of a transfer shows the other account's name.

## 5. "Date" control

- Popover: preset list on the left, "Start date" / "End date" fields and a two-month calendar on the right, footer "Cancel" / "Apply Dates". "Reset date" appears when a range is active.
- Presets, in groups: Month to date, Quarter to date, Year to date | Last month, Last quarter, Last year | Recent 2, 3, 6, 12 months | Custom.
- No default range: the register opens unfiltered across all dates. The popover pre-fills "Month to date" only as a suggestion.
- Picking a preset changes nothing until "Apply Dates".
- Applied state: URL gains `dateStart=YYYY-MM-DD&dateEnd=YYYY-MM-DD`; a removable chip "Date: <preset name>" appears; the Date button label does not change.
- Calendar weeks start on Sunday.

## 6. "Filter" panel

Large popover with three columns: filter types, values for the chosen type, running summary of everything ticked. Footer "Cancel" / "Apply", and "Clear Filters" once anything is ticked.

| Type | Value picker |
|---|---|
| Categories | Search box + checkbox tree; ticking a parent ticks all its children |
| Payees | Search box + flat alphabetical checkbox list |
| Tags | Search box + flat alphabetical checkbox list; no "untagged" entry |
| Accounts | Search box + flat alphabetical checkbox list; not grouped by type |
| Flags | Checkbox list: Red, Orange, Yellow, Green, Blue, Violet, Brown, Black, None |
| Advanced | "Show only" option pairs, below |

Advanced pairs: "Bills & Subscriptions" / not; "Excluded in reports" / not; "Excluded in spending plan" / not; "Reviewed" / "Not reviewed". Nothing else: no amount range, no status, no type, no notes or attachment conditions (those live in the search grammar instead).

Observed rules:

- The category tree includes the system entries "Balance Adjustment", "Credit Card Payment" and "Transfer". "Transfer" has one child per account ("Transfer: <account>").
- Typing in the category search keeps the hierarchy: a parent stays visible when it or a child matches.
- The summary column lists ticked values per type with per-value and per-type clear controls; child categories are written "Parent: Child".
- No AND/OR wording appears anywhere. No named or saved filters exist.
- After Apply: the Filter button gets a dot badge (not a count); the URL gains `categories=<id>,<id>,...`; one chip per active type appears ("Categories: N selected"); a "Clear all" link appears.
- After a filter has been used and cleared, a "Last used filters" chip appears in the quick-filter row. That is the only filter memory.
- Result summary: while any filter, date range or search is active, the first chip reads "N results · $X" (count and one net total) with a clear button.

## 7. Search

- The toolbar icon expands into an inline field. Search runs as you type; no Enter needed. The query is mirrored in the URL as `q=<text>`.
- No autocomplete or suggestion list while typing.
- A "Shortcuts" button inside the field opens a side drawer cheat-sheet; clicking an entry inserts and runs that query.
- A bare word matches payee text and category names.
- Empty state: a "no transactions found" message with a "Reset Filters" button.

Grammar seen (examples use placeholder values):

| Form | Meaning |
|---|---|
| `word` | Any field contains the word |
| `"two words"` | Exact phrase |
| `payee:x` | Payee contains x |
| `payee:a,b` | Payee contains a OR b |
| `date=this month` (also `this-month`) | Named period |
| `date=-30d` | Relative window |
| `date>=2024-01-01` | Comparison on date |
| `date:2024-01-01..2024-03-31` | Date range |
| `amount>100` | Comparison on amount |
| `amount=50ish` | About 50, documented in the drawer as plus or minus 10 percent |
| `amount:50..200` | Amount range |
| `expense>500` | Comparison restricted to expenses |
| `category="Name"` / `category!="Name"` | Category equals / not equals |
| `is:uncategorized`, `is:pending`, `is:reviewed`, `not:reviewed` | State flags |
| `tags:x`, `is:tags`, `not:tags` | Has tag x / any tag / no tag |
| `account:x` | Works, although the drawer does not list it |

- Terms separated by a space are combined with AND.
- An unknown `key:value` matches nothing; it is not downgraded to a plain word search.
- `category:` with no value returns nothing.

## 8. Selection and bulk actions

- Every row has a checkbox; the header has a select-all checkbox.
- As soon as one row is ticked, the quick-filter row is replaced by a selection bar: chip "N selected · $X" (signed net total, with a clear button), then "Rename payee", "Edit category", "Mark as reviewed", "More", "Export CSV".
- "More" items: "Edit tags", "Edit note", "Follow-up flag", "Exclusion", "Delete" (styled as destructive).
- There is no single multi-field bulk-edit dialog and no "Merge" action in the bar.
- Header checkbox behaviour:
  - nothing ticked, click: selects every transaction matching the current view, including rows not loaded on screen (a four-digit count appeared in an unfiltered register);
  - some ticked (indeterminate), click: clears the selection;
  - all ticked, click: clears the selection.
- No "all N selected" banner is shown; the chip count is the only signal.
- The dialogs behind each bulk action were not opened.

## 9. New-transaction form

Opened by "+ New". A right-side drawer titled "Create transaction"; no expense/income/transfer chooser first.

| # | Field | Control | Default / notes |
|---|---|---|---|
| 1 | Payee | Text input | Empty |
| 2 | Amount | Currency input | 0.00; no visible sign toggle |
| 3 | Date | Text date (MM/DD/YYYY) + calendar button | Today |
| 4 | Status | Dropdown | Options: "Pending", "Cleared" only |
| 5 | Account | Combobox, type to filter | One account preselected; flat alphabetical list, names only |
| 6 | Flag | Icon menu | Colour flags plus "None" |
| 7 | Exclude from spending plan | Icon toggle | Off |
| 8 | Exclude from reports | Icon toggle | Off |
| 9 | Reviewed | Button "Mark as reviewed" | Not reviewed |
| 10 | Category | Combobox (§10) | "Uncategorized" |
| 11 | Tags | Multi-value combobox | Empty; unknown text offers `Create "<text>"` |
| 12 | Split | Button "Split transactions" | Opens §11 |
| 13 | Recurring | Button "Mark as recurring" | Disabled while the form is empty |
| 14 | Note | Multi-line text | Empty |
| 15 | Attachments | "Upload" button | No type or size hint shown |
| 16 | Refund | Link "Track a refund" | Not opened |

- Footer: a single "Create" button, disabled until payee and amount are filled. No Cancel button.
- Closing a touched form asks for confirmation ("Discard Transaction" / "Back To Edit").
- Not in the form: Check # (it exists only as a register column), a "reconciled" status, a currency selector, a separate transfer mode.
- The default Status changed between "Pending" and "Cleared" when the Account field changed, so the default seems to depend on the account. The rule was not established.
- The two exclusion toggles are independent of each other.

## 10. Category picker

Used by the form, the drawer, inline edit, the split editor and the "parent" field in category settings.

- The field itself is the search box. Unfiltered list: "Most Used Categories" (5 leaf names), then "All Categories": top-level entries alphabetically, with a chevron on those that have children. Income, expense and system entries are mixed in one alphabetical list.
- "Balance Adjustment" and "Credit Card Payment" are ordinary entries in that list.
- Typing filters to a flat list; children are written `Parent:Child`. Matching is a case-insensitive substring on parent or leaf name; when a parent matches, all its children are listed. The first row offers `Create "<text>"`; the last row returns to the full list.
- Accounts are reachable as categories: "Transfer" plus one `Transfer:<Account>` row per account.
- After picking a subcategory the field shows the leaf name only.
- No "manage categories" link in the picker.

## 11. Split editor

Opened from "Split transactions"; a second panel inside the same drawer, titled "Split Transaction".

- Summary strip: payee on the left, "SPLITS TOTAL" with the running sum on the right.
- Starts with two lines. Each line: Category (same picker) and Amount. Line 1 inherits the parent's category.
- Per-line "more" menu: "Tags", "Exclusions", "Note". So tags, exclusion and note exist per split line.
- "+ Add Split" adds a line; each line has a remove button.
- Footer: "Delete All Splits", "Cancel", "Continue". "Continue" returns to the parent form; the split is saved with the parent, not on its own.
- With a zero parent amount there was no remainder indicator, no "divide evenly" control and no validation text. Behaviour with a real amount was not observable (no typing allowed, no split rows in the dataset).
- A "Split" register column and a "Show split details" switch exist (§4.1), so split lines can be shown as detail rows in the grid.

## 12. Row menu and inline edit

Row "more" menu on a pending downloaded row:

1. "Edit transaction" (opens the drawer)
2. "Create a rule" (prefilled from this transaction)
3. "Exclude from:" "Spending Plan", "Reports" (check items)
4. "Series": "Mark as one-time bill", "Create new series", "Link to existing series"

No Delete, Split, Merge, Reviewed or Refund item in the row menu. Delete is at the bottom of the drawer.

Inline edit:

- One click on an editable cell puts the whole row into edit mode: Date, Reviewed, Payee and Category become inputs. Escape leaves without change.
- Downloaded cleared row: clicking the Amount cell does not edit inline; it opens the drawer. Account stays plain text.
- Non-downloaded row (manual or series-generated): Amount and Account are inline-editable too.
- Focusing the payee showed no suggestion list and no "apply to all" prompt. What Enter, Tab and blur do was not tested.

## 13. Detail drawer for an existing transaction

Title "Transaction detail". Same controls as the create form, with these differences:

- For a downloaded row, a top line states the account, the raw bank text and the bank date. The raw text is a link. This is where the immutable bank payee is surfaced.
- Account is read-only text. A transaction cannot be moved to another account here.
- Status: a pending downloaded row offers "Pending" and "Cleared". A cleared downloaded row lists both, with "Pending" drawn as unavailable.
- Amount is rendered as an input on downloaded rows as well; whether it accepts typing there was not tested.
- Extra elements: "Delete transaction" at the bottom; footer "Create Rule" and "Update" ("Update" stays disabled until something changes).
- Previous/next arrows appear in the header when the drawer is opened by clicking a cell.
- Closing an untouched drawer asks nothing.
- No history section, no Check # field, no reconcile control.

## 14. Transfers

- A transfer is a transaction whose category is another account. There is no transfer type, no to/from field and no direction wording.
- Choosing `Transfer:<Account>` in the form switches both exclusion toggles on automatically. Choosing an ordinary category afterwards switches them back off.
- Register: Category cell shows the other account; Exclusion shows both icons.
- Drawer: under Category, a "Transfer" line with a "Go to other side" link that jumps to the counterpart row.
- Row menu differs: "Edit transaction"; "Link to transaction" (match with recent activity); the two exclusions (checked); "View Series". No "Create a rule".
- No explicit "unlink" control was found. The apparent way to undo a transfer is to change its category away from the account.
- The settings menu has a separate "Transfer activity" page; it concerns real money movement between institutions, not transaction linking, and was not opened.
- Only non-downloaded, series-linked transfer rows were inspected.

## 15. Spending and Income tabs

- Same scope header; no Reminders strip.
- Chart card: group-by dropdown (current "By category"), period dropdown (current "Recent 12 months"), "Filters" dropdown, a total with its date range, a measure dropdown (current "Total"). Spending has a donut/bar view toggle; Income has the donut only.
- Legend: the 8 largest categories plus "Everything else".
- "Transaction Activity" card: its own search field (with the same shortcuts drawer) and a download icon. No Date/Filter/New buttons, no quick-filter chips, no Pending group, no Reviewed column; a Split indicator column is present.
- Dropdown contents and drill-down were not opened.

## 16. Import and export entry points

- Register toolbar "more" menu: exactly "Import transactions" and "Export to CSV".
- Other export triggers: "Export CSV" in the selection bar (exports the ticked rows) and the download icon on the Spending/Income activity lists.
- None of the export controls was clicked, so no options dialog and no file format were seen.
- "Import transactions" opens a modal "Import Data" with two tabs: "Import Transactions" and "Import Historical Balance".
- First screen of the transactions tab offers four sources: a CSV from one named competitor app; step-by-step guides for two other named sources; and a generic CSV "from any source", with a template.
- The first screen has no account selector, no file drop zone and no column mapping. Those come later and were not opened.

## 17. Add-account flow

Step 1, dialog "Add account": institution search, a grid of popular institutions, and two cards: "Track assets" and "Add manual account".

Step 2, manual account: one "Account Type" dropdown (two-level: family, then type) and a "Continue" button, disabled until a type is chosen.

| Family | Types, in the order shown |
|---|---|
| Banking | Checking, Savings, Cash, Cash Management, Digital Cash, Money Market, CD, Other Banking |
| Credit | Credit Card, Line of Credit, Other Credit |
| Investments | Brokerage, 401K, IRA, Keogh, Roth IRA, Roth 401K, SEP IRA, Simple IRA, 529 Plan, Custodial (UGMA/UTMA), 403B, Other Investment |
| Asset | Real Estate, Vehicle, Other Asset |
| Liability | Vehicle Loan, Mortgage, Student Loan, Consumer Loan, Home Equity Loan, Construction Loan, Military Loan, Other Loan, Other Liability |

Fields appear in the same dialog once a type is picked:

| Type tried | Fields | Defaults |
|---|---|---|
| Checking, Credit Card, Mortgage | "Account Name"; "Opening Balance"; "Date" | Empty; 0.00; today |
| Vehicle | "Account Name"; "Value" | Empty; 0.00; no date |
| Brokerage | "Account Name" only | Empty |

- No required markers, no sign hint for debts, no currency, institution, account number, credit limit, interest rate, due day, loan term or notes at creation.
- Switching type re-renders the fields at once.
- What follows "Continue" was not observed (it may create the account).

## 18. Settings: Accounts

Settings menu entries: General, an AI entry, Accounts, Categories & tags, Notifications, All recurring, Rules, Spaces & sharing, Transfer activity. Only Accounts, Categories & tags and Rules were opened.

Accounts page (`/settings/accounts`):

- One card per institution login, listing its accounts alphabetically (name, then type label and masked number). No balances, toggles, search, reorder or "show closed" control on the page.
- Page buttons: "Set Up Transfers", "+ Account".

| Level | Menu items, in order |
|---|---|
| Institution login | "Add a new account", "Edit institution", "Set up account transfers", "Reset connection", "Manage updates", "Mark as closed", "Delete institution" |
| Account | "Edit account", "Set up account transfers", exclude from "Spending Plan" / "Reports" (check items), "Make manual", "Mark as closed", "Delete account" |

- Exclusion switches, close, delete and convert-to-manual live only in these menus, not in the edit panel.
- "Mark as closed" and delete exist at both levels. There is no "hide" for an open account.
- Confirmation dialogs for the destructive items were not opened.

## 19. Edit-account panel

Side panel "Edit account"; footer "Cancel" / "Update" ("Update" disabled until a change).

| Field | Applies to | Notes |
|---|---|---|
| Identity block | Connected | Institution, connection label, masked number; read-only |
| "Name" | All | Free text; a helper line keeps the bank-reported name visible |
| "Type" | All | Same two-level picker; offers Banking, Credit, Investments, Liability (not Asset) |
| "Interest rate" | Credit card | Optional |
| "Credit limit" | Credit card | Feeds utilisation figures |
| "Balance Resolution" | Connected | Under "Advanced Options"; two choices, below |

- Balance Resolution choices: "Does not include them in balance" (default) and "Includes them in balance". It states whether the bank's reported balance already contains pending items, so the app can avoid counting them twice.
- The type picker is not limited to the current family: a checking account can be re-typed as credit, investment or liability.
- Not on the panel: opening balance, currency, notes, exclusions, close, delete, due day, statement balance, minimum payment.
- A manual account's edit panel was not observable.

## 20. Settings: Categories & tags

### 20.1 Tags

- A flat set of chips in alphabetical order. No colours, no hierarchy, no usage counts.
- Clicking a chip turns it into an inline text field (rename in place). A goal-owned tag is shown but is not editable.
- "+ Tags" inserts an empty inline chip with a confirm icon; Escape discards it. No dialog.
- Default tags (present with the original id prefix): Vacation, Reimbursable, Tax Related.
- Delete control for a tag was not located (probably inside the chip's edit state).

### 20.2 Category list

- Tree grid with columns Name, Type (Expense / Income), "Tax Form & Line Item". Parents have expand arrows; three levels are rendered; rows are alphabetical at each level.
- Search icon expands to a filter box; it keeps parents of matching rows.
- Row "more" menu (on hover): "Edit" and "Delete" only. There is no "Hide" item.
- System categories are not listed here. Searching for the transfer and card-payment names returned nothing. They exist only in pickers and the filter tree.

### 20.3 Create / edit category dialog

| Field | Control | Notes |
|---|---|---|
| "Name" | Text | |
| "Subcategory Of" | Category picker | Default "None"; lists user categories only, no system entries |
| "Type" | Income / Expense toggle | Locked for a subcategory (follows the parent) |
| "Tax Related" | Switch in a "Tax info" card | Presumably reveals the tax form mapping when on (not switched) |

Footer: "Cancel" and "Create" (new) or "Update" (existing). No icon, colour, hide or "exclude from budget" field.

### 20.4 Category tree (structure only)

The reference ships a default tree of 17 top-level groups with up to three levels and a single
income group; sub-categories number in the low hundreds. The list itself is deliberately not
recorded here: Open Fin designs its own, shorter default tree with its own names and icons
(about 12 groups, see roadmap F02). Structural facts that matter for design: kind is set on the
top-level group and inherited; system categories (uncategorised, balance adjustment, card
payment, transfer) are not listed in settings and appear only in pickers and filters.

## 21. Settings: Rules list

- Page title "Rules", "+ Rule" button, a count, and a search box.
- Two-column list: "if a transaction matches this" and "then make these changes". Conditions read like "statement name contains [word] [word]" (each keyword a chip) and "Account is <Account>"; actions like "Rename as X" and "Update Category to Parent: Child".
- Row "more" menu: "Edit" and "Delete" only.
- No enable/disable switch, no duplicate, no drag handle or priority number, no "run now".
- The list looks ordered newest first.

## 22. Rule editor

Full-page overlay titled "Create Rule" or "Update Rule". Two columns of cards; each card has an enable checkbox.

Conditions (IF):

| Card | Options |
|---|---|
| Payee | Match against the bank statement name (recommended) or the display name. Operator "Contains" or "Is exactly". Keywords entered as chips; a comma or a space starts a new keyword. A "+" adds another OR row. |
| Account | Account dropdown, with "+ OR" to add further accounts |
| Amount | Direction "Expense" or "Income"; operator "Equals", "Between", "Greater than", "Less than"; amount input |

Actions (THEN):

| Card | Options |
|---|---|
| Rename Payee | Text |
| Update Category | Category picker |
| Add Tags | Tag picker |
| Add Note | Text |
| Exclude from | Checkboxes "Spending Plan" and "Reports" (the latter also covers watchlists and the bills summary) |
| Mark as Reviewed | "Reviewed" or "Not reviewed" |

Semantics stated or shown in the editor:

- Within one keyword row, all keywords must be present, in the order they are expected to appear.
- Alternative keyword sets are separate OR rows. Multiple accounts are OR.
- Different condition cards combine with AND.
- There is no "starts with", no regular expression, no category or date condition in the editor.
- Footer: "Delete Rule" (edit mode), "Cancel", "Continue to review". Cancelling a changed rule asks for confirmation.

Review step ("Continue to review"):

- Shows a summary of conditions and actions.
- Checkbox "Apply rule to existing transactions", ticked by default.
- A table of sample matching transactions (account, date, payee, category, amount) looking back about 13 months, with a note that more may match than are shown. No total match count.
- Footer states the rule will apply to existing and future transactions, then "Cancel" and the commit button. The commit button was not pressed.

Entry points: "+ Rule" on the Rules page; "Create a rule" in a row menu; "Create Rule" in the drawer footer. Transfers offer neither.

## 23. Data shapes from the read-only connector

Used only for structure.

**Category**: `id`, `name`, `qualifiedName` ("Parent:Child[:Grandchild]"), `parentId` ("0" for top level), `categoryType` (EXPENSE | INCOME), `usageType` (PERSONAL), `isNotUserAssignable`, `isExcludedFromCategoryList`, and an optional tax mapping (form id, form name, line id, line name). System categories are not returned by the listing. Depth 3 confirmed.

**Tag**: `id`, `name`.

**Rule**:

- `conditions.payee`: `payeeType` (STATEMENT or display name) and `criteria[]`, each `{operator: CONTAINS | exact, value: "word word"}`. One criterion per OR row; keywords of a row are stored as one space-separated string.
- `conditions.account`: null, or `{type: SPECIFIC, ids: [...]}`.
- `conditions.amount`, `conditions.categories`, `conditions.usageType`: present in the model. The category condition has no control in the web editor.
- `actions`: `payee`, `category` (`{type: CATEGORY | BALANCE_ADJUSTMENT | UNCATEGORIZED, id, name}`), `tags`, `memo`, `isReviewed`, `excludeFromSpendingPlan`, `excludeFromReports` (tri-state: null means leave alone), plus business-edition fields.
- `previousRuleId` / `nextRuleId` exist and are null on every rule: an ordering mechanism is modelled but not in use.
- `modifiedAt` per rule.

---

## 24. Answers to open questions

Numbering follows 01 §16.4.

**Q1. Default categories and tags; where hiding lives; what hiding affects.**

- Answer: the default tree is in §20.4 (17 top-level groups, depth up to 3, one income group). Default tags are Vacation, Reimbursable, Tax Related. The web app has no hide control for categories: the row menu is Edit and Delete only, and the edit dialog has no hide field. The data model does carry a hidden flag (`isExcludedFromCategoryList`).
- Also: system categories are not in the settings list at all, which contradicts the assumption in 01 §5.2 that they are listed there as locked rows.
- How observed: category settings page, row menu, create and edit dialogs; connector listing with hidden entries included.
- Design effect: SimplyOpen's hide switch is an addition, not a parity item. Keep system categories out of the editable tree and expose them only in pickers and filters.

**Q2. Export header, date and amount format.**

- Answer: not observed. Three export triggers exist (toolbar menu, selection bar, activity-list download icon). No options dialog was seen before the click, which suggests an immediate download of the current view or selection.
- How observed: menus only; export was never clicked.

**Q3. Import template rules.**

- Answer: not observed beyond the first screen (four sources; a second tab for historical balances). Subcategory addressing is probably `Parent:Child`, since that is the path form used in the picker, the connector and the rule list; this is an inference.
- How observed: import modal first screen.
- Design effect: plan a separate "import balance history" path alongside transaction import.

**Q4. Editable fields on a downloaded, cleared transaction.**

- Answer: editable inline: date, reviewed, payee, category. Not editable inline: amount (a click opens the drawer) and account. In the drawer the account is read-only text; the "Pending" status option is drawn as unavailable (not clicked, so not confirmed); payee, date, category, tags, flag, exclusions, note, attachments, split and recurring are available. Whether the drawer's amount field accepts input on a downloaded row was not tested.
- On non-downloaded rows, amount and account are editable inline.
- How observed: single clicks on cells of both row kinds; drawer on pending and cleared rows.
- Design effect: date is user-editable even on bank rows; keep the raw bank text and bank date separately and show them in the drawer.

**Q5. Split editor enforcement.**

- Answer: mostly not observed. Confirmed: a running "splits total"; per-line category, amount, tags, exclusions and note; add/remove line; "delete all splits"; the split is committed with the parent form. Not seen: remainder indicator, even-split helper, validation, mixed-sign handling. A split line uses the same category picker, which contains transfer entries, so a transfer line is at least selectable.
- How observed: split panel on an empty new transaction, cancelled.

**Q6. Transfer behaviour.**

- Answer: a transfer is a category choice. Choosing an account auto-sets both exclusions. The linked pair is navigable ("Go to other side"). Manual linking is offered from the row menu ("Link to transaction"). No unlink control exists; re-categorising is the way out. Auto-link window, edit mirroring and peer handling on account delete or close: not observed.
- How observed: category picker in the new form; transfer row menu and drawer.
- Design effect: keeps 01 §16.2 rule 4 (peer creation, explicit unlink) as a deliberate improvement. Model the exclusion as a default applied on categorisation, not a hard rule, because the toggles stay visible per side.

**Q7. Rule semantics.**

- Answer: keywords in one row are AND, in order; extra rows are OR; accounts are OR; cards are AND. Payee operators are "Contains" and "Is exactly" only. Amount: direction (expense or income) with equals, between, greater than, less than. Actions: rename, category, add tags, add note, two exclusions, reviewed or not reviewed. No ordering, priority, enable switch or duplicate in the UI; ordering fields exist in the data but are unused. Retroactive application is a checkbox on a review step, ticked by default, with a sample-match preview.
- Not observed: what happens when two rules match the same transaction, and whether retroactive application overwrites hand-edited fields.
- How observed: rule list, editor in create and edit mode, review step (cancelled), connector rule listing.
- Design effect: change the proposed Rule entity. Replace `keywords[]` + `keyword_mode` with a list of OR groups, each an ordered AND list; replace single `account_id` with `account_ids[]`; add `amount_direction`; drop `starts_with` from the parity set (keep it as an extra if wanted); make `set_reviewed` tri-state. `position` and `enabled` are SimplyOpen additions.

**Q8. Merge outcome and undo.**

- Answer: not observed. No "Merge" action exists in the selection bar or row menu. The closest control is "Link to transaction" on transfer rows.
- How observed: selection bar, "More" menu, row menus.

**Q9. Pending to posted carry-over.**

- Answer: not observed (needs time and a sync). Related fact: the Pending group keeps very old pending rows, so pending rows are not purged automatically when no posted version arrives.
- How observed: register grouping.
- Design effect: provide a way to clear or convert stale pending rows.

**Q10. Bulk tag edit; select-all scope.**

- Answer: select-all covers every transaction matching the current view, including unloaded rows, with no confirmation banner. Bulk editing is one action per field (payee, category, reviewed, tags, note, flag, exclusion, delete, export). Append versus replace for tags: not observed.
- How observed: header checkbox with nothing ticked; selection chip count.
- Design effect: bulk actions must run server-side over a query, not over loaded ids. Add a visible "all N matching rows selected" notice, since the studied product gives none before a destructive bulk action.

**Q11. Account list order, headings, signs, collapse persistence.**

- Answer: families in fixed order Banking, Investments, Assets, Liabilities. Banking sub-groups in fixed order Cash & Checking, Credit, Savings. Alphabetical inside a sub-group. Credit balances and the Credit subtotal are negative; every subtotal and the grand total are net. Empty families are shown as add-prompts. Collapse persistence: not tested (clicking arrows was avoided). Loan sign convention: not observed (no loans).
- How observed: account panel.
- Design effect: the proposed `group` enum should be five families (banking, credit, investment, asset, liability) for typing, while the list presents credit inside banking. `sort_order` remains a SimplyOpen addition.

**Q12. Closed accounts.**

- Answer: not observed (none exist). Known: "Mark as closed" exists per account and per institution login; a panel toggle shows or hides closed accounts.

**Q13. Account-level versus transaction-level exclusion.**

- Answer: precedence not observed. Known: the two account-level switches are check items in the account menus (not in the edit panel); the same two switches exist per transaction and per split line; a rule can set either. The register's Exclusion column reflects the transaction's own flags.

**Q14. Thresholds for "large amount" and fuzzy search.**

- Answer: `amount=50ish` is plus or minus 10 percent, per the in-app cheat-sheet. A `~` operator is not listed. No "large amount" review queue was seen on the register; the quick filters are "This month", "Uncategorized", "Unreviewed" only.
- How observed: shortcuts drawer; quick-filter row.

**Q15. Future-dated manual transactions and balance.**

- Answer: not observed (no manual account). Related: the global "Balance Type" switch and the per-account "Balance Resolution" setting only concern pending rows of connected accounts.

Conflicts table in 01 §15, updated:

| Topic | Live finding |
|---|---|
| Filter UI | The panel with six filter types is current. A per-column "Filter" item also exists in header menus. No AND/OR wording is shown. |
| Split exclusion | Per-line "Exclusions" exists in the split line menu. |
| Reconciliation | No reconcile control and no "reconciled" status on the web screens visited. |
| Transfers in the budget | Both exclusions are switched on by default when the category is an account, and stay individually switchable in the UI. |
| Flag colours | Eight flag values plus none (the earlier assumption was five). |
| Export of splits | A "Show split details" switch exists for the grid; export content still unverified. |

## 25. Still unknown

Not observable without mutating data:

- Export file: header row, date and amount format, split rows, combined versus single-account.
- Import after the first screen: account selection, template columns, date formats, quoted commas, subcategory addressing, tag creation; the historical-balance import.
- Whether a downloaded row's amount can be changed in the drawer.
- How the amount sign is chosen in the new-transaction form (no visible toggle).
- Bulk dialogs: rename payee, edit category, edit tags (append or replace), note, flag, exclusion, delete confirmation.
- Rule conflicts: which rule wins when several match; whether retroactive apply overwrites hand-edited fields; whether rules run on manual entries.
- What "Continue" does at the end of the add-manual-account form, and any later steps.
- Confirmation text and consequences of "Make manual", "Mark as closed", "Delete account", "Delete institution".
- Deleting a category that is in use (reassignment prompt, child handling); deleting a tag.
- Attachment upload: accepted types, size limit, count limit.
- "Track a refund", "Mark as recurring", "Link to transaction" flows.

Not present in this dataset:

- Split transactions: register display, remainder and sign validation, transfer lines.
- Manual accounts: edit panel, balance derivation, future-dated rows.
- Closed accounts: appearance, balance, effect on history.
- Investment, asset and loan accounts: panel rows, subtotal signs, headers.
- Downloaded cleared transfers and the auto-link window.
- The single credit-card register header (product error during the session).

Needs time or a sync:

- Pending to posted carry-over of user edits.
- Merge of a manual row with a downloaded row, and undo.

Skipped for budget:

- Factory-default column visibility; paging model of the register; third click on a sorted header; secondary sort.
- Dropdown contents on the Spending and Income tabs.
- Expanding a parent in the category picker; the full top-level picker list including any investment system category.
- Collapse persistence of account groups.
- Tooltips for balance resolution, interest rate and the balance caption.
