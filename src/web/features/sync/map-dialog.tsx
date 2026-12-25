import { zodResolver } from '@hookform/resolvers/zod';
import { Controller, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { accountTypes } from '@/shared/lists';
import { recordName } from '@/shared/records';
import type { LinkMapping, SyncLink } from '@/shared/sync';
import { AccountPicker } from '@/web/components/account-picker';
import { Field } from '@/web/components/field';
import { FormDialog } from '@/web/components/form-dialog';
import { LabelledSelect } from '@/web/components/labelled-select';
import { SegmentedControl } from '@/web/components/segmented-control';
import { Input } from '@/web/components/ui/input';
import { FormFields } from '../accounts/form-field';
import { typeLabels } from '../accounts/labels';
import type { DialogProps } from '../records/changes';
import { plural, useMapLink } from './queries';

const schema = z
  .object({
    to: z.enum(['account', 'new', 'none']),
    accountId: z.string().nullable(),
    name: z.string(),
    type: z.enum(accountTypes),
  })
  .superRefine(({ to, accountId, name }, context) => {
    if (to === 'account' && !accountId) {
      context.addIssue({ code: 'custom', path: ['accountId'], message: 'Choose an account' });
    }
    const { error } = recordName.safeParse(name);
    if (to === 'new' && error) {
      const message = error.issues[0]?.message ?? 'Enter a name';
      context.addIssue({ code: 'custom', path: ['name'], message });
    }
  });
type Values = z.infer<typeof schema>;

const targets = [
  { value: 'account', label: 'An account here' },
  { value: 'new', label: 'A new one' },
  { value: 'none', label: 'Leave out' },
] as const;
const types = accountTypes.map((value) => ({ value, label: typeLabels[value] }));

const toMapping = ({ to, accountId, name, type }: Values): LinkMapping => {
  if (to === 'new') return { to, name, type };
  return to === 'account' && accountId ? { to, accountId } : { to: 'none' };
};

type MapDialogProps = DialogProps & {
  link: SyncLink;
  /** Accounts here that get their transactions from elsewhere already. */
  taken: ReadonlySet<string>;
};

/** Says where the transactions of an account at the bank go. Give it another `key` each time. */
export function MapDialog({ link, taken, ...dialog }: MapDialogProps) {
  const { control, formState, handleSubmit, watch } = useForm<Values>({
    defaultValues: {
      // An account in another currency than the bank says now is no longer a choice.
      ...{
        to: 'account',
        accountId: link.problem === 'currency' ? null : (link.account?.id ?? null),
      },
      ...{ name: link.name, type: 'chequing' },
    },
    resolver: zodResolver(schema),
  });
  const map = useMapLink(link.id);
  const [to, accountId] = watch(['to', 'accountId']);
  const isElsewhere = to === 'new' || (to === 'account' && accountId !== link.account?.id);
  const save = handleSubmit((values) =>
    map.mutate(toMapping(values), {
      onSuccess: () => {
        dialog.onOpenChange(false);
        toast.success(to === 'none' ? `${link.name} is left out` : `${link.name} has its account`);
      },
    }),
  );
  return (
    <FormDialog
      {...dialog}
      title={`Where does ${link.name} go?`}
      description={[link.institution, link.currency].filter(Boolean).join(' · ')}
      onSubmit={save}
      pending={map.isPending}
      dirty={formState.isDirty}
      errors={map.error ? [map.error.message] : []}
    >
      <FormFields locked={map.isPending}>
        <Controller
          control={control}
          name="to"
          render={({ field: { value, onChange } }) => (
            <SegmentedControl
              label="Its transactions go to"
              options={targets}
              value={value}
              onChange={onChange}
            />
          )}
        />
        {to === 'account' && (
          <Controller
            control={control}
            name="accountId"
            render={({ field, fieldState }) => (
              <Field
                label="Account"
                hint={`Only accounts in ${link.currency} that no other bank account goes to.`}
                error={fieldState.error?.message}
              >
                <AccountPicker
                  {...field}
                  label="Account"
                  aria-invalid={fieldState.invalid}
                  offers={({ id, currency }) => currency === link.currency && !taken.has(id)}
                />
              </Field>
            )}
          />
        )}
        {to === 'new' && (
          <>
            <Controller
              control={control}
              name="name"
              render={({ field, fieldState }) => (
                <Field label="Name" error={fieldState.error?.message}>
                  {(props) => <Input {...field} {...props} autoComplete="off" />}
                </Field>
              )}
            />
            <Controller
              control={control}
              name="type"
              render={({ field: { value, onChange } }) => (
                <Field label="Type" hint="Banks do not say what kind of account it is.">
                  <LabelledSelect
                    label="Type"
                    options={types}
                    value={value}
                    onChange={onChange}
                    className="w-full"
                  />
                </Field>
              )}
            />
          </>
        )}
        {to === 'none' && (
          <p className="text-muted-foreground">
            Open Fin does not ask for its transactions. Rows that wait to be imported are dropped.
            Those imported before stay.
          </p>
        )}
        {isElsewhere && link.account && (
          <p className="text-muted-foreground">
            What was imported already stays in {link.account.name}, and does not come again.
          </p>
        )}
        {isElsewhere && link.waitingFromBefore > 0 && (
          <p className="text-muted-foreground">
            {plural(link.waitingFromBefore, 'waiting row')} from before you linked again{' '}
            {link.waitingFromBefore === 1 ? 'is' : 'are'} dropped: at the earlier provider this may
            have been a different account.
          </p>
        )}
      </FormFields>
    </FormDialog>
  );
}
