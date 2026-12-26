import { type ReactNode, type Ref, useId, useMemo, useRef, useState } from 'react';
import { none } from '@/shared/filters';
import {
  type CsvMapping,
  dateOrders,
  delimiters,
  type ImportCategory,
  type ImportRoute,
} from '@/shared/imports';
import { currencies } from '@/shared/money';
import { AccountPicker } from '@/web/components/account-picker';
import { CategoryPicker } from '@/web/components/category-picker';
import { Field } from '@/web/components/field';
import { useAmountsHidden } from '@/web/components/money';
import { Button } from '@/web/components/ui/button';
import { Input } from '@/web/components/ui/input';
import { Switch } from '@/web/components/ui/switch';
import { useKeptFocus } from '@/web/features/accounts/use-kept-focus';
import { plural } from '@/web/lib/plural';
import { useReference } from '@/web/lib/reference';
import { Choice } from './choice';
import { columnRoles, directionWords, roleOf, withRole } from './column-roles';
import {
  dateOrderLabels,
  decimalLabels,
  delimiterLabels,
  roleLabels,
  routeName,
  sourceText,
} from './labels';
import { blockerId, isEmpty, Question, Words } from './question';
import { type Changes, editBank, editCsv } from './use-changes';

/** `id` is for the heading, which can take the focus. */
export function Panel({
  id: given,
  title,
  headingRef,
  children,
}: {
  id?: string;
  title: string;
  headingRef?: Ref<HTMLHeadingElement>;
  children: ReactNode;
}) {
  const own = useId();
  const id = given ?? own;
  return (
    <section aria-labelledby={id} className="space-y-3 rounded-xl border bg-card p-4 sm:p-5">
      <h2
        id={id}
        ref={headingRef}
        tabIndex={-1}
        className="text-base outline-none focus-visible:underline"
      >
        {title}
      </h2>
      {children}
    </section>
  );
}

const isSupported = (currency: string | null) =>
  !currency || currencies.some((supported) => supported === currency);

/** Which account the rows go to: one choice, or one for each account the file speaks of. */
export function Routes({ changes: { shown, setUp } }: { changes: Changes }) {
  const { routes } = shown;
  const accounts = useReference().data?.accounts;
  const list = useRef<HTMLUListElement>(null);
  // A suggestion goes away with its button once the owner agrees to it.
  const keepsFocus = useKeptFocus(
    routes,
    () => list.current?.querySelector<HTMLElement>('[role="combobox"]') ?? null,
  );
  const choose = (chosen: ImportRoute, accountId: string | null) =>
    setUp((latest) => ({
      // Those that nobody chose yet stay open.
      routes: latest.routes.flatMap(({ key, currency, accountId: before }) => {
        const isChosen = key === chosen.key && currency === chosen.currency;
        const next = isChosen ? accountId : before;
        return next === undefined ? [] : [{ key, currency, accountId: next }];
      }),
    }));
  return (
    <Panel
      id={blockerId({ about: 'account', reason: 'missing' })}
      title={routes.length > 1 ? 'Accounts' : 'Account'}
    >
      <ul ref={list} className="space-y-3" {...keepsFocus}>
        {routes.map((route) => {
          const { key, currency, rows, accountId, suggestedId } = route;
          const name = routeName(route);
          const last = accounts?.find(({ id }) => id === suggestedId);
          return (
            <li key={`${key} ${currency}`} className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <span className="min-w-48 flex-1">
                <span className="block font-medium break-all">{name}</span>
                <span className="text-xs text-muted-foreground">
                  {[currency, plural(rows, 'row')].filter(Boolean).join(' · ')}
                </span>
              </span>
              {isSupported(currency) ? (
                <>
                  <span className="w-full sm:w-72">
                    <AccountPicker
                      label={`Account for ${name}`}
                      placeholder={accountId === null ? 'Left out' : 'Choose an account'}
                      value={accountId ?? null}
                      offers={(account) => !currency || account.currency === currency}
                      onChange={(id) => choose(route, id)}
                    />
                  </span>
                  {routes.length > 1 && (
                    <Button
                      variant="ghost"
                      className="max-md:h-10"
                      disabled={accountId === null}
                      focusableWhenDisabled
                      aria-label={`Leave out ${name}`}
                      onClick={() => choose(route, null)}
                    >
                      Leave out
                    </Button>
                  )}
                </>
              ) : (
                <span className="w-full sm:max-w-sm">
                  Open Fin has accounts in {currencies.join(' and ')} only, so the rows in{' '}
                  {currency} are left out.
                </span>
              )}
              {last && accountId === undefined && (
                <div className="flex w-full flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border p-3">
                  <p className="min-w-48 flex-1 break-words">
                    The last file like this one went to {last.name}, but this one does not say which
                    account it is of.
                  </p>
                  <Button
                    className="h-auto min-h-8 max-w-full whitespace-normal max-md:min-h-10"
                    onClick={() => choose(route, last.id)}
                  >
                    Use {last.name}
                  </Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

/** Names the element that says which column a half made change still needs. */
export const halfId = 'import-half';

/** How the file is read, with what the owner still has to settle. */
export function Reading({ changes }: { changes: Changes }) {
  const { shown, half, forget, read } = changes;
  const { mapping, mappingFrom, profileName, profileAccountId, blockers } = shown;
  const accounts = useReference().data?.accounts;
  const [isOpen, setIsOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const questions = blockers.filter((blocker) => blocker.about !== 'account' && !isEmpty(blocker));
  // An answered question goes away with its button. The next one is what comes after it.
  const parts = useMemo(() => [blockers, half], [blockers, half]);
  const keepsFocus = useKeptFocus(
    parts,
    () => panel.current?.querySelector<HTMLElement>('[data-question]') ?? heading.current,
  );
  if (!mapping) return null;
  const profileAccount = accounts?.find(({ id }) => id === profileAccountId)?.name;

  return (
    <Panel
      id={blockerId({ about: 'rows', reason: 'missing' })}
      title="How the file is read"
      headingRef={heading}
    >
      <div ref={panel} className="space-y-3" {...keepsFocus}>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <p className="min-w-48 flex-1 text-muted-foreground">
            {mappingFrom === 'profile'
              ? `Read with “${profileName}”, which you saved before${profileAccount ? ` for ${profileAccount}` : ''}.`
              : sourceText(shown)}
          </p>
          {mapping.format !== 'open-fin' && (
            <Button
              variant="outline"
              className="max-md:h-10"
              aria-expanded={isOpen}
              onClick={() => setIsOpen(!isOpen)}
            >
              {isOpen ? 'Hide the settings' : 'Change this'}
            </Button>
          )}
        </div>
        {half && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-destructive/50 p-3">
            <p
              id={halfId}
              role="alert"
              tabIndex={-1}
              className="min-w-48 flex-1 text-destructive outline-none focus-visible:underline"
            >
              Choose the column for “{roleLabels[half]}” too. Until then the rows below are read the
              old way.
            </p>
            <Button variant="outline" className="max-md:h-10" onClick={forget}>
              Take the change back
            </Button>
          </div>
        )}
        {questions.map((blocker) => (
          <Question key={blockerId(blocker)} blocker={blocker} changes={changes} />
        ))}
        {isOpen && mapping.format !== 'open-fin' && (
          <div className="space-y-4">
            {mapping.format === 'csv' && <CsvSettings mapping={mapping} changes={changes} />}
            <div className="flex flex-wrap gap-x-8 gap-y-3">
              <Flag
                label="Swap money in and money out"
                checked={mapping.negate}
                onChange={(negate) => read(editBank((now) => ({ ...now, negate })))}
              />
              <Flag
                label="Take the payee from the details"
                checked={mapping.memoAsPayee}
                onChange={(memoAsPayee) => read(editBank((now) => ({ ...now, memoAsPayee })))}
              />
              <Flag
                label="Ignore the ids of the bank"
                checked={mapping.idsUnstable}
                onChange={(idsUnstable) => read(editBank((now) => ({ ...now, idsUnstable })))}
              />
            </div>
          </div>
        )}
      </div>
    </Panel>
  );
}

function Flag({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex min-h-8 items-center gap-2">
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
      <label htmlFor={id}>{label}</label>
    </div>
  );
}

function CsvSettings({ mapping, changes }: { mapping: CsvMapping; changes: Changes }) {
  const { shown, read } = changes;
  const { columns, blockers, fileLines } = shown;
  const isHidden = useAmountsHidden();
  const change = (values: Partial<CsvMapping>) => read(editCsv((now) => ({ ...now, ...values })));
  const isAsked = blockers.some(({ about }) => about === 'words');
  return (
    <>
      <ul aria-label="Columns of the file" className="divide-y rounded-lg border">
        {columns.map(({ index, name, samples }) => {
          const label = name ?? `Column ${index + 1}`;
          const role = roleOf(mapping, index);
          // Any column with numbers can be the one with the amounts, whatever it is read as.
          const isKept = (sample: string) => !isHidden || role === 'date' || !/\d/.test(sample);
          const examples = samples.slice(0, 3).map((sample) => (isKept(sample) ? sample : '•••'));
          return (
            <li
              key={index}
              className="grid items-center gap-x-4 gap-y-1 px-3 py-2 sm:grid-cols-[1fr_1.5fr_12rem]"
            >
              <span className="truncate font-medium">{label}</span>
              <span className="truncate text-muted-foreground">
                {examples.join(' · ') || 'Empty'}
              </span>
              <Choice
                label={`What ${label} holds`}
                value={role}
                options={columnRoles}
                labels={roleLabels}
                onChange={(next) => read(editCsv((now) => withRole(now, index, next)))}
              />
            </li>
          );
        })}
      </ul>
      {!isAsked && directionWords(mapping, columns).length > 0 && (
        <div className="space-y-2">
          <h3 className="font-medium">Which way the money goes with each word</h3>
          <Words changes={changes} />
        </div>
      )}
      <div className="grid gap-4 *:min-w-0 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Dates">
          <Choice
            label="Dates"
            value={mapping.dateOrder}
            options={dateOrders}
            labels={dateOrderLabels}
            onChange={(dateOrder) => change({ dateOrder })}
          />
        </Field>
        <Field label="Decimals">
          <Choice
            label="Decimals"
            value={mapping.decimal}
            options={['.', ','] as const}
            labels={decimalLabels}
            onChange={(decimal) => change({ decimal })}
          />
        </Field>
        <Field label="Between the columns">
          <Choice
            label="Between the columns"
            value={mapping.delimiter}
            options={delimiters}
            labels={delimiterLabels}
            onChange={(delimiter) => change({ delimiter })}
          />
        </Field>
        <SkippedLines
          value={mapping.skipRows}
          fileLines={fileLines}
          onChange={(skipRows) => change({ skipRows })}
        />
      </div>
      <Flag
        label="The first line holds the names of the columns"
        checked={mapping.hasHeader}
        onChange={(hasHeader) => change({ hasHeader })}
      />
    </>
  );
}

const mostSkipped = 1000;

/** The file is read again once the field is left, not at every digit. */
function SkippedLines({
  value,
  fileLines,
  onChange,
}: {
  value: number;
  /** Null when it is not known. */
  fileLines: number | null;
  onChange: (value: number) => void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  const text = typed ?? String(value);
  const number = /^\d{1,4}$/.test(text.trim()) ? Number(text) : null;
  const isShort = fileLines !== null && fileLines <= mostSkipped;
  const most = isShort ? fileLines - 1 : mostSkipped;
  const isValid = number !== null && number <= most;
  const reason = isShort ? `, as the file has ${plural(fileLines, 'line')}` : '';
  const finish = () => {
    if (typed === null || !isValid) return;
    setTyped(null);
    if (number !== value) onChange(number);
  };
  return (
    <Field
      label="Lines to skip at the top"
      error={!isValid && `A number from 0 to ${most}${reason}`}
    >
      {(control) => (
        <Input
          {...control}
          inputMode="numeric"
          autoComplete="off"
          className="max-md:h-10"
          value={text}
          onChange={(event) => setTyped(event.target.value)}
          onBlur={finish}
          onKeyDown={(event) => event.key === 'Enter' && finish()}
        />
      )}
    </Field>
  );
}

/** Which categories the names in the file stand for, and which of them are to be added. */
export function Categories({ changes: { shown, setUp } }: { changes: Changes }) {
  const { categories } = shown;
  const heading = useRef<HTMLHeadingElement>(null);
  const send = (choose: (category: ImportCategory) => Partial<ImportCategory>) =>
    setUp((latest) => ({
      categories: latest.categories.map((category) => {
        const { path, categoryId, create } = { ...category, ...choose(category) };
        return { path, categoryId, create };
      }),
    }));
  const set = (path: string, values: Partial<ImportCategory>) =>
    send((category) => (category.path === path ? values : {}));
  const isMissing = ({ categoryId, create, canCreate }: ImportCategory) =>
    !categoryId && !create && canCreate;
  const missing = categories.filter(isMissing).length;

  return (
    <Panel title="Categories" headingRef={heading}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <p className="min-w-48 flex-1 text-muted-foreground">
          The file has its own names for categories. Rows without one here come in uncategorised.
        </p>
        {missing > 1 && (
          <Button
            variant="outline"
            className="max-md:h-10"
            onClick={() => {
              send((category) => (isMissing(category) ? { create: true } : {}));
              // The button goes with what it does.
              heading.current?.focus();
            }}
          >
            Add the {missing} missing ones
          </Button>
        )}
      </div>
      <ul className="max-h-96 divide-y overflow-y-auto rounded-lg border">
        {categories.map((category) => {
          const { path, rows, categoryId, create, canCreate, isUnused } = category;
          return (
            <li
              key={path}
              className="grid items-center gap-x-4 gap-y-2 px-3 py-2 sm:grid-cols-[1fr_15rem_9rem]"
            >
              <span className="min-w-0">
                <span className="block truncate font-medium">{path}</span>
                <span className="text-xs text-muted-foreground">{plural(rows, 'row')}</span>
              </span>
              <CategoryPicker
                label={`Category for ${path}`}
                placeholder={isUnused ? 'Its rows stay out' : 'Will be added'}
                includeTransfers
                allowNone
                value={create ? null : (categoryId ?? none)}
                onChange={(id) => set(path, { categoryId: id === none ? null : id, create: false })}
              />
              {canCreate && !categoryId && (
                <Button
                  variant="ghost"
                  className="max-md:h-10"
                  aria-label={create ? `Do not add ${path}` : `Add ${path} as a new category`}
                  onClick={() => set(path, { create: !create })}
                >
                  {create ? 'Do not add' : 'Add as new'}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}
