import { type Account, type AccountKind, type AccountType, kindOf } from '@/shared/accounts';

export const typeLabels: Record<AccountType, string> = {
  chequing: 'Chequing',
  savings: 'Savings',
  cash: 'Cash on hand',
  credit_card: 'Credit card',
  line_of_credit: 'Line of credit',
  mortgage: 'Mortgage',
  loan: 'Loan',
};

export const kindLabels: Record<AccountKind, string> = {
  cash: 'Cash',
  credit: 'Credit',
  loan: 'Loans',
};

/** Whether the balance is normally money owed, and so negative. */
export const isDebt = (type: AccountType) => kindOf(type) !== 'cash';

/** "Chequing · Copper Loon Bank" */
export const describeAccount = ({ type, institution }: Pick<Account, 'type' | 'institution'>) =>
  [typeLabels[type], institution].filter(Boolean).join(' · ');
