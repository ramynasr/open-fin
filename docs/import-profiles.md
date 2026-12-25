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
| `accountName` | What the file calls that account, such as `Chequing`. Only shown | none |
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
  header it is what each column holds: a date, money or text. A file without a header that a built-in
  profile knows has the id of that profile instead.
- **OFX:** the bank and what is kept of the account number, or the id of the built-in profile.

The profile of the chosen account comes first, then one without an account. When the owner chose no
account and exactly one profile fits, it is used. Its account is then only a suggestion: see
"Accounts". Without a saved profile a built-in one is used, and without that the columns are detected. The owner is asked about what the
file does not prove. There is one profile for each account and signature.

What was settled for one account of a file counts in every file with the same signature, whichever
profile keeps it. So a file with several accounts only asks about those that had no answer yet.

## Built-in profiles

`src/server/features/imports/bank-profiles.ts` holds what is known about the files of some banks in
Canada, and `banks.ts` finds the one for a file. None is verified yet: nothing here comes from the
banks, and nobody compared it with a file that one of them made.

| Id | For | Known by | Verified |
|---|---|---|---|
| `ca.rbc.csv` | All accounts in one file, with a column for each currency | names or rows | no |
| `ca.td.csv` | Accounts and cards | rows, and the account | no |
| `ca.cibc.csv` | Accounts | rows, and the account | no |
| `ca.cibc.card.csv` | Cards, with a number that has stars in it | rows | no |
| `ca.simplii.csv` | Accounts and cards | names | no |
| `ca.scotia.csv` | Accounts and cards | names, in any order | no |
| `ca.scotia.old-bank.csv`, `ca.scotia.old-card.csv` | The files from before | rows, and the account for cards | no |
| `ca.bmo.bank.csv`, `ca.bmo.card.csv` | Accounts, and cards | names | no |
| `ca.national.csv` | Accounts and cards | names, and the account | no |
| `ca.desjardins.csv` | Several accounts in one file | rows | no |
| `ca.tangerine.csv`, `ca.eq.csv`, `ca.wealthsimple.csv` | Accounts | names | no |
| `ca.amex.csv`, `ca.amex.old.csv` | Cards | names in any order, or rows | no |
| `ca.pcfinancial.csv`, `ca.capitalone.csv` | Cards | names | no |
| `ca.rogers.csv` | Cards, with rows that are not posted yet | names, in any order | no |
| `ca.rbc.ofx` | OFX and QFX: ids that may change, and the payee in the memo | | no |
| `ca.tangerine.ofx` | OFX and QFX: rows that share an id | | no |
| `ca.pcfinancial.ofx` | OFX and QFX: signs that may be the wrong way round | | no |

A CSV file is recognised by the names of its columns, or without names by what its first 20 rows look
like. Some layouts are the same at many banks. Those profiles have `isCommon`, and only count when the
owner's account is at that bank, by the name in its "Institution" field. Until the account is chosen
the file is read like any other, and without names it does not go to an account by itself. An OFX file
is recognised by the name of the bank in it, or by the institution of the account it goes to.

What a file proves goes before what the profile says: the order of its dates, its decimal mark, and
the words for money in and out when no amount has a sign. When another order of dates reads more of the
days than the one in the profile, the file is probably of another bank with the same names. Then the
best guess at the order is used and asked about, and the profile proves nothing.

To add a bank, put its profile in `bank-profiles.ts`, an invented file in `fixtures/imports/ca` and what
the file should become in `bank-profiles.test.ts`. A test fails for a profile without a file.

**A built-in profile proposes, and only a verified one proves.** `isVerified` may only be set after a
check with a file that the bank itself made. The settings of another program, documentation and
memory are no such check: a wrong sign turns someone's money round, and with a verified profile
nobody would be asked. This is how each behaves:

- **Not verified:** the first import for each account in the file asks the owner. When nothing in the
  file proves the signs of that account, that is the question about its signs. Otherwise it is
  `bank unproven`, with the same kind of examples. The answer is saved like any other, so it comes
  once for each account.
- **Verified, and recognised by the names of the columns:** it answers what the file leaves open about
  the signs, the order of dates and the decimal mark, for the kinds of account it lists. When the file
  contradicts it, the owner is still asked.
- **Recognised by what the rows look like:** it never proves anything, also when it is verified. Files
  of two banks can look the same.

As soon as the owner changes how such a file is read, it is their mapping and no longer that of the
profile.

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
| `account` | Only for `sign` and `bank`: what is kept of the number in the file and its currency, the account its rows go to, and the kind of that account. With another one, the question is open again |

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
Spaces and dashes do not count, so a CSV and an OFX file of one account go to the same place. A key
is remembered in `accounts.import_keys` when an import is saved. An account only takes rows in its own
currency, and one number can stand for an account in each currency.

When the owner did not start from an account, only a number that is known decides where rows go:

- **A key that is new here** is another account until the owner says otherwise. The import asks, and
  suggests nothing, although the columns are those of an earlier file.
- **A file without a key** says nothing about whose it is, as many files have the same columns. The
  account of the last one like it is in `suggestedId` of the route, and the owner agrees to it with one
  press. For any other account the file is read afresh, and its signs are asked about again.

The watched folder saves neither by itself.

**The number itself is not kept.** Of a key with more than four digits, only the last four and twelve
bits of a hash are, such as `4242#NCL` (`keys.ts`). That tells the accounts of one owner apart, and is
too little to work the number out from. The text of a file has the whole number, and is kept only
while the import waits.

The same goes for a cell that is not read as an account: in a column that is called an account or a card
or that a built-in profile knows as one, and anywhere for a cell of 13 to 19 digits. It is shown and
kept in the short form. The bank's id of a row stays whole, as it can have that many digits. A column of
accounts gives no ids.

Two numbers in one file with the same short form are refused, because their rows would go to one account.

The owner chooses when there is no account with that key, or more than one. Nothing of a file is
imported before each of its accounts is chosen or left out, also not the rows of those that are known.

A spreadsheet can turn a long number into `4.5E+15`. Two cards can look the same then, so such a file
is refused.
