import type { ExclusionField } from '@/shared/lists';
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
  direction: 'any' | 'in' | 'out';
  compare: 'any' | (typeof amountMatches)[number];
  value: number | null;
  max: number | null;
  payeeName: string;
  categoryId: string | null;
  addTagIds: string[];
  addNote: string;
  stopProcessing: boolean;
  applyToManual: boolean;
}

export const emptyValues: RuleValues = {
  name: '',
  field: 'original',
  match: 'contains',
  texts: [''],
  accountIds: [],
  direction: 'any',
  compare: 'any',
  value: null,
  max: null,
  payeeName: '',
  categoryId: null,
  addTagIds: [],
  addNote: '',
  excludeFromPlan: 'leave',
  excludeFromReports: 'leave',
  reviewed: 'leave',
  stopProcessing: false,
  applyToManual: false,
};

const toYesNo = (value: boolean | undefined): YesNo =>
  value === undefined ? 'leave' : value ? 'yes' : 'no';
const fromYesNo = (value: YesNo) => (value === 'leave' ? undefined : value === 'yes');

/** A stored rule as the form shows it. One the app cannot read has nothing filled in. */
export function valuesOf(rule: RuleItem): RuleValues {
  const { name, stopProcessing, applyToManual } = rule;
  const { payee, accountIds = [], amount }: RuleConditions = rule.conditions ?? {};
  const actions: RuleActions = rule.actions ?? {};
  return {
    ...emptyValues,
    ...{ name, stopProcessing, applyToManual, accountIds },
    ...(payee && {
      field: payee.field,
      match: payee.match,
      texts: payee.groups.map((group) =>
        payee.match === 'contains' ? joinWords(group) : (group[0] ?? ''),
      ),
    }),
    direction: amount?.direction ?? 'any',
    compare: amount?.compare?.is ?? 'any',
    value: amount?.compare?.value ?? null,
    max: amount?.compare?.max ?? null,
    payeeName: actions.payeeName ?? '',
    categoryId: actions.categoryId ?? null,
    addTagIds: actions.addTagIds ?? [],
    addNote: actions.addNote ?? '',
    excludeFromPlan: toYesNo(actions.excludeFromPlan),
    excludeFromReports: toYesNo(actions.excludeFromReports),
    reviewed: toYesNo(actions.reviewed),
  };
}

/** What to start from for a rule that finds transactions like this one and files them alike. */
export function valuesLike(row: Transaction): Partial<RuleValues> {
  const { originalDescription, payeeName, categoryId } = row;
  if (!originalDescription) {
    // Without a bank text it was entered by hand, which rules pass over unless they are told not to.
    return {
      ...{ field: 'payee', match: 'exact', texts: [payeeName ?? ''], categoryId },
      applyToManual: true,
    };
  }
  // A number in there is mostly that of the shop, the terminal or the payment.
  const words = splitWords(originalDescription).filter((word) => !/\d/.test(word));
  const own = words.length > 0 && {
    match: 'contains' as const,
    texts: [joinWords(words.slice(0, 6))],
  };
  return {
    ...{ field: 'original', match: 'exact', texts: [originalDescription] },
    ...own,
    ...{ payeeName: payeeName ?? '', categoryId },
  };
}

export type FieldName = Exclude<keyof RuleValues, 'texts'> | `texts.${number}`;
export type RuleErrors = Partial<Record<FieldName, string>>;

interface ReadValues {
  /** Undefined while something is missing or wrong. */
  rule?: Omit<RuleCreate, 'place' | 'enabled'>;
  errors: RuleErrors;
}

/** The rule that the form describes, or what is wrong, by the field to put it right in. */
export function readValues(values: RuleValues): ReadValues {
  const { field, match, direction, compare, value, max, accountIds } = values;
  const texts = values.texts
    .map((text, index) => ({ text: text.trim(), index }))
    .filter(({ text }) => text !== '');
  const groups = texts.map(({ text }) => (match === 'contains' ? splitWords(text) : [text]));
  const { name, categoryId, addTagIds, stopProcessing, applyToManual } = values;

  const checked = ruleCreate.safeParse({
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
        payeeName: values.payeeName.trim() || undefined,
        categoryId: categoryId ?? undefined,
        addTagIds: addTagIds.length > 0 ? addTagIds : undefined,
        addNote: values.addNote.trim() || undefined,
        excludeFromPlan: fromYesNo(values.excludeFromPlan),
        excludeFromReports: fromYesNo(values.excludeFromReports),
        reviewed: fromYesNo(values.reviewed),
      }).filter(([, action]) => action !== undefined),
    ),
  });
  if (checked.success) {
    const { place: _, enabled: __, ...rule } = checked.data;
    return { rule, errors: {} };
  }

  const errors: RuleErrors = {};
  for (const { path, message } of checked.error.issues) {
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
