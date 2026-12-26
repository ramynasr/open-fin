import { useQuery } from '@tanstack/react-query';
import { SlidersHorizontal } from 'lucide-react';
import { Fragment, type ReactNode, useId } from 'react';
import { currencies } from '@/shared/money';
import type { FieldValue, NoticeField, NoticeKindSettings } from '@/shared/notifications';
import { Money } from '@/web/components/money';
import { PageShell } from '@/web/components/page-shell';
import { ErrorState, LoadingState } from '@/web/components/states';
import { Button } from '@/web/components/ui/button';
import { Switch } from '@/web/components/ui/switch';
import { useReference } from '@/web/lib/reference';
import { findPage, useKeptFocus } from '../accounts/use-kept-focus';
import { useDialogs } from '../records/changes';
import { KindForm, unitOf } from './kind-form';
import { noticeSettingsQuery, useKindUpdate, usePause } from './queries';

export function NoticeSettingsPage() {
  const { data, isError, refetch } = useQuery(noticeSettingsQuery);
  const { shown, key, open, props } = useDialogs<NoticeKindSettings>();
  const pause = usePause();
  // For the button that goes once the settings are here again.
  const keepsFocus = useKeptFocus([isError], findPage);

  return (
    <PageShell
      title="Notification settings"
      description="What Open Fin tells you about, and from which amount. It does so in the app only."
    >
      {data ? (
        <div className="max-w-3xl space-y-6">
          {isError && (
            <div
              role="alert"
              {...keepsFocus}
              className="flex flex-wrap items-center gap-3 text-destructive"
            >
              These settings could not be refreshed, so they may be out of date.
              <Button variant="outline" size="sm" onClick={() => void refetch()}>
                Try again
              </Button>
            </div>
          )}
          <SwitchRow
            name="Pause all notifications"
            summary="While this is on, nothing new is added. You are not told afterwards what happened in the meantime."
            isOn={data.isPaused}
            isSaving={pause.isPending}
            onChange={(isPaused) => pause.mutate(isPaused)}
          />
          <section className="space-y-2">
            <h2 className="text-base">What you hear about</h2>
            <p className="max-w-prose text-muted-foreground">
              Each starts from how things are when it is switched on: you are told what comes after
              that, never what was already so. A new setting holds as soon as you save it, also for
              what was added in the days it looks back. Transactions from before those days count as
              history, so importing old statements does not fill the list.
            </p>
            <ul className="divide-y">
              {data.kinds.map((kind) => (
                <KindRow key={kind.id} kind={kind} onEdit={() => open(kind)} />
              ))}
            </ul>
            <p className="text-xs text-muted-foreground">
              At most 20 of a kind are told at once, and one more sums up the rest for each
              currency, so that many of one kind never hide another. Notifications are kept for 90
              days, and the newest 500 also longer.
            </p>
          </section>
        </div>
      ) : isError ? (
        <ErrorState
          title="The notification settings could not load"
          onRetry={() => void refetch()}
        />
      ) : (
        <LoadingState label="Loading the notification settings" />
      )}
      {shown && <KindForm key={key} kind={shown} {...props} />}
    </PageShell>
  );
}

function KindRow({ kind, onEdit }: { kind: NoticeKindSettings; onEdit: () => void }) {
  const update = useKindUpdate();
  const fields = Object.entries(kind.fields);
  return (
    <li>
      <SwitchRow
        name={kind.name}
        summary={kind.summary}
        isOn={kind.isOn}
        isSaving={update.isPending}
        onChange={(isOn) => update.mutate({ kind: kind.id, json: { isOn } })}
      >
        {watchesNothing(kind) && (
          <p className="max-w-prose text-destructive">
            None of the chosen accounts is there any more, so this tells you nothing. Choose others.
          </p>
        )}
        {fields.length > 0 && (
          <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
            <dl className="min-w-0 space-y-0.5">
              {fields.map(([name, field]) => (
                <div key={name} className="flex flex-wrap gap-x-1.5">
                  <dt className="text-muted-foreground">{field.label}:</dt>
                  <dd className="min-w-0 wrap-anywhere">
                    <SettingWords
                      field={field}
                      value={kind.settings[name] ?? null}
                      missing={kind.missingAccounts}
                    />
                  </dd>
                </div>
              ))}
            </dl>
            <Button
              variant="outline"
              className="ml-auto max-md:h-11"
              aria-label={`Change ${kind.name}`}
              onClick={onEdit}
            >
              <SlidersHorizontal aria-hidden /> Change
            </Button>
          </div>
        )}
      </SwitchRow>
    </li>
  );
}

/** Whether all accounts that were chosen for a setting were deleted. */
const watchesNothing = ({ fields, settings, missingAccounts }: NoticeKindSettings) =>
  Object.entries(fields).some(([name, { type }]) => {
    const chosen = type === 'accounts' ? (settings[name] as string[] | null) : null;
    return chosen?.every((id) => missingAccounts.includes(id));
  });

interface SwitchRowProps {
  name: string;
  summary: string;
  isOn: boolean;
  isSaving: boolean;
  onChange: (isOn: boolean) => void;
  children?: ReactNode;
}

/** The switch moves once the server has it, and until then it says that it is being saved. */
function SwitchRow({ name, summary, isOn, isSaving, onChange, children }: SwitchRowProps) {
  const id = useId();
  return (
    <div className="space-y-3 py-4">
      <div className="flex items-start justify-between gap-6">
        <div className="min-w-0 space-y-0.5">
          <label htmlFor={id} className="font-medium">
            {name}
          </label>
          <p id={`${id}summary`} className="max-w-prose text-muted-foreground">
            {summary}
          </p>
        </div>
        <div className="flex items-center gap-2 pt-0.5">
          <span role="status" className="text-xs text-muted-foreground">
            {isSaving ? 'Saving…' : isOn ? 'On' : 'Off'}
          </span>
          <Switch
            id={id}
            aria-describedby={`${id}summary`}
            checked={isOn}
            // Not disabled, which would take the focus away from it.
            readOnly={isSaving}
            onCheckedChange={onChange}
          />
        </div>
      </div>
      {children}
    </div>
  );
}

interface SettingWordsProps {
  field: NoticeField;
  value: FieldValue;
  /** Accounts that were deleted since they were chosen. */
  missing: string[];
}

/** A setting as the owner would say it. */
function SettingWords({ field, value, missing }: SettingWordsProps) {
  const { data } = useReference();
  if (field.type === 'amounts') {
    const amounts = value as Record<string, number>;
    return currencies.map((currency, index) => (
      <Fragment key={currency}>
        {index > 0 && ' or '}
        <Money amount={amounts[currency] ?? 0} currency={currency} />
      </Fragment>
    ));
  }
  if (field.type === 'number') {
    const unit = unitOf(field, value as number);
    const gap = unit.startsWith('%') ? '' : ' ';
    return `${(value as number).toLocaleString('en-CA')}${gap}${unit}`;
  }
  if (value === null) return 'All that hold money';
  const chosen = value as string[];
  const isLeft = chosen.filter((id) => !missing.includes(id));
  const gone = chosen.length - isLeft.length;
  const names = isLeft.map(
    // Until the names are here there is nothing to say about them.
    (id) => data?.accounts.find((account) => account.id === id)?.name ?? '…',
  );
  if (gone > 0) names.push(gone === 1 ? 'a deleted account' : `${gone} deleted accounts`);
  return names.join(', ');
}
