import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { toast } from 'sonner';
import type { Reference } from '@/shared/reference';
import type { RuleOffer } from '@/shared/rule-offer';
import type { RuleConditions, RuleItem } from '@/shared/rules';
import type { Transaction } from '@/shared/transactions';
import { api, isForReplaced, send } from '@/web/lib/api';
import { type Records, recordsNow } from '@/web/lib/data-version';
import { referenceQueryOptions } from '@/web/lib/reference';
import { type Lookup, toLookup } from '../transactions/lookup';
import { refreshAfterChange } from './queries';
import { ruleTitle } from './words';

/**
 * The offer that shows, or is being made. There is one at a time, so that filing many transactions
 * does not pile them up. Each has an id of its own: a message is only taken away in the next frame,
 * and one with the same id would go with it.
 */
let latest = 0;
const nameOffer = (number: number) => `rule-offer-${number}`;
const offerTime = 10_000;

/** A rule that is offered, which was tried and does what the message says. */
type Tried = Exclude<RuleOffer, { kind: 'form' }>;

/** For example "bank texts with “MAPLE BEAN”", or null when it is about the payee. */
function sayText(conditions: RuleConditions | null): string | null {
  const payee = conditions?.payee;
  if (payee?.field !== 'original') return null;
  const text = `“${payee.groups[0]?.join(' ')}”`;
  if (payee.match === 'contains') return `bank texts with ${text}`;
  return payee.match === 'exact' ? `the bank text ${text}` : `bank texts that start with ${text}`;
}

interface Names {
  payee: string;
  category: string;
  lookup: Lookup;
}

function ask({ rule }: Tried, { payee, category }: Names): string {
  if (rule.conditions?.payee?.field !== 'payee') {
    return `Always categorise transactions like this as ${category}?`;
  }
  return `Always categorise “${payee}” as ${category}${rule.applyToManual ? ' when you enter it' : ''}?`;
}

/** What saying yes does. */
function describe(offer: Tried, { lookup }: Names): string {
  if (offer.kind === 'change' && offer.givesPayee) {
    return `This changes your rule “${ruleTitle(offer.rule, lookup)}”, which gives this payee its name.`;
  }
  const what = sayText(offer.rule.conditions) ?? 'this payee';
  const imports = 'It also files imports that come with this name.';
  if (offer.kind === 'change') {
    return `This changes your rule for ${what}.${offer.filesImports ? ` ${imports}` : ''}`;
  }
  const { rule, over } = offer;
  const sure = over.filter(({ isUnsure }) => !isUnsure);
  const wins = sayRules(sure, lookup);
  const always = sure.every(({ isLimited }) => isLimited) ? ', whatever the amount or account' : '';
  const unsure = over.filter(({ isUnsure }) => isUnsure);
  const mayWin = sayRules(unsure, lookup);
  const look = unsure.length > 1 ? 'look' : 'looks';
  return [
    `This makes a rule for ${what}, at the top of your rules.`,
    ...(rule.applyToManual ? [imports] : []),
    ...(wins ? [`It wins over ${wins}${always}.`] : []),
    ...(mayWin
      ? [
          `It may ${wins ? 'also ' : ''}win over ${mayWin}, which ${look} for a pattern in the payee.`,
        ]
      : []),
  ].join(' ');
}

/** For example "“Catering” and 2 more", or null when there are none. */
function sayRules([first, ...more]: Pick<RuleItem, 'name' | 'actions'>[], lookup: Lookup) {
  if (!first) return null;
  return `“${ruleTitle(first, lookup)}”${more.length > 0 ? ` and ${more.length} more` : ''}`;
}

/** What is so from now on, and no more than was tried. */
function confirm(offer: Tried, { payee, category, lookup }: Names) {
  if (offer.kind === 'change' && offer.givesPayee) {
    return `Your rule “${ruleTitle(offer.rule, lookup)}” now gives the category ${category}`;
  }
  const { conditions, applyToManual } = offer.rule;
  const text = sayText(conditions);
  if (!text) {
    return `“${payee}” is always ${category} from now on${applyToManual ? ' when you enter it' : ''}`;
  }
  const isOne = conditions?.payee?.match === 'exact';
  return `${text.charAt(0).toUpperCase()}${text.slice(1)} ${isOne ? 'is' : 'are'} always ${category} from now on`;
}

/** Pressing a button in a message takes the message away, and with it the focus. */
function focusTable() {
  if (document.querySelector('[role=dialog]')) return;
  document
    // The grid of a chart takes no focus itself, only its figures do.
    .querySelector<HTMLElement>('[role=grid][tabindex], [role=treegrid][tabindex]')
    ?.focus({ preventScroll: true });
}

async function save(offer: Tried, records: Records): Promise<string> {
  if (offer.kind === 'add') {
    return (await send(api.rules.$post({ json: offer.rule }, records))).id;
  }
  const { id, version } = offer.rule;
  const json = { actions: offer.actions, version };
  await send(api.rules[':id'].$patch({ param: { id }, json }, records));
  return id;
}

/** Whether the owner would still agree to the same. */
const isSameOffer = (one: Tried, other: RuleOffer) => {
  const parts = (offer: RuleOffer) =>
    offer.kind === 'change'
      ? [offer.rule.id, offer.rule.version, offer.actions, offer.filesImports]
      : offer;
  return JSON.stringify(parts(one)) === JSON.stringify(parts(other));
};

/** Where the messages lead to, both in Settings. */
interface Pages {
  openRule: (ruleId: string) => void;
  /** The form for a new rule, filled in from the transaction. */
  makeRule: (transactionId: string) => void;
}

/**
 * Offers a rule after the owner gave a transaction another category. The server says which one, once
 * it has tried it. Call it also when the category was taken away: that ends the offer from before.
 */
export async function offerRule(client: QueryClient, saved: Transaction, pages: Pages) {
  const { id: transactionId, payeeName, categoryId, parts, transfer } = saved;
  toast.dismiss(nameOffer(latest));
  const number = ++latest;
  if (!payeeName || !categoryId || parts.length > 0 || transfer) return;
  const reference = client.getQueryData<Reference>(referenceQueryOptions.queryKey);
  const category = reference?.categories.find(({ id }) => id === categoryId)?.name;
  if (!reference || !category) return;
  const names: Names = { payee: payeeName, category, lookup: toLookup(reference) };

  const plan = (records: Records) =>
    send(api.rules.offer.$get({ query: { transactionId, categoryId } }, records));

  function show(offer: RuleOffer) {
    const options = { id: nameOffer(number), duration: offerTime };
    if (offer.kind === 'form') {
      toast('Make a rule for transactions like this?', {
        ...options,
        description:
          'Your other rules may decide first, so look at what it finds before you save it.',
        action: { label: 'Make a rule…', onClick: () => pages.makeRule(transactionId) },
      });
      return;
    }
    toast(ask(offer, names), {
      ...options,
      description: describe(offer, names),
      action: { label: 'Always', onClick: () => void accept(offer) },
    });
  }

  async function accept(offer: Tried) {
    focusTable();
    const records = recordsNow();
    try {
      // The rules may have changed since the offer was made.
      const now = await plan(records);
      if (now && !isSameOffer(offer, now)) {
        // Others by now, so this asks once more.
        void offerRule(client, saved, pages);
        return;
      }
      const ruleId = now && (await save(offer, records));
      // Before the message, whose button leads to the list.
      void refreshAfterChange(client);
      toast.success(now ? confirm(offer, names) : 'Your rules do that already', {
        duration: offerTime,
        action: ruleId ? { label: 'Open rule', onClick: () => pages.openRule(ruleId) } : undefined,
      });
    } catch (error) {
      void refreshAfterChange(client);
      toast.error((error as Error).message, {
        duration: offerTime,
        action: isForReplaced(error)
          ? undefined
          : { label: 'Try again', onClick: () => void accept(offer) },
      });
    }
  }

  try {
    const offer = await plan(recordsNow());
    if (offer && number === latest) show(offer);
  } catch {
    // The category is saved, so that is nothing to bother the owner with.
  }
}

/** `offerRule` for a component or its hooks. */
export function useOfferRule() {
  const client = useQueryClient();
  // Some tests show a part of the app without its pages.
  const router = useRouter({ warn: false });
  const to = '/settings/rules';
  return (saved: Transaction) =>
    void offerRule(client, saved, {
      openRule: (rule) => router.navigate({ to, search: { rule } }),
      makeRule: (like) => router.navigate({ to, search: { like } }),
    });
}
