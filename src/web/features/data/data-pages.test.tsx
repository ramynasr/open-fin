import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type CheckedBackup, dataVersionHeader } from '@/shared/data';
import { openPage, press, refusal } from '../records/testing';

vi.unmock('@/web/lib/load-preferences');

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.documentElement.className = '';
  localStorage.clear();
});

const preferences = { currency: 'CAD', weekStart: 'sunday', theme: 'light', hideAmounts: false };
const checked: CheckedBackup = {
  id: '01890000-0000-7000-8000-000000000001',
  createdAt: '2026-03-01T15:00:00.000Z',
  accounts: 1,
  transactions: 1204,
  from: '2025-01-02',
  to: '2026-02-28',
  isUpgraded: true,
  files: 3,
  missingFiles: 1,
};

it('restores only after the backup is checked and the word is typed', async () => {
  const sent: string[] = [];
  const changes = openPage('/settings/data', ({ method, path }) => {
    if (method !== 'GET') sent.push(`${method} ${path}`);
    if (path === '/api/data/preferences') return preferences;
    if (path === '/api/data/replaced') return [];
    return path === '/api/data/restore' && method === 'POST' ? checked : null;
  });
  const chooser = await screen.findByLabelText('Backup file');
  fireEvent.change(chooser, { target: { files: [new File(['x'], 'backup.tar.gz')] } });
  const dialog = await screen.findByRole('alertdialog');
  expect(dialog.textContent).toContain(
    '1 account and 1,204 transactions, from Jan 2, 2025 to Feb 28',
  );
  expect(dialog.textContent).toContain(
    'Feb 28, 2026, with 3 attached files. 1 attached file is missing',
  );
  expect(dialog.textContent).toContain('older version');
  press('Replace my records');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(sent).toEqual(['POST /api/data/restore', 'DELETE /api/data/restore']));

  fireEvent.change(chooser, { target: { files: [new File(['x'], 'backup.tar.gz')] } });
  fireEvent.change(await screen.findByLabelText(/Type replace/), { target: { value: 'replace' } });
  press('Replace my records');
  await waitFor(() => expect(sent.at(-1)).toBe(`POST /api/data/restore/${checked.id}`));
  expect(changes).toHaveLength(4);
});

it('tells records apart that were replaced in the same minute', async () => {
  const kept = (last: number, replacedAt: string) => ({
    ...{ id: `${checked.id.slice(0, -1)}${last}`, replacedAt, bytes: 2 * 1024 ** 2 },
  });
  const replaced = [
    kept(1, '2026-03-02T16:30:41.000Z'),
    kept(2, '2026-03-02T16:30:09.000Z'),
    kept(3, '2026-03-02T16:29:58.000Z'),
  ];
  openPage('/settings/data', ({ path }) => {
    if (path === '/api/data/preferences') return preferences;
    return path === '/api/data/replaced' ? replaced : null;
  });
  const buttons = await screen.findAllByRole('button', { name: /^Delete the records replaced/ });
  const names = buttons.map((button) => button.getAttribute('aria-label')?.replaceAll(/\s/g, ' '));
  expect(names).toEqual([
    'Delete the records replaced Mar 2, 2026, 11:30:41 a.m.',
    'Delete the records replaced Mar 2, 2026, 11:30:09 a.m.',
    'Delete the records replaced Mar 2, 2026, 11:29 a.m.',
  ]);
  fireEvent.click(buttons[1] as HTMLElement);
  expect((await screen.findByRole('alertdialog')).textContent).toMatch(/11:30:09.a\.m\./);
});

it('says which replaced records it goes back to and deletes, and that a restore is done', async () => {
  const kept = { id: checked.id, replacedAt: '2026-03-02T16:30:00.000Z', bytes: 2 * 1024 ** 2 };
  openPage('/settings/data', ({ path }) => {
    if (path === '/api/data/preferences') return preferences;
    if (path === '/api/data/replaced') return [kept];
    return path.endsWith('/check') ? { ...checked, createdAt: null, missingFiles: 0 } : null;
  });
  fireEvent.click(await screen.findByRole('button', { name: /^Delete the records replaced/ }));
  let dialog = await screen.findByRole('alertdialog');
  expect(dialog.textContent).toMatch(
    /Those replaced Mar 2, 2026, 11:30.a\.m\. \(2\.0 MB\)\. You can/,
  );
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

  fireEvent.click(screen.getByRole('button', { name: /^Go back to the records replaced/ }));
  dialog = await screen.findByRole('alertdialog');
  expect(dialog.textContent).toMatch(
    /The records replaced Mar 2, 2026, 11:30.a\.m\. have 1 account/,
  );
  expect(dialog.textContent).toContain('They are from an older version');
  expect(dialog.textContent).not.toContain('This file');
  fireEvent.change(screen.getByLabelText(/Type replace/), { target: { value: 'Replace' } });
  press('Replace my records');
  expect(
    await screen.findByText(
      /^The restore is done\. Since .*[ap]\.m\. your records are those you chose\.$/,
    ),
  ).toBeTruthy();
});

it('closes the question about a backup that can no longer be restored', async () => {
  let status = 507;
  openPage('/settings/data', ({ method, path }) => {
    if (path === '/api/data/preferences') return preferences;
    if (path === '/api/data/restore' && method === 'POST') return checked;
    return method === 'POST' ? refusal(status, 'x', `Refused with ${status}`) : [];
  });
  fireEvent.change(await screen.findByLabelText('Backup file'), {
    target: { files: [new File(['x'], 'backup.tar.gz')] },
  });
  fireEvent.change(await screen.findByLabelText(/Type replace/), { target: { value: 'replace' } });
  press('Replace my records');
  expect(await screen.findByText('Refused with 507')).toBeTruthy();
  expect(screen.getByRole('alertdialog')).toBeTruthy();
  status = 404;
  await waitFor(() => press('Replace my records'));
  expect(await screen.findByText('Refused with 404')).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
});

it('says what attached files take, and deletes those of deleted transactions after a question', async () => {
  let ofDeleted = { files: 2, bytes: 3 * 1024 ** 2 };
  const changes = openPage('/settings/data', ({ method, path }) => {
    if (path === '/api/data/preferences') return preferences;
    if (path === '/api/attachments/usage')
      return { files: 5, bytes: 9 * 1024 ** 2, ofDeleted, maxBytes: 2 * 1024 ** 3 };
    if (method === 'DELETE') ofDeleted = { files: 0, bytes: 0 };
    return method === 'GET' ? [] : null;
  });
  const text = await screen.findByText(/^5 files with 9.0 MB, of the 2 GB there is room for/);
  expect(text.textContent).toContain('2 of them belong to transactions you deleted, with 3.0 MB.');
  press('Delete the files of deleted transactions…');
  expect(changes).toEqual([]);
  fireEvent.click(await screen.findByRole('button', { name: 'Delete them' }));
  await waitFor(() => expect(screen.queryByText(/transactions you deleted/)).toBeNull());
  expect(changes.map(({ method, path }) => `${method} ${path}`)).toEqual([
    'DELETE /api/attachments/of-deleted',
  ]);
});

it('says why a file is refused, and that nothing happened', async () => {
  openPage('/settings/data', ({ method, path }) => {
    if (path === '/api/data/preferences') return preferences;
    return method === 'POST'
      ? refusal(422, 'not_a_backup', 'This is not a backup of Open Fin')
      : [];
  });
  fireEvent.change(await screen.findByLabelText('Backup file'), {
    target: { files: [new File(['x'], 'photo.db')] },
  });
  expect((await screen.findByRole('alert')).textContent).toBe(
    'Nothing was restored. This is not a backup of Open Fin',
  );
  expect(screen.queryByRole('alertdialog')).toBeNull();
});

it('loads everything anew when an answer comes from other records', async () => {
  let version = 'one';
  let asked = 0;
  const headersSent: (string | null)[] = [];
  openPage('/settings/data', ({ method, path }) => {
    if (path === '/api/data/replaced') asked += 1;
    const body =
      path === '/api/data/preferences' ? preferences : method === 'GET' ? [] : preferences;
    return Response.json(body, { headers: { [dataVersionHeader]: version } });
  });
  const answer = fetch;
  vi.stubGlobal('fetch', (input: string, init: RequestInit) => {
    if (init.method === 'PATCH') headersSent.push(new Headers(init.headers).get(dataVersionHeader));
    return answer(input, init);
  });
  await screen.findByRole('heading', { name: 'Restore' });
  await waitFor(() => expect(asked).toBe(1));
  fireEvent.click(screen.getAllByRole('button', { name: 'Hide amounts' })[0] as HTMLElement);
  await waitFor(() => expect(headersSent).toEqual(['one']));
  expect(asked).toBe(1);

  version = 'two';
  // What a page does when someone comes back to it.
  document.dispatchEvent(new Event('visibilitychange'));
  expect(await screen.findByText(/were just restored/)).toBeTruthy();
  await waitFor(() => expect(asked).toBe(2));
  await waitFor(() => expect(document.activeElement?.id).toBe('content'));
});

it('saves each preference at once, and takes it back when the server refuses', async () => {
  let isRefused = false;
  let stored: Record<string, unknown> = preferences;
  const changes = openPage('/settings/preferences', ({ method, body }) => {
    if (method === 'PATCH') {
      if (isRefused) return refusal(409, 'conflict', 'Not now.');
      stored = { ...stored, ...(body as object) };
    }
    return stored;
  });
  fireEvent.click(await screen.findByRole('radio', { name: 'Dark' }));
  expect(document.documentElement.classList.contains('dark')).toBe(true);
  await waitFor(() => expect(changes).toHaveLength(1));
  expect(changes[0]).toMatchObject({ body: { theme: 'dark' } });

  isRefused = true;
  fireEvent.click(screen.getByRole('switch', { name: 'Hide amounts' }));
  expect(await screen.findByText('Your choice was not saved. Not now.')).toBeTruthy();
  await waitFor(() =>
    expect(screen.getByRole('switch', { name: 'Hide amounts' }).getAttribute('aria-checked')).toBe(
      'false',
    ),
  );
});

describe('hiding the amounts', () => {
  /** A server on which each answer waits until it is let go. What an answer says is of when it was asked. */
  async function openSlowly() {
    let stored: Record<string, unknown> = preferences;
    let isWaiting = false;
    const waiting: { name: string; go: (answer?: Response) => void }[] = [];
    openPage('/settings/preferences', async ({ method, path, body }) => {
      if (path !== '/api/data/preferences') return [];
      if (!isWaiting) return stored;
      const before = stored;
      const { promise, resolve } = Promise.withResolvers<Response | undefined>();
      const name = method === 'GET' ? 'GET' : Object.keys(body as object).join();
      waiting.push({ name, go: resolve });
      const refused = await promise;
      if (refused) return refused;
      if (method === 'GET') return before;
      stored = { ...stored, ...(body as object) };
      return stored;
    });
    const hide = await screen.findByRole('switch', { name: 'Hide amounts' });
    isWaiting = true;
    const seen = new Set<string | null>();
    /** Lets the request with this name go, and notes whether the amounts are hidden from then on. */
    const letGo = async (name: string, answer?: Response) => {
      await waitFor(() => expect(waiting.map((one) => one.name)).toContain(name));
      const [one] = waiting.splice(
        waiting.findIndex((each) => each.name === name),
        1,
      );
      const observer = new MutationObserver(() => seen.add(hide.getAttribute('aria-checked')));
      observer.observe(hide, { attributes: true });
      await act(async () => {
        one?.go(answer);
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      observer.disconnect();
      seen.add(hide.getAttribute('aria-checked'));
    };
    fireEvent.click(screen.getByRole('radio', { name: 'Dark' }));
    fireEvent.click(hide);
    await waitFor(() => expect(hide.getAttribute('aria-checked')).toBe('true'));
    return { letGo, seen, waiting };
  }

  it('holds while an earlier choice is answered', async () => {
    const { letGo, seen } = await openSlowly();
    await letGo('theme');
    await letGo('hideAmounts');
    expect([...seen]).toEqual(['true']);
    expect(document.documentElement.classList.contains('dark')).toBe(true);
  });

  it('holds while the page asks again after an earlier choice was refused', async () => {
    const { letGo, seen } = await openSlowly();
    await letGo('theme', refusal(409, 'conflict', 'Not now.'));
    await letGo('GET');
    expect(screen.getByRole<HTMLInputElement>('radio', { name: 'Light' }).checked).toBe(true);
    await letGo('hideAmounts');
    expect([...seen]).toEqual(['true']);
  });

  it('holds when an answer from before it was saved comes last', async () => {
    const { letGo, seen, waiting } = await openSlowly();
    await letGo('theme', refusal(409, 'conflict', 'Not now.'));
    await letGo('hideAmounts');
    if (waiting.length > 0) await letGo('GET');
    expect([...seen]).toEqual(['true']);
  });

  it('holds when it could not be saved and nothing can be asked for', async () => {
    const { letGo, seen } = await openSlowly();
    await letGo('theme');
    await letGo('hideAmounts', refusal(409, 'conflict', 'Not now.'));
    await letGo('GET', refusal(400, 'bad_request', 'No'));
    expect([...seen]).toEqual(['true']);
  });
});

it('shows nothing of the app until the first answer, and stays once it is there', async () => {
  const answer = Promise.withResolvers<void>();
  let isDown = false;
  openPage('/settings/preferences', async ({ path }) => {
    if (path !== '/api/data/preferences') return [];
    await answer.promise;
    return isDown ? refusal(503, 'down', 'Not now') : { ...preferences, theme: 'dark' };
  });
  document.documentElement.classList.add('theme-unknown');
  expect(await screen.findByText('Loading Open Fin')).toBeTruthy();
  expect(screen.queryByRole('navigation')).toBeNull();
  answer.resolve();
  expect(await screen.findByRole('navigation', { name: 'Main' })).toBeTruthy();
  // No longer blank, and dark by then.
  expect(document.documentElement.className).toBe('dark');

  isDown = true;
  fireEvent.click(screen.getByRole('switch', { name: 'Hide amounts' }));
  expect(await screen.findByText('Your choice was not saved. Not now')).toBeTruthy();
  expect(screen.getByRole('navigation', { name: 'Main' })).toBeTruthy();
});

it('hides amounts for as long as it does not know whether to', async () => {
  openPage('/settings/preferences', () => refusal(400, 'bad_request', 'No'));
  expect(await screen.findByText('Your preferences could not load')).toBeTruthy();
  expect(screen.getAllByRole('button', { name: 'Show amounts' }).length).toBeGreaterThan(0);
});
