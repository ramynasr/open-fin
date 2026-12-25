import { useQuery } from '@tanstack/react-query';
import type { GoalEntry } from '@/shared/goals';
import { type Currency, formatMoney } from '@/shared/money';
import { hiddenAmount, useAmountsHidden } from '@/web/components/money';
import { type ControlProps, OptionPicker } from '@/web/components/option-picker';
import { formatDate } from '@/web/lib/date-text';
import { useReference } from '@/web/lib/reference';
import { linkState } from './goal-text';
import { recentTransactionsQuery } from './queries';

interface TransactionPickerProps extends ControlProps {
  value: string | null;
  onChange: (value: string | null) => void;
  currency: Currency;
  /** The one that is linked already, which may be from longer ago. */
  linked?: GoalEntry['transaction'];
}

const none = 'none';

/** One of the latest transactions in a currency, or none. */
export function TransactionPicker({
  value,
  onChange,
  currency,
  linked,
  ...props
}: TransactionPickerProps) {
  const recent = useQuery(recentTransactionsQuery());
  const accounts = useReference().data?.accounts ?? [];
  const isHidden = useAmountsHidden();
  const describe = (id: string, payee: string, amount: number, date: string) => ({
    value: id,
    // The amount is searched as well, as part of the label.
    label: `${payee}, ${isHidden ? hiddenAmount : formatMoney(amount, currency)}`,
    detail: formatDate(date),
  });
  const rows = (recent.data?.items ?? []).filter(({ accountId }) =>
    accounts.some((account) => account.id === accountId && account.currency === currency),
  );
  const options = rows.map(({ id, payeeName, originalDescription, amount, date }) =>
    describe(id, payeeName ?? originalDescription ?? 'No payee', amount, date),
  );
  if (linked && !options.some(({ value: id }) => id === linked.id)) {
    const { id, payee, amount, date } = linked;
    const state = linkState(linked, currency);
    const name = payee ?? 'No payee';
    options.unshift(
      state
        ? { value: id, label: `${name}, ${state}`, detail: formatDate(date) }
        : describe(id, name, amount, date),
    );
  }
  return (
    <OptionPicker
      {...props}
      label="Transaction"
      value={value ?? none}
      onChange={(next) => onChange(next === none ? null : next)}
      options={[{ value: none, label: 'None' }, ...options]}
      source={recent}
      limit={50}
    />
  );
}
