import { createMemoryHistory } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/web/app';
import { refusal, stubServer } from '@/web/features/accounts/testing';
import { createAppRouter } from '@/web/router';
import { overviewCards } from './registry';
import { openCard } from './testing';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('has a card once, with an id the server takes', () => {
  const ids = overviewCards.map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
  for (const id of ids) expect(id).toMatch(/^[a-z][a-z0-9-]{0,39}$/);
});

// What every card has to do. Its figures, and what it says without any, are for its own test.
describe.each(overviewCards)('$id', ({ id, title, detail }) => {
  it('has its title while it loads, which leads to its page, and makes one request', async () => {
    const sent = stubServer(() => new Promise<never>(() => {}));
    const card = await openCard(id);
    expect(within(card).getByRole('status').textContent).toBe(`Loading ${title}`);
    const heading = within(card).getByRole('heading', { level: 2, name: title });
    const href = within(heading).getByRole('link').getAttribute('href');
    expect(href?.split('?')[0]).toBe(detail);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(card.className, 'keeps about its height').toMatch(/min-h-/);
  });

  it('says when it fails, with a way to try again', async () => {
    stubServer(() => refusal(400, 'validation', 'No'));
    const alert = await within(await openCard(id)).findByRole('alert');
    expect(alert.textContent).toContain(`${title} could not load`);
    expect(within(alert).getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});

it('asks for nothing twice, because cards share what they both need', async () => {
  const sent = stubServer(({ path }) =>
    path === '/api/overview/layout'
      ? { version: 'v0', cards: [] }
      : refusal(400, 'validation', 'No'),
  );
  render(<App router={createAppRouter(createMemoryHistory({ initialEntries: ['/'] }))} />);
  await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(overviewCards.length));
  const paths = sent.map(({ path }) => path);
  expect(new Set(paths).size, paths.join('\n')).toBe(paths.length);
});
