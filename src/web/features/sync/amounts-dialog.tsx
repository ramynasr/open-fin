import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { toast } from 'sonner';
import type { SyncLink } from '@/shared/sync';
import { FormDialog } from '@/web/components/form-dialog';
import type { DialogProps } from '../records/changes';
import { formatMoment } from './connection-card';
import { useUpdateLink } from './queries';
import { SignChoice } from './sign-choice';

const IMPORTS_SHOWN = 5;

/** Changes how the amounts of an account at the bank are read, from now on. */
export function AmountsDialog({
  link,
  host,
  ...dialog
}: DialogProps & { link: SyncLink; host: string }) {
  const [isInverted, setInverted] = useState(link.invertAmounts);
  const update = useUpdateLink(link.id);
  const isChanged = isInverted !== null && isInverted !== link.invertAmounts;
  const save = () => {
    if (isInverted === null) return;
    update.mutate(
      { amounts: { host, isInverted } },
      {
        onSuccess: ({ links }) => {
          toast.success(`Saved for what comes next from ${link.name}`);
          // What is left to do about earlier imports is in this dialog.
          const now = links.find(({ id }) => id === link.id);
          if (!now?.importedOtherwise.length) dialog.onOpenChange(false);
        },
      },
    );
  };
  return (
    <FormDialog
      {...dialog}
      title={`Amounts of ${link.name}`}
      description="How does your bank write money out, such as a purchase?"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
      pending={update.isPending}
      submitDisabled={!isChanged}
      dirty={isChanged}
    >
      <SignChoice
        label="How your bank writes money out"
        isInverted={isInverted}
        onChange={setInverted}
      />
      <p className="text-muted-foreground">
        A change holds for what comes from now on, and you check the next rows again before they are
        added. What was imported stays as it is. To have that the right way round too, change this
        first and undo the import after.
      </p>
      {link.undoneImports.length > 0 && <Undone name={link.name} imports={link.undoneImports} />}
      {link.importedOtherwise.length > 0 && <Otherwise imports={link.importedOtherwise} />}
    </FormDialog>
  );
}

/** Imports that were undone before a change. Their rows of other accounts stay away. */
function Undone({ name, imports }: { name: string; imports: SyncLink['undoneImports'] }) {
  const [it, them] = imports.length === 1 ? ['this import', 'it'] : ['these imports', 'them'];
  return (
    <section aria-label="Undone already" className="space-y-2">
      <h3 className="font-medium">Undone already</h3>
      <p>
        You have undone {it}. If you change the answer now, the next sync brings back{' '}
        {imports.some(({ hasOthers }) => hasOthers)
          ? `only the rows of ${name}. Those of your other accounts in ${them} stay away.`
          : `the rows of ${name}.`}
      </p>
      <Imports imports={imports} />
    </section>
  );
}

function Imports({ imports }: { imports: SyncLink['importedOtherwise'] }) {
  const more = imports.length - IMPORTS_SHOWN;
  return (
    <>
      <ul className="space-y-1">
        {imports.slice(0, IMPORTS_SHOWN).map(({ id, committedAt }) => (
          <li key={id}>
            <Link
              to="/settings/import/$importId"
              params={{ importId: id }}
              className="tap-text underline underline-offset-4"
            >
              Import of {committedAt ? formatMoment(committedAt) : 'an unknown day'}
            </Link>
          </li>
        ))}
      </ul>
      {more > 0 && <p>And {more.toLocaleString('en-CA')} more, under Import.</p>}
    </>
  );
}

/** Imports from before a change. Only the owner undoes them. */
function Otherwise({ imports }: { imports: SyncLink['importedOtherwise'] }) {
  return (
    <section aria-label="Imported the other way round" className="space-y-2">
      <h3 className="font-medium">Imported the other way round</h3>
      <p>
        {imports.length === 1 ? 'This import is' : 'These imports are'} from before you changed it.
        If the amounts are wrong there, undo{' '}
        {imports.length === 1 ? 'it' : 'them, the newest first'}. The next sync brings the rows
        again, also those of your other accounts in the same import, as far back as your bank goes.
      </p>
      <Imports imports={imports} />
      <p className="text-muted-foreground">
        If you changed some of those transactions, have them removed too. Those you keep stay beside
        the new ones.
      </p>
    </section>
  );
}
