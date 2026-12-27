import { addressOf, appPages, openWhole, settle, uploadStatement } from './pages';
import { expect, test } from './test';

// Opens every page there is a route for, at both widths. A console error fails a test in e2e/test.ts.
// The gallery of components is only there in development, and has e2e/components.spec.ts.

// Its settings are in the address, which only the list has.
test('/reports opens with a record: saved report', async ({ page }) => {
  await page.goto('/reports/saved');
  await settle(page);
  const link = page.getByRole('link', { name: 'Eating out, month by month', exact: true });
  const address = await link.getAttribute('href');
  expect(address).toContain('saved=');
  await openWhole(page, address ?? '', 'Eating out, month by month');
  await expect(page.getByRole('grid', { name: 'Spending by payee per month, CAD' })).toBeVisible();
});

for (const appPage of appPages()) {
  const { route, record } = appPage;
  const title = record ? `${route} opens with a record: ${record}` : `${route} opens`;

  if (record === 'import') {
    // It has to be made first, in a database that no other spec looks at.
    test(title, async ({ page, freshApp }) => {
      await uploadStatement(page, freshApp.url);
      const { path, name } = addressOf(appPage, freshApp.databasePath);
      await openWhole(page, freshApp.url + path, name);
    });
  } else {
    test(title, async ({ page, app }) => {
      const { path, name } = addressOf(appPage, app.databasePath);
      await openWhole(page, path, name);
    });
  }
}
