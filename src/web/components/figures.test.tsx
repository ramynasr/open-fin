import {
  type QueryClient,
  QueryClientProvider,
  useInfiniteQuery,
  useQuery,
} from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { type ReactNode, useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiError, createQueryClient } from '@/web/lib/api';
import { FailedRefresh, Figures, RefreshNotices } from './figures';

afterEach(cleanup);

const oldText = 'These figures could not be refreshed, so they may be out of date.';
// The server refused it, so it is not asked again by itself.
const refused = () => new ApiError(400, 'validation', 'No such month');
const tryAgain = () => screen.queryByRole<HTMLButtonElement>('button', { name: 'Try again' });

let client: QueryClient;
/** On a page, which takes the focus when the notice goes. */
function open(children: ReactNode) {
  client = createQueryClient();
  return render(
    <main tabIndex={-1}>
      <RefreshNotices>{children}</RefreshNotices>
    </main>,
    { wrapper: (props) => <QueryClientProvider client={client} {...props} /> },
  );
}

/** Answers with what `answer` gives, by the name of what is asked for. */
function Page({ answer }: { answer: (month: string) => Promise<string> }) {
  const [month, setMonth] = useState('May');
  const query = useQuery({
    queryKey: ['figures', month],
    queryFn: () => answer(month),
    placeholderData: (previous: string | undefined) => previous,
  });
  return (
    <>
      <button type="button" onClick={() => setMonth('June')}>
        June
      </button>
      <Figures
        of={query}
        data={query.data}
        title="The figures could not load"
        label="Loading the figures"
      >
        {(text, isStale) => (
          <button type="button">{`${text}${isStale ? ', of before' : ''}`}</button>
        )}
      </Figures>
    </>
  );
}

function Card({ name, answer }: { name: string; answer: () => Promise<string> }) {
  const query = useQuery({ queryKey: [name], queryFn: answer });
  return (
    <>
      <FailedRefresh of={[query]} />
      {query.data}
    </>
  );
}

function List({ answer }: { answer: () => Promise<string> }) {
  const list = useInfiniteQuery({
    queryKey: ['list'],
    queryFn: answer,
    initialPageParam: 0,
    getNextPageParam: () => 1,
  });
  return (
    <>
      <FailedRefresh of={[list]} />
      <button type="button" onClick={() => void list.fetchNextPage()}>
        More
      </button>
      <p>{list.data?.pages.join(', ')}</p>
      {list.isFetchingNextPage && <p>More rows are on their way</p>}
      {list.isFetchNextPageError && <p>No more rows</p>}
    </>
  );
}

it('says that the first answer is on its way', () => {
  open(<Page answer={() => new Promise(() => {})} />);
  expect(screen.getByRole('status').textContent).toBe('Loading the figures');
  expect(tryAgain()).toBeNull();
});

it('says why there is no first answer, and asks again', async () => {
  const answer = vi.fn(async () => '12.50').mockRejectedValueOnce(refused());
  open(<Page answer={answer} />);
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('The figures could not load');
  expect(alert.textContent).toContain('No such month');
  expect(screen.queryByText(oldText), 'there are none to be out of date').toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('12.50')).toBeTruthy();
});

it('keeps the figures of the filter before in sight, out of use, until the next are here', async () => {
  let arrive: (text: string) => void = () => {};
  const next = new Promise<string>((resolve) => {
    arrive = resolve;
  });
  open(<Page answer={(month) => (month === 'May' ? Promise.resolve('12.50') : next)} />);
  const before = await screen.findByText('12.50');
  expect(before.closest('[inert]')).toBeNull();
  fireEvent.click(screen.getByText('June'));
  const stale = await screen.findByText('12.50, of before');
  expect(stale.closest('[inert]')?.getAttribute('aria-busy')).toBe('true');
  expect(screen.getByText('June').closest('[inert]'), 'the filter stays in use').toBeNull();
  arrive('30.00');
  expect((await screen.findByText('30.00')).closest('[inert]')).toBeNull();
});

it('keeps figures that could not be refreshed, says so until a refresh succeeds', async () => {
  const answer = vi.fn(async () => '12.50');
  open(<Page answer={answer} />);
  await screen.findByText('12.50');
  // It has to be there before, or a screen reader does not notice what comes into it.
  const live = document.querySelector('[aria-live=polite]');
  expect(live?.textContent).toBe('');
  screen.getByText('June').focus();

  answer.mockRejectedValueOnce(refused());
  await client.invalidateQueries();
  expect((await screen.findByText(oldText)) === live, 'told politely').toBe(true);
  expect(document.activeElement, 'the focus stays').toBe(screen.getByText('June'));
  expect(screen.getByText('12.50').closest('[inert]'), 'they can still be used').toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();

  // Failing again changes nothing in what is told, so it is not told again.
  const told = vi.fn();
  const observer = new MutationObserver(told);
  observer.observe(live as Element, { childList: true, characterData: true, subtree: true });
  let refuse: (error: Error) => void = () => {};
  answer.mockReturnValueOnce(
    new Promise((_, reject) => {
      refuse = reject;
    }),
  );
  const button = tryAgain() as HTMLButtonElement;
  button.focus();
  fireEvent.click(button);
  await waitFor(() => expect(button.textContent).toBe('Trying again…'));
  expect(document.activeElement).toBe(button);
  fireEvent.click(button);
  refuse(refused());
  await waitFor(() => expect(button.textContent).toBe('Try again'));
  expect(answer, 'the second press asked for nothing').toHaveBeenCalledTimes(3);
  expect(document.activeElement).toBe(button);
  expect(told).not.toHaveBeenCalled();
  observer.disconnect();

  answer.mockResolvedValueOnce('30.00');
  fireEvent.click(button);
  expect(await screen.findByText('30.00')).toBeTruthy();
  await waitFor(() => expect(screen.queryByText(oldText)).toBeNull());
  expect(tryAgain()).toBeNull();
  await waitFor(() =>
    expect(document.activeElement, 'the button that had it is gone').toBe(screen.getByRole('main')),
  );
});

it('says it once for all that failed, and asks once for each', async () => {
  const answers = {
    a: vi.fn(async () => 'a'),
    b: vi.fn(async () => 'b'),
    c: vi.fn(async () => 'c'),
  };
  open(
    <>
      <Card name="a" answer={answers.a} />
      <Card name="a" answer={answers.a} />
      <Card name="b" answer={answers.b} />
      <Card name="c" answer={answers.c} />
    </>,
  );
  await waitFor(() => expect(screen.getByRole('main').textContent).toContain('aabc'));
  answers.a.mockRejectedValueOnce(refused());
  answers.b.mockRejectedValueOnce(refused()).mockRejectedValueOnce(refused());
  await client.invalidateQueries();
  expect(await screen.findAllByText(oldText)).toHaveLength(1);
  fireEvent.click(tryAgain() as HTMLButtonElement);
  await waitFor(() => expect(answers.b).toHaveBeenCalledTimes(3));
  expect(answers.a, 'two cards share it').toHaveBeenCalledTimes(3);
  expect(answers.c, 'it had not failed').toHaveBeenCalledTimes(2);
  // One of them failed once more.
  await waitFor(() => expect(tryAgain()).toBeTruthy());
  fireEvent.click(tryAgain() as HTMLButtonElement);
  await waitFor(() => expect(screen.queryByText(oldText)).toBeNull());
  expect(answers.a).toHaveBeenCalledTimes(3);
});

it('goes with what it was about', async () => {
  const answer = vi.fn(async () => '12.50');
  const { rerender } = open(<Page answer={answer} />);
  await screen.findByText('12.50');
  answer.mockRejectedValueOnce(refused());
  await client.invalidateQueries();
  await screen.findByText(oldText);
  rerender(
    <main tabIndex={-1}>
      <RefreshNotices>Something else</RefreshNotices>
    </main>,
  );
  expect(screen.queryByText(oldText)).toBeNull();
});

it('leaves a next page that could not load to the list', async () => {
  const answer = vi.fn(async () => 'rows');
  open(<List answer={answer} />);
  await waitFor(() => expect(answer).toHaveBeenCalledTimes(1));
  answer.mockRejectedValueOnce(refused());
  fireEvent.click(screen.getByText('More'));
  await screen.findByText('No more rows');
  expect(screen.queryByText(oldText)).toBeNull();
  // That one failed is still known while all of them are asked for again.
  let arrive: (text: string) => void = () => {};
  answer.mockReturnValueOnce(
    new Promise((resolve) => {
      arrive = resolve;
    }),
  );
  const refreshed = client.invalidateQueries();
  await waitFor(() => expect(answer).toHaveBeenCalledTimes(3));
  expect(screen.queryByText(oldText)).toBeNull();
  arrive('new rows');
  await refreshed;
  await screen.findByText('new rows');
  expect(screen.queryByText(oldText)).toBeNull();
});

it.each([
  { more: 'loads', next: () => Promise.resolve('more'), seen: 'old, more' },
  { more: 'fails', next: () => Promise.reject(refused()), seen: 'No more rows' },
  {
    more: 'is still loading',
    next: () => new Promise<string>(() => {}),
    seen: 'More rows are on their way',
  },
])('keeps saying that a list is old when a next page $more', async ({ next, seen }) => {
  const answer = vi.fn(async () => 'old');
  open(<List answer={answer} />);
  await screen.findByText('old');
  answer.mockRejectedValueOnce(refused());
  await client.invalidateQueries();
  await screen.findByText(oldText);
  answer.mockImplementationOnce(next);
  fireEvent.click(screen.getByText('More'));
  await screen.findByText(seen);
  expect(screen.getByText(oldText)).toBeTruthy();
  const button = tryAgain() as HTMLButtonElement;
  expect(button.disabled || button.ariaDisabled === 'true', 'it can be pressed').toBe(false);

  answer.mockResolvedValue('new');
  fireEvent.click(button);
  await waitFor(() => expect(screen.queryByText(oldText)).toBeNull());
  await waitFor(() => expect(screen.queryByText(/old/)).toBeNull());
  expect(screen.getByText(/^new(, new)?$/), 'all of the rows are new').toBeTruthy();
});

it('still says so after an edit that shows at once', async () => {
  const answer = vi.fn(async () => '12.50');
  open(<Page answer={answer} />);
  await screen.findByText('12.50');
  answer.mockRejectedValueOnce(refused());
  await client.invalidateQueries();
  await screen.findByText(oldText);
  client.setQueryData(['figures', 'May'], '15.00');
  await screen.findByText('15.00');
  expect(screen.getByText(oldText)).toBeTruthy();
});
