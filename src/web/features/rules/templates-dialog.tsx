import { useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import type { RuleTemplate, TemplateKey } from '@/shared/rule-templates';
import { payeeIn, type RuleItem } from '@/shared/rules';
import { FormDialog } from '@/web/components/form-dialog';
import { useAmountsHidden } from '@/web/components/money';
import { ErrorState, LoadingState } from '@/web/components/states';
import { Badge } from '@/web/components/ui/badge';
import { Checkbox } from '@/web/components/ui/checkbox';
import { plural } from '@/web/lib/plural';
import type { DialogProps } from '../records/changes';
import { type Lookup, useLookup } from '../transactions/lookup';
import { countTransactions, templatesQuery, useAddTemplates } from './queries';
import { describeActions, ruleTitle, sayConditions } from './words';

/** Offers ready-made rules for texts that many banks write. Give it another `key` each time it opens. */
export function TemplatesDialog({
  rules,
  open,
  onOpenChange,
  onAdded,
  finalFocus,
}: DialogProps & {
  rules: RuleItem[];
  /** They are stored, and in the list. Gets the topmost one. */
  onAdded: (id: string) => void;
  finalFocus: () => HTMLElement | null | false;
}) {
  const lookup = useLookup();
  const { data, error, isFetching, refetch } = useQuery({ ...templatesQuery, enabled: open });
  const [picked, setPicked] = useState<TemplateKey[]>([]);
  const add = useAddTemplates();
  // One may have become a rule in another window since it was picked.
  const keys = (data ?? [])
    .filter(({ key, ruleId }) => ruleId === null && picked.includes(key))
    .map(({ key }) => key);

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      variant="sheet"
      size="md"
      finalFocus={finalFocus}
      title="Add from templates"
      description="Ready-made rules for texts that many Canadian banks write. They go below the rules you have, and are yours to edit or delete. Adding them changes no transaction so far."
      onSubmit={() =>
        add.mutate(keys, {
          onSuccess([first]) {
            if (first) onAdded(first.id);
            onOpenChange(false);
          },
        })
      }
      submitLabel={keys.length > 0 ? `Add ${plural(keys.length, 'rule')}` : 'Add rules'}
      submitDisabled={keys.length === 0}
      pending={add.isPending}
      errors={add.error ? [add.error.message] : []}
    >
      {data ? (
        <ul aria-label="Templates" className="divide-y rounded-lg border">
          {data.map((template) => (
            <Template
              key={template.key}
              {...{ template, lookup }}
              rule={rules.find(({ id }) => id === template.ruleId)}
              checked={keys.includes(template.key)}
              onChange={(isPicked) =>
                setPicked((before) =>
                  isPicked
                    ? [...before, template.key]
                    : before.filter((key) => key !== template.key),
                )
              }
            />
          ))}
        </ul>
      ) : error && !isFetching ? (
        <ErrorState
          title="The templates could not load"
          description={error.message}
          onRetry={() => void refetch()}
        />
      ) : (
        <LoadingState label="Loading the templates" />
      )}
    </FormDialog>
  );
}

const reasons = {
  gone: (name: string) => `You have no category “${name}”`,
  hidden: (name: string) => `Your category “${name}” is hidden`,
};

function Template({
  template: { name, example, conditions, actions, leftOut, matched, payees, ruleId },
  rule,
  lookup,
  checked,
  onChange,
}: {
  template: RuleTemplate;
  /** The rule it has become, once the list has it. */
  rule?: RuleItem;
  lookup: Lookup;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  const isHidden = useAmountsHidden();
  const isAdded = ruleId !== null;
  const payee = actions.payeeFromText && payeeIn(conditions, example);
  return (
    <li className="flex items-start gap-3 px-3 py-3">
      {/* It keeps its place, so that the names stay below each other. */}
      <span className="flex w-4 shrink-0 pt-0.5">
        {!isAdded && (
          <Checkbox
            id={id}
            checked={checked}
            onCheckedChange={onChange}
            aria-describedby={`${id}about`}
          />
        )}
      </span>
      <div className="min-w-0 flex-1 space-y-1 wrap-anywhere">
        <div className="flex items-start justify-between gap-2">
          {isAdded ? (
            <span className="font-medium">{name}</span>
          ) : (
            <label htmlFor={id} className="font-medium">
              {name}
            </label>
          )}
          {isAdded && <Badge variant="secondary">Added</Badge>}
        </div>
        <div id={`${id}about`} className="space-y-1 text-xs text-muted-foreground">
          <p className="text-sm text-foreground">{describeActions(actions, lookup).join(' · ')}</p>
          {!isAdded && leftOut && (
            <p>{`${reasons[leftOut.why](leftOut.name)}, so the rule gives none. You can choose one in the rule.`}</p>
          )}
          <p>{sayConditions(conditions, lookup, isHidden)}</p>
          <p>{`For example: ${example}${payee ? ` gives the payee “${payee}”` : ''}`}</p>
          {isAdded ? (
            rule && <p>{`Your rule “${ruleTitle(rule, lookup)}” looks for this.`}</p>
          ) : (
            <>
              <p className="font-medium">
                {matched === null
                  ? 'It would take too long to count what it finds.'
                  : matched === 0
                    ? 'Finds no transaction so far'
                    : `Finds ${countTransactions(matched)} so far`}
              </p>
              {payees.length > 0 && (
                <p>Payees it takes from them, for example: {payees.join(', ')}</p>
              )}
            </>
          )}
        </div>
      </div>
    </li>
  );
}
