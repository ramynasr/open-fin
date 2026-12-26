import type { Locator, Page } from '@playwright/test';
import { expect } from './test';

const hasFocus = (target: Locator) =>
  target.evaluate((element) => element === document.activeElement);

/** Presses Tab from where the focus is until it is on `target`. Gives how many presses that took. */
export async function tabsTo(page: Page, target: Locator, key: 'Tab' | 'Shift+Tab' = 'Tab') {
  for (let presses = 1; presses <= 40; presses += 1) {
    await page.keyboard.press(key);
    if (await hasFocus(target)) return presses;
  }
  await expect(target, 'after 40 Tab stops').toBeFocused();
  return Number.NaN;
}
