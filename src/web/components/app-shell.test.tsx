import { createMemoryHistory } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/web/app';
import { mainNav } from '@/web/lib/nav';
import { createAppRouter } from '@/web/router';

function open(path: string) {
  return render(<App router={createAppRouter(createMemoryHistory({ initialEntries: [path] }))} />);
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.className = '';
  // The pages ask for their records, and there is no server here to answer.
  vi.stubGlobal('fetch', () => new Promise(() => {}));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('app shell', () => {
  it('links to every section and marks the current one', async () => {
    open('/reports');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    for (const { label, to } of mainNav) {
      expect(within(nav).getByRole('link', { name: label }).getAttribute('href')).toBe(to);
    }
    const current = within(nav)
      .getAllByRole('link')
      .filter((link) => link.getAttribute('aria-current') === 'page');
    expect(current.map((link) => link.textContent)).toEqual(['Reports']);
  });

  it('opens the first settings page from /settings', async () => {
    open('/settings');
    expect(await screen.findByRole('heading', { level: 1, name: 'Categories' })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Settings' })).toBeTruthy();
  });

  it('keeps section names available when the sidebar is collapsed, and remembers it', async () => {
    const view = open('/');
    fireEvent.click(await screen.findByRole('button', { name: 'Collapse sidebar' }));
    expect(screen.getByRole('link', { name: 'Reports' })).toBeTruthy();
    view.unmount();
    open('/');
    expect(await screen.findByRole('button', { name: 'Expand sidebar' })).toBeTruthy();
  });

  it('switches theme and stores the choice', async () => {
    open('/');
    // The sidebar and the top bar each carry the button; CSS shows one of them at a time.
    const click = async (name: string) =>
      fireEvent.click((await screen.findAllByRole('button', { name }))[0] as HTMLElement);

    await click('Use dark theme');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(localStorage.getItem('openfin.theme')).toBe('dark');

    await click('Use light theme');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(localStorage.getItem('openfin.theme')).toBe('light');
  });

  it('offers a way back from an unknown address', async () => {
    open('/no-such-page');
    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Go to Overview' })).toBeTruthy();
  });
});
