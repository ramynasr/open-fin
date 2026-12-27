import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { ArrowLeft, ArrowRight, SearchX } from 'lucide-react';
import { type FormEvent, type ReactNode, useId, useRef, useState } from 'react';
import { filterToParams } from '@/shared/filters';
import {
  type ImportBalance,
  type ImportPreview,
  importCommit,
  type SavedImport,
} from '@/shared/imports';
import { Field } from '@/web/components/field';
import { FormFields } from '@/web/components/form-fields';
import { Money } from '@/web/components/money';
import { PageShell } from '@/web/components/page-shell';
import { EmptyState, ErrorState, LoadingState } from '@/web/components/states';
import { Button, buttonVariants } from '@/web/components/ui/button';
import { Checkbox } from '@/web/components/ui/checkbox';
import { Input } from '@/web/components/ui/input';
import { focusPage } from '@/web/features/accounts/use-kept-focus';
import { ApiError } from '@/web/lib/api';
import { formatDate } from '@/web/lib/date-text';
import { plural } from '@/web/lib/plural';
import { useReference } from '@/web/lib/reference';
import {
  balanceLabels,
  describeCounts,
  describeDays,
  formatMoment,
  listOf,
  nameOf,
  roleLabels,
  taskText,
} from './labels';
import {
  batchQuery,
  isPreview,
  rulesQuery,
  useCatchUp,
  useCommit,
  useRefresh,
  useRows,
} from './queries';
import { blockerId } from './question';
import { Rows, type Shown } from './rows';
import { Categories, halfId, Panel, Reading, Routes } from './setup';
import { useThrowAway } from './throw-away';
import { useUndo } from './undo';
import { type Changes, useChanges } from './use-changes';

/** Give it the import as its `key`. */
export function ImportPage({ importId }: { importId: string }) {
  const { data, error, refetch, isFetchedAfterMount } = useQuery(batchQuery(importId));
  const status = error instanceof ApiError ? error.status : null;
  if (data && isPreview(data)) {
    return <Preview preview={data} error={error} isFresh={isFetchedAfterMount && !error} />;
  }
  if (data) return <Finished batch={data} />;
  return (
    <PageShell title="Import">
      {status === 404 || status === 400 ? (
        <EmptyState
          icon={SearchX}
          title="No such import"
          description="It may have been thrown away."
          action={
            <Link to="/settings/import" className={buttonVariants()}>
              See your imports
            </Link>
          }
        />
      ) : error ? (
        <ErrorState description={error.message} onRetry={() => void refetch()} />
      ) : (
        <LoadingState label="Loading the import" />
      )}
    </PageShell>
  );
}

const AllImports = () => (
  <Link to="/settings/import" className={buttonVariants({ variant: 'ghost' })}>
    <ArrowLeft />
    All imports
  </Link>
);

/** `error` says why the preview could not be asked for again. */
function Preview({
  preview,
  error,
  isFresh,
}: {
  preview: ImportPreview;
  error: Error | null;
  isFresh: boolean;
}) {
  const { routes, categories, firstDate, lastDate, proposed, startAccountId } = preview;
  const navigate = useNavigate();
  const changes = useChanges(preview);
  useCatchUp(preview, isFresh, changes.catchUp);
  const [chosen, setChosen] = useState<Shown>('all');
  // Another account or mapping can leave no row of the kind that was chosen.
  const shownRows = chosen !== 'all' && proposed[chosen] === 0 ? 'all' : chosen;
  const rowsShown = useRows(preview, shownRows === 'all' ? null : shownRows);
  const { ask, dialog } = useThrowAway({
    onDone: async () => {
      // The next file is most likely for the same account.
      const search = startAccountId ? { account: startAccountId } : {};
      await navigate({ to: '/settings/import', search });
    },
  });
  const rows = routes.reduce((sum, route) => sum + route.rows, 0);
  return (
    <PageShell
      title={nameOf(preview)}
      description={[plural(rows, 'row'), describeDays(firstDate, lastDate)]
        .filter(Boolean)
        .join(', ')}
      actions={
        <>
          <AllImports />
          <Button variant="outline" onClick={() => ask(preview)}>
            Throw away…
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Remarks preview={preview} />
        <Routes changes={changes} />
        <Reading changes={changes} />
        {categories.length > 0 && <Categories changes={changes} />}
        <Rows changes={changes} query={rowsShown} chosen={shownRows} onChoose={setChosen} />
        <Commit preview={preview} changes={changes} rows={rowsShown} error={error} />
      </div>
      {dialog}
    </PageShell>
  );
}

/** Names the rules that were left out because they took too long. */
function useSlowRules({ slowRuleIds }: { slowRuleIds: string[] }): string | null {
  const { data } = useQuery({ ...rulesQuery, enabled: slowRuleIds.length > 0 });
  if (slowRuleIds.length === 0) return null;
  const names = slowRuleIds.flatMap((id) => {
    const rule = data?.find((one) => one.id === id);
    return rule ? `“${rule.name}”` : [];
  });
  const isOne = slowRuleIds.length === 1;
  // One that was deleted since has no name any more.
  const which =
    names.length < slowRuleIds.length
      ? plural(slowRuleIds.length, 'rule')
      : `The ${isOne ? 'rule' : 'rules'} ${listOf(names)}`;
  return `${which} took too long, so ${isOne ? 'it was' : 'they were'} not used for this file.`;
}

/** What the owner should know about the file as a whole. */
function Remarks({ preview }: { preview: ImportPreview }) {
  const { importedBefore, linesLeftOut, hasInvestments, balanceDisagrees, newTags } = preview;
  const { balancesLeftOut, reusedIds, splitParts, rowsFarAhead } = preview;
  const accounts = useReference().data?.accounts;
  const { duplicate, deleted, match } = preview.proposed;
  const known = duplicate + deleted + match;
  const slow = useSlowRules(preview);
  const isCompared = preview.counts !== null && known + preview.proposed.new > 0;
  const before = `${plural(known, 'row')} of it ${known === 1 ? 'was' : 'were'} recognised.`;
  const remarks = [
    importedBefore &&
      [
        `You imported this same file on ${formatMoment(importedBefore)}.`,
        isCompared &&
          (known > 0 ? before : 'None of its rows were recognised, so they would come in again.'),
      ]
        .filter(Boolean)
        .join(' '),
    hasInvestments && 'The file also has investments. Open Fin does not import those.',
    linesLeftOut > 0 &&
      `${plural(linesLeftOut, 'line')} that ${linesLeftOut === 1 ? 'is no row was' : 'are no rows were'} left out, such as a total.`,
    balanceDisagrees &&
      'The balances in the file do not agree with its amounts, so they are not used.',
    ...balancesLeftOut.map(({ accountId, reason }) => {
      const name = accounts?.find(({ id }) => id === accountId)?.name;
      return name && `${name} does not get the balance in the file. It ${balanceLabels[reason]}.`;
    }),
    reusedIds > 0 &&
      `${plural(reusedIds, 'row')} ${reusedIds === 1 ? 'has' : 'have'} the bank id of a transaction that differs, and ${reusedIds === 1 ? 'is' : 'are'} left out. Look at ${reusedIds === 1 ? 'it' : 'them'} below.`,
    rowsFarAhead > 0 &&
      `${plural(rowsFarAhead, 'row')} that ${rowsFarAhead === 1 ? 'comes in has' : 'come in have'} a day more than a year from now. Look at ${rowsFarAhead === 1 ? 'it' : 'them'} below.`,
    splitParts > 0 &&
      `The file has only some parts of ${plural(splitParts, 'split')}, so ${splitParts === 1 ? 'its amount is' : 'their amounts are'} not all of what was paid. Export the days without a filter to get them whole.`,
    slow,
    newTags.length > 0 && `These tags will be added: ${newTags.join(', ')}.`,
  ].filter((remark) => typeof remark === 'string');
  if (remarks.length === 0) return null;
  return (
    <ul className="space-y-1 rounded-xl border bg-card px-4 py-3 sm:px-5">
      {[...new Set(remarks)].map((remark) => (
        <li key={remark}>{remark}</li>
      ))}
    </ul>
  );
}

const profileNameSchema = importCommit.shape.profileName.unwrap();

/** The totals, what is still open, and the button that saves the import. */
function Commit({
  preview,
  changes: { half, isPending: isChanging },
  rows,
  error,
}: {
  preview: ImportPreview;
  changes: Changes;
  rows: ReturnType<typeof useRows>;
  error: Error | null;
}) {
  const { id, plan, counts, sums, balances, blockers, routes, mapping, mappingFrom } = preview;
  const [isKept, setIsKept] = useState(false);
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<string>();
  const nameInput = useRef<HTMLInputElement>(null);
  const checkId = useId();
  const refresh = useRefresh(id);
  const { commit, isPending: isSaving } = useCommit(id, focusPage);

  const { added = 0, restored = 0, matched = 0, invalid = 0, ...others } = counts ?? {};
  const inOtherAccounts = routes
    .filter(({ accountId }) => accountId === null)
    .reduce((sum, route) => sum + route.rows, 0);
  const leftOut = Object.values(others).reduce((sum, count) => sum + count, inOtherAccounts);
  const total = added + restored + matched;

  // The server says whether the reading is complete. All that the page adds is whether it shows that
  // very reading, which can only hold the import back.
  const isLoading = isChanging || (!rows.isCurrent && rows.isFetching);
  const isStale = !isLoading && (!rows.isCurrent || error !== null);
  const open = [
    ...blockers.map((blocker) => ({ id: blockerId(blocker), text: taskText(blocker, routes) })),
    ...(half ? [{ id: halfId, text: `Choose the column for “${roleLabels[half]}”` }] : []),
  ];
  const isHeld = open.length > 0 || isLoading || isStale;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (isHeld) return;
    if (!isKept) return commit({ expect: plan });
    const { data: profileName, error } = profileNameSchema.safeParse(name);
    setNameError(error?.issues[0]?.message);
    if (error) nameInput.current?.focus();
    else commit({ expect: plan, profileName });
  }
  return (
    <Panel title="What will happen">
      <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Total label="Added" count={added + restored}>
          {sums.map(({ currency, moneyIn, moneyOut }) => (
            <span key={currency} className="block">
              <Money amount={moneyIn} currency={currency} /> in,{' '}
              <Money amount={-moneyOut} currency={currency} /> out
            </span>
          ))}
          {restored > 0 && `${plural(restored, 'deleted one')} brought back`}
        </Total>
        <Total label="Matched" count={matched}>
          Get the details of the bank
        </Total>
        <Total label="Left out" count={leftOut}>
          Nothing changes for these
          {Object.values(others).some(Boolean) && `: ${describeCounts(others)}`}
          {inOtherAccounts > 0 && `. ${plural(inOtherAccounts, 'row')} of an account you leave out`}
        </Total>
        {invalid > 0 && (
          <Total label="Cannot be read" count={invalid}>
            These will be missing. Look at them in the rows above.
          </Total>
        )}
      </dl>
      {balances.map((balance) => (
        <BalanceText key={`${balance.accountId} ${balance.date}`} {...balance} verb="come">
          {balance.kept
            ? 'Your own balance for that day stays.'
            : 'Its balance will follow the file.'}
        </BalanceText>
      ))}
      <form className="space-y-3" noValidate onSubmit={submit}>
        {mapping && mapping.format !== 'open-fin' && mappingFrom !== 'profile' && (
          <FormFields locked={isSaving}>
            <div className="space-y-2">
              <span className="flex min-h-8 items-center gap-2">
                <Checkbox id={checkId} checked={isKept} onCheckedChange={setIsKept} />
                <label htmlFor={checkId}>Give this way to read a file a name</label>
              </span>
              {isKept && (
                <div className="max-w-sm">
                  <Field
                    label="Name"
                    hint="Files like this one are read the same way next time."
                    error={nameError}
                  >
                    {(control) => (
                      <Input
                        {...control}
                        ref={nameInput}
                        placeholder="Such as “Chequing download”"
                        className="max-md:h-10"
                        maxLength={80}
                        value={name}
                        onChange={(event) => {
                          setName(event.target.value);
                          setNameError(undefined);
                        }}
                      />
                    )}
                  </Field>
                </div>
              )}
            </div>
          </FormFields>
        )}
        {open.length > 0 && (
          <div>
            <p className="font-medium">Before you can import:</p>
            <ul aria-label="Still open" className="list-disc pl-5">
              {open.map(({ id, text }) => (
                <li key={id}>
                  <button
                    type="button"
                    className="rounded-sm py-0.5 text-left underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:py-2"
                    onClick={() => document.getElementById(id)?.focus()}
                  >
                    {text}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {isStale && (
          <div role="alert" className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <p className="text-destructive">
              The rows on this page may be out of date
              {(error ?? rows.error) && `: ${(error ?? rows.error)?.message}`}
            </p>
            <Button variant="outline" className="max-md:h-10" onClick={() => void refresh()}>
              Load them again
            </Button>
          </div>
        )}
        <div data-bottom-bar className="flex flex-wrap items-center gap-3">
          <Button
            type="submit"
            size="lg"
            // The shared button only dims when it cannot take focus.
            className="max-md:h-11 data-disabled:opacity-50"
            disabled={isHeld || isSaving}
            focusableWhenDisabled
          >
            {isSaving
              ? 'Importing…'
              : total > 0
                ? `Import ${plural(total, 'transaction')}`
                : open.length > 0
                  ? 'Import'
                  : 'Finish without changes'}
          </Button>
          {isLoading && (
            <span role="status" className="text-muted-foreground">
              Reading the rows…
            </span>
          )}
        </div>
      </form>
    </Panel>
  );
}

/** A balance in the file, next to what the records come to on that day. */
function BalanceText({
  accountId,
  date,
  balance,
  ledger,
  verb,
  children,
}: Omit<ImportBalance, 'kept'> & { verb: 'come' | 'came'; children?: ReactNode }) {
  const account = useReference().data?.accounts.find(({ id }) => id === accountId);
  if (!account) return null;
  const { currency } = account;
  return (
    <p>
      {account.name} held <Money amount={balance} currency={currency} /> on {formatDate(date)}, says
      the file. {ledger === balance && `With these rows your records ${verb} to the same. `}
      {ledger !== null && ledger !== balance && (
        <>
          With these rows your records {verb} to <Money amount={ledger} currency={currency} />, a
          difference of{' '}
          <Money amount={Math.abs(balance - ledger)} currency={currency} className="font-medium" />.{' '}
        </>
      )}
      {children}
    </p>
  );
}

const Total = ({
  label,
  count,
  children,
}: {
  label: string;
  count: number;
  children: ReactNode;
}) => (
  <div>
    <dt className="text-muted-foreground">{label}</dt>
    <dd>
      <span className="block text-2xl font-semibold tabular-nums">
        {count.toLocaleString('en-CA')}
      </span>
      {count > 0 && <span className="text-xs text-muted-foreground">{children}</span>}
    </dd>
  </div>
);

/** An import that is saved, was undone, or lost its file in a restore. */
function Finished({ batch }: { batch: SavedImport }) {
  const { status, counts, accountIds, firstDate, lastDate, committedAt, undoneAt, kept } = batch;
  const slow = useSlowRules(batch);
  const accounts = useReference().data?.accounts;
  const { ask, isAsking, dialog } = useUndo();
  const isIn = status === 'committed';
  const isLost = status === 'failed';
  const dates =
    firstDate && lastDate ? { kind: 'fixed' as const, from: firstDate, to: lastDate } : null;
  const on = (time: string | null) => (time ? ` on ${formatMoment(time)}` : '');
  return (
    <PageShell
      title={nameOf(batch)}
      description={describeDays(firstDate, lastDate) ?? undefined}
      actions={<AllImports />}
    >
      <Panel
        title={
          isLost ? 'Upload it again' : isIn ? `Imported${on(committedAt)}` : `Undone${on(undoneAt)}`
        }
      >
        <p>
          {isLost
            ? 'This import was waiting for you when the backup was made. A backup leaves out files that wait, because they have whole account numbers in them. Nothing from it was saved.'
            : isIn
              ? counts && `${describeCounts(counts)}.`
              : `What it added is gone${kept > 0 ? `, apart from ${plural(kept, 'transaction')} you had changed and chose to keep` : ''}. You can import the file again.`}
        </p>
        {isIn && slow && <p>{slow}</p>}
        {batch.gaps.map((gap) => (
          <BalanceText key={`${gap.accountId} ${gap.date}`} {...gap} verb="came" />
        ))}
        <div className="flex flex-wrap gap-2">
          {isIn &&
            accounts
              ?.filter(({ id }) => accountIds.includes(id))
              .map(({ id, name }) => (
                <Link
                  key={id}
                  to="/transactions"
                  // The register knows these params; see src/shared/filters.ts.
                  search={filterToParams({ accountIds: [id], ...(dates && { dates }) }) as never}
                  className={buttonVariants({ variant: 'outline', className: 'max-w-full' })}
                >
                  <span className="truncate">See them in {name}</span>
                  <ArrowRight />
                </Link>
              ))}
          <Link to="/settings/import" className={buttonVariants({ variant: 'outline' })}>
            Import another file
          </Link>
          {isIn && (
            <Button
              variant="outline"
              disabled={isAsking}
              focusableWhenDisabled
              onClick={() => ask(batch)}
            >
              Undo…
            </Button>
          )}
        </div>
      </Panel>
      {dialog}
    </PageShell>
  );
}
