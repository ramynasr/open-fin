import { Link } from '@tanstack/react-router';
import { TriangleAlert } from 'lucide-react';
import { type ReactNode, useId } from 'react';
import type { Currency } from '@/shared/money';
import { formatMoney } from '@/shared/money';
import type { MoneyRow, MoneySection, PlanDrill, PlannedRow } from '@/shared/plan';
import type { MonthPlan, PlanAnswer } from '@/shared/plan-api';
import { Money, useAmountsHidden } from '@/web/components/money';
import { ProgressBar } from '@/web/components/progress-bar';
import { Button } from '@/web/components/ui/button';
import { DropdownMenuSeparator } from '@/web/components/ui/dropdown-menu';
import { RowAction, RowMenu } from '@/web/features/records/parts';
import { formatDate, formatMonth } from '@/web/lib/date-text';
import { plural } from '@/web/lib/plural';
import { type Ask, menuId } from './dialogs';
import type { VersionedRow } from './item-forms';
import { itemPlace } from './kept-place';
import type { Change } from './queries';
import { type SectionName, sectionNames } from './summary';

export interface SectionProps {
  plan: MonthPlan;
  answer: PlanAnswer;
  /** The names of categories, by their id. */
  names: ReadonlyMap<string, string>;
  ask: Ask;
  onOpen: (section: PlanDrill['section'], key?: string) => void;
  onChange: (change: Change) => void;
  /** A change is on its way, and the rows show what was before. */
  isBusy: boolean;
}

/** One of the five sections, with its total and its rows. */
function Section({
  name,
  total,
  currency,
  note,
  action,
  children,
}: {
  name: SectionName;
  total: number;
  currency: Currency;
  note?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="min-w-0 rounded-xl border bg-card">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-3">
        <h2 id={headingId} className="text-base">
          {sectionNames[name]}
        </h2>
        {action}
        <Money amount={total} currency={currency} className="ml-auto text-lg font-semibold" />
        {note && <div className="w-full text-xs text-muted-foreground">{note}</div>}
      </header>
      {children}
    </section>
  );
}
const Rows = ({ children, label }: { children: ReactNode; label: string }) => (
  <ul aria-label={label} className="divide-y px-4">
    {children}
  </ul>
);
const Nothing = ({ children }: { children: ReactNode }) => (
  <p className="px-4 py-4 text-muted-foreground">{children}</p>
);

const linkLook =
  'tap-text rounded-sm text-left wrap-anywhere underline decoration-input underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring';
/** A figure or name that opens the lines behind it. */
const OpenLines = ({ children, onClick }: { children: ReactNode; onClick: () => void }) => (
  <button type="button" className={linkLook} onClick={onClick}>
    {children}
  </button>
);

/** A share of a section, in words: nothing when there is none. */
const part = (amount: number, currency: Currency, words: string) =>
  amount !== 0 && [
    <span key={words}>
      <Money amount={amount} currency={currency} /> {words}
    </span>,
  ];
/** Parts of a note with a comma between them. */
const joined = (parts: (ReactNode[] | false)[]) =>
  parts
    .flatMap((each) => each || [])
    .flatMap((each, index) => (index === 0 ? [each] : [', ', each]));

function describeDay({ state, date, isEstimate, leftOut }: MoneyRow, isIncome: boolean) {
  const day = formatDate(date);
  if (state === 'done') return `${isIncome ? 'Received' : 'Paid'} ${day}`;
  const about = isEstimate ? ', the amount can differ' : '';
  // What does not count is nothing to be late with here.
  if (state === 'overdue' && !leftOut) return `Overdue since ${day}${about}`;
  return `Due ${day}${about}`;
}
const outReasons = {
  excluded: 'Left out of the plan',
  transfer: 'A transfer between accounts',
  'one-off': 'A one-off',
} as const;

function MoneyRows({
  section,
  rows,
  plan: { currency },
  names,
  onOpen,
  onChange,
  isBusy,
  label,
}: Omit<SectionProps, 'answer' | 'ask'> & {
  section: 'income' | 'bills';
  rows: MoneyRow[];
  label: string;
}) {
  const isIncome = section === 'income';
  const as = isIncome ? 'income' : 'bill';
  return (
    <Rows label={label}>
      {rows.map((row) => {
        const { key, name, seriesId, transactionId, leftOut, fromGoals, toGoals } = row;
        const { kind, amount, canCount } = row;
        const title = name ?? names.get(key) ?? 'No name';
        // A transfer is in the plan because it was included itself, and not by a mark.
        const canStop = leftOut === null && kind === 'one-time';
        const mark = (counts: boolean): Change => ({
          ...{ kind: 'mark', transactionId: transactionId ?? '' },
          json: { section: counts ? as : null, before: counts ? null : as },
          done: `${title} ${counts ? 'counts' : 'no longer counts'} as ${isIncome ? 'income' : 'a bill'}`,
          failed: `${title} is not changed`,
        });
        return (
          <li
            key={`${key} ${leftOut}`}
            data-place={`${section} ${key}`}
            className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5"
          >
            <div className="min-w-0 flex-1 basis-32">
              <div>
                {transactionId ? (
                  <OpenLines onClick={() => onOpen(section, key)}>{title}</OpenLines>
                ) : (
                  seriesId && (
                    <Link to="/recurring/$seriesId" params={{ seriesId }} className={linkLook}>
                      {title}
                    </Link>
                  )
                )}
              </div>
              <div className="text-xs text-muted-foreground">
                {leftOut && `${outReasons[leftOut]}. `}
                {describeDay(row, isIncome)}
                {fromGoals > 0 && (
                  <>
                    , and <Money amount={fromGoals} currency={currency} /> from a goal
                  </>
                )}
                {toGoals > 0 && (
                  <>
                    , and <Money amount={toGoals} currency={currency} /> counts under goals
                  </>
                )}
              </div>
            </div>
            <div className="ml-auto flex items-center gap-3">
              {canCount && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={isBusy}
                  onClick={() => onChange(mark(true))}
                  aria-label={`Count ${title} as income`}
                >
                  Count it
                </Button>
              )}
              {canStop && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={isBusy}
                  onClick={() => onChange(mark(false))}
                  aria-label={`Stop counting ${title} as ${isIncome ? 'income' : 'a bill'}`}
                >
                  Stop counting
                </Button>
              )}
              <Money
                amount={amount}
                currency={currency}
                className={leftOut ? 'text-muted-foreground' : undefined}
              />
            </div>
          </li>
        );
      })}
    </Rows>
  );
}

/** Folded away, because none of it is in the figures. */
function NotCounted({
  section,
  leftOut,
  ...props
}: Omit<SectionProps, 'answer' | 'ask'> & {
  section: 'income' | 'bills';
  leftOut: MoneyRow[];
}) {
  if (leftOut.length === 0) return null;
  return (
    <details className="border-t">
      <summary className="cursor-pointer px-4 py-2.5 text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring">
        Not counted ({leftOut.length.toLocaleString('en-CA')})
      </summary>
      <MoneyRows
        {...props}
        section={section}
        rows={leftOut}
        label={`${sectionNames[section]} that is not counted`}
      />
    </details>
  );
}

const moneyNote = (
  { done, expected, overdue }: MoneySection,
  currency: Currency,
  isIncome: boolean,
) =>
  joined([
    part(done, currency, isIncome ? 'received' : 'paid'),
    part(expected - overdue, currency, 'to come'),
    part(overdue, currency, 'overdue'),
  ]);

export function IncomeSection(props: SectionProps) {
  const { plan, ask, answer } = props;
  const { income, currency } = plan;
  const { custom, calculated, rows, leftOut, total } = income;
  return (
    <Section
      name="income"
      {...{ total, currency }}
      note={
        custom === null ? (
          moneyNote(income, currency, true)
        ) : (
          <>
            An amount of your own. Your records add up to{' '}
            <Money amount={calculated} currency={currency} />.
          </>
        )
      }
      action={
        <Button variant="outline" size="sm" onClick={() => ask({ name: 'income', plan })}>
          Use another amount
        </Button>
      }
    >
      {rows.length > 0 ? (
        <MoneyRows {...props} section="income" rows={rows} label={sectionNames.income} />
      ) : (
        <Nothing>
          {answer.state === 'past' ? 'No income was counted' : 'No income is expected'} in{' '}
          {formatMonth(answer.month)}. Income that repeats shows here once it is in Recurring.
        </Nothing>
      )}
      <NotCounted {...props} section="income" leftOut={leftOut} />
    </Section>
  );
}

export function BillsSection(props: SectionProps) {
  const { plan, answer } = props;
  const { bills, currency } = plan;
  return (
    <Section
      name="bills"
      {...{ total: bills.total, currency }}
      note={moneyNote(bills, currency, false)}
    >
      {bills.rows.length > 0 ? (
        <MoneyRows {...props} section="bills" rows={bills.rows} label={sectionNames.bills} />
      ) : (
        <Nothing>
          No bills in {formatMonth(answer.month)}. Bills and subscriptions show here once they are
          in Recurring.
        </Nothing>
      )}
      <NotCounted {...props} section="bills" leftOut={bills.leftOut} />
    </Section>
  );
}

export function GoalsSection({ plan: { goals, currency }, answer }: SectionProps) {
  return (
    <Section name="goals" {...{ total: goals.total, currency }}>
      {goals.rows.length === 0 ? (
        <Nothing>No goal takes money in {formatMonth(answer.month)}.</Nothing>
      ) : (
        <Rows label={sectionNames.goals}>
          {goals.rows.map(({ id, name, counted, due, contributed, released }) => (
            <li key={id} className="flex flex-wrap items-center gap-x-3 py-2.5">
              <div className="min-w-0 flex-1 basis-40">
                <div>
                  <Link to="/goals/$goalId" params={{ goalId: id }} className={linkLook}>
                    {name}
                  </Link>
                </div>
                <div className="text-xs text-muted-foreground">
                  {joined([
                    part(contributed, currency, 'set aside'),
                    part(Math.max(0, due - contributed), currency, 'still to set aside'),
                    part(released, currency, 'taken back'),
                  ])}
                </div>
              </div>
              <Money amount={counted} currency={currency} />
            </li>
          ))}
        </Rows>
      )}
    </Section>
  );
}

export const itemName = (names: ReadonlyMap<string, string>) => (row: PlannedRow) =>
  row.name ?? names.get(row.categoryId) ?? 'A planned item';

export function PlannedSection(props: SectionProps) {
  const { plan, answer, names, onChange, isBusy } = props;
  const { planned, currency } = plan;
  const { rows, skipped, targets, overCounted, givenBack, total } = planned;
  return (
    <Section
      name="planned"
      {...{ total, currency }}
      note={
        overCounted + givenBack > 0 &&
        joined([
          part(targets, currency, 'planned'),
          part(overCounted, currency, 'more was spent'),
          part(0 - givenBack, currency, 'released'),
        ])
      }
    >
      {rows.length === 0 ? (
        <Nothing>
          Nothing is planned for {formatMonth(answer.month)}. Plan an amount for a category, such as
          groceries, and see here how much of it is left.
        </Nothing>
      ) : (
        <Rows label={sectionNames.planned}>
          {rows.map((row) => (
            <PlannedItem key={row.id} row={row} {...props} />
          ))}
        </Rows>
      )}
      {skipped.length > 0 && (
        <ul aria-label="Left out of this month" className="divide-y border-t px-4">
          {skipped.map(({ id, name, categoryId, version }) => {
            const title = name ?? names.get(categoryId) ?? 'A planned item';
            return (
              <li
                key={id}
                data-place={itemPlace(categoryId)}
                className="flex flex-wrap items-center gap-x-3 py-2 text-muted-foreground"
              >
                <span className="min-w-0 flex-1">{title} is left out of this month</span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={isBusy}
                  aria-label={`Put ${title} back`}
                  onClick={() =>
                    onChange({
                      ...{ kind: 'month', id, month: answer.month },
                      json: { version, skipped: false },
                      done: `${title} is back in ${formatMonth(answer.month)}`,
                      failed: `${title} is not changed`,
                    })
                  }
                >
                  Put back
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}

function PlannedItem({
  row,
  plan,
  answer: { month, state },
  names,
  ask,
  onOpen,
  onChange,
  isBusy,
}: SectionProps & { row: VersionedRow }) {
  const isHidden = useAmountsHidden();
  const { currency, planned } = plan;
  const { id, version, target, rolloverIn, spent, left, over, released, rollover } = row;
  const nameOf = itemName(names);
  const title = nameOf(row);
  const other = planned.rows.find((each) => each.id === row.overlaps);
  const change = (json: { released?: boolean; skipped?: boolean }, done: string): Change => ({
    ...{ kind: 'month', id, month, json: { version, ...json } },
    ...{ done, failed: `${title} is not changed` },
  });
  const format = (amount: number) => (isHidden ? '••••' : formatMoney(amount, currency));
  return (
    <li data-place={itemPlace(row.categoryId)} className="flex items-start gap-2 py-3">
      <div className="min-w-0 flex-1 space-y-1.5">
        <ProgressBar
          label={title}
          // Money that was overspent before is spent here already, and what was left is there to spend.
          value={spent + Math.max(0, 0 - rolloverIn)}
          target={target + Math.max(0, rolloverIn)}
          formatValue={format}
        />
        <p className="text-xs text-muted-foreground">
          {released ? (
            'What was left is released. '
          ) : over > 0 ? (
            <>
              <Money amount={over} currency={currency} /> over.{' '}
            </>
          ) : (
            <>
              <Money amount={left} currency={currency} /> left.{' '}
            </>
          )}
          {rolloverIn > 0 && (
            <>
              <Money amount={rolloverIn} currency={currency} /> came along from last month.{' '}
            </>
          )}
          {rolloverIn < 0 && (
            <>
              <Money amount={0 - rolloverIn} currency={currency} /> was already spent last month.{' '}
            </>
          )}
          {row.fromGoals > 0 && (
            <>
              <Money amount={row.fromGoals} currency={currency} /> more was paid from a goal.{' '}
            </>
          )}
          {row.usualTarget !== null && (
            <>
              <Money amount={row.usualTarget} currency={currency} /> in other months.{' '}
            </>
          )}
          {row.count > 0 && (
            <OpenLines onClick={() => onOpen('planned', id)}>
              <span className="sr-only">{title}: </span>
              {plural(row.count, 'line')}
            </OpenLines>
          )}
        </p>
        {other && (
          <p className="flex items-start gap-1.5 text-xs">
            <TriangleAlert aria-hidden className="size-4 shrink-0" />
            {nameOf(other)} covers some of the same spending. Each transaction counts for one of
            them.
          </p>
        )}
      </div>
      <RowMenu id={menuId(id)} name={title} isBusy={isBusy}>
        <RowAction onClick={() => ask({ name: 'edit', row })}>Edit…</RowAction>
        <RowAction onClick={() => ask({ name: 'month', row })}>Change this month only…</RowAction>
        {!rollover && state !== 'future' && (released || left > 0) && (
          <RowAction
            onClick={() =>
              onChange(
                released
                  ? change({ released: false }, `${title} keeps its amount again`)
                  : change({ released: true }, `What is left of ${title} is released`),
              )
            }
          >
            {released ? 'Keep the amount again' : 'Release what is left'}
          </RowAction>
        )}
        <RowAction
          onClick={() =>
            onChange(change({ skipped: true }, `${title} is left out of ${formatMonth(month)}`))
          }
        >
          Leave out this month
        </RowAction>
        <DropdownMenuSeparator />
        <RowAction variant="destructive" onClick={() => ask({ name: 'remove', row })}>
          Take out of the plan…
        </RowAction>
      </RowMenu>
    </li>
  );
}

/** The category of a part of other spending. The key of what has none is `none`. */
export const groupName = (names: ReadonlyMap<string, string>, key: string) =>
  key === 'none' ? 'Uncategorised' : (names.get(key) ?? 'A category');

export function OtherSection({ plan, answer, names, ask, onOpen }: SectionProps) {
  const { other, currency } = plan;
  const { groups, estimate, actual, total } = other;
  return (
    <Section
      name="other"
      {...{ total, currency }}
      note={
        estimate
          ? actual !== 0 && (
              <>
                <Money amount={actual} currency={currency} /> is entered already.
              </>
            )
          : 'What no planned item covers, less what came back.'
      }
      action={
        estimate && (
          <Button variant="outline" size="sm" onClick={() => ask({ name: 'estimate', plan })}>
            Change the estimate
          </Button>
        )
      }
    >
      {estimate && <Estimate {...{ estimate, currency, onOpen }} />}
      {groups.length > 0 ? (
        <Rows label={sectionNames.other}>
          {groups.map(({ key, amount, fromGoals, count }) => (
            <li key={key} className="flex flex-wrap items-center gap-x-3 py-2.5">
              <div className="min-w-0 flex-1 basis-40">
                <OpenLines onClick={() => onOpen('other', key)}>{groupName(names, key)}</OpenLines>
                <div className="text-xs text-muted-foreground">
                  {plural(count, 'line')}
                  {fromGoals > 0 && (
                    <>
                      , and <Money amount={fromGoals} currency={currency} /> from a goal
                    </>
                  )}
                </div>
              </div>
              <Money amount={amount} currency={currency} />
            </li>
          ))}
        </Rows>
      ) : (
        !estimate && <Nothing>Nothing else was spent in {formatMonth(answer.month)}.</Nothing>
      )}
    </Section>
  );
}

function Estimate({
  estimate: { mode, average },
  currency,
  onOpen,
}: {
  estimate: NonNullable<MonthPlan['other']['estimate']>;
  currency: Currency;
  onOpen: SectionProps['onOpen'];
}) {
  if (mode === 'none') {
    return <Nothing>Nothing is estimated for the months to come.</Nothing>;
  }
  if (!average) return <Nothing>An amount of your own, for every month to come.</Nothing>;
  const { months, asked, amount, buffer } = average;
  if (amount === null) {
    return (
      <Nothing>
        There is no average yet: your records do not cover one finished month from its first day.
      </Nothing>
    );
  }
  return (
    <div className="space-y-2 px-4 py-3">
      <p>
        <Money amount={amount} currency={currency} /> on average
        {buffer > 0 && (
          <>
            , and <Money amount={buffer} currency={currency} /> on top
          </>
        )}
        . What has an item in this month is not in it.
      </p>
      {months.length < asked && (
        <p className="text-muted-foreground">
          You asked for {asked} months. Your records cover {plural(months.length, 'finished month')}{' '}
          in full.
        </p>
      )}
      <ul aria-label="Months of the average" className="flex flex-wrap gap-x-5 gap-y-1.5">
        {months.map((each) => (
          <li key={each.month}>
            <OpenLines onClick={() => onOpen('average', each.month)}>
              {formatMonth(each.month)}
            </OpenLines>{' '}
            <Money amount={each.amount} currency={currency} className="text-muted-foreground" />
          </li>
        ))}
      </ul>
    </div>
  );
}
