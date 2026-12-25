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
  of a split and not the rest. `Split amount` tells: it is what all
  parts of the split add up to.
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
| `Split amount` | Of the whole split a part belongs to, empty for any other line. Never add these up. Older files do not have this column |

## Several names in one cell

A name that holds the mark between names (`;` for tags, `>` for categories) or a quotation mark is in
quotation marks, with those inside it doubled: `"Food; drink"; Trip` is two tags. So split `Tags` at `;` and
`Category` at `>` only outside quotation marks, and take the spaces off around each name.

## Importing it again

Settings → Import reads this file as what it is, without questions.

- **Into the database it came from:** a transaction that is still there is left as it is now, whatever was
  changed since the export. One that was deleted is offered, and comes back as it was. A row with
  another day, amount or account than the transaction with its ID says so. When the owner adds it, it is
  a new transaction, and nothing that was deleted comes back.
- **Into another one:** each account goes to the only one with the same name and currency. When two in the
  file or here have them, or the currency is missing, the owner chooses.
  Payees, categories and tags that are missing are added. The parts of a split become one split again.
  Importing the file a second time adds nothing.

**The ID says which transaction a row is, and nothing else does:**

- Two transactions that are alike are two, also when each comes in a file of its own. Only a transaction that did
  not come from an export, such as one from a bank file, is matched by its day, amount and text.
- Rows that are the same in every column count once, so two exports with some of the same days can be put
  together. When the rows of one transaction differ, the file is refused and the message names them. That
  includes a split whose parts are from two different times.
- The name of a payee is taken as it is written, also when it only looks like another name of a payee here. A
  payee that was merged or renamed here since does not come back: its transactions get the one there is now.

**Transfers are linked again** when both sides are in the file and both come in with the same import. They
have the same `Transfer ID`, no third line has it, and they are opposite amounts in one currency on two
accounts. Each side keeps the category it has in the file.

What the file does not hold cannot come back, or not for certain:

- Any other link between transfers, such as when one side was here already. The page for transfers suggests
  it again, unless it is between two currencies.
- Which part of a split a filter left out. The split then has only the parts in the file, and a single one
  becomes a plain transaction with both notes. The import says so before it saves; in a file without
  `Split amount` it can only tell that of a single part.
- Whether a tag is of a split or of its parts: the parts get it. In the same way, `no` in `In plan` or
  `In reports` goes to the parts or the transaction, unless its account is excluded here too.
- What kind of category one is. A new one is income when more came in than went out, and an expense otherwise.
- Attached files, recurring items, goals and refunds. The backup has everything.

A file has at most 100,000 lines and 25 MB. A spreadsheet that saves the file can write days another way;
those rows are shown as not readable, and so is a split whose parts have different days. When it also uses
other separators, puts every cell in quotes, or moves or drops columns, the file is refused.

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
