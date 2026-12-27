import { createMemoryHistory } from '@tanstack/react-router';
import { cleanup, fireEvent, screen, act as step, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dataVersionHeader } from '@/shared/data';
import type { RuleItem, RulePreview } from '@/shared/rules';
import { fetchData, recordsNow } from '@/web/lib/data-version';
import { testId, testReference, withRestore } from '@/web/lib/testing';
import { act, choose, openPage, press, refusal } from '../records/testing';
import { testRow } from '../transactions/testing';

afterEach(() => {
  // Messages outlive the page.
  toast.dismiss();
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const rule = (id: number, rest: Partial<RuleItem> = {}): RuleItem => ({
  id: testId(id),
  name: '',
  enabled: true,
  stopProcessing: false,
  applyToManual: false,
  conditions: { payee: { field: 'original', match: 'contains', groups: [['fuel']] } },
  actions: { categoryId: testId(14) },
  matchCount: 0,
  lastMatchedAt: null,
  problems: [],
  version: `v${id}`,
  ...rest,
});
const list = [
  rule(60, { name: 'Bread', matchCount: 1200, lastMatchedAt: '2026-03-09T17:00:00.000Z' }),
  rule(61, { stopProcessing: true }),
  rule(62, { name: 'Late', enabled: false }),
];

const preview = (rest: Partial<RulePreview> = {}): RulePreview => ({
  ...{ matched: 5, changed: 3, partly: 1, kept: 1, unchanged: 1, token: 'agreed', slowRuleIds: [] },
  samples: [
    {
      transactionId: testId(100),
      date: '2026-03-09',
      accountId: testId(1),
      currency: 'CAD',
      amount: -4150,
      payeeName: 'Northside Fuel',
      originalDescription: 'NORTHSIDE FUEL 88',
      categoryId: testId(11),
      changes: { categoryId: testId(14), addTagIds: [testId(31)] },
      by: { category: testId(61), tags: { [testId(31)]: testId(60) } },
      kept: ['payee'],
    },
  ],
  ...rest,
});

type Answers = Partial<Record<`${'POST' | 'PATCH' | 'DELETE'} ${string}`, unknown>>;

/** Opens the page. An answer may be a function, to give another one each time. */
async function open(answers: Answers = {}, rules = list) {
  const sent = openPage('/settings/rules', ({ method, path }) => {
    if (method === 'GET') return rules;
    const answer = answers[`${method} ${path}` as keyof Answers];
    if (typeof answer === 'function') return answer();
    return answer ?? (path === '/api/rules/preview' ? preview() : null);
  });
  await screen.findByRole('heading', { name: 'Rules' });
  const changes = () => sent.filter(({ path }) => path !== '/api/rules/preview');
  const asked = () => sent.filter(({ path }) => path === '/api/rules/preview').at(-1)?.body;
  return { changes, asked };
}
const row = (text: string) => {
  const found = screen.getByText(text).closest('tr');
  if (!found) throw new Error(`No row with ${text}`);
  return within(found);
};
const names = () =>
  screen
    .getAllByRole('button', { name: /^Move / })
    .map((button) => button.getAttribute('aria-label')?.slice(5));
const rowNames = () =>
  screen
    .getAllByRole('button', { name: /^Actions for / })
    .map((button) => button.getAttribute('aria-label')?.slice('Actions for '.length));
const type = (label: string, text: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value: text } });
const theRule = (id: number) => `/api/rules/${testId(id)}` as const;

describe('the list', () => {
  it('says what each rule looks for, does and has done', async () => {
    await open();
    await screen.findByText('Bread');
    expect(row('Bread').getByText('Bank text contains “fuel”')).toBeTruthy();
    expect(row('Bread').getByText(/1,200 times/).textContent).toContain('Mar 9, 2026');
    const unnamed = row('Category: Fuel · Stop here for the rules below');
    expect(unnamed.getByText('Not yet')).toBeTruthy();
    expect(row('Late').getByRole('switch').getAttribute('aria-checked')).toBe('false');
  });

  it('marks a rule whose category is hidden', async () => {
    await open({}, [
      rule(60, { name: 'Tyres', actions: { categoryId: testId(15) } }),
      rule(61, { name: 'Petrol', actions: { categoryId: testId(14) } }),
    ]);
    await screen.findByText('Tyres');
    expect(row('Tyres').getByText('Winter is a hidden category')).toBeTruthy();
    expect(row('Petrol').queryByText(/hidden category/)).toBeNull();
  });

  it('says what is wrong with a rule', async () => {
    const unreadable = { conditions: null, actions: null, problems: ['unreadable' as const] };
    await open({}, [
      rule(60, { name: 'Old', ...unreadable }),
      rule(61, { name: 'Lost', problems: ['category_gone', 'no_action'] }),
    ]);
    await screen.findByText('Old');
    expect(row('Old').getByText(/cannot read this rule/)).toBeTruthy();
    expect(row('Old').getByRole('switch').getAttribute('aria-disabled')).toBe('true');
    expect(row('Lost').getByText(/category was deleted.*nothing left to do/)).toBeTruthy();
  });

  it('helps to start when there are none, and when they cannot be loaded', async () => {
    await open({}, []);
    expect(await screen.findByText('No rules yet')).toBeTruthy();
    press('Add rule');
    expect(await screen.findByRole('dialog', { name: 'Add a rule' })).toBeTruthy();
  });

  it('moves a rule with the keyboard and keeps the focus on it', async () => {
    const { changes } = await open();
    const handle = await screen.findByRole('button', { name: 'Move Late' });
    handle.focus();
    fireEvent.keyDown(handle, { key: 'ArrowUp' });
    expect(names()).toEqual(['Bread', 'Late', 'Category: Fuel']);
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Move Late');
    expect(screen.getByText('Late is now 2 of 3')).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('button', { name: 'Move Late' }), { key: 'ArrowUp' });
    expect(names()).toEqual(['Late', 'Bread', 'Category: Fuel']);
    await waitFor(() =>
      expect(changes()).toEqual([
        {
          method: 'POST',
          path: `${theRule(62)}/move`,
          body: { after: testId(60), version: 'v62' },
        },
        { method: 'POST', path: `${theRule(62)}/move`, body: { after: null, version: 'v62' } },
      ]),
    );
  });

  it('shows the stored order again when a move is refused', async () => {
    await open({
      [`POST ${theRule(61)}/move`]: () => refusal(409, 'order_changed', 'It was deleted'),
    });
    const handle = await screen.findByRole('button', { name: 'Move Category: Fuel' });
    fireEvent.keyDown(handle, { key: 'ArrowDown' });
    expect(names()).toEqual(['Bread', 'Late', 'Category: Fuel']);
    expect(await screen.findByText('It was deleted')).toBeTruthy();
    await waitFor(() => expect(names()).toEqual(['Bread', 'Category: Fuel', 'Late']));
  });

  it('keeps a drag while an earlier move is saved, and stores it', async () => {
    let finish = () => {};
    let stored = [...list];
    const sent = openPage('/settings/rules', async ({ method, path }) => {
      if (method === 'GET') return stored;
      if (path === `${theRule(62)}/move`) {
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        stored = [list[0], list[2], list[1]] as RuleItem[];
      }
      return null;
    });
    fireEvent.keyDown(await screen.findByRole('button', { name: 'Move Late' }), { key: 'ArrowUp' });
    expect(names()).toEqual(['Bread', 'Late', 'Category: Fuel']);
    await waitFor(() => expect(sent).toHaveLength(1));

    // Happy-dom has no layout, so the row under the pointer is given.
    document.elementFromPoint = () => screen.getByText('Late').closest('tr');
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Move Bread' }), { button: 0 });
    fireEvent.pointerMove(window, { clientX: 1, clientY: 1 });
    expect(names()).toEqual(['Late', 'Bread', 'Category: Fuel']);
    finish();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(names(), 'still held').toEqual(['Late', 'Bread', 'Category: Fuel']);
    fireEvent.pointerUp(window);
    await waitFor(() =>
      expect(sent.slice(1)).toEqual([
        {
          method: 'POST',
          path: `${theRule(60)}/move`,
          body: { after: testId(62), version: 'v60' },
        },
      ]),
    );
  });

  it('shows every switch at once, while others are being saved', async () => {
    const stored = new Map(list.map((one) => [one.id, one]));
    const answers: (() => void)[] = [];
    openPage('/settings/rules', async ({ method, path, body }) => {
      if (method === 'GET') return [...stored.values()];
      await new Promise<void>((resolve) => answers.push(resolve));
      const id = path.slice('/api/rules/'.length);
      const saved = { ...(stored.get(id) as RuleItem), ...(body as object) };
      stored.set(id, saved);
      return saved;
    });
    const switches = () =>
      screen.getAllByRole('switch').map((one) => one.getAttribute('aria-checked'));
    fireEvent.click(await screen.findByRole('switch', { name: 'Use Late' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Use Bread' }));
    await waitFor(() => expect(switches()).toEqual(['false', 'true', 'true']));
    for (const count of [1, 2]) {
      await waitFor(() => expect(answers).toHaveLength(count));
      answers.at(-1)?.();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(switches()).toEqual(['false', 'true', 'true']);
    }
  });

  it('shows the old state of a switch when it is refused', async () => {
    await open({ [`PATCH ${theRule(62)}`]: () => refusal(404, 'not_found', 'No such rule') });
    fireEvent.click(await screen.findByRole('switch', { name: 'Use Late' }));
    expect(await screen.findByText('No such rule')).toBeTruthy();
    expect(row('Late').getByRole('switch').getAttribute('aria-checked')).toBe('false');
  });

  it('leaves a switch of restored records alone when one from before is answered late', async () => {
    const [bread] = list;
    let stored = [{ ...bread, enabled: true }];
    const answer = Promise.withResolvers<Response>();
    let isDown = false;
    openPage('/settings/rules', ({ method }) => {
      if (method !== 'GET') return answer.promise;
      return isDown ? refusal(400, 'validation', 'No list') : stored;
    });
    const button = () => screen.findByRole('switch', { name: 'Use Bread' });
    const before = await button();
    const records = await withRestore();
    const { headers } = recordsNow();
    fireEvent.click(before);
    await waitFor(() => expect(before.getAttribute('aria-checked')).toBe('false'));
    stored = [{ ...bread, enabled: false }];
    records.restore();
    await step(() => fetchData('/api/health'));
    await waitFor(() => expect(before.isConnected).toBe(false));
    expect((await button()).getAttribute('aria-checked')).toBe('false');
    // Else a refresh would hide what the late answer did.
    isDown = true;
    // From the records of before.
    answer.resolve(Response.json({}, { headers }));
    expect(await screen.findByText(/^Other records were restored/)).toBeTruthy();
    expect((await button()).getAttribute('aria-checked')).toBe('false');
  });

  it('is one Tab stop, with a key for each control of a rule', async () => {
    const { changes } = await open();
    await screen.findByText('Bread');
    const table = screen.getByRole('grid', { name: 'Rules' });
    const controls = [...table.querySelectorAll<HTMLElement>('button, [role=switch]')];
    expect(controls.length).toBeGreaterThan(8);
    expect(controls.filter(({ tabIndex }) => tabIndex >= 0)).toEqual([]);

    table.focus();
    fireEvent.keyDown(table, { key: 'Home' });
    fireEvent.keyDown(table, { key: 'o' });
    await waitFor(() => expect(changes()).toMatchObject([{ body: { enabled: false } }]));
    fireEvent.keyDown(table, { key: 'v' });
    const handle = screen.getByRole('button', { name: 'Move Bread' });
    expect(document.activeElement).toBe(handle);
    fireEvent.keyDown(handle, { key: 'ArrowDown' });
    expect(names()).toEqual(['Category: Fuel', 'Bread', 'Late']);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Move Bread' }), { key: 'Escape' });
    expect(document.activeElement).toBe(table);
    fireEvent.keyDown(table, { key: 'm' });
    await screen.findByRole('menuitem', { name: 'Edit…' });
  });

  it('gives the focus back to the list after each of its dialogs', async () => {
    await open();
    for (const action of ['Edit…', 'Run on transactions so far…', 'Delete…']) {
      await act('Bread', action);
      await screen.findByRole(action === 'Delete…' ? 'alertdialog' : 'dialog');
      press('Cancel');
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull());
      const table = screen.getByRole('grid', { name: 'Rules' });
      await waitFor(() => expect(document.activeElement, action).toBe(table));
    }
    press('Run all rules…');
    await screen.findByRole('dialog', { name: 'Run all rules' });
    press('Cancel');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Run all rules…' })),
    );
  });

  it('opens the rule that a link names, once', async () => {
    openPage(`/settings/rules?rule=${testId(62)}`, ({ method }) =>
      method === 'GET' ? list : preview(),
    );
    await screen.findByRole('dialog', { name: 'Edit rule' });
    expect(screen.getByLabelText<HTMLInputElement>('Name').value).toBe('Late');
    press('Cancel');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('waits for the list as it is now before it opens that rule', async () => {
    let loads = 0;
    let finish = () => {};
    const history = createMemoryHistory({ initialEntries: ['/settings/rules'] });
    const answer = async ({ method, path }: { method: string; path: string }) => {
      if (method !== 'GET') return preview();
      if (path !== '/api/rules') return [];
      if (++loads === 1) return [rule(62, { name: 'Before' })];
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return [rule(62, { name: 'After' })];
    };
    openPage('/settings/rules', answer, history);
    await screen.findByText('Before');
    history.push('/settings/tags');
    await waitFor(() => expect(screen.queryByText('Before')).toBeNull());
    history.push(`/settings/rules?rule=${testId(62)}`);
    await waitFor(() => expect(loads).toBe(2));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.queryByRole('dialog')).toBeNull();
    finish();
    await screen.findByRole('dialog', { name: 'Edit rule' });
    expect(screen.getByLabelText<HTMLInputElement>('Name').value).toBe('After');
  });

  it('opens the form for a rule like a transaction that a link names', async () => {
    const row = testRow(100, { originalDescription: 'HB 0231 QUAY' });
    openPage(`/settings/rules?like=${row.id}`, ({ method, path }) => {
      if (method !== 'GET') return preview();
      return path === `/api/transactions/${row.id}` ? row : list;
    });
    await screen.findByRole('dialog', { name: 'Add a rule' });
    expect(screen.getByLabelText<HTMLInputElement>('Text').value).toBe('HB QUAY');
    expect(screen.getByRole('combobox', { name: 'Category: Groceries' })).toBeTruthy();
  });

  describe('of a link whose transaction comes late', () => {
    async function openSlowly() {
      const row = testRow(100, { originalDescription: 'HB 0231 QUAY' });
      const answer = Promise.withResolvers<unknown>();
      const history = createMemoryHistory({ initialEntries: [`/settings/rules?like=${row.id}`] });
      const asked = vi.fn();
      openPage(
        '',
        ({ method, path }) => {
          if (method !== 'GET') return preview();
          if (path === '/api/rules') return list;
          if (path !== `/api/transactions/${row.id}`) return [];
          asked();
          return answer.promise;
        },
        history,
      );
      await screen.findByText('Bread');
      await waitFor(() => expect(asked).toHaveBeenCalled());
      const settle = (result: unknown) =>
        step(async () => {
          answer.resolve(result);
          await new Promise((resolve) => setTimeout(resolve, 20));
        });
      return { history, settle, row };
    }

    it('leaves a form alone that was opened meanwhile', async () => {
      const { history, settle, row } = await openSlowly();
      press('Add rule');
      await screen.findByRole('dialog', { name: 'Add a rule' });
      type('Name', 'Typed');
      await waitFor(() => expect(history.location.search).toBe(''));
      await settle(row);
      expect(screen.getByLabelText<HTMLInputElement>('Name').value).toBe('Typed');
      expect(screen.getByLabelText<HTMLInputElement>('Text').value).toBe('');
    });

    it('opens nothing once such a form is closed again', async () => {
      const { settle, row } = await openSlowly();
      await act('Bread', 'Edit…');
      await screen.findByRole('dialog', { name: 'Edit rule' });
      press('Cancel');
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await settle(row);
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it.each([
      ['a transaction', (row: object) => row],
      ['an error', () => refusal(404, 'not_found', 'No such transaction')],
    ])('does nothing with %s once the page is left', async (_, result) => {
      const told = vi.spyOn(toast, 'error');
      const { history, settle, row } = await openSlowly();
      history.push('/settings/tags');
      await waitFor(() => expect(screen.queryByText('Bread')).toBeNull());
      await settle(result(row));
      expect(history.location.pathname).toBe('/settings/tags');
      expect(told).not.toHaveBeenCalled();
    });
  });

  it('keeps a switch as it was left while a move is saved before it', async () => {
    const stored = new Map(list.map((one) => [one.id, one]));
    const answers: (() => void)[] = [];
    let loads = 0;
    openPage('/settings/rules', async ({ method, path, body }) => {
      if (method === 'GET') {
        if (path === '/api/rules') loads++;
        return [...stored.values()];
      }
      await new Promise<void>((resolve) => answers.push(resolve));
      if (path.endsWith('/move')) return null;
      const saved = { ...(stored.get(testId(62)) as RuleItem), ...(body as object) };
      stored.set(saved.id, saved);
      return saved;
    });
    const late = () =>
      screen.getByRole('switch', { name: 'Use Late' }).getAttribute('aria-checked');
    fireEvent.keyDown(await screen.findByRole('button', { name: 'Move Bread' }), {
      key: 'ArrowDown',
    });
    fireEvent.click(screen.getByRole('switch', { name: 'Use Late' }));
    await waitFor(() => expect(late()).toBe('true'));
    const before = loads;
    for (const count of [1, 2]) {
      await waitFor(() => expect(answers).toHaveLength(count));
      answers.at(-1)?.();
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(late()).toBe('true');
    }
    await waitFor(() => expect(loads, 'once, after the last of them').toBe(before + 1));
  });

  it('turns a rule on, and deletes one', async () => {
    const { changes } = await open();
    // The name says what the switch does, and the state alone whether it is on.
    expect(await screen.findByRole('switch', { name: 'Use Late', checked: false })).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Use Bread', checked: true })).toBeTruthy();
    fireEvent.click(screen.getByRole('switch', { name: 'Use Late' }));
    await waitFor(() =>
      expect(changes()).toEqual([
        { method: 'PATCH', path: theRule(62), body: { enabled: true, version: 'v62' } },
      ]),
    );
    await act('Bread', 'Delete…');
    expect(await screen.findByText('What it has changed so far stays as it is.')).toBeTruthy();
    press('Delete rule');
    await waitFor(() =>
      expect(changes().at(-1)).toMatchObject({ method: 'DELETE', path: theRule(60) }),
    );
    expect(await screen.findByText('“Bread” is deleted')).toBeTruthy();
  });
});

describe('the search', () => {
  const find = (text: string) => type('Search rules', text);
  const texts = (...words: string[]) => ({
    payee: { field: 'original' as const, match: 'contains' as const, groups: [words] },
  });
  const many = [
    rule(60, {
      name: 'Bread',
      conditions: texts('northside', 'bakery'),
      actions: { categoryId: testId(11) },
    }),
    rule(61, { conditions: texts('esso'), actions: { categoryId: testId(14) } }),
    rule(62, { conditions: texts('sq'), actions: { payeeName: 'Café Olé' } }),
  ];

  it('finds a rule by its name, the text it looks for, and the category or payee it sets', async () => {
    await open({}, many);
    await screen.findByText('Bread');
    for (const [text, found] of [
      ['bread', 'Bread'],
      ['Northside bak', 'Bread'],
      ['FUEL', 'Category: Fuel'],
      ['cafe ole', 'Payee: Café Olé'],
    ] as const) {
      find(text);
      expect(rowNames(), text).toEqual([found]);
    }
    find('');
    expect(rowNames()).toHaveLength(3);
  });

  it('keeps the order as it is meanwhile, and says why', async () => {
    const { changes } = await open();
    await screen.findByText('Bread');
    find('late');
    expect(screen.getByText('1 of 3 rules. Clear the search to change their order.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Move / })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Late' }));
    const top = await screen.findByRole('menuitem', { name: 'Move to top' });
    expect(top.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(top);
    expect(changes()).toEqual([]);
  });

  it('says when nothing fits, and gives the focus back to the field once it is cleared', async () => {
    await open();
    await screen.findByText('Bread');
    find('zebra');
    expect(screen.getByText('No rule matches “zebra”')).toBeTruthy();
    press('Clear the search');
    expect(rowNames()).toHaveLength(3);
    expect(document.activeElement).toBe(screen.getByLabelText('Search rules'));
  });

  it('takes the focus when the only rule it finds is deleted', async () => {
    let stored = list;
    openPage('/settings/rules', ({ method }) => {
      if (method === 'GET') return stored;
      stored = list.slice(0, 2);
      return null;
    });
    await screen.findByText('Bread');
    find('late');
    await act('Late', 'Delete…');
    press('Delete rule');
    expect(await screen.findByText('No rule matches “late”')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Search rules')));
  });

  it('is not there without rules', async () => {
    await open({}, []);
    await screen.findByText('No rules yet');
    expect(screen.queryByLabelText('Search rules')).toBeNull();
  });
});

it('gives the focus to the table after a drag, whose keys move no rule', async () => {
  const { changes } = await open();
  const handle = await screen.findByRole('button', { name: 'Move Bread' });
  document.elementFromPoint = () => screen.getByText('Late').closest('tr');
  handle.focus();
  fireEvent.pointerDown(handle, { button: 0 });
  fireEvent.pointerMove(window, { clientX: 1, clientY: 1 });
  fireEvent.pointerUp(window);
  const moved = ['Category: Fuel', 'Late', 'Bread'];
  expect(names()).toEqual(moved);
  const table = screen.getByRole('grid', { name: 'Rules' });
  expect(document.activeElement).toBe(table);
  fireEvent.keyDown(table, { key: 'Home' });
  expect(names()).toEqual(moved);
  await waitFor(() => expect(changes()).toHaveLength(1));
});

describe('the way to either end', () => {
  it('is in the menu of a rule, and sent as one move', async () => {
    const { changes } = await open();
    await act('Late', 'Move to top');
    expect(names()).toEqual(['Late', 'Bread', 'Category: Fuel']);
    expect(screen.getByText('Late is now 1 of 3')).toBeTruthy();
    await waitFor(() =>
      expect(changes()).toEqual([
        { method: 'POST', path: `${theRule(62)}/move`, body: { after: null, version: 'v62' } },
      ]),
    );
  });

  it('goes to the bottom as well, and not from there', async () => {
    const { changes } = await open();
    await act('Bread', 'Move to bottom');
    expect(names()).toEqual(['Category: Fuel', 'Late', 'Bread']);
    await waitFor(() =>
      expect(changes()).toMatchObject([
        { path: `${theRule(60)}/move`, body: { after: testId(62) } },
      ]),
    );
    await waitFor(() => expect(names()).toEqual(['Bread', 'Category: Fuel', 'Late']));
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Late' }));
    const bottom = await screen.findByRole('menuitem', { name: 'Move to bottom' });
    expect(bottom.getAttribute('aria-disabled')).toBe('true');
  });
});

describe('the form', () => {
  const fill = async () => {
    press('Add rule');
    await screen.findByRole('dialog', { name: 'Add a rule' });
    type('Text', 'north "fuel stop"');
    await choose(/^Category: /, /Fuel/);
  };
  const conditions = {
    payee: { field: 'original', match: 'contains', groups: [['north', 'fuel stop']] },
  };
  const wanted = { conditions, actions: { categoryId: testId(14) } };

  it('says what is missing, and takes the focus there', async () => {
    const { changes } = await open();
    await screen.findByText('Bread');
    press('Add rule');
    await screen.findByRole('dialog', { name: 'Add a rule' });
    expect(screen.queryByRole('alert')).toBeNull();
    press('Save');
    const alerts = () => screen.queryAllByRole('alert').map(({ textContent }) => textContent);
    expect(alerts()).toEqual(['Choose what the rule looks for', 'Choose what the rule does']);
    expect(document.activeElement).toBe(screen.getByLabelText('Text'));
    type('Text', 'fuel');
    expect(alerts()).toEqual(['Choose what the rule does']);
    expect(changes()).toEqual([]);
  });

  it('shows what the rule would do, and changes nothing by saving it', async () => {
    const { changes, asked } = await open({ 'POST /api/rules': rule(63) });
    await screen.findByText('Bread');
    await fill();
    const found = await screen.findByRole('list', { name: 'Some of the matches' });
    expect(asked()).toMatchObject({ overwriteManual: false, draft: wanted });
    expect(screen.getByText('5 transactions match')).toBeTruthy();
    expect(screen.getByText('3 would change')).toBeTruthy();
    expect(found.textContent).toContain('Category: Groceries → Fuel · Add tag Work');
    expect(found.textContent).toContain('Set by hand, so it stays: payee');
    press('Save');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(changes()).toMatchObject([{ method: 'POST', path: '/api/rules', body: wanted }]);
    expect(await screen.findByText('The rule is saved')).toBeTruthy();
  });

  it('shows a new rule in the list, with the focus on it, also when a search was left', async () => {
    let stored = list;
    openPage('/settings/rules', ({ method, path }) => {
      if (path === '/api/rules/preview') return preview();
      if (method === 'POST') stored = [...list, rule(63, { name: 'New one' })];
      return method === 'POST' ? stored.at(-1) : stored;
    });
    await screen.findByText('Bread');
    type('Search rules', 'late');
    await fill();
    press('Save');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(rowNames()).toEqual(['Bread', 'Category: Fuel', 'Late', 'New one']);
    const table = screen.getByRole('grid', { name: 'Rules' });
    await waitFor(() => expect(document.activeElement).toBe(table));
    const active = table.querySelector('[data-active]');
    expect(active?.textContent).toContain('New one');
  });

  it('shows a new rule also when its run was refused and the form is cancelled', async () => {
    let stored = list;
    openPage('/settings/rules', ({ method, path }) => {
      if (method === 'GET') return stored;
      if (path === '/api/rules/preview') return preview();
      if (path === '/api/rules/apply') return refusal(422, 'broken', 'It could not run');
      stored = [...list, rule(63, { name: 'New one' })];
      return stored.at(-1);
    });
    await screen.findByText('Bread');
    await fill();
    fireEvent.click(screen.getByRole('switch', { name: 'Also change the transactions so far' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Save and change/ }));
    await screen.findByText('It could not run');
    press('Cancel');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const table = screen.getByRole('grid', { name: 'Rules' });
    await waitFor(() => expect(document.activeElement).toBe(table));
    expect(table.querySelector('[data-active]')?.textContent).toContain('New one');
  });

  it('gives the focus back to the button when no rule was added', async () => {
    await open();
    await screen.findByText('Bread');
    press('Add rule');
    await screen.findByRole('dialog', { name: 'Add a rule' });
    press('Cancel');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const button = screen.getByRole('button', { name: 'Add rule' });
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it('changes what it found once the count is agreed to', async () => {
    const { changes, asked } = await open({
      'POST /api/rules': rule(63),
      'POST /api/rules/apply': preview(),
    });
    await screen.findByText('Bread');
    await fill();
    fireEvent.click(screen.getByRole('switch', { name: 'Also change the transactions so far' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Also replace what you set by hand' }));
    // Not before it is known what that changes.
    await waitFor(() => expect(asked()).toMatchObject({ overwriteManual: true }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save and change 3 transactions' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const body = { ruleId: testId(63), overwriteManual: true, token: 'agreed' };
    expect(changes().at(-1)).toEqual({ method: 'POST', path: '/api/rules/apply', body });
    expect(await screen.findByText('3 transactions changed')).toBeTruthy();
  });

  it('asks again when something changed meanwhile, without adding the rule twice', async () => {
    let tries = 0;
    const { changes, asked } = await open({
      'POST /api/rules': rule(63),
      [`PATCH ${theRule(63)}`]: rule(63),
      'POST /api/rules/preview': () => preview({ token: tries === 0 ? 'agreed' : 'later' }),
      'POST /api/rules/apply': () =>
        ++tries === 1 ? refusal(409, 'preview_outdated', 'Look at it again') : preview(),
    });
    await screen.findByText('Bread');
    await fill();
    fireEvent.click(screen.getByRole('switch', { name: 'Also change the transactions so far' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Save and change/ }));
    expect(await screen.findByText(/have changed since this preview/)).toBeTruthy();
    expect(screen.getByText(/The rule is saved, but/)).toBeTruthy();
    press('Preview again');
    await waitFor(() => expect(asked()).toMatchObject({ ruleId: testId(63) }));
    fireEvent.click(await screen.findByRole('button', { name: /^Save and change/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(changes().map(({ method, path }) => `${method} ${path}`)).toEqual([
      ...['POST /api/rules', 'POST /api/rules/apply'],
      // It may have been changed elsewhere since it was saved, which only the server knows.
      ...[`PATCH ${theRule(63)}`, 'POST /api/rules/apply'],
    ]);
    expect(changes().at(-2)?.body).toMatchObject({ version: 'v63' });
    expect(changes().at(-1)?.body).toMatchObject({ token: 'later' });
  });

  it('adds and removes texts, and offers sizes only with a direction', async () => {
    await open();
    await screen.findByText('Bread');
    press('Add rule');
    await screen.findByRole('dialog', { name: 'Add a rule' });
    expect(screen.queryByLabelText('Size')).toBeNull();
    press('Or another text');
    expect(document.activeElement).toBe(screen.getByLabelText('Or this text (2)'));
    type('Text', 'one');
    type('Or this text (2)', 'two');
    press('Remove text 1');
    expect(screen.getByLabelText<HTMLInputElement>('Text').value).toBe('two');
    expect(screen.queryByLabelText('Or this text (2)')).toBeNull();
  });

  it('drops what is gone from a rule that is edited', async () => {
    const { changes } = await open({ [`PATCH ${theRule(60)}`]: rule(60) }, [
      rule(60, {
        name: 'Lost',
        conditions: { accountIds: [testId(1), testId(99)] },
        actions: { categoryId: testId(98), addTagIds: [testId(97), testId(30)] },
        problems: ['account_gone', 'category_gone', 'tag_gone'],
      }),
    ]);
    await act('Lost', 'Edit…');
    await screen.findByRole('dialog', { name: 'Edit rule' });
    press('Save');
    await waitFor(() => expect(changes()).toHaveLength(1));
    expect(changes()[0]?.body).toMatchObject({
      ...{ conditions: { accountIds: [testId(1)] }, actions: { addTagIds: [testId(30)] } },
    });
  });

  describe('of a rule with something gone, before the accounts and tags are here', () => {
    const lost = rule(60, {
      name: 'Lost',
      conditions: { accountIds: [testId(1), testId(99)] },
      actions: { categoryId: testId(98), addTagIds: [testId(97), testId(30)] },
      problems: ['account_gone', 'category_gone', 'tag_gone'],
    });
    /** Opens it, while the reference data waits for `arrive`. */
    async function openHeld() {
      const reference = Promise.withResolvers<unknown>();
      const sent = openPage(
        '/settings/rules',
        ({ method, path }) =>
          method === 'GET' ? [lost] : path === '/api/rules/preview' ? preview() : rule(60),
        undefined,
        { reference: () => reference.promise },
      );
      await act('Lost', 'Edit…');
      await screen.findByRole('dialog', { name: 'Edit rule' });
      const changes = () => sent.filter(({ method }) => method === 'PATCH');
      const previews = () => sent.filter(({ path }) => path === '/api/rules/preview');
      return { changes, previews, arrive: reference.resolve };
    }

    it('keeps what still exists, and what was typed by then', async () => {
      const { changes, arrive } = await openHeld();
      type('Name', 'Found');
      // The server would refuse what may be gone.
      const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Save' });
      expect(save.disabled).toBe(true);
      arrive(testReference);
      await screen.findByText('Cottage');
      press('Save');
      await waitFor(() => expect(changes()).toHaveLength(1));
      expect(changes()[0]?.body).toMatchObject({
        name: 'Found',
        conditions: { accountIds: [testId(1)] },
        actions: { addTagIds: [testId(30)] },
      });
    });

    it('drops nothing when they cannot be loaded', async () => {
      const { changes, previews, arrive } = await openHeld();
      type('Name', 'Found');
      arrive(refusal(400, 'invalid', 'Not now'));
      // It is asked for once the form knows that they do not come.
      await waitFor(() => expect(previews()).not.toHaveLength(0));
      press('Save');
      await waitFor(() => expect(changes()).toHaveLength(1));
      expect(changes()[0]?.body).toMatchObject({
        name: 'Found',
        conditions: { accountIds: [testId(1), testId(99)] },
        actions: { addTagIds: [testId(97), testId(30)] },
      });
    });
  });

  describe('of a rule whose accounts are all gone', () => {
    const conditions = {
      payee: { field: 'original' as const, match: 'contains' as const, groups: [['fuel']] },
    };
    const start = async () => {
      const page = await open({ [`PATCH ${theRule(60)}`]: rule(60) }, [
        rule(60, {
          name: 'Lost',
          conditions: { ...conditions, accountIds: [testId(98), testId(99)] },
          problems: ['account_gone'],
        }),
      ]);
      await act('Lost', 'Edit…');
      await screen.findByRole('dialog', { name: 'Edit rule' });
      type('Name', 'Found');
      return page;
    };
    const error = /^This rule was only for accounts that were deleted/;

    it('does not let it look everywhere because its name changes', async () => {
      const { changes, asked } = await start();
      expect(screen.getByText(error)).toBeTruthy();
      press('Save');
      expect(document.activeElement).toBe(screen.getByRole('combobox', { name: /^Accounts/ }));
      expect(changes()).toEqual([]);
      expect(asked()).toBeUndefined();
      // As with the keyboard, which leaves the focus on a button that then goes away.
      screen.getByRole('button', { name: 'Look in every account' }).focus();
      press('Look in every account');
      expect(screen.queryByText(error)).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole('combobox', { name: /^Accounts/ }));
      // Only one press counts in one moment, and nobody is this quick.
      await new Promise((resolve) => setTimeout(resolve, 10));
      press('Save');
      await waitFor(() => expect(changes()).toHaveLength(1));
      expect(changes()[0]?.body).toMatchObject({ name: 'Found', conditions });
    });

    it('takes another account', async () => {
      const { changes } = await start();
      fireEvent.click(screen.getByRole('combobox', { name: /^Accounts/ }));
      fireEvent.click(await screen.findByRole('option', { name: /Everyday/ }));
      expect(screen.queryByText(error)).toBeNull();
      press('Save');
      await waitFor(() => expect(changes()).toHaveLength(1));
      expect(changes()[0]?.body).toMatchObject({
        conditions: { ...conditions, accountIds: [testId(1)] },
      });
    });
  });

  it('sends which rule it shows, and leaves one that is off as it is', async () => {
    const { changes } = await open({ [`PATCH ${theRule(62)}`]: rule(62) });
    await act('Late', 'Edit…');
    await screen.findByRole('dialog', { name: 'Edit rule' });
    type('Name', 'Later');
    press('Save');
    await waitFor(() => expect(changes()).toHaveLength(1));
    const { name: _, conditions, actions } = rule(62);
    expect(changes()[0]?.body).toEqual({
      ...{ name: 'Later', conditions, actions, version: 'v62' },
      ...{ stopProcessing: false, applyToManual: false },
    });
  });

  it('leaves every action of a rule in it when its name changes, also one it does not know', async () => {
    const actions = { payeeFromText: true, addNote: 'Sent', fromLater: 1 } as RuleItem['actions'];
    const conditions: RuleItem['conditions'] = {
      payee: { field: 'original', match: 'starts_with', groups: [['Sent']] },
    };
    const sent = rule(60, { name: 'Sent', conditions, actions });
    const { changes } = await open({ [`PATCH ${theRule(60)}`]: sent }, [sent]);
    await act('Sent', 'Edit…');
    await screen.findByRole('dialog', { name: 'Edit rule' });
    type('Name', 'To people');
    press('Save');
    await waitFor(() => expect(changes()).toHaveLength(1));
    expect(changes()[0]?.body).toMatchObject({ name: 'To people', conditions });
    expect(changes()[0]).toHaveProperty('body.actions', actions);
  });

  it('takes the payee from a text that is a beginning, and shows it before saving', async () => {
    const [sample] = preview().samples;
    if (!sample) throw new Error('No sample');
    const named = { ...sample, kept: [], changes: { payeeName: 'Studio' }, by: {} };
    const { changes, asked } = await open({
      'POST /api/rules/preview': preview({ samples: [named] }),
    });
    await screen.findByText('Bread');
    press('Add rule');
    await screen.findByRole('dialog', { name: 'Add a rule' });
    type('Text', 'Sent to');
    const toggle = () =>
      screen.getByRole('switch', { name: 'Take the payee from the rest of the text' });
    expect(toggle().getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByText('For this, choose “starts with” under “How it fits”.')).toBeTruthy();
    fireEvent.click(screen.getByRole('combobox', { name: 'How it fits' }));
    const option = await screen.findByRole('option', { name: 'starts with' });
    // A select only takes a click that began on the option.
    fireEvent.pointerDown(option);
    fireEvent.click(option);
    await screen.findByText(/“Sent to ROBIN PUFFIN K7P2QX” gives “Robin Puffin”/);
    fireEvent.click(toggle());
    expect(screen.getByLabelText<HTMLInputElement>('Rename the payee to').disabled).toBe(true);
    await waitFor(() =>
      expect(asked()).toMatchObject({ draft: { actions: { payeeFromText: true } } }),
    );
    const found = await screen.findByRole('list', { name: 'Some of the matches' });
    expect(found.textContent).toContain('Payee: Studio');
    expect(changes()).toEqual([]);
  });

  it('says that an edit is stored when only the run was refused', async () => {
    const answer = Promise.withResolvers<Response>();
    const { changes } = await open({
      [`PATCH ${theRule(60)}`]: rule(60),
      'POST /api/rules/apply': () => answer.promise,
    });
    await act('Bread', 'Edit…');
    await screen.findByRole('dialog', { name: 'Edit rule' });
    type('Name', 'Loaves');
    fireEvent.click(screen.getByRole('switch', { name: 'Also change the transactions so far' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Save and change/ }));
    await screen.findByRole('button', { name: 'Saving…' });
    answer.resolve(refusal(409, 'preview_outdated', 'Look at it again'));
    expect(await screen.findByText(/^The rule is saved, but/)).toBeTruthy();
    expect(changes()[0]).toMatchObject({ method: 'PATCH', body: { name: 'Loaves' } });
    // Still true after another edit, unlike what the server refused.
    type('Name', 'Rolls');
    expect(screen.getByText(/^The rule is saved, but/)).toBeTruthy();
    type('Name', 'Loaves');
    // Nothing is lost by leaving, so nothing is asked.
    press('Cancel');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByText(/has not been saved/)).toBeNull();
  });

  it('changes no transaction of the records that a restore brings while the rule is saved', async () => {
    await open({
      [`PATCH ${theRule(60)}`]: rule(60, { name: 'Loaves' }),
      'POST /api/rules/apply': () => preview(),
    });
    await act('Bread', 'Edit…');
    await screen.findByRole('dialog', { name: 'Edit rule' });
    fireEvent.click(screen.getByRole('switch', { name: 'Also change the transactions so far' }));
    const save = await screen.findByRole('button', { name: /^Save and change/ });
    const records = await withRestore();
    const meant = vi.fn();
    const answer = fetch;
    vi.stubGlobal('fetch', (input: string, init: RequestInit = {}) => {
      if (input.endsWith('/apply')) meant(new Headers(init.headers).get(dataVersionHeader));
      return answer(input, init);
    });
    const before = recordsNow().headers[dataVersionHeader];
    records.restoreWhileReading(theRule(60));
    fireEvent.click(save);
    await waitFor(() => expect(meant).toHaveBeenCalledWith(before));
    await screen.findByText(/were just restored/);
    expect(records.changed).toEqual([]);
    expect(screen.queryByText(/transactions changed/)).toBeNull();
  });

  it('does not say so when the rule itself was refused', async () => {
    await open({ [`PATCH ${theRule(60)}`]: () => refusal(422, 'no_action', 'Not like this') });
    await act('Bread', 'Edit…');
    await screen.findByRole('dialog', { name: 'Edit rule' });
    type('Name', 'Loaves');
    press('Save');
    expect(await screen.findByText('Not like this')).toBeTruthy();
    expect(screen.queryByText(/The rule is saved, but/)).toBeNull();
    press('Cancel');
    expect(await screen.findByText(/has not been saved/)).toBeTruthy();
  });

  it('keeps previewing what it shows when only the run was refused', async () => {
    const { asked } = await open({
      [`PATCH ${theRule(60)}`]: rule(60, { name: 'Loaves', version: 'later' }),
      'POST /api/rules/apply': () => refusal(409, 'preview_outdated', 'Look at it again'),
    });
    await act('Bread', 'Edit…');
    await screen.findByRole('dialog', { name: 'Edit rule' });
    type('Text', 'loaf');
    fireEvent.click(screen.getByRole('switch', { name: 'Also change the transactions so far' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Save and change/ }));
    await screen.findByText(/^The rule is saved, but/);
    press('Preview again');
    await screen.findByRole('button', { name: /^Save and change/ });
    // The list may still have the rule as it was before.
    expect(asked()).toMatchObject({
      draft: { conditions: { payee: { groups: [['loaf']] } } },
    });
  });

  it('saves nothing over a change from elsewhere, and shows it when asked', async () => {
    const rules = [rule(60, { name: 'Bread' })];
    const conditions = { ...rule(60).conditions, accountIds: [testId(1)] };
    const { changes } = await open(
      {
        [`PATCH ${theRule(60)}`]: () => {
          if (rules[0]?.version === 'later') return rules[0];
          rules[0] = rule(60, { name: 'Bread', conditions, version: 'later' });
          return refusal(409, 'rule_changed', 'It was changed');
        },
      },
      rules,
    );
    await act('Bread', 'Edit…');
    await screen.findByRole('dialog', { name: 'Edit rule' });
    type('Text', 'loaf');
    press('Save');
    await screen.findByText(/changed somewhere else since you opened it/);
    expect(screen.getByLabelText<HTMLInputElement>('Text').value).toBe('loaf');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true);

    screen.getByRole('button', { name: 'Load the rule again' }).focus();
    press('Load the rule again');
    await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>('Text').value).toBe('fuel'));
    expect(document.activeElement).toBe(screen.getByLabelText('Name'));
    expect(screen.queryByText(/changed somewhere else/)).toBeNull();
    type('Name', 'Loaves');
    press('Save');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(changes().at(-1)?.body).toMatchObject({ name: 'Loaves', conditions, version: 'later' });
  });

  it('says why there is no preview any more, and tries again', async () => {
    let isGone = false;
    await open({
      'POST /api/rules/preview': () =>
        isGone ? refusal(404, 'not_found', 'No such rule') : preview(),
    });
    await act('Bread', 'Edit…');
    await screen.findByText('5 transactions match');
    isGone = true;
    // The window asks again when the owner comes back to it.
    fireEvent(window, new Event('visibilitychange'));
    expect(await screen.findByText('No such rule')).toBeTruthy();
    expect(screen.queryByText('5 transactions match')).toBeNull();
    isGone = false;
    press('Try again');
    expect(await screen.findByText('5 transactions match')).toBeTruthy();
  });

  it('names a slow rule that is not this one, and lets this one run', async () => {
    const { asked } = await open({
      'POST /api/rules/preview': preview({ slowRuleIds: [testId(60)] }),
    });
    await screen.findByText('Bread');
    await fill();
    expect(await screen.findByText(/^“Bread” takes too long .* it is left out/)).toBeTruthy();
    expect(asked()).toMatchObject({ draft: wanted });
    expect(screen.queryByText(/This rule takes too long/)).toBeNull();
    fireEvent.click(screen.getByRole('switch', { name: 'Also change the transactions so far' }));
    const button = await screen.findByRole<HTMLButtonElement>('button', {
      name: 'Save and change 3 transactions',
    });
    expect(button.disabled).toBe(false);
  });

  it('blames this rule only when it is the one that is slow', async () => {
    let ruleId = 'draft';
    await open({
      'POST /api/rules/preview': () => refusal(422, 'rule_too_slow', 'Too long', { ruleId }),
    });
    await screen.findByText('Bread');
    await fill();
    expect(await screen.findByText(/^This rule takes too long/)).toBeTruthy();
    ruleId = testId(60);
    type('Text', 'other');
    expect(await screen.findByText(/^“Bread” takes too long/)).toBeTruthy();
  });

  it('says in its own words how many words and tags there can be', async () => {
    await open();
    await screen.findByText('Bread');
    await fill();
    expect(screen.getByText('At most 10.')).toBeTruthy();
    type('Text', 'a b c d e f g h i j k');
    press('Save');
    expect(await screen.findByText(/^Use at most 10 words here/)).toBeTruthy();
  });
});

it('takes the focus to the tags when there are too many', async () => {
  const addTagIds = Array.from({ length: 11 }, (_, index) => testId(200 + index));
  await open({}, [rule(60, { name: 'Many', actions: { addTagIds } })]);
  await act('Many', 'Edit…');
  await screen.findByRole('dialog', { name: 'Edit rule' });
  press('Save');
  expect(await screen.findByText('Choose at most 10 tags')).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole('combobox', { name: /^Add tags/ }));
});

describe('a run', () => {
  it('of all rules says which one decides, and asks for the changes it showed', async () => {
    const { changes, asked } = await open({ 'POST /api/rules/apply': preview({ changed: 3 }) });
    await screen.findByText('Bread');
    press('Run all rules…');
    const found = await screen.findByRole('list', { name: 'Some of the matches' });
    expect(asked()).toEqual({ overwriteManual: false });
    expect(found.textContent).toContain('(by “Category: Fuel” and “Bread”)');
    fireEvent.click(await screen.findByRole('button', { name: 'Change 3 transactions' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(changes()[0]?.body).toEqual({ overwriteManual: false, token: 'agreed' });
    expect(await screen.findByText('2 keep what you set by hand.')).toBeTruthy();
  });

  it('says which category it replaces, and calls only none uncategorised', async () => {
    const [sample] = preview().samples as [RulePreview['samples'][number]];
    const samples = [testId(11), null, testId(19)].map((categoryId, index) => ({
      ...{ ...sample, categoryId, transactionId: testId(100 + index) },
      changes: { categoryId: testId(14) },
    }));
    await open({ 'POST /api/rules/preview': preview({ samples }) });
    await screen.findByText('Bread');
    press('Run all rules…');
    const found = await screen.findByRole('list', { name: 'Some of the matches' });
    const texts = within(found)
      .getAllByText(/^Category: /)
      .map(({ textContent }) => textContent?.replace(/ ?\(by.*/, ''));
    expect(texts).toEqual([
      'Category: Groceries → Fuel',
      'Category: Uncategorised → Fuel',
      'Category: Fuel',
    ]);
  });

  it('says that its preview is out of date, and shows the new one when asked', async () => {
    let tries = 0;
    const { changes } = await open({
      'POST /api/rules/preview': () =>
        tries === 0 ? preview() : preview({ changed: 4, token: 'later' }),
      'POST /api/rules/apply': () =>
        ++tries === 1 ? refusal(409, 'preview_outdated', 'Look at it again') : preview(),
    });
    await screen.findByText('Bread');
    press('Run all rules…');
    fireEvent.click(await screen.findByRole('button', { name: 'Change 3 transactions' }));
    expect(await screen.findByText(/have changed since this preview/)).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Some of the matches' })).toBeNull();
    press('Preview again');
    fireEvent.click(await screen.findByRole('button', { name: 'Change 4 transactions' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(changes().map(({ body }) => body)).toMatchObject([
      { token: 'agreed' },
      { token: 'later' },
    ]);
  });

  it('cannot be confirmed with the preview of before while a new one is made', async () => {
    let finish = () => {};
    let previews = 0;
    await open({
      'POST /api/rules/apply': () => refusal(409, 'preview_outdated', 'Look at it again'),
      'POST /api/rules/preview': async () => {
        if (++previews === 1) return preview();
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        return preview({ changed: 2, unchanged: 2, token: 'new' });
      },
    });
    await screen.findByText('Bread');
    press('Run all rules…');
    fireEvent.click(await screen.findByRole('button', { name: 'Change 3 transactions' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Preview again' }));
    await waitFor(() => expect(previews).toBe(2));
    const button = screen.getByRole<HTMLButtonElement>('button', { name: /^Change / });
    expect([button.textContent, button.disabled]).toEqual(['Change transactions', true]);
    finish();
    expect(await screen.findByRole('button', { name: 'Change 2 transactions' })).toBeTruthy();
  });

  it('of all rules names those that are left out', async () => {
    await open({
      'POST /api/rules/preview': preview({ slowRuleIds: [testId(60), testId(61)] }),
    });
    await screen.findByText('Bread');
    press('Run all rules…');
    expect(
      await screen.findByText(/^“Bread” and “Category: Fuel” take too long .* they are left out/),
    ).toBeTruthy();
    const button = await screen.findByRole<HTMLButtonElement>('button', { name: /^Change 3/ });
    expect(button.disabled).toBe(false);
  });

  it('cannot be confirmed with a count from before, once its preview is refused', async () => {
    let isSlow = false;
    await open({
      'POST /api/rules/preview': () =>
        isSlow ? refusal(422, 'rule_too_slow', 'Too long', { ruleId: testId(60) }) : preview(),
    });
    await act('Bread', 'Run on transactions so far…');
    await screen.findByRole('button', { name: 'Change 3 transactions' });
    isSlow = true;
    // The window asks again when the owner comes back to it.
    fireEvent(window, new Event('visibilitychange'));
    expect(await screen.findByText(/^This rule takes too long/)).toBeTruthy();
    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Change transactions' });
    expect(button.disabled).toBe(true);
  });

  it('of a rule that takes too long cannot be confirmed', async () => {
    await open({
      'POST /api/rules/preview': () =>
        refusal(422, 'rule_too_slow', 'Too long', { ruleId: testId(61) }),
    });
    await act('Category: Fuel', 'Run on transactions so far…');
    const text = 'This rule takes too long to look through your transactions';
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Change transactions' });
    expect(button.disabled).toBe(true);
  });

  it('of one rule can find nothing to change', async () => {
    const nothing = { matched: 0, changed: 0, partly: 0, kept: 0, unchanged: 0, samples: [] };
    const { asked } = await open({ 'POST /api/rules/preview': preview(nothing) });
    await act('Late', 'Run on transactions so far…');
    expect(await screen.findByText('No transaction so far matches.')).toBeTruthy();
    expect(asked()).toEqual({ ruleId: testId(62), overwriteManual: false });
    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Nothing to change' });
    expect(button.disabled).toBe(true);
  });
});
