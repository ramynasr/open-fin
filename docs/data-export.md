# The full export and the backup

Settings → Data offers three files. Use the backup to keep your records safe, and the exports to read them or
take them elsewhere.

| File | Holds | Can be restored |
|---|---|---|
| `open-fin-backup-<date>.tar.gz` | Everything, attached files too | Yes |
| `open-fin-export-<date>.json` | Every record as text, without the keys to your bank connections | No |
| `transactions-<date>.csv` | Every transaction, for a spreadsheet; see `docs/transaction-export.md` | No, but it can be imported |

Hiding amounts (Settings → Preferences) changes what is on the screen. The files always have the amounts.

## The backup

A gzipped tar file, with these files in this order. `tar xzf` opens it.

- `manifest.json`: `{ "format": "open-fin-backup", "version": 1, "createdAt": "<UTC time>" }`
- `openfin.db`: the SQLite database
- `attachments/<sha256>`: each file attached to a transaction, named after the SHA-256 of its contents

`version` is 2 when there are attached files, and 1 without them, so that an older version of the app can
restore those. In the table `attachments`, `storage_key` begins with the name of the file, and
`file_name` is the name it had. Two attachments with the same contents share one file. A file that was missing on
the server is missing in the backup too, and the restore says how many are.

**The text of a file whose import still waits for you is in neither the backup nor the JSON file**, because it has
whole account and card numbers. After a restore the import says "Upload it again". A file that is still in the
watched folder is read again by itself, and then waits for you. What a sync brought and waits is in both.

A reader refuses a `version` above the ones it knows, and any file it does not know. The backup is not
encrypted. **The secret of each bank connection is in it as plain text**, and whoever has that can read
those accounts too. Keep the file where only you can read it. Your browser decides who may
read what it saves, so on a machine that others use, run this on it:

```sh
chmod 600 open-fin-backup-*.tar.gz
```

On the server, every copy of the database that a backup or a restore makes can be read only by the user that
runs Open Fin (file mode 600, in folders with mode 700). That goes for the records that a restore replaced as
well, which are kept beside the database until you delete them.

## The JSON file

```json
{
  "format": "open-fin-export",
  "version": 1,
  "exportedAt": "2026-03-10T14:00:00.000Z",
  "tables": { "accounts": [{ "id": "0190…", "name": "Everyday", "currency": "CAD" }] }
}
```

`version` goes up when a table or field is taken away or changes its meaning, and not when one is added.
Every table is there, also when it is empty. The fields of a table are those in `src/db/schema/`:

- Amounts are whole cents. Negative is money out.
- Dates are `YYYY-MM-DD`, months `YYYY-MM`, times ISO 8601 in UTC.
- `null` is a value that is not there.
- Fields that end in `Id` hold the `id` of a record in another table.
- Transactions with a `deletedAt` are in the bin. Those with a `parentId` are the parts of a split.

| Table | Holds |
|---|---|
| `accounts` | Accounts |
| `accountBalanceAnchors` | Balances known for a day. All others are worked out from them |
| `attachments` | Files attached to transactions. Their contents are only in the backup |
| `categories` | The category tree |
| `expectedRefunds` | Refunds you are waiting for |
| `goals`, `goalEntries` | Goals, and money put towards them |
| `importBatches` | Files that were imported |
| `importProfiles` | How the columns of a bank's files are read |
| `importTombstones` | Imported rows that were deleted, so that they stay away |
| `notifications`, `notificationRules`, `notificationMarks` | Notices, when to give them, and what each check has told already |
| `overviewLayout` | The cards of the overview |
| `payees`, `payeeAliases` | Payees, and other names they go by |
| `planMonths`, `planSettings` | The plan per month, and its settings |
| `plannedItems`, `plannedItemMonths` | What is planned, and changes to it in a month |
| `recurringSeries`, `recurringOccurrences` | What repeats, and each time it does |
| `recurringDismissals`, `recurringMatchRejections`, `refundRejections` | Suggestions you turned down |
| `rules` | Rules |
| `savedFilters`, `savedReports` | Saved filters and reports |
| `settings` | Choices for the whole app, by name |
| `syncConnections` | Bank connections, without their `secret` |
| `syncAccountLinks`, `syncRuns` | Which bank account feeds which account, and each sync |
| `tags`, `transactionTags` | Tags, and the transactions that have them |
| `trackers` | Trackers |
| `transactions` | Transactions and the parts of splits |
| `transactionExternalIds` | The ids banks gave to transactions |
| `transfers`, `transferRejections` | Linked pairs of transactions, and pairs you turned down |
