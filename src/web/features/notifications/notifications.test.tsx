import { QueryClient } from '@tanstack/react-query';
import { createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Feature } from '@/shared/features';
import type {
  KindUpdate,
  Notice,
  NoticeKindSettings,
  NoticeSettings,
} from '@/shared/notifications';
import { App } from '@/web/app';
import { PrivacyProvider } from '@/web/components/money';
import { invalidate } from '@/web/lib/invalidation';
import { testId, withRestore } from '@/web/lib/testing';
import { createAppRouter } from '@/web/router';
import { openPage as openAnyPage, press, refusal, serveLongList } from '../records/testing';
import { noticesQuery, unreadQuery } from './queries';

const openPage = (
  path: string,
  answer: Parameters<typeof openAnyPage>[1],
  history = createMemoryHistory({ initialEntries: [path] }),
) => openAnyPage(path, answer, history, { answersBell: true });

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
        if (at < 0) return refusal(404, 'not_found', 'This notice is no longer there');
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

  it('hides the amounts when the owner hides them, and keeps the rest', async () => {
    const { answer } = serve([notice(2)]);
    openPage('/notifications', answer);
    cleanup();
    const router = createAppRouter(createMemoryHistory({ initialEntries: ['/notifications'] }));
    render(
      <PrivacyProvider hidden>
        <App router={router} />
      </PrivacyProvider>,
    );
    const row = within(await list()).getByRole('listitem');
    expect(row.textContent).toContain(' on Mar 9, 2026');
    expect(row.textContent).not.toMatch(/612|\.40/);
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

  it('loads again when the newest was cleared away, and marks those that were on the page', async () => {
    const { answer, items } = serve([notice(3), notice(2), notice(1)]);
    const changes = openPage('/notifications', answer);
    await link(3);
    items.splice(0, 1, notice(5), notice(4));
    press('Mark all as read');
    expect(await screen.findByText('2 unread')).toBeTruthy();
    expect(changes.map(({ body }) => body)).toEqual([{ upTo: testId(3) }, { upTo: testId(2) }]);
    expect((await link(4)).textContent).toContain('New: ');
    expect((await link(2)).textContent).not.toContain('New: ');
    expect(screen.queryByText('This notice is no longer there')).toBeNull();
  });

  it('is done when all that were on the page are cleared away, and says when it is not', async () => {
    const { answer, items } = serve([notice(1)]);
    let isDown = false;
    const changes = openPage('/notifications', (request) =>
      isDown && request.method === 'POST' ? refusal(500, 'internal', 'Not now') : answer(request),
    );
    await link(1);
    items.splice(0, 1, notice(2));
    press('Mark all as read');
    await link(2);
    expect(changes).toHaveLength(1);
    expect(await screen.findByText('1 unread')).toBeTruthy();
    isDown = true;
    await waitFor(() => press('Mark all as read'));
    expect(await screen.findByText('Not now')).toBeTruthy();
    expect(changes).toHaveLength(2);
    expect(screen.getByText('1 unread')).toBeTruthy();
  });

  it('marks nothing in the records that a restore brings meanwhile', async () => {
    const { answer, items } = serve([notice(3), notice(2)]);
    let restore = () => {};
    openPage('/notifications', (request) => {
      if (request.method === 'POST') restore();
      return answer(request);
    });
    await link(3);
    const server = await withRestore();
    restore = server.restore;
    items.shift();
    press('Mark all as read');
    await screen.findByText(/^Other records were restored/);
    expect(server.changed).toEqual([]);
  });

  it('follows no link that leads out of the app', async () => {
    const { answer } = serve([notice(2, { link: 'https://example.com/plan' })]);
    openPage('/notifications', answer);
    expect(await screen.findByRole('button', { name: 'New: Large expense: Payee 2' })).toBeTruthy();
    expect(within(await list()).queryByRole('link')).toBeNull();
  });

  it.each([
    [`/accounts/${testId(77)}`, 'It may have been deleted.'],
    [`/trackers/${testId(77)}`, 'It may have been deleted.'],
    [`/transactions?open=${testId(77)}`, /It was deleted\.$/],
  ])('says that the cause is gone behind %s', async (path, words) => {
    const { answer } = serve([notice(2, { link: path })]);
    openPage('/notifications', (request) =>
      request.path.includes(testId(77))
        ? refusal(404, 'not_found', 'This is not there')
        : request.path.startsWith('/api/notifications')
          ? answer(request)
          : request.path === '/api/transactions/saved'
            ? []
            : { items: [], nextCursor: null, count: 0, totals: [], groups: [], accounts: [] },
    );
    fireEvent.click(await link(2));
    expect(await screen.findByText(words)).toBeTruthy();
  });

  it('goes to the recurring page', async () => {
    openPage('/notifications', serve([notice(2, { link: '/recurring' })]).answer);
    fireEvent.click(await link(2));
    expect(await screen.findByRole('heading', { level: 1, name: 'Recurring' })).toBeTruthy();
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

  it('brings older ones only once the ones above are up to date', async () => {
    const list = serveLongList((number) => notice(number));
    openPage('/notifications', (request) =>
      request.path === '/api/notifications'
        ? list.answer(request.query)
        : serve([]).answer(request),
    );
    const button = () => screen.findByRole('button', { name: 'Show older ones' });
    await button();
    await list.startRefresh();
    await waitFor(async () => expect((await button()).getAttribute('aria-disabled')).toBe('true'));
    fireEvent.click(await button());
    expect(list.asked).toEqual([null, null]);
    list.finish();
    await waitFor(async () =>
      expect((await button()).getAttribute('aria-disabled')).not.toBe('true'),
    );
    fireEvent.click(await button());
    expect(await link(2000)).toBeTruthy();
    expect(list.asked).toEqual([null, null, 'next']);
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

  it('has the focus on what led to the settings again after Back, and only then', async () => {
    const { answer } = serve([notice(1)]);
    const history = createMemoryHistory({ initialEntries: ['/settings', '/notifications'] });
    openPage('/notifications', answer, history);
    const opener = () => screen.findByRole('link', { name: 'Notification settings' });
    await list();
    expect(document.activeElement).toBe(document.body);
    (await opener()).focus();
    fireEvent.click(await opener());
    await screen.findByRole('heading', { name: 'What you hear about' });
    history.back();
    await list();
    await waitFor(async () => expect(document.activeElement).toBe(await opener()));
    // Another way back to the list.
    (document.activeElement as HTMLElement).blur();
    history.back();
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Notifications' })).toBeNull());
    history.forward();
    await list();
    // As on every page that takes the place of another one.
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
      ...{ type: 'number', label: 'Dated within the last', unit: 'days', unitOfOne: 'day' },
      ...{ min: 1, max: 60, default: 7 },
    },
  },
  settings: { amounts: { CAD: 500_00, USD: 400_00 }, days: 7 },
  ...{ version: 'v1', missingAccounts: [] },
};
const low: NoticeKindSettings = {
  id: 'low_balance',
  name: 'Low balance',
  summary: 'An account goes below an amount.',
  isOn: false,
  fields: { accountIds: { type: 'accounts', label: 'Accounts', default: null } },
  settings: { accountIds: null },
  ...{ version: 'v1', missingAccounts: [] },
};

/** The settings of a server that keeps what it is sent. */
function serveSettings(start: Partial<NoticeSettings> = {}) {
  const settings: NoticeSettings = { isPaused: false, kinds: [large, low], ...start };
  let failure: Response | null = null;
  return {
    failWith: (response: Response | null) => {
      failure = response;
    },
    /** What another tab saves. */
    change(id: string, change: NoticeKindSettings['settings'], version: string) {
      settings.kinds = settings.kinds.map((kind) =>
        kind.id === id ? { ...kind, version, settings: { ...kind.settings, ...change } } : kind,
      );
    },
    answer({ method, path, body }: { method: string; path: string; body: unknown }) {
      if (path === '/api/notifications/unread') return { count: 0 };
      if (!path.startsWith('/api/notifications/settings')) return null;
      if (method === 'GET') return settings;
      if (failure) return failure.clone();
      const change = body as { isPaused?: boolean } & KindUpdate & Partial<NoticeKindSettings>;
      const now = settings.kinds.find(({ id }) => path.endsWith(id));
      if (change.settings && change.version !== now?.version) {
        return refusal(409, 'settings_outdated', 'These settings were changed somewhere else');
      }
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
    const some = {
      ...{ ...low, id: 'x', settings: { accountIds: [testId(1), testId(99)] } },
      missingAccounts: [testId(99)],
    };
    openPage(path, serveSettings({ kinds: [large, low, some] }).answer);
    expect(await setting('$500.00 or US$400.00')).toBeTruthy();
    expect(screen.getByText('7 days')).toBeTruthy();
    expect(screen.getByText('All that hold money')).toBeTruthy();
    expect(await screen.findByText('Everyday, a deleted account')).toBeTruthy();
    expect(screen.queryByText(/^None of the chosen accounts/)).toBeNull();
    expect(screen.getByText(/never what was already so/)).toBeTruthy();
    expect(screen.getByText(/At most 20 of a kind/)).toBeTruthy();
  });

  it('is called something else than the list of notifications', async () => {
    openPage(path, serveSettings().answer);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Notification settings' }),
    ).toBeTruthy();
    await waitFor(() => expect(document.title).toBe('Notification settings – Open Fin'));
  });

  it('writes one day as one, also in the form', async () => {
    const { days } = large.fields;
    const one = { ...large, fields: { days }, settings: { days: 1 } } as NoticeKindSettings;
    openPage(path, serveSettings({ kinds: [one] }).answer);
    expect(await setting('1 day')).toBeTruthy();
    press('Change Large expense');
    const form = await screen.findByRole('dialog', { name: 'Large expense' });
    expect(within(form).getByText('day')).toBeTruthy();
    fireEvent.change(within(form).getByLabelText(/^Dated/), { target: { value: '2' } });
    expect(within(form).getByText('days')).toBeTruthy();
  });

  it('says beside the field why an amount is refused', async () => {
    const changes = openPage(path, serveSettings().answer);
    await setting('$500.00 or US$400.00');
    press('Change Large expense');
    const field = await screen.findByRole<HTMLInputElement>('textbox', {
      name: 'From this amount, CAD',
    });
    fireEvent.change(field, { target: { value: '-5' } });
    expect(screen.queryByRole('alert')).toBeNull();
    // As the browser does when Enter would send the form.
    act(() => void field.form?.checkValidity());
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe('Enter an amount in CAD without a sign, such as 12.50');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    const note = document.getElementById(field.getAttribute('aria-describedby') ?? '');
    expect(note?.contains(alert)).toBe(true);
    fireEvent.change(field, { target: { value: '5' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(changes).toEqual([]);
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
      { settings: { amounts: { CAD: 250_00, USD: 400_00 } }, version: 'v1' },
    ]);
  });

  it('keeps what another tab saved for the other currency, and says that it did', async () => {
    const server = serveSettings();
    const changes = openPage(path, server.answer);
    const dialog = await change('Large expense');
    server.change('large_expense', { amounts: { CAD: 500_00, USD: 60_00 }, days: 21 }, 'v2');
    type('From this amount, CAD', '250');
    press('Save');
    expect((await within(dialog).findByRole('alert')).textContent).toMatch(
      /^These settings were changed somewhere else.*what you changed here stays.*save once more/,
    );
    expect(screen.getAllByText(/^These settings were changed/)).toHaveLength(1);
    const typed = (label: string) => screen.getByLabelText<HTMLInputElement>(label).value;
    expect(typed('From this amount, CAD')).toBe('250');
    expect(typed('From this amount, USD')).toBe('60.00');
    expect(typed('Dated within the last')).toBe('21');
    press('Save');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await setting('$250.00 or US$60.00')).toBeTruthy();
    expect(changes[1]?.body).toEqual({
      settings: { amounts: { CAD: 250_00, USD: 60_00 } },
      version: 'v2',
    });
  });

  it('does not say that the form has the other changes when they could not load', async () => {
    const server = serveSettings();
    let isDown = false;
    openPage(path, (request) =>
      isDown && request.method === 'GET' ? refusal(400, 'down', 'No') : server.answer(request),
    );
    const dialog = await change('Large expense');
    server.change('large_expense', { days: 21 }, 'v2');
    isDown = true;
    type('From this amount, CAD', '250');
    press('Save');
    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      'These settings were changed somewhere else',
    );
  });

  it('opens with what is saved by then, also after it was closed on a conflict', async () => {
    const server = serveSettings();
    openPage(path, server.answer);
    await change('Large expense');
    server.change('large_expense', { days: 21 }, 'v2');
    type('Dated within the last', '14');
    press('Save');
    await screen.findByText(/save once more/);
    press('Cancel');
    fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await change('Large expense');
    expect(screen.getByLabelText<HTMLInputElement>('Dated within the last').value).toBe('21');
    expect(screen.queryByText(/save once more/)).toBeNull();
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
    // Not in a message as well.
    expect(screen.getAllByText('The days are not valid')).toHaveLength(1);
    expect(screen.getByLabelText<HTMLInputElement>('Dated within the last').value).toBe('14');
    press('Cancel');
    fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(changes).toHaveLength(1);
    expect(screen.getByText('7 days')).toBeTruthy();
  });

  it('still says that saving failed when the page with the form was left', async () => {
    const server = serveSettings();
    let refuse = (_: Response) => {};
    const answer = new Promise<Response>((resolve) => {
      refuse = resolve;
    });
    const history = createMemoryHistory({ initialEntries: ['/notifications', path] });
    openPage(
      path,
      (request) => {
        if (request.path === '/api/notifications') return { items: [], nextCursor: null };
        return request.method === 'GET' ? server.answer(request) : answer;
      },
      history,
    );
    await change('Large expense');
    type('Dated within the last', '14');
    press('Save');
    await screen.findByRole('button', { name: 'Saving…' });
    history.back();
    await screen.findByText('Nothing to tell yet');
    refuse(refusal(400, 'validation', 'The days are not valid'));
    expect(
      await screen.findByText(
        'The settings for “Large expense” were not saved. The days are not valid',
      ),
    ).toBeTruthy();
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
    expect(changes[0]?.body).toEqual({ settings: { accountIds: [testId(1)] }, version: 'v1' });
  });

  it('says that a chosen account was deleted, and leaves it out of the form', async () => {
    const some = {
      ...{ ...low, settings: { accountIds: [testId(1), testId(99)] } },
      missingAccounts: [testId(99)],
    };
    const changes = openPage(path, serveSettings({ kinds: [some] }).answer);
    await setting('Everyday, a deleted account');
    await change('Low balance');
    expect(screen.getByText(/^A chosen account was deleted/)).toBeTruthy();
    fireEvent.click(screen.getByRole('combobox', { name: /Accounts/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Everyday' }));
    press('Save');
    expect(await screen.findByText('Choose at least one account')).toBeTruthy();
    expect(changes).toEqual([]);
  });

  it('leaves out an account that was deleted while the form was open, and can be saved', async () => {
    const gone = testId(99);
    const some = { ...low, settings: { accountIds: [testId(1), gone] } };
    const server = serveSettings({ kinds: [some] });
    const changes = openPage(path, server.answer);
    const dialog = await change('Low balance');
    fireEvent.click(screen.getByRole('combobox', { name: /Accounts/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Everyday' }));
    server.failWith(refusal(400, 'validation', 'Choose only accounts that are there'));
    press('Save');
    await within(dialog).findByText(/^A chosen account was deleted in the meantime/);
    server.failWith(null);
    // The list is still open.
    fireEvent.click(screen.getByRole('option', { name: 'Everyday' }));
    press('Save');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(changes.map(({ body }) => body)).toEqual([
      { settings: { accountIds: [gone] }, version: 'v1' },
      { settings: { accountIds: [testId(1)] }, version: 'v1' },
    ]);
  });

  it('sends a double press once', async () => {
    const changes = openPage(path, serveSettings().answer);
    const pause = await toggle('Pause all notifications');
    fireEvent.click(pause);
    fireEvent.click(pause);
    await waitFor(() => expect(pause.getAttribute('aria-checked')).toBe('true'));
    expect(changes).toHaveLength(1);
  });

  it('says that a kind watches nothing once all chosen accounts are deleted', async () => {
    const some = {
      ...{ ...low, settings: { accountIds: [testId(98), testId(99)] } },
      missingAccounts: [testId(98), testId(99)],
    };
    const changes = openPage(path, serveSettings({ kinds: [some] }).answer);
    expect(await setting('2 deleted accounts')).toBeTruthy();
    expect(screen.getByText(/^None of the chosen accounts is there any more/)).toBeTruthy();
    await change('Low balance');
    expect(screen.getByText(/^2 chosen accounts were deleted/)).toBeTruthy();
    press('Save');
    expect(await screen.findByText('Choose at least one account')).toBeTruthy();
    expect(changes).toEqual([]);
    // The server refuses accounts that are gone, so only the one that is there may be sent.
    fireEvent.click(screen.getByRole('combobox', { name: /Accounts/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Everyday' }));
    press('Save');
    await waitFor(() => expect(changes).toHaveLength(1));
    expect(changes[0]?.body).toEqual({ settings: { accountIds: [testId(1)] }, version: 'v1' });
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
