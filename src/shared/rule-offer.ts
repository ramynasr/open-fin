import { z } from 'zod';
import { idSchema } from './ids.ts';
import type { RuleActions, RuleConditions, RuleCreate, RuleItem } from './rules.ts';
import type { Transaction } from './transactions.ts';

/* What rule to offer after the owner gave a transaction another category. */

type Texts = Pick<Transaction, 'originalDescription' | 'payeeName'>;

const longestWords = 200;
const mostWords = 6;
/** Fewer letters than these are found in the middle of too many other texts. */
const fewestLetters = 4;

/**
 * What finds others like this transaction: the words of its bank text, or its payee without one. A
 * word with a number in it is mostly that of the shop, the terminal or the payment, so it is left
 * out, but not the first one, which can be the name.
 */
export function conditionsLike({ originalDescription, payeeName }: Texts): RuleConditions {
  const text = originalDescription?.trim();
  if (!text) return onlyPayee(payeeName ?? '');
  const words = text
    .split(/[\s"]+/)
    .filter((word) => word !== '' && word.length <= longestWords)
    .filter((word, index) => !/\d/.test(word) || (index === 0 && /\p{L}/u.test(word)))
    .slice(0, mostWords);
  if (words.join('').replaceAll(/[^\p{L}\d]/gu, '').length >= fewestLetters) {
    return { payee: { field: 'original', match: 'contains', groups: [words] } };
  }
  const match = text.length > longestWords ? 'starts_with' : 'exact';
  return { payee: { field: 'original', match, groups: [[text.slice(0, longestWords)]] } };
}

const onlyPayee = (name: string): RuleConditions => ({
  payee: { field: 'payee', match: 'exact', groups: [[name]] },
});

/** `GET /api/rules/offer`, after the owner gave the transaction this category. */
export const ruleOfferRequest = z.strictObject({ transactionId: idSchema, categoryId: idSchema });

/**
 * What to offer. A rule to change or to add was tried on the same bank text, or on the same entry by
 * hand, and gives it the category. `form` promises nothing: no such rule was found, so the owner
 * makes one and sees what it does.
 */
export type RuleOffer =
  | {
      kind: 'change';
      rule: RuleItem;
      /** What the rule does from then on. */
      actions: RuleActions;
      /** It also gives the payee its name, and may look for something else than the text. */
      givesPayee: boolean;
      /** It is for a payee entered by hand, and an import with that name gets the category too. */
      filesImports: boolean;
    }
  | {
      kind: 'add';
      rule: Pick<RuleCreate, 'conditions' | 'actions' | 'applyToManual' | 'place'>;
      /**
       * Rules that decide on some of these now and no longer will: they give another category, or keep
       * the rules below from giving any. Limited ones are for some amounts or accounts. Of an unsure
       * one it is only known that it looks for a pattern in the payee, which can fit a name that nobody
       * knows yet.
       */
      over: (Pick<RuleItem, 'name' | 'actions'> & { isLimited: boolean; isUnsure: boolean })[];
    }
  | { kind: 'form' };
