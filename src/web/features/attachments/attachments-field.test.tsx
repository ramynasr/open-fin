import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { type Attachment, maxAttachmentBytes } from '@/shared/attachments';
import { Toaster } from '@/web/components/ui/sonner';
import { renderWithReference, testId, withRestore } from '@/web/lib/testing';
import { AttachmentsField } from './attachments-field';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const receipt: Attachment = {
  ...{ id: testId(1), fileName: 'receipt.pdf', size: 34_567, isMissing: false },
  createdAt: '2026-03-01T15:00:00.000Z',
};

/** Shows the files of a transaction on a server that keeps them in a list. */
function open(files: Attachment[], refuse: (name: string) => string | null = () => null) {
  let stored = files;
  const sent: string[] = [];
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const { pathname, searchParams } = new URL(input, 'http://localhost');
    const method = init.method ?? 'GET';
    if (!pathname.startsWith('/api/attachments')) return Response.json({});
    if (method === 'GET') return Response.json(stored);
    const name = searchParams.get('name') ?? '';
    sent.push(`${method} ${name || pathname}`);
    if (method === 'DELETE') {
      stored = stored.filter(({ id }) => !pathname.endsWith(id));
      return new Response(null, { status: 204 });
    }
    const message = refuse(name);
    if (message) return Response.json({ error: { code: 'no', message } }, { status: 422 });
    const added = { ...receipt, id: testId(10 + stored.length), fileName: name };
    stored = [...stored, added];
    return Response.json(added, { status: 201 });
  });
  renderWithReference(
    <>
      <AttachmentsField transactionId={testId(100)} />
      <Toaster />
    </>,
  );
  return sent;
}
const choose = (...files: File[]) =>
  fireEvent.change(screen.getByLabelText('Files to attach'), { target: { files } });

it('lists the files as downloads, and says which are missing', async () => {
  open([receipt, { ...receipt, id: testId(2), fileName: 'gone.png', isMissing: true }]);
  const link = await screen.findByRole('link', { name: 'receipt.pdf' });
  expect(link.getAttribute('href')).toBe(`/api/attachments/${testId(1)}/file`);
  expect(link.hasAttribute('download')).toBe(true);
  expect(link.closest('li')?.textContent).toBe('receipt.pdf 34 KB');
  expect(screen.queryByRole('link', { name: 'gone.png' })).toBeNull();
  expect(screen.getByText('(missing on the server)')).toBeTruthy();
});

it('attaches each file that can be, and says why another was not', async () => {
  const sent = open([], (name) => (name === 'b.txt' ? 'Only PDF files and images' : null));
  const large = new File([], 'large.png');
  Object.defineProperty(large, 'size', { value: maxAttachmentBytes + 1 });
  choose(new File(['x'], 'a.png'), new File(['x'], 'b.txt'), large, new File(['x'], 'c.png'));
  expect((await screen.findByRole('alert')).textContent).toBe(
    'b.txt: Only PDF files and imageslarge.png: This file is too large. Files can have 20 MB.',
  );
  expect(sent).toEqual(['POST a.png', 'POST b.txt', 'POST c.png']);
  expect(await screen.findByRole('link', { name: 'c.png' })).toBeTruthy();
  choose(new File(['x'], 'd.png'));
  await screen.findByRole('link', { name: 'd.png' });
  expect(screen.queryByRole('alert')).toBeNull();
});

it('deletes a file only after asking, and leaves the focus on the page', async () => {
  const sent = open([receipt]);
  fireEvent.click(await screen.findByRole('button', { name: 'Delete receipt.pdf…' }));
  const question = await screen.findByRole('alertdialog');
  expect(question.textContent).toContain(
    'receipt.pdf is deleted at once, also when you do not save',
  );
  expect(sent).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: 'Delete file' }));
  await waitFor(() => expect(screen.queryByRole('link', { name: 'receipt.pdf' })).toBeNull());
  expect(sent).toEqual([`DELETE /api/attachments/${testId(1)}`]);
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Attach files…' })),
  );
});

it('attaches no file to the records that a restore brings in the meantime', async () => {
  let restore = () => {};
  open([], (name) => {
    if (name === 'b.png') restore();
    return null;
  });
  const server = await withRestore();
  restore = server.restore;
  choose(...['a.png', 'b.png', 'c.png', 'd.png'].map((name) => new File(['x'], name)));
  const refused = (await screen.findByRole('alert')).textContent;
  expect(server.changed).toEqual([]);
  // The second went to the records of before, which are gone.
  expect(refused).toMatch(/^b\.png: Other records.*c\.png: Other records.*d\.png: Other records/);
});
