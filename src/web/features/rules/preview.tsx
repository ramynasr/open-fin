import { type UseQueryResult, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { ManualField } from '@/shared/lists';
import {
  draftId,
  type RulePreview,
  type RulePreviewRequest,
  type RuleSample,
} from '@/shared/rules';
import { Money } from '@/web/components/money';
import { ErrorState, LoadingState } from '@/web/components/states';
import { formatDate } from '@/web/lib/date-text';
import { categoryText } from '../reports/lines-panel';
import { type Lookup, useLookup } from '../transactions/lookup';
import { countTransactions, previewQuery, rulesQuery, slowRule } from './queries';
import { Toggle } from './toggle';
import { describeActions, ruleTitle } from './words';

const list = new Intl.ListFormat('en-CA', { type: 'conjunction' });

/** The text as it was once it stopped changing for a moment. */
function useSettled(text: string): string {
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(text), 300);
    return () => clearTimeout(timer);
  }, [text]);
  return settled;
}

export interface CurrentPreview {
  query: UseQueryResult<RulePreview>;
  /** The preview of exactly what was asked for, or undefined until it is there. */
  current: RulePreview | undefined;
}

/** What a run would do. Null asks for nothing, for example while a form is not filled in. */
export function useRulePreview(request: RulePreviewRequest | null): CurrentPreview {
  const wanted = JSON.stringify(request);
  const settled = useSettled(wanted);
  const asked: RulePreviewRequest | null = JSON.parse(settled);
  const query = useQuery({
    ...previewQuery(asked ?? {}),
    // Also not while a dialog fades out, whose changes make every preview out of date.
    enabled: asked !== null && request !== null,
  });
  const isSettled = asked !== null && settled === wanted;
  // One that could not be made anew still has the data of before.
  const isCurrent = isSettled && query.isSuccess && !query.isPlaceholderData && !query.isFetching;
  return { query, current: isCurrent ? query.data : undefined };
}

/** The question whether to change what was set by hand as well. */
export const OverwriteSwitch = (props: { checked: boolean; onChange: (on: boolean) => void }) => (
  <Toggle
    label="Also replace what you set by hand"
    hint="Notes always stay. Splits are never changed."
    {...props}
  />
);

/** Takes the place of a preview that is out of date, until the owner asks for the one of now. */
export const OutdatedNote = () => (
  <p role="alert" className="rounded-lg bg-muted px-3 py-2">
    Your transactions or rules have changed since this preview, so none was changed now. Preview
    again to see what the run would do.
  </p>
);

/** How many transactions a run finds, what it does with them, and some of them. */
export function PreviewPanel({
  preview: { query, current },
  ruleId,
}: {
  preview: CurrentPreview;
  /** The one rule it is about, or `draftId`. Left out for all of them. */
  ruleId?: string;
}) {
  const lookup = useLookup();
  const { data: rules = [] } = useQuery(rulesQuery);
  const nameOf = (id: string) => {
    const rule = rules.find((rule) => rule.id === id);
    return rule && `“${ruleTitle(rule, lookup)}”`;
  };
  const { data, error, isPending, isFetching, refetch } = query;
  const isThis = (id: string) => id === ruleId || id === draftId;
  const slow = slowRule(error);
  if (slow !== null) {
    // It would take as long again, so there is nothing to try again.
    return (
      <div role="alert" className="space-y-1 rounded-lg bg-muted px-3 py-2">
        <p className="font-medium">{`${isThis(slow) ? 'This rule' : (nameOf(slow) ?? 'Another rule')} takes too long to look through your transactions`}</p>
        <p className="text-muted-foreground">
          Use fewer or shorter patterns, or plain words. An import may leave the rule out as it is.
        </p>
      </div>
    );
  }
  // Also when there is one of before, which nothing can be done with.
  if (error && !isFetching) {
    return (
      <ErrorState
        title="The preview could not load"
        description={error.message}
        onRetry={() => void refetch()}
      />
    );
  }
  if (isPending || !data) return <LoadingState label="Looking for matches" />;
  const { samples, slowRuleIds } = data;
  const left = slowRuleIds.map((id) => nameOf(id) ?? 'Another rule');
  return (
    <div aria-busy={!current} className={current ? 'space-y-3' : 'space-y-3 opacity-60'}>
      {left.length > 0 && (
        <p role="status" className="rounded-lg bg-muted px-3 py-2">
          {`${list.format(left)} ${left.length === 1 ? 'takes' : 'take'} too long to look through your transactions, so ${left.length === 1 ? 'it is' : 'they are'} left out here. An import may leave ${left.length === 1 ? 'it' : 'them'} out too. Use fewer or shorter patterns there, or plain words.`}
        </p>
      )}
      <Counts preview={data} isOneRule={ruleId !== undefined} />
      {samples.length > 0 && (
        <ul aria-label="Some of the matches" className="divide-y rounded-lg border">
          {samples.map((sample) => (
            <Sample
              key={sample.transactionId}
              {...{ sample, lookup }}
              nameOf={ruleId === undefined ? nameOf : undefined}
            />
          ))}
        </ul>
      )}
      {samples.length < data.matched && samples.length > 0 && (
        <p className="text-xs text-muted-foreground">
          These are {samples.length} of {data.matched.toLocaleString('en-CA')} matches.
        </p>
      )}
    </div>
  );
}

function Counts({ preview, isOneRule }: { preview: RulePreview; isOneRule: boolean }) {
  const { matched, changed, partly, kept, unchanged } = preview;
  if (matched === 0) return <p role="status">No transaction so far matches.</p>;
  const details = [
    [changed, 'would change'],
    [partly, 'of those would keep something you set by hand'],
    [kept, kept === 1 ? 'stays as you set it' : 'stay as you set them'],
    [
      unchanged,
      // Those that are like that already or have another note, and transfers that keep their category.
      `${unchanged === 1 ? 'needs' : 'need'} no change${isOneRule ? ', or a rule above decides' : ''}`,
    ],
  ] as const;
  return (
    <div role="status">
      <p className="font-medium">{`${countTransactions(matched)} ${matched === 1 ? 'matches' : 'match'}`}</p>
      <ul className="flex flex-wrap gap-x-4 text-muted-foreground">
        {details.map(
          ([count, text]) =>
            count > 0 && <li key={text}>{`${count.toLocaleString('en-CA')} ${text}`}</li>,
        )}
      </ul>
    </div>
  );
}

const fieldNames: Record<ManualField, string> = {
  payee: 'payee',
  category: 'category',
  tags: 'tags',
  notes: 'notes',
  excludeFromPlan: 'place in the plan',
  excludeFromReports: 'place in reports',
  reviewed: 'review',
};

function Sample({
  sample,
  lookup,
  nameOf,
}: {
  sample: RuleSample;
  lookup: Lookup;
  nameOf?: (ruleId: string) => string | undefined;
}) {
  const { changes, kept, by } = sample;
  const { tags = {}, ...fields } = by;
  const deciders = [...new Set([...Object.values(fields), ...Object.values(tags)])];
  const names = nameOf ? deciders.flatMap((id) => nameOf(id) ?? []) : [];
  const categoryNames = new Map(
    Array.from(lookup.categories.values(), ({ id, name }) => [id, name]),
  );
  const before = categoryText(categoryNames, sample.categoryId);
  const texts = describeActions(changes, lookup).map((text) =>
    before && text.startsWith('Category: ') && changes.categoryId
      ? `Category: ${before} → ${text.slice('Category: '.length)}`
      : text,
  );
  return (
    <li className="space-y-0.5 px-3 py-2">
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 truncate font-medium">
          {sample.payeeName ?? sample.originalDescription ?? 'No payee'}
        </span>
        <Money amount={sample.amount} currency={sample.currency} tone="direction" />
      </div>
      <p
        className="truncate text-xs text-muted-foreground"
        title={sample.originalDescription ?? ''}
      >
        {[
          formatDate(sample.date),
          lookup.accounts.get(sample.accountId)?.name,
          sample.originalDescription,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {texts.length > 0 ? (
        <p className="break-words text-xs">
          {texts.join(' · ')}
          {names.length > 0 && (
            <span className="text-muted-foreground"> (by {list.format(names)})</span>
          )}
        </p>
      ) : (
        kept.length === 0 && <p className="text-xs text-muted-foreground">Nothing to change</p>
      )}
      {kept.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Set by hand, so it stays: {list.format(kept.map((field) => fieldNames[field]))}
        </p>
      )}
    </li>
  );
}
