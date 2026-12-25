# Import profiles

A profile says how to read the files of one bank. It is kept in `import_profiles`, with its
`mapping` in the format below and the `answers` described at the end. `importMapping` in `src/shared/imports.ts` checks that format and is
the final word on it: unknown fields and wrong values are refused.

## Example

A file with an account number, day-first dates and two amount columns:

```json
{
  "format": "csv",
  "delimiter": ",",
  "skipRows": 2,
  "hasHeader": true,
  "date": 1,
  "dateOrder": "DMY",
  "decimal": ".",
  "amount": { "kind": "debitCredit", "debit": 3, "credit": 4 },
  "payee": [2],
  "accountKey": [0],
  "balance": 5
}
```

## CSV fields

Columns are counted from 0. A field with a default can be left out.

| Field | Meaning | Default |
|---|---|---|
| `delimiter` | `,` `;` `\|` or a tab | |
| `skipRows` | Lines before the header, or before the first row when there is no header | 0 |
| `hasHeader` | Whether a line with names comes before the rows | |
| `date` | The posted day. A line without a digit here, such as a total, is left out | |
| `dateOrder` | `YMD`, `DMY` or `MDY`. Names of months are understood in any order | |
| `decimal` | `.` or `,` | |
| `amount` | See below | |
| `payee` | Columns that can name the payee. The first that is not empty does | none |
| `memo` | Columns with more of the bank's text | none |
| `accountKey` | Columns that say which account a row belongs to, joined with a space | none |
| `currency` | A code such as `CAD` | none |
| `category`, `tags`, `notes` | A category can be a path, `Food > Groceries`. Tags are split at `,` and `;` | none |
| `externalId` | The bank's id for the row | none |
| `checkNumber` | | none |
| `status` | Rows with a word such as "pending", "hold" or "en attente" are pending | none |
| `balance` | The balance after each row. It is only used when it agrees with every amount | none |

`amount` has one of four kinds:

| `kind` | Other fields | For files with |
|---|---|---|
| `signed` | `column` | One column, negative for money out |
| `debitCredit` | `debit`, `credit` | A column for each. Signs in them do not matter |
| `typed` | `column`, `type`, `out`, `in` | A size, and a column that says which way it went. `out` and `in` list the words for each way, up to 50. A row with any other word cannot be read |
| `perCurrency` | `columns`, such as `{ "CAD": 6, "USD": 7 }` | A signed column for each currency |

## Flags, for CSV and OFX

An OFX or QFX file describes itself, so its mapping is only `{ "format": "ofx" }` and these. All are
off by default.

| Flag | Turn it on when |
|---|---|
| `negate` | Money out is positive |
| `idsUnstable` | The bank gives new ids at each download, or gives one twice. Ids are then neither compared nor stored |
| `memoAsPayee` | The useful name is in the memo |

## Which profile a file gets

`header_hash` holds the signature of a file. Files with the same signature are read the same way.

- **CSV:** the delimiter and the names of the columns, without capitals, accents and marks. Without a
  header it is what each column holds: a date, money or text.
- **OFX:** the bank and the account number.

The profile of the chosen account comes first, then one without an account. When the owner chose no
account and exactly one profile fits, it is used and brings its account along. Without a profile the
columns are detected, and the owner is asked about what the file does not prove. Saving a profile
for the same account and signature again replaces it.

## What a profile settles

A profile is saved with an import when the owner names it, changes the mapping or answers a question.
Undoing that import takes it back. `answers` holds what is settled, so that one bank's files are
asked about once. Each has:

| Field | Meaning |
|---|---|
| `about`, `reason` | The question, as in `ImportQuestion` |
| `reading` | The part of the mapping it is about. With another one, the question is open again |
| `accounts` | The accounts and their kinds. An answer about the sign counts for these only |

The order of dates, the decimal mark and the sign are settled by every profile, also when no question
came up because the file proved them. These are asked about again:

- a type word that is new, and any other question with a reason that was not answered before;
- the sign, for another account, when the kind of the account changes, or when a balance proves the
  opposite;
- dates or decimals, when a file proves another order or mark.

## Accounts

A row's account is found by its key: the `accountKey` columns, or the `ACCTID` of an OFX statement.
Spaces and dashes do not count. A key is remembered in `accounts.import_keys` when an import is
saved, so the next file goes to the same accounts. An account only takes rows in its own currency.
