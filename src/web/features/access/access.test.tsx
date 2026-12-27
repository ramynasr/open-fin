import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, expect, it, vi } from 'vitest';
import type { TagItem } from '@/shared/tags';
import { pollInterval } from '@/web/lib/data-version';
import { signedIn } from '@/web/lib/sign-in';
import { openPage, press, refusal } from '../records/testing';

afterEach(() => {
  cleanup();
  signedIn();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const loginNeeded = () => refusal(401, 'login_needed', 'Sign in to Open Fin first');

const tags: TagItem[] = [{ id: 'a', name: 'Cottage', colour: null, usageCount: 0 }];

/** A server with a password. `state` says what it knows. */
function openLocked(state: { hasPassword: boolean; signedIn: boolean }, path = '/settings/tags') {
  const changes = openPage(path, ({ method, path, body }) => {
    if (path === '/api/access') return { ...state };
    if (path === '/api/access/login') {
      if (!state.hasPassword) return refusal(409, 'conflict', 'There is no password');
      if ((body as { password: string }).password !== 'right words')
        return refusal(422, 'wrong_password', 'That is not the password');
      state.signedIn = true;
      return null;
    }
    if (state.hasPassword && !state.signedIn) return loginNeeded();
    if (path === '/api/access/logout') state.signedIn = false;
    if (path === '/api/access/password' && method === 'PUT') state.hasPassword = true;
    if (path === '/api/tags') return tags;
    return null;
  });
  return { changes, state };
}

it('asks for the password in place of the page, and shows the page afterwards', async () => {
  openLocked({ hasPassword: true, signedIn: false });
  expect(await screen.findByRole('heading', { name: 'Open Fin' })).toBeTruthy();
  expect(screen.queryByRole('navigation')).toBeNull();

  type('Password', 'wrong words');
  press('Sign in');
  expect(await screen.findByText('That is not the password')).toBeTruthy();

  type('Password', 'right words');
  await waitFor(() => press('Sign in'));
  expect(await screen.findByRole('heading', { name: 'Tags' })).toBeTruthy();
  expect(screen.queryByLabelText('Password')).toBeNull();
});

it('opens by itself when the browser was signed in from another tab', async () => {
  const { state } = openLocked({ hasPassword: true, signedIn: false });
  await screen.findByLabelText('Password');
  state.signedIn = true;
  fireEvent(document, new Event('visibilitychange', { bubbles: true }));
  expect(await screen.findByRole('heading', { name: 'Tags' })).toBeTruthy();
});

it('asks only whether someone is signed in while it waits for the password', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const asked: string[] = [];
  openPage('/settings/tags', ({ path }) => {
    asked.push(path);
    return path === '/api/access' ? { hasPassword: true, signedIn: false } : loginNeeded();
  });
  await screen.findByLabelText('Password');
  await act(() => vi.advanceTimersByTimeAsync(100));
  asked.length = 0;
  await act(() => vi.advanceTimersByTimeAsync(pollInterval));
  fireEvent(document, new Event('visibilitychange', { bubbles: true }));
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(asked).toEqual(['/api/access', '/api/access']);
});

it('opens by itself when the password is taken away elsewhere', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { state } = openLocked({ hasPassword: true, signedIn: false });
  await screen.findByLabelText('Password');
  Object.assign(state, { hasPassword: false, signedIn: true });
  await act(() => vi.advanceTimersByTimeAsync(pollInterval));
  // The heading is there before the list is, and has to stay once that comes.
  expect(await screen.findByText('Cottage')).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Tags' })).toBeTruthy();
});

it('shows the page when no password is asked any more as one is sent', async () => {
  const { state } = openLocked({ hasPassword: true, signedIn: false });
  await screen.findByLabelText('Password');
  Object.assign(state, { hasPassword: false, signedIn: true });
  type('Password', 'any words');
  press('Sign in');
  expect(await screen.findByRole('heading', { name: 'Tags' })).toBeTruthy();
});

it('says so when the password was changed as one is sent', async () => {
  const message = 'The password was changed just now. Try again.';
  openPage('/settings/tags', ({ path }) => {
    if (path === '/api/access') return { hasPassword: true, signedIn: false };
    return path === '/api/access/login' ? refusal(409, 'conflict', message) : loginNeeded();
  });
  await screen.findByLabelText('Password');
  type('Password', 'right words');
  press('Sign in');
  expect(await screen.findByText(message)).toBeTruthy();
});

it('counts down after too many wrong ones, and takes one again once that is over', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let sent = 0;
  let isIn = false;
  openPage('/settings/tags', ({ path }) => {
    if (path === '/api/access') return { hasPassword: true, signedIn: isIn };
    if (path !== '/api/access/login') return isIn ? [] : loginNeeded();
    sent += 1;
    isIn = sent > 2;
    if (isIn) return null;
    return sent === 1
      ? refusal(422, 'wrong_password', 'Said by the server', { waitSeconds: 90 })
      : refusal(429, 'too_many_attempts', 'Said by the server', { waitSeconds: 2 });
  });
  const submit = () =>
    fireEvent.submit(screen.getByLabelText('Password').closest('form') as HTMLFormElement);
  await screen.findByLabelText('Password');
  type('Password', 'right words');
  submit();
  const button = await screen.findByRole('button', { name: 'Try again in 2 minutes' });
  expect(button.getAttribute('aria-disabled')).toBe('true');
  expect(screen.getByRole('alert').textContent).toBe(
    'That is not the password. There were too many wrong ones, so you have to wait.',
  );
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(screen.getByRole('button', { name: /^Try again in (30|29) seconds$/ })).toBeTruthy();
  submit();
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(sent).toBe(1);

  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(screen.getByRole('status').textContent).toBe('You can try again now.');
  expect(screen.queryByRole('alert')).toBeNull();
  submit();
  expect(await screen.findByRole('button', { name: /^Try again in [12] seconds?$/ })).toBeTruthy();
  expect(screen.getByRole('alert').textContent).toMatch(/^There were too many wrong ones/);
  await act(() => vi.advanceTimersByTimeAsync(3000));
  submit();
  expect(await screen.findByRole('heading', { name: 'Tags' })).toBeTruthy();
  expect(sent).toBe(3);
});

it('sets a password, and wants it typed twice', async () => {
  const { changes } = openLocked({ hasPassword: false, signedIn: true }, '/settings/password');
  await screen.findByLabelText('New password');
  expect(screen.queryByLabelText('Current password')).toBeNull();
  type('New password', 'right words');
  type('New password again', 'other words');
  press('Set password');
  expect(await screen.findByText('This is not the same password')).toBeTruthy();
  expect(changes).toEqual([]);

  type('New password again', 'right words');
  await waitFor(() => press('Set password'));
  expect(await screen.findByLabelText('Current password')).toBeTruthy();
  expect(changes).toEqual([
    { method: 'PUT', path: '/api/access/password', body: { next: 'right words' } },
  ]);
  expect((screen.getByLabelText('New password') as HTMLInputElement).value).toBe('');
});

it('cannot be typed over while a password is being set, which empties the form', async () => {
  const saved = Promise.withResolvers<void>();
  const state = { hasPassword: false, signedIn: true };
  openPage('/settings/password', async ({ path, method }) => {
    if (path === '/api/access') return { ...state };
    if (method === 'PUT') await saved.promise;
    return null;
  });
  const field = await screen.findByLabelText('New password');
  type('New password', 'right words');
  type('New password again', 'right words');
  press('Set password');
  await waitFor(() => expect(field.closest('fieldset')?.disabled).toBe(true));
  saved.resolve();
  await waitFor(() => expect(field.closest('fieldset')?.disabled).toBe(false));
});

it('keeps what a change says that ends after signing out to itself, then and later', async () => {
  const change = Promise.withResolvers<void>();
  const state = { hasPassword: true, signedIn: true };
  openPage('/settings/password', async ({ method, path }) => {
    if (path === '/api/access') return { ...state };
    if (path === '/api/access/logout') state.signedIn = false;
    if (path === '/api/access/login') state.signedIn = true;
    if (path !== '/api/data/preferences' || method !== 'PATCH') return null;
    await change.promise;
    return refusal(422, 'broken', 'Not today');
  });
  const page = await screen.findByRole('main');
  fireEvent.click(
    screen.getAllByRole('button', { name: /^(Hide|Show) amounts$/ })[0] as HTMLElement,
  );
  fireEvent.click(await within(page).findByRole('button', { name: 'Sign out' }));
  await screen.findByLabelText('Password');
  const wait = () => act(() => new Promise((resolve) => setTimeout(resolve, 100)));
  change.resolve();
  await wait();
  // It was said, as it would be on any page.
  expect(JSON.stringify(toast.getHistory())).toContain('Not today');
  expect(screen.queryByText(/Not today/)).toBeNull();

  type('Password', 'right words');
  press('Sign in');
  expect(await screen.findByRole('heading', { name: 'Password' })).toBeTruthy();
  await wait();
  expect(screen.queryByText(/Not today/)).toBeNull();
});

it('says nothing wrong when the session had ended before signing out, and sends one press', async () => {
  const answer = Promise.withResolvers<void>();
  const changes = openPage('/settings/tags', async ({ path }) => {
    if (path === '/api/access') return { hasPassword: true, signedIn: true };
    if (path !== '/api/access/logout') return [];
    await answer.promise;
    return loginNeeded();
  });
  const button = await screen.findByRole('button', { name: 'Sign out' });
  const said = vi.spyOn(toast, 'error');
  fireEvent.click(button);
  // Before it is drawn that the first one is on its way, and after.
  fireEvent.click(button);
  await waitFor(() => expect(button.getAttribute('aria-disabled')).toBe('true'));
  fireEvent.click(button);
  answer.resolve();
  expect(await screen.findByLabelText('Password')).toBeTruthy();
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(changes.map(({ path }) => path)).toEqual(['/api/access/logout']);
  expect(said).not.toHaveBeenCalled();
});

it('stays busy until the app is there, but does not wait for an answer that never comes', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { preferencesQuery } = await import('@/web/lib/preferences');
  const load = vi.spyOn(preferencesQuery, 'queryFn' as never) as unknown as {
    mockImplementation: (answer: () => Promise<never>) => void;
  };
  openLocked({ hasPassword: true, signedIn: false });
  await screen.findByLabelText('Password');
  load.mockImplementation(() => new Promise(() => {}));
  type('Password', 'right words');
  press('Sign in');
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(screen.getByRole('button', { name: 'Signing in…' })).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(screen.getByText('Loading Open Fin')).toBeTruthy();
  expect(screen.queryByRole('navigation')).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(6000));
  expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
});

it('shows nothing of the app after signing out', async () => {
  openLocked({ hasPassword: true, signedIn: true }, '/settings/password');
  const page = await screen.findByRole('main');
  const signOut = await within(page).findByRole('button', { name: 'Sign out' });
  act(() => void toast('Cottage is deleted', { duration: 20_000 }));
  expect(await screen.findByText('Cottage is deleted')).toBeTruthy();
  fireEvent.click(signOut);
  expect(await screen.findByLabelText('Password')).toBeTruthy();
  await waitFor(() => expect(screen.queryByText('Cottage is deleted')).toBeNull());
  expect(screen.queryByText('Change the password')).toBeNull();
});
