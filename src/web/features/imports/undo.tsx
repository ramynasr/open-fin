import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import type { ImportBatch, UndoPlan } from '@/shared/imports';
import { ConfirmDialog } from '@/web/components/confirm-dialog';
import { RadioTiles } from '@/web/components/radio-tiles';
import { focusPage } from '@/web/features/accounts/use-kept-focus';
import { plural } from '@/web/lib/plural';
import { nameOf } from './labels';
import { useUndoImport, useUndoPlan } from './queries';

type Edited = 'keep' | 'remove';

/** Asks before an import is undone, and says exactly what that does. */
export function useUndo() {
  const navigate = useNavigate();
  const [edited, setEdited] = useState<Edited>('keep');
  const [asked, setAsked] = useState<{ batch: ImportBatch; plan: UndoPlan }>();
  const [open, setOpen] = useState(false);
  const plan = useUndoPlan();
  const { undo, isPending } = useUndoImport({
    onDone: () => {
      setOpen(false);
      // The button that opened the dialog is gone.
      focusPage();
    },
    // The dialog says what there is now, and asks again.
    onEdited: () => asked && ask(asked.batch),
  });

  function ask(batch: ImportBatch) {
    plan.mutate(batch, {
      onSuccess: (plan) => {
        setAsked({ batch, plan });
        setEdited('keep');
        setOpen(true);
      },
    });
  }

  const later = asked?.plan.blockedBy.at(-1);
  const dialog = asked && (
    <ConfirmDialog
      open={open}
      onOpenChange={setOpen}
      title={later ? 'Undo a later import first' : `Undo ${nameOf(asked.batch)}?`}
      description={
        later
          ? `${nameOf(later)} changed transactions of this import, so it has to be undone first.`
          : describeUndo(asked.plan, edited)
      }
      confirmLabel={later ? 'Open that import' : 'Undo import'}
      destructive={!later}
      pending={isPending}
      onConfirm={() => {
        if (later) {
          setOpen(false);
          const page = {
            to: '/settings/import/$importId',
            params: { importId: later.id },
          } as const;
          void navigate(page).then(focusPage);
        } else {
          const { edited: count, editedPlan: expect } = asked.plan;
          undo({ id: asked.batch.id, json: count > 0 ? { edited, expect } : {} });
        }
      }}
    >
      {!later && asked.plan.edited > 0 && (
        <div className="space-y-2">
          <p>You have changed {plural(asked.plan.edited, 'transaction')} of this import since.</p>
          <GoalLinks {...asked.plan.goalEntries} />
          <RefundLinks count={asked.plan.refunds} />
          <PaymentLinks count={asked.plan.payments} />
          <RadioTiles
            label="Transactions you have changed"
            options={editedOptions}
            value={edited}
            onChange={setEdited}
            className="flex gap-2"
            tileClassName="h-9 rounded-lg border px-3 max-md:h-10 has-checked:border-ring has-checked:bg-accent has-checked:font-medium"
          />
        </div>
      )}
    </ConfirmDialog>
  );
  return { ask, isAsking: plan.isPending, dialog };
}

/** The entries of goals that name transactions the owner is asked about. */
function GoalLinks({ withdrawals, contributions }: UndoPlan['goalEntries']) {
  const count = withdrawals + contributions;
  if (count === 0) return null;
  const which = [
    withdrawals > 0 && plural(withdrawals, 'goal withdrawal'),
    contributions > 0 && plural(contributions, 'goal contribution'),
  ];
  return (
    <p>
      {which.filter(Boolean).join(' and ')} {count === 1 ? 'names' : 'name'} a transaction of this
      import. If you remove it, the goal keeps its amounts and only the link is lost.
    </p>
  );
}

function RefundLinks({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <p>
      {plural(count, 'refund')} {count === 1 ? 'is' : 'are'} linked to a transaction of this import.
      If you remove it, the refund is expected again.
    </p>
  );
}

function PaymentLinks({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <p>
      {plural(count, 'transaction')} of this import {count === 1 ? 'pays' : 'pay'} for a recurring
      series. If you remove {count === 1 ? 'it, what it' : 'them, what they'} paid is due again, and
      Open Fin does not link the same {count === 1 ? 'payment' : 'payments'} by itself.
    </p>
  );
}

const editedOptions = [
  { value: 'keep', label: 'Keep them' },
  { value: 'remove', label: 'Remove them too' },
] as const;

function describeUndo(plan: UndoPlan, choice: Edited): string {
  const gone = plan.removed + (choice === 'remove' ? plan.edited : 0);
  const effects = [
    gone > 0 && `${plural(gone, 'transaction')} will be removed.`,
    plan.restored > 0 &&
      `${plural(plan.restored, 'matched transaction')} will lose what the file filled in, and stay.`,
    plan.deletedAgain > 0 && `${plural(plan.deletedAgain, 'transaction')} will be deleted again.`,
    plan.balances > 0 && `${plural(plan.balances, 'balance')} from the file will be removed.`,
  ];
  const said = effects.filter(Boolean).join(' ') || 'No transaction will be removed.';
  return plan.way ? `${said} ${describeWay(plan.way)}` : said;
}

/** What undoing takes from the saved way to read a file that the import taught something. */
function describeWay(way: NonNullable<UndoPlan['way']>): string {
  const { name, isForgotten, nameBefore, losesName } = way;
  const which = name
    ? `The saved way “${name}” to read a file`
    : 'The saved way to read files like this one';
  if (isForgotten) return `${which} will be forgotten.`;
  const renamed = nameBefore ? `, and be called “${nameBefore}” again` : '';
  return `${which} will lose ${losesName ? 'its name and ' : ''}what this import taught it${renamed}.`;
}
