import { createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OverviewLayoutUpdate, PlacedCard } from '@/shared/overview';
import { App } from '@/web/app';
import { refusal, type SentRequest, stubServer } from '@/web/features/accounts/testing';
import { createAppRouter } from '@/web/router';

/** Cards of its own, so that no card that comes or goes changes what is said here. */
const { titles, broken } = vi.hoisted(() => ({
  titles: ['Apples', 'Pears', 'Plums', 'Figs'],
  broken: { title: '' },
}));
vi.mock('./registry', () => ({
  overviewCards: titles.map((title) => ({
    ...{ id: title.toLowerCase(), title, detail: '/accounts' },
    Card: () => {
      if (broken.title === title) throw new Error(`No ${title}`);
      return <section aria-label={title}>Ripe {title}</section>;
    },
  })),
}));

const on = (...ids: string[]): PlacedCard[] => ids.map((id) => ({ id, visible: true }));
const off = (...ids: string[]): PlacedCard[] => ids.map((id) => ({ id, visible: false }));

/** Keeps the layout as the server does. `answer` comes before it when it gives something. */
function serve(
  stored: PlacedCard[] = [],
  answer?: (request: SentRequest) => Promise<Response | undefined> | Response | undefined,
) {
  const layout = { version: 'v0', cards: stored };
  const change = (cards: PlacedCard[]) => {
    layout.cards = cards;
    layout.version = `v${Number(layout.version.slice(1)) + 1}`;
  };
  const sent = stubServer(async (request) => {
    const own = await answer?.(request);
    if (own) return own;
    if (request.method === 'GET') return { ...layout };
    const { version, cards } = request.body as OverviewLayoutUpdate;
    if (version !== layout.version) {
      const message = 'The cards were changed in another tab';
      const error = { code: 'layout_changed', message, details: { ...layout } };
      return Response.json({ error }, { status: 409 });
    }
    change(cards);
    return { ...layout };
  });
  const saves = () => sent.filter(({ method }) => method === 'PUT');
  return { sent, saves, layout, change };
}
const cardsOf = (request?: SentRequest) =>
  (request?.body as OverviewLayoutUpdate | undefined)?.cards;

/** Holds each save back until it is let through, or refused with the message it is given. */
function heldSaves() {
  const waiting: ((answer?: Response) => void)[] = [];
  return {
    waiting,
    answer: ({ method }: SentRequest) =>
      method === 'PUT'
        ? new Promise<Response | undefined>((resolve) => waiting.push(resolve))
        : undefined,
    async next(message?: string) {
      await waitFor(() => expect(waiting.length).toBeGreaterThan(0));
      await act(async () =>
        waiting.shift()?.(message ? refusal(422, 'unexpected', message) : undefined),
      );
    },
  };
}

function open() {
  const router = createAppRouter(createMemoryHistory({ initialEntries: ['/'] }));
  render(<App router={router} />);
  return router;
}
const shownCards = () =>
  screen
    .queryAllByRole('region', { hidden: true })
    .flatMap((region) => region.getAttribute('aria-label') ?? [])
    .filter((name) => titles.includes(name));
const arrange = () => screen.findByRole('button', { name: 'Arrange cards' });
const openPanel = async () => {
  fireEvent.click(await arrange());
  return screen.findByRole('dialog', { name: 'Arrange cards' });
};
const flip = (panel: HTMLElement, title: string) =>
  fireEvent.click(within(panel).getByRole('switch', { name: `Show ${title}` }));
const press = (panel: HTMLElement, title: string, key: string) =>
  fireEvent.keyDown(within(panel).getByRole('button', { name: `Move ${title}` }), { key });
/** What the panel says to a screen reader. */
const said = (panel: HTMLElement) => within(panel).getByRole('status').textContent;

/** Drags one card to the place of another with the mouse, and does not let go. */
function drag(panel: HTMLElement, title: string, to: string) {
  const handle = within(panel).getByRole('button', { name: `Move ${title}` });
  fireEvent.pointerDown(handle, { button: 0, isPrimary: true });
  const row = panel.querySelector(`[data-row="${to.toLowerCase()}"]`);
  document.elementFromPoint = () => row;
  fireEvent.pointerMove(window, { clientX: 5, clientY: 5 });
}

beforeEach(() => {
  localStorage.clear();
  broken.title = '';
});
afterEach(() => {
  toast.dismiss();
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('does not go down when one of the cards breaks', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  broken.title = 'Pears';
  serve();
  open();
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('Pears could not be shown');
  expect(screen.getByRole('link', { name: 'Pears' }).getAttribute('href')).toBe('/accounts');
  expect(shownCards()).toEqual(titles);
  broken.title = '';
  fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Ripe Pears')).toBeTruthy();
});

describe('the order', () => {
  it('is the default one until the owner changes it', async () => {
    serve();
    open();
    await arrange();
    expect(shownCards()).toEqual(titles);
  });

  it('is the stored one, whatever cards came or went since', async () => {
    serve([...on('figs', 'gone'), ...off('pears'), ...on('apples')]);
    open();
    await arrange();
    // Plums follow the pears by default, which are hidden here.
    expect(shownCards()).toEqual(['Figs', 'Plums', 'Apples']);
  });

  it('is the default one when it cannot be read, which the page says', async () => {
    let isDown = true;
    serve(on('figs', 'apples', 'pears', 'plums'), ({ method }) =>
      isDown && method === 'GET' ? refusal(400, 'validation', 'No') : undefined,
    );
    open();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/could not be read/);
    expect(shownCards()).toEqual(titles);
    expect(screen.queryByRole('button', { name: 'Arrange cards' }), 'of what?').toBeNull();
    isDown = false;
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(shownCards(), 'the cards stay while it is asked again').toEqual(titles);
    await waitFor(() => expect(shownCards()[0]).toBe('Figs'));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(await arrange()).toBeTruthy();
  });

  it('is the default one while it takes long, until it is there', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    let answer = (_?: Response) => {};
    serve(
      on('figs', 'apples', 'pears', 'plums'),
      () => new Promise<Response | undefined>((resolve) => (answer = resolve)),
    );
    open();
    await screen.findByText('Loading your overview');
    expect(shownCards()).toEqual([]);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(shownCards()).toEqual(titles);
    expect(screen.getByRole('alert').textContent).toMatch(/longer than usual/);
    await act(async () => answer());
    await waitFor(() => expect(shownCards()[0]).toBe('Figs'));
  });
});

describe('arranging', () => {
  it('hides a card, saves that, and shows it again in its place', async () => {
    const { saves } = serve();
    open();
    const panel = await openPanel();
    flip(panel, 'Pears');
    await waitFor(() => expect(shownCards()).toEqual(['Apples', 'Plums', 'Figs']));
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(cardsOf(saves()[0])).toEqual([...on('apples'), ...off('pears'), ...on('plums', 'figs')]);
    flip(panel, 'Pears');
    await waitFor(() => expect(shownCards()).toEqual(titles));
  });

  it('moves a card with the arrow keys, says where it is, and saves the order', async () => {
    const { saves } = serve();
    open();
    const panel = await openPanel();
    within(panel).getByRole('button', { name: 'Move Pears' }).focus();
    press(panel, 'Pears', 'ArrowUp');
    expect(shownCards().slice(0, 2)).toEqual(['Pears', 'Apples']);
    expect(said(panel)).toBe(`Pears is now 1 of ${titles.length}`);
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Move Pears');
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(cardsOf(saves()[0])).toEqual(on('pears', 'apples', 'plums', 'figs'));
  });

  it('puts everything back', async () => {
    const { saves } = serve(off('figs'));
    open();
    const panel = await openPanel();
    fireEvent.click(within(panel).getByRole('button', { name: 'Put everything back' }));
    await waitFor(() => expect(shownCards()).toEqual(titles));
    await waitFor(() => expect(saves().map(cardsOf)).toEqual([[]]));
  });

  it('says so when every card is hidden, with a way back', async () => {
    serve(off(...titles.map((title) => title.toLowerCase())));
    open();
    expect(await screen.findByText('Every card is hidden')).toBeTruthy();
    expect(await openPanel()).toBeTruthy();
  });
});

describe('saving', () => {
  it('is said to be done only once the server has answered', async () => {
    const held = heldSaves();
    serve([], held.answer);
    open();
    const panel = await openPanel();
    flip(panel, 'Pears');
    expect(await within(panel).findByText('Saving…')).toBeTruthy();
    expect(within(panel).queryByText(/saved/i)).toBeNull();
    await held.next();
    expect(await within(panel).findByText('Saved')).toBeTruthy();
    expect(within(panel).queryByText('Saving…')).toBeNull();
  });

  it('goes one after another, each on top of the one before', async () => {
    const held = heldSaves();
    const { saves, layout } = serve([], held.answer);
    open();
    const panel = await openPanel();
    flip(panel, 'Pears');
    flip(panel, 'Figs');
    await waitFor(() => expect(saves()).toHaveLength(1));
    await held.next();
    // The answer to the first does not clear the second.
    expect(shownCards()).toEqual(['Apples', 'Plums']);
    await waitFor(() => expect(saves()).toHaveLength(2));
    await held.next();
    await within(panel).findByText('Saved');
    expect(saves().map(({ body }) => (body as OverviewLayoutUpdate).version)).toEqual(['v0', 'v1']);
    expect(layout.cards.filter(({ visible }) => !visible)).toEqual(off('pears', 'figs'));
    expect(shownCards()).toEqual(['Apples', 'Plums']);
  });

  it('goes back to what is stored when it fails, and takes back what it said', async () => {
    serve([], ({ method }) =>
      method === 'PUT' ? refusal(422, 'unexpected', 'The disk is full') : undefined,
    );
    open();
    const panel = await openPanel();
    press(panel, 'Pears', 'ArrowUp');
    expect(said(panel)).toMatch(/Pears is now 1/);
    expect(await screen.findByText('The disk is full')).toBeTruthy();
    await waitFor(() => expect(shownCards()).toEqual(titles));
    expect(said(panel)).toBe('Your last change was not saved');
  });

  it('takes the message away once a later change has stored both', async () => {
    const held = heldSaves();
    const { layout } = serve([], held.answer);
    open();
    const panel = await openPanel();
    flip(panel, 'Pears');
    flip(panel, 'Figs');
    await held.next('The disk is full');
    expect(await screen.findByText('The disk is full')).toBeTruthy();
    expect(shownCards(), 'both are still on their way').toEqual(['Apples', 'Plums']);
    await held.next();
    await within(panel).findByText('Saved');
    // By itself it would go after four seconds.
    await waitFor(() => expect(screen.queryByText('The disk is full')).toBeNull(), {
      timeout: 2000,
    });
    expect(layout.cards.filter(({ visible }) => !visible)).toEqual(off('pears', 'figs'));
  });

  it('does not overwrite what another tab did: it shows that, and says so', async () => {
    const { change, layout, saves } = serve();
    open();
    const panel = await openPanel();
    change([...off('apples'), ...on('figs')]);
    flip(panel, 'Pears');
    expect(await screen.findByText('The cards were changed in another tab')).toBeTruthy();
    await waitFor(() => expect(shownCards()).toEqual(['Pears', 'Plums', 'Figs']));
    expect(said(panel)).toBe('Your last change was not saved');
    expect(layout.cards).toEqual([...off('apples'), ...on('figs')]);
    // The next one is made to what is there now.
    flip(panel, 'Pears');
    await within(panel).findByText('Saved');
    expect(saves()).toHaveLength(2);
    expect(shownCards()).toEqual(['Plums', 'Figs']);
  });

  it('gives up the changes that were made on top of one that another tab overtook', async () => {
    const held = heldSaves();
    const { change, layout, saves } = serve([], held.answer);
    open();
    const panel = await openPanel();
    flip(panel, 'Pears');
    flip(panel, 'Figs');
    change(off('apples'));
    await held.next();
    await waitFor(() => expect(shownCards()).toEqual(['Pears', 'Plums', 'Figs']));
    await waitFor(() => expect(said(panel)).toBe('Your last change was not saved'));
    expect(saves()).toHaveLength(1);
    expect(layout.cards).toEqual(off('apples'));
  });

  it('goes on after the page was left, and the page that opens again knows of it', async () => {
    const held = heldSaves();
    const { saves, layout } = serve([], held.answer);
    const router = open();
    flip(await openPanel(), 'Pears');
    await waitFor(() => expect(saves()).toHaveLength(1));
    await act(() => router.navigate({ to: '/dev/components' as never }));
    await waitFor(() => expect(shownCards()).toEqual([]));
    await act(() => router.navigate({ to: '/' }));
    await waitFor(() => expect(shownCards()).toEqual(['Apples', 'Plums', 'Figs']));
    const panel = await openPanel();
    flip(panel, 'Figs');
    await held.next();
    await held.next();
    await within(panel).findByText('Saved');
    expect(layout.cards.filter(({ visible }) => !visible)).toEqual(off('pears', 'figs'));
    expect(screen.queryByText('The cards were changed in another tab')).toBeNull();
  });
});

describe('a drag', () => {
  it('saves the order when it is dropped', async () => {
    const { layout } = serve();
    open();
    const panel = await openPanel();
    drag(panel, 'Figs', 'Apples');
    expect(shownCards()[0]).toBe('Figs');
    fireEvent.pointerUp(window);
    await waitFor(() => expect(layout.cards).toEqual(on('figs', 'apples', 'pears', 'plums')));
  });

  it('that is cancelled puts back what was there, and sends nothing', async () => {
    const { saves } = serve();
    open();
    const panel = await openPanel();
    drag(panel, 'Figs', 'Apples');
    fireEvent.pointerCancel(window);
    await waitFor(() => expect(shownCards()).toEqual(titles));
    expect(said(panel)).toBe('Figs is back in its place');
    expect(saves()).toEqual([]);
  });

  it('that is cancelled during a save keeps the change being saved', async () => {
    const held = heldSaves();
    const { saves, layout } = serve([], held.answer);
    open();
    const panel = await openPanel();
    flip(panel, 'Pears');
    await waitFor(() => expect(saves()).toHaveLength(1));
    drag(panel, 'Figs', 'Apples');
    fireEvent.pointerCancel(window);
    await waitFor(() => expect(shownCards()).toEqual(['Apples', 'Plums', 'Figs']));
    await held.next();
    await within(panel).findByText('Saved');
    expect(shownCards()).toEqual(['Apples', 'Plums', 'Figs']);
    expect(layout.cards.map(({ id }) => id)).toEqual(['apples', 'pears', 'plums', 'figs']);
    expect(saves()).toHaveLength(1);
  });

  it('is not moved by the answer to an earlier save', async () => {
    const held = heldSaves();
    const { layout } = serve([], held.answer);
    open();
    const panel = await openPanel();
    flip(panel, 'Pears');
    drag(panel, 'Figs', 'Apples');
    await held.next();
    expect(shownCards()).toEqual(['Figs', 'Apples', 'Plums']);
    fireEvent.pointerUp(window);
    await held.next();
    await waitFor(() => expect(layout.cards[0]?.id).toBe('figs'));
    expect(shownCards()).toEqual(['Figs', 'Apples', 'Plums']);
  });
});
