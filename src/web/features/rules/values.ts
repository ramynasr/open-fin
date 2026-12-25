import { type ExclusionField, exclusionFields } from '@/shared/lists';
import { conditionsLike } from '@/shared/rule-offer';
import {
  type amountMatches,
  type RuleActions,
  type RuleConditions,
  type RuleCreate,
  type RuleItem,
  ruleCreate,
  type textFields,
  type textMatches,
} from '@/shared/rules';
import type { Transaction } from '@/shared/transactions';
import { joinWords, splitWords } from './words';

type YesNo = 'leave' | 'yes' | 'no';

/** What the form of a rule holds. A part that is not used is empty, `any` or `leave`. */
export interface RuleValues extends Record<ExclusionField | 'reviewed', YesNo> {
  name: string;
  field: (typeof textFields)[number];
  match: (typeof textMatches)[number];
  /** Any one of them may match. */
  texts: string[];
  accountIds: string[];
  /** The rule was only for accounts that are gone, and the owner has not said what for now. */
  lostAccounts: boolean;
  direction: 'any' | 'in' | 'out';
  compare: 'any' | (typeof amountMatches)[number];
  value: number | null;
  max: number | null;
  payeeName: string;
  /** Only counts for a text that is `starts_with`, and then goes before `payeeName`. */
  payeeFromText: boolean;
  categoryId: string | null;
  addTagIds: string[];
  addNote: string;
  stopProcessing: boolean;
  applyToManual: boolean;
  /** What the rule does that this form has no field for. It stays as it is. */
  otherActions: Record<string, unknown>;
}

export const emptyValues: RuleValues = {
  name: '',
  field: 'original',
  match: 'contains',
  texts: [''],
  accountIds: [],
  lostAccounts: false,
  direction: 'any',
  compare: 'any',
  value: null,
  max: null,
  payeeName: '',
  payeeFromText: false,
  categoryId: null,
  addTagIds: [],
  addNote: '',
  excludeFromPlan: 'leave',
  excludeFromReports: 'leave',
  reviewed: 'leave',
  stopProcessing: false,
  applyToManual: false,
  otherActions: {},
};

const toYesNo = (value: boolean | undefined): YesNo =>
  value === undefined ? 'leave' : value ? 'yes' : 'no';
const fromYesNo = (value: YesNo) => (value === 'leave' ? undefined : value === 'yes');

const textValues = ({ payee }: RuleConditions): Partial<RuleValues> =>
  payee
    ? {
        ...{ field: payee.field, match: payee.match },
        texts: payee.groups.map((group) =>
          payee.match === 'contains' ? joinWords(group) : (group[0] ?? ''),
        ),
      }
    : {};

const shownActions: ReadonlySet<string> = new Set([
  ...(['payeeName', 'payeeFromText', 'categoryId', 'addTagIds', 'addNote', 'reviewed'] as const),
  ...exclusionFields,
] satisfies (keyof RuleActions)[]);

/** A stored rule as the form shows it. One the app cannot read has nothing filled in. */
export function valuesOf(rule: RuleItem): RuleValues {
  const { name, stopProcessing, applyToManual } = rule;
  const { payee, accountIds = [], amount }: RuleConditions = rule.conditions ?? {};
  const actions: RuleActions = rule.actions ?? {};
  const otherActions = Object.fromEntries(
    Object.entries(actions).filter(([key]) => !shownActions.has(key)),
  );
  return {
    ...emptyValues,
    ...{ name, stopProcessing, applyToManual, accountIds },
    ...textValues({ payee }),
    direction: amount?.direction ?? 'any',
    compare: amount?.compare?.is ?? 'any',
    value: amount?.compare?.value ?? null,
    max: amount?.compare?.max ?? null,
    payeeName: actions.payeeName ?? '',
    payeeFromText: actions.payeeFromText ?? false,
    categoryId: actions.categoryId ?? null,
    addTagIds: actions.addTagIds ?? [],
    addNote: actions.addNote ?? '',
    otherActions,
    excludeFromPlan: toYesNo(actions.excludeFromPlan),
    excludeFromReports: toYesNo(actions.excludeFromReports),
    reviewed: toYesNo(actions.reviewed),
  };
}

/** What to start from for a rule that finds transactions like this one and files them alike. */
export function valuesLike(row: Transaction): Partial<RuleValues> {
  const { originalDescription, payeeName, categoryId } = row;
  const isManual = !originalDescription?.trim();
  return {
    ...textValues(conditionsLike(row)),
    categoryId,
    // What was entered by hand is passed over by rules unless they are told not to.
    ...(isManual ? { applyToManual: true } : { payeeName: payeeName ?? '' }),
  };
}

const lostAccountsText =
  'This rule was only for accounts that were deleted. Choose another account, or let it look in all of them.';

export type FieldName = Exclude<keyof RuleValues, 'texts'> | `texts.${number}`;
export type RuleErrors = Partial<Record<FieldName, string>>;

interface ReadValues {
  /** Undefined while something is missing or wrong. */
  rule?: Omit<RuleCreate, 'place' | 'enabled'>;
  errors: RuleErrors;
}

/** The texts that are filled in, and which of the fields each is from. */
const filledIn = ({ texts }: RuleValues) =>
  texts.map((text, index) => ({ text: text.trim(), index })).filter(({ text }) => text !== '');

/** What the form says, in the parts that a rule has, whether or not it can be saved like that. */
export function partsOf(values: RuleValues) {
  const { field, match, direction, compare, value, max, accountIds } = values;
  const { name, categoryId, addTagIds, stopProcessing, applyToManual } = values;
  const takesPayee = values.payeeFromText && match === 'starts_with';
  const groups = filledIn(values).map(({ text }) =>
    match === 'contains' ? splitWords(text) : [text],
  );
  return {
    ...{ name, stopProcessing, applyToManual },
    conditions: {
      ...(groups.length > 0 && { payee: { field, match, groups } }),
      ...(accountIds.length > 0 && { accountIds }),
      ...(direction !== 'any' && {
        amount: {
          direction,
          ...(compare !== 'any' && {
            compare: { is: compare, value, ...(compare === 'between' && { max }) },
          }),
        },
      }),
    },
    actions: Object.fromEntries(
      Object.entries({
        payeeName: (!takesPayee && values.payeeName.trim()) || undefined,
        payeeFromText: takesPayee || undefined,
        categoryId: categoryId ?? undefined,
        addTagIds: addTagIds.length > 0 ? addTagIds : undefined,
        addNote: values.addNote.trim() || undefined,
        excludeFromPlan: fromYesNo(values.excludeFromPlan),
        excludeFromReports: fromYesNo(values.excludeFromReports),
        reviewed: fromYesNo(values.reviewed),
      }).filter(([, action]) => action !== undefined),
    ),
  };
}

/** The rule that the form describes, or what is wrong, by the field to put it right in. */
export function readValues(values: RuleValues): ReadValues {
  const { otherActions } = values;
  const hasOthers = Object.keys(otherActions).length > 0;
  const parts = partsOf(values);
  // They are the server's to check, and enough for a rule to do.
  const checked = ruleCreate.safeParse({
    ...parts,
    stopProcessing: parts.stopProcessing || hasOthers,
  });
  // Without its accounts, a rule that found nothing any more would find everything.
  const isLost = values.lostAccounts && values.accountIds.length === 0;
  if (checked.success && !isLost) {
    const { place: _, enabled: __, actions, ...rule } = checked.data;
    const { stopProcessing } = parts;
    return {
      rule: { ...rule, stopProcessing, actions: { ...otherActions, ...actions } },
      errors: {},
    };
  }

  const texts = filledIn(values);
  const errors: RuleErrors = {};
  if (isLost) errors.accountIds = lostAccountsText;
  for (const { path, message } of checked.error?.issues ?? []) {
    const at = fieldAt(path, (group) => texts[group]?.index ?? 0);
    errors[at] ??= message;
  }
  return { errors };
}

function fieldAt(path: PropertyKey[], textOf: (group: number) => number): FieldName {
  const [part, name, ...rest] = path;
  if (part === 'conditions') {
    if (name === 'accountIds') return 'accountIds';
    if (name === 'amount') return rest.at(-1) === 'max' ? 'max' : 'value';
    return `texts.${textOf(typeof rest[1] === 'number' ? rest[1] : 0)}`;
  }
  if (part === 'actions') return (name as FieldName | undefined) ?? 'categoryId';
  return part as FieldName;
}
