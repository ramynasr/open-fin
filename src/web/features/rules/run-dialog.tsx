import { useState } from 'react';
import type { RuleItem } from '@/shared/rules';
import { FormDialog } from '@/web/components/form-dialog';
import type { DialogProps } from '../records/changes';
import { useLookup } from '../transactions/lookup';
import { OverwriteSwitch, PreviewPanel, useRulePreview } from './preview';
import { countTransactions, useApplyRules } from './queries';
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
          : 'They change the transactions so far. Rules that are off do not run, and for each thing to change the topmost rule decides.'
      }
      onSubmit={() =>
        current &&
        apply.mutate({ ...run, token: current.token }, { onSuccess: () => onOpenChange(false) })
      }
      submitLabel={changed > 0 ? `Change ${countTransactions(changed)}` : 'Nothing to change'}
      submitDisabled={changed === 0}
      pending={apply.isPending}
      errors={apply.error ? [apply.error.message] : []}
    >
      <OverwriteSwitch checked={overwriteManual} onChange={setOverwriteManual} />
      <PreviewPanel preview={preview} isOneRule={!!rule} nameOf={rule ? undefined : nameOf} />
    </FormDialog>
  );
}
