import { useState } from 'react';
import type { RuleItem } from '@/shared/rules';
import { FormDialog } from '@/web/components/form-dialog';
import type { DialogProps } from '../records/changes';
import { useLookup } from '../transactions/lookup';
import { OutdatedNote, OverwriteSwitch, PreviewPanel, useRulePreview } from './preview';
import { countTransactions, isOutdated, useApplyRules } from './queries';
import { ruleTitle } from './words';

/** Runs one rule, or all that are on, over the transactions there are, once it is shown what for. */
export function RunDialog({
  rule,
  rules,
  open,
  onOpenChange,
}: DialogProps & { rule?: RuleItem; rules: RuleItem[] }) {
  const lookup = useLookup();
  const [overwriteManual, setOverwriteManual] = useState(false);
  const run = { ruleId: rule?.id, overwriteManual };
  const preview = useRulePreview(open ? run : null);
  const apply = useApplyRules();
  const { current } = preview;
  const needsPreview = isOutdated(apply.error);
  const changed = current?.changed ?? 0;
  const nameOf = (id: string) => {
    const found = rules.find((other) => other.id === id);
    return found && `“${ruleTitle(found, lookup)}”`;
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title={rule ? `Run ${nameOf(rule.id) ?? 'this rule'}` : 'Run all rules'}
      description={
        rule
          ? 'It changes the transactions so far that it finds. Rules above it still go first.'
          : 'They change the transactions so far. Rules that are off do not run, and for each thing to change the topmost rule decides. Each rule sees a transaction as it was before the run, so a second run can find more to change.'
      }
      onSubmit={() => {
        // A new preview is on its way since the refusal. It shows once it is asked for.
        if (needsPreview) apply.reset();
        else if (current) {
          const json = { ...run, token: current.token };
          apply.mutate(json, { onSuccess: () => onOpenChange(false) });
        }
      }}
      submitLabel={
        needsPreview
          ? 'Preview again'
          : changed > 0
            ? `Change ${countTransactions(changed)}`
            : current
              ? 'Nothing to change'
              : 'Change transactions'
      }
      submitDisabled={!needsPreview && changed === 0}
      pending={apply.isPending}
      errors={apply.error && !needsPreview ? [apply.error.message] : []}
    >
      <OverwriteSwitch checked={overwriteManual} onChange={setOverwriteManual} />
      {needsPreview ? (
        <OutdatedNote />
      ) : (
        <PreviewPanel preview={preview} isOneRule={!!rule} nameOf={rule ? undefined : nameOf} />
      )}
    </FormDialog>
  );
}
