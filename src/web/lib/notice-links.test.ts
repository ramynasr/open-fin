import { createMemoryHistory } from '@tanstack/react-router';
import { expect, it } from 'vitest';
import { linkedPages } from '@/shared/notifications';
import { createAppRouter } from '@/web/router';

it('knows no page for a notice to lead to that the app does not have', () => {
  const { routesByPath } = createAppRouter(createMemoryHistory());
  for (const page of linkedPages) expect(routesByPath, page).toHaveProperty([`/${page}`]);
});
