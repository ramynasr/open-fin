import { type ReactNode, useRef } from 'react';
import type { Currency } from '@/shared/money';
import type { PlannedRow } from '@/shared/plan';
import type { MonthPlan } from '@/shared/plan-api';
import { ConfirmDialog } from '@/web/components/confirm-dialog';
import { Money } from '@/web/components/money';
import { useDialogs } from '@/web/features/records/changes';
import { formatMonth } from '@/web/lib/date-text';
import { ItemForm, ItemMonthForm, type PlanDialogProps, type VersionedRow } from './item-forms';
import { findPlace, itemPlace } from './kept-place';
import { EstimateForm, IncomeForm } from './month-forms';
import { usePlanChange, whyRefused } from './queries';

type Asked =
  | { name: 'add' }
  | { name: 'edit' | 'month' | 'remove'; row: VersionedRow }
  | { name: 'income' | 'estimate'; plan: MonthPlan };
/** What a dialog is about. The month on the page can change while it is open, by the Back button. */
type Shown = Asked & { month: string; currency: Currency };
export type Ask = (asked: Asked) => void;

interface Options {
  month: string;
  currency: Currency;
  nameOf: (row: PlannedRow) => string;
  /** Takes the focus when what opened the dialog is gone from the page. */
  restingPlace: () => HTMLElement | null;
}

/** The dialogs of the page. Show `dialogs` once on it. */
export function usePlanDialogs({ month, currency, nameOf, restingPlace }: Options): {
  ask: Ask;
  dialogs: ReactNode;
} {
  const { shown, key, open, props } = useDialogs<Shown>();
  const opener = useRef<Element | null>(null);
  const ask: Ask = (asked) => {
    opener.current = document.activeElement;
    open({ ...asked, month, currency });
  };
  /** A change makes another row of an item, whose menu is then another button. */
  const finalFocus = () => {
    if (shown && 'row' in shown) {
      const { id, categoryId } = shown.row;
      return (
        document.getElementById(menuId(id)) ?? findPlace(itemPlace(categoryId)) ?? restingPlace()
      );
    }
    return opener.current?.isConnected ? null : restingPlace();
  };
  function draw() {
    if (!shown) return null;
    const dialog = { ...props, month: shown.month, currency: shown.currency, finalFocus };
    switch (shown.name) {
      case 'add':
        return <ItemForm key={key} {...dialog} nameOf={nameOf} />;
      case 'edit':
        return <ItemForm key={key} {...dialog} row={shown.row} nameOf={nameOf} />;
      case 'month':
        return <ItemMonthForm key={key} {...dialog} row={shown.row} nameOf={nameOf} />;
      case 'remove':
        return <RemoveDialog key={key} {...dialog} row={shown.row} name={nameOf(shown.row)} />;
      case 'income':
        return <IncomeForm key={key} {...dialog} plan={shown.plan} />;
      case 'estimate':
        return <EstimateForm key={key} {...dialog} plan={shown.plan} />;
    }
  }
  return { ask, dialogs: draw() };
}

export const menuId = (id: string) => `plan-item-${id}`;

function RemoveDialog({
  row: { id, version, once, rolloverIn },
  name,
  month,
  currency,
  ...dialog
}: PlanDialogProps & { row: VersionedRow; name: string }) {
  const remove = usePlanChange(() => dialog.onOpenChange(false));
  return (
    <ConfirmDialog
      {...dialog}
      title={`Take ${name} out of the plan?`}
      description={
        <>
          {once
            ? `It was planned for ${formatMonth(month)} only.`
            : `It goes from ${formatMonth(month)} on. The months before stay as they are.`}{' '}
          Your transactions stay, and count as other spending.
          {rolloverIn < 0 && (
            <>
              {' '}
              The <Money amount={0 - rolloverIn} currency={currency} /> that it was over before then
              counts in no month.
            </>
          )}
          {remove.error && (
            <span role="alert" className="mt-2 block text-destructive">
              {whyRefused(remove.error)}
            </span>
          )}
        </>
      }
      confirmLabel="Take out"
      destructive
      pending={remove.isPending}
      onConfirm={() =>
        remove.mutate({
          ...{ kind: 'end', id, month, version },
          ...{ done: `${name} is out of the plan`, failed: `${name} is still in the plan` },
        })
      }
    />
  );
}
