import { describe, expect, it } from 'vitest';
import { newId } from './ids.ts';
import {
  mostRules,
  prepareRules,
  type RuleActions,
  type RuleConditions,
  type RuleRow,
  readRule,
  ruleConditions,
  ruleCreate,
  runRules,
  type StoredRule,
  textsOf,
} from './rules.ts';

const [chequing, card, goneAccount] = [newId(), newId(), newId()];
const [food, fun, moves, goneCategory] = [newId(), newId(), newId(), newId()];
const [trip, work, goneTag] = [newId(), newId(), newId()];
const known = {
  accountIds: new Set([chequing, card]),
  tagIds: new Set([trip, work]),
  categories: new Map([
    [food, { isTransfer: false }],
    [fun, { isTransfer: false }],
    [moves, { isTransfer: true }],
  ]),
};

const row = (values: Partial<RuleRow> = {}): RuleRow => ({
  ...{ accountId: chequing, amount: -1250, categoryId: null, tagIds: [], notes: null },
  ...{ payeeName: 'Café Lune', originalDescription: 'SQ *CAFÉ  LUNE 0042 MONTRÉAL' },
  ...{ reviewed: false, excludeFromPlan: false, excludeFromReports: false, derivedExclusions: [] },
  ...{ manualFields: [], isManual: false, isLinked: false, ...values },
});
const rule = (
  id: string,
  conditions: RuleConditions,
  actions: RuleActions,
  more: Partial<StoredRule> = {},
): StoredRule => ({
  id,
  stopProcessing: false,
  applyToManual: false,
  conditions,
  actions,
  ...more,
});
const book = (...rules: StoredRule[]) => prepareRules(rules, known);
const anywhere: RuleConditions = { accountIds: [chequing, card] };

const matches = (conditions: unknown, values: Partial<RuleRow> = {}) => {
  const checked = ruleConditions.parse(conditions);
  return runRules(book(rule('a', checked, { reviewed: true })), row(values)) !== null;
};
const text = (match: string, groups: string[][], field = 'original') => ({
  payee: { field, match, groups },
});

describe('conditions on text', () => {
  it.each([
    ['contains', [['cafe', 'montreal']], true],
    ['contains', [['montreal', 'cafe']], false],
    ['contains', [['montreal', 'cafe'], ['LUNE']], true],
    // The second word has to come after the first, not overlap it.
    ['contains', [['lune', 'ne 0042']], false],
    ['contains', [['cafe lune']], true],
    ['exact', [['sq *cafe lune 0042 montreal']], true],
    ['exact', [['cafe lune']], false],
    ['starts_with', [['x'], ['Sq *Café']], true],
    ['starts_with', [['cafe']], false],
    ['regex', [['lune \\d{4}\\b']], true],
    ['regex', [['^lune']], false],
  ])('%s %j: %s', (match, groups, expected) => {
    expect(matches(text(match, groups))).toBe(expected);
  });

  it('look at the payee, or at the bank’s text', () => {
    expect(matches(text('exact', [['CAFE LUNE']], 'payee'))).toBe(true);
    expect(matches(text('contains', [['0042']], 'payee'))).toBe(false);
    expect(matches(text('contains', [['lune']], 'payee'), { payeeName: null })).toBe(false);
  });

  it('take the payee for the bank’s text when there is none', () => {
    const none = { originalDescription: null };
    expect(matches(text('exact', [['cafe lune']]), none)).toBe(true);
    expect(matches(text('contains', [['lune']]), { ...none, payeeName: null })).toBe(false);
  });

  it.each([
    [text('contains', [])],
    [text('contains', [[]])],
    [text('contains', [['  ']])],
    [text('contains', [['\u0301']])],
    [text('exact', [['a', 'b']])],
    [text('regex', [['(a']])],
    [text('regex', [['a*']])],
    [{}],
    [{ payee: undefined }],
    [{ accountIds: [] }],
    [{ merchant: 'x', accountIds: [chequing] }],
  ])('are refused when they would match everything or nothing: %j', (conditions) => {
    expect(ruleConditions.safeParse(conditions).success).toBe(false);
  });
});

describe('conditions on the amount', () => {
  const amount = (direction: string, is?: string, value?: number, max?: number) => ({
    amount: { direction, ...(is && { compare: { is, value, ...(max !== undefined && { max }) } }) },
  });
  it.each([
    [amount('out'), [-1, -99_999], [0, 1]],
    [amount('in'), [1, 99_999], [0, -1]],
    [amount('out', 'equals', 500), [-500], [500, -499, -501]],
    [amount('in', 'equals', 500), [500], [-500, 499]],
    [amount('out', 'between', 500, 700), [-500, -600, -700], [-499, -701, 600]],
    [amount('out', 'between', 0, 700), [-1, -700], [0]],
    [amount('out', 'greater', 500), [-501], [-500, 501]],
    [amount('in', 'greater', 0), [1], [0, -1]],
    [amount('in', 'less', 500), [499, 1], [500, 0, -499]],
  ])('%j', (conditions, fitting, others) => {
    for (const amount of fitting) expect(matches(conditions, { amount }), `${amount}`).toBe(true);
    for (const amount of others) expect(matches(conditions, { amount }), `${amount}`).toBe(false);
  });

  it.each([
    [amount('out', 'equals', -500)],
    [amount('out', 'equals', 0)],
    [amount('out', 'less', 0)],
    [amount('out', 'equals', 1.5)],
    [amount('out', 'between', 500)],
    [amount('out', 'between', 500, 400)],
    [amount('out', 'greater', 500, 600)],
    [amount('either')],
  ])('refuses %j', (conditions) => {
    expect(ruleConditions.safeParse(conditions).success).toBe(false);
  });
});

it('needs every kind of condition to hold, and any one of the accounts', () => {
  const both = { ...text('contains', [['lune']]), accountIds: [card, chequing] };
  expect(matches(both)).toBe(true);
  expect(matches({ ...both, accountIds: [card] })).toBe(false);
  expect(matches({ ...both, amount: { direction: 'in' } })).toBe(false);
});

it('needs something to do, or to stop the others', () => {
  const create = (values: object) => ruleCreate.safeParse({ conditions: anywhere, ...values });
  expect(create({ actions: {} }).success).toBe(false);
  expect(create({ actions: { addTagIds: [] } }).success).toBe(false);
  expect(create({ actions: { excludeFromPlan: false } }).success).toBe(true);
  expect(create({ actions: {}, stopProcessing: true }).success).toBe(true);
});

describe('several rules', () => {
  const first = rule('first', anywhere, { categoryId: food, addTagIds: [trip] });
  const second = rule('second', anywhere, {
    categoryId: fun,
    addTagIds: [trip, work],
    addNote: 'Hi',
  });

  it('decide field by field from the top, and add up their tags', () => {
    expect(runRules(book(first, second), row())).toEqual({
      changes: { categoryId: food, addTagIds: [trip, work], notes: 'Hi' },
      set: { categoryId: food, addTagIds: [trip, work], notes: 'Hi' },
      by: { category: 'first', notes: 'second', tags: { [trip]: 'first', [work]: 'second' } },
      kept: [],
    });
    expect(runRules(book(second, first), row())?.changes.categoryId).toBe(fun);
  });

  it('end with one that stops, if it matches', () => {
    const stop = (conditions: RuleConditions) =>
      book(rule('stop', conditions, {}, { stopProcessing: true }), second);
    expect(runRules(stop(anywhere), row())).toEqual({ changes: {}, set: {}, by: {}, kept: [] });
    expect(runRules(stop({ accountIds: [card] }), row())?.by.category).toBe('second');
  });

  it('see the row as it was, not what a rule above made of it', () => {
    const rename = rule('rename', anywhere, { payeeName: 'Bakery' });
    const onNew = rule('new', text('exact', [['bakery']], 'payee') as RuleConditions, {
      reviewed: true,
    });
    expect(runRules(book(rename, onNew), row())?.changes).toEqual({ payeeName: 'Bakery' });
  });

  it('can be asked what one of them decides, with the others still going first', () => {
    const rules = book(first, second);
    expect(runRules(rules, row(), { only: 'second' })?.changes).toEqual({
      addTagIds: [work],
      notes: 'Hi',
    });
    const other = book(rule('first', { accountIds: [card] }, { categoryId: food }), second);
    expect(runRules(other, row(), { only: 'first' })).toBeNull();
    expect(runRules(other, row(), { only: 'second' })?.changes.categoryId).toBe(fun);
  });
});

describe('what the owner set by hand', () => {
  const all = book(
    rule('a', anywhere, { categoryId: food, payeeName: 'X', addTagIds: [trip], reviewed: false }),
  );
  const byHand = row({
    ...{ categoryId: fun, reviewed: true, notes: 'Mine', tagIds: [work] },
    manualFields: ['category', 'reviewed', 'tags', 'notes'],
  });

  it('stays, field by field, while a tag is still added', () => {
    expect(runRules(all, byHand)).toMatchObject({
      changes: { payeeName: 'X', addTagIds: [trip] },
      kept: ['category', 'reviewed'],
    });
  });

  it('changes when that was asked for, except a note', () => {
    const noting = book(rule('a', anywhere, { categoryId: food, addNote: 'Theirs' }));
    expect(runRules(noting, byHand, { overwriteManual: true })).toMatchObject({
      changes: { categoryId: food },
      kept: [],
    });
  });

  it('is not counted as kept when the rule wants the same', () => {
    const same = book(rule('a', anywhere, { categoryId: fun, payeeName: 'cafÉ lune' }));
    expect(runRules(same, byHand)).toMatchObject({ changes: {}, kept: [] });
  });
});

describe('exclusions', () => {
  const both = { excludeFromPlan: true, excludeFromReports: true };
  const derivedExclusions = ['excludeFromPlan', 'excludeFromReports'] as const;
  const asTransfer = { categoryId: moves, ...both, derivedExclusions: [...derivedExclusions] };

  it('come and go with a transfer category', () => {
    const toMoves = runRules(book(rule('a', anywhere, { categoryId: moves })), row());
    expect(toMoves).toMatchObject({
      changes: { categoryId: moves, ...both },
      set: { categoryId: moves },
    });
    expect(toMoves?.set).not.toHaveProperty('excludeFromPlan');
    expect(toMoves?.by).toEqual({
      ...{ category: 'a', excludeFromPlan: 'a', excludeFromReports: 'a' },
    });
    const away = runRules(book(rule('a', anywhere, { categoryId: food })), row(asTransfer));
    expect(away?.changes).toEqual({
      ...{ categoryId: food, excludeFromPlan: false, excludeFromReports: false },
    });
  });

  it.each([
    ['one rule', [rule('a', anywhere, { categoryId: moves, excludeFromPlan: false })]],
    [
      'another rule, further down',
      [rule('a', anywhere, { categoryId: moves }), rule('b', anywhere, { excludeFromPlan: false })],
    ],
  ])('that %s names win over those of the category', (_, rules) => {
    expect(runRules(book(...rules), row())).toMatchObject({
      changes: { categoryId: moves, excludeFromReports: true },
      set: { categoryId: moves, excludeFromPlan: false },
    });
    expect(runRules(book(...rules), row())?.changes).not.toHaveProperty('excludeFromPlan');
  });

  it('stay when a rule names them and takes the transfer category away', () => {
    const rules = book(rule('a', anywhere, { categoryId: food, excludeFromReports: true }));
    expect(runRules(rules, row(asTransfer))).toMatchObject({
      changes: { categoryId: food, excludeFromPlan: false },
      set: { categoryId: food, excludeFromReports: true },
    });
  });

  it('that the owner set stay also when a transfer category would bring them', () => {
    const rules = book(rule('a', anywhere, { categoryId: moves }));
    const counted = row({ manualFields: ['excludeFromPlan'] });
    expect(runRules(rules, counted)?.changes).toEqual({
      categoryId: moves,
      excludeFromReports: true,
    });
  });
});

it('leaves entries by hand alone unless the rule says so, and linked transfers their category', () => {
  const actions = { categoryId: food, reviewed: true };
  const entry = row({ isManual: true });
  expect(runRules(book(rule('a', anywhere, actions)), entry)).toBeNull();
  const forAll = book(rule('a', anywhere, actions, { applyToManual: true }));
  expect(runRules(forAll, entry)?.changes).toEqual(actions);
  expect(runRules(forAll, row({ isLinked: true, categoryId: moves }))?.changes).toEqual({
    reviewed: true,
  });
});

it('writes a name as the rule does while the row is on its way in, and leaves a stored payee', () => {
  const spelled = book(rule('a', anywhere, { payeeName: 'Bakery Lune' }));
  const name = (values: Partial<RuleRow>) =>
    runRules(spelled, row({ payeeName: 'BAKERY LUNE', ...values }))?.changes;
  expect(name({ isDraft: true })).toEqual({ payeeName: 'Bakery Lune' });
  expect(name({ isDraft: true, payeeName: 'Bakery Lune' })).toEqual({});
  expect(name({})).toEqual({});
});

it('refuses more than a run can go through', () => {
  const ids = (count: number) => Array.from({ length: count }, () => newId());
  const isFine = (conditions: object, actions: object = { reviewed: true }) =>
    ruleCreate.safeParse({ conditions, actions }).success;
  expect(isFine({ accountIds: ids(200) })).toBe(true);
  expect(isFine({ accountIds: ids(201) })).toBe(false);
  expect(isFine(anywhere, { addTagIds: ids(10) })).toBe(true);
  const tags = ruleCreate.safeParse({ conditions: anywhere, actions: { addTagIds: ids(11) } });
  expect(tags.error?.issues).toMatchObject([
    { path: ['actions', 'addTagIds'], message: 'Choose at most 10 tags' },
  ]);
  expect(isFine(text('regex', [['[a-m].{25}!'], ['lune$']]))).toBe(true);
  const { error } = ruleCreate.safeParse({
    conditions: text('regex', Array(50).fill(['\\w(?:[^c]{50}){3}!'])),
    actions: { reviewed: true },
  });
  expect(error?.issues).toMatchObject([
    { path: ['conditions', 'payee', 'groups'], message: expect.stringContaining('too large') },
  ]);
  expect(mostRules).toBeGreaterThanOrEqual(200);
});

it('counts what it takes to look for words in a text that repeats itself', () => {
  const steps = (originalDescription: string) => {
    const conditions = ruleConditions.parse(text('contains', [['aaab']]));
    const [ready] = book(rule('a', conditions, { reviewed: true })).rules;
    const [work, making] = [{ done: 0 }, { done: 0 }];
    const own = row({ originalDescription });
    ready?.matches(own, textsOf(own, making), work);
    return { work: work.done, making: making.done };
  };
  const usual = steps('TEAL ACORN TRANSIT 0042 HARBOUR STREET');
  // Measured at some 780 steps of 2 ns, against 4 to 9 for a usual text.
  expect(steps('A'.repeat(200)).work).toBeGreaterThan(700);
  expect(usual.work).toBeLessThan(40);
  expect(steps('teal '.repeat(1000)).making, 'cut first').toBe(steps('teal '.repeat(200)).making);
});

it('counts the letters of a text that only differs at its end from how a row starts', () => {
  const start = 'maple bean by the quay '.repeat(8);
  const steps = (originalDescription: string) => {
    const texts = Array.from({ length: 50 }, (_, index) => [`${start}${index}`]);
    const conditions = ruleConditions.parse(text('starts_with', texts));
    const [ready] = book(rule('a', conditions, { reviewed: true })).rules;
    const own = row({ originalDescription });
    const work = { done: 0 };
    const matched = ready?.matches(own, textsOf(own, { done: 0 }), work);
    return { matched, work: work.done };
  };
  // Measured at some 300 ns for each text of 190 letters, and 6 ns when the first one differs.
  const close = steps(`${start}zz`);
  expect(close.matched).toBe(false);
  expect(close.work).toBeGreaterThan(50 * start.length);
  expect(steps(`x${start}zz`)).toMatchObject({ matched: false });
  expect(steps(`x${start}zz`).work).toBeLessThan(50 * 10);
  expect(steps(`${start}0`)).toMatchObject({ matched: true });
});

it('leaves the tags alone that the owner chose for a row on its way in', () => {
  const rules = book(rule('a', anywhere, { addTagIds: [trip], reviewed: true }));
  const chosen = { manualFields: ['tags' as const], tagIds: [] };
  expect(runRules(rules, row({ ...chosen, isDraft: true }))?.set).toEqual({ reviewed: true });
  expect(runRules(rules, row(chosen))?.set).toEqual({ reviewed: true, addTagIds: [trip] });
});

it('finds Greek text whichever way its last sigma is written', () => {
  const originalDescription = 'ΜΑΣΟΥΤΗΣ ΑΕ ΘΕΣΣΑΛΟΝΙΚΗ';
  for (const match of ['regex', 'contains', 'starts_with']) {
    for (const words of ['ΜΑΣΟΥΤΗΣ', 'μασουτης', 'ΜΑΣ']) {
      expect(matches(text(match, [[words]]), { originalDescription }), words).toBe(true);
    }
  }
});

describe('a stored rule', () => {
  const read = (conditions: unknown, actions: unknown = { reviewed: true }) =>
    readRule({ id: 'a', stopProcessing: false, applyToManual: false, conditions, actions }, known);
  const run = (conditions: unknown, actions: unknown = { reviewed: true }) =>
    runRules(book(rule('a', conditions as RuleConditions, actions as RuleActions)), row());

  it.each([
    [{}],
    [null],
    ['x'],
    [{ accountIds: [] }],
    [{ accountIds: [null] }],
    [{ accountIds: [chequing], weather: 'rain' }],
    [text('regex', [['(']])],
    [{ payee: { field: 'original', match: 'contains', groups: [['']] } }],
  ])('that cannot be read matches nothing: %j', (conditions) => {
    expect(read(conditions)).toEqual({ conditions: null, actions: null, problems: ['unreadable'] });
    expect(run(conditions)).toBeNull();
  });

  it('goes on with what is left of its accounts, category and tags', () => {
    expect(read({ accountIds: [goneAccount, chequing] }).problems).toEqual(['account_gone']);
    expect(run({ accountIds: [goneAccount, chequing] })).not.toBeNull();
    expect(run({ accountIds: [goneAccount] })).toBeNull();
    const actions = { categoryId: goneCategory, addTagIds: [goneTag, trip] };
    expect(read(anywhere, actions).problems).toEqual(['category_gone', 'tag_gone']);
    expect(run(anywhere, actions)?.changes).toEqual({ addTagIds: [trip] });
    expect(read(anywhere, { addTagIds: [] }).problems).toEqual(['no_action']);
    expect(read(anywhere).problems).toEqual([]);
  });
});
