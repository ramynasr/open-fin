import { Ellipsis } from 'lucide-react';
import { useRef } from 'react';
import type { Goal, GoalEntry } from '@/shared/goals';
import { ConfirmDialog } from '@/web/components/confirm-dialog';
import { Money } from '@/web/components/money';
import { Button } from '@/web/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/web/components/ui/dropdown-menu';
import { api, send } from '@/web/lib/api';
import { findPage } from '../accounts/use-kept-focus';
import { useDialogs } from '../records/changes';
import { EntryForm } from './entry-form';
import { type DialogState, GoalForm } from './goal-form';
import { useGoalChange, useGoalStatus } from './queries';

type Asked =
  | { name: 'add' }
  | { name: 'edit' | 'contribute' | 'withdraw' | 'complete' | 'delete'; goal: Goal }
  | { name: 'entry'; goal: Goal; entry: GoalEntry };
export type AskGoal = (asked: Asked) => void;

export const menuId = (goalId: string) => `goal-actions-${goalId}`;

/**
 * The dialogs of a page about goals, drawn once and outside its lists. `onDeleted` leaves a page about
 * the goal, before that page would ask for it again.
 */
export function useGoalDialogs(onDeleted?: () => Promise<void>) {
  const { shown, key, open, props } = useDialogs<Asked>();
  const opener = useRef<Element>(null);
  const ask: AskGoal = (asked) => {
    opener.current = document.activeElement;
    open(asked);
  };
  /** An item of a menu is gone by then, and so may be a goal that moved to another list. */
  const finalFocus = () => {
    const { current } = opener;
    if (current instanceof HTMLElement && current.isConnected && !current.closest('[role=menu]')) {
      return current;
    }
    const menu = shown && 'goal' in shown && document.getElementById(menuId(shown.goal.id));
    return menu || findPage();
  };
  const dialog = { ...props, finalFocus };
  const dialogs = shown && (
    <AskedDialog key={key} {...dialog} asked={shown} onDeleted={onDeleted} />
  );
  return { ask, dialogs };
}

interface AskedDialogProps extends DialogState {
  asked: Asked;
  onDeleted?: () => Promise<void>;
}

function AskedDialog({ asked, onDeleted, ...dialog }: AskedDialogProps) {
  if (asked.name === 'add') return <GoalForm {...dialog} />;
  const { goal } = asked;
  switch (asked.name) {
    case 'edit':
      return <GoalForm goal={goal} {...dialog} />;
    case 'contribute':
    case 'withdraw':
      return <EntryForm goal={goal} way={asked.name} {...dialog} />;
    case 'entry': {
      const { entry } = asked;
      const isOut = entry.kind === 'withdraw_spent' || entry.kind === 'withdraw_released';
      const way = isOut ? 'withdraw' : 'contribute';
      return <EntryForm goal={goal} way={way} entry={entry} {...dialog} />;
    }
    case 'complete':
      return <CompleteDialog goal={goal} {...dialog} />;
    case 'delete':
      return <DeleteDialog goal={goal} onDeleted={onDeleted} {...dialog} />;
  }
}

function CompleteDialog({ goal, ...dialog }: DialogState & { goal: Goal }) {
  const { name, currency, saved, left, setAside } = goal;
  const change = useGoalStatus(goal);
  return (
    <ConfirmDialog
      {...dialog}
      title={`Complete ${name}?`}
      description={
        <>
          <Money amount={saved} currency={currency} /> is saved
          {left > 0 && (
            <>
              , <Money amount={left} currency={currency} /> short of its target
            </>
          )}
          .{' '}
          {setAside > 0 && (
            <>
              <Money amount={setAside} currency={currency} /> stays set aside until you withdraw it.{' '}
            </>
          )}
          You can reopen it at any time.
        </>
      }
      confirmLabel="Complete goal"
      pending={change.isPending}
      onConfirm={() => change.mutate('completed', { onSettled: () => dialog.onOpenChange(false) })}
    />
  );
}

function DeleteDialog({
  goal: { id: goalId, name, currency, setAside },
  onDeleted,
  ...dialog
}: DialogState & { goal: Goal; onDeleted?: () => Promise<void> }) {
  const remove = useGoalChange(async () => {
    dialog.onOpenChange(false);
    await onDeleted?.();
  });
  return (
    <ConfirmDialog
      {...dialog}
      title={`Delete ${name}?`}
      description={
        <>
          This removes the goal for good, with every contribution and withdrawal.{' '}
          {setAside > 0 && (
            <>
              <Money amount={setAside} currency={currency} /> is no longer set aside.{' '}
            </>
          )}
          Your accounts and transactions stay as they are. To keep the record, complete or archive
          it instead.
          {remove.error && (
            <span role="alert" className="block text-destructive">
              {remove.error.message}
            </span>
          )}
        </>
      }
      confirmLabel="Delete goal"
      destructive
      typeToConfirm={name}
      pending={remove.isPending}
      onConfirm={() =>
        remove.mutate(() => send(api.goals[':goalId'].$delete({ param: { goalId } })))
      }
    />
  );
}

/** What can be done to a goal besides contributing, which has its own button. */
export function GoalMenu({ goal, onAsk }: { goal: Goal; onAsk: AskGoal }) {
  const change = useGoalStatus(goal);
  const { id, name, status, setAside } = goal;
  const isArchived = status === 'archived';
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        id={menuId(id)}
        render={
          <Button
            variant="ghost"
            size="icon"
            className="max-md:size-11"
            aria-label={`Actions for ${name}`}
          />
        }
      >
        <Ellipsis />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44 max-md:[&_[role^=menuitem]]:min-h-10">
        {!isArchived && (
          <>
            <DropdownMenuItem
              disabled={setAside === 0}
              onClick={() => onAsk({ name: 'withdraw', goal })}
            >
              Withdraw…
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => onAsk({ name: 'edit', goal })}>Edit…</DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        {status === 'active' ? (
          <DropdownMenuItem onClick={() => onAsk({ name: 'complete', goal })}>
            Complete…
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem onClick={() => change.mutate('active')}>Reopen</DropdownMenuItem>
        )}
        {!isArchived && (
          <DropdownMenuItem onClick={() => change.mutate('archived')}>Archive</DropdownMenuItem>
        )}
        <DropdownMenuItem variant="destructive" onClick={() => onAsk({ name: 'delete', goal })}>
          Delete…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
