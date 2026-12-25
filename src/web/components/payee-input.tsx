import { Autocomplete } from '@base-ui/react/autocomplete';
import type { ComponentProps } from 'react';
import { foldText, nameKey } from '@/shared/names';
import type { PayeeRef } from '@/shared/reference';
import { Input } from '@/web/components/ui/input';
import { useReference } from '@/web/lib/reference';
import {
  type Option,
  OptionPicker,
  OptionPopup,
  OptionRow,
  type PickerProps,
} from './option-picker';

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

  return (
    <Autocomplete.Root<Option>
      items={payees.map(toOption)}
      itemToStringValue={({ label }) => label}
      filter={({ label }, query) => foldText(label).includes(foldText(query.trim()))}
      limit={50}
      value={value}
      onValueChange={(name, { reason }) => {
        // Escape would empty the field, also when it was pressed to close the form around it.
        if (reason === 'escape-key') return;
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

/** Known payees only, for example to filter by them. */
export function PayeePicker(props: PickerProps) {
  const reference = useReference();
  return (
    <OptionPicker
      {...props}
      options={(reference.data?.payees ?? []).map(toOption)}
      source={reference}
    />
  );
}
