# The transaction export

`GET /api/transactions/export` takes the filter of the register as its query and gives a CSV file with
exactly the lines that filter finds. The columns are in `exportColumns` of
`src/server/features/transactions/export.ts`. Other tools may read this file by the names of its columns, so
keep those names and their meaning, and add new columns at the end.

`POST` to the same address exports the selected rows. It takes `{ "target": … }` as the bulk actions do: ids,
or a filter with exceptions. The id of a split gives all its parts, and the id of a part gives that part alone.

## Rows

- One row for each line. A transaction that is split has a row for each part and none for itself, so the
  amounts add up. A filter that finds only some parts exports only those, so a filtered file can hold a part
  of a split and not the rest. Nothing in the file says that parts are missing.
- When a transaction is split later, its old `ID` is on no row any more. It is the `Split ID` of its parts.
- Oldest first. The parts of a split follow each other.
- What is deleted is left out. What is excluded from reports or the plan is there, and its columns say so.

## Columns

| Column | Content |
|---|---|
| `Date` | `YYYY-MM-DD` |
| `Payee` | Empty without one |
| `Category` | With the ones above it: `Food and drink > Groceries`. See "Several names" |
| `Amount` | In the unit of the currency, as `-1234.50`: a dot, two decimals, no separators. Negative is money out |
| `Currency` | `CAD` or `USD`. Never add amounts of different currencies |
| `Account` | Its name |
| `Tags` | Joined with `; `, also those of the whole split. See "Several names" |
| `Notes` | Of the line itself |
| `Split notes` | Of the whole split |
| `Status` | `pending` or `cleared` |
| `Reviewed` | `yes` or `no` |
| `In plan`, `In reports` | `yes` or `no`: whether the line counts there. It is `no` as well when the split or the whole account is excluded, so it does not say that the line itself is |
| `Flag` | A colour, or empty |
| `Bank text` | The bank's own description |
| `Check number` | |
| `ID` | Of the line. It never changes, and no other line gets it |
| `Split ID` | Of the split a part belongs to, empty for any other line |
| `Account ID` | |
| `Transfer ID` | The same on both sides of a linked transfer, and empty for any other line. The other side is not in the file when the filter does not find it |

## Several names in one cell

A name that holds the mark between names (`;` for tags, `>` for categories) or a quotation mark is in
quotation marks, with those inside it doubled: `"Food; drink"; Trip` is two tags. So split `Tags` at `;` and
`Category` at `>` only outside quotation marks, and take the spaces off around each name.

## Format

- UTF-8 with a byte-order mark, because Excel would otherwise misread accents. Commas between cells, CRLF
  after each row, and quotation marks around a cell where it needs them, as in RFC 4180.
- A spreadsheet could run text that starts with `=`, `+`, `-`, `@`, a tab or a line break as a formula. So
  such text gets one apostrophe in front, and so does text that has any number of apostrophes before one of
  those. In a regular expression: a cell that matches `^'*[=+\-@\t\r\n]` is written with one `'` more.
- To read a cell back, take one apostrophe off when it starts with one and matches that same expression, and
  leave any other cell as it is. That always gives the original: `readCsvText` in `src/shared/csv.ts` does it.
  Do this first, before splitting `Tags` or `Category` into names, because the rule is about the whole cell.

  | Original | In the file |
  |---|---|
  | `-Fees` | `'-Fees` |
  | `'-Fees` | `''-Fees` |
  | `'tis tea` | `'tis tea` |

- Amounts never get an apostrophe: they are written by the app and not taken from anywhere.
