import { Combobox } from '@base-ui/react/combobox';
import { cn } from 'cn';
import { Check, Search } from 'lucide-react';
import { type FocusEvent, type ReactNode, type Ref, useState } from 'react';
import { foldText, nameKey } from '@/shared/names';
import { InputGroupInput } from '@/web/components/ui/input-group';
import { useFormEdited } from '@/web/lib/form-edited';
import { PickerButton } from './picker-button';

export interface Option {
  value: string;
  label: string;
  icon?: ReactNode;
  /** Shown at the end of the row, for example a currency. Not searched. */
  detail?: ReactNode;
  /** Heading of the group it is in. Options of one group follow each other. */
  group?: string;
  /** Names of what it is under. Searched, and shown next to a match. */
  path?: string[];
  /** Counts as chosen through something above it, and cannot be changed by itself. */
  isCovered?: boolean;
}

/** One value or several. A single picker cannot be emptied, but may offer a "none" option. */
export type Selection =
  | { multiple?: false; value: string | null; onChange: (value: string) => void }
  | { multiple: true; value: string[]; onChange: (value: string[]) => void };

/** What a `Controller` of react-hook-form hands out besides the value, and its error state. */
export interface ControlProps {
  /** The button, which gets the focus when the form refuses the value. */
  ref?: Ref<HTMLButtonElement>;
  /** Called when the picker is left, not when its list opens. */
  onBlur?: () => void;
  name?: string;
  'aria-invalid'?: boolean;
}

/** For a picker that takes the place of what was pressed, for example in a table cell. */
export interface OpenedProps {
  /** Starts with its list open. */
  defaultOpen?: boolean;
  /** Called when the list closes, after a choice too. */
  onClose?: () => void;
}

/** What every picker of records takes. */
export type PickerProps = ControlProps &
  OpenedProps &
  Selection & {
    /** What is chosen here, for example "Category". Shown to screen readers only. */
    label: string;
    /** Shown while nothing is chosen. */
    placeholder?: string;
    disabled?: boolean;
  };

type OptionPickerProps = PickerProps & {
  options: Option[];
  /** The query the options come from. */
  source: { data: unknown; isError: boolean; refetch: () => unknown };
  /** Offers to create what was searched for when no option has that name. */
  onCreate?: (name: string) => void;
  /** Said when there are no options at all, for example why. */
  emptyText?: string;
  /** Names that exist without being among the options, and cannot be created either. */
  takenNames?: string[];
  /** Replaces the chosen names on the button, for a picker that shows them elsewhere. */
  buttonText?: string;
  /**
   * The most rows to show at once, for a list of thousands. What was chosen when the list opened
   * comes first, and the list says that there is more. Not for use with `onCreate`.
   */
  limit?: number;
};

export const chosenIn = ({ value }: Pick<Selection, 'value'>): string[] =>
  Array.isArray(value) ? value : value === null ? [] : [value];

const createValue = 'create';

/** Every word has to be somewhere in the name or the path. */
function matches({ label, path = [], value }: Option, query: string): boolean {
  if (value === createValue) return true;
  const text = foldText([label, ...path].join(' '));
  return foldText(query)
    .split(/\s+/)
    .every((word) => text.includes(word));
}

/** A button that opens a searchable list. The base for the pickers of accounts, categories, … */
export function OptionPicker(props: OptionPickerProps) {
  const {
    label,
    placeholder = 'Choose',
    disabled,
    options,
    source,
    onCreate,
    buttonText,
    emptyText = 'Nothing to choose from yet',
    limit,
  } = props;
  const onEdit = useFormEdited();
  const [query, setQuery] = useState('');
  const [chosenBefore, setChosenBefore] = useState<string[]>([]);
  const chosen = chosenIn(props).map(
    (value) => options.find((option) => option.value === value) ?? { value, label: 'Unknown' },
  );
  const name = query.trim();
  // The server tells names apart by their accents, although a search does not.
  const names = [...options.map((option) => option.label), ...(props.takenNames ?? [])];
  const isNew = name && !names.some((other) => nameKey(other) === nameKey(name));
  let offered = options;
  if (onCreate && isNew) {
    offered = [...options, { value: createValue, label: `Create “${name}”` }];
  } else if (limit !== undefined && chosenBefore.length > 0) {
    const isFirst = ({ value }: Option) => Number(chosenBefore.includes(value));
    offered = options.toSorted((a, b) => isFirst(b) - isFirst(a));
  }
  const found =
    limit !== undefined && name ? options.filter((option) => matches(option, name)) : options;
  const groups = [...Map.groupBy(offered, ({ group }) => group)].map(([heading, items]) => ({
    heading,
    items,
  }));

  const button = {
    ref: props.ref,
    'aria-invalid': props['aria-invalid'],
    onBlur(event: FocusEvent<HTMLButtonElement>) {
      // The focus also leaves the button for the list it opens, and comes back from there.
      if (event.currentTarget.getAttribute('aria-expanded') !== 'true') props.onBlur?.();
    },
  };

  // Lists that are there stay in use when a later refresh of them fails.
  if (source.data === undefined) {
    return (
      <PickerButton {...button} disabled={!source.isError} onClick={() => source.refetch()}>
        {source.isError ? `${label} could not load. Try again` : 'Loading…'}
      </PickerButton>
    );
  }

  function choose(next: Option | Option[] | null) {
    onEdit();
    const values = [next ?? []].flat().map(({ value }) => value);
    if (values.includes(createValue)) onCreate?.(name);
    else if (props.multiple) props.onChange(values);
    else if (values[0]) props.onChange(values[0]);
  }

  const text = buttonText ?? chosen.map((option) => option.label).join(', ');
  const shared = {
    items: groups,
    disabled,
    filter: matches,
    limit,
    defaultOpen: props.defaultOpen,
    onInputValueChange: setQuery,
    onOpenChange(isOpen: boolean, { reason }: { reason: string }) {
      if (isOpen) setChosenBefore(chosenIn(props));
      // Closed from elsewhere on the page: the focus does not come back to the button.
      if (!isOpen && (reason === 'outside-press' || reason === 'focus-out')) props.onBlur?.();
      if (!isOpen) props.onClose?.();
    },
    isItemEqualToValue: (a: Option, b: Option) => a.value === b.value,
    autoHighlight: true,
    children: (
      <>
        <Combobox.Trigger
          {...button}
          render={<PickerButton />}
          aria-label={`${label}: ${text || placeholder}`}
        >
          {!props.multiple && chosen[0]?.icon}
          <span className={cn('truncate', !text && 'text-muted-foreground')}>
            {text || placeholder}
          </span>
        </Combobox.Trigger>
        <OptionPopup
          label={label}
          empty={name ? `Nothing matches “${name}”` : emptyText}
          note={
            limit !== undefined &&
            found.length > limit &&
            `The first ${limit} of ${found.length.toLocaleString('en-CA')}. Search to find others.`
          }
          hasSearch
        >
          {(group: (typeof groups)[number]) => (
            <Combobox.Group key={group.heading ?? ''} items={group.items}>
              {group.heading && (
                <Combobox.GroupLabel className="px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground">
                  {group.heading}
                </Combobox.GroupLabel>
              )}
              <Combobox.Collection>
                {(option: Option) => (
                  <OptionRow key={option.value} option={option} isSearching={name !== ''} />
                )}
              </Combobox.Collection>
            </Combobox.Group>
          )}
        </OptionPopup>
      </>
    ),
  };
  return props.multiple ? (
    <Combobox.Root<Option, true> {...shared} multiple value={chosen} onValueChange={choose} />
  ) : (
    <Combobox.Root<Option> {...shared} value={chosen[0] ?? null} onValueChange={choose} />
  );
}

interface OptionPopupProps {
  label: string;
  empty: ReactNode;
  /** Said under the list, for example that it is cut short. */
  note?: ReactNode;
  /** Puts the search field above the list, for a list opened from a button. */
  hasSearch?: boolean;
  // biome-ignore lint/suspicious/noExplicitAny: Base UI does not know the type of the items here
  children: (item: any) => ReactNode;
}

/** The floating list, also for fields that complete what is typed in them. */
export function OptionPopup({ label, empty, note, hasSearch = false, children }: OptionPopupProps) {
  return (
    <Combobox.Portal>
      <Combobox.Positioner align="start" sideOffset={4} className="isolate z-50">
        <Combobox.Popup
          aria-label={hasSearch ? label : undefined}
          className="flex max-h-[min(22rem,var(--available-height))] w-max max-w-[min(24rem,var(--available-width))] min-w-[max(14rem,var(--anchor-width))] flex-col rounded-lg bg-popover text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-hidden data-empty:not-has-[input]:hidden"
        >
          {hasSearch && (
            <div className="flex items-center border-b pl-2.5">
              <Search aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <Combobox.Input
                render={<InputGroupInput />}
                aria-label={`Search: ${label}`}
                placeholder="Search"
                className="h-9"
              />
            </div>
          )}
          <Combobox.Empty className="px-3 py-4 text-muted-foreground empty:hidden">
            {empty}
          </Combobox.Empty>
          <Combobox.List
            aria-label={label}
            className="min-h-0 scroll-py-1 overflow-y-auto overscroll-contain p-1 empty:p-0"
          >
            {children}
          </Combobox.List>
          <Combobox.Status className="border-t px-3 py-2 text-xs text-muted-foreground empty:hidden">
            {note}
          </Combobox.Status>
        </Combobox.Popup>
      </Combobox.Positioner>
    </Combobox.Portal>
  );
}

const indents = ['', 'pl-6', 'pl-10'];

export function OptionRow({ option, isSearching }: { option: Option; isSearching: boolean }) {
  const { label, icon, detail, path = [], isCovered = false } = option;
  return (
    <Combobox.Item
      value={option}
      disabled={isCovered}
      className={cn(
        'flex min-h-8 cursor-default items-center gap-2 rounded-md px-2 py-1 outline-hidden select-none data-highlighted:bg-muted pointer-coarse:min-h-10',
        // Matches are shown without the rows they are under, so the indent would mean nothing.
        !isSearching && indents[Math.min(path.length, indents.length - 1)],
      )}
    >
      {icon}
      <span className="min-w-0 truncate">{label}</span>
      {isSearching && path.length > 0 && (
        <span className="min-w-0 truncate text-xs text-muted-foreground">{path.join(' › ')}</span>
      )}
      <span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
        {detail}
        <span aria-hidden className="size-4 text-foreground">
          {isCovered ? (
            <Check className="size-4 opacity-40" />
          ) : (
            <Combobox.ItemIndicator>
              <Check className="size-4" />
            </Combobox.ItemIndicator>
          )}
        </span>
      </span>
    </Combobox.Item>
  );
}
