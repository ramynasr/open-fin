import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { toast } from 'sonner';
import type { Reference } from '@/shared/reference';
import { planOffer, type RuleOffer } from '@/shared/rule-offer';
import type { KnownRecords, RuleConditions } from '@/shared/rules';
import type { Transaction } from '@/shared/transactions';
import { api, send } from '@/web/lib/api';
import { invalidate } from '@/web/lib/invalidation';
import { referenceQueryOptions } from '@/web/lib/reference';
import { type Lookup, toLookup } from '../transactions/lookup';
import { rulesQuery } from './queries';
import { ruleTitle } from './words';

/**
 * The offer that shows, or is being made. There is one at a time, so that filing many transactions
 * does not pile them up. Each has an id of its own: a message is only taken away in the next frame,
 * and one with the same id would go with it.
 */
let latest = 0;
const nameOffer = (number: number) => `rule-offer-${number}`;
const offerTime = 10_000;

const knownIn = ({ accounts, categories, tags }: Reference): KnownRecords => ({
  accountIds: new Set(accounts.map(({ id }) => id)),
  tagIds: new Set(tags.map(({ id }) => id)),
  categories: new Map(categories.map(({ id, kind }) => [id, { isTransfer: kind === 'transfer' }])),
});

/** For example "bank texts with “MAPLE BEAN”", or null when it is about the payee. */
function sayText({ payee }: RuleConditions): string | null {
  if (payee?.field !== 'original') return null;
  const text = `“${payee.groups[0]?.join(' ')}”`;
  if (payee.match === 'contains') return `bank texts with ${text}`;
  return payee.match === 'exact' ? `the bank text ${text}` : `bank texts that start with ${text}`;
}

/** What saying yes does. */
function describe({ kind, rule, conditions }: RuleOffer, lookup: Lookup): string {
  if (kind === 'payee' && rule) {
    return `This changes your rule “${ruleTitle(rule, lookup)}”, which gives this payee its name.`;
  }
  const what = sayText(conditions) ?? 'this payee';
  return rule ? `This changes your rule for ${what}.` : `This makes a rule for ${what}.`;
}

/** What is so from now on. It must be true for whatever comes in next. */
function confirm(
  { kind, rule, conditions }: RuleOffer,
  payee: string,
  category: string,
  lookup: Lookup,
) {
  if (kind === 'payee' && rule) {
    return `Your rule “${ruleTitle(rule, lookup)}” now gives the category ${category}`;
  }
  const text = sayText(conditions);
  if (!text) return `“${payee}” is always ${category} from now on`;
  const isOne = conditions.payee?.match === 'exact';
  return `${text.charAt(0).toUpperCase()}${text.slice(1)} ${isOne ? 'is' : 'are'} always ${category} from now on`;
}

/** Pressing a button in a message takes the message away, and with it the focus. */
function focusTable() {
  if (document.querySelector('[role=dialog]')) return;
  document
    .querySelector<HTMLElement>('[role=grid], [role=treegrid]')
    ?.focus({ preventScroll: true });
}

async function save({ rule, update, goesFirst, create }: RuleOffer): Promise<string> {
  if (!rule) return (await send(api.rules.$post({ json: create }))).id;
  const param = { id: rule.id };
  await send(api.rules[':id'].$patch({ param, json: update }));
  if (goesFirst) await send(api.rules[':id'].move.$post({ param, json: { after: null } }));
  return rule.id;
}

/**
 * Offers a rule after the owner gave a transaction another category; `planOffer` says which one. Call
 * it also when the category was taken away: that ends the offer from before. `openRule` shows a rule
 * in Settings.
 */
export async function offerRule(
  client: QueryClient,
  saved: Transaction,
  openRule: (ruleId: string) => void,
) {
  const { payeeName, categoryId, parts, transfer } = saved;
  toast.dismiss(nameOffer(latest));
  const offer = ++latest;
  if (!payeeName || !categoryId || parts.length > 0 || transfer) return;
  const reference = client.getQueryData<Reference>(referenceQueryOptions.queryKey);
  const category = reference?.categories.find(({ id }) => id === categoryId);
  if (!reference || !category) return;
  const lookup = toLookup(reference);

  const plan = async () => {
    const rules = await client.fetchQuery({ ...rulesQuery, staleTime: 0 });
    const names = reference.payees.map(({ name }) => name);
    return planOffer(saved, rules, knownIn(reference), names);
  };
  let first: RuleOffer | null;
  try {
    first = await plan();
  } catch {
    // The category is saved, so that is nothing to bother the owner with.
    return;
  }
  if (!first || offer !== latest) return;

  async function accept() {
    focusTable();
    try {
      // The rules may have changed since the offer was made.
      const now = await plan();
      const id = now && (await save(now));
      toast.success(
        now
          ? confirm(now, payeeName ?? '', category?.name ?? '', lookup)
          : 'Your rules do that already',
        {
          duration: offerTime,
          action: id ? { label: 'Open rule', onClick: () => openRule(id) } : undefined,
        },
      );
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
    description: describe(first, lookup),
    action: { label: 'Always', onClick: () => void accept() },
  });
}

/** `offerRule` for a component or its hooks. */
export function useOfferRule() {
  const client = useQueryClient();
  // Some tests show a part of the app without its pages.
  const router = useRouter({ warn: false });
  return (saved: Transaction) =>
    void offerRule(client, saved, (rule) =>
      router.navigate({ to: '/settings/rules', search: { rule } }),
    );
}
