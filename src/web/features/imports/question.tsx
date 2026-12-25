import { useQueries } from '@tanstack/react-query';
import { CircleHelp } from 'lucide-react';
import {
  dateOrders,
  type ImportBlocker,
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
import { dateOrderLabels, decimalLabels, problemLabels, questionText } from './labels';
import { exampleQuery } from './queries';
import { type Changes, editCsv } from './use-changes';

type Answers = ImportSetup['answers'];

/** Where the page puts the focus for something that is still open. */
export const blockerId = ({ about, reason }: Pick<ImportBlocker, 'about' | 'reason'>) =>
  about === 'account' || about === 'rows' ? `import-${about}` : `import-${about}-${reason}`;

/**
 * One thing about the file that only the owner can say, with rows that show it. It can be agreed to
 * once those rows are on screen as they are read now. A question from a newer server that this page
 * does not know is shown, and cannot be agreed to.
 */
export function Question({ blocker, changes }: { blocker: ImportBlocker; changes: Changes }) {
  const { about, reason, lines } = blocker;
  const { shown, isPending, half, setUp } = changes;
  const text = questionText(blocker);
  const isRouted = shown.routes.every(({ accountId }) => accountId !== undefined);
  const examples = useQueries({
    queries: lines.map((line) => ({ ...exampleQuery(shown.id, line), enabled: isRouted })),
  });
  const isShown =
    isRouted && !isPending && !half && examples.every(({ data }) => data?.plan === shown.plan);
  const canAgree = text !== null && reason !== 'missing' && about !== 'account' && about !== 'rows';
  const answers: Answers = canAgree ? [{ about, reason }] : undefined;
  const error = examples.find((example) => example.error)?.error;
  const id = blockerId(blocker);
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
            {text ?? `This page does not know a question about this file (${about}, ${reason}).`}
          </h3>
          <p className="text-xs text-muted-foreground">{aboutText(blocker, isRouted)}</p>
        </div>
        {isRouted && lines.length > 0 && (
          <ul aria-label="Examples" aria-busy={!isShown} className="space-y-1">
            {examples.map(({ data }, index) => (
              <li key={lines[index]}>
                <Example
                  line={lines[index] ?? 0}
                  row={data?.row}
                  namesAccount={shown.routes.length > 1}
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
          {text !== null && (
            <Control
              blocker={blocker}
              changes={changes}
              // Another choice is an answer too, from someone who has seen the rows.
              answers={isShown && about !== 'words' ? answers : undefined}
            />
          )}
          {answers && (
            <Button
              variant={about === 'words' ? 'outline' : 'default'}
              className="max-md:h-10 data-disabled:opacity-50"
              disabled={!isShown}
              focusableWhenDisabled
              aria-describedby={id}
              onClick={() => setUp(() => ({ answers }))}
            >
              {about === 'words' ? 'Leave these rows out' : 'This is right'}
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}

/** For example "3, 11 and 14". */
const listLines = (lines: number[]) =>
  [lines.slice(0, -1).join(', '), lines.at(-1)].filter(Boolean).join(' and ');

function aboutText(blocker: ImportBlocker, isRouted: boolean) {
  const { lines, rows } = blocker;
  const place = `${lines.length === 1 ? 'line' : 'lines'} ${listLines(lines)} of the file`;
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

/** `row` is undefined before it has loaded. */
function Example({
  line,
  row,
  namesAccount,
}: {
  line: number;
  row: ImportRow | null | undefined;
  namesAccount: boolean;
}) {
  const accounts = useReference().data?.accounts;
  if (row === undefined) return <span className="text-muted-foreground">Line {line}</span>;
  if (row === null) {
    return <span className="text-muted-foreground">Line {line}, which is left out</span>;
  }
  const { date, amount, payeeName, description, problem, accountId } = row;
  const account = accounts?.find(({ id }) => id === accountId);
  const currency = account?.currency ?? 'CAD';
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
      {namesAccount && account && <span className="text-muted-foreground">in {account.name}</span>}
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
  const { mapping, columns } = shown;
  if (about === 'sign' && reason !== 'reversal' && mapping) {
    const negate = !mapping.negate;
    return (
      <Button
        variant="outline"
        className="max-md:h-10"
        onClick={() => read((now) => ({ ...now, negate }), answers)}
      >
        It went the other way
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
