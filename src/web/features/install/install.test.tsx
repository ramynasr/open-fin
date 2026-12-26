import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openPage } from '../records/testing';
import { chooseState, isAppleTouch } from './install';

describe('what the page says about installing', () => {
  const nothing = {
    ...{ isStandalone: false, isSecure: true, isInstalled: false },
    ...{ hasQuestion: false, isApple: false, canAsk: false },
  };
  it.each([
    ['opened', { isStandalone: true, isApple: true, isSecure: false }],
    ['insecure', { isSecure: false, isApple: true, canAsk: true }],
    ['installed', { isInstalled: true, canAsk: true }],
    ['ask', { hasQuestion: true, canAsk: true }],
    ['by-hand', { isApple: true }],
    ['not-yet', { canAsk: true }],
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
    vi.unstubAllGlobals();
  });

  const offer = (outcome: 'accepted' | 'dismissed') => {
    const prompt = vi.fn(async () => {});
    const event = new Event('beforeinstallprompt', { cancelable: true });
    Object.assign(event, { prompt, userChoice: Promise.resolve({ outcome }) });
    act(() => void window.dispatchEvent(event));
    return { prompt, event };
  };
  const button = () => screen.queryByRole('button', { name: 'Install Open Fin' });

  it('has a button while the browser lets it ask, and says what came of it', async () => {
    openPage('/settings/install', () => null);
    const section = await screen.findByRole('region', { name: 'On this device' });
    expect(within(section).getByRole('status').textContent).toContain('has not offered');
    expect(button()).toBeNull();

    const refused = offer('dismissed');
    expect(refused.event.defaultPrevented, 'no bar of the browser').toBe(true);
    expect(refused.prompt).not.toHaveBeenCalled();
    fireEvent.click(button() as HTMLElement);
    await waitFor(() => expect(button()).toBeNull());
    expect(refused.prompt).toHaveBeenCalledOnce();
    expect(within(section).getByRole('status').textContent).toContain('has not offered');

    const taken = offer('accepted');
    // Two presses in one moment ask once.
    const pressed = button() as HTMLElement;
    pressed.focus();
    fireEvent.click(pressed);
    fireEvent.click(pressed);
    await waitFor(() => expect(button()).toBeNull());
    expect(taken.prompt).toHaveBeenCalledOnce();
    expect(within(section).getByRole('status').textContent).toContain('Open Fin is installed');
    expect(document.activeElement?.textContent).toBe('On this device');
  });
});
