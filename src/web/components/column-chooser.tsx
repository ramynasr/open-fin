import { Columns3 } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Button } from '@/web/components/ui/button';
import { Checkbox } from '@/web/components/ui/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '@/web/components/ui/popover';
import { readStored, writeStored } from '@/web/lib/storage';

interface ChoosableColumn {
  id: string;
  header: string;
  hideable?: boolean;
  defaultHidden?: boolean;
}

function readChoices(storageKey: string): Record<string, boolean> {
  try {
    return { ...JSON.parse(readStored(storageKey) ?? '{}') };
  } catch {
    return {};
  }
}

/**
 * The columns to show, and a button to choose them. Only choices that were made are stored, so a
 * column added in a later version starts from its own default. Without a key there is no button.
 */
export function useColumnChooser<C extends ChoosableColumn>(
  columns: readonly C[],
  key: string | undefined,
): { visible: C[]; chooser: ReactNode } {
  const storageKey = `openfin.columns.${key}`;
  const read = () => ({ storageKey, choices: key ? readChoices(storageKey) : {} });
  const [stored, setStored] = useState(read);
  // The same table may turn to another list, which has its own choice of columns.
  if (stored.storageKey !== storageKey) setStored(read);
  const { choices } = stored;
  const visible = columns.filter(({ id, hideable = true, defaultHidden = false }) =>
    hideable ? (choices[id] ?? !defaultHidden) : true,
  );

  function choose(id: string, shown: boolean) {
    const next = { ...choices, [id]: shown };
    setStored({ storageKey, choices: next });
    writeStored(storageKey, JSON.stringify(next));
  }

  const chooser = key && (
    <Popover>
      <PopoverTrigger render={<Button variant="outline" />}>
        <Columns3 aria-hidden /> Columns
      </PopoverTrigger>
      <PopoverContent align="end" className="max-h-(--available-height) w-52 overflow-y-auto">
        <fieldset className="space-y-0.5">
          <legend className="sr-only">Columns shown</legend>
          {columns
            .filter(({ hideable = true }) => hideable)
            .map((column) => {
              const shown = visible.includes(column);
              return (
                // biome-ignore lint/a11y/noLabelWithoutControl: the checkbox brings its own input
                <label
                  key={column.id}
                  className="flex min-h-8 tap-high items-center gap-2.5 rounded-md px-1.5 hover:bg-muted"
                >
                  <Checkbox
                    aria-label={column.header}
                    checked={shown}
                    disabled={shown && visible.length === 1}
                    onCheckedChange={(next) => choose(column.id, next)}
                  />
                  {column.header}
                </label>
              );
            })}
        </fieldset>
      </PopoverContent>
    </Popover>
  );
  return { visible, chooser };
}
