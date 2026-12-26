import { useQuery } from '@tanstack/react-query';
import { type ComponentProps, type ReactNode, type Ref, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { none } from '@/shared/filters';
import { isSameName } from '@/shared/names';
import { isUsed, type Usage } from '@/shared/records';
import { ConfirmDialog } from '@/web/components/confirm-dialog';
import { Field } from '@/web/components/field';
import { FormDialog } from '@/web/components/form-dialog';
import { ErrorState, LoadingState } from '@/web/components/states';
import { Button } from '@/web/components/ui/button';
import { Input } from '@/web/components/ui/input';
import { ApiError } from '@/web/lib/api';
import { featureQuery } from '@/web/lib/invalidation';
import { plural } from '@/web/lib/plural';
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
  /** The button of the picker, which gets the focus. */
  ref: Ref<HTMLButtonElement>;
  'aria-invalid': boolean;
}

interface MergeDialogProps extends DialogProps {
  feature: RecordFeature;
  /** What disappears, or everything selected when one of those stays. */
  names: string[];
  note?: string;
  picker: (props: TargetPickerProps) => ReactNode;
  merge: (toId: string) => Promise<unknown>;
  onMerged?: (toId: string) => void;
}

/** Asks which record takes over what others are used for. */
export function MergeDialog(props: MergeDialogProps) {
  const { feature, names, note, picker, merge, onMerged, open, onOpenChange } = props;
  const [toId, setToId] = useState<string | null>(null);
  const [isMissing, setIsMissing] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const noun = nouns[feature];
  const isOne = names.length === 1;
  const change = useRecordChange(feature, () => {
    toast.success(
      isOne ? `${names[0]} is merged` : `${names.length} ${feature} are merged into one`,
    );
    onOpenChange(false);
    if (toId) onMerged?.(toId);
  });

  function submit() {
    if (toId) return change.mutate(() => merge(toId));
    setIsMissing(true);
    button.current?.focus();
  }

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
      onSubmit={submit}
    >
      {!isOne && <p className="line-clamp-4">{names.join(', ')}</p>}
      <Field
        label={isOne ? 'Merge into' : 'Keep'}
        hint={note}
        error={isMissing && !toId && `Choose a ${noun}`}
      >
        {picker({
          value: toId,
          onChange: setToId,
          ref: button,
          'aria-invalid': isMissing && !toId,
        })}
      </Field>
    </FormDialog>
  );
}

interface DeleteDialogProps extends DialogProps {
  feature: RecordFeature;
  record: { id: string; name: string };
  usage: () => Promise<Usage>;
  /** What happens besides, for example to the transactions. Also gets what is chosen so far. */
  consequence?: (usage: Usage, replacementId: string | null) => ReactNode;
  /** Asks for a replacement when the record is in use. Its value may be `none`. */
  replacement?: (props: TargetPickerProps, usage: Usage) => ReactNode;
  /** Null leaves what used the record without one. Undefined: nothing was asked. `told` is what was shown. */
  remove: (replacementId: string | null | undefined, told: Usage) => Promise<unknown>;
  onDeleted?: (replacementId?: string | null) => void;
}

/** Says what uses a record before it is deleted. */
export function DeleteDialog(props: DeleteDialogProps) {
  const { feature, record, consequence, replacement, remove, open, onOpenChange } = props;
  const [chosen, setChosen] = useState<string | null>(null);
  const [isMissing, setIsMissing] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  // The change makes every count out of date at once, while this dialog is still there.
  const isDeleted = useRef(false);
  const { data, isError, failureCount, refetch, isFetching } = useQuery(
    featureQuery({
      queryKey: [feature, 'usage', record.id],
      dependsOn: holders,
      queryFn: props.usage,
      enabled: () => open && !isDeleted.current,
      gcTime: 0,
    }),
  );
  // An earlier answer stays when a later check fails, or while that is tried again.
  const known = isError || failureCount > 0 ? undefined : data;
  const change = useRecordChange(feature, () => {
    isDeleted.current = true;
    toast.success(`${record.name} is deleted`);
    onOpenChange(false);
    props.onDeleted?.(replacementId);
  });
  const needsReplacement = data !== undefined && replacement !== undefined && isUsed(data);
  const replacementId = needsReplacement ? (chosen === none ? null : chosen) : undefined;
  // It only appears once the dialog knows what uses the record, and until then Cancel has the focus.
  useEffect(() => {
    if (needsReplacement) button.current?.focus();
  }, [needsReplacement]);

  function submit() {
    if (needsReplacement && !chosen) {
      setIsMissing(true);
      button.current?.focus();
    } else if (known) {
      // It can be refused because something uses it by now, which the dialog then says.
      change.mutate(() => remove(replacementId, known), {
        onError: (error) => error instanceof ApiError && error.code === 'in_use' && refetch(),
      });
    }
  }

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Delete ${record.name}?`}
      submitLabel={`Delete ${nouns[feature]}`}
      destructive
      pending={change.isPending}
      submitDisabled={!known}
      errors={change.error ? [change.error.message] : []}
      onSubmit={submit}
    >
      {isError && !isFetching ? (
        <ErrorState title="Its use could not be checked" onRetry={() => refetch()} />
      ) : !known ? (
        <LoadingState label="Checking what uses it" />
      ) : (
        <>
          <p>{describeUsage(known)}</p>
          {needsReplacement && (
            <Field
              label="Use this instead"
              error={isMissing && !chosen && 'Choose what takes its place'}
            >
              {replacement(
                {
                  value: chosen,
                  onChange: setChosen,
                  ref: button,
                  'aria-invalid': isMissing && !chosen,
                },
                known,
              )}
            </Field>
          )}
          {consequence?.(known, chosen)}
        </>
      )}
    </FormDialog>
  );
}

/** What a deletion means for the transactions in the bin that have the record: how they come back. */
export const comesBack = (count: number, how: string) =>
  `${plural(count, 'transaction')} in the bin ${count === 1 ? 'comes' : 'come'} back ${how} if you restore ${count === 1 ? 'it' : 'them'}.`;

/** What the owner was told of the records in a selection. */
export interface ToldOfMany {
  /** Those that something else than a transaction uses, or one in the bin. */
  usedIds: string[];
  /** How many transactions in the bin have one of them. */
  inBin: number;
}

interface DeleteManyDialogProps extends DialogProps {
  feature: Exclude<RecordFeature, 'categories'>;
  /** None of them has a transaction. */
  records: {
    id: string;
    name: string;
    isUsed?: boolean;
    inBin?: number;
    defaultCategoryId?: string | null;
  }[];
  /** They are all that nothing uses, and nobody chose them one by one. */
  isUnused: boolean;
  remove: (ids: string[], told: ToldOfMany) => Promise<unknown>;
  /** The records are not as the dialog has them any more. */
  onRefused: () => void;
  onDeleted: (ids: string[]) => void;
}

/** Asks before several records without transactions are deleted. */
export function DeleteManyDialog(props: DeleteManyDialogProps) {
  const { feature, records, isUnused, remove, onRefused, onDeleted, open, onOpenChange } = props;
  const ids = records.map(({ id }) => id);
  const noun = nouns[feature];
  const all = plural(records.length, noun);
  const usedIds = records.filter(({ isUsed }) => isUsed).map(({ id }) => id);
  const used = usedIds.length;
  const inBin = records.reduce((sum, record) => sum + (record.inBin ?? 0), 0);
  const filing = records.filter(({ defaultCategoryId }) => defaultCategoryId).length;
  /** For example "2 of them have". */
  const some = (count: number, one: string, many: string) =>
    records.length === 1
      ? `It ${one}`
      : `${count.toLocaleString('en-CA')} of them ${count === 1 ? one : many}`;
  const change = useRecordChange(feature, () => {
    toast.success(`${all} ${records.length === 1 ? 'is' : 'are'} deleted`);
    onOpenChange(false);
    onDeleted(ids);
  });
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Delete ${isUnused ? plural(records.length, `unused ${noun}`) : all}?`}
      submitLabel={`Delete ${all}`}
      destructive
      pending={change.isPending}
      errors={change.error ? [change.error.message] : []}
      submitDisabled={records.length === 0}
      onSubmit={() => change.mutate(() => remove(ids, { usedIds, inBin }), { onError: onRefused })}
    >
      <p className="line-clamp-4 wrap-anywhere">{records.map(({ name }) => name).join(', ')}</p>
      {used > 0 && (
        <p>
          {some(used, 'is', 'are')} still used elsewhere, for example by a rule, something recurring
          or a transaction in the bin, which goes on without a {noun}.
        </p>
      )}
      {inBin > 0 && <p>{comesBack(inBin, `without a ${noun}`)}</p>}
      {filing > 0 && <p>{some(filing, 'has', 'have')} a default category, which goes too.</p>}
      <p>
        {used === 0 && `Nothing uses ${records.length === 1 ? 'it' : 'them'}. `}This cannot be
        undone.
      </p>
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
  /** Whether anything else in the form was changed. A merge leaves that out. */
  hasOtherChanges?: boolean;
  /** What else a merge means for the record that is kept. */
  mergeNote?: (kept: string) => string;
  merge: (toId: string) => Promise<unknown>;
  onMerged: (toId: string) => void;
}

/** The name in a form. When another record has it, the owner can make the two one. */
export function NameField(props: NameFieldProps) {
  const { feature, field, fieldState, hint, readOnly, saveError, self, merge, onMerged } = props;
  const [isAsking, setIsAsking] = useState(false);
  /** Why merging failed, and the clash it was meant to solve. */
  const [refusal, setRefusal] = useState<{ message: string; clash: Error | null } | null>(null);
  const other = clashIn(saveError);
  const change = useRecordChange(feature, () => other && onMerged(other.id));
  // It is about that name, and says nothing of another one that was typed since.
  const isSent = other && isSameName(String(field.value), other.name);
  const clash = isSent && (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {(refusal?.clash === saveError ? refusal : saveError)?.message}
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
        description={
          <>
            Everything that uses {self?.name} moves to {other?.name}, and {self?.name} disappears.
            {other && props.mergeNote && ` ${props.mergeNote(other.name)}`}
            {props.hasOtherChanges && ' Your other changes are not kept.'} This cannot be undone.
          </>
        }
        confirmLabel="Merge"
        pending={change.isPending}
        onConfirm={() =>
          other &&
          change.mutate(() => merge(other.id), {
            onError: ({ message }) => setRefusal({ message, clash: saveError }),
            onSettled: () => setIsAsking(false),
          })
        }
      />
    </>
  );
}

/** Errors for the top of a form: all but the clash, which shows under the name. */
export const formErrors = (error: Error | null) =>
  error && !clashIn(error) ? [error.message] : [];
