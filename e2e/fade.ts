import type { Locator, Page } from '@playwright/test';

/**
 * Keeps every dialog and menu that closes from now on where it is, as if it faded out for as long as the
 * test needs, until `letGo`.
 */
export const holdFades = (page: Page) =>
  page.addStyleTag({
    content:
      ':is([data-slot=dialog-content], [data-slot=dropdown-menu-content])[data-closed] { animation-play-state: paused !important }',
  });

/** Lets one that `holdFades` keeps go, and waits until it is gone. */
export async function letGo(popup: Locator) {
  const held = await popup.elementHandle();
  await held?.evaluate((element) => {
    for (const animation of element.getAnimations()) animation.finish();
  });
  await held?.waitForElementState('hidden');
}
