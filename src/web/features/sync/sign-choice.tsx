import { RadioTiles } from '@/web/components/radio-tiles';

const options = [
  { value: 'below', label: 'With a minus' },
  { value: 'above', label: 'Without a minus' },
] as const;

/** How the bank writes money out. Nothing is chosen until the owner does it. */
export const SignChoice = ({
  label,
  isInverted,
  onChange,
}: {
  label: string;
  isInverted: boolean | null;
  onChange: (isInverted: boolean) => void;
}) => (
  <RadioTiles
    label={label}
    options={options}
    value={isInverted === null ? null : isInverted ? 'above' : 'below'}
    onChange={(value) => onChange(value === 'above')}
    className="flex flex-wrap gap-2"
    tileClassName="h-9 tap-high rounded-lg border px-3 max-md:h-10 has-checked:border-ring has-checked:bg-accent has-checked:font-medium"
  />
);
