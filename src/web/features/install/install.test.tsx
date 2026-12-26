import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openPage } from '../records/testing';
import { chooseState, isAppleTouch } from './install';

describe('what the page says about installing', () => {
  const nothing = {
    ...{ isStandalone: false, isSecure: true, isInstalled: false, isRefused: false },
    ...{ hasQuestion: false, isApple: false, canAsk: false },
  };
  it.each([
    ['opened', { isStandalone: true, isApple: true, isSecure: false }],
    ['insecure', { isSecure: false, isApple: true, canAsk: true }],
    ['installed', { isInstalled: true, canAsk: true }],
    ['ask', { hasQuestion: true, canAsk: true }],
    ['by-hand', { isApple: true }],
    ['not-yet', { canAsk: true }],
    ['not-now', { canAsk: true, isRefused: true }],
    ['unable', {}],
  ] as const)('is %s', (state, facts) => {
    expect(chooseState({ ...nothing, ...facts })).toBe(state);
  });

  it.each([
    ['an iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)', 5, true],
    ['an iPad, which says it is a Mac', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5, true],
    ['a Mac', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0, false],
    ['an Android phone', 'Mozilla/5.0 (Linux; Android 10; K)', 5, false],
  ])('knows %s', (_, userAgent, maxTouchPoints, isApple) => {
    expect(isAppleTouch({ userAgent, maxTouchPoints })).toBe(isApple);
  });
});

describe('the page', () => {
  beforeEach(() => {
    vi.stubGlobal('isSecureContext', true);
    vi.stubGlobal('onbeforeinstallprompt', null);
  });
  afterEach(() => {
    cleanup();
    Reflect.deleteProperty(navigator, 'standalone');
    vi.unstubAllGlobals();
  });

  const open = async () => {
    openPage('/settings/install', () => null);
    return within(await screen.findByRole('region', { name: 'On this device' })).getByRole(
      'status',
    );
  };
  /** The browser lets the page ask. `answer` is what comes of it. */
  const offer = (answer: 'accepted' | 'dismissed' | 'an error') => {
    const prompt = vi.fn(async () => {
      if (answer === 'an error') throw new Error('Not now');
    });
    const event = new Event('beforeinstallprompt', { cancelable: true });
    Object.assign(event, { prompt, userChoice: Promise.resolve({ outcome: answer }) });
    act(() => void window.dispatchEvent(event));
    return { prompt, event };
  };
  const button = () => screen.queryByRole('button', { name: 'Install Open Fin' });

  it('has a button while the browser lets it ask, and says what came of it', async () => {
    const said = await open();
    expect(said.textContent).toContain('has not offered');
    expect(button()).toBeNull();

    const taken = offer('accepted');
    expect(taken.event.defaultPrevented, 'no bar of the browser').toBe(true);
    expect(taken.prompt).not.toHaveBeenCalled();
    // Two presses in one moment ask once.
    const pressed = button() as HTMLElement;
    pressed.focus();
    fireEvent.click(pressed);
    fireEvent.click(pressed);
    await waitFor(() => expect(button()).toBeNull());
    expect(taken.prompt).toHaveBeenCalledOnce();
    expect(said.textContent).toContain('Open Fin is installed');
    expect(document.activeElement?.textContent).toBe('On this device');
  });

  it.each(['dismissed', 'an error'] as const)(
    'takes the button away after %s, until the browser offers it again',
    async (answer) => {
      const said = await open();
      const { prompt } = offer(answer);
      fireEvent.click(button() as HTMLElement);
      await waitFor(() => expect(button()).toBeNull());
      expect(prompt).toHaveBeenCalledOnce();
      expect(said.textContent).toContain('does not offer to install Open Fin right now');
      offer('accepted');
      expect(button()).toBeTruthy();
    },
  );

  it('has the button at once when the browser offered it before the page was opened', async () => {
    offer('accepted');
    await open();
    expect(button()).toBeTruthy();
  });

  it('says that the app is installed when that was done from the menu of the browser', async () => {
    offer('accepted');
    const said = await open();
    act(() => void window.dispatchEvent(new Event('appinstalled')));
    expect(said.textContent).toContain('Open Fin is installed');
    expect(button()).toBeNull();
  });

  it('offers nothing in the app on an iPhone, which says so in its own way', async () => {
    Object.defineProperty(navigator, 'standalone', { value: true, configurable: true });
    offer('accepted');
    expect((await open()).textContent).toContain('You are using the installed app');
    expect(button()).toBeNull();
  });
});
