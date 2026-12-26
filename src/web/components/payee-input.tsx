import { Autocomplete } from '@base-ui/react/autocomplete';
import type { ComponentProps } from 'react';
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
export function PayeeInput({ value, onChange, ...props }: PayeeInputProps) {
  // While the names are missing this is a plain text field, which is still of use.
  const { data } = useReference();
  const payees = data?.payees ?? [];
  const onEdit = useFormEdited();

  return (
    <Autocomplete.Root<Option>
      items={payees.map(toOption)}
      itemToStringValue={({ label }) => label}
      filter={({ label }, query) => matchText(label).includes(matchText(query))}
      limit={shownAtOnce}
      value={value}
      onValueChange={(name, { reason }) => {
        // Escape would empty the field, also when it was pressed to close the form around it.
        if (reason === 'escape-key') return;
        onEdit();
        onChange(name, payees.find((payee) => nameKey(payee.name) === nameKey(name)) ?? null);
      }}
    >
      <Autocomplete.Input render={<Input />} placeholder="Who was it?" {...props} />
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
