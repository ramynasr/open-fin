import type { CategoryKind } from '../shared/lists.ts';
import { named } from '../shared/names.ts';
import type { Db } from './client.ts';
import { categories } from './schema/index.ts';

type NewCategory = typeof categories.$inferInsert;
interface Group extends Pick<NewCategory, 'colour' | 'systemKey'> {
  name: string;
  icon: string;
  kind?: CategoryKind;
  /** Sub-categories with their icon, or a group for one with a level of its own. */
  children: Record<string, string | Omit<Group, 'name'>>;
}

/** Open Fin's own starting tree, arranged by what a household in Canada decides about. */
const groups: Group[] = [
  {
    name: 'Home',
    icon: 'house',
    colour: 'blue',
    children: {
      Rent: 'key-round',
      Mortgage: 'house-plus',
      'Property tax': 'landmark',
      'Condo fees': 'building-2',
      'Home insurance': 'shield',
      'Fixes and upkeep': 'hammer',
      Furnishings: 'sofa',
      'Garden and snow': 'shovel',
    },
  },
  {
    name: 'Utilities',
    icon: 'plug-zap',
    colour: 'amber',
    children: {
      Power: 'zap',
      Heating: 'flame',
      'Water and waste': 'droplets',
      Internet: 'wifi',
      Mobile: 'smartphone',
    },
  },
  {
    name: 'Food and drink',
    icon: 'utensils',
    colour: 'green',
    children: {
      Groceries: 'shopping-basket',
      Dining: 'chef-hat',
      'Coffee and treats': 'coffee',
      Delivery: 'bike',
      'Beer, wine and spirits': 'wine',
    },
  },
  {
    name: 'Getting around',
    icon: 'route',
    colour: 'teal',
    children: {
      Transit: 'bus',
      Fuel: 'fuel',
      Parking: 'circle-parking',
      'Car insurance': 'shield-check',
      'Car upkeep': 'wrench',
      'Cabs and car share': 'car-taxi-front',
      'Car loan interest': 'percent',
    },
  },
  {
    name: 'Health',
    icon: 'heart-pulse',
    colour: 'rose',
    children: {
      Pharmacy: 'pill',
      Teeth: 'smile',
      Eyes: 'glasses',
      Therapies: 'hand-heart',
      Exercise: 'dumbbell',
    },
  },
  {
    name: 'Kids and pets',
    icon: 'baby',
    colour: 'violet',
    children: {
      'Child care': 'blocks',
      School: 'backpack',
      'Clubs and lessons': 'music',
      Pets: 'paw-print',
    },
  },
  {
    name: 'Personal',
    icon: 'shirt',
    colour: 'copper',
    children: {
      'Clothes and shoes': 'footprints',
      'Hair and skin': 'scissors',
      'Everyday supplies': 'spray-can',
      Gadgets: 'laptop',
    },
  },
  {
    name: 'Fun',
    icon: 'ticket',
    colour: 'olive',
    children: {
      Streaming: 'tv',
      'Games and apps': 'gamepad-2',
      'Books and magazines': 'book-open',
      Hobbies: 'palette',
      'Nights out': 'drama',
      Outdoors: {
        icon: 'tent-tree',
        children: { Camping: 'tent', 'Snow sports': 'mountain-snow' },
      },
    },
  },
  {
    name: 'Trips',
    icon: 'luggage',
    colour: 'blue',
    children: {
      'Fares and flights': 'plane',
      'Places to stay': 'bed-double',
      'Food on the road': 'sandwich',
      'Sights and tours': 'map',
    },
  },
  {
    name: 'Giving',
    icon: 'gift',
    colour: 'rose',
    children: {
      Presents: 'party-popper',
      Donations: 'heart-handshake',
      'Help for family': 'users',
    },
  },
  {
    name: 'Money costs',
    icon: 'receipt-text',
    colour: 'copper',
    children: {
      'Account fees': 'banknote-x',
      'Card interest': 'badge-percent',
      'Taxes owed': 'file-text',
      'Advice and legal': 'scale',
    },
  },
  {
    name: 'Income',
    icon: 'wallet',
    colour: 'green',
    kind: 'income',
    children: {
      Pay: 'briefcase',
      'Side work': 'pen-tool',
      'Benefits and credits': 'hand-coins',
      'Savings interest': 'piggy-bank',
      'Tax refund': 'undo-2',
      Rewards: 'award',
      'Other income': 'circle-plus',
    },
  },
  {
    name: 'Transfers',
    icon: 'arrow-left-right',
    colour: 'teal',
    kind: 'transfer',
    systemKey: 'transfer',
    children: {
      'Card payment': { icon: 'credit-card', systemKey: 'card_payment', children: {} },
      'Balance adjustment': {
        icon: 'sliders-horizontal',
        systemKey: 'balance_adjustment',
        children: {},
      },
    },
  },
];

/**
 * Gives a new database its starting tree, including the system categories the app relies on.
 * Does nothing once there are categories, so changes the owner made are never undone.
 */
export function addDefaultCategories(db: Db) {
  if (db.select().from(categories).limit(1).get()) return;

  const add = (group: Group, kind: CategoryKind, sortOrder: number, parentId?: string) => {
    const { name, icon, colour, systemKey, children } = group;
    const { id } = db
      .insert(categories)
      .values({ ...named(name), icon, colour, systemKey, kind, sortOrder, parentId })
      .returning()
      .get();
    for (const [index, [childName, child]] of Object.entries(children).entries()) {
      const details = typeof child === 'string' ? { icon: child, children: {} } : child;
      add({ ...details, name: childName }, kind, index, id);
    }
  };
  db.transaction(() => {
    for (const [index, group] of groups.entries()) add(group, group.kind ?? 'expense', index);
  });
}
