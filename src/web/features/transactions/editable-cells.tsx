import { cn } from 'cn';
import { Flag, Plus } from 'lucide-react';
import { type ComponentProps, useRef, useState } from 'react';
import { none } from '@/shared/filters';
import type { TransactionRow } from '@/shared/transactions';
import { CategoryPicker } from '@/web/components/category-picker';
import { TagPicker } from '@/web/components/tag-picker';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/web/components/ui/dropdown-menu';
import { useFinalFocus } from '@/web/lib/final-focus';
import {
  CategoryCell,
  type CellProps,
  categoryText,
  FlagMark,
  flagName,
  payeeText,
  ReviewedMark,
  TagsCell,
  tagsText,
} from './cells';
import { FlagItems } from './flag-items';
import { allTagIds } from './lookup';
import type { RowChanges } from './queries';

export type EditRow = (row: TransactionRow, changes: RowChanges) => void;
type EditableProps = CellProps & { onEdit: EditRow };

interface CellButtonProps extends ComponentProps<'button'> {
  title: string;
  /** What the cell says, in full, as it may be cut short. */
  text?: string;
  /** Presses the button in the active row of the table. */
  shortcut: string;
}

/**
 * Only as wide as what it shows, so that a click beside it still opens the row. Not a Tab stop, like
 * everything in the table, so it has a key of its own.
 */
const CellButton = ({ className, title, text, shortcut, ...props }: CellButtonProps) => (
  <button
    type="button"
    tabIndex={-1}
    title={`${text ? `${text}\n` : ''}${title} (${shortcut})`}
    aria-keyshortcuts={shortcut}
    className={cn(
      '-mx-1.5 inline-flex min-h-7 max-w-[calc(100%+0.75rem)] cursor-pointer items-center rounded-md px-1.5 align-middle outline-none hover:bg-foreground/8 focus-visible:ring-2 focus-visible:ring-ring',
      className,
    )}
    {...props}
  />
);

/** Swaps the text of a cell for its picker, and gives the focus to the table when that is done. */
function usePickerInCell() {
  const [isOpen, setOpen] = useState(false);
  const place = useRef<HTMLDivElement>(null);
  return {
    isOpen,
    place,
    open: () => setOpen(true),
    close() {
      setOpen(false);
      place.current?.closest('table')?.focus({ preventScroll: true });
    },
  };
}

export function EditableCategory({ row, lookup, onEdit }: EditableProps) {
  const { isOpen, place, open, close } = usePickerInCell();
  const cell = <CategoryCell row={row} lookup={lookup} />;
  // The categories of a split are those of its parts, which opening the row shows.
  if (row.parts.length > 0) return cell;
  return (
    <div ref={place}>
      {isOpen ? (
        <CategoryPicker
          label="Category"
          allowNone
          includeTransfers
          defaultOpen
          onClose={close}
          value={row.categoryId ?? none}
          onChange={(id) => {
            const categoryId = id === none ? null : id;
            if (categoryId !== row.categoryId) onEdit(row, { categoryId });
          }}
        />
      ) : (
        <CellButton
          title="Change the category"
          text={categoryText({ row, lookup })}
          shortcut="C"
          onClick={open}
        >
          {cell}
        </CellButton>
      )}
    </div>
  );
}

export function EditableTags({ row, lookup, onEdit }: EditableProps) {
  const { isOpen, place, open, close } = usePickerInCell();
  const tagIds = allTagIds(row);
  const text = tagsText(tagIds, lookup);
  if (row.parts.length > 0) {
    return (
      <span title={text}>
        <TagsCell tagIds={tagIds} lookup={lookup} />
      </span>
    );
  }

  /** Saves each tick at once: the row, and the list with it, may scroll away before it closes. */
  function save(next: string[]) {
    const addTagIds = next.filter((id) => !tagIds.includes(id));
    const removeTagIds = tagIds.filter((id) => !next.includes(id));
    onEdit(row, {
      ...(addTagIds.length > 0 && { addTagIds }),
      ...(removeTagIds.length > 0 && { removeTagIds }),
    });
  }

  return (
    <div ref={place}>
      {isOpen ? (
        <TagPicker
          label="Tags"
          compact
          defaultOpen
          value={tagIds}
          onChange={save}
          onClose={close}
        />
      ) : (
        <CellButton title="Change the tags" text={text} shortcut="T" onClick={open}>
          {tagIds.length > 0 ? (
            <TagsCell tagIds={tagIds} lookup={lookup} />
          ) : (
            <span className="inline-flex items-center gap-1 text-muted-foreground opacity-0 group-hover/row:opacity-100 group-data-active/row:opacity-100 pointer-coarse:opacity-100">
              <Plus aria-hidden className="size-3.5" /> Add tags
            </span>
          )}
        </CellButton>
      )}
    </div>
  );
}

export function EditableFlag({ row, onEdit }: Omit<EditableProps, 'lookup'>) {
  const button = useRef<HTMLButtonElement>(null);
  const name = flagName(row.flag);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <CellButton
            ref={button}
            className="mx-0"
            // The trigger would make it a Tab stop in every row.
            tabIndex={-1}
            title="Change the flag"
            text={name}
            shortcut="F"
            aria-label={`Change the flag: ${payeeText(row)}, ${name.toLowerCase()}`}
          />
        }
      >
        {row.flag ? (
          <FlagMark flag={row.flag} />
        ) : (
          <Flag
            aria-hidden
            className="size-4 text-muted-foreground opacity-0 group-hover/row:opacity-100 group-data-active/row:opacity-100 pointer-coarse:opacity-100"
          />
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-56"
        // The table, whose keys go on from this row.
        {...useFinalFocus(() => button.current?.closest('table'), button)}
      >
        <FlagItems
          onChoose={(flag) => {
            if (flag !== row.flag) onEdit(row, { flag });
          }}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function EditableReviewed({ row, onEdit }: Omit<EditableProps, 'lookup'>) {
  const action = `Mark as ${row.reviewed ? 'not reviewed' : 'reviewed'}`;
  return (
    <CellButton
      className="mx-0"
      title={action}
      shortcut="R"
      aria-label={`${action}: ${payeeText(row)}`}
      onClick={() => onEdit(row, { reviewed: !row.reviewed })}
    >
      <ReviewedMark reviewed={row.reviewed} />
    </CellButton>
  );
}
