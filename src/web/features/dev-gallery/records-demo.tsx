import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useId, useState } from 'react';
import { none } from '@/shared/filters';
import { newId } from '@/shared/ids';
import { AccountPicker } from '@/web/components/account-picker';
import { CategoryPicker } from '@/web/components/category-picker';
import { FilterBar } from '@/web/components/filter-bar';
import { PayeeInput, PayeePicker } from '@/web/components/payee-input';
import { TagPicker } from '@/web/components/tag-picker';
import { Label } from '@/web/components/ui/label';
import { referenceQueryOptions } from '@/web/lib/reference';
import { useUrlFilter } from '@/web/lib/url-filter';

/** The pickers offer what is in the database, so these are the only demos that need records. */
export function PickerDemo() {
  const client = useQueryClient();
  const [account, setAccount] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<string[]>([]);
  const [category, setCategory] = useState<string | null>(none);
  const [categories, setCategories] = useState<string[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [payee, setPayee] = useState({ name: '', isKnown: false });
  const [payees, setPayees] = useState<string[]>([]);
  const payeeId = useId();

  /** Only on this page: a real one creates it on the server, then calls `invalidate(client, 'tags')`. */
  async function createTag(name: string) {
    const id = newId();
    client.setQueryData(
      referenceQueryOptions.queryKey,
      (old) => old && { ...old, tags: [...old.tags, { id, name, colour: null }] },
    );
    return id;
  }

  return (
    <div className="grid gap-4 rounded-xl border bg-card p-4 *:min-w-0 sm:grid-cols-2 lg:grid-cols-3">
      <Labelled label="Account">
        <AccountPicker label="Account" value={account} onChange={setAccount} />
      </Labelled>
      <Labelled label="Accounts, closed ones too">
        <AccountPicker
          label="Accounts"
          multiple
          includeHidden
          value={accounts}
          onChange={setAccounts}
        />
      </Labelled>
      <Labelled label="Category">
        <CategoryPicker
          label="Category"
          allowNone
          includeTransfers
          value={category}
          onChange={setCategory}
        />
      </Labelled>
      <Labelled label="Categories with all under them">
        <CategoryPicker
          label="Categories"
          multiple
          withDescendants
          value={categories}
          onChange={setCategories}
        />
      </Labelled>
      <Labelled label="Tags">
        <TagPicker label="Tags" value={tags} onChange={setTags} onCreate={createTag} />
      </Labelled>
      <div className="space-y-1.5">
        <Label htmlFor={payeeId}>Payee</Label>
        <PayeeInput
          id={payeeId}
          value={payee.name}
          onChange={(name, known) => setPayee({ name, isKnown: known !== null })}
        />
        <output htmlFor={payeeId} aria-label="Payee found" className="text-muted-foreground">
          {payee.name && (payee.isKnown ? 'A known payee' : 'A new payee')}
        </output>
      </div>
      <Labelled label="Payees">
        <PayeePicker label="Payees" multiple value={payees} onChange={setPayees} />
      </Labelled>
      <Labelled label="Locked">
        <AccountPicker label="Locked account" disabled value={null} onChange={() => {}} />
      </Labelled>
    </div>
  );
}

export function FilterDemo() {
  const [filter, setFilter] = useUrlFilter();
  return <FilterBar value={filter} onChange={setFilter} />;
}

/** The pickers name themselves for screen readers. */
function Labelled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <div aria-hidden className="font-medium">
        {label}
      </div>
      {children}
    </div>
  );
}
