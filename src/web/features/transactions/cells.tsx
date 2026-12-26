import { cn } from 'cn';
import { CircleCheck, CircleDashed, Clock, Flag, Paperclip, Split } from 'lucide-react';
import { formatMoney } from '@/shared/money';
import type { TransactionRow } from '@/shared/transactions';
import { Money, useAmountsHidden } from '@/web/components/money';
import { categoryIcon } from '@/web/lib/category-icons';
import { seriesColor } from '@/web/lib/chart-colors';
import type { Lookup } from './lookup';
import type { RegisterRow } from './part-rows';

export interface CellProps {
  row: TransactionRow;
  lookup: Lookup;
}

export const payeeText = ({
  payeeName,
  originalDescription,
}: Pick<TransactionRow, 'payeeName' | 'originalDescription'>): string =>
  payeeName ?? originalDescription ?? 'No payee';

/** The names of its category, or of those of its parts. */
export function categoryText({ row, lookup }: CellProps): string {
  const nameOf = (id: string | null) =>
    id === null ? 'Uncategorised' : (lookup.categories.get(id)?.name ?? '');
  if (row.parts.length > 0) {
    const names = [...new Set(row.parts.map((part) => nameOf(part.categoryId)))];
    return `Split: ${names.join(', ')}`;
  }
  return `${nameOf(row.categoryId)}${otherSideText({ row, lookup })}`;
}

/** What follows the category of a transfer: which way it goes, and the other account. */
function otherSideText({ row, lookup }: CellProps): string {
  const other = lookup.accounts.get(row.transfer?.accountId ?? '');
  return other ? ` ${row.amount < 0 ? 'to' : 'from'} ${other.name}` : '';
}

const iconText = 'inline-flex max-w-full items-center gap-1.5 align-middle';

export function CategoryCell({ row, lookup }: CellProps) {
  const text = categoryText({ row, lookup });
  if (row.parts.length > 0) {
    return (
      <span className={iconText} title={text}>
        <Split aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="truncate">{text}</span>
      </span>
    );
  }
  const category = lookup.categories.get(row.categoryId ?? '');
  if (!category) return <span className="text-muted-foreground">{text}</span>;
  const Icon = categoryIcon(category.icon);
  return (
    <span className={iconText}>
      <Icon
        aria-hidden
        className="size-4 shrink-0"
        style={{ color: category.colour ? seriesColor(category.colour) : undefined }}
      />
      <span className="truncate">
        {category.name}
        <span className="text-muted-foreground">{otherSideText({ row, lookup })}</span>
      </span>
    </span>
  );
}

export const tagsText = (tagIds: string[], lookup: Lookup): string =>
  tagIds.flatMap((id) => lookup.tags.get(id)?.name ?? []).join(', ');

export function TagsCell({ tagIds, lookup }: { tagIds: string[]; lookup: Lookup }) {
  return (
    <span className="flex gap-2.5 overflow-hidden">
      {tagIds.map((id) => {
        const tag = lookup.tags.get(id);
        return (
          tag && (
            <span key={id} className="inline-flex min-w-0 items-center gap-1.5">
              <span
                aria-hidden
                className="size-2 shrink-0 rounded-full"
                style={{ backgroundColor: seriesColor(tag.colour ?? id) }}
              />
              <span className="truncate">{tag.name}</span>
            </span>
          )
        );
      })}
    </span>
  );
}

export function AmountCell({ row }: Pick<CellProps, 'row'>) {
  const isHidden = useAmountsHidden();
  const { currency } = row;
  const amount = <Money amount={row.matchedAmount} currency={currency} tone="direction" />;
  if (!row.matchedPartIds) return amount;
  const whole = isHidden ? 'more' : formatMoney(row.amount, currency);
  return (
    <span title={`The whole split is ${whole}. Only the parts that match count here.`}>
      <span className="mr-0.5 text-xs text-muted-foreground">part</span> {amount}
    </span>
  );
}

/** What a part says in place of a payee, which is that of the whole. */
export function PartText({ row }: { row: RegisterRow }) {
  if (!row.part) return null;
  const { whole, number, isCounted } = row.part;
  return (
    <>
      {row.notes ?? `Part ${number} of ${whole.parts.length}`}
      {!isCounted && (
        <>
          , <span className="text-xs italic">does not count here</span>
        </>
      )}
    </>
  );
}

export const flagColours: Record<
  NonNullable<TransactionRow['flag']>,
  [label: string, colour: string]
> = {
  red: ['Red', 'var(--destructive)'],
  orange: ['Orange', seriesColor('copper')],
  yellow: ['Yellow', seriesColor('amber')],
  green: ['Green', seriesColor('green')],
  blue: ['Blue', seriesColor('blue')],
  purple: ['Purple', seriesColor('violet')],
};

export const flagName = (flag: TransactionRow['flag']): string =>
  flag ? `${flagColours[flag][0]} flag` : 'No flag';

export function FlagMark({ flag }: { flag: TransactionRow['flag'] }) {
  if (!flag) return null;
  const [, colour] = flagColours[flag];
  return (
    <Flag
      role="img"
      aria-label={flagName(flag)}
      className="inline size-4 shrink-0"
      style={{ color: colour, fill: colour }}
    />
  );
}

export const PendingMark = () => (
  <Clock
    role="img"
    aria-label="Pending"
    className="inline size-3.5 shrink-0 text-muted-foreground"
  />
);

export function FilesMark({ files }: { files: number }) {
  if (files === 0) return null;
  return (
    <span
      role="img"
      aria-label={files === 1 ? '1 file' : `${files} files`}
      className="inline-flex shrink-0 items-center gap-0.5 text-xs/none text-muted-foreground"
    >
      <Paperclip aria-hidden className="size-3.5" />
      {files}
    </span>
  );
}

export function ReviewedMark({ reviewed }: { reviewed: boolean }) {
  const Icon = reviewed ? CircleCheck : CircleDashed;
  return (
    <>
      <Icon
        aria-hidden
        className={cn('inline size-4', reviewed ? 'text-muted-foreground' : 'text-ring')}
      />
      <span className="sr-only">{reviewed ? 'Reviewed' : 'Not reviewed'}</span>
    </>
  );
}
