import type { ChartGroup } from '@/web/lib/chart-groups';

/** Invented figures for the component gallery, the same on every load. Amounts are in cents. */
export interface DemoRow {
  id: string;
  date: string;
  payee: string;
  category: string;
  account: string;
  note: string;
  amount: number;
  pending: boolean;
  parts?: DemoRow[];
}

const payees = [
  ['Harbour Bakery', 'Dining', 1450],
  ['Alder Street Market', 'Groceries', 8620],
  ['Northside Fuel', 'Car', 5400],
  ['Lantern Books', 'Hobbies', 2899],
  ['Tidewater Power', 'Bills', 11240],
  ['Maple Clinic', 'Health', 6500],
  ['Quarry Hardware', 'Home', 4375],
] as const;

const dayBefore = (days: number) =>
  new Date(Date.UTC(2025, 5, 30) - days * 86_400_000).toISOString().slice(0, 10);

export const demoRows: DemoRow[] = Array.from({ length: 5000 }, (_, index) => {
  const id = `t${index}`;
  const date = dayBefore(Math.floor(index / 7));
  const shared = { id, date, account: index % 3 ? 'Everyday' : 'Travel card', note: '' };
  if (index % 70 === 30) {
    const pay = { payee: 'Fernhill Studio', category: 'Salary', amount: 268_000 };
    return { ...shared, ...pay, pending: false };
  }
  const [payee, category, base] = payees[(index * 5 + Math.floor(index / 7)) % payees.length] ?? [
    'Harbour Bakery',
    'Dining',
    1450,
  ];
  const amount = -(base + ((index * 7919) % 4000));
  const row = { ...shared, payee, category, amount, pending: index < 3 };
  if (index % 25 !== 4) return row;
  const part = Math.round(amount / 3);
  return {
    ...row,
    category: 'Split',
    parts: [
      { ...row, id: `${id}-1`, category: 'Groceries', amount: amount - part },
      { ...row, id: `${id}-2`, category: 'Home', amount: part },
    ],
  };
});

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const demoPeriods = months.map((label, index) => ({
  key: `2025-${String(index + 1).padStart(2, '0')}`,
  label,
}));

const wave = (base: number, step: number) =>
  demoPeriods.map((_, index) => base + Math.round(Math.sin(index * step) * base * 0.35));

export const demoGroups: ChartGroup[] = [
  { key: 'home', label: 'Home', color: 'blue', values: wave(142_000, 0.4) },
  { key: 'groceries', label: 'Groceries', color: 'green', values: wave(61_000, 0.9) },
  { key: 'car', label: 'Car', color: 'copper', values: wave(38_000, 1.7) },
  { key: 'dining', label: 'Dining', color: 'amber', values: wave(29_000, 1.2) },
  { key: 'bills', label: 'Bills', color: 'violet', values: wave(24_000, 0.7) },
  {
    key: 'travel',
    label: 'Travel',
    color: 'teal',
    values: wave(18_000, 2.3).map((value, index) => (index === 8 ? -21_000 : value)),
  },
  { key: 'health', label: 'Health', color: 'rose', values: wave(12_000, 1.9) },
  { key: 'hobbies', label: 'Hobbies', color: 'olive', values: wave(9_000, 2.9) },
  { key: 'gifts', label: 'Gifts', values: wave(6_000, 3.7) },
];

export const demoTotals = demoPeriods.map((_, index) =>
  demoGroups.reduce((sum, { values }) => sum + (values[index] ?? 0), 0),
);

const money = new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD' });
const shortMoney = new Intl.NumberFormat('en-CA', {
  style: 'currency',
  currency: 'CAD',
  notation: 'compact',
  maximumFractionDigits: 1,
});

export const formatCents = (cents: number) => money.format(cents / 100);
export const formatCentsShort = (cents: number) => shortMoney.format(cents / 100);
