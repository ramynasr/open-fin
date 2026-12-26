import { cn } from 'cn';
import { type ReactNode, useId } from 'react';

export interface RadioTile<V extends string> {
  value: V;
  label: string;
  /** What the tile shows. Without it, the label. */
  content?: ReactNode;
}

export interface RadioTilesProps<V extends string> {
  /** Names the group. */
  label: string;
  options: readonly RadioTile<V>[];
  value: V | null;
  onChange: (value: V) => void;
  className?: string;
  tileClassName?: string;
}

/** Radio buttons that look like tiles. The base for segmented controls and the pickers. */
export function RadioTiles<V extends string>({
  label,
  options,
  value,
  onChange,
  className,
  tileClassName,
}: RadioTilesProps<V>) {
  const name = useId();
  return (
    <fieldset className={cn('min-w-0', className)}>
      <legend className="sr-only">{label}</legend>
      {options.map((option) => (
        <label
          key={option.value}
          title={option.content ? option.label : undefined}
          className={cn(
            'relative inline-flex cursor-pointer items-center justify-center has-focus-visible:ring-2 has-focus-visible:ring-ring',
            tileClassName,
          )}
        >
          <input
            type="radio"
            name={name}
            value={option.value}
            aria-label={option.label}
            checked={option.value === value}
            onChange={() => onChange(option.value)}
            // Square, as a tap beside the round shape of the browser would miss it.
            className="absolute inset-0 cursor-pointer appearance-none opacity-0"
          />
          {option.content ?? option.label}
        </label>
      ))}
    </fieldset>
  );
}
