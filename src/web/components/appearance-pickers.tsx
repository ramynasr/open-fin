import { categoryIcons } from '@/web/lib/category-icons';
import { chartSwatches, type SwatchKey } from '@/web/lib/chart-colors';
import { RadioTiles } from './radio-tiles';

interface PickerProps<V extends string> {
  label: string;
  value: V | null;
  onChange: (value: V) => void;
}

const swatches = chartSwatches.map(({ key, label, color }) => ({
  value: key,
  label,
  content: <span className="size-5 rounded-full" style={{ backgroundColor: color }} />,
}));

/** The colour of a category or tag. The value is a swatch key, which every chart understands. */
export function ColorSwatchPicker(props: PickerProps<SwatchKey>) {
  return (
    <RadioTiles
      {...props}
      options={swatches}
      className="flex flex-wrap gap-1"
      tileClassName="size-9 tap-square rounded-full border-2 border-transparent hover:border-border has-checked:border-foreground"
    />
  );
}

const icons = categoryIcons.map(({ key, label, icon: Icon }) => ({
  value: key,
  label,
  content: <Icon aria-hidden className="size-4.5" strokeWidth={1.75} />,
}));

/** The icon of a category. The value is a key for `categoryIcon()`. */
export function IconPicker(props: PickerProps<string>) {
  return (
    <RadioTiles
      {...props}
      options={icons}
      className="grid max-h-56 grid-cols-[repeat(auto-fill,minmax(2.25rem,1fr))] gap-1 overflow-y-auto p-0.5"
      tileClassName="h-9 tap-high rounded-md text-muted-foreground hover:bg-muted hover:text-foreground has-checked:bg-primary has-checked:text-primary-foreground"
    />
  );
}
