import type { AccountRef } from '@/shared/reference';
import { useReference } from '@/web/lib/reference';
import { chosenIn, OptionPicker, type PickerProps } from './option-picker';

const kindLabels: Record<AccountRef['kind'], string> = {
  cash: 'Cash',
  credit: 'Credit',
  loan: 'Loans',
};

/** Accounts by kind. Closed and hidden ones are left out, unless they are chosen already. */
export function AccountPicker({
  includeHidden = false,
  ...props
}: PickerProps & { includeHidden?: boolean }) {
  const reference = useReference();
  const chosen = chosenIn(props);
  const options = (reference.data?.accounts ?? [])
    .filter(({ id, closed, hidden }) => includeHidden || !(closed || hidden) || chosen.includes(id))
    .map(({ id, name, kind, currency, closed, hidden }) => ({
      value: id,
      label: name,
      group: kindLabels[kind],
      detail: [currency !== 'CAD' && currency, closed ? 'Closed' : hidden && 'Hidden']
        .filter(Boolean)
        .join(' · '),
    }));
  return <OptionPicker {...props} options={options} source={reference} />;
}
