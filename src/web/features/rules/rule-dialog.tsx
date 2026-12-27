import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, X } from 'lucide-react';
import { type FormEvent, type ReactNode, useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { toast } from 'sonner';
import { exclusionFields } from '@/shared/lists';
import { draftId, mostGroups, mostTags, payeeIn, type RuleItem } from '@/shared/rules';
import { AccountPicker } from '@/web/components/account-picker';
import { CategoryPicker } from '@/web/components/category-picker';
import { EditButton } from '@/web/components/edit-button';
import { Field } from '@/web/components/field';
import { FormDialog } from '@/web/components/form-dialog';
import { MoneyInput } from '@/web/components/money-input';
import { PayeeInput } from '@/web/components/payee-input';
import { TagPicker } from '@/web/components/tag-picker';
import { Button } from '@/web/components/ui/button';
import { Input } from '@/web/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/web/components/ui/select';
import { Textarea } from '@/web/components/ui/textarea';
import { api, send } from '@/web/lib/api';
import { recordsNow } from '@/web/lib/data-version';
import { useReference } from '@/web/lib/reference';
import type { DialogProps } from '../records/changes';
import { useCreateTag } from '../tags/api';
import { type Lookup, useLookup } from '../transactions/lookup';
import { OutdatedNote, OverwriteSwitch, PreviewPanel, useRulePreview } from './preview';
import {
  countTransactions,
  isChangedElsewhere,
  isOutdated,
  refreshAfterRun,
  rulesQuery,
  sayResult,
  showSaved,
} from './queries';
import { Toggle } from './toggle';
import { emptyValues, type FieldName, type RuleValues, readValues, valuesOf } from './values';
import { exclusionWords, fieldLabels, matchLabels, problemTexts, sizeLabels } from './words';

const directionLabels = { any: 'Any amount', out: 'Money out', in: 'Money in' };
const compareLabels = { any: 'of any size', ...sizeLabels };
const textHints: Record<RuleValues['match'], string> = {
  contains:
    'The words must all be there, in this order. Put quotes around words that belong together.',
  exact: 'The whole text, from start to end.',
  starts_with: 'The text begins like this.',
  regex:
    'A regular expression, found anywhere in the text. ^ stands for its start and $ for its end.',
};

/**
 * Records that are gone cannot be chosen again, so they would only be in the way. Which accounts and
 * tags that are, only a list that has loaded can say.
 */
function withoutGone(values: RuleValues, { problems }: RuleItem, lookup: Lookup): RuleValues {
  const accountIds = problems.includes('account_gone')
    ? values.accountIds.filter((id) => lookup.accounts.has(id))
    : values.accountIds;
  return {
    ...values,
    accountIds,
    lostAccounts: values.accountIds.length > 0 && accountIds.length === 0,
    ...(problems.includes('tag_gone') && {
      addTagIds: values.addTagIds.filter((id) => lookup.tags.has(id)),
    }),
  };
}

const needsLookup = ({ problems }: RuleItem) =>
  problems.includes('account_gone') || problems.includes('tag_gone');

const startOf = (rule: RuleItem): RuleValues => ({
  ...valuesOf(rule),
  ...(rule.problems.includes('category_gone') && { categoryId: null }),
});

export interface RuleDialogProps extends DialogProps {
  /** The rule to edit. Without one the form adds a new one. */
  rule?: RuleItem;
  /** What a new rule starts with. */
  start?: Partial<RuleValues>;
  /** A new rule is stored, and in the list. The form may still be open, when the run after that failed. */
  onAdded?: (id: string) => void;
  finalFocus?: () => HTMLElement | null;
}

/**
 * Adds or edits a rule, and shows what it does to the transactions there are before anything is
 * saved. Give it another `key` each time it opens.
 */
export function RuleDialog(props: RuleDialogProps) {
  const { open, onOpenChange, rule, start, onAdded, finalFocus } = props;
  const lookup = useLookup();
  const reference = useReference();
  // A list of before may lack what was added since, and one that failed to load again says nothing.
  const canLookUp = reference.isSuccess && !reference.isFetching;
  /** Whether the form may still have records that are gone, until they can be looked up. */
  const [mayHaveGone, setMayHaveGone] = useState(!!rule && needsLookup(rule) && !canLookUp);
  /** What is stored of the form, or what a new rule starts with. */
  const [stored, setStored] = useState<RuleValues>(() => {
    if (!rule) return { ...emptyValues, ...start };
    return canLookUp ? withoutGone(startOf(rule), rule, lookup) : startOf(rule);
  });
  const [values, setValues] = useState(stored);
  const [appliesNow, setAppliesNow] = useState(false);
  const [overwriteManual, setOverwriteManual] = useState(false);
  const [showsErrors, setShowsErrors] = useState(false);
  /** The rule as this form knows it, also once a new one is saved but could not be run. */
  const [known, setKnown] = useState(rule);
  const ruleId = known?.id;
  if (known && mayHaveGone && canLookUp) {
    setMayHaveGone(false);
    setStored(withoutGone(stored, known, lookup));
    // What was filled in by now stays.
    setValues(withoutGone(values, known, lookup));
  }
  /** The rule was saved, whatever became of the run after that. */
  const [isSaved, setSaved] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const accountPicker = useRef<HTMLButtonElement>(null);
  const client = useQueryClient();

  const read = readValues(values);
  const errors = showsErrors ? read.errors : {};
  const draft = read.rule;
  const run = { overwriteManual: appliesNow && overwriteManual };
  // The server refuses a rule with something that is gone.
  const isLookingUp = mayHaveGone && reference.isFetching;
  const preview = useRulePreview(open && draft && !isLookingUp ? { ...run, ruleId, draft } : null);
  const { current } = preview;
  const changed = current?.changed ?? 0;

  const save = useMutation({
    async mutationFn(token: string | undefined) {
      if (!draft) return;
      // Others can be restored while it is saved, and those are not to be changed by it.
      const records = recordsNow();
      setSaved(false);
      // The whole rule, which the server refuses when it is not the one that was opened here.
      const saved = known
        ? await send(
            api.rules[':id'].$patch(
              { param: { id: known.id }, json: { ...draft, version: known.version } },
              records,
            ),
          )
        : await send(api.rules.$post({ json: draft }, records));
      showSaved(client, saved);
      if (!known) onAdded?.(saved.id);
      setKnown(saved);
      setStored(values);
      setSaved(true);
      if (!token) return;
      return send(api.rules.apply.$post({ json: { ...run, ruleId: saved.id, token } }, records));
    },
    onSuccess(counts) {
      if (counts) sayResult(counts);
      else toast.success('The rule is saved');
      onOpenChange(false);
    },
    onSettled: () => void refreshAfterRun(client),
  });
  const isOnlySaved = save.isError && isSaved;
  const needsPreview = isOutdated(save.error);
  const isOther = isChangedElsewhere(save.error);

  /** Shows the rule as it is by now in place of what is in the form. */
  const reload = useMutation({
    mutationFn: () => client.fetchQuery({ ...rulesQuery, staleTime: 0 }),
    onSuccess(rules) {
      const now = rules.find(({ id }) => id === ruleId);
      if (!now) {
        toast.error('This rule was deleted in the meantime');
        return;
      }
      const values = canLookUp ? withoutGone(startOf(now), now, lookup) : startOf(now);
      setMayHaveGone(needsLookup(now) && !canLookUp);
      setKnown(now);
      setStored(values);
      setValues(values);
      save.reset();
      // The button that was pressed goes away, and the focus would go with it.
      body.current?.querySelector('input')?.focus();
    },
    onError: (error) => toast.error(error.message),
  });

  const isLost = values.lostAccounts && values.accountIds.length === 0;
  const set = (changes: Partial<RuleValues>) => setValues((before) => ({ ...before, ...changes }));

  function submit(_: FormEvent) {
    // A new preview is on its way since the refusal. It shows once it is asked for.
    if (needsPreview) return save.reset();
    if (!draft) {
      flushSync(() => setShowsErrors(true));
      body.current?.querySelector<HTMLElement>('[aria-invalid=true]')?.focus();
      return;
    }
    save.mutate(appliesNow && changed > 0 ? current?.token : undefined);
  }

  const shownProblems = (known?.problems ?? []).filter((problem) => problem !== 'no_action');
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      finalFocus={finalFocus}
      variant="sheet"
      size="lg"
      title={rule ? 'Edit rule' : 'Add a rule'}
      description="A rule files what you import. It leaves alone what you set by hand, and every split."
      onSubmit={submit}
      submitLabel={
        needsPreview
          ? 'Preview again'
          : appliesNow && changed > 0
            ? `Save and change ${countTransactions(changed)}`
            : 'Save'
      }
      pending={save.isPending}
      // It has to be known what it changes before it is agreed to.
      submitDisabled={
        isOther || isLookingUp || (!needsPreview && appliesNow && !!draft && !current)
      }
      dirty={JSON.stringify(values) !== JSON.stringify(stored)}
      extraActions={
        // The button has a count of its own once it changes something, and a phone room for one.
        current &&
        !(appliesNow && changed > 0) && (
          <span className="self-center text-muted-foreground">
            Finds {countTransactions(current.matched)}
          </span>
        )
      }
      errors={save.error && !needsPreview && !isOther ? [save.error.message] : []}
    >
      <div ref={body} className="space-y-6">
        {isOnlySaved && (
          // Not one of the errors, which go with the next edit: this stays true.
          <p role="alert" className="rounded-lg bg-muted px-3 py-2">
            The rule is saved, but it has not changed any transaction yet.
          </p>
        )}
        {isOther && (
          <div role="alert" className="space-y-2 rounded-lg bg-muted px-3 py-2">
            <p>
              This rule was changed somewhere else since you opened it, so nothing was saved. What
              you filled in is still here. Loading the rule again puts what it is now in its place.
            </p>
            <Button
              variant="outline"
              size="sm"
              disabled={reload.isPending}
              onClick={() => reload.mutate()}
            >
              Load the rule again
            </Button>
          </div>
        )}
        {shownProblems.length > 0 && (
          <ul className="space-y-1 rounded-lg bg-muted px-3 py-2">
            {shownProblems.map((problem) => (
              <li key={problem}>{problemTexts[problem]}</li>
            ))}
          </ul>
        )}
        <Field
          label="Name"
          hint="Optional. Without one, the list says what the rule does."
          error={errors.name}
        >
          {(props) => (
            <Input
              {...props}
              autoComplete="off"
              value={values.name}
              onChange={(event) => set({ name: event.target.value })}
            />
          )}
        </Field>

        <Section title="Look for" note="Everything you fill in here must fit.">
          <TextFields {...{ values, set, errors }} />
          <Field
            label="Accounts"
            hint={!isLost && 'Leave it empty for every account.'}
            // At once, because nothing can be saved or previewed until this is answered.
            error={isLost ? read.errors.accountIds : errors.accountIds}
          >
            <AccountPicker
              ref={accountPicker}
              multiple
              includeHidden
              label="Accounts"
              placeholder={isLost ? 'Choose an account' : 'Every account'}
              value={values.accountIds}
              onChange={(accountIds) => set({ accountIds })}
              aria-invalid={isLost || !!errors.accountIds}
            />
            {isLost && (
              <EditButton
                variant="outline"
                size="sm"
                className="mt-2"
                onClick={() => {
                  set({ lostAccounts: false });
                  accountPicker.current?.focus();
                }}
              >
                Look in every account
              </EditButton>
            )}
          </Field>
          <AmountFields {...{ values, set, errors }} />
        </Section>

        <Section title="Then" note="What you leave empty stays as it is.">
          <ActionFields {...{ values, set, errors }} />
        </Section>

        <Section title="How it runs">
          <Toggle
            label="Stop here"
            hint="The rules below this one skip what it finds."
            checked={values.stopProcessing}
            onChange={(stopProcessing) => set({ stopProcessing })}
          />
          <Toggle
            label="Also run on what I enter by hand"
            hint="Without this it only looks at what comes from a bank. What you fill in yourself stays."
            checked={values.applyToManual}
            onChange={(applyToManual) => set({ applyToManual })}
          />
        </Section>

        <Section
          title="Transactions so far"
          note="Saving changes none of them, unless you turn this on."
        >
          <Toggle
            label="Also change the transactions so far"
            checked={appliesNow}
            onChange={setAppliesNow}
          />
          {appliesNow && (
            <OverwriteSwitch checked={overwriteManual} onChange={setOverwriteManual} />
          )}
          {needsPreview ? (
            <OutdatedNote />
          ) : draft ? (
            <PreviewPanel preview={preview} ruleId={ruleId ?? draftId} />
          ) : (
            <p className="text-muted-foreground">
              Once the rule is filled in, you see here what it finds.
            </p>
          )}
        </Section>
      </div>
    </FormDialog>
  );
}

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="min-w-0 space-y-4 border-t pt-4">
      <div>
        <h3 id={id} className="text-base font-semibold">
          {title}
        </h3>
        {note && <p className="text-muted-foreground">{note}</p>}
      </div>
      {children}
    </section>
  );
}

/** One of a few. `labels` gives them in their order. */
function Choice<V extends string>({
  labels,
  value,
  onChange,
  ...props
}: {
  id?: string;
  'aria-label'?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
  labels: Record<V, string>;
  value: V;
  onChange: (value: V) => void;
}) {
  return (
    <Select<V>
      items={labels}
      value={value}
      onValueChange={(next) => next !== null && onChange(next)}
    >
      <SelectTrigger className="w-full" {...props}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false}>
        {(Object.keys(labels) as V[]).map((option) => (
          <SelectItem key={option} value={option}>
            {labels[option]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

interface PartProps {
  values: RuleValues;
  set: (changes: Partial<RuleValues>) => void;
  errors: Partial<Record<FieldName, string>>;
}

function TextFields({ values, set, errors }: PartProps) {
  const { field, match, texts } = values;
  const list = useRef<HTMLDivElement>(null);
  const focusOn = (index: number) => list.current?.querySelectorAll('input')[index]?.focus();
  const change = (index: number, text: string) => set({ texts: texts.with(index, text) });
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label="Look in"
          hint={
            field === 'original' &&
            'What you entered by hand has no bank text, so its payee counts.'
          }
        >
          {(props) => (
            <Choice
              {...props}
              labels={fieldLabels}
              value={field}
              onChange={(field) => set({ field })}
            />
          )}
        </Field>
        <Field label="How it fits">
          {(props) => (
            <Choice
              {...props}
              labels={matchLabels}
              value={match}
              onChange={(match) => set({ match })}
            />
          )}
        </Field>
      </div>
      <div ref={list} className="space-y-2">
        {texts.map((text, index) => (
          <Field
            // biome-ignore lint/suspicious/noArrayIndexKey: the texts have no other name
            key={index}
            label={index === 0 ? 'Text' : `Or this text (${index + 1})`}
            error={errors[`texts.${index}`]}
            hint={
              index === texts.length - 1 &&
              `${textHints[match]} Capitals, accents and extra spaces make no difference.`
            }
          >
            {(props) => (
              <div className="flex gap-2">
                <Input
                  {...props}
                  autoComplete="off"
                  spellCheck={false}
                  value={text}
                  onChange={(event) => change(index, event.target.value)}
                />
                {texts.length > 1 && (
                  <EditButton
                    variant="ghost"
                    size="icon"
                    aria-label={`Remove text ${index + 1}`}
                    onClick={() => {
                      flushSync(() => set({ texts: texts.toSpliced(index, 1) }));
                      focusOn(Math.max(index - 1, 0));
                    }}
                  >
                    <X />
                  </EditButton>
                )}
              </div>
            )}
          </Field>
        ))}
        {texts.length < mostGroups && (
          <EditButton
            variant="outline"
            size="sm"
            onClick={() => {
              flushSync(() => set({ texts: [...texts, ''] }));
              focusOn(texts.length);
            }}
          >
            <Plus />
            Or another text
          </EditButton>
        )}
      </div>
    </>
  );
}

function AmountFields({ values, set, errors }: PartProps) {
  const { direction, compare, value, max } = values;
  const hasSize = direction !== 'any' && compare !== 'any';
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field
        label="Amount"
        hint="Money out is what you pay, money in is what you receive. Zero is neither."
      >
        {(props) => (
          <Choice
            {...props}
            labels={directionLabels}
            value={direction}
            onChange={(direction) => set({ direction })}
          />
        )}
      </Field>
      {direction !== 'any' && (
        <Field label="Size" hint="Without a minus, in the currency of the account.">
          {(props) => (
            <Choice
              {...props}
              labels={compareLabels}
              value={compare}
              onChange={(compare) => set({ compare })}
            />
          )}
        </Field>
      )}
      {hasSize && (
        <Field label={compare === 'between' ? 'From' : 'This amount'} error={errors.value}>
          {(props) => (
            <MoneyInput
              {...props}
              signed={false}
              value={value}
              onChange={(value) => set({ value })}
            />
          )}
        </Field>
      )}
      {hasSize && compare === 'between' && (
        <Field label="To" hint="Both amounts are included." error={errors.max}>
          {(props) => (
            <MoneyInput {...props} signed={false} value={max} onChange={(max) => set({ max })} />
          )}
        </Field>
      )}
    </div>
  );
}

const exclusionNames = {
  excludeFromPlan: 'In the plan',
  excludeFromReports: 'In reports',
} as const;
const reviewedLabels = {
  leave: 'Leave as it is',
  yes: 'Mark as reviewed',
  no: 'Mark as not reviewed',
};

/** What the rule would make of a made-up text that begins as the first one. */
function sayExample({ texts }: RuleValues): string {
  const start = texts.find((text) => text.trim() !== '')?.trim() ?? 'e-Transfer sent';
  const example = `${start} ROBIN PUFFIN K7P2QX`;
  const name = payeeIn(
    { payee: { field: 'original', match: 'starts_with', groups: [[start]] } },
    example,
  );
  return `For example, “${example}” gives “${name}”. Numbers and codes at the end are left out, and without a name the payee stays.`;
}

function ActionFields({ values, set, errors }: PartProps) {
  const createTag = useCreateTag();
  const { payeeName, categoryId, addTagIds, addNote, reviewed } = values;
  const canTakePayee = values.match === 'starts_with';
  const takesPayee = canTakePayee && values.payeeFromText;
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Category" error={errors.categoryId}>
          <div className="flex gap-2 *:first:min-w-0 *:first:flex-1">
            <CategoryPicker
              label="Category"
              placeholder="Leave as it is"
              includeTransfers
              value={categoryId}
              onChange={(categoryId) => set({ categoryId })}
              aria-invalid={!!errors.categoryId}
            />
            {categoryId && (
              <EditButton
                variant="ghost"
                size="icon"
                aria-label="Set no category"
                onClick={() => set({ categoryId: null })}
              >
                <X />
              </EditButton>
            )}
          </div>
        </Field>
        <Field label="Rename the payee to" error={errors.payeeName}>
          {(props) => (
            <PayeeInput
              {...props}
              placeholder={takesPayee ? 'From the rest of the text' : 'Leave as it is'}
              disabled={takesPayee}
              value={takesPayee ? '' : payeeName}
              onChange={(payeeName) => set({ payeeName })}
            />
          )}
        </Field>
      </div>
      <Toggle
        label="Take the payee from the rest of the text"
        hint={
          canTakePayee ? sayExample(values) : 'For this, choose “starts with” under “How it fits”.'
        }
        checked={takesPayee}
        disabled={!canTakePayee}
        onChange={(payeeFromText) => set({ payeeFromText })}
      />
      <Field label="Add tags" hint={`At most ${mostTags}.`} error={errors.addTagIds}>
        <TagPicker
          label="Add tags"
          value={addTagIds}
          onChange={(addTagIds) => set({ addTagIds })}
          onCreate={createTag}
          aria-invalid={!!errors.addTagIds}
        />
      </Field>
      <Field label="Add a note" hint="Only where there is no note yet." error={errors.addNote}>
        {(props) => (
          <Textarea
            {...props}
            rows={2}
            value={addNote}
            onChange={(event) => set({ addNote: event.target.value })}
          />
        )}
      </Field>
      <div className="grid gap-4 sm:grid-cols-3">
        {exclusionFields.map((name) => (
          <Field key={name} label={exclusionNames[name]}>
            {(props) => (
              <Choice
                {...props}
                labels={{
                  leave: 'Leave as it is',
                  yes: exclusionWords[name].on,
                  no: exclusionWords[name].off,
                }}
                value={values[name]}
                onChange={(value) => set({ [name]: value })}
              />
            )}
          </Field>
        ))}
        <Field label="Review">
          {(props) => (
            <Choice
              {...props}
              labels={reviewedLabels}
              value={reviewed}
              onChange={(reviewed) => set({ reviewed })}
            />
          )}
        </Field>
      </div>
    </>
  );
}
