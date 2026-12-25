import type { Transaction } from '@/shared/transactions';
import { useDialogs } from '../records/changes';
import { RuleDialog } from './rule-dialog';
import { valuesLike } from './values';

/**
 * The form for a rule like a transaction: render `dialog` once, and open it with `create`. Closing
 * it gives the focus to `finalFocus`, because the row may be gone by then.
 */
export function useRuleFrom(finalFocus: () => HTMLElement | null) {
  const { shown, key, open, props } = useDialogs<Transaction>();
  return {
    create: open,
    dialog: shown && (
      <RuleDialog key={key} start={valuesLike(shown)} finalFocus={finalFocus} {...props} />
    ),
  };
}
