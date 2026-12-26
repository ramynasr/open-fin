import { useQueries, useQuery } from '@tanstack/react-query';
import { CircleHelp } from 'lucide-react';
import {
  dateOrders,
  type FileAccount,
  type ImportBlocker,
  type ImportPreview,
  type ImportRoute,
  type ImportRow,
  type ImportSetup,
  maxWords,
} from '@/shared/imports';
import { Field } from '@/web/components/field';
import { Money } from '@/web/components/money';
import { Button } from '@/web/components/ui/button';
import { formatDate } from '@/web/lib/date-text';
import { plural } from '@/web/lib/plural';
import { useReference } from '@/web/lib/reference';
import { Choice } from './choice';
import { directionWords, withRole, withWord } from './column-roles';
import {
  accountText,
  dateOrderLabels,
  decimalLabels,
  listOf,
  problemLabels,
  questionText,
  waitText,
} from './labels';
import { exampleQuery, unreadQuery } from './queries';
import { type Changes, editBank, editCsv } from './use-changes';

type Answers = ImportSetup['answers'];

/** Where the page puts the focus for something that is still open. */
export function blockerId({
  about,
  reason,
  account,
}: Pick<ImportBlocker, 'about' | 'reason' | 'account'>) {
  if (about === 'account' || isEmpty({ about, reason })) return `import-${about}`;
  const own = account ? [account.accountKey, account.currency ?? ''] : [];
  // An id has no spaces, and the number of an account can have some.
  return ['import', about, reason, ...own.map(encodeURIComponent)].join('-');
}

/** Whether there is nothing to import, which is not a question about some rows. */
export const isEmpty = ({ about, reason }: Pick<ImportBlocker, 'about' | 'reason'>) =>
  about === 'rows' && reason === 'missing';

/**
 * One thing about the file that only the owner can say, with rows that show it. It can be agreed to
 * once those rows are on screen as they are read now. A question from a newer server that this page
 * does not know is shown, and cannot be agreed to.
 */
export function Question({ blocker, changes }: { blocker: ImportBlocker; changes: Changes }) {
  const { about, reason, lines, account } = blocker;
  const { shown, isPending, half, setUp } = changes;
  const text = questionText(blocker);
  // The rows of one account can be looked at while another is still to be chosen.
  const isRouted = shown.routes.every(
    (route) => route.accountId !== undefined || (account && !isOf(route, account)),
  );
  const { examples, error, isCurrent } = useExamples(blocker, shown, isRouted);
  const isShown = isRouted && !isPending && !half && isCurrent;
  const wait = waitText(blocker);
  const canAgree = text !== null && reason !== 'missing' && about !== 'account' && !wait;
  const answers: Answers = canAgree ? [{ about, reason, ...(account && { account }) }] : undefined;
  // Agreeing then means that the rows do not come in.
  const isLeftOut = about === 'words' || about === 'rows';
  const id = blockerId(blocker);
  const whose = accountText(blocker, shown.routes);
  return (
    <section
      aria-labelledby={id}
      className="flex gap-3 rounded-lg border border-signal bg-background p-3"
    >
      <CircleHelp aria-hidden className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1 space-y-3">
        <div>
          <h3
            id={id}
            tabIndex={-1}
            data-question
            className="font-medium outline-none focus-visible:underline"
          >
            {whose && `${whose[0]?.toUpperCase()}${whose.slice(1)}: `}
            {text ?? `This page does not know a question about this file (${about}, ${reason}).`}
          </h3>
          <p className="text-xs text-muted-foreground">{aboutText(blocker, isRouted)}</p>
        </div>
        {isRouted && lines.length > 0 && (
          <ul aria-label="Examples" aria-busy={!isShown} className="space-y-1">
            {examples.map(({ line, row }) => (
              <li key={line}>
                <Example
                  line={line}
                  row={row}
                  without={about === 'rows' ? whyUnread(line, shown) : 'is left out'}
                />
              </li>
            ))}
          </ul>
        )}
        {error && (
          <p role="alert" className="text-destructive">
            The rows could not load: {error.message}
          </p>
        )}
        <div className="flex flex-wrap items-end gap-3">
          {wait && <p>{wait}</p>}
          {text !== null && !wait && (
            <Control
              blocker={blocker}
              changes={changes}
              // Another choice is an answer too, from someone who has seen the rows.
              answers={isShown ? answers : undefined}
            />
          )}
          {answers && (
            <Button
              variant={isLeftOut ? 'outline' : 'default'}
              className="max-md:h-10 data-disabled:opacity-50"
              disabled={!isShown}
              focusableWhenDisabled
              aria-describedby={id}
              onClick={() => setUp(() => ({ answers }))}
            >
              {isLeftOut ? 'Leave these rows out' : 'This is right'}
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}

/** The rows that a question names, as they are read now. `isCurrent` says that all are here. */
function useExamples(
  { about, lines }: ImportBlocker,
  { id, plan }: ImportPreview,
  enabled: boolean,
) {
  const isUnread = about === 'rows';
  const single = useQueries({
    queries: (isUnread ? [] : lines).map((line) => ({ ...exampleQuery(id, line), enabled })),
  });
  // There can be many of these, so they come in one go.
  const unread = useQuery({ ...unreadQuery(id), enabled: enabled && isUnread });
  if (isUnread) {
    const { data, error } = unread;
    const rowAt = (line: number) => data?.items.find((row) => row.line === line);
    return {
      examples: lines.map((line) => ({ line, row: data && (rowAt(line) ?? null) })),
      ...{ error, isCurrent: data?.plan === plan },
    };
  }
  return {
    examples: lines.map((line, index) => ({ line, row: single[index]?.data?.row })),
    error: single.find((example) => example.error)?.error,
    isCurrent: single.every(({ data }) => data?.plan === plan),
  };
}

function aboutText(blocker: ImportBlocker, isRouted: boolean) {
  const { lines, rows } = blocker;
  const place = `${lines.length === 1 ? 'line' : 'lines'} ${listOf(lines.slice(0, 5))} of the file`;
  if (questionText(blocker) === null) {
    const about = lines.length > 0 ? `It is about ${place}. ` : '';
    return `${about}The file cannot be imported before it is settled. Load the page again, or throw the import away.`;
  }
  const count = `This is about ${plural(rows, 'row')}`;
  if (lines.length === 0) return `${count}.`;
  if (!isRouted)
    return `${count}, such as ${place}. Choose where the rows go to see how they are read.`;
  return lines.length < rows ? `${count}, such as:` : `${count}:`;
}

/** A currency that the file does not name can be that of any route with the key. */
const isOf = ({ key, currency }: ImportRoute, account: FileAccount) =>
  key === account.accountKey && (account.currency === null || currency === account.currency);

/** What a line is, when it has money in it and is none of the rows. */
function whyUnread(line: number, { mapping }: ImportPreview) {
  if (mapping?.format === 'csv') {
    if (line <= mapping.skipRows) return 'is one of the lines to skip';
    if (mapping.hasHeader && line === mapping.skipRows + 1) {
      return 'is read as the names of the columns';
    }
  }
  return 'does not read as a row';
}

/** `row` is undefined before it has loaded, and null when there is none. `without` then says why. */
function Example({
  line,
  row,
  without,
}: {
  line: number;
  row: ImportRow | null | undefined;
  without: string;
}) {
  const accounts = useReference().data?.accounts;
  if (row === undefined) return <span className="text-muted-foreground">Line {line}</span>;
  if (row === null) {
    return (
      <span className="text-muted-foreground">
        Line {line}, which {without}
      </span>
    );
  }
  const { date, amount, payeeName, description, problem, accountId } = row;
  const currency = accounts?.find(({ id }) => id === accountId)?.currency;
  return (
    <span className="flex flex-wrap items-baseline gap-x-3">
      <span className="text-muted-foreground">Line {line}</span>
      {date && <span>{formatDate(date)}</span>}
      <span className="min-w-0 truncate font-medium">{payeeName ?? description}</span>
      {amount !== null && (
        <span>
          <Money amount={Math.abs(amount)} currency={currency} />{' '}
          {amount < 0 ? 'went out' : 'came in'}
        </span>
      )}
      {problem && <span className="text-muted-foreground">{problemLabels[problem]}</span>}
    </span>
  );
}

/** What the owner can choose instead. */
function Control({
  blocker: { about, reason },
  changes: { shown, read },
  answers,
}: {
  blocker: ImportBlocker;
  changes: Changes;
  answers: Answers;
}) {
  const { mapping, columns, routes } = shown;
  if (about === 'sign' && reason !== 'reversal' && mapping && mapping.format !== 'open-fin') {
    const negate = !mapping.negate;
    return (
      <Button
        variant="outline"
        className="max-md:h-10"
        onClick={() =>
          read(
            editBank((now) => ({ ...now, negate })),
            answers,
          )
        }
      >
        {routes.length > 1 ? 'It went the other way in every account' : 'It went the other way'}
      </Button>
    );
  }
  if (mapping?.format !== 'csv') return null;
  switch (about) {
    case 'date':
    case 'amount': {
      const { amount } = mapping;
      const isOne = amount?.kind === 'signed' || amount?.kind === 'typed';
      const chosen = about === 'date' ? mapping.date : isOne ? amount.column : null;
      const names = columns.map(({ index, name }) => [
        String(index),
        name ?? `Column ${index + 1}`,
      ]);
      const label = about === 'date' ? 'Column with the date' : 'Column with the amount';
      return (
        <div className="w-full sm:w-60">
          <Field
            label={label}
            hint={
              about === 'amount' &&
              'Is it in two columns, one for money out and one for money in? Choose both under “Change this”.'
            }
          >
            <Choice
              label={label}
              placeholder={amount && !isOne ? 'More than one' : 'Choose a column'}
              value={chosen === null ? null : String(chosen)}
              options={columns.map(({ index }) => String(index))}
              labels={Object.fromEntries(names)}
              onChange={(column) =>
                read(
                  editCsv((now) => withRole(now, Number(column), about)),
                  answers,
                )
              }
            />
          </Field>
        </div>
      );
    }
    case 'dateOrder':
      return (
        <Choice
          label="How these days are written"
          className="w-full sm:w-60"
          value={mapping.dateOrder}
          options={dateOrders}
          labels={dateOrderLabels}
          onChange={(dateOrder) =>
            read(
              editCsv((now) => ({ ...now, dateOrder })),
              answers,
            )
          }
        />
      );
    case 'decimal':
      return (
        <Choice
          label="How these cents are written"
          className="w-full sm:w-60"
          value={mapping.decimal}
          options={['.', ','] as const}
          labels={decimalLabels}
          onChange={(decimal) =>
            read(
              editCsv((now) => ({ ...now, decimal })),
              answers,
            )
          }
        />
      );
    case 'words':
      return <Words changes={{ shown, read }} />;
    default:
      return null;
  }
}

/** Says for each word of the column which way money goes with it. */
export function Words({ changes: { shown, read } }: { changes: Pick<Changes, 'shown' | 'read'> }) {
  const { mapping, columns } = shown;
  if (mapping?.format !== 'csv') return null;
  const words = directionWords(mapping, columns);
  if (words.length === 0) {
    return (
      <p>
        This column has more than {maxWords} different texts, so it does not say a direction. Choose
        another one under “Change this”.
      </p>
    );
  }
  return (
    <ul aria-label="Words for a direction" className="flex w-full flex-wrap gap-x-6 gap-y-3">
      {words.map(({ word, way }) => (
        <li key={word} className="w-full min-w-0 sm:w-48">
          <Field label={word}>
            <Choice
              label={`What ${word} means`}
              placeholder="Choose"
              value={way}
              options={['out', 'in'] as const}
              labels={{ out: 'Money out', in: 'Money in' }}
              onChange={(chosen) => read(editCsv((now) => withWord(now, word, chosen)))}
            />
          </Field>
        </li>
      ))}
    </ul>
  );
}
