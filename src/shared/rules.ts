import { z } from 'zod';
import { exclusionsFrom } from './exclusions.ts';
import { idSchema } from './ids.ts';
import { type ExclusionField, exclusionFields, type ManualField } from './lists.ts';
import type { Currency } from './money.ts';
import { foldText, nameKey } from './names.ts';
import { payeeAfter } from './payee-after.ts';
import { PatternError, readPattern, readPatterns, type Work } from './text-pattern.ts';

/* What a rule is, what the API says about rules, and at the end the engine that runs them. */

/** Text as rules compare it: without case, accents or more than one space at a time. */
export const matchText = (text: string): string => foldText(text).replaceAll(/\s+/g, ' ').trim();

/** Rules see no more of a text than this, and patterns no more than that. No bank writes as much. */
export const longestText = 1000;
const longestForPattern = 200;

/** A run looks at every transaction once for each rule, so there cannot be any number of them. */
export const mostRules = 300;
export const mostGroups = 50;
const mostWords = 10;
const mostAccounts = 200;
/** Adding tags is one write that nothing can come between, and takes longer with each of them. */
export const mostTags = 10;

export const textFields = ['original', 'payee'] as const;
export const textMatches = ['contains', 'exact', 'starts_with', 'regex'] as const;
export const amountMatches = ['equals', 'between', 'greater', 'less'] as const;

const words = z
  .string()
  .trim()
  .max(200, 'Use at most 200 characters')
  .refine((text) => matchText(text) !== '', 'Enter some text');

const textCondition = z
  .strictObject({
    /** The bank's own text, or the payee. A row without a bank text has only its payee for both. */
    field: z.enum(textFields),
    match: z.enum(textMatches),
    /**
     * Any one group may match. For `contains`, the words of a group must all be there, in that order.
     * The other matches take one text in each group.
     */
    groups: z
      .array(
        z
          .array(words)
          .min(1, 'Enter some text')
          .max(mostWords, `Use at most ${mostWords} words here, or put quotes around some of them`),
      )
      .min(1, 'Enter some text')
      .max(mostGroups, `Give at most ${mostGroups} texts`),
  })
  .superRefine(({ match, groups }, context) => {
    groups.forEach((group, index) => {
      const fault = (message: string) =>
        context.addIssue({ code: 'custom', path: ['groups', index], message });
      if (match !== 'contains' && group.length > 1) fault('Give one text here');
      const problem = match === 'regex' && patternProblem(group[0] ?? '');
      if (problem) fault(problem);
    });
    const sources = groups.map(([source = '']) => source);
    if (match !== 'regex' || sources.some(patternProblem)) return;
    const problem = problemOf(() => readPatterns(sources));
    if (problem) context.addIssue({ code: 'custom', path: ['groups'], message: problem });
  });

/** What is wrong with a pattern, or null. */
export const patternProblem = (source: string): string | null =>
  problemOf(() => {
    if (readPattern(source).test('')) {
      throw new PatternError('This pattern also fits no text at all');
    }
  });

function problemOf(read: () => unknown): string | null {
  try {
    read();
    return null;
  } catch (error) {
    if (error instanceof PatternError) return error.message;
    throw error;
  }
}

/** Zero is neither in nor out, so no rule about an amount finds it. */
const size = z.int('Enter an amount').min(0, 'Enter the amount without a minus');
const amountCondition = z.strictObject({
  direction: z.enum(['in', 'out']),
  /** Sizes in minor units, without a sign. `max` is only for `between`, which includes both. */
  compare: z
    .strictObject({ is: z.enum(amountMatches), value: size, max: size.optional() })
    .refine(({ is, max }) => (is === 'between') === (max !== undefined), {
      path: ['max'],
      message: 'Enter both amounts',
    })
    .refine(({ value, max = value }) => max >= value, {
      path: ['max'],
      message: 'Enter the larger amount here',
    })
    .refine(({ is, value, max }) => is === 'greater' || (max ?? value) > 0, {
      path: ['value'],
      message: 'Enter an amount above zero',
    })
    .optional(),
});

/** Every condition that is present must hold. Without any, a rule would match everything. */
export const ruleConditions = z
  .strictObject({
    payee: textCondition,
    /** Any one of these accounts. */
    accountIds: z
      .array(idSchema)
      .min(1, 'Choose an account')
      .max(mostAccounts, `Choose at most ${mostAccounts} accounts`),
    amount: amountCondition,
  })
  .partial()
  .refine(
    (conditions) => Object.values(conditions).some((condition) => condition !== undefined),
    'Choose what the rule looks for',
  );
export type RuleConditions = z.infer<typeof ruleConditions>;

/** A missing action leaves the field alone. */
export const ruleActions = z
  .strictObject({
    payeeName: z.string().trim().min(1, 'Enter a payee').max(200, 'Use at most 200 characters'),
    /**
     * Takes the payee from what follows the text that the rule looks for, where that is a name. It
     * needs a text that is `starts_with`.
     */
    payeeFromText: z.literal(true),
    categoryId: idSchema,
    /** Empty once the last of its tags was deleted. */
    addTagIds: z.array(idSchema).max(mostTags, `Choose at most ${mostTags} tags`),
    addNote: z.string().trim().min(1, 'Enter a note').max(2000, 'Use at most 2000 characters'),
    excludeFromPlan: z.boolean(),
    excludeFromReports: z.boolean(),
    reviewed: z.boolean(),
  })
  .partial()
  .refine(({ payeeName, payeeFromText }) => !(payeeName && payeeFromText), {
    path: ['payeeName'],
    message: 'Rename the payee, or take it from the text',
  });
export type RuleActions = z.infer<typeof ruleActions>;

/** Whether any action is left. A rule without one can still stop the others. */
export const doesSomething = (actions: RuleActions) =>
  Object.values(actions).some((value) =>
    Array.isArray(value) ? value.length > 0 : value !== undefined,
  );

/** Whether the rule looks for its text where the payee can follow it, if it takes that. */
export const canTakePayee = ({ payee }: RuleConditions, { payeeFromText }: RuleActions) =>
  !payeeFromText || payee?.match === 'starts_with';
export const cannotTakePayee = 'The payee can only follow a text that the bank text starts with';

const ruleFields = {
  /** May be empty: the app then says what the rule does instead. */
  name: z.string().trim().max(80, 'Use at most 80 characters'),
  enabled: z.boolean(),
  /** The rules below it do not see what it matches. */
  stopProcessing: z.boolean(),
  /** It also runs on what the owner enters by hand, when it is added. */
  applyToManual: z.boolean(),
  conditions: ruleConditions,
  actions: ruleActions,
};
const hasWork = {
  path: ['actions'],
  message: 'Choose what the rule does',
};

/** `POST /api/rules` */
export const ruleCreate = z
  .strictObject({
    ...ruleFields,
    name: ruleFields.name.default(''),
    enabled: ruleFields.enabled.default(true),
    stopProcessing: ruleFields.stopProcessing.default(false),
    applyToManual: ruleFields.applyToManual.default(false),
    /** Above or below the rules there are. */
    place: z.enum(['first', 'last']).default('last'),
  })
  .refine(({ actions, stopProcessing }) => stopProcessing || doesSomething(actions), hasWork)
  .refine(({ conditions, actions }) => canTakePayee(conditions, actions), {
    path: ['actions', 'payeeFromText'],
    message: cannotTakePayee,
  });
export type RuleCreate = z.infer<typeof ruleCreate>;

/** Of the rule as it was shown. When it is another by now, the answer is a 409 `rule_changed`. */
const version = z.string();

/** `PATCH /api/rules/:id`: only what changes. */
export const ruleUpdate = z.strictObject(ruleFields).partial().extend({ version });
export type RuleUpdate = z.infer<typeof ruleUpdate>;

/**
 * `POST /api/rules/:id/move`: puts it right below another, or first with null. One rule moves and
 * the others keep their order, so two windows can move rules without undoing each other's work.
 */
export const ruleMove = z.strictObject({ after: idSchema.nullable(), version });
export type RuleMove = z.infer<typeof ruleMove>;

/** What keeps a rule from doing all it says. */
export type RuleProblem =
  'unreadable' | 'account_gone' | 'category_gone' | 'tag_gone' | 'no_action';

export interface RuleItem {
  id: string;
  name: string;
  enabled: boolean;
  stopProcessing: boolean;
  applyToManual: boolean;
  /** Both are null when the app cannot read the rule. It then does not run. */
  conditions: RuleConditions | null;
  actions: RuleActions | null;
  /** How many transactions it changed something on, and when it last did. */
  matchCount: number;
  lastMatchedAt: string | null;
  problems: RuleProblem[];
  /**
   * Stands for all that the form of a rule holds. It is another one after a change of that, but not
   * after the rule is moved, used or turned on or off.
   */
  version: string;
}

const runFields = {
  /** Only what this rule decides, with the rules above it still going first. Left out: every rule. */
  ruleId: idSchema.optional(),
  /** Also change what the owner set by hand. */
  overwriteManual: z.boolean().default(false),
};

/**
 * `POST /api/rules/preview` changes nothing. A `draft` is a rule that is not saved yet: it takes the
 * place of the one in `ruleId`, or that of a new rule.
 */
export const rulePreviewRequest = z.strictObject({ ...runFields, draft: ruleCreate.optional() });
export type RulePreviewRequest = z.input<typeof rulePreviewRequest>;

/** `POST /api/rules/apply`, with the token of the preview the owner agreed to. */
export const ruleApplyRequest = z.strictObject({ ...runFields, token: z.string() });
export type RuleApplyRequest = z.input<typeof ruleApplyRequest>;

/** Counts of transactions. `changed`, `kept` and `unchanged` add up to `matched`. */
export interface RuleRunCounts {
  matched: number;
  changed: number;
  /** Those of `changed` with something else that the owner set by hand, and that stays. */
  partly: number;
  /** Nothing changes, because the owner set it by hand. */
  kept: number;
  /** It is like that already, or a rule further up decides. */
  unchanged: number;
}

export interface RulePreview extends RuleRunCounts {
  /** Stands for exactly these changes to these transactions as they are now. */
  token: string;
  /** Some of the matches, those that change first and then the newest. */
  samples: RuleSample[];
  /**
   * The rules that are left out, as on an import, because they take too long. When it is the one in
   * `ruleId` or `draft`, the preview is refused with 422 `rule_too_slow` instead.
   */
  slowRuleIds: string[];
}

export interface RuleSample {
  transactionId: string;
  date: string;
  accountId: string;
  currency: Currency;
  amount: number;
  payeeName: string | null;
  originalDescription: string | null;
  categoryId: string | null;
  changes: RuleChanges;
  /** Which rule decides on each field. A draft of a new rule is called `draft`. */
  by: RuleDecisions;
  kept: ManualField[];
}

/** The id of a new rule that is not saved yet. */
export const draftId = 'draft';

/*
 * The engine. Imports, entries by hand, previews and runs over what is there already all ask
 * the `matches` of each rule and give those that match to `decide`, so they cannot disagree. For one
 * row `runRules` does both at once. The engine reads and writes nothing and never throws.
 */

/** What a rule can see of a transaction. A split is never given to a rule, nor are its parts. */
export interface RuleRow {
  accountId: string;
  amount: number;
  payeeName: string | null;
  originalDescription: string | null;
  categoryId: string | null;
  tagIds: string[];
  notes: string | null;
  reviewed: boolean;
  excludeFromPlan: boolean;
  excludeFromReports: boolean;
  derivedExclusions: ExclusionField[];
  /** What the owner set by hand. */
  manualFields: ManualField[];
  /** The owner entered it, and no bank has reported it. */
  isManual: boolean;
  /** It is one side of a transfer, whose category follows from that. */
  isLinked: boolean;
  /** It is on its way in, so its payee may be new and is then written as it is here. */
  isDraft?: boolean;
}

export interface RuleChanges {
  payeeName?: string;
  categoryId?: string;
  addTagIds?: string[];
  notes?: string;
  reviewed?: boolean;
  excludeFromPlan?: boolean;
  excludeFromReports?: boolean;
}

/** The id of the rule that decides on a field, and on each tag. */
export type RuleDecisions = { [field in Exclude<ManualField, 'tags'>]?: string } & {
  tags?: Record<string, string>;
};

export interface RuleOutcome {
  /** What will be different, with the exclusions that a transfer category brings or takes along. */
  changes: RuleChanges;
  /**
   * What to write for that. An exclusion is only in here when a rule names it and the category does
   * not bring it anyway. It goes after the category, because it wins over what the category brings.
   */
  set: RuleChanges;
  by: RuleDecisions;
  /** What the owner set by hand and a rule would otherwise change. */
  kept: ManualField[];
}

/** The records that rules may refer to. */
export interface KnownRecords {
  accountIds: ReadonlySet<string>;
  tagIds: ReadonlySet<string>;
  /** Every category, and whether it is one for transfers. */
  categories: ReadonlyMap<string, { isTransfer: boolean }>;
  /**
   * How a payee that comes from a text is written: as the one there is, or else as the first in this
   * run that differs only by case or accents. Without it, as in the text.
   */
  payeeNamed?: (name: string) => string;
}

export interface StoredRule {
  id: string;
  stopProcessing: boolean;
  applyToManual: boolean;
  conditions: unknown;
  actions: unknown;
}

/** What a rule refers to and is no longer there. */
export function goneRecords(
  { accountIds = [] }: RuleConditions,
  { categoryId, addTagIds = [] }: RuleActions,
  known: KnownRecords,
): RuleProblem[] {
  const problems: RuleProblem[] = [];
  if (accountIds.some((id) => !known.accountIds.has(id))) problems.push('account_gone');
  if (categoryId && !known.categories.has(categoryId)) problems.push('category_gone');
  if (addTagIds.some((id) => !known.tagIds.has(id))) problems.push('tag_gone');
  return problems;
}

/** Reads what was stored, however long ago, and says what is wrong with it. */
export function readRule(
  rule: StoredRule,
  known: KnownRecords,
): Pick<RuleItem, 'conditions' | 'actions' | 'problems'> {
  const conditions = ruleConditions.safeParse(rule.conditions);
  const actions = ruleActions.safeParse(rule.actions);
  if (!conditions.success || !actions.success) {
    return { conditions: null, actions: null, problems: ['unreadable'] };
  }
  const problems = goneRecords(conditions.data, actions.data, known);
  if (!rule.stopProcessing && !doesSomething(actions.data)) problems.push('no_action');
  return { conditions: conditions.data, actions: actions.data, problems };
}

/** Rules that are ready to run, in their order. */
export interface RuleBook {
  rules: ReadyRule[];
  isTransfer: (categoryId: string | null) => boolean;
}

export interface ReadyRule {
  id: string;
  stops: boolean;
  /** Give the texts of the row, which are the same for every rule. Adds to `work` what it cost. */
  matches: (row: RuleRow, texts: Texts, work: Work) => boolean;
  actions: RuleActions;
  /** The payee it takes from the text of a row that it matches, or null when there is none in it. */
  payeeOf?: (row: RuleRow) => string | null;
}
type Texts = Record<(typeof textFields)[number], Text | null>;
interface Text {
  value: string;
  /** The steps it takes at most to look for a word in it. */
  perWord: number;
}

/**
 * Prepares rules to run. Give those that are on, in their order. One that cannot be read is
 * left out, and so are actions with a category or tag that is gone. An account that is gone has no
 * transactions, so a rule for it alone finds nothing.
 */
export function prepareRules(rules: StoredRule[], known: KnownRecords): RuleBook {
  return {
    isTransfer: (id) => !!id && (known.categories.get(id)?.isTransfer ?? false),
    rules: rules.flatMap((rule): ReadyRule[] => {
      const { conditions, actions } = readRule(rule, known);
      if (!conditions || !actions) return [];
      const { categoryId, addTagIds = [], payeeFromText, ...others } = actions;
      return [
        {
          id: rule.id,
          stops: rule.stopProcessing,
          matches: matcherOf(conditions, rule.applyToManual),
          actions: {
            ...others,
            ...(categoryId && known.categories.has(categoryId) && { categoryId }),
            addTagIds: addTagIds.filter((id) => known.tagIds.has(id)),
          },
          ...(payeeFromText && { payeeOf: payeeTaker(conditions, known) }),
        },
      ];
    }),
  };
}

/** The payee that a rule with these conditions takes from a text it matches. */
export const payeeIn = ({ payee }: RuleConditions, text: string): string | null =>
  payee?.match === 'starts_with'
    ? payeeAfter(
        text.slice(0, longestText),
        payee.groups.map(([start = '']) => matchText(start)),
      )
    : null;

const payeeTaker =
  (conditions: RuleConditions, { payeeNamed = (name) => name }: KnownRecords) =>
  ({ originalDescription, payeeName }: RuleRow) => {
    const isBankText =
      conditions.payee?.field === 'original' && matchText(originalDescription ?? '');
    const name = payeeIn(conditions, (isBankText ? originalDescription : payeeName) ?? '');
    return name && payeeNamed(name);
  };

function matcherOf(
  { payee, accountIds, amount }: RuleConditions,
  runsOnManual: boolean,
): ReadyRule['matches'] {
  const accounts = accountIds && new Set(accountIds);
  const fits = payee && textMatcher(payee);
  return (row, texts, work) => {
    work.done += 5;
    if (row.isManual && !runsOnManual) return false;
    if (accounts && !accounts.has(row.accountId)) return false;
    if (amount && !fitsAmount(row.amount, amount)) return false;
    if (!payee || !fits) return true;
    const text = texts[payee.field];
    return text !== null && fits(text, work);
  };
}

type Fits = (text: Text, work: Work) => boolean;

function textMatcher({ match, groups }: NonNullable<RuleConditions['payee']>): Fits {
  if (match === 'regex') {
    const { test } = readPatterns(groups.map(([source = '']) => source));
    return ({ value }, work) => test(value.slice(0, longestForPattern), work);
  }
  const wanted = groups.map((group) => group.map(matchText));
  if (match === 'contains') {
    return ({ value, perWord }, work) =>
      wanted.some((group) => {
        let from = 0;
        return group.every((word) => {
          work.done += perWord;
          const at = value.indexOf(word, from);
          from = at + word.length;
          return at >= 0;
        });
      });
  }
  const starts = wanted.map(([text = '']) => text);
  if (match === 'exact') {
    return ({ value }, work) => {
      work.done += 5 * starts.length;
      return starts.includes(value);
    };
  }
  return ({ value }, work) =>
    starts.some((start) => {
      work.done += 5;
      if (value.length < start.length || value[0] !== start[0]) return false;
      // It is compared letter by letter, and may differ only in the last one.
      work.done += start.length;
      return value.startsWith(start);
    });
}

export function fitsAmount(
  amount: number,
  { direction, compare }: NonNullable<RuleConditions['amount']>,
): boolean {
  if (direction === 'in' ? amount <= 0 : amount >= 0) return false;
  if (!compare) return true;
  const size = Math.abs(amount);
  const { is, value, max = value } = compare;
  switch (is) {
    case 'equals':
      return size === value;
    case 'between':
      return size >= value && size <= max;
    case 'greater':
      return size > value;
    case 'less':
      return size < value;
  }
}

/**
 * Looking for a word starts over wherever its first letters are found, so a text of few letters that
 * repeat takes up to a hundred times as long as others. How often its commonest one is there says how
 * bad it can be.
 */
function stepsPerWord(text: string): number {
  const counts = new Map<number, number>();
  let most = 0;
  for (let index = 0; index < text.length; index++) {
    const count = (counts.get(text.charCodeAt(index)) ?? 0) + 1;
    counts.set(text.charCodeAt(index), count);
    if (count > most) most = count;
  }
  return 5 + (text.length >>> 5) + 4 * Math.max(0, most - 8);
}

/**
 * Each text is only made once a rule looks at it, and then kept for the next rule. Adds to `making`
 * what that cost, which is not the fault of the rule.
 */
export function textsOf({ payeeName, originalDescription }: RuleRow, making: Work): Texts {
  const lazily = (text: string | null) => {
    let made: Text | null | undefined;
    return () => {
      if (made !== undefined) return made;
      // Cut before anything else is done with it, which would take long for a very long one.
      const start = text?.slice(0, longestText) ?? '';
      making.done += 250 + 10 * start.length;
      const value = matchText(start);
      made = value ? { value, perWord: stepsPerWord(value) } : null;
      return made;
    };
  };
  const payee = lazily(payeeName);
  const original = lazily(originalDescription);
  return {
    get payee() {
      return payee();
    },
    get original() {
      return original() ?? payee();
    },
  };
}

interface RunOptions {
  overwriteManual?: boolean;
  only?: string;
}

/**
 * Runs the rules over one row, or gives null when none matches. From the top down, the first rule to
 * name a field decides on it, and tags add up. Every rule sees the row as it was before.
 *
 * - What the owner set by hand stays, field by field, unless `overwriteManual`. Tags are still added,
 *   except to a row on its way in, for which the owner chose them in the preview.
 * - A note is only added where there is none, and never takes the place of another.
 * - Both sides of a linked transfer keep their category, because their link says what they are.
 * - `only` leaves out what other rules decide. They still go first, as they do in a run of them all.
 */
export function runRules(
  book: RuleBook,
  row: RuleRow,
  options: RunOptions = {},
): RuleOutcome | null {
  const work: Work = { done: 0 };
  const texts = textsOf(row, { done: 0 });
  const matching: ReadyRule[] = [];
  for (const rule of book.rules) {
    if (!rule.matches(row, texts, work)) continue;
    matching.push(rule);
    if (rule.stops) break;
  }
  return decide(book, row, matching, options);
}

/**
 * What changes, and which rule decides on it. `matching` are the rules that match the row, from the
 * top down to one that stops.
 */
export function decide(
  { isTransfer }: RuleBook,
  row: RuleRow,
  matching: ReadyRule[],
  { overwriteManual = false, only }: RunOptions = {},
): RuleOutcome | null {
  const wanted: RuleActions = {};
  const deciding: Record<string, string> = {};
  const tags = new Map<string, string>();
  let isMatched = false;
  for (const { id, actions, payeeOf } of matching) {
    if (!only || only === id) isMatched = true;
    const { addTagIds = [], ...others } = actions;
    // One that finds no name in the text leaves the payee to the rules below.
    const taken = 'payeeName' in deciding ? null : payeeOf?.(row);
    if (taken) others.payeeName = taken;
    for (const tagId of addTagIds) if (!tags.has(tagId)) tags.set(tagId, id);
    for (const [key, value] of Object.entries(others)) {
      if (value === undefined || key in deciding) continue;
      deciding[key] = id;
      Object.assign(wanted, { [key]: value });
    }
  }
  if (!isMatched) return null;

  const set: RuleChanges = {};
  const by: RuleDecisions = {};
  const kept: ManualField[] = [];
  const isLocked = (field: ManualField) => !overwriteManual && row.manualFields.includes(field);
  /** Whether a rule that counts here wants something for this field that may be done. */
  const decides = (
    key: keyof RuleActions,
    field: Exclude<ManualField, 'tags'>,
    differs: boolean,
  ) => {
    const id = deciding[key];
    if (!id || (only && id !== only) || !differs) return false;
    if (isLocked(field)) {
      kept.push(field);
      return false;
    }
    by[field] = id;
    return true;
  };

  const { payeeName, categoryId, addNote, reviewed } = wanted;
  const [oldName, newName] = [row.payeeName ?? '', payeeName ?? ''];
  const isNewPayee = row.isDraft ? newName !== oldName : nameKey(newName) !== nameKey(oldName);
  if (decides('payeeName', 'payee', isNewPayee)) set.payeeName = payeeName;
  if (decides('categoryId', 'category', categoryId !== row.categoryId && !row.isLinked)) {
    set.categoryId = categoryId;
  }
  if (decides('addNote', 'notes', !row.notes)) set.notes = addNote;
  if (decides('reviewed', 'reviewed', reviewed !== row.reviewed)) set.reviewed = reviewed;
  // Tags add up, also beside the owner's, but on its way in a row has just those the owner chose.
  const areChosen = row.isDraft && isLocked('tags');
  const own = [...tags].filter(
    ([id, by]) => !areChosen && (!only || by === only) && !row.tagIds.includes(id),
  );
  if (own.length > 0) {
    set.addTagIds = own.map(([id]) => id);
    by.tags = Object.fromEntries(own);
  }

  const changes: RuleChanges = { ...set };
  const { values: brought } = set.categoryId
    ? exclusionsFrom(
        row,
        { wasTransfer: isTransfer(row.categoryId), isTransfer: isTransfer(set.categoryId) },
        isLocked,
      )
    : { values: {} as Partial<Record<ExclusionField, boolean>> };
  for (const field of exclusionFields) {
    const otherwise = brought[field] ?? row[field];
    if (otherwise !== row[field]) by[field] = by.category;
    if (decides(field, field, wanted[field] !== otherwise)) {
      set[field] = wanted[field];
    }
    const next = set[field] ?? otherwise;
    if (next !== row[field]) changes[field] = next;
  }
  return { changes, set, by, kept };
}

/** The rules that decide on something that changes. */
export function rulesBehind({ tags = {}, ...fields }: RuleDecisions): string[] {
  return [...new Set([...Object.values(fields), ...Object.values(tags)])];
}
