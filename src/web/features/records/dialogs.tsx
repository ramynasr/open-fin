import { useQuery } from '@tanstack/react-query';
import { type ComponentProps, type ReactNode, useRef, useState } from 'react';
import { toast } from 'sonner';
import { none } from '@/shared/filters';
import { isUsed, type Usage } from '@/shared/records';
import { ConfirmDialog } from '@/web/components/confirm-dialog';
import { Field } from '@/web/components/field';
import { FormDialog } from '@/web/components/form-dialog';
import { ErrorState, LoadingState } from '@/web/components/states';
import { Button } from '@/web/components/ui/button';
import { Input } from '@/web/components/ui/input';
import { featureQuery } from '@/web/lib/invalidation';
import { clashIn, type DialogProps, holders, type RecordFeature, useRecordChange } from './changes';
import { describeUsage } from './parts';

/** The words for one record of a feature. */
export const nouns: Record<RecordFeature, string> = {
  categories: 'category',
  tags: 'tag',
  payees: 'payee',
};

export interface TargetPickerProps {
  value: string | null;
  onChange: (id: string) => void;
  'aria-invalid': boolean;
}

interface MergeDialogProps extends DialogProps {
  feature: RecordFeature;
  /** What disappears, or everything selected when one of those stays. */
  names: string[];
  note?: string;
  picker: (props: TargetPickerProps) => ReactNode;
  merge: (toId: string) => Promise<unknown>;
  onMerged?: () => void;
}

/** Asks which record takes over what others are used for. */
export function MergeDialog(props: MergeDialogProps) {
  const { feature, names, note, picker, merge, onMerged, open, onOpenChange } = props;
  const [toId, setToId] = useState<string | null>(null);
  const [isMissing, setIsMissing] = useState(false);
  const noun = nouns[feature];
  const isOne = names.length === 1;
  const change = useRecordChange(feature, () => {
    toast.success(
      isOne ? `${names[0]} is merged` : `${names.length} ${feature} are merged into one`,
    );
    onOpenChange(false);
    onMerged?.();
  });
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={isOne ? `Merge ${names[0]}` : `Merge ${names.length} ${feature}`}
      description={
        isOne
          ? `Everything that uses it moves to another ${noun}, and ${names[0]} disappears. This cannot be undone.`
          : `Everything that uses them moves to the one you keep, and the others disappear. This cannot be undone.`
      }
      submitLabel="Merge"
      pending={change.isPending}
      errors={change.error ? [change.error.message] : []}
      onSubmit={() => (toId ? change.mutate(() => merge(toId)) : setIsMissing(true))}
    >
      {!isOne && <p className="line-clamp-4">{names.join(', ')}</p>}
      <Field
        label={isOne ? 'Merge into' : 'Keep'}
        hint={note}
        error={isMissing && !toId && `Choose a ${noun}`}
      >
        {picker({ value: toId, onChange: setToId, 'aria-invalid': isMissing && !toId })}
      </Field>
    </FormDialog>
  );
}

interface DeleteDialogProps extends DialogProps {
  feature: RecordFeature;
  record: { id: string; name: string };
  usage: () => Promise<Usage>;
  /** What happens besides, for example to the transactions. */
  consequence?: (usage: Usage) => ReactNode;
  /** Asks for a replacement when the record is in use. Its value may be `none`. */
  replacement?: (props: TargetPickerProps, usage: Usage) => ReactNode;
  /** Null leaves what used the record without one. Undefined: nothing was asked. */
  remove: (replacementId?: string | null) => Promise<unknown>;
}

/** Says what uses a record before it is deleted. */
export function DeleteDialog(props: DeleteDialogProps) {
  const { feature, record, consequence, replacement, remove, open, onOpenChange } = props;
  const [chosen, setChosen] = useState<string | null>(null);
  const [isMissing, setIsMissing] = useState(false);
  // The change makes every count out of date at once, while this dialog is still there.
  const isDeleted = useRef(false);
  const { data, isError, refetch, isFetching } = useQuery(
    featureQuery({
      queryKey: [feature, 'usage', record.id],
      dependsOn: holders,
      queryFn: props.usage,
      enabled: () => open && !isDeleted.current,
      gcTime: 0,
    }),
  );
  const change = useRecordChange(feature, () => {
    isDeleted.current = true;
    toast.success(`${record.name} is deleted`);
    onOpenChange(false);
  });
  const needsReplacement = data !== undefined && replacement !== undefined && isUsed(data);

  function submit() {
    if (!data) return;
    if (needsReplacement && !chosen) return setIsMissing(true);
    change.mutate(() => remove(needsReplacement ? (chosen === none ? null : chosen) : undefined));
  }

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Delete ${record.name}?`}
      submitLabel={`Delete ${nouns[feature]}`}
      destructive
      pending={change.isPending}
      errors={change.error ? [change.error.message] : []}
      onSubmit={submit}
    >
      {isError && !isFetching ? (
        <ErrorState title="Its use could not be checked" onRetry={() => refetch()} />
      ) : !data ? (
        <LoadingState label="Checking what uses it" />
      ) : (
        <>
          <p>{describeUsage(data)}</p>
          {needsReplacement && (
            <Field
              label="Use this instead"
              error={isMissing && !chosen && 'Choose what takes its place'}
            >
              {replacement(
                { value: chosen, onChange: setChosen, 'aria-invalid': isMissing && !chosen },
                data,
              )}
            </Field>
          )}
          {consequence?.(data)}
        </>
      )}
    </FormDialog>
  );
}

interface NameFieldProps {
  feature: RecordFeature;
  /** What `Controller` gives. */
  field: ComponentProps<typeof Input>;
  fieldState: { error?: { message?: string } };
  hint?: ReactNode;
  readOnly?: boolean;
  /** Why saving failed. */
  saveError: Error | null;
  /** The record as it is, when it could be merged into the one that has the name. */
  self?: { name: string };
  merge: (toId: string) => Promise<unknown>;
  onMerged: () => void;
}

/** The name in a form. When another record has it, the owner can make the two one. */
export function NameField(props: NameFieldProps) {
  const { feature, field, fieldState, hint, readOnly, saveError, self, merge, onMerged } = props;
  const [isAsking, setIsAsking] = useState(false);
  const change = useRecordChange(feature, onMerged);
  const other = clashIn(saveError);
  const clash = other && (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {(change.error ?? saveError)?.message}
      {self && (
        <Button variant="outline" size="xs" onClick={() => setIsAsking(true)}>
          Merge into {other.name}…
        </Button>
      )}
    </span>
  );
  return (
    <>
      <Field label="Name" hint={hint} error={fieldState.error?.message ?? clash}>
        {(tied) => <Input autoComplete="off" readOnly={readOnly} {...field} {...tied} />}
      </Field>
      <ConfirmDialog
        open={isAsking && !!other}
        onOpenChange={setIsAsking}
        title={`Merge ${self?.name} into ${other?.name}?`}
        description={`Everything that uses ${self?.name} moves to ${other?.name}, and ${self?.name} disappears. This cannot be undone.`}
        confirmLabel="Merge"
        pending={change.isPending}
        onConfirm={() =>
          other && change.mutate(() => merge(other.id), { onSettled: () => setIsAsking(false) })
        }
      />
    </>
  );
}

/** Errors for the top of a form: all but the clash, which shows under the name. */
export const formErrors = (error: Error | null) =>
  error && !clashIn(error) ? [error.message] : [];
