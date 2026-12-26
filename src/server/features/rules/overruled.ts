import { setImmediate as breathe } from 'node:timers/promises';
import { matchText } from '../../../shared/names.ts';
import type { RuleOffer } from '../../../shared/rule-offer.ts';
import {
  fitsAmount,
  type KnownRecords,
  prepareRules,
  type ReadyRule,
  type RuleConditions,
  type RuleItem,
  type RuleRow,
  textsOf,
} from '../../../shared/rules.ts';

/* Which rules decide today on what a new rule above all others will decide on. */

/** Of rules tried on an amount, which together take less than 20 ms. */
const stepsInSlice = 1_000_000;

type Overruled = Extract<RuleOffer, { kind: 'add' }>['over'][number];

interface Candidate {
  rule: RuleItem;
  /** Without its accounts and amounts. */
  ready: ReadyRule;
  accounts: ReadonlySet<string> | null;
  amount: RuleConditions['amount'];
  /** It has either of those. */
  isLimited: boolean;
  /** The pattern it looks for in the payee, if that is what it does. */
  pattern: string | null;
}

/** Some transactions that the new rule finds, whatever their amount and account. */
interface Situation {
  /** The rules that find these too, in their order. */
  matching: Candidate[];
  /** Whether a rule may be one that is overruled here. */
  counts: (candidate: Candidate) => boolean;
}

interface About {
  known: KnownRecords;
  /** The next one like the transaction, before any rule has seen it. */
  next: RuleRow;
  /** The payees it can come with. */
  names: (string | null)[];
  /** What the new rule gives. */
  categoryId: string;
}

/**
 * The rules that no longer decide, because the new one does. It tries the amounts and accounts at
 * which the limits of any rule begin and end, so a rule is only named when it does decide on some
 * now, and not when it never has a turn.
 *
 * The rule that gave the transaction its category is not named: changing that is what the owner has
 * just done. After an entry by hand that is only so for entries by hand, as the new rule files
 * imports with this payee too.
 */
export async function findOverruled(
  { known, next, names, categoryId }: About,
  rules: RuleItem[],
): Promise<Overruled[]> {
  const candidates = rules
    .filter(({ enabled }) => enabled)
    .flatMap((rule): Candidate[] => {
      const { payee, accountIds, amount } = rule.conditions ?? {};
      const conditions = { payee, accountIds: [next.accountId] };
      const [ready] = prepareRules([{ ...rule, conditions }], known).rules;
      if (!ready) return [];
      const isPattern = payee?.field === 'payee' && payee.match === 'regex';
      return [
        {
          ...{ rule, ready, amount, accounts: accountIds ? new Set(accountIds) : null },
          isLimited: !!(accountIds || amount),
          pattern: isPattern ? JSON.stringify(payee.groups) : null,
        },
      ];
    });
  const finding = (row: RuleRow) => {
    const texts = textsOf(row, { done: 0 });
    return candidates.filter(({ ready }) => ready.matches(row, texts, { done: 0 }));
  };

  // Most names are found by the same rules.
  const byName = new Map(
    names.map((payeeName) => {
      const matching = finding({ ...next, payeeName });
      return [matching.map(({ rule }) => rule.id).join(), matching];
    }),
  );
  const situations = [...byName.values()].map(
    (matching): Situation => ({ matching, counts: ({ isLimited }) => isLimited }),
  );
  if (next.isManual) {
    const matching = finding({ ...next, isManual: false });
    const counts = ({ isLimited, rule }: Candidate) => isLimited || !rule.applyToManual;
    situations.push({ matching, counts });
  }
  const sure = await findDeciding(situations, next, known, categoryId);

  // An import can also give a name that nobody knows yet, and a pattern can fit that one.
  const unsure = new Set<Candidate>();
  if (!next.isManual && next.originalDescription) {
    const found = new Set(situations.flatMap(({ matching }) => matching));
    const canFitNewName = patternsFor(next, next.originalDescription);
    const unknown = finding({ ...next, payeeName: null });
    const patterns = candidates.filter((one) => one.pattern && !found.has(one));
    const deciding = await findDeciding(
      patterns.filter(canFitNewName).map((one) => ({
        matching: candidates.filter(
          (other) => unknown.includes(other) || other.pattern === one.pattern,
        ),
        counts: (other) => other === one,
      })),
      next,
      known,
      categoryId,
    );
    for (const one of deciding) unsure.add(one);
  }

  return candidates
    .filter((one) => sure.has(one) || unsure.has(one))
    .map((one) => ({
      ...{ name: one.rule.name, actions: one.rule.actions },
      ...{ isLimited: one.isLimited, isUnsure: !sure.has(one) },
    }));
}

/** Those that decide on the category somewhere, and otherwise than the new rule. */
async function findDeciding(
  situations: Situation[],
  next: RuleRow,
  known: KnownRecords,
  categoryId: string,
): Promise<Set<Candidate>> {
  const deciding = new Set<Candidate>();
  let steps = 0;
  /** The one that decides on this amount, when the new rule will decide otherwise. */
  const findLoser = (rules: Candidate[], amount: number) => {
    let stopping: Candidate | null = null;
    for (const one of rules) {
      steps++;
      if (one.amount && !fitsAmount(amount, one.amount)) continue;
      const { stops, actions } = one.ready;
      if (stopping) {
        // It keeps this one from giving a category.
        if (actions.categoryId) return stopping;
      } else if (actions.categoryId) {
        return actions.categoryId === categoryId ? null : one;
      } else if (stops) stopping = one;
    }
    return null;
  };
  for (const { matching, counts } of situations) {
    for (const accountId of accountsFor(matching, known)) {
      const here = matching.filter(({ accounts }) => !accounts || accounts.has(accountId));
      for (const amount of amountsFor(here, next.amount)) {
        const one = findLoser(here, amount);
        if (one && counts(one)) deciding.add(one);
        if (steps < stepsInSlice) continue;
        steps = 0;
        await breathe();
      }
    }
  }
  return deciding;
}

/** One on each side of every amount at which a rule begins or ends to match, in and out. */
function amountsFor(matching: Candidate[], own: number): number[] {
  const sizes = matching.flatMap(({ amount }) => {
    const { value, max = value } = amount?.compare ?? {};
    if (value === undefined || max === undefined) return [];
    return [value - 1, value, value + 1, max - 1, max, max + 1];
  });
  const both = [1, Math.abs(own), ...sizes].filter((size) => size > 0);
  return [...new Set(both.flatMap((size) => [size, -size]))];
}

/** One of all accounts that the same rules look in. */
function accountsFor(matching: Candidate[], { accountIds }: KnownRecords): string[] {
  const wanted = matching.flatMap(({ accounts }) => (accounts ? [accounts] : []));
  return [
    ...new Map(
      [...accountIds].map((id) => [wanted.map((ids) => Number(ids.has(id))).join(''), id]),
    ).values(),
  ];
}

/**
 * Tells whether a pattern has to do with a bank text, so that it may fit a name that an import gives
 * it: it fits some of the words, or has a word that is in the text too. It is a guess, and what is
 * said about it is that it may be so.
 */
function patternsFor(next: RuleRow, original: string) {
  const text = matchText(original.slice(0, 200));
  const words = text.split(' ').slice(0, 12);
  const names = words.flatMap((_, from) =>
    words.slice(from).map((_, count) => words.slice(from, from + count + 1).join(' ')),
  );
  const texts = names.map((payeeName) => textsOf({ ...next, payeeName }, { done: 0 }));
  const inText = new Set(text.match(lettersInRow));
  return ({ ready, pattern }: Candidate) => {
    if (texts.some((one) => ready.matches(next, one, { done: 0 }))) return true;
    const sources: string[][] = JSON.parse(pattern ?? '[]');
    // Without what stands for a kind of letter, as in "\\bmaple".
    const inPattern = matchText(sources.join(' ').replaceAll(/\\\p{L}/gu, ' ')).match(lettersInRow);
    return inPattern?.some((word) => inText.has(word)) ?? false;
  };
}
const lettersInRow = /\p{L}{3,}/gu;
