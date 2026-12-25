import { type UseQueryResult, useQuery } from '@tanstack/react-query';
import { useEffect, useId, useState } from 'react';
import type { ManualField } from '@/shared/lists';
import type { RulePreview, RulePreviewRequest, RuleSample } from '@/shared/rules';
import { Money } from '@/web/components/money';
import { ErrorState, LoadingState } from '@/web/components/states';
import { Switch } from '@/web/components/ui/switch';
import { formatDate } from '@/web/lib/date-text';
import { type Lookup, useLookup } from '../transactions/lookup';
import { countTransactions, previewQuery, slowRule } from './queries';
import { describeActions } from './words';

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
  const isCurrent = asked !== null && settled === wanted && !query.isPlaceholderData;
  return { query, current: isCurrent && !query.isFetching ? query.data : undefined };
}

/** The question whether to change what was set by hand as well. */
export function OverwriteSwitch({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-3">
      <Switch
        id={id}
        className="mt-0.5"
        checked={checked}
        onCheckedChange={onChange}
        aria-describedby={`${id}note`}
      />
      <div>
        <label htmlFor={id}>Also replace what you set by hand</label>
        <p id={`${id}note`} className="text-xs text-muted-foreground">
          Notes always stay. Splits are never changed.
        </p>
      </div>
    </div>
  );
}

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
  isOneRule = false,
  nameOf,
}: {
  preview: CurrentPreview;
  isOneRule?: boolean;
  /** Names a rule, for a run of several. */
  nameOf?: (ruleId: string) => string | undefined;
}) {
  const lookup = useLookup();
  const { data, error, isPending, refetch } = query;
  const slow = slowRule(error);
  if (slow !== null) {
    // It would take as long again, so there is nothing to try again.
    return (
      <div role="alert" className="space-y-1 rounded-lg bg-muted px-3 py-2">
        <p className="font-medium">{`${nameOf?.(slow) ?? 'This rule'} takes too long to look through your transactions`}</p>
        <p className="text-muted-foreground">
          Use fewer or shorter patterns, or plain words. An import may leave the rule out as it is.
        </p>
      </div>
    );
  }
  if (error && !data) {
    return (
      <ErrorState
        title="The preview could not load"
        description={error.message}
        onRetry={() => void refetch()}
      />
    );
  }
  if (isPending || !data) return <LoadingState label="Looking for matches" />;
  const { samples } = data;
  return (
    <div aria-busy={!current} className={current ? 'space-y-3' : 'space-y-3 opacity-60'}>
      <Counts preview={data} isOneRule={isOneRule} />
      {samples.length > 0 && (
        <ul aria-label="Some of the matches" className="divide-y rounded-lg border">
          {samples.map((sample) => (
            <Sample key={sample.transactionId} {...{ sample, lookup, nameOf }} />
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
      `${unchanged === 1 ? 'is' : 'are'} like that already${isOneRule ? ', or a rule above decides' : ''}`,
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
const list = new Intl.ListFormat('en-CA', { type: 'conjunction' });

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
  const before = lookup.categories.get(sample.categoryId ?? '')?.name ?? 'Uncategorised';
  const texts = describeActions(changes, lookup).map((text) =>
    text.startsWith('Category: ') && changes.categoryId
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
