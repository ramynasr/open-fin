import { Autocomplete } from '@base-ui/react/autocomplete';
import { type ComponentProps, useState } from 'react';
import { none } from '@/shared/filters';
import { matchText, nameKey } from '@/shared/names';
import type { PayeeRef } from '@/shared/reference';
import { Input } from '@/web/components/ui/input';
import { useFormEdited } from '@/web/lib/form-edited';
import { useReference } from '@/web/lib/reference';
import {
  chosenIn,
  type Option,
  OptionPicker,
  OptionPopup,
  OptionRow,
  type PickerProps,
} from './option-picker';

/** There can be thousands of payees, and nobody reads through them. */
const shownAtOnce = 50;

const toOption = ({ id, name, usageCount }: PayeeRef): Option => ({
  value: id,
  label: name,
  detail: usageCount === 1 ? 'once' : `${usageCount} times`,
});

interface PayeeInputProps
  extends Omit<ComponentProps<'input'>, 'value' | 'defaultValue' | 'onChange' | 'type'> {
  value: string;
  /** Gets the text, and the payee that has this name if there is one. Any other name is new. */
  onChange: (name: string, payee: PayeeRef | null) => void;
}

/** The name of a payee: a known one, the most used first, or any new name. */
export function PayeeInput({ value, onChange, onBlur, ...props }: PayeeInputProps) {
  // While the names are missing this is a plain text field, which is still of use.
  const { data } = useReference();
  const payees = data?.payees ?? [];
  const onEdit = useFormEdited();
  const [isOpen, setIsOpen] = useState(false);
  const query = matchText(value.trim());
  const suggestions = payees.filter(({ name }) => matchText(name).includes(query));
  // An open list hides the rest of the form from screen readers and takes the first Escape, so there
  // is none without anything in it.
  const isListed = isOpen && suggestions.length > 0;

  return (
    <Autocomplete.Root<Option>
      items={suggestions.slice(0, shownAtOnce).map(toOption)}
      itemToStringValue={({ label }) => label}
      filter={null}
      open={isListed}
      onOpenChange={setIsOpen}
      value={value}
      onValueChange={(name, { reason }) => {
        // Escape would empty the field, also when it was pressed to close the form around it.
        if (reason === 'escape-key') return;
        onEdit();
        // The popup asks to close only a list that is there, and all names would show up now.
        if (name === '') setIsOpen(false);
        onChange(name, payees.find((payee) => nameKey(payee.name) === nameKey(name)) ?? null);
      }}
    >
      <Autocomplete.Input
        render={<Input />}
        placeholder="Who was it?"
        {...props}
        onBlur={(event) => {
          // Or the list would open by itself once there is something in it.
          if (!isListed) setIsOpen(false);
          onBlur?.(event);
        }}
      />
      <OptionPopup label="Payees" empty={null}>
        {(option: Option) => <OptionRow key={option.value} option={option} isSearching />}
      </OptionPopup>
    </Autocomplete.Root>
  );
}

type PayeePickerProps = PickerProps & {
  /** Leaves out the payees it is false for, unless they are chosen already. */
  offers?: (payee: PayeeRef) => boolean;
  /** Offers "No payee", whose value is `none`. */
  allowNone?: boolean;
};

/** Known payees only, for example to filter by them. */
export function PayeePicker({ offers = () => true, allowNone, ...props }: PayeePickerProps) {
  const reference = useReference();
  const chosen = chosenIn(props);
  const options = (reference.data?.payees ?? [])
    .filter((payee) => chosen.includes(payee.id) || offers(payee))
    .map(toOption);
  if (allowNone) options.unshift({ value: none, label: 'No payee' });
  return <OptionPicker {...props} options={options} source={reference} limit={shownAtOnce} />;
}
