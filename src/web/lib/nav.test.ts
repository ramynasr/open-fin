import { describe, expect, it } from 'vitest';
import { createAppRouter } from '@/web/router';
import { mainNav, settingsNav } from './nav';

const { routesByPath } = createAppRouter();

describe('navigation', () => {
  it('lists the sections of the product vocabulary in order', () => {
    expect(mainNav.map((item) => [item.label, item.to])).toEqual([
      ['Overview', '/'],
      ['Transactions', '/transactions'],
      ['Spending', '/spending'],
      ['Reports', '/reports'],
      ['Trackers', '/trackers'],
      ['Accounts', '/accounts'],
      ['Net worth', '/net-worth'],
      ['Recurring', '/recurring'],
      ['Calendar', '/calendar'],
      ['Plan', '/plan'],
      ['Goals', '/goals'],
      ['Settings', '/settings'],
    ]);
  });

  it.each([...mainNav, ...settingsNav])('has a route for $label', ({ to }) => {
    expect(Object.keys(routesByPath)).toContain(to);
  });
});
