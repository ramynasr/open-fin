import { useQueryClient } from '@tanstack/react-query';
import { CircleCheck, Ellipsis, FlagOff, Shapes, Tags, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { none } from '@/shared/filters';
import { transactionFlags } from '@/shared/lists';
import type { BulkChanges } from '@/shared/transactions';
import { CategoryPicker } from '@/web/components/category-picker';
import { ConfirmDialog } from '@/web/components/confirm-dialog';
import { Field } from '@/web/components/field';
import { FormDialog } from '@/web/components/form-dialog';
import { PayeeInput } from '@/web/components/payee-input';
import { TagPicker } from '@/web/components/tag-picker';
import { Button } from '@/web/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/web/components/ui/dropdown-menu';
import { Textarea } from '@/web/components/ui/textarea';
import { useIsHere } from '@/web/lib/use-is-here';
import { useCreateTag, useIsCreatingTag } from '../tags/api';
import { useLinkLines } from '../transfers/api';
import { FlagMark, flagColours } from './cells';
import {
  countRows,
  deletionCheckQuery,
  describeLeftSides,
  useBulkChange,
  useBulkDelete,
  useExport,
} from './queries';
import type { Selected } from './use-selection';

type FormName = 'category' | 'tags' | 'payee' | 'notes';

interface BulkBarProps {
  selected: Selected;
  /** An action on everything that matches is done. What it stood for may match no longer. */
  onDone: () => void;
}

/** Says what an action is for, in the words of the bar beside it. */
function describe({ target, count }: Selected): string {
  if (target.kind === 'rows') return countRows(count ?? 0);
  const except = target.except.length;
  if (except > 0) return `all matching transactions except ${except.toLocaleString('en-CA')}`;
  if (count === 1) return 'the matching transaction';
  return count === undefined
    ? 'all matching transactions'
    : `all ${count.toLocaleString('en-CA')} matching transactions`;
}

/** What the owner may not expect of a deletion. */
function describeDeletion({ partly, isLoaded }: Selected, transferSides: number): string {
  const splits = partly === 1 ? '1 split goes' : `${partly.toLocaleString('en-CA')} splits go`;
  const sentences = [
    !isLoaded && 'This includes rows further down the list that are not loaded yet.',
    partly > 0 && `${splits} with all parts, also those that the filter does not show.`,
    describeLeftSides(transferSides),
    'You can undo it right after, or restore what you need from the bin later.',
  ];
  return sentences.filter(Boolean).join(' ');
}

/** The buttons beside the count of selected rows. They act on the server, loaded or not. */
export function BulkBar({ selected, onDone }: BulkBarProps) {
  const client = useQueryClient();
  const { target, partly, pair, leavesSides } = selected;
  const isEverything = target.kind === 'matching';
  // Rows picked by hand stay selected while they are in the list.
  const onSaved = isEverything ? onDone : undefined;
  const change = useBulkChange();
  const remove = useBulkDelete();
  const save = useExport();
  const link = useLinkLines();
  const [form, setForm] = useState<FormName | null>(null);
  const [isConfirming, setConfirming] = useState(false);
  const [transferSides, setTransferSides] = useState(0);
  const isBusy = change.isPending || remove.isPending || link.isPending;
  const rows = describe(selected);

  const apply = (changes: BulkChanges) => change.mutate({ target, changes, onSaved });
  const deleteRows = () =>
    remove.mutate({ target, onSaved }, { onSettled: () => setConfirming(false) });
  async function askOrDelete() {
    // Rows picked by hand can be seen, and Undo brings them back.
    if (!isEverything && partly === 0 && !leavesSides) return deleteRows();
    try {
      // Counted by the server, because not all of them may be loaded.
      const check = await client.fetchQuery(deletionCheckQuery(target));
      setTransferSides(check.transferSides);
      setConfirming(true);
    } catch (error) {
      toast.error((error as Error).message);
    }
  }
  function openForm(name: FormName) {
    // Or it would open with what went wrong before.
    change.reset();
    setForm(name);
  }

  return (
    <>
      <Button variant="outline" size="sm" disabled={isBusy} onClick={() => openForm('category')}>
        <Shapes aria-hidden /> Category
      </Button>
      <Button variant="outline" size="sm" disabled={isBusy} onClick={() => openForm('tags')}>
        <Tags aria-hidden /> Tags
      </Button>
      <Button
        variant="outline"
        size="sm"
        disabled={isBusy}
        // Its rows may stay selected, and then the keyboard goes on from here.
        focusableWhenDisabled
        className="data-disabled:opacity-50"
        onClick={() => apply({ reviewed: true })}
      >
        <CircleCheck aria-hidden /> Mark reviewed
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="outline" size="sm" disabled={isBusy} />}>
          <Ellipsis aria-hidden /> More
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56" data-bottom-bar>
          <DropdownMenuItem onClick={() => openForm('payee')}>Change payee</DropdownMenuItem>
          <DropdownMenuItem onClick={() => openForm('notes')}>Change notes</DropdownMenuItem>
          <DropdownMenuItem onClick={() => apply({ reviewed: false })}>
            Mark not reviewed
          </DropdownMenuItem>
          {pair && (
            <DropdownMenuItem onClick={() => link.mutate({ lineIds: pair })}>
              Link as transfer
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuGroup className="flex justify-between">
            <DropdownMenuLabel className="sr-only">Flag</DropdownMenuLabel>
            {[...transactionFlags, null].map((flag) => {
              const name = flag ? `${flagColours[flag][0]} flag` : 'No flag';
              return (
                <DropdownMenuItem
                  key={name}
                  aria-label={name}
                  title={name}
                  className="p-1.5"
                  onClick={() => apply({ flag })}
                >
                  {flag ? <FlagMark flag={flag} /> : <FlagOff aria-hidden />}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => apply({ excludeFromPlan: true })}>
            Leave out of the plan
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => apply({ excludeFromPlan: false })}>
            Count in the plan
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => apply({ excludeFromReports: true })}>
            Leave out of reports
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => apply({ excludeFromReports: false })}>
            Count in reports
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={save.isPending} onClick={() => save.mutate(target)}>
            Export as CSV
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => void askOrDelete()}>
            <Trash2 aria-hidden /> Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {form && (
        <BulkForm
          name={form}
          rows={rows}
          isEverything={isEverything}
          isPartly={partly > 0}
          pending={change.isPending}
          error={change.error?.message}
          onClose={() => setForm(null)}
          onSubmit={(changes, showsError) =>
            change.mutate(
              { target, changes, onSaved, showsError },
              { onSuccess: () => setForm(null) },
            )
          }
        />
      )}
      <ConfirmDialog
        open={isConfirming}
        onOpenChange={setConfirming}
        title={`Delete ${rows}?`}
        description={describeDeletion(selected, transferSides)}
        confirmLabel="Delete"
        destructive
        pending={remove.isPending}
        onConfirm={deleteRows}
      />
    </>
  );
}

const forms: Record<FormName, { title: string; submit: string; missing: string }> = {
  category: { title: 'Change category', submit: 'Change category', missing: 'Choose a category' },
  tags: { title: 'Change tags', submit: 'Change tags', missing: 'Choose a tag to add or remove' },
  payee: { title: 'Change payee', submit: 'Change payee', missing: 'Enter a payee' },
  notes: { title: 'Change notes', submit: 'Change notes', missing: '' },
};

/** What the server takes, or null while nothing is chosen. */
function readyChanges(name: FormName, draft: BulkChanges): BulkChanges | null {
  const { categoryId, addTagIds = [], removeTagIds = [], payeeName, notes = '' } = draft;
  switch (name) {
    case 'category':
      return categoryId === undefined ? null : { categoryId };
    case 'tags':
      return addTagIds.length + removeTagIds.length > 0 ? { addTagIds, removeTagIds } : null;
    case 'payee':
      return payeeName?.trim() ? { payeeName } : null;
    case 'notes':
      return { notes };
  }
}

interface BulkFormProps {
  name: FormName;
  rows: string;
  isEverything: boolean;
  /** Of some splits the list shows only some parts. */
  isPartly: boolean;
  pending: boolean;
  error: string | undefined;
  /** `showsError` tells later on whether the form is still there to say what went wrong. */
  onSubmit: (changes: BulkChanges, showsError: () => boolean) => void;
  onClose: () => void;
}

/** What happens to splits, which have categories and notes on their parts. */
function hintFor(name: FormName, isEverything: boolean, isPartly: boolean): string | undefined {
  if (name === 'category') {
    if (isEverything) return 'In a split, every part that matches changes.';
    const rest = isPartly ? ', unless only some of them match: then those change' : '';
    return `A split keeps the categories of its parts${rest}.`;
  }
  if (name !== 'notes') return undefined;
  const parts = isPartly ? ' If only some of them match, those get the notes instead.' : '';
  return `Replaces the notes there are. The parts of a split keep their own.${parts} Leave empty to remove notes, also from parts.`;
}

function BulkForm({
  name,
  rows,
  isEverything,
  isPartly,
  pending,
  error,
  onSubmit,
  onClose,
}: BulkFormProps) {
  const isHere = useIsHere();
  const [draft, setDraft] = useState<BulkChanges>({});
  const [isMissing, setMissing] = useState(false);
  const createTag = useCreateTag();
  const { title, submit, missing } = forms[name];
  const hint = hintFor(name, isEverything, isPartly);
  const { categoryId, addTagIds = [], removeTagIds = [], payeeName, notes } = draft;

  function set(changes: BulkChanges) {
    setMissing(false);
    setDraft((old) => ({ ...old, ...changes }));
  }

  return (
    <FormDialog
      open
      onOpenChange={onClose}
      title={title}
      description={`For ${rows}.`}
      submitLabel={submit}
      size="sm"
      pending={pending}
      submitDisabled={useIsCreatingTag()}
      errors={[isMissing ? missing : error].flatMap((message) => message ?? [])}
      onSubmit={() => {
        const changes = readyChanges(name, draft);
        if (changes) onSubmit(changes, isHere);
        else setMissing(true);
      }}
    >
      {name === 'category' && (
        <Field label="Category" hint={hint}>
          <CategoryPicker
            label="Category"
            allowNone
            includeTransfers
            value={categoryId === undefined ? null : (categoryId ?? none)}
            onChange={(id) => set({ categoryId: id === none ? null : id })}
          />
        </Field>
      )}
      {name === 'tags' && (
        <>
          <Field label="Add">
            <TagPicker
              label="Tags to add"
              value={addTagIds}
              onChange={(ids) => set({ addTagIds: ids })}
              onCreate={createTag}
              offers={({ id }) => !removeTagIds.includes(id)}
            />
          </Field>
          <Field label="Remove">
            <TagPicker
              label="Tags to remove"
              placeholder="Choose tags"
              value={removeTagIds}
              onChange={(ids) => set({ removeTagIds: ids })}
              offers={({ id }) => !addTagIds.includes(id)}
            />
          </Field>
        </>
      )}
      {name === 'payee' && (
        <Field label="Payee">
          {(props) => (
            <PayeeInput
              {...props}
              value={payeeName ?? ''}
              onChange={(text) => set({ payeeName: text })}
            />
          )}
        </Field>
      )}
      {name === 'notes' && (
        <Field label="Notes" hint={hint}>
          {(props) => (
            <Textarea
              {...props}
              rows={3}
              value={notes ?? ''}
              onChange={(event) => set({ notes: event.target.value })}
            />
          )}
        </Field>
      )}
    </FormDialog>
  );
}
