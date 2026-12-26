import { none } from '@/shared/filters';
import type { CategoryRef } from '@/shared/reference';
import { Badge } from '@/web/components/ui/badge';
import { categoryIcon } from '@/web/lib/category-icons';
import { categoriesAbove } from '@/web/lib/category-path';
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
  /**
   * With `multiple`: a category stands for everything under it as well, which then need not be
   * chosen.
   */
  withDescendants?: boolean;
  /** In place of the list when there is nothing in it. */
  emptyText?: string;
  /** Leaves out the categories it is false for, unless they are chosen already. */
  offers?: (category: CategoryRef) => boolean;
};

/** The category tree. */
export function CategoryPicker({
  includeHidden = false,
  includeTransfers = false,
  allowNone = false,
  withDescendants = false,
  offers = () => true,
  ...props
}: CategoryPickerProps) {
  const reference = useReference();
  const chosen = chosenIn(props);
  const byId = new Map(reference.data?.categories.map((category) => [category.id, category]));
  const isCovered = (id: string, by: string[]) => {
    const category = byId.get(id);
    return !!category && categoriesAbove(category, byId).some((parent) => by.includes(parent.id));
  };

  const options = [...byId.values()]
    .filter(
      (category) =>
        chosen.includes(category.id) ||
        ((includeHidden || !category.hidden) &&
          (includeTransfers || category.kind !== 'transfer') &&
          offers(category)),
    )
    .map((category): Option => {
      const { id, name, kind, hidden } = category;
      const path = categoriesAbove(category, byId).map((parent) => parent.name);
      return {
        value: id,
        label: name,
        icon: <CategoryIcon category={category} />,
        path,
        isCovered: props.multiple && withDescendants && isCovered(id, chosen),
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
