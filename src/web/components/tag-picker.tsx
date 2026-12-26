import { useEffect, useRef, useState } from 'react';
import { none } from '@/shared/filters';
import type { TagRef } from '@/shared/reference';
import { seriesColor } from '@/web/lib/chart-colors';
import { useFormEdited } from '@/web/lib/form-edited';
import { useReference } from '@/web/lib/reference';
import { ChipRow } from './chip-row';
import {
  type ControlProps,
  chosenIn,
  type OpenedProps,
  type Option,
  OptionPicker,
  type PickerProps,
} from './option-picker';

interface OfferedTags {
  /** Adds "Untagged", whose value is `none`. */
  allowNone?: boolean;
  /** Leaves out the tags it is false for, unless they are chosen already. */
  offers?: (tag: TagRef) => boolean;
}

function useTagOptions({ allowNone, offers = () => true }: OfferedTags, chosen: string[]) {
  const reference = useReference();
  const options = (reference.data?.tags ?? [])
    .filter((tag) => chosen.includes(tag.id) || offers(tag))
    .map(
      ({ id, name, colour }): Option => ({
        value: id,
        label: name,
        icon: (
          <span
            aria-hidden
            className="size-2.5 shrink-0 rounded-full"
            style={{ backgroundColor: seriesColor(colour ?? id) }}
          />
        ),
      }),
    );
  if (allowNone) options.unshift({ value: none, label: 'Untagged' });
  return { options, reference };
}

type SingleTagPickerProps = Extract<PickerProps, { multiple?: false }> & OfferedTags;

/** One tag, for example the one that others are merged into. */
export function SingleTagPicker({ allowNone, offers, ...props }: SingleTagPickerProps) {
  const { options, reference } = useTagOptions({ allowNone, offers }, chosenIn(props));
  return <OptionPicker {...props} options={options} source={reference} />;
}

interface TagPickerProps extends ControlProps, OpenedProps, OfferedTags {
  label: string;
  value: string[];
  onChange: (value: string[]) => void;
  /**
   * Creates a tag and gives its id once the reference data has it, or null when that failed. It may
   * also give a tag that exists.
   * Without it only existing tags are offered.
   */
  onCreate?: (name: string) => Promise<string | null>;
  disabled?: boolean;
  /** On the button while no tag is chosen. */
  placeholder?: string;
  /** Names the tags on the button and leaves out the chips, where there is little room. */
  compact?: boolean;
}

/** Several tags, shown as chips. */
export function TagPicker({
  label,
  value,
  onChange,
  allowNone,
  offers,
  onCreate,
  disabled,
  placeholder = 'Add tags',
  compact = false,
  ...rest
}: TagPickerProps) {
  const { options, reference } = useTagOptions({ allowNone, offers }, value);
  // A tag is created some time after it was asked for, when both of these may be others.
  const latest = useRef({ value, onChange });
  const [changes, setChanges] = useState(0);
  // Also after a change that the owner refused, when the value is still the old one.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  useEffect(() => {
    latest.current.value = value;
  }, [value, changes]);
  useEffect(() => {
    latest.current.onChange = onChange;
  }, [onChange]);

  const chips = value.map((id) => {
    const option = options.find((candidate) => candidate.value === id);
    return { key: id, label: option?.label ?? 'Unknown tag', icon: option?.icon };
  });

  const onEdit = useFormEdited();
  function change(next: string[]) {
    onEdit();
    // The next change may come before the owner has given this one back.
    latest.current.value = next;
    latest.current.onChange(next);
    setChanges((count) => count + 1);
  }

  async function create(name: string) {
    const id = await onCreate?.(name);
    // It can be a tag that was there under almost the same name, and is chosen already.
    if (id && !latest.current.value.includes(id)) change([...latest.current.value, id]);
  }

  return (
    <ChipRow
      label={label}
      chips={reference.data && !compact ? chips : []}
      onRemove={(id) => change(latest.current.value.filter((other) => other !== id))}
      disabled={disabled}
    >
      <div className="max-w-full">
        <OptionPicker
          {...rest}
          multiple
          label={label}
          buttonText={value.length === 0 ? placeholder : compact ? undefined : 'Change'}
          value={value}
          onChange={change}
          onCreate={onCreate && create}
          takenNames={reference.data?.tags.map(({ name }) => name)}
          options={options}
          source={reference}
          disabled={disabled}
        />
      </div>
    </ChipRow>
  );
}
