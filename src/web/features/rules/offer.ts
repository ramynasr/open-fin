import type { QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { nameKey } from '@/shared/names';
import type { Reference } from '@/shared/reference';
import type { RuleConditions, RuleItem } from '@/shared/rules';
import type { Transaction } from '@/shared/transactions';
import { api, send } from '@/web/lib/api';
import { invalidate } from '@/web/lib/invalidation';
import { referenceQueryOptions } from '@/web/lib/reference';
import { rulesQuery } from './queries';

/**
 * The offer that shows, or is being made. There is one at a time, so that filing many transactions
 * does not pile them up. Each has an id of its own: a message is only taken away in the next frame,
 * and one with the same id would go with it.
 */
let latest = 0;
const nameOffer = (number: number) => `rule-offer-${number}`;
const offerTime = 10_000;

const onlyPayee = (name: string): RuleConditions => ({
  payee: { field: 'payee', match: 'exact', groups: [[name]] },
});

/** Whether this payee, with nothing else, is what the rule looks for. */
function isForPayee({ conditions }: RuleItem, name: string) {
  if (!conditions?.payee || conditions.accountIds || conditions.amount) return false;
  const { field, match, groups } = conditions.payee;
  const [[text = ''] = []] = groups;
  return (
    field === 'payee' && match === 'exact' && groups.length === 1 && nameKey(text) === nameKey(name)
  );
}

/**
 * Offers a rule after the owner gave a transaction another category. A payee has at most one rule
 * that was made here: a later offer changes its category.
 */
export async function offerRule(client: QueryClient, saved: Transaction) {
  const { payeeName, categoryId, parts, transfer, originalDescription } = saved;
  toast.dismiss(nameOffer(latest));
  const offer = ++latest;
  if (!payeeName || !categoryId || parts.length > 0 || transfer) return;
  const reference = client.getQueryData<Reference>(referenceQueryOptions.queryKey);
  const category = reference?.categories.find(({ id }) => id === categoryId);
  if (!category) return;

  /** It runs on entries by hand when this was one, or it would never find another like it. */
  const isManual = !originalDescription;
  const findRule = async () => {
    const rules = await client.fetchQuery({ ...rulesQuery, staleTime: 0 });
    return rules.find((rule) => isForPayee(rule, payeeName));
  };
  try {
    const rule = await findRule();
    const isRight = rule?.enabled && rule.actions?.categoryId === categoryId;
    if (isRight && (rule.applyToManual || !isManual)) return;
  } catch {
    // The category is saved, so that is nothing to bother the owner with.
    return;
  }
  if (offer !== latest) return;

  // First, because it was asked for after all the others, and the first rule that fits decides.
  async function accept() {
    try {
      const rule = await findRule();
      if (rule) {
        const actions = { ...rule.actions, categoryId: category?.id };
        const applyToManual = rule.applyToManual || isManual;
        const json = { actions, applyToManual, enabled: true };
        const param = { id: rule.id };
        await send(api.rules[':id'].$patch({ param, json }));
        await send(api.rules[':id'].move.$post({ param, json: { after: null } }));
      } else {
        const conditions = onlyPayee(payeeName ?? '');
        const actions = { categoryId: category?.id };
        const json = { conditions, actions, applyToManual: isManual, place: 'first' as const };
        await send(api.rules.$post({ json }));
      }
      toast.success(`“${payeeName}” is always ${category?.name} from now on`, {
        description: 'You can change this in Settings, under Rules.',
      });
    } catch (error) {
      toast.error((error as Error).message, {
        duration: offerTime,
        action: { label: 'Try again', onClick: () => void accept() },
      });
    }
    await invalidate(client, 'rules');
  }

  toast(`Always categorise “${payeeName}” as ${category.name}?`, {
    id: nameOffer(offer),
    duration: offerTime,
    description: 'This makes a rule for what comes in from now on.',
    action: { label: 'Always', onClick: () => void accept() },
  });
}
