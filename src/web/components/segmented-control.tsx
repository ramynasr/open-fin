import { RadioTiles, type RadioTilesProps } from './radio-tiles';

/** Switches between a few views of the same thing. For more than about five, use a `Select`. */
export function SegmentedControl<V extends string>(
  props: Pick<RadioTilesProps<V>, 'label' | 'options' | 'value' | 'onChange'>,
) {
  return (
    <RadioTiles
      {...props}
      className="no-scrollbar inline-flex max-w-full gap-0.5 overflow-x-auto rounded-lg [--tap:--spacing(9)] bg-muted p-0.5"
      tileClassName="h-7 tap-high shrink-0 pointer-coarse:[&>input]:-inset-y-0.5 gap-1.5 rounded-md px-3 text-muted-foreground hover:text-foreground has-checked:bg-card has-checked:font-medium has-checked:text-foreground has-checked:shadow-sm has-focus-visible:ring-inset"
    />
  );
}
