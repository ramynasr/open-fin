import { mainNav, type SectionPath, settingsNav } from '@/web/lib/nav';
import { PageShell } from './page-shell';
import { EmptyState } from './states';

const sections = [...mainNav, ...settingsNav];

/** Stands in for a section until its feature replaces the route's component. */
export function PlaceholderPage({ section }: { section: SectionPath }) {
  const item = sections.find(({ to }) => to === section);
  if (!item) return null;
  return (
    <PageShell title={item.label} description={item.summary}>
      <EmptyState
        icon={item.icon}
        title="Not built yet"
        description={`${item.label} will open here in a later version of Open Fin.`}
      />
    </PageShell>
  );
}
