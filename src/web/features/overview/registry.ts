import type { ComponentType } from 'react';
import type { CardProps } from '@/web/components/overview-card';
import { AccountsCard } from '@/web/features/accounts/accounts-card';
import { GoalsCard } from '@/web/features/goals/goals-card';
import { NetWorthCard } from '@/web/features/net-worth/net-worth-card';
import { PlanCard } from '@/web/features/plan/plan-card';
import { UpcomingCard } from '@/web/features/recurring/upcoming-card';
import {
  CashFlowCard,
  IncomeByMonthCard,
  SpendingByMonthCard,
} from '@/web/features/reports/month-cards';
import { SpendingMonthCard, TopCategoriesCard } from '@/web/features/spending/spending-cards';
import { TrackersCard } from '@/web/features/trackers/trackers-card';
import { RecentCard, ReviewCard } from '@/web/features/transactions/transaction-cards';
import type { SectionPath } from '@/web/lib/nav';

/** A card on the overview. See "Overview" in docs/ARCHITECTURE.md for what `Card` has to do. */
export interface OverviewCardEntry {
  /** Stored with the layout, so it never changes. Lower-case letters, digits and hyphens. */
  id: string;
  /** The name of the card, which is also its heading. */
  title: string;
  /** The page its heading leads to. */
  detail: SectionPath;
  /** `wide` takes two columns where there are two. `normal` without it. */
  size?: 'normal' | 'wide';
  /** Draws the whole card and loads its own data. It gets its title and nothing else. */
  Card: ComponentType<CardProps>;
}

/** Every card there is. The place in this list is its default place. */
export const overviewCards: readonly OverviewCardEntry[] = [
  {
    id: 'spending-month',
    title: 'Spending this month',
    detail: '/spending',
    size: 'wide',
    Card: SpendingMonthCard,
  },
  { id: 'top-categories', title: 'Top categories', detail: '/spending', Card: TopCategoriesCard },
  {
    id: 'spending-by-month',
    title: 'Spending by month',
    detail: '/reports',
    Card: SpendingByMonthCard,
  },
  { id: 'income-by-month', title: 'Income by month', detail: '/reports', Card: IncomeByMonthCard },
  { id: 'cash-flow', title: 'Cash flow', detail: '/reports', Card: CashFlowCard },
  { id: 'upcoming', title: 'Upcoming', detail: '/recurring', Card: UpcomingCard },
  { id: 'recent', title: 'Recent transactions', detail: '/transactions', Card: RecentCard },
  { id: 'to-review', title: 'To review', detail: '/transactions', Card: ReviewCard },
  { id: 'net-worth', title: 'Net worth', detail: '/net-worth', Card: NetWorthCard },
  { id: 'accounts', title: 'Account balances', detail: '/accounts', Card: AccountsCard },
  { id: 'plan', title: 'Plan this month', detail: '/plan', Card: PlanCard },
  { id: 'trackers', title: 'Trackers', detail: '/trackers', Card: TrackersCard },
  { id: 'goals', title: 'Goals', detail: '/goals', Card: GoalsCard },
];
