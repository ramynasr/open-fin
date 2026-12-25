import SqliteDatabase from 'better-sqlite3';
import { getTableColumns, is } from 'drizzle-orm';
import { getTableConfig, SQLiteTable } from 'drizzle-orm/sqlite-core';
import * as schema from '../../../db/schema/index.ts';

/** Every table of the app, as docs/data-export.md lists them. */
export const exportedTables: [name: string, table: SQLiteTable][] = Object.entries(schema).filter(
  ([, table]) => is(table, SQLiteTable),
);

/** Keys to someone's bank. A backup has them, a file to read or pass on does not. */
const isSecret = (table: string, field: string) =>
  table === 'syncConnections' && field === 'secret';

/** All records as JSON, from a copy of the database that nobody writes to. `onEnd` runs at the end. */
export function writeJson(databaseFile: string, exportedAt: Date, onEnd: () => void) {
  function* parts() {
    const db = new SqliteDatabase(databaseFile, { readonly: true });
    try {
      yield `{"format":"open-fin-export","version":1,"exportedAt":"${exportedAt.toISOString()}","tables":{`;
      for (const [index, [name, table]] of exportedTables.entries()) {
        yield `${index ? ',' : ''}\n${JSON.stringify(name)}:[`;
        let isFirst = true;
        for (const row of rowsOf(db, name, table)) {
          yield `${isFirst ? '' : ','}\n${JSON.stringify(row)}`;
          isFirst = false;
        }
        yield ']';
      }
      yield '\n}}\n';
    } finally {
      db.close();
      onEnd();
    }
  }
  return inPieces(parts());
}

function* rowsOf(db: SqliteDatabase.Database, name: string, table: SQLiteTable) {
  const columns = Object.entries(getTableColumns(table)).filter(
    ([field]) => !isSecret(name, field),
  );
  const fields = columns.map(([field, column]) => {
    const read = (value: unknown) => {
      if (value === null) return null;
      if (column.dataType === 'boolean') return value !== 0;
      return column.dataType === 'json' ? parsed(String(value)) : value;
    };
    return { field, read, column: snakeCase(column.name) };
  });
  // In brackets, because SQLite takes an unknown name in quotation marks for text.
  const query = db.prepare(
    `select ${fields.map(({ column }) => `[${column}]`)} from [${getTableConfig(table).name}] order by rowid`,
  );
  for (const row of query.raw().iterate() as Iterable<unknown[]>) {
    yield Object.fromEntries(fields.map(({ field, read }, index) => [field, read(row[index])]));
  }
}

const snakeCase = (name: string) =>
  name.replaceAll(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

/** Text that is no JSON goes into the file as it is, so that one bad value does not stop it. */
function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Makes the text as fast as it is taken. Giving up the stream ends the generator as well. */
function inPieces(parts: Generator<string>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    pull(controller) {
      let text = '';
      while (text.length < 64 * 1024) {
        const { value, done } = parts.next();
        if (done) {
          if (text) controller.enqueue(encoder.encode(text));
          controller.close();
          return;
        }
        text += value;
      }
      controller.enqueue(encoder.encode(text));
    },
    cancel: () => void parts.return(undefined),
  });
}
