import { ListFilter } from 'lucide-react';
import { type FormEvent, type ReactNode, useRef, useState } from 'react';
import { type Filter, filterSchema, none, tidyFilter } from '@/shared/filters';
import { categoryKinds } from '@/shared/lists';
import { Button } from '@/web/components/ui/button';
import { Checkbox } from '@/web/components/ui/checkbox';
import { Input } from '@/web/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/web/components/ui/popover';
import {
  excludeNames,
  type FilterType,
  filterChips,
  filterTypes,
  setExcluded,
  withoutFilter,
} from '@/web/lib/filter-chips';
import { kindLabels } from '@/web/lib/kind-labels';
import { useReference } from '@/web/lib/reference';
import { useMediaQuery } from '@/web/lib/use-media-query';
import { AccountPicker } from './account-picker';
import { CategoryPicker } from './category-picker';
import { ChipRow } from './chip-row';
import { DateRangePicker } from './date-range-picker';
import { FormDialog } from './form-dialog';
import { MoneyInput } from './money-input';
import { PayeePicker } from './payee-input';
import { SegmentedControl } from './segmented-control';
import { TagPicker } from './tag-picker';

export interface FilterBarProps {
  value: Filter;
  /** Gets the whole filter, without empty parts. */
  onChange: (filter: Filter) => void;
  /** What can be filtered by here. Other parts of the filter still show, and can be taken off. */
  types?: readonly FilterType[];
}

/**
 * The filters of a page: a chip for each active one, and a panel to change them. Changes in the
 * panel count once they are applied. `useUrlFilter` keeps the filter in the URL.
 */
export function FilterBar({ value, onChange, types = filterTypes }: FilterBarProps) {
  const { data } = useReference();
  const isWide = useMediaQuery('(min-width: 640px)');
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);
  const [errors, setErrors] = useState<string[]>([]);
  const chips = filterChips(value, data);

  function change(next: Filter) {
    onChange(next);
    // The control that was pressed goes away with the last chip.
    if (filterChips(next, data).length === 0) button.current?.focus();
  }

  function changeOpen(next: boolean) {
    if (next) {
      setDraft(value);
      setErrors([]);
    }
    setOpen(next);
  }

  function apply() {
    const { error } = filterSchema.safeParse(draft);
    if (error) return setErrors(error.issues.map(({ message }) => message));
    setOpen(false);
    onChange(tidyFilter(draft));
  }

  const trigger = {
    ref: button,
    children: (
      <>
        <ListFilter aria-hidden /> Filters
      </>
    ),
  };
  const form = <FilterFields types={types} draft={draft} onChange={setDraft} />;

  return (
    <div className="flex flex-wrap items-center gap-2">
      {isWide ? (
        <Popover open={open} onOpenChange={changeOpen}>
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
                <Button variant="outline" onClick={() => setOpen(false)}>
                  Cancel
                </Button>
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
      {chips.length > 0 && (
        <ChipRow
          label="Active filters"
          chips={chips.map(({ type, label }) => ({ key: type, label }))}
          onRemove={(type) => change(withoutFilter(value, type as FilterType))}
        >
          <Button variant="ghost" size="sm" onClick={() => change({})}>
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
}

function FilterFields({ types, draft, onChange }: FilterFieldsProps) {
  const set = (part: Filter) => onChange({ ...draft, ...part });

  /** A picker takes "none" as one of its values; the filter has a field of its own for it. */
  const picked = (
    key: 'accountIds' | 'categoryIds' | 'tagIds' | 'payeeIds',
    noneKey?: 'uncategorised' | 'untagged',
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

  const either = (key: 'reviewed' | 'flagged', label: string, yes: string, no: string) => (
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
    payee: ['Payee', <PayeePicker key="payee" label="Payee" {...picked('payeeIds')} />],
    date: [
      'Date',
      <DateRangePicker
        key="date"
        label="Date"
        value={draft.dates ?? null}
        onChange={(dates) => set({ dates: dates ?? undefined })}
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
  };
  const isActive = new Set(filterChips(draft, undefined).map(({ type }) => type));

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {filterTypes
        .filter((type) => types.includes(type))
        .map((type) => {
          const [label, control] = controls[type];
          const name = type in excludeNames && excludeNames[type as keyof typeof excludeNames];
          return (
            <div key={type} className="min-w-0 space-y-1.5">
              <div aria-hidden className="font-medium">
                {label}
              </div>
              {control}
              {name && isActive.has(type) && (
                <CheckField
                  label="All except these"
                  name={`${label}: all except these`}
                  checked={draft.exclude?.includes(name) ?? false}
                  onChange={(checked) => onChange(setExcluded(draft, name, checked))}
                />
              )}
            </div>
          );
        })}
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
    <label className="flex min-h-8 items-center gap-2">
      <Checkbox
        aria-label={props.name ?? props.label}
        checked={props.checked}
        onCheckedChange={props.onChange}
      />
      {props.label}
    </label>
  );
}
