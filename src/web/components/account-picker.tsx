import type { AccountRef } from '@/shared/reference';
import { useDefaultCurrency } from '@/web/lib/preferences';
import { useReference } from '@/web/lib/reference';
import { chosenIn, OptionPicker, type PickerProps } from './option-picker';

const kindLabels: Record<AccountRef['kind'], string> = {
  cash: 'Cash',
  credit: 'Credit',
  loan: 'Loans',
};

type AccountPickerProps = PickerProps & {
  includeHidden?: boolean;
  /** Leaves out the accounts it is false for, unless they are chosen already. */
  offers?: (account: AccountRef) => boolean;
};

/** Accounts by kind. Closed and hidden ones are left out, unless they are chosen already. */
export function AccountPicker({
  includeHidden = false,
  offers = () => true,
  ...props
}: AccountPickerProps) {
  const reference = useReference();
  const usualCurrency = useDefaultCurrency();
  const chosen = chosenIn(props);
  const options = (reference.data?.accounts ?? [])
    .filter(
      (account) =>
        chosen.includes(account.id) ||
        ((includeHidden || !(account.closed || account.hidden)) && offers(account)),
    )
    .map(({ id, name, kind, currency, closed, hidden }) => ({
      value: id,
      label: name,
      group: kindLabels[kind],
      detail: [currency !== usualCurrency && currency, closed ? 'Closed' : hidden && 'Hidden']
        .filter(Boolean)
        .join(' · '),
    }));
  return <OptionPicker {...props} options={options} source={reference} />;
}
