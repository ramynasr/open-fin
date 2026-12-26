import { cn } from 'cn';
import { Check, Equal, Plus, SlidersHorizontal, Trash2, Undo2 } from 'lucide-react';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import {
  Controller,
  type UseFormReturn,
  useFieldArray,
  useFormState,
  useWatch,
} from 'react-hook-form';
import { none } from '@/shared/filters';
import { type ExclusionField, exclusionFields } from '@/shared/lists';
import type { Currency } from '@/shared/money';
import { restOf, shareRest, withRest } from '@/shared/splits';
import { mostParts, type TransferLink } from '@/shared/transactions';
import { CategoryPicker } from '@/web/components/category-picker';
import { EditButton } from '@/web/components/edit-button';
import { Field } from '@/web/components/field';
import { Money } from '@/web/components/money';
import { type Direction, MoneyInput } from '@/web/components/money-input';
import { TagPicker } from '@/web/components/tag-picker';
import { Button } from '@/web/components/ui/button';
import { Input } from '@/web/components/ui/input';
import { Switch } from '@/web/components/ui/switch';
import { useCreateTag } from '../tags/api';
import { LinkedNote } from '../transfers/linked-note';
import { type PartLine, TransferFields, usePartLines } from '../transfers/transfer-fields';
import { fittingCategory, noTransfer } from '../transfers/transfer-values';
import { useLookup } from './lookup';
import { emptyPart, type PartValues, sidesOfParts } from './split-values';

/** The part of the form that the editor needs. */
export interface SplitForm {
  amount: number | null;
  accountId: string | null;
  date: string | null;
  parts: PartValues[];
}

interface SplitEditorProps {
  form: Pick<UseFormReturn<SplitForm>, 'control' | 'setValue' | 'getValues' | 'setFocus'>;
  currency: Currency;
  /** Whether the whole is money out or in, also while it has no amount. */
  direction: Direction;
  /** The other side of the transfer that a stored part belongs to. */
  linkOf: (partId: string) => TransferLink | null | undefined;
  onUnlinked: (link: TransferLink) => void;
  onOpenOther: (transactionId: string) => void;
  /** The owner tried to save while the parts did not add up. */
  isRefused: boolean;
  onRemoveSplit: () => void;
}

const exclusionLabels: Record<ExclusionField, string> = {
  excludeFromPlan: 'Leave this part out of the plan',
  excludeFromReports: 'Leave this part out of reports',
};

/** The parts of a split, each with a category and an amount, and what is left to assign. */
export function SplitEditor({
  form: { control, setValue, getValues, setFocus },
  currency,
  direction,
  linkOf,
  onUnlinked,
  onOpenOther,
  isRefused,
  onRemoveSplit,
}: SplitEditorProps) {
  const headingId = useId();
  const listRef = useRef<HTMLUListElement>(null);
  const { fields, append, remove } = useFieldArray({ control, name: 'parts', keyName: 'key' });
  const [amount, parts, accountId, date] = useWatch({
    control,
    name: ['amount', 'parts', 'accountId', 'date'],
  });
  const amounts = parts.map((part) => part.amount);
  const lines = usePartLines(sidesOfParts({ accountId, date, parts }));
  const isSmallest = fields.length <= 2;
  const isLargest = fields.length >= mostParts;
  const isLinked = parts.some(({ partId }) => partId && linkOf(partId));

  // The button that removed a part is gone with it, so the next one gets the focus.
  const focusAfter = useRef<number | null>(null);
  useEffect(() => {
    if (focusAfter.current === null) return;
    const buttons = listRef.current?.querySelectorAll<HTMLElement>('[data-part-category] button');
    buttons?.[Math.min(focusAfter.current, fields.length - 1)]?.focus();
    focusAfter.current = null;
  }, [fields.length]);

  const setAmount = (index: number, value: number | null) =>
    setValue(`parts.${index}.amount`, value, { shouldDirty: true, shouldValidate: true });
  const focusAmount = (index: number) =>
    listRef.current?.querySelectorAll<HTMLElement>('[data-part-amount] input')[index]?.focus();

  function share() {
    const { amount, parts } = getValues();
    if (amount === null) return;
    const before = parts.map((part) => part.amount);
    const after = shareRest(amount, before);
    for (const [index, value] of after.entries()) {
      if (value !== before[index]) setAmount(index, value);
    }
    focusAmount(before.indexOf(null));
  }

  return (
    // biome-ignore lint/a11y/useSemanticElements: a legend cannot sit beside a button
    <div role="group" aria-labelledby={headingId} className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span id={headingId} className="font-medium">
          Parts
        </span>
        <EditButton
          variant="ghost"
          size="sm"
          disabled={isLinked}
          aria-describedby={isLinked ? `${headingId}linked` : undefined}
          onClick={onRemoveSplit}
        >
          <Undo2 aria-hidden />
          Remove the split
        </EditButton>
      </div>
      {isLinked && (
        <p id={`${headingId}linked`} className="text-xs text-muted-foreground">
          A part is linked to a transfer. Unlink that first to remove the split.
        </p>
      )}
      <div className="rounded-lg border">
        <ul ref={listRef} aria-label="Parts" className="divide-y">
          {fields.map(({ key, partId }, index) => (
            <Part
              key={key}
              control={control}
              setValue={setValue}
              index={index}
              currency={currency}
              direction={direction}
              link={partId ? linkOf(partId) : null}
              onUnlinked={onUnlinked}
              onOpenOther={onOpenOther}
              line={lines[index]}
              rest={amount === null ? null : withRest(amount, amounts, index)}
              onTakeRest={(value) => {
                setAmount(index, value);
                focusAmount(index);
              }}
              onRemove={
                isSmallest
                  ? undefined
                  : () => {
                      focusAfter.current = index;
                      remove(index);
                    }
              }
            />
          ))}
        </ul>
        <div className="space-y-2 rounded-b-lg border-t bg-muted/40 px-3 py-2.5">
          <Rest amount={amount} amounts={amounts} currency={currency} isRefused={isRefused} />
          <div className="flex flex-wrap gap-2">
            <EditButton
              variant="outline"
              size="sm"
              disabled={isLargest}
              onClick={() =>
                append(emptyPart(), { focusName: `parts.${fields.length}.categoryId` })
              }
            >
              <Plus aria-hidden />
              Add a part
            </EditButton>
            <RestActions
              amount={amount}
              amounts={amounts}
              currency={currency}
              direction={direction}
              onShare={share}
              onChangeAmount={(sum) => {
                setValue('amount', sum, { shouldDirty: true, shouldValidate: true });
                // The button goes with the difference.
                setFocus('amount');
              }}
            />
          </div>
          {isLargest && (
            <p className="text-muted-foreground">A split has at most {mostParts} parts.</p>
          )}
        </div>
      </div>
    </div>
  );
}

/** Says whether the parts add up. */
function Rest({
  amount,
  amounts,
  currency,
  isRefused,
}: {
  amount: number | null;
  amounts: (number | null)[];
  currency: Currency;
  isRefused: boolean;
}) {
  const rest = amount === null ? null : restOf(amount, amounts);
  let text: ReactNode;
  if (amount === null || rest === null) text = 'Enter the amount above to see what is left.';
  else if (rest === 0) {
    text = (
      <>
        <Check aria-hidden className="size-4 text-money-in" />
        <span>
          The parts add up to <Money amount={amount} currency={currency} />
        </span>
      </>
    );
  } else {
    const size = <Money amount={Math.abs(rest)} currency={currency} sign="never" />;
    const isLeft = amount === 0 ? false : rest < 0 === amount < 0;
    text = isLeft ? (
      <span>
        <b className="font-semibold">{size}</b> left to assign
      </span>
    ) : (
      <span>
        <b className="font-semibold">{size}</b> too much in the parts
      </span>
    );
  }
  return (
    <p
      role={isRefused && rest !== 0 ? 'alert' : 'status'}
      className={cn('flex items-center gap-1.5', isRefused && rest !== 0 && 'text-destructive')}
    >
      {text}
    </p>
  );
}

function RestActions({
  amount,
  amounts,
  currency,
  direction,
  onShare,
  onChangeAmount,
}: {
  amount: number | null;
  amounts: (number | null)[];
  currency: Currency;
  direction: Direction;
  onShare: () => void;
  onChangeAmount: (sum: number) => void;
}) {
  const warningId = useId();
  const empty = amounts.filter((part) => part === null).length;
  const sum = -restOf(0, amounts);
  if (sum === amount) return null;
  if (empty > 0) {
    return (
      amount !== null && (
        <EditButton variant="outline" size="sm" onClick={onShare}>
          <Equal aria-hidden />
          {empty === 1 ? 'Put the rest in the empty part' : `Share the rest among ${empty} parts`}
        </EditButton>
      )
    );
  }
  const turnsTo = sum > 0 ? 'in' : 'out';
  const isTurned = sum !== 0 && turnsTo !== direction;
  return (
    <>
      <EditButton
        variant="outline"
        size="sm"
        aria-describedby={isTurned ? warningId : undefined}
        onClick={() => onChangeAmount(sum)}
      >
        <span>
          Make the amount <Money amount={sum} currency={currency} />
        </span>
      </EditButton>
      {isTurned && (
        <p id={warningId} className="basis-full">
          This turns money {direction} into money {turnsTo}.
        </p>
      )}
    </>
  );
}

interface PartProps
  extends Pick<SplitEditorProps['form'], 'control' | 'setValue'>,
    Pick<SplitEditorProps, 'onUnlinked' | 'onOpenOther'> {
  index: number;
  currency: Currency;
  /** That of the whole, and so of an amount typed without a sign. */
  direction: Direction;
  link: TransferLink | null | undefined;
  /** What is there already and will be its other side. */
  line: PartLine | undefined;
  /** What its amount would be with the rest on top. Null when there is nothing to add. */
  rest: number | null;
  onTakeRest: (amount: number) => void;
  /** Left out when a split cannot do without it. */
  onRemove?: () => void;
}

function Part({
  control,
  setValue,
  index,
  currency,
  direction,
  link,
  onUnlinked,
  onOpenOther,
  line,
  rest,
  onTakeRest,
  onRemove,
}: PartProps) {
  const detailsId = useId();
  const lookup = useLookup();
  const createTag = useCreateTag();
  const values = useWatch({ control, name: `parts.${index}` });
  const isTransfer = (id: string | null) => lookup.categories.get(id ?? '')?.kind === 'transfer';
  const [accountId, date] = useWatch({ control, name: ['accountId', 'date'] });
  // The other side cannot be changed from here when it is a part of a split as well.
  const isFixed = !!link?.partId && link.mirrorsAmount;
  const [isOpen, setIsOpen] = useState(
    () =>
      !!values.notes ||
      values.tagIds.length > 0 ||
      values.own.excludeFromPlan ||
      values.own.excludeFromReports ||
      // A transfer that counts all the same.
      (isTransfer(values.categoryId) && !(values.excludeFromPlan && values.excludeFromReports)),
  );
  const name = `part ${index + 1}`;

  // What is wrong has to be in view after each attempt to save. The form gives the focus to the first
  // such field, but knows only those that are there.
  const isToFocus = useRef(false);
  const { errors, submitCount } = useFormState({ control, name: `parts.${index}.notes` });
  const hasBadNotes = !!errors.parts?.[index]?.notes;
  // biome-ignore lint/correctness/useExhaustiveDependencies: again each time it is submitted
  useEffect(() => {
    if (hasBadNotes) setIsOpen(true);
    isToFocus.current = hasBadNotes;
  }, [hasBadNotes, submitCount]);
  useEffect(() => {
    const details = isToFocus.current && document.getElementById(detailsId);
    if (!details) return;
    isToFocus.current = false;
    if (document.activeElement?.matches('[aria-invalid=true]')) return;
    details.querySelector<HTMLElement>('[aria-invalid=true]')?.focus();
  });

  function changeCategory(categoryId: string | null) {
    const becomesTransfer = isTransfer(categoryId);
    if (becomesTransfer !== isTransfer(values.categoryId)) {
      for (const field of exclusionFields) {
        setValue(`parts.${index}.${field}`, values.own[field] || becomesTransfer);
      }
      setValue(`parts.${index}.transfer`, noTransfer);
    }
    setValue(`parts.${index}.categoryId`, categoryId, { shouldDirty: true });
  }

  return (
    <li aria-label={`Part ${index + 1}`} className="space-y-2 px-3 py-2.5">
      <div className="flex flex-wrap items-start gap-2">
        <div data-part-category className="min-w-0 basis-full sm:flex-1 sm:basis-0">
          <Controller
            control={control}
            name={`parts.${index}.categoryId`}
            render={({ field: { value, onChange: _, ...field } }) => (
              <CategoryPicker
                {...field}
                label={`Category of ${name}`}
                allowNone
                includeTransfers
                value={value ?? none}
                onChange={(id) => changeCategory(id === none ? null : id)}
              />
            )}
          />
        </div>
        <div data-part-amount className="min-w-0 flex-1 sm:w-44 sm:flex-none">
          <Controller
            control={control}
            name={`parts.${index}.amount`}
            render={({ field, fieldState }) => (
              <>
                <MoneyInput
                  // It keeps the direction it started with.
                  key={direction}
                  {...field}
                  aria-label={`Amount of ${name}`}
                  aria-invalid={fieldState.invalid}
                  aria-describedby={fieldState.error ? `${detailsId}error` : undefined}
                  currency={currency}
                  defaultDirection={direction}
                  readOnly={isFixed}
                />
                {fieldState.error && (
                  <p
                    id={`${detailsId}error`}
                    role="alert"
                    className="pt-1 text-xs text-destructive"
                  >
                    {fieldState.error.message}
                  </p>
                )}
              </>
            )}
          />
        </div>
        <div className="flex">
          <EditButton
            variant="ghost"
            size="icon"
            disabled={rest === null || isFixed}
            aria-label={`Add the rest to ${name}`}
            title="Add the rest here"
            onClick={() => rest !== null && onTakeRest(rest)}
          >
            <Equal aria-hidden />
          </EditButton>
          <Button
            variant="ghost"
            size="icon"
            aria-label={`Tags, notes and exclusions of ${name}`}
            title="Tags, notes and exclusions"
            aria-expanded={isOpen}
            aria-controls={isOpen ? detailsId : undefined}
            onClick={() => setIsOpen((open) => !open)}
          >
            <SlidersHorizontal aria-hidden />
          </Button>
          <EditButton
            variant="ghost"
            size="icon"
            disabled={!onRemove || !!link}
            aria-label={`Remove ${name}`}
            title="Remove"
            onClick={onRemove}
          >
            <Trash2 aria-hidden />
          </EditButton>
        </div>
      </div>
      {link && accountId && (
        <LinkedNote
          link={link}
          accountId={accountId}
          suffix={`of ${name}`}
          onUnlinked={() => onUnlinked(link)}
          onOpenOther={onOpenOther}
        />
      )}
      {!link && isTransfer(values.categoryId) && (
        <Controller
          control={control}
          name={`parts.${index}.transfer`}
          render={({ field: { value, onChange, ref }, fieldState }) => (
            <TransferFields
              ref={ref}
              own={{ lineId: values.partId, accountId, date, amount: values.amount }}
              direction={values.amount ? (values.amount > 0 ? 'in' : 'out') : direction}
              value={value}
              onChange={onChange}
              part={line}
              suffix={`of ${name}`}
              error={fieldState.error}
              onKindChange={(kind) => {
                const categories = [...lookup.categories.values()];
                const categoryId = fittingCategory(categories, values.categoryId, kind);
                setValue(`parts.${index}.categoryId`, categoryId, { shouldDirty: true });
              }}
            />
          )}
        />
      )}
      {isOpen && (
        <div id={detailsId} className="space-y-3 rounded-lg bg-muted/40 p-3">
          <Controller
            control={control}
            name={`parts.${index}.tagIds`}
            render={({ field: { value, onChange } }) => (
              <Field label="Tags">
                <TagPicker
                  label={`Tags of ${name}`}
                  value={value}
                  onChange={onChange}
                  onCreate={createTag}
                />
              </Field>
            )}
          />
          <Controller
            control={control}
            name={`parts.${index}.notes`}
            render={({ field, fieldState }) => (
              <Field label="Notes" error={fieldState.error?.message}>
                {(props) => <Input {...field} {...props} aria-label={`Notes of ${name}`} />}
              </Field>
            )}
          />
          <div>
            {exclusionFields.map((field) => (
              <Controller
                key={field}
                control={control}
                name={`parts.${index}.${field}`}
                render={({ field: { value, onChange } }) => (
                  // biome-ignore lint/a11y/noLabelWithoutControl: the switch brings its own input
                  <label className="flex min-h-9 tap-high items-center gap-3">
                    <Switch
                      aria-label={`${exclusionLabels[field]}: ${name}`}
                      checked={value}
                      onCheckedChange={(checked) => {
                        setValue(`parts.${index}.own.${field}`, checked);
                        onChange(checked);
                      }}
                    />
                    {exclusionLabels[field]}
                  </label>
                )}
              />
            ))}
          </div>
        </div>
      )}
    </li>
  );
}
