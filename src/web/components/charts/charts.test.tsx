import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatMoney } from '@/shared/money';
import { seriesColors } from '@/web/lib/chart-colors';
import { type ChartGroup, OTHER_KEY } from '@/web/lib/chart-groups';
import { BarSeries, Donut, LineSeries, StackedBars } from './charts';
import { Heatgrid, heatLevel } from './heatgrid';
import { Sparkline, sparklinePath } from './sparkline';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** Nothing has a size in the test DOM, and a chart without one draws nothing. */
function giveSize(width = 600) {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300);
}

const formatValue = (value: number) => `$${value}`;
const periods = [
  { key: '2025-01', label: 'Jan' },
  { key: '2025-02', label: 'Feb' },
];
const groups: ChartGroup[] = [
  { key: 'food', label: 'Food', color: 'green', values: [30, 40] },
  { key: 'home', label: 'Home', color: 'blue', values: [900, 900] },
  { key: 'fun', label: 'Fun', values: [5, null] },
];

const rowTexts = () =>
  screen
    .getAllByRole('row')
    .map((row) => [...row.querySelectorAll('th, td')].map((cell) => cell.textContent).join('|'));

describe('every chart', () => {
  it('has its figures in a table, for anyone who cannot use the drawing', () => {
    render(
      <BarSeries
        label="Spending by month"
        formatValue={formatValue}
        data={[
          { ...periods[0], key: '2025-01', label: 'Jan', value: 120 },
          { key: '2025-02', label: 'Feb', value: 80 },
        ]}
      />,
    );
    expect(screen.getByRole('figure', { name: 'Spending by month' })).toBeTruthy();
    expect(rowTexts()).toEqual(['Period|Value', 'Jan|$120', 'Feb|$80']);
  });

  it('says so when there is nothing to draw, is loading, or failed', () => {
    const props = { label: 'Spending', formatValue, periods, groups: [] };
    const view = render(<StackedBars {...props} />);
    expect(screen.getByText('Nothing to chart for this period.')).toBeTruthy();
    view.rerender(<StackedBars {...props} status="loading" />);
    expect(screen.getByRole('status').textContent).toBe('Loading Spending');
    const onRetry = vi.fn();
    view.rerender(<StackedBars {...props} status="error" onRetry={onRetry} />);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});

it('gives a bar its own colour, and lists the target line', () => {
  giveSize();
  const { container } = render(
    <BarSeries
      label="Spending by category"
      heading="Category"
      formatValue={formatValue}
      data={[
        { key: 'food', label: 'Food', value: 120, color: 'teal' },
        { key: 'home', label: 'Home', value: 80, color: 'blue' },
      ]}
      target={{ label: 'Target', value: 150 }}
    />,
  );
  expect(rowTexts()).toEqual(['Category|Value', 'Food|$120', 'Home|$80', 'Target|$150']);
  const fills = [...container.querySelectorAll('.recharts-bar-rectangle path')];
  expect(fills.map((bar) => bar.getAttribute('fill'))).toEqual([
    'var(--chart-7)',
    'var(--chart-1)',
  ]);
  // The axis drops names that do not fit, so the colours are explained as well.
  expect(screen.getAllByRole('listitem', { hidden: true }).map((item) => item.textContent)).toEqual(
    ['Food', 'Home'],
  );
  expect(container.querySelector('.recharts-reference-line line')).toBeTruthy();
  expect(container.querySelector('svg')?.textContent).toContain('Target $150');
});

it('shortens a long name on the axis only, and no date', async () => {
  giveSize();
  const long = `The ${'very '.repeat(20)}long name of a shop`;
  const labels = [long, 'Everything else', 'Sep 30, 2026', '🎁'.repeat(16)];
  const periods = labels.map((label, index) => ({ key: `${index}`, label }));
  const { container } = render(
    <StackedBars
      label="Spending"
      formatValue={formatValue}
      layout="grouped"
      periods={periods}
      groups={[{ key: 'now', label: 'Now', values: [1, 2, 3, 4] }]}
    />,
  );
  const ticks = container.querySelectorAll('.recharts-xAxis-tick-labels text');
  expect([...ticks].map((tick) => tick.textContent)).toEqual([
    'The very very v…',
    ...labels.slice(1),
  ]);
  expect(rowTexts()[1]).toBe(`${long}|$1`);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, 600, 300),
  );
  const drawing = container.querySelector('.recharts-wrapper') as HTMLElement;
  fireEvent.mouseMove(drawing, { clientX: 130, clientY: 150 });
  await waitFor(() =>
    expect(container.querySelector('.recharts-tooltip-wrapper')?.textContent).toContain(long),
  );
});

describe('the value axis', () => {
  const props = {
    label: 'Spending',
    formatValue: (cents: number) => formatMoney(cents, 'CAD'),
    formatTick: (cents: number) => formatMoney(cents, 'CAD', { cents: false }),
  };
  const ticks = (container: HTMLElement) =>
    [...container.querySelectorAll('.recharts-yAxis-tick-labels text')].map(
      ({ textContent }) => textContent,
    );
  const bars = (...values: number[]) =>
    values.map((value, index) => ({ key: `${index}`, label: `${index}`, value }));

  it.each([
    [999, ['$0.00', '$2.50', '$5.00', '$7.50', '$10.00']],
    [500, ['$0.00', '$1.50', '$3.00', '$4.50', '$6.00']],
    [2, ['$0.00', '$0.01', '$0.02', '$0.03', '$0.04']],
    [39_000, ['$0', '$100', '$200', '$300', '$400']],
  ])('is written with cents only where a step has some: up to %i', (value, expected) => {
    giveSize();
    const { container } = render(<BarSeries {...props} data={bars(value, 0)} />);
    expect(ticks(container)).toEqual(expected);
  });

  it('has cents beside lines and stacked bars, and in the label of a target', () => {
    giveSize();
    const group = { key: 'food', label: 'Food', values: [999, 0] };
    const lines = render(<LineSeries {...props} periods={periods} lines={[group]} />);
    expect(ticks(lines.container)).toContain('$2.50');
    const stacked = render(<StackedBars {...props} periods={periods} groups={[group]} />);
    expect(ticks(stacked.container)).toContain('$2.50');
    const target = render(
      <BarSeries {...props} data={bars(999)} target={{ label: 'Target', value: 450 }} />,
    );
    expect(target.container.querySelector('svg')?.textContent).toContain('Target $4.50');
  });

  it('is not drawn when all is zero, unless there is a target to reach', () => {
    giveSize();
    const empty = 'Nothing to chart for this period.';
    const view = render(<BarSeries {...props} data={bars(0, 0)} />);
    expect(screen.getByText(empty)).toBeTruthy();
    view.rerender(
      <StackedBars
        {...props}
        periods={periods}
        groups={[{ key: 'food', label: 'Food', values: [0, null] }]}
      />,
    );
    expect(screen.getByText(empty)).toBeTruthy();
    view.rerender(
      <BarSeries {...props} data={bars(0, 0)} target={{ label: 'Target', value: 5000 }} />,
    );
    expect(screen.queryByText(empty)).toBeNull();
    expect(ticks(view.container)).toContain('$0');
  });

  it('has a balance of zero as one line, and an amount spent of zero as nothing', () => {
    giveSize();
    const lines = [{ key: 'a', label: 'A', values: [0, 0] }];
    const view = render(<LineSeries {...props} periods={periods} lines={lines} />);
    expect(ticks(view.container)).toEqual(['$0']);
    expect(view.container.querySelector('.recharts-line path')).toBeTruthy();
    view.rerender(<LineSeries {...props} periods={periods} lines={lines} isZeroEmpty />);
    expect(screen.getByText('Nothing to chart for this period.')).toBeTruthy();
  });
});

describe('bars that stand for names', () => {
  const names = ['Everyday Chequing', 'Bills Chequing', 'Rainy Day Savings', 'Visa', 'Car Loan'];
  const ticks = (container: HTMLElement) =>
    [...container.querySelectorAll('.recharts-xAxis-tick-labels text')].map((tick) => ({
      text: tick.textContent,
      isSlanted: /rotate/.test(tick.getAttribute('transform') ?? ''),
    }));
  const data = names.map((label, index) => ({ key: `${index}`, label, value: index + 1 }));

  it('all have their name on a narrow chart, at a slant', () => {
    giveSize(320);
    const { container } = render(
      <BarSeries label="By account" formatValue={formatValue} data={data} named />,
    );
    const drawn = ticks(container);
    expect(drawn.map(({ isSlanted }) => isSlanted)).toEqual(names.map(() => true));
    drawn.forEach(({ text }, index) => {
      expect(names[index]?.startsWith((text ?? '').replace('…', ''))).toBe(true);
    });
    expect(drawn[3]?.text).toBe('Visa');
  });

  it('have it level where there is room, also beside what they are compared with', () => {
    giveSize(900);
    const { container } = render(
      <StackedBars
        label="By account"
        formatValue={formatValue}
        layout="grouped"
        named
        periods={data}
        groups={[{ key: 'now', label: 'Now', values: [1, 2, 3, 4, 5] }]}
      />,
    );
    expect(ticks(container)).toEqual(
      ['Everyday Chequi…', 'Bills Chequing', 'Rainy Day Savin…', 'Visa', 'Car Loan'].map(
        (text) => ({ text, isSlanted: false }),
      ),
    );
  });

  it('need no name on the axis when a legend has them', () => {
    giveSize(320);
    const coloured = data.map((bar) => ({ ...bar, color: 'teal' as const }));
    const { container } = render(
      <BarSeries label="By category" formatValue={formatValue} data={coloured} named />,
    );
    expect(ticks(container).some(({ isSlanted }) => isSlanted)).toBe(false);
    expect(screen.getAllByRole('listitem', { hidden: true })).toHaveLength(names.length);
  });
});

it('has nothing to press for a bar that opens nothing', () => {
  const onSelect = vi.fn();
  render(
    <BarSeries
      label="Spending by month"
      formatValue={formatValue}
      data={[
        { key: '2025-01', label: 'Jan', value: 120 },
        { key: '2025-02', label: 'Feb', value: 0 },
      ]}
      onSelect={onSelect}
      canSelect={({ key }) => key !== '2025-02'}
    />,
  );
  const [january, ...others] = screen.getAllByRole('button');
  expect(others).toEqual([]);
  fireEvent.click(january as HTMLElement);
  expect(onSelect.mock.calls[0]?.[0]).toMatchObject({ key: '2025-01' });
  expect(rowTexts()).toContain('Feb|$0');
});

it('opens a bar from anywhere in its column, unless it opens nothing', async () => {
  giveSize();
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, 600, 300),
  );
  const onSelect = vi.fn();
  const { container } = render(
    <BarSeries
      label="Spending by month"
      formatValue={formatValue}
      data={[
        { key: '2025-01', label: 'Jan', value: 120 },
        { key: '2025-02', label: 'Feb', value: 0 },
      ]}
      onSelect={onSelect}
      canSelect={({ key }) => key !== '2025-02'}
    />,
  );
  const drawing = container.querySelector('.recharts-wrapper') as HTMLElement;
  const clickAt = async (clientX: number) => {
    fireEvent.mouseMove(drawing, { clientX, clientY: 150 });
    await new Promise(requestAnimationFrame);
    fireEvent.click(drawing, { clientX, clientY: 150 });
  };
  await clickAt(500);
  await clickAt(200);
  await waitFor(() => expect(onSelect).toHaveBeenCalled());
  expect(onSelect.mock.calls.map(([bar]) => bar.key)).toEqual(['2025-01']);
});

it('has no pointer over a month without a value, and opens nothing there', async () => {
  giveSize();
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, 600, 300),
  );
  const onSelect = vi.fn();
  const { container } = render(
    <BarSeries
      label="Spent by month"
      formatValue={formatValue}
      data={[
        { key: '2025-01', label: 'Jan', value: 120 },
        { key: '2025-02', label: 'Feb', value: null },
      ]}
      onSelect={onSelect}
    />,
  );
  const drawing = container.querySelector('.recharts-wrapper') as HTMLElement;
  const hasPointer = () => drawing.className.includes('cursor-pointer');
  const clickAt = async (clientX: number) => {
    fireEvent.click(drawing, { clientX, clientY: 150 });
    // The chart answers a click one frame later.
    for (const _frame of [1, 2]) await new Promise((done) => requestAnimationFrame(done));
  };
  fireEvent.mouseMove(drawing, { clientX: 500, clientY: 150 });
  await waitFor(() => expect(hasPointer()).toBe(false));
  await clickAt(500);
  expect(onSelect).not.toHaveBeenCalled();
  fireEvent.mouseMove(drawing, { clientX: 200, clientY: 150 });
  await waitFor(() => expect(hasPointer()).toBe(true));
  await clickAt(200);
  expect(onSelect.mock.calls.map(([bar]) => bar.key)).toEqual(['2025-01']);
});

it('draws a bar for everything else in grey, like the other charts do', () => {
  giveSize();
  const { container } = render(
    <BarSeries
      label="Spending by category"
      formatValue={formatValue}
      data={[
        { key: 'food', label: 'Food', value: 120, color: 'teal' },
        { key: OTHER_KEY, label: 'Everything else', value: 80 },
      ]}
    />,
  );
  const fills = [...container.querySelectorAll('.recharts-bar-rectangle path')];
  expect(fills.map((bar) => bar.getAttribute('fill'))).toEqual(['var(--chart-7)', 'var(--input)']);
});

it.each([400, 430])('leaves room for the label of a target of %i, above every bar', (value) => {
  giveSize();
  const { container } = render(
    <BarSeries
      label="Saved by month"
      formatValue={formatValue}
      data={periods.map((period, index) => ({ ...period, value: [150, 270][index] ?? 0 }))}
      target={{ label: 'Target', value }}
    />,
  );
  const label = [...container.querySelectorAll('svg text')].find((text) =>
    text.textContent?.startsWith('Target'),
  );
  // Outlined in the colour behind it, to stay readable where it crosses a bar.
  expect(label?.getAttribute('stroke')).toBe('var(--card)');
  expect(label?.getAttribute('paint-order')).toBe('stroke');
  // The text stands on this line and is 12 px high.
  expect(Number(label?.getAttribute('y'))).toBeGreaterThanOrEqual(12);
});

it('gives a bar without a stored colour one that no other bar has', () => {
  giveSize();
  const { container } = render(
    <BarSeries
      label="Spending by category"
      formatValue={formatValue}
      data={[
        { key: 'home', label: 'Home', value: 80, color: 'blue' },
        { key: 'gifts', label: 'Gifts', value: 20 },
      ]}
    />,
  );
  const [home, gifts] = [...container.querySelectorAll('.recharts-bar-rectangle path')].map((bar) =>
    bar.getAttribute('fill'),
  );
  expect(home).toBe('var(--chart-1)');
  expect(gifts).toBe(seriesColors([{ key: 'home', color: 'blue' }, { key: 'gifts' }]).get('gifts'));
  expect(gifts).not.toBe(home);
});

it('neither folds nor reorders groups that stand side by side', () => {
  render(
    <StackedBars
      label="Comparison"
      layout="grouped"
      topN={1}
      {...{ formatValue, periods, groups }}
    />,
  );
  expect(rowTexts()[0]).toBe('Period|Food|Home|Fun');
});

it('sets a comparison beside the bars in grey, and opens only figures with something behind them', () => {
  giveSize();
  const onSelect = vi.fn();
  const now = { key: 'now', label: 'Now', color: 'blue' as const, values: [5, 0] };
  const before = { key: 'before', label: 'Before', values: [0, 3] };
  const { container } = render(
    <StackedBars
      label="By category"
      layout="grouped"
      heading="Category"
      periods={[
        { key: 'food', label: 'Food' },
        { key: 'home', label: 'Home' },
      ]}
      groups={[now]}
      comparison={before}
      formatValue={formatValue}
      onSelect={onSelect}
      canSelect={({ group, period }) => group.values[period.key === 'food' ? 0 : 1] !== 0}
    />,
  );
  expect(rowTexts()[0]).toBe('Category|Now|Before');
  const fills = [...container.querySelectorAll('.recharts-bar')].map(
    (bar) => bar.querySelector('path')?.getAttribute('fill') ?? null,
  );
  expect(fills).toEqual(['var(--chart-1)', 'var(--input)']);
  const buttons = screen.getAllByRole('button');
  expect(buttons).toHaveLength(2);
  fireEvent.click(buttons[1] as HTMLElement);
  expect(onSelect).toHaveBeenCalledWith({ period: { key: 'home', label: 'Home' }, group: before });
});

it('marks a point that has no neighbours, which a line alone would not show', () => {
  giveSize();
  const lines = [{ key: 'a', label: 'A', values: [1, null, 5, null, 2, 3] }];
  const six = Array.from({ length: 6 }, (_, index) => ({ key: `${index}`, label: `P${index}` }));
  const { container } = render(
    <LineSeries label="Balance" periods={six} {...{ formatValue, lines }} />,
  );
  expect(container.querySelectorAll('circle')).toHaveLength(2);
});

it('stacks the largest groups and opens the members behind "Everything else"', () => {
  const onSelect = vi.fn();
  render(
    <StackedBars
      label="Spending"
      formatValue={formatValue}
      periods={periods}
      groups={groups}
      topN={1}
      onSelect={onSelect}
    />,
  );
  expect(rowTexts()).toEqual(['Period|Home|Everything else', 'Jan|$900|$35', 'Feb|$900|$40']);
  fireEvent.click(screen.getByRole('button', { name: '$35' }));
  expect(onSelect).toHaveBeenCalledWith({
    period: periods[0],
    group: expect.objectContaining({ key: OTHER_KEY, members: ['food', 'fun'] }),
  });
});

it('lists the comparison beside the lines, with gaps for missing data', () => {
  render(
    <LineSeries
      label="Spending so far"
      formatValue={formatValue}
      periods={periods}
      lines={groups.slice(2)}
      comparison={{ key: 'before', label: 'Last year', values: [7, 9] }}
    />,
  );
  expect(rowTexts()).toEqual(['Period|Fun|Last year', 'Jan|$5|$7', 'Feb|No data|$9']);
});

describe('a line chart that opens what is behind it', () => {
  const lines: ChartGroup[] = [
    { key: 'in', label: 'In', values: [30, 0] },
    { key: 'out', label: 'Out', values: [20, 40] },
  ];

  it('says which line a figure in the table is of', () => {
    const onSelect = vi.fn();
    render(<LineSeries label="Money" {...{ formatValue, periods, lines, onSelect }} />);
    fireEvent.click(screen.getByRole('button', { name: '$20' }));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(periods[0], lines[1]);
    expect(screen.getByRole('button', { name: '$0' })).toBeTruthy();
  });

  it('has no button for a figure that cannot be opened', () => {
    render(
      <LineSeries
        label="Money"
        {...{ formatValue, periods, lines, onSelect: vi.fn() }}
        canSelect={({ key }, line) => !(key === '2025-02' && line.key === 'in')}
      />,
    );
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual([
      '$30',
      '$20',
      '$40',
    ]);
    expect(rowTexts()).toContain('Feb|$0|$40');
  });

  it('is one Tab stop, which the arrow keys move and which is remembered', () => {
    const onSelect = vi.fn();
    render(
      <LineSeries
        label="Money"
        {...{ formatValue, periods, lines, onSelect }}
        canSelect={({ key }, line) => !(key === '2025-02' && line.key === 'in')}
      />,
    );
    const grid = screen.getByRole('grid');
    const figure = screen.getByRole('figure', { name: 'Money' });
    const stops = () => [...figure.querySelectorAll<HTMLElement>('[tabindex="0"]')];
    const [first] = stops();
    expect(stops().map((stop) => stop.textContent)).toEqual(['$30']);
    act(() => first?.focus());
    const key = (name: string) =>
      fireEvent.keyDown(document.activeElement as Element, { key: name });
    const focused = () => document.activeElement?.textContent;
    key('ArrowRight');
    expect(focused()).toBe('$20');
    key('ArrowDown');
    expect(focused()).toBe('$40');
    // A figure that opens nothing is read out all the same.
    key('ArrowLeft');
    expect(focused()).toBe('$0');
    key('ArrowDown');
    expect(focused()).toBe('$0');
    act(() => (document.activeElement as HTMLElement).blur());
    expect(stops().map((stop) => stop.textContent)).toEqual(['$0']);
    const help = document.getElementById(grid.getAttribute('aria-describedby') ?? '');
    expect(help?.textContent).toBe('Arrow keys move between the figures. Enter opens one.');
  });

  it('stays a plain table where nothing can be opened', () => {
    render(<LineSeries label="Money" {...{ formatValue, periods, lines }} />);
    expect(screen.queryByRole('grid')).toBeNull();
    const region = screen.getByRole('region', { name: 'Money, as a table' });
    expect(region.tabIndex).toBe(0);
    expect(region.querySelectorAll('[tabindex]')).toHaveLength(0);
  });

  it('gives only the period for a click on the drawing', async () => {
    giveSize();
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(600);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 600, 300),
    );
    const onSelect = vi.fn();
    const { container } = render(
      <LineSeries label="Money" {...{ formatValue, periods, lines, onSelect }} />,
    );
    const drawing = container.querySelector('.recharts-wrapper') as HTMLElement;
    fireEvent.mouseMove(drawing, { clientX: 590, clientY: 100 });
    await new Promise(requestAnimationFrame);
    fireEvent.click(drawing, { clientX: 590, clientY: 100 });
    await waitFor(() => expect(onSelect).toHaveBeenCalled());
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(periods[1]);
  });
});

it('gives shares of the positive slices only, and still lists a net refund', () => {
  render(
    <Donut
      label="Share of spending"
      formatValue={formatValue}
      slices={[
        { key: 'a', label: 'Food', value: 25 },
        { key: 'b', label: 'Home', value: 75 },
        { key: 'c', label: 'Travel', value: -40 },
      ]}
      centerLabel="Total"
      centerValue="$60"
    />,
  );
  expect(rowTexts()).toEqual(['Name|Value|Share', 'Home|$75|75%', 'Food|$25|25%', 'Travel|$-40|–']);
});

describe('Heatgrid', () => {
  it('shades by size against the largest cell, whatever its sign', () => {
    expect(heatLevel(null, 100)).toBe(0);
    expect(heatLevel(-100, 100)).toBe(1);
    expect(heatLevel(25, 100)).toBe(0.25);
    expect(heatLevel(0, 0)).toBe(0);
  });

  it('opens the lines behind a cell', () => {
    const onSelect = vi.fn();
    render(<Heatgrid label="Grid" {...{ formatValue, periods, groups, onSelect }} />);
    const food = screen.getByRole('row', { name: /Food/ });
    fireEvent.click(within(food).getByRole('button', { name: 'Food, Feb: $40' }));
    expect(onSelect).toHaveBeenCalledWith({ period: periods[1], group: groups[0] });
  });
});

describe('Heatgrid extras', () => {
  const totals = { key: 'total', label: 'All', values: [935, 940] };

  it('adds columns for each group and for the totals row', () => {
    render(
      <Heatgrid
        label="Grid"
        {...{ formatValue, periods, groups, totals }}
        extraColumns={[
          { key: 'count', heading: 'Months', cell: ({ values }) => values.filter(Boolean).length },
        ]}
      />,
    );
    expect(rowTexts()).toEqual([
      'Group|Jan|Feb|Months',
      'Food|$30|$40|2',
      'Home|$900|$900|2',
      'Fun|$5|–|1',
      'All|$935|$940|2',
    ]);
  });

  it('marks a cell of the totals row, which belongs to no single group', () => {
    const onSelect = vi.fn();
    render(<Heatgrid label="Grid" {...{ formatValue, periods, groups, totals, onSelect }} />);
    fireEvent.click(screen.getByRole('button', { name: 'All, Jan: $935' }));
    expect(onSelect).toHaveBeenCalledWith({ period: periods[0], group: totals, isTotal: true });
  });

  it('opens a whole group from its name', () => {
    const onSelectGroup = vi.fn();
    render(<Heatgrid label="Grid" {...{ formatValue, periods, groups, onSelectGroup }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Home' }));
    expect(onSelectGroup).toHaveBeenCalledWith(groups[1]);
  });

  it('is one Tab stop with something to open, and the arrow keys reach every cell', () => {
    const [onSelect, onSelectGroup] = [vi.fn(), vi.fn()];
    const extraColumns = [{ key: 'sum', heading: 'Sum', cell: () => 'sum' }];
    const props = { formatValue, periods, groups, totals, extraColumns };
    const view = render(<Heatgrid label="Grid" {...props} {...{ onSelect, onSelectGroup }} />);
    const stops = () => view.container.querySelectorAll('[tabindex="0"]');
    const press = (key: string, ctrlKey = false) =>
      fireEvent.keyDown(document.activeElement as Element, { key, ctrlKey });
    const at = () => {
      expect([...stops()]).toEqual([document.activeElement]);
      return document.activeElement?.textContent;
    };
    expect(stops()).toHaveLength(1);
    (stops()[0] as HTMLElement).focus();
    expect(at()).toBe('Food');
    press('ArrowRight');
    expect(at()).toBe('$30');
    press('End');
    expect(at()).toBe('sum');
    press('ArrowLeft');
    press('ArrowDown');
    press('ArrowDown');
    expect(at(), 'without a figure').toBe('–');
    press('End', true);
    press('Home');
    expect(at()).toBe('All');
    press('ArrowUp');
    press('End');
    const fewer = {
      periods: periods.slice(0, 1),
      groups: groups.slice(0, 1).map((group) => ({ ...group, values: group.values.slice(0, 1) })),
      totals: { ...totals, values: totals.values.slice(0, 1) },
      extraColumns: [],
    };
    view.rerender(<Heatgrid label="Grid" {...{ ...props, ...fewer, onSelect, onSelectGroup }} />);
    expect(stops(), 'the row and the column of the last one are gone').toHaveLength(1);
    view.rerender(<Heatgrid label="Grid" {...props} />);
    expect(stops(), 'nothing to open').toHaveLength(0);
    expect(screen.getByRole('table', { name: 'Grid' })).toBeTruthy();
  });

  it('gives a cut name in full, and opens nothing for a group without any figure', () => {
    const gone = { key: 'gone', label: 'Boats and other things that float', values: [null, null] };
    const props = {
      formatValue,
      periods,
      groups: [...groups, gone],
      totals,
      onSelectGroup: vi.fn(),
    };
    render(<Heatgrid label="Grid" {...props} />);
    expect(screen.queryByRole('button', { name: gone.label })).toBeNull();
    const titles = screen.getAllByRole('rowheader').map((name) => name.getAttribute('title'));
    expect(titles).toEqual(['Food', 'Home', 'Fun', gone.label, 'All']);
  });

  describe('where it starts', () => {
    let resize = () => {};
    beforeEach(() => {
      vi.stubGlobal(
        'ResizeObserver',
        class {
          constructor(callback: () => void) {
            resize = callback;
          }
          observe() {}
          disconnect() {}
        },
      );
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });
    /** A frame of `width` around 100 px of names and columns of 80 px, which is all this DOM knows. */
    const giveWidths = (width: number) => {
      const define = (name: string, get: (this: HTMLElement) => number) =>
        vi.spyOn(HTMLElement.prototype, name as 'offsetLeft', 'get').mockImplementation(get);
      const indexOf = (cell: HTMLElement) => (cell as HTMLTableCellElement).cellIndex;
      define('clientWidth', () => width);
      define('offsetWidth', function () {
        return indexOf(this) === 0 ? 100 : 80;
      });
      define('offsetLeft', function () {
        return indexOf(this) === 0 ? 0 : 100 + (indexOf(this) - 1) * 80;
      });
      vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(
        () => 100 + (screen.queryAllByRole('columnheader').length - 1) * 80,
      );
    };
    const many = Array.from({ length: 12 }, (_, index) => ({
      key: `${index}`,
      label: `P${index}`,
    }));
    const wide = [{ key: 'food', label: 'Food', values: many.map(() => 1) }];
    const columns = ['Total', 'Trend', 'Change'].map((heading) => ({
      key: heading,
      heading,
      cell: () => heading,
    }));
    const grid = (extra: number, status?: 'loading' | 'error') => (
      <Heatgrid
        label="Grid"
        status={status}
        {...{ formatValue, periods: many, groups: wide }}
        extraColumns={columns.slice(0, extra)}
      />
    );
    const frame = () => screen.getByRole('table').parentElement as HTMLElement;
    const scrolled = () => frame().scrollLeft;

    it('is its end, also after a column is added', () => {
      giveWidths(600);
      const view = render(grid(1));
      expect(scrolled()).toBe(1140 - 600);
      view.rerender(grid(3));
      resize();
      expect(scrolled()).toBe(1300 - 600);
    });

    it('stays where someone scrolled to when a column comes or goes', () => {
      giveWidths(600);
      const view = render(grid(2));
      frame().scrollLeft = 20;
      for (const extra of [3, 1]) {
        view.rerender(grid(extra));
        resize();
        expect(scrolled()).toBe(20);
      }
    });

    it.each(['loading', 'error'] as const)('is the same after %s', (status) => {
      giveWidths(600);
      const view = render(grid(3, status));
      expect(screen.queryByRole('table')).toBeNull();
      view.rerender(grid(3));
      expect(scrolled()).toBe(1300 - 600);
    });

    it('is the latest period beside the names where the end would leave no period in view', () => {
      giveWidths(300);
      render(grid(3));
      // 11 periods to the left of the last one.
      expect(scrolled()).toBe(11 * 80);
    });

    it('stays right when the sizes change, as when a font arrives, until someone scrolls', () => {
      giveWidths(600);
      render(grid(3));
      expect(scrolled()).toBe(1300 - 600);
      giveWidths(300);
      resize();
      expect(scrolled()).toBe(11 * 80);
      frame().scrollLeft = 20;
      giveWidths(600);
      resize();
      expect(scrolled()).toBe(20);
    });
  });

  describe('with 2,000 groups', () => {
    const months = Array.from({ length: 12 }, (_, at) => ({ key: `m${at}`, label: `M${at}` }));
    const many = Array.from({ length: 2000 }, (_, at) => ({
      key: `g${at}`,
      label: `Group ${at}`,
      values: months.map((_, month) => (at * 7919 + month * 104_729) % 9973),
    }));
    // The largest of a period is as wide as the period needs, and stays in the page for that.
    many[1500] = { key: 'g1500', label: 'Group 1500', values: months.map(() => 1_000_000) };
    const total = { key: 'total', label: 'All', values: months.map(() => 5) };
    const format = vi.fn((value: number) => `$${value}`);
    const props = {
      label: 'Grid',
      formatValue: format,
      periods: months,
      groups: many,
      totals: total,
    };
    const onSelect = vi.fn();
    const long = <Heatgrid {...props} onSelect={onSelect} />;
    const drawn = () => screen.getAllByRole('rowheader').map(({ textContent }) => textContent);
    const press = (key: string, ctrlKey = false) =>
      fireEvent.keyDown(document.activeElement as Element, { key, ctrlKey });
    const focused = () => document.activeElement?.getAttribute('aria-label');
    beforeEach(() => {
      vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(34);
      format.mockClear();
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('draws those in view, the widest and the total, and says how many there are', () => {
      render(long);
      expect(drawn().length).toBeLessThan(60);
      expect(drawn()).toEqual(expect.arrayContaining(['Group 0', 'Group 1500', 'All']));
      const grid = screen.getByRole('grid');
      expect(grid.getAttribute('aria-rowcount')).toBe('2002');
      const row = (name: string) => screen.getByRole('row', { name: new RegExp(`^${name} `) });
      expect(row('Group 1500').getAttribute('aria-rowindex')).toBe('1502');
      expect(row('All').getAttribute('aria-rowindex')).toBe('2002');
      // The rows that are not there leave their room.
      const heights = [...grid.querySelectorAll<HTMLElement>('tr[aria-hidden] td')].map((cell) =>
        Number.parseFloat(cell.style.height),
      );
      const room = heights.reduce((sum, height) => sum + height, 0);
      expect(room + (drawn().length - 1) * 34).toBe(2000 * 34);
    });

    it('draws only the rows that the focus leaves and comes to', () => {
      render(long);
      act(() => screen.getByRole('button', { name: 'Group 0, M0: $0' }).focus());
      format.mockClear();
      press('ArrowDown');
      expect(focused()).toBe('Group 1, M0: $7919');
      expect(format.mock.calls.length).toBeLessThanOrEqual(2 * 12);
    });

    it('takes the focus to a row that was not drawn yet, and keeps it in the page', () => {
      render(long);
      act(() => screen.getByRole('button', { name: 'All, M0: $5' }).focus());
      expect(drawn()).not.toContain('Group 1999');
      press('ArrowUp');
      expect(focused()).toMatch(/^Group 1999, M0: /);
      for (let step = 0; step < 3; step += 1) press('PageUp');
      expect(focused()).toMatch(/^Group 1969, M0: /);
      press('Home', true);
      press('ArrowRight');
      expect(focused()).toBe('Group 0, M0: $0');
      expect(screen.getByRole('grid').querySelectorAll('[tabindex="0"]')).toHaveLength(1);
    });

    it('has all of them on paper', () => {
      render(long);
      fireEvent(window, new Event('beforeprint'));
      expect(drawn()).toHaveLength(2001);
      fireEvent(window, new Event('afterprint'));
      expect(drawn().length).toBeLessThan(60);
    });

    it('keeps the focus on its cell while it is printed and after that', () => {
      render(long);
      act(() => screen.getByRole('button', { name: 'Group 0, M0: $0' }).focus());
      press('ArrowDown');
      const cell = document.activeElement;
      expect(focused()).toBe('Group 1, M0: $7919');
      fireEvent(window, new Event('beforeprint'));
      expect(drawn()).toHaveLength(2001);
      expect(document.activeElement).toBe(cell);
      fireEvent(window, new Event('afterprint'));
      expect(drawn().length).toBeLessThan(60);
      expect(document.activeElement).toBe(cell);
    });
  });

  it('has the same states as the other charts', () => {
    const props = { label: 'Grid', formatValue, periods, groups: [] };
    const view = render(<Heatgrid {...props} emptyText="No spending yet." />);
    expect(screen.getByText('No spending yet.')).toBeTruthy();
    view.rerender(<Heatgrid {...props} status="loading" />);
    expect(screen.getByRole('status').textContent).toBe('Loading Grid');
    view.rerender(<Heatgrid {...props} status="error" />);
    expect(screen.getByRole('alert').textContent).toContain('Grid could not load');
  });
});

describe('Sparkline', () => {
  it('lifts the pen over missing values and centres a flat line', () => {
    expect(sparklinePath([0, null, 10])).toBe('M0,30M100,2');
    expect(sparklinePath([4, 4])).toBe('M0,16L100,16');
  });

  it('is an image with a name', () => {
    render(<Sparkline label="Rising since January" values={[1, 2]} />);
    expect(screen.getByRole('img', { name: 'Rising since January' })).toBeTruthy();
  });
});

describe('what a tap on the drawing opens', () => {
  // A mark can be too small for a finger, and only its button in the table makes up for that.
  const props = { label: 'Money', formatValue };
  const bars = periods.map((period, index) => ({ ...period, value: index + 1 }));
  const slices = groups.map(({ key, label }, index) => ({ key, label, value: index + 1 }));
  type Open = (...what: unknown[]) => void;
  it.each<[string, number, string, (onSelect: Open) => ReactElement]>([
    ['bars', 2, '', (onSelect) => <BarSeries {...props} data={bars} onSelect={onSelect} />],
    [
      'stacked bars',
      5,
      '.recharts-bar-rectangle',
      (onSelect) => <StackedBars {...props} {...{ periods, groups, onSelect }} />,
    ],
    [
      'lines',
      5,
      '',
      (onSelect) => <LineSeries {...props} {...{ periods, onSelect }} lines={groups} />,
    ],
    [
      'shares',
      3,
      '.recharts-pie-sector',
      (onSelect) => (
        <Donut {...props} {...{ slices, onSelect }} centerLabel="Total" centerValue="$6" />
      ),
    ],
  ])('is in the table too: %s', (_, count, marks, draw) => {
    giveSize();
    const onSelect = vi.fn();
    const { container } = render(draw(onSelect));
    for (const button of screen.getAllByRole('button')) fireEvent.click(button);
    expect(onSelect).toHaveBeenCalledTimes(count);
    if (!marks) return;
    const fromTable = [...onSelect.mock.calls];
    onSelect.mockClear();
    const drawn = [...container.querySelectorAll(marks)];
    expect(drawn.length).toBeGreaterThan(0);
    for (const mark of drawn) fireEvent.click(mark);
    expect(onSelect).toHaveBeenCalledTimes(drawn.length);
    for (const call of onSelect.mock.calls) expect(fromTable).toContainEqual(call);
  });

  // Only February has a button.
  const canSelect = ({ key }: { key: string }) => key === '2025-02';
  it.each<[string, (onSelect: Open) => ReactElement]>([
    ['bars', (onSelect) => <BarSeries {...props} data={bars} {...{ onSelect, canSelect }} />],
    [
      'lines',
      (onSelect) => (
        <LineSeries {...props} {...{ periods, onSelect, canSelect }} lines={groups.slice(0, 1)} />
      ),
    ],
  ])('is nothing where the table has no button: %s', async (_, draw) => {
    giveSize();
    const onSelect = vi.fn();
    const { container } = render(draw(onSelect));
    expect(screen.getAllByRole('button')).toHaveLength(1);
    const drawing = container.querySelector('.recharts-wrapper') as HTMLElement;
    const tap = async (clientX: number, period: string) => {
      fireEvent.mouseMove(drawing, { clientX, clientY: 150 });
      await waitFor(() =>
        expect(container.querySelector('.recharts-tooltip-wrapper')?.textContent).toContain(period),
      );
      fireEvent.click(drawing, { clientX, clientY: 150 });
      // The chart answers a click one frame later.
      for (const _frame of [1, 2]) await new Promise((done) => requestAnimationFrame(done));
    };
    await tap(130, 'Jan');
    expect(onSelect).not.toHaveBeenCalled();
    await tap(560, 'Feb');
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0]?.[0]).toMatchObject({ key: '2025-02' });
  });

  it('is nothing where the table has no button: stacked bars', () => {
    giveSize();
    const onSelect = vi.fn();
    const { container } = render(
      <StackedBars
        {...props}
        {...{ periods, groups, onSelect }}
        canSelect={({ period }) => canSelect(period)}
      />,
    );
    const buttons = screen.getAllByRole('button').length;
    for (const mark of container.querySelectorAll('.recharts-bar-rectangle')) fireEvent.click(mark);
    expect(onSelect).toHaveBeenCalledTimes(buttons);
    for (const [{ period }] of onSelect.mock.calls) expect(period.key).toBe('2025-02');
  });
});
