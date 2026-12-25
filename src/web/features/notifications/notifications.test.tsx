import { QueryClient } from '@tanstack/react-query';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Feature } from '@/shared/features';
import type { Notice, NoticeKindSettings, NoticeSettings } from '@/shared/notifications';
import { invalidate } from '@/web/lib/invalidation';
import { testId } from '@/web/lib/testing';
import { openPage, press, refusal } from '../records/testing';
import { noticesQuery, unreadQuery } from './queries';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const notice = (number: number, rest: Partial<Notice> = {}): Notice => ({
  id: testId(number),
  kind: 'large_expense',
  title: `Large expense: Payee ${number}`,
  text: [{ amount: 612_40, currency: 'CAD' }, ' on ', { date: '2026-03-09' }],
  link: `/plan?from=${number}`,
  createdAt: '2026-03-09T15:00:00.000Z',
  readAt: null,
  ...rest,
});

/** A server with these notices, which marks them the way the real one does. */
function serve(notices: Notice[], { isPaused = false, pageSize = 50 } = {}) {
  let failure: Response | null = null;
  const isRead = '2026-03-10T09:00:00.000Z';
  const items = [...notices];
  return {
    items,
    failWith: (response: Response | null) => {
      failure = response;
    },
    answer({ method, path, body }: { method: string; path: string; body: unknown }) {
      if (failure && method !== 'GET') return failure.clone();
      if (path === '/api/notifications/unread') {
        return { count: items.filter(({ readAt }) => !readAt).length };
      }
      if (path === '/api/notifications/settings') return { isPaused, kinds: [] };
      if (path === '/api/notifications/read') {
        const at = items.findIndex(({ id }) => id === (body as { upTo: string }).upTo);
        items.forEach((item, index) => {
          if (index >= at) items[index] = { ...item, readAt: isRead };
        });
        return null;
      }
      if (path === '/api/notifications') {
        return { items: items.slice(0, pageSize), nextCursor: null };
      }
      const at = items.findIndex(({ id }) => path.endsWith(id));
      if (at < 0) return null;
      const item = items[at] as Notice;
      items[at] = { ...item, readAt: (body as { isRead: boolean }).isRead ? isRead : null };
      return items[at];
    },
  };
}

const list = () => screen.findByRole('list', { name: 'Notifications' });
const link = (number: number) =>
  screen.findByRole('link', { name: new RegExp(`Large expense: Payee ${number}$`) });

describe('the list of notifications', () => {
  it('shows what each says, which are new, and how many of them', async () => {
    const { answer } = serve([notice(2), notice(1, { readAt: '2026-03-09T16:00:00.000Z' })]);
    openPage('/notifications', answer);
    const [first, second] = within(await list()).getAllByRole('listitem');
    expect(first?.textContent).toContain('$612.40 on Mar 9, 2026');
    expect(within(first as HTMLElement).getByRole('link').textContent).toBe(
      'New: Large expense: Payee 2',
    );
    expect(within(second as HTMLElement).getByRole('link').textContent).toBe(
      'Large expense: Payee 1',
    );
    expect(await screen.findByText('1 unread')).toBeTruthy();
  });

  it('gives each row one Tab stop, and marks it with R as well', async () => {
    const { answer } = serve([notice(2), notice(1)]);
    const changes = openPage('/notifications', answer);
    const rows = within(await list()).getAllByRole('listitem');
    for (const row of rows) {
      const stops = [...row.querySelectorAll<HTMLElement>('a, button')].filter(
        ({ tabIndex }) => tabIndex >= 0,
      );
      expect(stops).toHaveLength(1);
    }
    const first = await link(2);
    expect(first.getAttribute('aria-keyshortcuts')).toBe('R');
    const described = first.getAttribute('aria-describedby')?.split(' ') ?? [];
    const words = described.map((id) => document.getElementById(id)?.textContent).join(' ');
    expect(words).toContain('Press R to mark');
    expect(words).toContain('$612.40');
    first.focus();
    fireEvent.keyDown(first, { key: 'r', ctrlKey: true });
    fireEvent.keyDown(first, { key: 'r' });
    await screen.findByText('1 unread');
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(await link(1));
    fireEvent.keyDown(await link(1), { key: 'Home' });
    expect(document.activeElement).toBe(first);
    expect(changes).toEqual([
      { method: 'PATCH', path: `/api/notifications/${testId(2)}`, body: { isRead: true } },
    ]);
  });

  it('marks a notice as read when it is opened, and goes to its cause', async () => {
    const { answer } = serve([notice(2)]);
    const changes = openPage('/notifications', answer);
    fireEvent.click(await link(2));
    expect(await screen.findByRole('heading', { level: 1, name: 'Plan' })).toBeTruthy();
    await waitFor(() => expect(changes).toHaveLength(1));
    expect(changes[0]?.body).toEqual({ isRead: true });
    await waitFor(() =>
      expect(screen.getAllByRole('link', { name: 'Notifications' })).toHaveLength(2),
    );
  });

  it('leaves one that is read already alone when it is opened', async () => {
    const { answer } = serve([notice(2, { readAt: '2026-03-09T16:00:00.000Z' })]);
    const changes = openPage('/notifications', answer);
    fireEvent.click(await link(2));
    await screen.findByRole('heading', { level: 1, name: 'Plan' });
    expect(changes).toEqual([]);
  });

  it('marks all as read, up to the newest that was on the page', async () => {
    const { answer, items } = serve([notice(2), notice(1)]);
    const changes = openPage('/notifications', answer);
    await list();
    items.unshift(notice(3));
    press('Mark all as read');
    expect(await screen.findByText('1 unread')).toBeTruthy();
    expect(changes[0]?.body).toEqual({ upTo: testId(2) });
    expect((await link(3)).textContent).toContain('New: ');
    expect((await link(2)).textContent).not.toContain('New: ');
  });

  it('does not show a notice as read when that failed, and says why', async () => {
    const server = serve([notice(2)]);
    openPage('/notifications', server.answer);
    await list();
    server.failWith(refusal(404, 'not_found', 'This notice is no longer there'));
    press('Mark as read: Large expense: Payee 2');
    expect(await screen.findByText('This notice is no longer there')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('Saving…')).toBeNull());
    expect((await link(2)).textContent).toContain('New: ');
    expect(screen.getByText('1 unread')).toBeTruthy();
  });

  it('says that one is being saved, and sends nothing twice', async () => {
    const { answer } = serve([notice(2)]);
    let finish = () => {};
    const changes = openPage('/notifications', async (request) => {
      if (request.method === 'PATCH') {
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
      }
      return answer(request);
    });
    const first = await link(2);
    fireEvent.keyDown(first, { key: 'r' });
    await screen.findByText('Saving…');
    fireEvent.keyDown(first, { key: 'r' });
    expect(first.textContent).toContain('New: ');
    finish();
    await screen.findByText('All read');
    expect(changes).toHaveLength(1);
  });

  it('brings older ones, and goes on from the first of them', async () => {
    const { answer } = serve([notice(3)]);
    const asked: (string | null)[] = [];
    const older = { items: [notice(2), notice(1)], nextCursor: null };
    openPage('/notifications', answer);
    const plain = globalThis.fetch as (input: string, init?: RequestInit) => Promise<Response>;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const { pathname, searchParams } = new URL(input, 'http://localhost');
      if (pathname !== '/api/notifications') return plain(input, init);
      asked.push(searchParams.get('cursor'));
      return Response.json(
        searchParams.get('cursor') ? older : { items: [notice(3)], nextCursor: 'here' },
      );
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Show older ones' }));
    const first = await link(2);
    await waitFor(() => expect(document.activeElement).toBe(first));
    expect(asked).toEqual([null, 'here']);
    expect(screen.queryByRole('button', { name: 'Show older ones' })).toBeNull();
  });

  it('says that there is nothing yet, that it is paused, and that it could not load', async () => {
    openPage('/notifications', serve([], { isPaused: true }).answer);
    expect(await screen.findByRole('heading', { name: 'Nothing to tell yet' })).toBeTruthy();
    expect(await screen.findByText(/^Notifications are paused/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Mark all as read' })).toBeNull();
    cleanup();
    openPage('/notifications', () => refusal(400, 'invalid', 'No'));
    expect(
      await screen.findByRole('heading', { name: 'The notifications could not load' }),
    ).toBeTruthy();
  });

  it('says that the list could not be refreshed, and keeps the focus on the page once it is', async () => {
    const { answer } = serve([notice(1), notice(2)]);
    let isDown = false;
    openPage('/notifications', (request) =>
      isDown && request.path === '/api/notifications'
        ? refusal(400, 'down', 'No')
        : answer(request),
    );
    await link(1);
    isDown = true;
    press('Mark all as read');
    await screen.findByText(/^This list could not be refreshed/);
    expect(await link(1)).toBeTruthy();
    isDown = false;
    screen.getByRole('button', { name: 'Try again' }).focus();
    press('Try again');
    await waitFor(() => expect(screen.queryByText(/could not be refreshed/)).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole('main'));
  });

  it('marks one without a page of its own by pressing it', async () => {
    const { answer } = serve([notice(2, { link: null })]);
    const changes = openPage('/notifications', answer);
    fireEvent.click(await screen.findByRole('button', { name: 'New: Large expense: Payee 2' }));
    await screen.findByText('All read');
    expect(changes).toHaveLength(1);
  });
});

const large: NoticeKindSettings = {
  id: 'large_expense',
  name: 'Large expense',
  summary: 'A new transaction takes a lot of money out.',
  isOn: true,
  fields: {
    amounts: { type: 'amounts', label: 'From this amount', default: { CAD: 1, USD: 1 } },
    days: {
      ...{ type: 'number', label: 'Dated within the last', unit: 'days' },
      ...{ min: 1, max: 60, default: 7 },
    },
  },
  settings: { amounts: { CAD: 500_00, USD: 400_00 }, days: 7 },
};
const low: NoticeKindSettings = {
  id: 'low_balance',
  name: 'Low balance',
  summary: 'An account goes below an amount.',
  isOn: false,
  fields: { accountIds: { type: 'accounts', label: 'Accounts', default: null } },
  settings: { accountIds: null },
};

/** The settings of a server that keeps what it is sent. */
function serveSettings(start: Partial<NoticeSettings> = {}) {
  const settings: NoticeSettings = { isPaused: false, kinds: [large, low], ...start };
  let failure: Response | null = null;
  return {
    failWith: (response: Response | null) => {
      failure = response;
    },
    answer({ method, path, body }: { method: string; path: string; body: unknown }) {
      if (path === '/api/notifications/unread') return { count: 0 };
      if (!path.startsWith('/api/notifications/settings')) return null;
      if (method === 'GET') return settings;
      if (failure) return failure.clone();
      const change = body as { isPaused?: boolean; isOn?: boolean; settings?: object };
      if (path.endsWith('/settings')) settings.isPaused = change.isPaused ?? false;
      settings.kinds = settings.kinds.map((kind) =>
        path.endsWith(kind.id)
          ? {
              ...kind,
              isOn: change.isOn ?? kind.isOn,
              settings: { ...kind.settings, ...change.settings },
            }
          : kind,
      );
      return settings;
    },
  };
}
/** An amount is an element of its own, so a setting is found by the whole of its words. */
const setting = (words: string) =>
  screen.findByText((_, element) => element?.tagName === 'DD' && element.textContent === words);
const toggle = (name: string) => screen.findByRole('switch', { name });

it('asks for the count again after what can cause a notice, and not all the time', async () => {
  const client = new QueryClient();
  const isStale = async (feature: Feature) => {
    client.setQueryData(unreadQuery.queryKey, { count: 1 });
    client.setQueryData(noticesQuery.queryKey, { pages: [], pageParams: [] });
    // A client gives the options to a query when something uses it.
    for (const options of [unreadQuery, noticesQuery]) {
      client
        .getQueryCache()
        .build(client, options as never)
        .setOptions(options as never);
    }
    await invalidate(client, feature);
    return [unreadQuery.queryKey, noticesQuery.queryKey].map(
      (key) => client.getQueryState(key)?.isInvalidated,
    );
  };
  const causes = ['transactions', 'transfers', 'accounts', 'trackers', 'recurring'] as const;
  for (const cause of causes) expect(await isStale(cause), cause).toEqual([true, true]);
  expect(await isStale('payees')).toEqual([false, false]);
  expect(unreadQuery.refetchInterval).toBeGreaterThanOrEqual(60_000);
});

describe('the notification settings', () => {
  const path = '/settings/notifications';

  it('says how each kind is set, in words', async () => {
    const some = { ...low, settings: { accountIds: [testId(1), testId(99)] } };
    openPage(path, serveSettings({ kinds: [large, low, { ...some, id: 'x' }] }).answer);
    expect(await setting('$500.00 or US$400.00')).toBeTruthy();
    expect(screen.getByText('7 days')).toBeTruthy();
    expect(screen.getByText('All that hold money')).toBeTruthy();
    expect(await screen.findByText('Everyday, A deleted account')).toBeTruthy();
    expect(screen.getByText(/never what was already so/)).toBeTruthy();
  });

  it('writes a percentage without a space', async () => {
    const percent = { type: 'number', label: 'Near from', unit: '% of the target' } as const;
    const fields = { percent: { ...percent, min: 1, max: 100, default: 80 } };
    const near = { ...low, fields, settings: { percent: 80 } };
    openPage(path, serveSettings({ kinds: [near] }).answer);
    expect(await setting('80% of the target')).toBeTruthy();
  });

  it('pauses everything, and switches one kind', async () => {
    const changes = openPage(path, serveSettings().answer);
    const pause = await toggle('Pause all notifications');
    pause.focus();
    fireEvent.click(pause);
    await waitFor(() => expect(pause.getAttribute('aria-checked')).toBe('true'));
    expect(document.activeElement).toBe(pause);
    fireEvent.click(await toggle('Low balance'));
    await waitFor(async () =>
      expect((await toggle('Low balance')).getAttribute('aria-checked')).toBe('true'),
    );
    expect(changes.map(({ path, body }) => [path, body])).toEqual([
      ['/api/notifications/settings', { isPaused: true }],
      ['/api/notifications/settings/low_balance', { isOn: true }],
    ]);
  });

  it('says that the settings could not be refreshed, and keeps the focus once they are', async () => {
    const { answer } = serveSettings();
    let isDown = false;
    openPage(path, (request) =>
      isDown && request.method === 'GET' ? refusal(400, 'down', 'No') : answer(request),
    );
    const pause = await toggle('Pause all notifications');
    isDown = true;
    fireEvent.click(pause);
    await screen.findByText(/^These settings could not be refreshed/);
    isDown = false;
    screen.getByRole('button', { name: 'Try again' }).focus();
    press('Try again');
    await waitFor(() => expect(screen.queryByText(/could not be refreshed/)).toBeNull());
    expect((await toggle('Pause all notifications')).getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(screen.getByRole('main'));
  });

  it('leaves a switch where it was when saving fails', async () => {
    const server = serveSettings();
    openPage(path, server.answer);
    server.failWith(refusal(500, 'internal', 'That did not work'));
    const pause = await toggle('Pause all notifications');
    fireEvent.click(pause);
    expect(await screen.findByText('That did not work')).toBeTruthy();
    expect(pause.getAttribute('aria-checked')).toBe('false');
  });

  it('moves a switch once it is saved, and says so until then', async () => {
    const { answer } = serveSettings();
    const saved = Promise.withResolvers<void>();
    openPage(path, async (request) => {
      if (request.method === 'PATCH') await saved.promise;
      return answer(request);
    });
    const pause = await toggle('Pause all notifications');
    fireEvent.click(pause);
    await screen.findByText('Saving…');
    expect(pause.getAttribute('aria-checked')).toBe('false');
    saved.resolve();
    await waitFor(() => expect(pause.getAttribute('aria-checked')).toBe('true'));
  });

  async function change(name: string) {
    const opener = await screen.findByRole('button', { name: `Change ${name}` });
    opener.focus();
    fireEvent.click(opener);
    return screen.findByRole('dialog', { name });
  }
  const type = (label: string, text: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value: text } });

  it('sends only what was changed, and shows it afterwards', async () => {
    const changes = openPage(path, serveSettings().answer);
    await change('Large expense');
    type('From this amount, CAD', '250');
    press('Save');
    expect(await setting('$250.00 or US$400.00')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(changes.map(({ body }) => body)).toEqual([
      { settings: { amounts: { CAD: 250_00, USD: 400_00 } } },
    ]);
  });

  it('refuses a number out of range or an empty amount, at the field', async () => {
    const changes = openPage(path, serveSettings().answer);
    await change('Large expense');
    type('Dated within the last', '61');
    press('Save');
    expect(await screen.findByText('Enter a whole number from 1 to 60')).toBeTruthy();
    type('Dated within the last', '14');
    type('From this amount, USD', '');
    press('Save');
    expect(await screen.findByText('Enter an amount')).toBeTruthy();
    expect(changes).toEqual([]);
  });

  it('keeps what was typed when saving fails, and writes nothing once it is discarded', async () => {
    const server = serveSettings();
    const changes = openPage(path, server.answer);
    server.failWith(refusal(400, 'validation', 'The days are not valid'));
    const dialog = await change('Large expense');
    type('Dated within the last', '14');
    press('Save');
    expect((await within(dialog).findByRole('alert')).textContent).toBe('The days are not valid');
    expect(screen.getByLabelText<HTMLInputElement>('Dated within the last').value).toBe('14');
    press('Cancel');
    fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(changes).toHaveLength(1);
    expect(screen.getByText('7 days')).toBeTruthy();
  });

  it('needs an account when only some are chosen', async () => {
    const changes = openPage(path, serveSettings().answer);
    await change('Low balance');
    fireEvent.click(screen.getByRole('radio', { name: 'Only some' }));
    press('Save');
    expect(await screen.findByText('Choose at least one account')).toBeTruthy();
    fireEvent.click(screen.getByRole('combobox', { name: /Accounts/ }));
    const options = await screen.findAllByRole('option');
    // Money can only run low where there is some: no cards, and no closed accounts.
    expect(options.map(({ textContent }) => textContent)).toEqual(['Everyday']);
    fireEvent.click(options[0] as HTMLElement);
    press('Save');
    await waitFor(() => expect(changes).toHaveLength(1));
    expect(changes[0]?.body).toEqual({ settings: { accountIds: [testId(1)] } });
  });

  it('does not count an account that was deleted since as chosen', async () => {
    const some = { ...low, settings: { accountIds: [testId(1), testId(99)] } };
    const changes = openPage(path, serveSettings({ kinds: [some] }).answer);
    await setting('Everyday, A deleted account');
    await change('Low balance');
    fireEvent.click(screen.getByRole('combobox', { name: /Accounts/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Everyday' }));
    press('Save');
    expect(await screen.findByText('Choose at least one account')).toBeTruthy();
    expect(changes).toEqual([]);
  });

  it('locks the fields while they are saved', async () => {
    const { answer } = serveSettings();
    const saved = Promise.withResolvers<void>();
    openPage(path, async (request) => {
      if (request.method === 'PATCH') await saved.promise;
      return answer(request);
    });
    const dialog = await change('Large expense');
    type('Dated within the last', '14');
    press('Save');
    const days = within(dialog).getByLabelText('Dated within the last');
    await waitFor(() => expect(days.closest('fieldset')?.disabled).toBe(true));
    saved.resolve();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await setting('14 days')).toBeTruthy();
  });
});
