# Import profiles

A profile says how to read the files of one bank. It is kept in `import_profiles`, with its
`mapping` in the format below and the `answers` described at the end. `importMapping` in
`src/shared/imports.ts` checks that format and is the final word on it: unknown fields and wrong
values are refused.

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
| `balance` | The balance after each row. It is only used when it agrees with every amount. With two of them, the one that is not called available is proposed | none |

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
columns are detected, and the owner is asked about what the file does not prove. There is one profile
for each account and signature.

## What a profile settles

An import teaches something when the owner names the profile, changes the mapping or answers a
question. That is its *lesson*, kept with the import: a name if one was given, the mapping, and the
answers. **A profile is what the imports still in place have taught, in the order they were saved:** the
mapping of the last, the last name that was given, and all their answers. So undoing an import takes
back what it taught and nothing else, in whatever order, and the profile goes with the last of them.

`answers` holds what is settled, so that one bank's files are asked about once. Each has:

| Field | Meaning |
|---|---|
| `about`, `reason` | The question, as in `ImportQuestion` |
| `reading` | The part of the mapping it is about. With another one, the question is open again |
| `account` | Only for the sign: the number and currency in the file, the account its rows go to, and the kind of that account. With another one, the question is open again |

The sign is asked, answered and kept for each account in the file. A profile keeps it when the owner
answered for that account, or when the file proved it for that account. The answer is about a reading
that includes the date and its order, because these say which row is the oldest.

A question can wait for others: the sign for the date, its order, the amount, the decimal mark and the
type words. `waitsFor` names those that are still open, and until they are settled no answer is taken.

These are never kept, so the next file asks again:

- an answer against proof: a sign that a balance contradicts, or an order of dates or a decimal mark
  that the file proves wrong;
- agreeing to leave out rows that cannot be read;
- the sign of an account that the owner was not asked about and the file did not prove.

An OFX file defines its signs, so a mapping that turns them around (`negate`) is always asked about,
once for each account.

## Accounts

A row's account is found by its key: the `accountKey` columns, or the `ACCTID` of an OFX statement.
Spaces and dashes do not count. A key is remembered in `accounts.import_keys` when an import is
saved, so the next file goes to the same accounts. An account only takes rows in its own currency.
