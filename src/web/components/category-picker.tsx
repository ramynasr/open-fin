import { none } from '@/shared/filters';
import type { CategoryRef } from '@/shared/reference';
import { Badge } from '@/web/components/ui/badge';
import { categoryIcon } from '@/web/lib/category-icons';
import { seriesColor } from '@/web/lib/chart-colors';
import { kindLabels } from '@/web/lib/kind-labels';
import { useReference } from '@/web/lib/reference';
import { chosenIn, type Option, OptionPicker, type PickerProps } from './option-picker';

type CategoryPickerProps = PickerProps & {
  /** Hidden categories are left out, unless they are chosen already. */
  includeHidden?: boolean;
  /** Adds the transfer categories, which are neither income nor spending. */
  includeTransfers?: boolean;
  /** Adds "Uncategorised", whose value is `none`. */
  allowNone?: boolean;
  /** A category stands for everything under it as well, which then need not be chosen. */
  withDescendants?: boolean;
};

/** The category tree. */
export function CategoryPicker({
  includeHidden = false,
  includeTransfers = false,
  allowNone = false,
  withDescendants = false,
  ...props
}: CategoryPickerProps) {
  const reference = useReference();
  const chosen = chosenIn(props);
  const byId = new Map(reference.data?.categories.map((category) => [category.id, category]));

  /** The categories above one, from the root down. */
  function above({ parentId }: CategoryRef): CategoryRef[] {
    const parent = byId.get(parentId ?? '');
    return parent ? [...above(parent), parent] : [];
  }
  const isCovered = (id: string, by: string[]) => {
    const category = byId.get(id);
    return !!category && above(category).some((parent) => by.includes(parent.id));
  };

  const options = [...byId.values()]
    .filter(
      ({ id, kind, hidden }) =>
        chosen.includes(id) ||
        ((includeHidden || !hidden) && (includeTransfers || kind !== 'transfer')),
    )
    .map((category): Option => {
      const { id, name, kind, hidden } = category;
      const path = above(category).map((parent) => parent.name);
      return {
        value: id,
        label: name,
        icon: <CategoryIcon category={category} />,
        path,
        isCovered: withDescendants && isCovered(id, chosen),
        detail: (
          <>
            {hidden && 'Hidden'}
            {path.length === 0 && <Badge variant="outline">{kindLabels[kind]}</Badge>}
          </>
        ),
      };
    });
  if (allowNone) options.unshift({ value: none, label: 'Uncategorised' });

  const selection =
    props.multiple && withDescendants
      ? {
          ...props,
          onChange: (values: string[]) =>
            props.onChange(values.filter((id) => !isCovered(id, values))),
        }
      : props;
  return <OptionPicker {...selection} options={options} source={reference} />;
}

function CategoryIcon({ category: { icon, colour } }: { category: CategoryRef }) {
  const Icon = categoryIcon(icon);
  return (
    <Icon
      aria-hidden
      className="size-4 shrink-0"
      style={{ color: colour ? seriesColor(colour) : undefined }}
    />
  );
}
