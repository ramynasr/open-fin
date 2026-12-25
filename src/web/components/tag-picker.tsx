import { useEffect, useRef } from 'react';
import { none } from '@/shared/filters';
import { seriesColor } from '@/web/lib/chart-colors';
import { useReference } from '@/web/lib/reference';
import { ChipRow } from './chip-row';
import { type ControlProps, type Option, OptionPicker } from './option-picker';

interface TagPickerProps extends ControlProps {
  label: string;
  value: string[];
  onChange: (value: string[]) => void;
  /** Adds "Untagged", whose value is `none`. */
  allowNone?: boolean;
  /**
   * Creates a tag and gives its id once the reference data has it, or null when that failed.
   * Without it only existing tags are offered.
   */
  onCreate?: (name: string) => Promise<string | null>;
  disabled?: boolean;
}

/** Several tags, shown as chips. */
export function TagPicker({
  label,
  value,
  onChange,
  allowNone,
  onCreate,
  ...rest
}: TagPickerProps) {
  const reference = useReference();
  const latest = useRef(value);
  useEffect(() => {
    latest.current = value;
  }, [value]);

  const options = (reference.data?.tags ?? []).map(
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
  const chips = value.map((id) => {
    const option = options.find((candidate) => candidate.value === id);
    return { key: id, label: option?.label ?? 'Unknown tag', icon: option?.icon };
  });

  async function create(name: string) {
    const id = await onCreate?.(name);
    // More tags may have been chosen in the meantime.
    if (id) onChange([...latest.current, id]);
  }

  return (
    <ChipRow
      label={label}
      chips={reference.isSuccess ? chips : []}
      onRemove={(id) => onChange(value.filter((other) => other !== id))}
    >
      <div className="max-w-full">
        <OptionPicker
          {...rest}
          multiple
          label={label}
          buttonText={value.length > 0 ? 'Change' : 'Add tags'}
          value={value}
          onChange={onChange}
          onCreate={onCreate && create}
          options={options}
          source={reference}
        />
      </div>
    </ChipRow>
  );
}
