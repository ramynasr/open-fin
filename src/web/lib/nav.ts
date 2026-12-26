import type { LinkProps } from '@tanstack/react-router';
import {
  Bell,
  CalendarDays,
  CalendarSync,
  ChartColumn,
  ClipboardList,
  Crosshair,
  Database,
  FileInput,
  Flag,
  LayoutDashboard,
  Link2,
  ListTree,
  LockKeyhole,
  type LucideIcon,
  MonitorSmartphone,
  ReceiptText,
  Scale,
  Settings,
  ShoppingBasket,
  SlidersHorizontal,
  Store,
  Tag,
  Wallet,
  WandSparkles,
} from 'lucide-react';

export interface NavItem {
  to: NonNullable<LinkProps['to']>;
  label: string;
  icon: LucideIcon;
  /** One sentence under the page title. */
  summary: string;
}

export const mainNav = [
  {
    to: '/',
    label: 'Overview',
    icon: LayoutDashboard,
    summary: 'Your money at a glance, on cards you arrange yourself.',
  },
  {
    to: '/transactions',
    label: 'Transactions',
    icon: ReceiptText,
    summary: 'Every transaction from every account, in one list.',
  },
  {
    to: '/spending',
    label: 'Spending',
    icon: ShoppingBasket,
    summary: 'Where the money went this month, and how that compares.',
  },
  {
    to: '/reports',
    label: 'Reports',
    icon: ChartColumn,
    summary: 'Spending, income and net income over any period.',
  },
  {
    to: '/trackers',
    label: 'Trackers',
    icon: Crosshair,
    summary: 'Categories, payees and tags you watch against a monthly target.',
  },
  {
    to: '/accounts',
    label: 'Accounts',
    icon: Wallet,
    summary: 'What you hold and what you owe, account by account.',
  },
  {
    to: '/net-worth',
    label: 'Net worth',
    icon: Scale,
    summary: 'What your accounts hold, less what you owe, and how that moves.',
  },
  {
    to: '/recurring',
    label: 'Recurring',
    icon: CalendarSync,
    summary: 'Bills, subscriptions and income that repeat.',
  },
  {
    to: '/calendar',
    label: 'Calendar',
    icon: CalendarDays,
    summary: 'What is known to come, and what it leaves in your accounts.',
  },
  {
    to: '/plan',
    label: 'Plan',
    icon: ClipboardList,
    summary: 'What comes in this month, what is spoken for, and what is left.',
  },
  {
    to: '/goals',
    label: 'Goals',
    icon: Flag,
    summary: 'What you are saving for, and how close you are.',
  },
  {
    to: '/settings',
    label: 'Settings',
    icon: Settings,
    summary: 'How Open Fin sorts, imports and shows your records.',
  },
] as const satisfies readonly NavItem[];

export const settingsNav = [
  {
    to: '/settings/categories',
    label: 'Categories',
    icon: ListTree,
    summary: 'The tree that sorts your spending and income.',
  },
  {
    to: '/settings/tags',
    label: 'Tags',
    icon: Tag,
    summary: 'Labels that cut across categories, such as a trip or a project.',
  },
  {
    to: '/settings/payees',
    label: 'Payees',
    icon: Store,
    summary: 'The people and businesses on your transactions.',
  },
  {
    to: '/settings/rules',
    label: 'Rules',
    icon: WandSparkles,
    summary: 'Rename payees and set categories and tags as transactions arrive.',
  },
  {
    to: '/settings/import',
    label: 'Import',
    icon: FileInput,
    summary: 'Bring in statement files from your bank.',
  },
  {
    to: '/settings/connections',
    label: 'Connections',
    icon: Link2,
    summary: 'Links that fetch transactions from your bank for you.',
  },
  {
    to: '/settings/notifications',
    label: 'Notifications',
    icon: Bell,
    summary: 'What Open Fin tells you about, and from which amount.',
  },
  {
    to: '/settings/data',
    label: 'Data',
    icon: Database,
    summary: 'Back up, restore or export your records.',
  },
  {
    to: '/settings/preferences',
    label: 'Preferences',
    icon: SlidersHorizontal,
    summary: 'Currency, dates and display.',
  },
  {
    to: '/settings/password',
    label: 'Password',
    icon: LockKeyhole,
    summary: 'Ask for a password before anything is shown.',
  },
  {
    to: '/settings/install',
    label: 'Install',
    icon: MonitorSmartphone,
    summary: 'Open Fin as an app on your phone or computer.',
  },
] as const satisfies readonly NavItem[];

export type SectionPath = (typeof mainNav | typeof settingsNav)[number]['to'];
