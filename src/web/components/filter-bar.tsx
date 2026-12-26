import { Popover as PopoverPrimitive } from '@base-ui/react/popover';
import { ListFilter } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import {
  changeFilter,
  type Filter,
  filterSchema,
  filterToParams,
  none,
  recordLists,
  tooMuchFor,
} from '@/shared/filters';
import { categoryKinds } from '@/shared/lists';
import { Button } from '@/web/components/ui/button';
import { Checkbox } from '@/web/components/ui/checkbox';
import { Input } from '@/web/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/web/components/ui/popover';
import {
  allFilterTypes,
  type FilterType,
  filterChips,
  filterTypes,
  setExcluded,
  unpickedParts,
  withoutFilter,
} from '@/web/lib/filter-chips';
import { kindLabels } from '@/web/lib/kind-labels';
import { useReference } from '@/web/lib/reference';
import type { FilterChange, OwnParams } from '@/web/lib/url-filter';
import { useMediaQuery } from '@/web/lib/use-media-query';
import { AccountPicker } from './account-picker';
import { CategoryPicker } from './category-picker';
import { ChipRow } from './chip-row';
import { DateRangePicker } from './date-range-picker';
import { FormDialog } from './form-dialog';
import { useAmountsHidden } from './money';
import { MoneyInput } from './money-input';
import { PayeePicker } from './payee-input';
import { SegmentedControl } from './segmented-control';
import { TagPicker } from './tag-picker';

/** Something only one page filters by. Its value is the text of a search param of that page. */
export interface ExtraFilter {
  /** The name of the search param. Not one of `filterParamNames`. */
  key: string;
  /** Names the control in the panel. */
  label: string;
  value: string | undefined;
  /** What the chip says for a value, for example "Paid by card". */
  chip: (value: string) => string;
  /** The control for the panel. Its changes count once they are applied, like the others. */
  control: (value: string | undefined, onChange: (value: string | undefined) => void) => ReactNode;
}

export interface FilterBarProps {
  value: Filter;
  /**
   * Gets a whole filter without empty parts, or how to change the one there is by then. The
   * second argument has the changed values of `extra` by key, to be stored in the same step.
   */
  onChange: (change: FilterChange, own: OwnParams) => void;
  /** What can be filtered by here. Other parts of the filter still show, and can be taken off. */
  types?: readonly FilterType[];
  /** Filters this page has besides those of `Filter`. */
  extra?: readonly ExtraFilter[];
}

/**
 * The filters of a page: a chip for each active one, and a panel to change them. Changes in the
 * panel count once they are applied. `useUrlFilter` keeps the filter in the URL.
 */
export function FilterBar({ value, onChange, types = filterTypes, extra = [] }: FilterBarProps) {
  const { data } = useReference();
  const isWide = useMediaQuery('(min-width: 640px)');
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);
  const ownValues = Object.fromEntries(extra.map(({ key, value }) => [key, value]));
  const [ownDraft, setOwnDraft] = useState<OwnParams>(ownValues);
  const [errors, setErrors] = useState<string[]>([]);

  // Back, or anything else that changes the filter, leaves the panel with edits of another one.
  const inForce = JSON.stringify([filterToParams(value), ownValues]);
  const [seen, setSeen] = useState(inForce);
  if (inForce !== seen) {
    setSeen(inForce);
    setOpen(false);
  }

  const isHidden = useAmountsHidden();
  const chips = [
    ...filterChips(value, data, isHidden).map(({ type, label }) => ({
      key: type as string,
      label,
      remove: () => onChange((previous) => withoutFilter(previous, type), {}),
    })),
    ...extra.flatMap(({ key, value, chip }) =>
      value === undefined
        ? []
        : {
            key: `own ${key}`,
            label: chip(value),
            remove: () => onChange((previous) => previous, { [key]: undefined }),
          },
    ),
  ];

  // The control that was pressed goes away with the last chip, and the focus with it.
  const hasChips = chips.length > 0;
  const chipKeys = chips.map(({ key }) => key).join();
  const wasPressed = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a press counts for one change of chips
  useEffect(() => {
    if (!hasChips && wasPressed.current && document.activeElement === document.body) {
      button.current?.focus();
    }
    wasPressed.current = false;
  }, [hasChips, chipKeys]);

  function changeOpen(next: boolean) {
    if (next) {
      setDraft(value);
      setOwnDraft(ownValues);
      setErrors([]);
    }
    setOpen(next);
  }

  function apply() {
    const { error } = filterSchema.safeParse(draft);
    if (error) return setErrors(error.issues.map(({ message }) => message));
    const tooMuch = tooMuchFor(draft);
    if (tooMuch) return setErrors([tooMuch]);
    setOpen(false);
    // Only what was edited: the page may not show an earlier change yet, which has to stay.
    const own = Object.entries(ownDraft).filter(([key, text]) => text !== ownValues[key]);
    onChange((previous) => changeFilter(previous, value, draft), Object.fromEntries(own));
  }

  const trigger = {
    ref: button,
    children: (
      <>
        <ListFilter aria-hidden /> Filters
      </>
    ),
  };
  const form = (
    <FilterFields types={types} draft={draft} onChange={setDraft}>
      {extra.map(({ key, label, control }) => (
        <FilterField key={key} label={label}>
          {control(ownDraft[key], (next) => setOwnDraft((old) => ({ ...old, [key]: next })))}
        </FilterField>
      ))}
    </FilterFields>
  );

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {isWide ? (
        // Without the trap, Tab after Apply would leave the panel, close it and drop the edits.
        <Popover open={open} onOpenChange={changeOpen} modal="trap-focus">
          <PopoverTrigger render={<Button variant="outline" />} {...trigger} />
          <PopoverContent
            align="start"
            aria-label="Filters"
            className="max-h-(--available-height) w-2xl max-w-[calc(100vw-2rem)] p-0"
          >
            <form
              className="flex min-h-0 flex-col"
              onSubmit={(event: FormEvent) => {
                event.preventDefault();
                event.stopPropagation();
                apply();
              }}
            >
              <div className="min-h-0 overflow-y-auto p-4">
                {errors.length > 0 && (
                  <p role="alert" className="mb-3 text-destructive">
                    {errors.join('. ')}
                  </p>
                )}
                {form}
              </div>
              <div className="flex justify-end gap-2 border-t bg-muted/50 px-4 py-3">
                <PopoverPrimitive.Close render={<Button variant="outline" />}>
                  Cancel
                </PopoverPrimitive.Close>
                <Button type="submit">Apply</Button>
              </div>
            </form>
          </PopoverContent>
        </Popover>
      ) : (
        <>
          <Button variant="outline" onClick={() => changeOpen(true)} {...trigger} />
          <FormDialog
            open={open}
            onOpenChange={changeOpen}
            variant="sheet"
            title="Filters"
            submitLabel="Apply"
            errors={errors}
            onSubmit={apply}
          >
            {form}
          </FormDialog>
        </>
      )}
      {hasChips && (
        <ChipRow
          label="Active filters"
          chips={chips}
          onRemove={(removed) => {
            wasPressed.current = true;
            chips.find(({ key }) => key === removed)?.remove();
          }}
        >
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              wasPressed.current = true;
              onChange({}, Object.fromEntries(extra.map(({ key }) => [key, undefined])));
            }}
          >
            Clear all
          </Button>
        </ChipRow>
      )}
    </div>
  );
}

const yesNo = (yes: string, no: string) => [
  { value: 'any', label: 'Any' },
  { value: 'yes', label: yes },
  { value: 'no', label: no },
];

interface FilterFieldsProps {
  types: readonly FilterType[];
  draft: Filter;
  onChange: (draft: Filter) => void;
  /** More fields, after these. */
  children: ReactNode;
}

function FilterFields({ types, draft, onChange, children }: FilterFieldsProps) {
  const { data } = useReference();
  const set = (part: Filter) => onChange({ ...draft, ...part });

  /** A picker takes "none" as one of its values; the filter has a field of its own for it. */
  const picked = (
    key: 'accountIds' | 'categoryIds' | 'tagIds' | 'payeeIds',
    noneKey?: 'uncategorised' | 'untagged' | 'noPayee',
  ) => ({
    multiple: true as const,
    placeholder: 'Any',
    value: [...(noneKey && draft[noneKey] ? [none] : []), ...(draft[key] ?? [])],
    onChange: (values: string[]) =>
      set({
        [key]: values.filter((id) => id !== none),
        ...(noneKey && { [noneKey]: values.includes(none) }),
      }),
  });

  const either = (
    key: 'reviewed' | 'flagged' | 'hasFiles' | 'inReports',
    label: string,
    yes: string,
    no: string,
  ) => (
    <SegmentedControl
      label={label}
      options={yesNo(yes, no)}
      value={draft[key] === undefined ? 'any' : draft[key] ? 'yes' : 'no'}
      onChange={(choice) => set({ [key]: choice === 'any' ? undefined : choice === 'yes' })}
    />
  );

  const controls: Record<FilterType, [label: string, control: ReactNode]> = {
    text: [
      'Contains',
      <Input
        key="text"
        aria-label="Contains"
        placeholder="Payee, notes or bank text"
        value={draft.text ?? ''}
        onChange={(event) => set({ text: event.target.value })}
      />,
    ],
    account: [
      'Account',
      <AccountPicker key="account" label="Account" includeHidden {...picked('accountIds')} />,
    ],
    category: [
      'Category',
      <CategoryPicker
        key="category"
        label="Category"
        includeHidden
        includeTransfers
        allowNone
        withDescendants
        {...picked('categoryIds', 'uncategorised')}
      />,
    ],
    tag: ['Tag', <TagPicker key="tag" label="Tag" allowNone {...picked('tagIds', 'untagged')} />],
    payee: [
      'Payee',
      <PayeePicker key="payee" label="Payee" allowNone {...picked('payeeIds', 'noPayee')} />,
    ],
    date: [
      'Date',
      <DateRangePicker
        key="date"
        label="Date"
        value={draft.dates ?? null}
        onChange={(dates) => set({ dates: dates ?? undefined })}
      />,
    ],
    direction: [
      'Direction',
      <SegmentedControl
        key="direction"
        label="Direction"
        options={[
          { value: 'any', label: 'Any' },
          { value: 'in', label: 'Money in' },
          { value: 'out', label: 'Money out' },
        ]}
        value={draft.direction ?? 'any'}
        onChange={(way) => set({ direction: way === 'any' ? undefined : way })}
      />,
    ],
    amount: [
      'Amount, in or out',
      <div key="amount" className="flex items-center gap-2">
        <MoneyInput
          aria-label="Smallest amount"
          signed={false}
          placeholder="From"
          value={draft.minAmount ?? null}
          onChange={(amount) => set({ minAmount: amount ?? undefined })}
        />
        <MoneyInput
          aria-label="Largest amount"
          signed={false}
          placeholder="To"
          value={draft.maxAmount ?? null}
          onChange={(amount) => set({ maxAmount: amount ?? undefined })}
        />
      </div>,
    ],
    kind: [
      'Kind',
      <div key="kind" className="flex flex-wrap gap-x-4">
        {categoryKinds.map((kind) => (
          <CheckField
            key={kind}
            label={kindLabels[kind]}
            checked={draft.kinds?.includes(kind) ?? false}
            onChange={(checked) =>
              set({
                kinds: categoryKinds.filter((other) =>
                  other === kind ? checked : draft.kinds?.includes(other),
                ),
              })
            }
          />
        ))}
      </div>,
    ],
    status: [
      'Status',
      <SegmentedControl
        key="status"
        label="Status"
        options={[
          { value: 'any', label: 'Any' },
          { value: 'pending', label: 'Pending' },
          { value: 'cleared', label: 'Cleared' },
        ]}
        value={draft.status ?? 'any'}
        onChange={(status) => set({ status: status === 'any' ? undefined : status })}
      />,
    ],
    reviewed: ['Reviewed', either('reviewed', 'Reviewed', 'Reviewed', 'Not yet')],
    flagged: ['Flag', either('flagged', 'Flag', 'Flagged', 'No flag')],
    files: ['Files', either('hasFiles', 'Files', 'With files', 'Without')],
    reports: ['In reports', either('inReports', 'In reports', 'In reports', 'Left out')],
    counted: [
      'Counts in reports as',
      <SegmentedControl
        key="counted"
        label="Counts in reports as"
        options={[
          { value: 'any', label: 'Any' },
          { value: 'expense', label: kindLabels.expense },
          { value: 'income', label: kindLabels.income },
        ]}
        value={draft.countsAs ?? 'any'}
        onChange={(side) => set({ countsAs: side === 'any' ? undefined : side })}
      />,
    ],
  };
  const isActive = new Set(filterChips(draft, undefined).map(({ type }) => type));

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {allFilterTypes
        .filter((type) => types.includes(type))
        .map((type) => {
          const [label, control] = controls[type];
          const name = type in recordLists && recordLists[type as keyof typeof recordLists];
          return (
            <FilterField key={type} label={label}>
              {control}
              {unpickedParts(draft, type, data).map(({ label, without }) => (
                <Extra key={label} text={label} onRemove={() => onChange(without)} />
              ))}
              {name && isActive.has(type) && (
                <CheckField
                  label="All except these"
                  name={`${label}: all except these`}
                  checked={draft.exclude?.includes(name) ?? false}
                  onChange={(checked) => onChange(setExcluded(draft, name, checked))}
                />
              )}
            </FilterField>
          );
        })}
      {children}
    </div>
  );
}

/** A part of the filter that the control above it cannot show, only take off. */
function Extra({ text, onRemove }: { text: string; onRemove: () => void }) {
  return (
    <p className="flex items-center justify-between gap-2 text-muted-foreground">
      <span className="min-w-0 truncate" title={text}>
        {text}
      </span>
      <Button variant="ghost" size="sm" aria-label={`Take off: ${text}`} onClick={onRemove}>
        Take off
      </Button>
    </p>
  );
}

/** The controls name themselves for screen readers. */
function FilterField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0 space-y-1.5">
      <div aria-hidden className="font-medium">
        {label}
      </div>
      {children}
    </div>
  );
}

function CheckField(props: {
  label: string;
  /** For screen readers, when the label alone does not say enough. */
  name?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the checkbox brings its own input
    <label className="flex min-h-8 tap-high items-center gap-2">
      <Checkbox
        aria-label={props.name ?? props.label}
        checked={props.checked}
        onCheckedChange={props.onChange}
      />
      {props.label}
    </label>
  );
}
