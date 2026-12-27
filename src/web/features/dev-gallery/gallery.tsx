import { type ReactNode, useState } from 'react';
import { ColorSwatchPicker, IconPicker } from '@/web/components/appearance-pickers';
import {
  BarSeries,
  type ChartSelection,
  Donut,
  LineSeries,
  StackedBars,
} from '@/web/components/charts/charts';
import { Flow } from '@/web/components/charts/flow';
import { Heatgrid, type HeatgridColumn } from '@/web/components/charts/heatgrid';
import { Sparkline } from '@/web/components/charts/sparkline';
import { ConfirmDialog } from '@/web/components/confirm-dialog';
import { DeltaBadge } from '@/web/components/delta-badge';
import { Field } from '@/web/components/field';
import { FormDialog } from '@/web/components/form-dialog';
import { PageShell } from '@/web/components/page-shell';
import { ProgressBar } from '@/web/components/progress-bar';
import { SegmentedControl } from '@/web/components/segmented-control';
import { StatCard } from '@/web/components/stat-card';
import { Button } from '@/web/components/ui/button';
import { Input } from '@/web/components/ui/input';
import { categoryIcon } from '@/web/lib/category-icons';
import type { SwatchKey } from '@/web/lib/chart-colors';
import { CardsDemo } from './cards-demo';
import { ChoiceDemo } from './choice-demo';
import { demoGroups, demoPeriods, demoTotals, formatCents, formatCentsShort } from './demo-data';
import { DateDemo, FormDemo, MoneyDemo } from './inputs-demo';
import { FilterDemo, PickerDemo } from './records-demo';
import { TableDemo } from './table-demo';

/**
 * Every shared component with invented data; the pickers offer the records of the database.
 * Development only: see routes/dev/components.tsx.
 */
export default function Gallery() {
  return (
    <PageShell title="Components" description="Shared building blocks, with invented data.">
      <div className="space-y-10">
        <Section title="Figures">
          <FigureDemo />
        </Section>
        <Section title="Cards of the overview">
          <CardsDemo />
        </Section>
        <Section title="Table">
          <TableDemo />
        </Section>
        <Section title="Dialogs">
          <DialogDemo />
        </Section>
        <Section title="Charts">
          <ChartDemo />
        </Section>
        <Section title="Money">
          <MoneyDemo />
        </Section>
        <Section title="Dates">
          <DateDemo />
        </Section>
        <Section title="Fields">
          <FieldDemo />
        </Section>
        <Section title="Form">
          <FormDemo />
        </Section>
        <Section title="Pickers">
          <PickerDemo />
        </Section>
        <Section title="Choice of a transaction">
          <ChoiceDemo />
        </Section>
        <Section title="Filters">
          <FilterDemo />
        </Section>
      </div>
    </PageShell>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-4">
      <h2 className="text-lg">{title}</h2>
      {children}
    </section>
  );
}

const percent = (value: number) => `${value}%`;

function FigureDemo() {
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Spent this month"
          value={formatCents(312_480)}
          delta={{ change: 12, formatValue: percent, goodWhen: 'down', context: 'on last month' }}
          trend={<Sparkline label="Spending over twelve months" values={demoTotals} />}
          link={{ to: '/spending' }}
        />
        <StatCard
          label="Income"
          value={formatCents(536_000)}
          delta={{ change: 40_000, formatValue: formatCents, goodWhen: 'up', context: 'on May' }}
          trend={<Sparkline label="Income, with a gap" color="green" values={[4, 5, null, 5, 6]} />}
        />
        <StatCard
          label="Car"
          value={formatCents(38_000)}
          delta={{ change: -8, formatValue: percent, goodWhen: 'down', context: 'on average' }}
        />
        <StatCard
          label="Gifts"
          value={formatCents(0)}
          delta={{ change: null, formatValue: percent }}
        />
      </div>
      <div className="flex flex-wrap gap-4">
        <DeltaBadge change={0} formatValue={formatCents} context="against last year" />
        <DeltaBadge change={5} formatValue={percent} context="more transactions" />
      </div>
      <div className="grid gap-5 rounded-xl border bg-card p-4 md:grid-cols-2">
        <ProgressBar label="Groceries" value={31_000} target={60_000} formatValue={formatCents} />
        <ProgressBar label="Car" value={37_000} target={40_000} formatValue={formatCents} />
        <ProgressBar label="Dining" value={39_000} target={30_000} formatValue={formatCents} />
        <ProgressBar
          label="Rainy day"
          kind="goal"
          value={520_000}
          target={500_000}
          formatValue={formatCents}
        />
      </div>
    </>
  );
}

function DialogDemo() {
  const [open, setOpen] = useState<
    'dialog' | 'sheet' | 'remove' | 'confirm' | 'choice' | 'type' | null
  >(null);
  const [edited, setEdited] = useState<'keep' | 'remove'>('keep');
  const [saved, setSaved] = useState({ name: 'Coffee', color: 'amber', icon: 'coffee' });
  const [draft, setDraft] = useState(saved);
  const [problems, setProblems] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const Icon = categoryIcon(saved.icon);
  const close = () => setOpen(null);

  function edit(variant: 'dialog' | 'sheet') {
    setDraft(saved);
    setProblems([]);
    setOpen(variant);
  }

  function save() {
    if (!draft.name.trim()) return setProblems(['Enter a name for the category.']);
    setPending(true);
    setTimeout(() => {
      setPending(false);
      setSaved(draft);
      close();
    }, 500);
  }

  const form = {
    onOpenChange: close,
    title: 'Edit category',
    description: 'The colour is used in every chart.',
    onSubmit: save,
    dirty: JSON.stringify(draft) !== JSON.stringify(saved),
    pending,
    errors: problems,
    children: (
      <>
        {/* biome-ignore lint/a11y/noLabelWithoutControl: Input is the control inside it */}
        <label className="block space-y-1.5">
          <span>Name</span>
          <Input
            value={draft.name}
            onChange={(event) => setDraft({ ...draft, name: event.target.value })}
          />
        </label>
        <ColorSwatchPicker
          label="Colour"
          value={draft.color as SwatchKey}
          onChange={(color) => setDraft({ ...draft, color })}
        />
        <IconPicker
          label="Icon"
          value={draft.icon}
          onChange={(icon) => setDraft({ ...draft, icon })}
        />
      </>
    ),
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="mr-2 flex items-center gap-2">
        <Icon aria-hidden className="size-4" /> {saved.name}
      </span>
      <Button variant="outline" onClick={() => edit('dialog')}>
        Edit in a dialog
      </Button>
      <Button variant="outline" onClick={() => edit('sheet')}>
        Edit in a side panel
      </Button>
      <Button variant="outline" onClick={() => setOpen('remove')}>
        Delete category
      </Button>
      <Button variant="outline" onClick={() => setOpen('confirm')}>
        Merge tags
      </Button>
      <Button variant="outline" onClick={() => setOpen('choice')}>
        Undo an import
      </Button>
      <Button variant="destructive" onClick={() => setOpen('type')}>
        Delete account
      </Button>
      <FormDialog {...form} open={open === 'dialog'} />
      <FormDialog {...form} open={open === 'sheet'} variant="sheet" size="lg" />
      <FormDialog
        open={open === 'remove'}
        onOpenChange={close}
        title={`Delete ${saved.name}?`}
        submitLabel="Delete category"
        destructive
        onSubmit={close}
      >
        <p>Used by 12 transactions and 1 rule.</p>
      </FormDialog>
      <ConfirmDialog
        open={open === 'confirm'}
        onOpenChange={close}
        title="Merge these tags?"
        description="Every transaction tagged “trip” will be tagged “travel” instead."
        confirmLabel="Merge tags"
        onConfirm={close}
      />
      <ConfirmDialog
        open={open === 'choice'}
        onOpenChange={close}
        title="Undo this import?"
        description="12 transactions will be removed."
        confirmLabel="Undo import"
        destructive
        onConfirm={close}
      >
        <SegmentedControl
          label="Transactions you have changed"
          options={[
            { value: 'keep', label: 'Keep what I changed' },
            { value: 'remove', label: 'Remove it too' },
          ]}
          value={edited}
          onChange={setEdited}
        />
      </ConfirmDialog>
      <ConfirmDialog
        open={open === 'type'}
        onOpenChange={close}
        title="Delete this account?"
        description="Its 214 transactions go with it. This cannot be undone."
        confirmLabel="Delete account"
        destructive
        typeToConfirm="Everyday"
        onConfirm={close}
      />
    </div>
  );
}

function FieldDemo() {
  const [icon, setIcon] = useState<string | null>('coffee');
  return (
    <div className="grid gap-4 rounded-xl border bg-card p-4 sm:grid-cols-2 lg:grid-cols-4">
      <Field label="Nickname">{(control) => <Input {...control} />}</Field>
      <Field label="Institution" hint="As it is on your statements.">
        {(control) => <Input {...control} />}
      </Field>
      <Field label="Last four digits" hint="Tells two cards apart." error="Enter four digits">
        {(control) => <Input defaultValue="12" {...control} />}
      </Field>
      <Field label="Symbol" hint="A picker names itself.">
        <IconPicker label="Symbol" value={icon} onChange={setIcon} />
      </Field>
    </div>
  );
}

const chartStates = [
  { value: 'ready', label: 'Populated' },
  { value: 'loading', label: 'Loading' },
  { value: 'empty', label: 'Empty' },
  { value: 'error', label: 'Error' },
] as const;

const heatgridColumns: HeatgridColumn[] = [
  {
    key: 'year',
    heading: 'Year',
    cell: ({ values }) => formatCentsShort(values.reduce<number>((sum, v) => sum + (v ?? 0), 0)),
  },
  {
    key: 'trend',
    heading: 'Trend',
    cell: ({ label, color, values }) => (
      <div className="ml-auto h-6 w-20">
        <Sparkline label={`${label} over the year`} color={color} values={values} />
      </div>
    ),
  },
];

function ChartDemo() {
  const [state, setState] = useState<(typeof chartStates)[number]['value']>('ready');
  const [opened, setOpened] = useState('nothing yet');
  const empty = state === 'empty';
  const periods = empty ? [] : demoPeriods;
  const groups = empty ? [] : demoGroups;
  const shared = {
    formatValue: formatCents,
    formatTick: formatCentsShort,
    status: empty ? ('ready' as const) : state,
    onRetry: () => setState('ready'),
  };
  const openCell = ({ group, period, isTotal }: ChartSelection) =>
    setOpened(`${isTotal ? 'All categories' : group.label}, ${period.label}`);
  let running = 0;
  const cumulative = demoTotals.map((total) => (running += total));

  return (
    <>
      <div className="flex flex-wrap items-center gap-4">
        <SegmentedControl
          label="Chart state"
          options={chartStates}
          value={state}
          onChange={setState}
        />
        <span role="status" className="text-muted-foreground">
          Last drill-down: {opened}
        </span>
      </div>
      <div className="grid gap-4 *:min-w-0 *:rounded-xl *:border *:bg-card *:p-4 lg:grid-cols-2">
        <div>
          <h3 className="mb-3">Spending by month</h3>
          <BarSeries
            {...shared}
            label="Spending by month"
            data={periods.map((period, index) => ({ ...period, value: demoTotals[index] ?? 0 }))}
            target={{ label: 'Target', value: 360_000 }}
            onSelect={({ label }) => setOpened(label)}
          />
        </div>
        <div>
          <h3 className="mb-3">Spending by category</h3>
          <StackedBars
            {...shared}
            label="Spending by category"
            periods={periods}
            groups={groups}
            topN={5}
            onSelect={openCell}
          />
        </div>
        <div>
          <h3 className="mb-3">Spending so far</h3>
          <LineSeries
            {...shared}
            label="Spending so far"
            periods={periods}
            lines={
              empty
                ? []
                : [
                    {
                      key: 'this-year',
                      label: 'This year',
                      color: 'blue',
                      values: cumulative.map((value, index) => (index < 9 ? value : null)),
                    },
                  ]
            }
            comparison={
              empty
                ? undefined
                : {
                    key: 'last-year',
                    label: 'Last year',
                    values: cumulative.map((value) => value * 0.9),
                  }
            }
            onSelect={({ label }) => setOpened(label)}
          />
        </div>
        <div>
          <h3 className="mb-3">Share of spending</h3>
          <Donut
            {...shared}
            label="Share of spending"
            slices={groups.map(({ values, ...group }) => ({ ...group, value: values[0] ?? 0 }))}
            centerLabel="January"
            centerValue={formatCentsShort(demoTotals[0] ?? 0)}
            onSelect={({ label }) => setOpened(label)}
          />
        </div>
        <div>
          <h3 className="mb-3">January by category</h3>
          <BarSeries
            {...shared}
            label="January by category"
            heading="Category"
            // Gifts has no stored colour, and gets the one that is left.
            data={groups
              .filter(({ key }) => key !== 'hobbies')
              .map(({ values, ...group }) => ({ ...group, value: values[0] ?? 0 }))}
            onSelect={({ label }) => setOpened(label)}
          />
        </div>
        <div>
          <h3 className="mb-3">Saved by month</h3>
          <BarSeries
            {...shared}
            label="Saved by month"
            color="green"
            data={periods.map((period, index) => ({
              ...period,
              value: 15_000 + ((index * 5) % 12) * 1_000,
            }))}
            target={{ label: 'Target', value: 40_000 }}
          />
        </div>
        <div>
          <h3 className="mb-3">Two categories compared</h3>
          <StackedBars
            {...shared}
            label="Two categories compared"
            layout="grouped"
            periods={periods.slice(0, 6)}
            groups={groups.slice(1, 3)}
            onSelect={openCell}
          />
        </div>
        <div>
          <h3 className="mb-3">Two months compared</h3>
          <StackedBars
            {...shared}
            label="Two months compared"
            layout="grouped"
            heading="Category"
            periods={groups.slice(0, 5)}
            groups={[
              {
                ...{ key: 'now', label: 'February', color: 'blue' },
                values: groups.slice(0, 5).map(({ values }) => values[1] ?? 0),
              },
            ]}
            comparison={{
              ...{ key: 'other', label: 'January' },
              values: groups.slice(0, 5).map(({ values }) => values[0] ?? 0),
            }}
            onSelect={openCell}
          />
        </div>
        <div>
          <h3 className="mb-3">Income and spending in January</h3>
          <Flow
            {...shared}
            label="Income and spending in January"
            headings={{ from: 'Came from', to: 'Went to' }}
            from={empty ? [] : [{ key: 'pay', label: 'Pay', value: (demoTotals[0] ?? 0) + 60_000 }]}
            to={[
              ...groups.map(({ values, ...group }) => ({ ...group, value: values[0] ?? 0 })),
              ...(empty ? [] : [{ key: 'rest', label: 'Left over', value: 60_000, isRest: true }]),
            ]}
            onSelect={({ label }) => setOpened(label)}
          />
        </div>
      </div>
      <Heatgrid
        {...shared}
        label="Spending by category and month"
        groupHeading="Category"
        periods={periods}
        groups={groups}
        totals={{ key: 'total', label: 'Total', values: demoTotals }}
        extraColumns={heatgridColumns}
        formatValue={formatCentsShort}
        onSelect={openCell}
        onSelectGroup={({ label }) => setOpened(`${label}, all year`)}
      />
    </>
  );
}
