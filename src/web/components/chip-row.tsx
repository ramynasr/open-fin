import { X } from 'lucide-react';
import { type ReactNode, useRef } from 'react';

interface ChipRowProps {
  /** Names the row, for example "Tags". */
  label: string;
  chips: { key: string; label: string; icon?: ReactNode }[];
  onRemove: (key: string) => void;
  /** Keeps the chips, and turns off every button in the row. */
  disabled?: boolean;
  /** Controls after the chips. The focus goes there when the last chip is gone. */
  children?: ReactNode;
}

/** Things that were chosen, each with a button to take it off. */
export function ChipRow({ label, chips, onRemove, disabled, children }: ChipRowProps) {
  const row = useRef<HTMLFieldSetElement>(null);

  function remove(key: string, index: number) {
    // The button that has the focus is about to go: hand the focus to its neighbour first.
    const buttons = [...(row.current?.querySelectorAll('button') ?? [])];
    (buttons[index + 1] ?? buttons[index - 1])?.focus();
    onRemove(key);
  }

  return (
    <fieldset ref={row} disabled={disabled} className="flex min-w-0 flex-wrap items-center gap-1.5">
      <legend className="sr-only">{label}</legend>
      {chips.map((chip, index) => (
        <span
          key={chip.key}
          className="inline-flex h-7 max-w-full pointer-coarse:h-9 items-center gap-1.5 rounded-full bg-secondary pr-0.5 pl-2.5 text-secondary-foreground"
        >
          {chip.icon}
          <span className="truncate" title={chip.label}>
            {chip.label}
          </span>
          <button
            type="button"
            aria-label={`Remove ${chip.label}`}
            className="grid size-6 shrink-0 pointer-coarse:size-8 place-content-center rounded-full outline-none hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
            onClick={() => remove(chip.key, index)}
          >
            <X aria-hidden className="size-3.5" />
          </button>
        </span>
      ))}
      {children}
    </fieldset>
  );
}
