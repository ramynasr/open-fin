import { chromium, devices, type Locator, type Page } from '@playwright/test';
import { addressOf, appPages, settle } from './pages';
import { register } from './register';
import { desktopOnly, expect, phoneOnly, test } from './test';

const isPhone = () => test.info().project.name === 'phone';
const installButton = (page: Page) => page.getByRole('button', { name: 'Install Open Fin' });
const answer = (page: Page) =>
  page.getByRole('region', { name: 'On this device' }).getByRole('status');

/** As in the window of the installed app. The browser has no switch for it that a test can use. */
const openAsApp = (page: Page) =>
  page.addInitScript(() => {
    const { matchMedia } = window;
    window.matchMedia = (query) =>
      matchMedia.call(window, query === '(display-mode: standalone)' ? 'all' : query);
  });

test('the page names a manifest and icons of the sizes it says', async ({ page }) => {
  await page.goto('/');
  const found = await page.evaluate(async () => {
    const href = (rel: string) => document.querySelector<HTMLLinkElement>(`link[rel=${rel}]`)?.href;
    // As the browser asks for it.
    const manifest = await (await fetch(href('manifest') ?? '', { credentials: 'omit' })).json();
    const sizeOf = async (src: string) => {
      const image = await createImageBitmap(await (await fetch(src)).blob());
      return `${image.width}x${image.height}`;
    };
    const icons = manifest.icons as { src: string; sizes: string; purpose?: string }[];
    return {
      manifest,
      icons: await Promise.all(
        icons.map(async ({ src, sizes, purpose }) => ({
          ...{ sizes, purpose, real: await sizeOf(src) },
        })),
      ),
      apple: await sizeOf(href('apple-touch-icon') ?? ''),
    };
  });
  expect(found.manifest).toMatchObject({
    ...{ name: 'Open Fin', short_name: 'Open Fin', display: 'standalone' },
    ...{ id: '/', start_url: '/', scope: '/' },
  });
  expect(found.icons).toEqual([
    { sizes: '192x192', real: '192x192' },
    { sizes: '512x512', real: '512x512' },
    { sizes: '512x512', real: '512x512', purpose: 'maskable' },
  ]);
  expect(found.apple).toBe('180x180');
});

test('Chromium itself finds the app fit to install and offers it', desktopOnly, async ({ app }) => {
  // The small browser of the other tests finds nothing wrong with any page, also without a manifest,
  // and a window of its own per test counts as a private one, which cannot install anything.
  const browser = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    // It would otherwise wait for half a minute of use.
    args: ['--bypass-app-banner-engagement-checks'],
  });
  try {
    const page = await browser.newPage();
    await page.goto(`${app.url}/settings/install`);
    const session = await browser.newCDPSession(page);
    expect((await session.send('Page.getAppManifest')).errors).toEqual([]);
    const { installabilityErrors } = await session.send('Page.getInstallabilityErrors');
    expect(installabilityErrors).toEqual([]);
    await expect(installButton(page)).toBeVisible();
  } finally {
    await browser.close();
  }
});

test('the app installs with a button once the browser allows it', async ({ page }) => {
  await page.goto('/goals');
  await settle(page);
  if (isPhone()) {
    await page.getByRole('button', { name: 'Open menu' }).click();
    await page.getByRole('dialog').getByRole('link', { name: 'Install Open Fin' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  } else {
    await page.goto('/settings/install');
  }
  await expect(page.getByRole('heading', { level: 1, name: 'Install' })).toBeVisible();
  await expect(answer(page)).toContainText('has not offered to install Open Fin yet');
  await expect(installButton(page)).toHaveCount(0);

  await page.evaluate(() => {
    const event = new Event('beforeinstallprompt', { cancelable: true });
    const prompt = async () => document.body.setAttribute('data-asked', '');
    const userChoice = Promise.resolve({ outcome: 'accepted' });
    window.dispatchEvent(Object.assign(event, { prompt, userChoice }));
  });
  const { height = 0 } = (await installButton(page).boundingBox()) ?? {};
  if (isPhone()) expect(height).toBeGreaterThanOrEqual(40);
  await expect(page.locator('body'), 'only the button asks').not.toHaveAttribute('data-asked');
  await installButton(page).click();
  await expect(answer(page)).toContainText('Open Fin is installed.');
  await expect(page.locator('body')).toHaveAttribute('data-asked');
  await expect(installButton(page)).toHaveCount(0);
});

test.describe('on an iPhone', () => {
  test.use({ userAgent: devices['iPhone 15'].userAgent });

  test('the steps are there in words', async ({ page }) => {
    await page.goto('/settings/install');
    await expect(answer(page)).toContainText('In Safari it takes three steps');
    const steps = page.getByRole('main').getByRole('listitem');
    await expect(steps).toContainText(['Share', 'Add to Home Screen', 'Open as Web App']);
    await expect(installButton(page)).toHaveCount(0);
  });
});

test('a browser that does not let a page ask has other ways', async ({ page }) => {
  await page.addInitScript(() => {
    for (const from of [window, Window.prototype])
      Reflect.deleteProperty(from, 'onbeforeinstallprompt');
  });
  await page.goto('/settings/install');
  await expect(answer(page)).toContainText(
    'This browser does not let a page install Open Fin. Look for',
  );
  await expect(installButton(page)).toHaveCount(0);
});

test('an address without https says why', async ({ page }) => {
  await page.addInitScript(() =>
    Object.defineProperty(window, 'isSecureContext', { value: false }),
  );
  await page.goto('/settings/install');
  await expect(answer(page)).toContainText('starts with https');
  await expect(installButton(page)).toHaveCount(0);
});

test(
  'the installed app offers nothing, and every page has a way out',
  phoneOnly,
  async ({ page, app }) => {
    test.slow();
    await openAsApp(page);
    await page.goto('/settings/install');
    await expect(answer(page)).toContainText('You are using the installed app.');
    await expect(installButton(page)).toHaveCount(0);
    const menu = page.getByRole('button', { name: 'Open menu' });
    await menu.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('link', { name: 'Settings' })).toBeVisible();
    await expect(dialog.getByRole('link', { name: 'Install Open Fin' })).toHaveCount(0);

    // An import has to be made first; its page is in the same frame.
    for (const appPage of appPages().filter(({ record }) => record !== 'import')) {
      const { path } = addressOf(appPage, app.databasePath);
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(menu, path).toBeInViewport({ ratio: 1 });
    }
  },
);

const screens = [
  { name: 'a phone', width: 390, height: 844, insets: { top: 59, right: 0, bottom: 34, left: 0 } },
  {
    ...{ name: 'a phone on its side', width: 844, height: 390 },
    insets: { top: 0, right: 59, bottom: 21, left: 59 },
  },
  {
    name: 'a tablet',
    width: 820,
    height: 1180,
    insets: { top: 24, right: 0, bottom: 20, left: 0 },
  },
];
for (const { name, width, height, insets } of screens) {
  test(
    `what the screen of ${name} keeps for itself covers nothing`,
    phoneOnly,
    async ({ page, freshApp }) => {
      await page.setViewportSize({ width, height });
      const browser = await page.context().newCDPSession(page);
      await browser.send('Emulation.setSafeAreaInsetsOverride', { insets });
      const expectClear = async (what: Locator) => {
        await expect(what.first()).toBeVisible();
        await expect(async () => {
          const room = await what.filter({ visible: true }).evaluateAll((all) => {
            const boxes = all.map((one) => one.getBoundingClientRect());
            return {
              top: Math.min(...boxes.map((box) => box.top)),
              right: window.innerWidth - Math.max(...boxes.map((box) => box.right)),
              bottom: window.innerHeight - Math.max(...boxes.map((box) => box.bottom)),
              left: Math.min(...boxes.map((box) => box.left)),
            };
          });
          for (const side of ['top', 'right', 'bottom', 'left'] as const)
            expect(room[side], `${side} of ${what}`).toBeGreaterThanOrEqual(insets[side]);
        }).toPass({ timeout: 10_000 });
      };
      const button = (called: string) => page.getByRole('button', { name: called, exact: true });
      const dialog = page.getByRole('dialog');
      const close = async () => {
        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
      };

      await page.goto(`${freshApp.url}/reports/print`);
      await settle(page);
      await expectClear(page.getByRole('link', { name: 'Back to the report' }));
      await page.goto(`${freshApp.url}/settings/categories`);
      await settle(page);
      await expectClear(
        page.getByRole('navigation', { name: 'Settings' }).getByRole('link').first(),
      );
      await page.keyboard.press('Tab');
      await expectClear(page.getByRole('link', { name: 'Skip to content' }));
      // It lies over the menu button until it is used.
      await page.keyboard.press('Enter');
      if (width < 768) {
        await expectClear(
          page.locator('header:has([aria-label="Open menu"])').locator('a, button'),
        );
        await button('Open menu').click();
        await expectClear(dialog.locator('a, button'));
        await close();
      } else {
        await expectClear(page.getByRole('navigation', { name: 'Main' }).getByRole('link').first());
        await expectClear(button('Expand sidebar'));
      }

      await page.goto(`${freshApp.url}/accounts`);
      await settle(page);
      await button('Add account').click();
      await expectClear(dialog);
      await close();

      await page.goto(`${freshApp.url}/transactions`);
      await settle(page);
      // The foot and the cross of a sheet.
      await button('Add transaction').click();
      await expectClear(dialog.getByRole('button', { name: 'Close' }));
      await expectClear(dialog.locator('[data-bottom-bar] button'));
      await close();
      // A row that is scrolled to stops under the top bar, where there is one.
      const row = page.locator('[data-row]').first();
      await expect(row).toHaveCSS(
        'scroll-margin-top',
        width < 768 ? `${56 + insets.top}px` : '0px',
      );
      await register(page).getByRole('checkbox').nth(1).click();
      await page.locator('[data-bottom-bar]').scrollIntoViewIfNeeded();
      await expectClear(page.locator('[data-bottom-bar] button'));
      await button('Mark reviewed').click();
      await button('Clear selection').click();
      await expectClear(page.locator('[data-sonner-toast]'));
    },
  );
}

test('the colour around the page is that of its top bar in both themes', async ({
  page,
  freshApp,
}) => {
  const around = () =>
    page.evaluate(() => {
      const probe = document.body.appendChild(document.createElement('i'));
      probe.style.color = 'var(--sidebar)';
      const bar = getComputedStyle(probe).color;
      const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
      probe.style.color = meta?.content ?? '';
      const isSame = getComputedStyle(probe).color === bar;
      probe.remove();
      return { color: meta?.content, isSame };
    });
  const [light, dark] = [
    { color: '#dde7e8', isSame: true },
    { color: '#0b1a21', isSame: true },
  ];
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(freshApp.url);
  await settle(page);
  expect(await around(), 'before anything is chosen').toEqual(dark);
  await page.getByRole('button', { name: 'Use light theme' }).click();
  await expect.poll(around).toEqual(light);
  await page.reload();
  await settle(page);
  expect(await around(), 'on the next visit').toEqual(light);
});
