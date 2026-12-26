import { createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

  it('skips to the content without a page of its own for Back', async () => {
    open('/reports');
    const before = window.history.length;
    const link = await screen.findByRole('link', { name: 'Skip to content' });
    // False when the browser is not to follow the link itself.
    expect(fireEvent.click(link)).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole('main'));
    expect(window.history.length).toBe(before);
    expect(window.location.hash).toBe('');
  });

  it('puts the focus on another page and announces it, but not the first one', async () => {
    open('/reports');
    const main = await screen.findByRole('main');
    await screen.findByRole('heading', { level: 1, name: 'Reports' });
    const announced = main.nextElementSibling;
    expect(announced?.getAttribute('aria-live')).toBe('polite');
    expect(announced?.textContent).toBe('');
    expect(document.activeElement).toBe(document.body);

    const link = screen.getByRole('link', { name: 'Goals' });
    link.focus();
    fireEvent.click(link);
    await screen.findByRole('heading', { level: 1, name: 'Goals' });
    await waitFor(() => expect(document.activeElement === main).toBe(true));
    expect(announced?.textContent).toBe('Goals');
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

  it('starts as icons on a tablet, whatever was chosen on a wide screen, and can be expanded', async () => {
    const { matchMedia } = window;
    const listeners = new Set<() => void>();
    let isTablet = true;
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(width < 64rem)' ? isTablet : matchMedia.call(window, query).matches,
      addEventListener: (_: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
    }));
    const turnTo = (tablet: boolean) =>
      act(() => {
        isTablet = tablet;
        for (const listener of listeners) listener();
      });
    localStorage.setItem('openfin.sidebar-collapsed', 'false');
    const view = open('/');
    fireEvent.click(await screen.findByRole('button', { name: 'Expand sidebar' }));
    view.unmount();
    open('/');
    fireEvent.click(await screen.findByRole('button', { name: 'Collapse sidebar' }));

    // Each width keeps its own choice.
    turnTo(false);
    expect(screen.getByRole('button', { name: 'Collapse sidebar' })).toBeTruthy();
    turnTo(true);
    expect(screen.getByRole('button', { name: 'Expand sidebar' })).toBeTruthy();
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

  it('goes back to the theme of the device from the same button', async () => {
    open('/');
    const click = async (name: string) =>
      fireEvent.click((await screen.findAllByRole('button', { name }))[0] as HTMLElement);
    await click('Use dark theme');
    await click('Use light theme');
    await click('Use the same theme as this device');
    expect(localStorage.getItem('openfin.theme')).toBe('system');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect((await screen.findAllByRole('button', { name: 'Use dark theme' })).length).toBe(2);
  });

  it('offers to sign out only while there is a password', async () => {
    const openWith = (hasPassword: boolean) => {
      vi.stubGlobal('fetch', async (input: string) =>
        new URL(input, 'http://localhost').pathname === '/api/access'
          ? Response.json({ hasPassword, signedIn: true })
          : new Promise(() => {}),
      );
      open('/plan');
    };
    openWith(true);
    expect(await screen.findByRole('button', { name: 'Sign out' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    const menu = await screen.findByRole('dialog', { name: 'Menu' });
    expect(within(menu).getByRole('button', { name: 'Sign out' })).toBeTruthy();
    cleanup();
    openWith(false);
    expect(await screen.findByRole('navigation', { name: 'Main' })).toBeTruthy();
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
  });

  it('leads from the menu of a phone to installing the app, but not in the installed app', async () => {
    open('/plan');
    fireEvent.click(await screen.findByRole('button', { name: 'Open menu' }));
    const link = within(await screen.findByRole('dialog', { name: 'Menu' })).getByRole('link', {
      name: 'Install Open Fin',
    });
    expect(link.getAttribute('href')).toBe('/settings/install');
    cleanup();

    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(display-mode: standalone)',
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    open('/plan');
    fireEvent.click(await screen.findByRole('button', { name: 'Open menu' }));
    const menu = await screen.findByRole('dialog', { name: 'Menu' });
    expect(within(menu).queryByRole('link', { name: 'Install Open Fin' })).toBeNull();
  });

  describe('the bell', () => {
    /** Opens a page while the server answers the count with this. Gives the paths it was asked for. */
    function openWith(answer: () => Response) {
      const asked: string[] = [];
      vi.stubGlobal('fetch', async (input: string) => {
        const { pathname } = new URL(input, 'http://localhost');
        asked.push(pathname);
        return pathname === '/api/notifications/unread' ? answer() : new Promise(() => {});
      });
      open('/plan');
      return () => asked.filter((path) => path.startsWith('/api/notifications'));
    }
    const bells = (name: string) => screen.findAllByRole('link', { name });

    it('says how many notices are unread, with one small request for both places', async () => {
      const asked = openWith(() => Response.json({ count: 3 }));
      const found = await bells('Notifications, 3 unread');
      expect(found.map((bell) => bell.textContent)).toEqual(['3', '3']);
      expect(found[0]?.getAttribute('href')).toBe('/notifications');
      expect(asked()).toEqual(['/api/notifications/unread']);
    });

    it('shows no number without unread notices, and a short one for very many', async () => {
      openWith(() => Response.json({ count: 0 }));
      expect((await bells('Notifications'))[0]?.textContent).toBe('');
      cleanup();
      openWith(() => Response.json({ count: 250 }));
      expect((await bells('Notifications, 250 unread'))[0]?.textContent).toBe('99+');
    });

    it('says so when the number could not load', async () => {
      const error = { code: 'invalid', message: 'No' };
      openWith(() => Response.json({ error }, { status: 400 }));
      const [bell] = await bells('Notifications, the number of unread ones could not load');
      expect(bell?.textContent).toBe('?');
    });
  });

  it('offers a way back from an unknown address', async () => {
    open('/no-such-page');
    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Go to Overview' })).toBeTruthy();
  });
});
