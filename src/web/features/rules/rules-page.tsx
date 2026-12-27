import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { LayoutList, ListChecks, Play, Plus, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { toast } from 'sonner';
import { toIsoDate } from '@/shared/dates';
import { matchText } from '@/shared/names';
import type { RuleItem } from '@/shared/rules';
import { ConfirmDialog } from '@/web/components/confirm-dialog';
import { type DataColumn, DataTable, type DataTableHandle } from '@/web/components/data-table';
import { useAmountsHidden } from '@/web/components/money';
import { MoveHandle } from '@/web/components/move-handle';
import { PageShell } from '@/web/components/page-shell';
import { EmptyState, ErrorState } from '@/web/components/states';
import { Button } from '@/web/components/ui/button';
import { DropdownMenuSeparator } from '@/web/components/ui/dropdown-menu';
import { Switch } from '@/web/components/ui/switch';
import { formatDate } from '@/web/lib/date-text';
import { plural } from '@/web/lib/plural';
import { useKeptFocus } from '../accounts/use-kept-focus';
import { useDialogs } from '../records/changes';
import { ListSearch, NoMatches, SearchNote } from '../records/list-search';
import { RowAction, RowMenu } from '../records/parts';
import { type Lookup, useLookup } from '../transactions/lookup';
import { transactionQuery } from '../transactions/queries';
import { rulesQuery, useDeleteRule, useRuleOrder, useSwitchRule } from './queries';
import { RuleDialog } from './rule-dialog';
import { RunDialog } from './run-dialog';
import { TemplatesDialog } from './templates-dialog';
import { type RuleValues, valuesLike } from './values';
import { describeActions, problemTexts, ruleTitle, sayConditions, searchTexts } from './words';

type Dialog =
  | { kind: 'form'; rule?: RuleItem; start?: Partial<RuleValues> }
  | { kind: 'run'; rule?: RuleItem }
  | { kind: 'templates' }
  | { kind: 'delete'; rule: RuleItem };

const keyHelp = 'O turns a rule on or off, and M opens a menu of actions.';
const moveHelp =
  'V takes hold of the rule: the arrow keys, Home and End then move it, and Escape lets go.';

const noRules: RuleItem[] = [];

/** Pixels kept free below a new rule, for the message that says so: it would cover the last one. */
const messageRoom = 112;

export function RulesPage() {
  const { data, error, isPending, isFetching, refetch } = useQuery(rulesQuery);
  const { rules, place, save, hold } = useRuleOrder(data ?? noRules);
  const lookup = useLookup();
  const { mutate: turn } = useSwitchRule();
  const { shown, key, open: openDialog, props } = useDialogs<Dialog>();
  const remove = useDeleteRule(() => props.onOpenChange(false));
  const [announcement, setAnnouncement] = useState('');
  const [search, setSearch] = useState('');
  /** The rule that was added last, until the owner goes on to something else. */
  const [addedId, setAddedId] = useState<string | null>(null);

  /** Counts what is opened and asked for, so that a late answer can tell it is late. */
  const asks = useRef(0);
  const forget = useCallback(() => {
    asks.current += 1;
  }, []);
  // Whoever has left the page has no use for an answer, nor for what went wrong with it.
  useEffect(() => forget, [forget]);

  function open(dialog: Dialog) {
    forget();
    setAddedId(null);
    openDialog(dialog);
  }

  function handleSearch(text: string) {
    setAddedId(null);
    setSearch(text);
  }

  function handleAdded(id: string) {
    // It would be out of sight, or without the rules around it.
    setSearch('');
    setAddedId(id);
  }

  const wanted = matchText(search);
  const isSearching = wanted !== '';
  const found = useMemo(
    () =>
      wanted === ''
        ? rules
        : rules.filter((rule) =>
            searchTexts(rule, lookup).some((text) => matchText(text).includes(wanted)),
          ),
    [rules, lookup, wanted],
  );

  // A link to a rule, or to a new one like a transaction, opens the form once and leaves the address
  // of the page itself.
  const { rule: linkedId, like } = useSearch({ from: '/settings/rules' });
  const navigate = useNavigate();
  const client = useQueryClient();
  // The list from before the rule was made or changed may still be there while it loads again.
  const isReady = !isFetching && !isPending && lookup.categories.size > 0;
  const forgetLink = useEffectEvent(() => void navigate({ to: '/settings/rules', replace: true }));
  const openLinked = useEffectEvent(async () => {
    if (props.open) return;
    if (!like) {
      const linked = data?.find(({ id }) => id === linkedId);
      return linked ? open({ kind: 'form', rule: linked }) : forgetLink();
    }
    forget();
    const asked = asks.current;
    try {
      const row = await client.fetchQuery(transactionQuery(like));
      if (asks.current === asked) open({ kind: 'form', start: valuesLike(row) });
    } catch (error) {
      if (asks.current !== asked) return;
      toast.error((error as Error).message);
      forgetLink();
    }
  });
  useEffect(() => {
    if ((linkedId || like) && isReady) void openLinked();
  }, [linkedId, like, isReady]);
  // It has done its work, or whoever opened something else meanwhile keeps that.
  const hasLink = !!(linkedId || like);
  useEffect(() => {
    if (hasLink && props.open) forgetLink();
  }, [hasLink, props.open]);

  const box = useRef<HTMLElement>(null);
  const table = useRef<DataTableHandle>(null);
  const searchField = useRef<HTMLInputElement>(null);
  // The table goes with the last rule that is shown, and the search with the last one there is.
  const restingPlace = () =>
    box.current?.querySelector<HTMLElement>('[role=grid]') ?? searchField.current ?? box.current;
  const keepsFocus = useKeptFocus(found, restingPlace);
  const addButton = useRef<HTMLButtonElement>(null);
  const runButton = useRef<HTMLButtonElement>(null);
  const templatesButton = useRef<HTMLButtonElement>(null);

  const isAddedShown = !props.open && found.some(({ id }) => id === addedId);
  const showAdded = useEffectEvent(() => {
    if (addedId) table.current?.showRow(addedId, messageRoom);
  });
  useEffect(() => {
    if (isAddedShown) showAdded();
  }, [isAddedShown]);

  function renderActions(rule: RuleItem) {
    const name = ruleTitle(rule, lookup);
    const position = rules.indexOf(rule);
    const placeAt = (to: number) => {
      if (to === -1 || to === position) return;
      place(rule.id, to);
      setAnnouncement(`${name} is now ${to + 1} of ${rules.length}`);
    };
    const sendTo = (to: number) => {
      // Drawn at once, as the order on screen is what is saved, and the row is shown where it is by then.
      flushSync(() => placeAt(to));
      save(rule);
      table.current?.showRow(rule.id);
    };
    return (
      // Side by side they fit the column, also as high as a finger needs them.
      <span className="flex justify-end sm:pointer-coarse:*:w-8 sm:pointer-coarse:*:min-w-8">
        {rules.length > 1 && !isSearching && (
          <MoveHandle
            name={name}
            shortcut="V"
            position={position}
            count={rules.length}
            onPlace={placeAt}
            onPlaceAt={(rowId) => placeAt(rules.findIndex(({ id }) => id === rowId))}
            onSave={() => save(rule)}
            onGrab={() => {
              const putBack = hold();
              return () => {
                putBack();
                setAnnouncement(`${name} is back in its place`);
              };
            }}
          />
        )}
        <RowMenu name={name} shortcut="M">
          <RowAction onClick={() => open({ kind: 'form', rule })}>Edit…</RowAction>
          <RowAction disabled={!rule.conditions} onClick={() => open({ kind: 'run', rule })}>
            Run on transactions so far…
          </RowAction>
          <DropdownMenuSeparator />
          <RowAction disabled={isSearching || position === 0} onClick={() => sendTo(0)}>
            Move to top
          </RowAction>
          <RowAction
            disabled={isSearching || position === rules.length - 1}
            onClick={() => sendTo(rules.length - 1)}
          >
            Move to bottom
          </RowAction>
          <DropdownMenuSeparator />
          <RowAction variant="destructive" onClick={() => open({ kind: 'delete', rule })}>
            Delete…
          </RowAction>
        </RowMenu>
      </span>
    );
  }

  const renderSwitch = (rule: RuleItem) => (
    <Switch
      aria-label={`Use ${ruleTitle(rule, lookup)}`}
      // Like everything in the table it has a key, and is no Tab stop.
      tabIndex={-1}
      aria-keyshortcuts="O"
      checked={rule.enabled}
      disabled={!rule.conditions}
      onCheckedChange={(enabled) => turn({ rule, enabled })}
    />
  );

  // The actions know the place of each rule, so the columns change with the rules.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  const columns = useMemo(
    (): DataColumn<RuleItem>[] => [
      { id: 'rule', header: 'Rule', cell: (rule) => <RuleCell rule={rule} lookup={lookup} /> },
      {
        id: 'does',
        header: 'What it does',
        cell: (rule) => <Does rule={rule} lookup={lookup} />,
      },
      { id: 'used', header: 'Used', width: 120, cell: (rule) => <Used rule={rule} /> },
      { id: 'enabled', header: 'On', width: 60, cell: renderSwitch },
      { id: 'actions', header: 'Actions', width: 84, align: 'end', cell: renderActions },
    ],
    [rules, lookup, isSearching],
  );
  const help = isSearching ? keyHelp : `${keyHelp} ${moveHelp}`;

  const add = (
    <>
      <Button ref={templatesButton} variant="outline" onClick={() => open({ kind: 'templates' })}>
        <LayoutList />
        Add from templates…
      </Button>
      <Button ref={addButton} onClick={() => open({ kind: 'form' })}>
        <Plus />
        Add rule
      </Button>
    </>
  );

  return (
    <PageShell
      title="Rules"
      description="They file what you import, from the top down. For each thing to change, the first rule that fits decides."
      actions={
        rules.length > 0 && (
          <>
            <Button
              ref={runButton}
              variant="outline"
              disabled={!rules.some(({ enabled, conditions }) => enabled && conditions)}
              onClick={() => open({ kind: 'run' })}
            >
              <Play />
              Run all rules…
            </Button>
            {add}
          </>
        )
      }
    >
      <section
        ref={box}
        tabIndex={-1}
        aria-label="Your rules"
        className="outline-none"
        style={{ paddingBottom: addedId ? messageRoom : undefined }}
        {...keepsFocus}
      >
        <DataTable
          ref={table}
          label="Rules"
          rows={found}
          columns={columns}
          getRowId={({ id }) => id}
          getRowLabel={(rule) => ruleTitle(rule, lookup)}
          density="comfortable"
          keyHelp={help}
          cardKeyHelp={help}
          // Every rule shows at once, so the page scrolls and not the table.
          className="max-h-none overscroll-auto"
          toolbar={
            rules.length > 0 && (
              <>
                <ListSearch ref={searchField} what="rules" value={search} onChange={handleSearch} />
                <SearchNote
                  found={isSearching ? found.length : null}
                  of={plural(rules.length, 'rule')}
                />
              </>
            )
          }
          loading={isPending}
          error={
            error &&
            !data && (
              <ErrorState
                title="Your rules could not load"
                description={error.message}
                onRetry={() => void refetch()}
              />
            )
          }
          empty={
            rules.length > 0 ? (
              <NoMatches
                noun="rule"
                search={search}
                onClear={() => handleSearch('')}
                field={searchField}
              />
            ) : (
              <EmptyState
                icon={ListChecks}
                title="No rules yet"
                description="A rule gives transactions their category, payee or tags as you import them. Start here, with templates for what banks often write, or with “Create rule” in the menu of a transaction."
                action={<div className="flex flex-wrap gap-2">{add}</div>}
              />
            )
          }
          onRowActivate={(rule) => open({ kind: 'form', rule })}
          renderCard={(rule) => (
            <div className="space-y-1.5">
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <RuleCell rule={rule} lookup={lookup} />
                </div>
                {renderSwitch(rule)}
              </div>
              <div className="flex items-center gap-2">
                <div className="min-w-0 flex-1 text-xs">
                  <Does rule={rule} lookup={lookup} />
                  <Used rule={rule} />
                </div>
                {renderActions(rule)}
              </div>
            </div>
          )}
        />
      </section>
      <output className="sr-only">{announcement}</output>
      {shown?.kind === 'form' && (
        <RuleDialog
          key={key}
          rule={shown.rule}
          start={shown.start}
          onAdded={handleAdded}
          {...props}
          // Another button by then, when this was the first rule.
          finalFocus={shown.rule || addedId ? restingPlace : () => addButton.current}
        />
      )}
      {shown?.kind === 'run' && (
        <RunDialog
          key={key}
          rule={shown.rule}
          finalFocus={shown.rule ? restingPlace : () => runButton.current}
          {...props}
        />
      )}
      {shown?.kind === 'templates' && (
        <TemplatesDialog
          key={key}
          rules={rules}
          onAdded={handleAdded}
          {...props}
          finalFocus={addedId ? restingPlace : () => templatesButton.current}
        />
      )}
      {shown?.kind === 'delete' && (
        <ConfirmDialog
          key={key}
          {...props}
          title={`Delete “${ruleTitle(shown.rule, lookup)}”?`}
          description="What it has changed so far stays as it is."
          confirmLabel="Delete rule"
          destructive
          pending={remove.isPending}
          // When the last match is gone, the table puts the focus on “Clear the search”, and this moves
          // it on to the search itself.
          finalFocus={restingPlace}
          onConfirm={() =>
            remove.mutate({ id: shown.rule.id, title: `“${ruleTitle(shown.rule, lookup)}”` })
          }
        />
      )}
    </PageShell>
  );
}

interface PartProps {
  rule: RuleItem;
  lookup: Lookup;
}

function RuleCell({ rule, lookup }: PartProps) {
  const { conditions, problems } = rule;
  const isHidden = useAmountsHidden();
  const when = conditions && sayConditions(conditions, lookup, isHidden);
  const problem = problems.map((name) => problemTexts[name]).join(' ');
  return (
    <div className="wrap-anywhere md:py-1.5">
      <span className="block truncate font-medium">{ruleTitle(rule, lookup)}</span>
      {problem ? (
        <span className="flex items-center gap-1.5 text-xs text-destructive" title={problem}>
          <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
          <span className="whitespace-normal">{problem}</span>
        </span>
      ) : (
        <span
          className="line-clamp-2 text-xs whitespace-normal text-muted-foreground max-md:line-clamp-none"
          title={when ?? undefined}
        >
          {when}
        </span>
      )}
    </div>
  );
}

function Does({ rule: { actions, stopProcessing }, lookup }: PartProps) {
  if (!actions) return null;
  const texts = [
    ...describeActions(actions, lookup),
    ...(stopProcessing ? ['Stop here for the rules below'] : []),
  ].join(' · ');
  const category = lookup.categories.get(actions.categoryId ?? '');
  return (
    <>
      <span
        className="line-clamp-2 whitespace-normal wrap-anywhere max-md:line-clamp-none"
        title={texts}
      >
        {texts}
      </span>
      {category?.hidden && (
        <span className="block text-xs whitespace-normal wrap-anywhere text-muted-foreground">
          {category.name} is a hidden category
        </span>
      )}
    </>
  );
}

function Used({ rule: { matchCount, lastMatchedAt } }: { rule: RuleItem }) {
  if (matchCount === 0 || !lastMatchedAt) {
    return <span className="text-muted-foreground">Not yet</span>;
  }
  return (
    <span className="md:block">
      {matchCount.toLocaleString('en-CA')} {matchCount === 1 ? 'time' : 'times'}
      <span className="text-muted-foreground max-md:before:content-[',_last_'] md:block md:text-xs">
        {formatDate(toIsoDate(new Date(lastMatchedAt)))}
      </span>
    </span>
  );
}
