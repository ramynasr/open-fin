import { type ReactNode, useId } from 'react';
import { RadioTiles } from './radio-tiles';
import { ErrorState, LoadingState } from './states';

export interface Choice {
  value: string;
  /** Its name for screen readers starts with this, and ends in the account and the amount. */
  label: string;
  title: ReactNode;
  detail: string;
  /** Of a transaction. */
  account?: string;
  amount: ReactNode;
}

export interface ChoicesProps {
  label: string;
  source: { isPending: boolean; error: Error | null; refetch: () => unknown };
  choices: Choice[];
  empty: string;
  value: string | null;
  onChange: (value: string) => void;
}

/** What can be linked, one row each, of which one is chosen. */
export function Choices({ label, source, choices, empty, value, onChange }: ChoicesProps) {
  const id = useId();
  if (source.isPending) return <LoadingState />;
  if (source.error && choices.length === 0) {
    return (
      <ErrorState
        title="The list could not load"
        description={source.error.message}
        onRetry={() => void source.refetch()}
      />
    );
  }
  if (choices.length === 0) return <p className="text-muted-foreground">{empty}</p>;
  return (
    <RadioTiles
      label={label}
      value={value}
      onChange={onChange}
      className="grid grid-cols-1 gap-1"
      tileClassName="flex rounded-lg border px-3 py-2 hover:bg-muted has-checked:border-primary has-checked:bg-primary/10 has-focus-visible:ring-inset"
      options={choices.map(({ value, label, title, detail, account, amount }) => {
        const accountId = `${id}${value}account`;
        const amountId = `${id}${value}amount`;
        return {
          value,
          label,
          // Two of one name on one day differ in these only.
          alsoNamedBy: account === undefined ? amountId : `${accountId} ${amountId}`,
          content: (
            <span className="flex w-full min-w-0 items-center justify-between gap-3">
              <span className="min-w-0">
                <span className="block truncate font-medium">{title}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {detail}
                  {account !== undefined && (
                    <>
                      {' · '}
                      <span id={accountId}>{account}</span>
                    </>
                  )}
                </span>
              </span>
              <span id={amountId}>{amount}</span>
            </span>
          ),
        };
      })}
    />
  );
}
