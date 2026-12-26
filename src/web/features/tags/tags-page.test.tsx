import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Usage } from '@/shared/records';
import type { TagItem } from '@/shared/tags';
import { TagPicker } from '@/web/components/tag-picker';
import { Held, renderWithReference, testId, testReference, typeInto } from '@/web/lib/testing';
import { act, choose, openPage, press, refusal, unused } from '../records/testing';
import { useCreateTag } from './api';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const [cottage, work] = [30, 31].map(testId);
const list: TagItem[] = [
  { id: testId(30), name: 'Cottage', colour: 'teal', usageCount: 1200 },
  { id: testId(31), name: 'Work', colour: null, usageCount: 0 },
];

const open = (usage: Partial<Usage> = {}, change: () => unknown = () => null, tags = list) =>
  openPage('/settings/tags', ({ method, path }) => {
    if (method !== 'GET') return change();
    return path.endsWith('/usage') ? { ...unused, ...usage } : tags;
  });
const name = () => screen.findByRole('textbox', { name: 'Name' });

describe('the tags page', () => {
  it('lists tags with their use, and searches them', async () => {
    open();
    const link = await screen.findByRole('link', { name: '1,200 transactions with Cottage' });
    expect(link.getAttribute('href')).toBe(`/transactions?tag=${cottage}`);
    const search = screen.getByRole('searchbox', { name: 'Search tags' });
    fireEvent.change(search, { target: { value: 'WÖR' } });
    expect(screen.queryByText('Cottage')).toBeNull();
    expect(screen.getByText('Work')).toBeTruthy();
    fireEvent.change(search, { target: { value: 'boat' } });
    expect(await screen.findByText('No tag matches “boat”')).toBeTruthy();
    press('Clear the search');
    expect(await screen.findByText('Cottage')).toBeTruthy();
  });

  it('says what tags are for when there are none', async () => {
    open({}, undefined, []);
    expect(await screen.findByText('No tags yet')).toBeTruthy();
  });

  it('adds a tag', async () => {
    const changes = open();
    await screen.findByText('Work');
    press('Add tag');
    const form = within(await screen.findByRole('dialog', { name: 'Add a tag' }));
    fireEvent.change(await name(), { target: { value: ' Garden ' } });
    fireEvent.click(form.getByRole('button', { name: 'Add tag' }));
    await waitFor(() =>
      expect(changes).toMatchObject([
        { method: 'POST', path: '/api/tags', body: { name: 'Garden', colour: null } },
      ]),
    );
  });

  it('leaves the focus in the form of another tag when the list comes late', async () => {
    let refresh = (_: TagItem[]) => {};
    let isSaved = false;
    openPage('/settings/tags', ({ method, path }) => {
      if (method !== 'GET') {
        isSaved = true;
        return null;
      }
      if (path.endsWith('/usage')) return unused;
      return isSaved ? new Promise<TagItem[]>((resolve) => (refresh = resolve)) : list;
    });
    await act('Cottage', 'Edit…');
    fireEvent.change(await name(), { target: { value: 'Cabin' } });
    press('Save');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await act('Work', 'Edit…');
    const field = await name();
    field.focus();
    refresh(list.map((tag) => (tag.name === 'Cottage' ? { ...tag, name: 'Cabin' } : tag)));
    await screen.findByText('Cabin');
    expect(document.activeElement).toBe(field);
  });

  it('offers to merge into the tag that has the name', async () => {
    const taken = { id: cottage, name: 'Cottage' };
    let answer: unknown = refusal(409, 'name_taken', '“Cottage” already exists', taken);
    const changes = open({}, () => answer);
    await act('Work', 'Edit…');
    fireEvent.change(await name(), { target: { value: 'cottage' } });
    press('Save');
    expect(await screen.findByText('“Cottage” already exists')).toBeTruthy();
    // Of another name nobody knows it yet.
    fireEvent.change(await name(), { target: { value: 'Cottages' } });
    expect(screen.queryByText('“Cottage” already exists')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Merge into Cottage…' })).toBeNull();
    fireEvent.change(await name(), { target: { value: 'cottage' } });
    answer = null;
    press('Merge into Cottage…');
    const question = await screen.findByRole('alertdialog', { name: 'Merge Work into Cottage?' });
    expect(question.textContent).toContain('and Work disappears. This cannot be undone.');
    press('Merge');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(changes[1]).toMatchObject({
      path: '/api/tags/merge',
      body: { fromIds: [work], toId: cottage },
    });
  });

  it('merges the selected ones into the one to keep', async () => {
    const changes = open();
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select Work' }));
    const merge = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Merge into one…' });
    expect(merge().disabled, 'one alone').toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Cottage' }));
    fireEvent.click(merge());
    expect(await screen.findByText('Cottage, Work')).toBeTruthy();
    press('Merge');
    expect(await screen.findByText('Choose a tag')).toBeTruthy();
    await choose(/^Tag/, /^Cottage/);
    press('Merge');
    await waitFor(() =>
      expect(changes).toMatchObject([{ body: { fromIds: [work], toId: cottage } }]),
    );
  });

  it('names the saved filters and reports that a merge took a part from', async () => {
    const adjusted = [
      { use: 'savedFilters', name: 'Weekends' },
      { use: 'savedReports', name: 'By season' },
      { use: 'savedFilters', name: 'All but work', findsLess: true },
    ];
    open({}, () => ({ adjusted }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select Work' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Cottage' }));
    press('Merge into one…');
    await choose(/^Tag/, /^Cottage/);
    press('Merge');
    const message = 'Have a look at the saved filter “Weekends” and the saved report “By season”';
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.getByText(/one of the two is gone from it/)).toBeTruthy();
    expect(screen.getByText('Have a look at the saved filter “All but work”')).toBeTruthy();
    expect(screen.getByText(/It finds less now/)).toBeTruthy();
  });

  it('does not offer a tag itself to merge into', async () => {
    open();
    await act('Work', 'Merge into another…');
    fireEvent.click(await screen.findByRole('combobox', { name: /^Tag/ }));
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['Cottage']);
  });

  it('cannot delete a tag before it knows what uses it', async () => {
    let release = (_: Usage) => {};
    const usage = new Promise<Usage>((resolve) => {
      release = resolve;
    });
    openPage('/settings/tags', ({ path }) => (path.endsWith('/usage') ? usage : list));
    await act('Cottage', 'Delete…');
    await screen.findByText('Checking what uses it');
    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Delete tag' });
    expect(button.disabled).toBe(true);
    release(unused);
    await waitFor(() => expect(button.disabled).toBe(false));
  });

  it('cannot delete a tag when a later check of its use fails', async () => {
    let answer = (): unknown => ({ ...unused, transactions: 3 });
    openPage('/settings/tags', ({ path }) => (path.endsWith('/usage') ? answer() : list));
    await act('Cottage', 'Delete…');
    await screen.findByText('Used by 3 transactions.');
    press('Cancel');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    answer = () => refusal(400, 'broken', 'Broken');
    await act('Cottage', 'Delete…');
    await screen.findByText('Its use could not be checked');
    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Delete tag' });
    expect(button.disabled).toBe(true);
    answer = () => unused;
    press('Try again');
    await screen.findByText('Nothing uses it.');
    expect(button.disabled).toBe(false);
  });

  it('says what uses a tag before it is deleted', async () => {
    const changes = open({ transactions: 1200, trackers: 1 });
    await act('Cottage', 'Delete…');
    expect(await screen.findByText('Used by 1,200 transactions and 1 tracker.')).toBeTruthy();
    expect(screen.getByText('Those transactions stay, without this tag.')).toBeTruthy();
    press('Delete tag');
    await waitFor(() =>
      expect(changes).toMatchObject([{ method: 'DELETE', path: `/api/tags/${cottage}` }]),
    );
  });

  it('names the transactions in the bin, which come back without the tag', async () => {
    let inBin = 1;
    const told: (string | null)[] = [];
    openPage('/settings/tags', ({ method, path, query }) => {
      if (method === 'GET') return path.endsWith('/usage') ? { ...unused, inBin } : list;
      told.push(query.get('inBin'));
      if (told.length > 1) return null;
      // Another one went there while the question was open.
      inBin = 2;
      return refusal(409, 'in_use', 'Two are in the bin');
    });
    await act('Work', 'Delete…');
    expect(await screen.findByText('Used by 1 transaction in the bin.')).toBeTruthy();
    expect(screen.getByText(/^1 transaction in the bin comes back without this tag/)).toBeTruthy();
    press('Delete tag');
    expect(await screen.findByText('Used by 2 transactions in the bin.')).toBeTruthy();
    expect(screen.getByText(/^2 transactions in the bin come back without this tag/)).toBeTruthy();
    press('Delete tag');
    await waitFor(() => expect(told).toEqual(['1', '2']));
  });
});

function CreatingPicker({ onChange }: { onChange: (value: string[]) => void }) {
  const create = useCreateTag();
  return (
    <Held initial={[testId(30)]} onChange={onChange}>
      {(value, change) => (
        <TagPicker label="Tags" value={value} onChange={change} onCreate={create} />
      )}
    </Held>
  );
}

it('gives a tag that was made in another tab once the pickers know it', async () => {
  let reads = 0;
  const cabin = { id: testId(38), name: 'Cabin', colour: null };
  const tags = [...testReference.tags, cabin];
  vi.stubGlobal('fetch', async (_: string, { method = 'GET' }: RequestInit = {}) => {
    if (method === 'POST') return refusal(409, 'name_taken', 'Taken', cabin);
    reads += 1;
    return Response.json({ ...testReference, tags });
  });
  const onChange = vi.fn();
  const client = new QueryClient();
  renderWithReference(<CreatingPicker onChange={onChange} />, client);
  const add = async (name: string) => {
    typeInto(screen.getByRole('combobox', { name: /^Search/ }), name);
    fireEvent.click(await screen.findByRole('option', { name: `Create “${name}”` }));
  };
  fireEvent.click(screen.getByRole('combobox'));
  await screen.findByRole('listbox');
  await add('cabîn');
  await waitFor(() => expect(onChange).toHaveBeenCalledWith([cottage, cabin.id]));
  expect(screen.getByRole('button', { name: 'Remove Cabin', hidden: true })).toBeTruthy();
  expect(screen.queryByText('Unknown tag')).toBeNull();

  await add('cäbin');
  await waitFor(() => expect(reads).toBe(2));
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(onChange, 'chosen already').toHaveBeenCalledOnce();
  expect(screen.getAllByRole('button', { name: 'Remove Cabin', hidden: true })).toHaveLength(1);
});

describe('useCreateTag', () => {
  function create(answer: Response) {
    vi.stubGlobal('fetch', async () => answer);
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    return renderHook(useCreateTag, { wrapper }).result.current('Work');
  }

  it('gives the id of the new tag', async () => {
    const tag = { id: work, name: 'Work', colour: null };
    expect(await create(Response.json(tag, { status: 201 }))).toBe(work);
  });

  it('gives the tag that has the name already', async () => {
    const taken = refusal(409, 'name_taken', '“Work” already exists', { id: work, name: 'Work' });
    expect(await create(taken)).toBe(work);
  });

  it('gives nothing when it fails', async () => {
    expect(await create(refusal(400, 'invalid', 'Broken'))).toBeNull();
  });
});
