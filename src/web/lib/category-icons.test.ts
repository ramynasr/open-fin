import { Tag } from 'lucide-react';
import { iconNames } from 'lucide-react/dynamic';
import { expect, it } from 'vitest';
import { categoryIcon, categoryIcons } from './category-icons';

/** Every icon name in the default category tree, src/db/default-categories.ts. */
const seeded = `
  house key-round house-plus landmark building-2 shield hammer sofa shovel
  plug-zap zap flame droplets wifi smartphone
  utensils shopping-basket chef-hat coffee bike wine
  route bus fuel circle-parking shield-check wrench car-taxi-front percent
  heart-pulse pill smile glasses hand-heart dumbbell
  baby blocks backpack music paw-print
  shirt footprints scissors spray-can laptop
  ticket tv gamepad-2 book-open palette drama tent-tree tent mountain-snow
  luggage plane bed-double sandwich map
  gift party-popper heart-handshake users
  receipt-text banknote-x badge-percent file-text scale
  wallet briefcase pen-tool hand-coins piggy-bank undo-2 award circle-plus
  arrow-left-right credit-card sliders-horizontal
`
  .trim()
  .split(/\s+/);

it('has every icon of the default categories', () => {
  expect(seeded.filter((name) => categoryIcon(name) === Tag)).toEqual([]);
});

it('uses lucide names as keys, each once', () => {
  const keys = categoryIcons.map(({ key }) => key);
  const known: readonly string[] = iconNames;
  expect(keys.filter((key) => !known.includes(key))).toEqual([]);
  expect(new Set(keys).size).toBe(keys.length);
  expect(new Set(categoryIcons.map(({ label }) => label)).size).toBe(keys.length);
});

it('falls back to a plain tag for a name it does not know', () => {
  expect(categoryIcon('no-such-icon')).toBe(Tag);
  expect(categoryIcon(null)).toBe(Tag);
});
