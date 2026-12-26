import { Plus, Tag } from 'lucide-react';
import { PageShell } from '@/web/components/page-shell';
import { EmptyState } from '@/web/components/states';
import { SingleTagPicker } from '@/web/components/tag-picker';
import { Button } from '@/web/components/ui/button';
import { api, send } from '@/web/lib/api';
import { seriesColor } from '@/web/lib/chart-colors';
import { useDialogs } from '../records/changes';
import { comesBack } from '../records/dialogs';
import { Dot } from '../records/parts';
import { RecordList } from '../records/record-list';
import { deleteTag, mergeTags, tagsQuery } from './api';
import { TagForm } from './tag-form';

export function TagsPage() {
  const { shown, key, open, props } = useDialogs<'add'>();
  const addButton = (
    <Button onClick={() => open('add')}>
      <Plus />
      Add tag
    </Button>
  );
  return (
    <PageShell
      title="Tags"
      description="Labels that cut across categories, such as a trip or a project."
      actions={addButton}
    >
      <RecordList
        feature="tags"
        query={tagsQuery}
        nameCell={({ id, name, colour }) => (
          <span className="flex min-w-0 items-center gap-2">
            <Dot color={seriesColor(colour ?? id)} />
            <span className="truncate">{name}</span>
          </span>
        )}
        columns={noColumns}
        filterFor={(id) => ({ tagIds: [id] })}
        usage={(id) => send(api.tags[':id'].usage.$get({ param: { id } }))}
        remove={deleteTag}
        merge={mergeTags}
        picker={(target, offers) => <SingleTagPicker label="Tag" {...target} offers={offers} />}
        form={(tag, dialog) => <TagForm tag={tag} {...dialog} />}
        consequence={({ transactions, inBin, rules }) => (
          <>
            {transactions > 0 && (
              <p>
                {transactions === 1 ? 'That transaction stays' : 'Those transactions stay'}, without
                this tag.
              </p>
            )}
            {inBin > 0 && <p>{comesBack(inBin, 'without this tag')}</p>}
            {rules > 0 && <p>Rules that add this tag stop doing so. What else they do stays.</p>}
          </>
        )}
        empty={
          <EmptyState
            icon={Tag}
            title="No tags yet"
            description="Tag the transactions of a trip or a project to see what it came to."
          />
        }
      />
      {shown && <TagForm key={key} {...props} />}
    </PageShell>
  );
}

const noColumns = [] as const;
