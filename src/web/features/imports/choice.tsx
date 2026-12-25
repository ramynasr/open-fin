import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/web/components/ui/select';

interface ChoiceProps<V extends string> {
  /** Names the control. Not shown. */
  label: string;
  /** Null while nothing is chosen. */
  value: V | null;
  options: readonly V[];
  labels: Record<V, string>;
  placeholder?: string;
  onChange: (value: V) => void;
  disabled?: boolean;
  className?: string;
}

/** A menu of a few fixed texts. */
export function Choice<V extends string>({
  label,
  value,
  options,
  labels,
  placeholder,
  onChange,
  disabled,
  className = 'w-full',
}: ChoiceProps<V>) {
  return (
    <Select
      items={labels}
      value={value}
      onValueChange={(next) => next && next !== value && onChange(next as V)}
      disabled={disabled}
    >
      <SelectTrigger aria-label={label} className={`max-md:h-10 ${className}`}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false}>
        {options.map((option) => (
          <SelectItem key={option} value={option}>
            {labels[option]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
