import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Flag, Plus } from 'lucide-react';
import { type FocusEvent, type ReactNode, useId, useRef, useState } from 'react';
import type { Goal } from '@/shared/goals';
import { formatMoney } from '@/shared/money';
import { hiddenAmount, Money, useAmountsHidden } from '@/web/components/money';
import { PageShell } from '@/web/components/page-shell';
import { ProgressBar } from '@/web/components/progress-bar';
import { EmptyState, ErrorState, LoadingState } from '@/web/components/states';
import { Button } from '@/web/components/ui/button';
import { Label } from '@/web/components/ui/label';
import { Switch } from '@/web/components/ui/switch';
import { findPage, useKeptFocus } from '../accounts/use-kept-focus';
import { GoalBadge, Outlook } from './goal-text';
import { goalsQuery } from './queries';
import { type AskGoal, GoalMenu, menuId, useGoalDialogs } from './use-goal-dialogs';

export function GoalsPage() {
  const { data, error, refetch } = useQuery(goalsQuery);
  const [showArchived, setShowArchived] = useState(false);
  const { ask, dialogs } = useGoalDialogs();
  const switchId = useId();
  const goals = data?.goals ?? [];
  // A goal that is reopened or archived moves to another list, and its button is made anew there.
  const lastMenu = useRef('');
  const keepsFocus = useKeptFocus(
    goals,
    () => document.getElementById(lastMenu.current) ?? findPage(),
  );
  const listProps = {
    ...keepsFocus,
    onFocus({ target }: FocusEvent) {
      keepsFocus.onFocus();
      if (target.id.startsWith(menuId(''))) lastMenu.current = target.id;
    },
  };
  const having = (status: Goal['status']) => goals.filter((goal) => goal.status === status);
  const [active, completed, archived] = [having('active'), having('completed'), having('archived')];
  const add = (
    <Button onClick={() => ask({ name: 'add' })}>
      <Plus />
      Add goal
    </Button>
  );

  return (
    <PageShell
      title="Goals"
      description="What you are saving for, and how close you are."
      actions={goals.length > 0 && add}
    >
      {!data ? (
        error ? (
          <ErrorState
            title="Your goals could not load"
            description={error.message}
            onRetry={() => void refetch()}
          />
        ) : (
          <LoadingState label="Loading your goals" />
        )
      ) : goals.length === 0 ? (
        <EmptyState
          icon={Flag}
          title="No goals yet"
          description="Set a part of an account aside for something. The money stays where it is, and you see what is left to spend."
          action={add}
        />
      ) : (
        <div className="space-y-8" {...listProps}>
          <GoalGrid title="Saving for" goals={active} onAsk={ask}>
            Nothing right now. Add a goal, or reopen one below.
          </GoalGrid>
          {completed.length > 0 && <GoalGrid title="Completed" goals={completed} onAsk={ask} />}
          {archived.length > 0 && (
            <div className="flex min-h-8 items-center gap-2">
              <Switch id={switchId} checked={showArchived} onCheckedChange={setShowArchived} />
              <Label htmlFor={switchId}>Show archived ({archived.length})</Label>
            </div>
          )}
          {showArchived && archived.length > 0 && (
            <GoalGrid title="Archived" goals={archived} onAsk={ask} />
          )}
        </div>
      )}
      {dialogs}
    </PageShell>
  );
}

interface GoalGridProps {
  title: string;
  goals: Goal[];
  onAsk: AskGoal;
  /** Said when there are none. */
  children?: ReactNode;
}

function GoalGrid({ title, goals, onAsk, children }: GoalGridProps) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="space-y-3">
      <h2 id={headingId} className="text-base">
        {title}
      </h2>
      {goals.length === 0 ? (
        <p className="text-muted-foreground">{children}</p>
      ) : (
        <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {goals.map((goal) => (
            <GoalTile key={goal.id} goal={goal} onAsk={onAsk} />
          ))}
        </ul>
      )}
    </section>
  );
}

function GoalTile({ goal, onAsk }: { goal: Goal; onAsk: AskGoal }) {
  const { id, name, currency, setAside, spent, status } = goal;
  return (
    <li aria-label={name} className="flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4">
      <div className="flex items-start gap-2">
        <div className="mr-auto min-w-0 space-y-1.5">
          <h3 className="flex text-base">
            <Link
              to="/goals/$goalId"
              params={{ goalId: id }}
              className="tap-text min-w-0 truncate rounded-sm outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            >
              {name}
            </Link>
          </h3>
          <GoalBadge goal={goal} />
        </div>
        <GoalMenu goal={goal} onAsk={onAsk} />
      </div>
      <GoalProgress goal={goal} />
      <p className="text-muted-foreground">
        <Outlook goal={goal} />
      </p>
      <div className="mt-auto flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="text-muted-foreground">
          <Money amount={setAside} currency={currency} className="text-foreground" /> set aside
          {spent > 0 && (
            <>
              , <Money amount={spent} currency={currency} className="text-foreground" /> spent
            </>
          )}
        </p>
        {status === 'active' && (
          <Button variant="outline" onClick={() => onAsk({ name: 'contribute', goal })}>
            Contribute
            <span className="sr-only"> to {name}</span>
          </Button>
        )}
      </div>
      <ShortNote goal={goal} />
    </li>
  );
}

export function GoalProgress({ goal, label = 'Saved' }: { goal: Goal; label?: string }) {
  const { saved, targetAmount, currency } = goal;
  const isHidden = useAmountsHidden();
  return (
    <ProgressBar
      label={label}
      kind="goal"
      value={saved}
      target={targetAmount}
      formatValue={(amount) => (isHidden ? hiddenAmount : formatMoney(amount, currency))}
    />
  );
}

/** Says that an account the goal has money in holds less than was set aside there. */
export function ShortNote({ goal: { accounts, currency } }: { goal: Goal }) {
  const short = accounts.filter(({ setAside, available }) => setAside > 0 && available < 0);
  if (short.length === 0) return null;
  const missing = short.reduce((sum, { available }) => sum - available, 0);
  return (
    <p role="note" className="rounded-lg border border-destructive/50 px-3 py-2">
      The money is no longer all there:{' '}
      {short.length === 1 ? 'its account holds' : 'its accounts hold'}{' '}
      <Money amount={missing} currency={currency} className="font-medium" /> less than is set aside.
    </p>
  );
}
