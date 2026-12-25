import { ArrowRight, Unlink } from 'lucide-react';
import type { TransferLink } from '@/shared/transactions';
import { Button } from '@/web/components/ui/button';
import { useReference } from '@/web/lib/reference';
import { useUnlink } from './api';

interface LinkedNoteProps {
  link: TransferLink;
  /** The account of this side. */
  accountId: string;
  /** Follows the names of the buttons, for example "of part 2". */
  suffix?: string;
  onUnlinked: () => void;
  /** Leave out where there is no way to the other side. */
  onOpenOther?: (transactionId: string) => void;
}

/** Says what a line is linked to and what that means for changes, with the ways out. */
export function LinkedNote({ link, accountId, suffix, onUnlinked, onOpenOther }: LinkedNoteProps) {
  const accounts = useReference().data?.accounts ?? [];
  const unlink = useUnlink();
  const other = accounts.find(({ id }) => id === link.accountId);
  const own = accounts.find(({ id }) => id === accountId);
  const named = (label: string) => (suffix ? `${label} ${suffix}` : undefined);
  let rule = 'A new amount or date changes both sides.';
  if (!link.mirrorsAmount) {
    const reason =
      own?.currency === other?.currency
        ? 'The amounts are not the same'
        : 'The amounts are in two currencies';
    rule = `A new date changes both sides. ${reason}, so each keeps its own.`;
  } else if (link.partId) {
    rule = 'There it is a part of a split, so change the amount there. A new date changes both.';
  }
  return (
    <div className="space-y-2 rounded-lg bg-muted px-3 py-2.5">
      <p className="text-muted-foreground">
        Linked to the transfer in {other?.name ?? 'another account'}. {rule}
      </p>
      <div className="flex flex-wrap gap-2">
        {onOpenOther && (
          <Button
            variant="outline"
            size="sm"
            aria-label={named('Open the other side')}
            onClick={() => onOpenOther(link.transactionId)}
          >
            Open the other side <ArrowRight aria-hidden />
          </Button>
        )}
        <Button
          variant="outline"
          size="sm"
          aria-label={named('Unlink')}
          disabled={unlink.isPending}
          onClick={() => unlink.mutate({ id: link.id, onSaved: onUnlinked })}
        >
          <Unlink aria-hidden /> Unlink
        </Button>
      </div>
    </div>
  );
}
