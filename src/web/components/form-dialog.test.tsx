import { QueryClient, QueryClientProvider, useMutation } from '@tanstack/react-query';
import {
  createRootRoute,
  createRouter,
  RouterContextProvider,
  type RouterHistory,
} from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { type ReactNode, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithReference, testId } from '@/web/lib/testing';
import { AccountPicker } from './account-picker';
import { ConfirmDialog } from './confirm-dialog';
import { EditButton } from './edit-button';
import { FormDialog, type FormDialogProps } from './form-dialog';
import { PayeeInput } from './payee-input';
import { SegmentedControl } from './segmented-control';
import { TagPicker } from './tag-picker';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';

afterEach(cleanup);

const withQueries = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
);
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const isLocked = (field: HTMLElement) => !!field.closest('fieldset')?.disabled;
const submit = () =>
  fireEvent.submit(screen.getByRole('textbox').closest('form') as HTMLFormElement);

type NavigationBlocker = Parameters<RouterHistory['block']>[0];
type BlockerFnArgs = Parameters<NavigationBlocker['blockerFn']>[0];

/** A router whose history only holds what blocks it. The page that is shown is the one at `here`. */
function fakeHistory() {
  const blockers = new Set<NavigationBlocker>();
  const history = {
    block: (blocker: NavigationBlocker) => {
      blockers.add(blocker);
      return () => blockers.delete(blocker);
    },
  };
  const router = createRouter({ routeTree: createRootRoute() });
  Object.assign(router, { history });
  const here = 5;
  const at = (index: number) => ({ state: { __TSR_index: index } });
  return {
    blockers,
    inRouter: (children: ReactNode) => (
      <RouterContextProvider router={router}>{children}</RouterContextProvider>
    ),
    /** What the one that blocks says to going `by` this many pages. */
    ask(action: BlockerFnArgs['action'], by = -1) {
      const [blocker] = blockers;
      const args = { action, currentLocation: at(here), nextLocation: at(here + by) };
      return blocker?.blockerFn(args as BlockerFnArgs);
    },
  };
}

type SavedFormProps = Pick<FormDialogProps, 'variant'> & { save: () => Promise<void> };
function SavedForm({ variant, save }: SavedFormProps) {
  const { mutate, isPending, error } = useMutation({ mutationFn: save });
  return (
    <FormDialog
      open
      title="Edit"
      {...{ variant, pending: isPending, errors: error ? [error.message] : [] }}
      onOpenChange={() => {}}
      onSubmit={() => mutate()}
    >
      <input aria-label="Name" />
    </FormDialog>
  );
}

interface QuestionProps {
  remove: () => Promise<void>;
  onOpenChange: (open: boolean) => void;
}
function Question({ remove, onOpenChange }: QuestionProps) {
  const { mutate, isPending } = useMutation({ mutationFn: remove });
  return (
    <ConfirmDialog
      open
      pending={isPending}
      title="Merge tags"
      confirmLabel="Merge"
      onConfirm={() => mutate()}
      onOpenChange={onOpenChange}
    />
  );
}

describe.each(['dialog', 'sheet'] as const)('FormDialog as a %s', (variant) => {
  function open(props: Partial<FormDialogProps> = {}) {
    const onOpenChange = vi.fn();
    const onSubmit = vi.fn();
    render(
      <FormDialog
        open
        variant={variant}
        title="Edit tag"
        onOpenChange={onOpenChange}
        onSubmit={onSubmit}
        {...props}
      >
        <input aria-label="Name" />
      </FormDialog>,
    );
    return { onOpenChange, onSubmit };
  }

  it('opens with the focus in its first field, or where it is told to', async () => {
    const focused = () => document.activeElement;
    open();
    await waitFor(() => expect(focused()).toBe(screen.getByLabelText('Name')));
    cleanup();
    open({ initialFocus: () => null });
    await waitFor(() => expect(focused()).toBe(screen.getByLabelText('Name')));
    cleanup();
    open({ initialFocus: () => screen.getByRole('button', { name: 'Save' }) });
    await waitFor(() => expect(focused()).toBe(screen.getByRole('button', { name: 'Save' })));
  });

  it('closes at once when nothing was changed', () => {
    const { onOpenChange } = open();
    press('Cancel');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('warns with the colour of its button when it removes something', () => {
    open({ submitLabel: 'Delete tag', destructive: true });
    const button = (name: string) => screen.getByRole('button', { name }).className;
    expect(button('Delete tag')).toContain('text-destructive');
    expect(button('Cancel')).not.toContain('text-destructive');
  });

  it('stays open for the second click of a double click that opened it, and closes on another', () => {
    const { onOpenChange } = open();
    const pressOutside = (detail: number) => {
      const backdrop = document.querySelector('[data-slot$="overlay"]') as HTMLElement;
      fireEvent.pointerDown(backdrop, { button: 0 });
      fireEvent.click(backdrop, { detail });
    };
    pressOutside(2);
    expect(onOpenChange).not.toHaveBeenCalled();
    pressOutside(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('ignores the second click of a double click that landed inside it, and no later ones', () => {
    const { onOpenChange } = open();
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    const clickWith = (detail: number) => {
      const wasTaken = !fireEvent.mouseDown(cancel, { detail });
      return [wasTaken, !fireEvent.click(cancel, { detail })];
    };
    expect(clickWith(2)).toEqual([true, true]);
    expect(onOpenChange).not.toHaveBeenCalled();
    // Pressing something quickly again and again starts in the dialog, so it counts each time.
    clickWith(1);
    clickWith(2);
    expect(onOpenChange).toHaveBeenCalledTimes(2);
  });

  it('asks before it drops unsaved changes', async () => {
    const { onOpenChange } = open({ dirty: true });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    expect(await screen.findByRole('alertdialog', { name: 'Discard your changes?' })).toBeTruthy();
    press('Keep editing');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(onOpenChange).not.toHaveBeenCalled();

    press('Cancel');
    await screen.findByRole('alertdialog');
    press('Discard changes');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('asks before Back in the browser drops unsaved changes, and only then', async () => {
    const { blockers, inRouter, ask } = fakeHistory();
    const onOpenChange = vi.fn();
    const dialog = (props: Partial<FormDialogProps>) =>
      inRouter(
        <FormDialog open title="Edit" {...{ variant, onOpenChange }} onSubmit={vi.fn()} {...props}>
          <input aria-label="Name" />
        </FormDialog>,
      );
    const { rerender } = render(dialog({}));
    expect(blockers.size).toBe(0);
    rerender(dialog({ dirty: true }));
    // The app itself goes on, for example to the page of what was saved.
    expect(ask('PUSH', 1)).toBe(false);
    let answer: unknown;
    await act(async () => {
      answer = ask('BACK');
    });
    await screen.findByRole('alertdialog', { name: 'Discard your changes?' });
    press('Keep editing');
    expect(await answer).toBe(true);
    expect(onOpenChange).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

    await act(async () => {
      answer = ask('BACK');
    });
    press('Discard changes');
    expect(await answer).toBe(false);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    // What is on its way to the server is not lost.
    rerender(dialog({ dirty: true, pending: true }));
    expect(blockers.size).toBe(0);
  });

  it('forgets what the server refused once something is changed, until it refuses that too', () => {
    const errors = ['Not on that day'];
    const dialog = (props: Partial<FormDialogProps>) => (
      <FormDialog
        open
        title="Edit"
        {...{ variant }}
        onOpenChange={vi.fn()}
        onSubmit={vi.fn()}
        {...props}
      >
        <input aria-label="Name" />
      </FormDialog>
    );
    const type = (value: string) =>
      fireEvent.change(screen.getByLabelText('Name'), { target: { value } });
    // The form may say this by itself about how it is now, and nothing was sent.
    const { rerender } = render(dialog({ errors }));
    type('a');
    expect(screen.getByRole('alert')).toBeTruthy();
    rerender(dialog({ pending: true }));
    rerender(dialog({ errors }));
    expect(screen.getByRole('alert').textContent).toBe('Not on that day');
    type('b');
    expect(screen.queryByRole('alert')).toBeNull();
    rerender(dialog({ pending: true }));
    rerender(dialog({ errors }));
    expect(screen.getByRole('alert')).toBeTruthy();
  });

  it('takes one press at a time, from the press until what it does is done', async () => {
    let finish = () => {};
    const work = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const { onOpenChange } = open({ onSubmit: work });
    submit();
    submit();
    await act(async () => {});
    submit();
    press('Cancel');
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    expect(work).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalled();
    // For example with something missing in the form, so that nothing is sent.
    finish();
    await waitFor(() => {
      submit();
      expect(work).toHaveBeenCalledTimes(2);
    });
  });

  it('sends a record once for two presses in one moment, and again after a refusal', async () => {
    const save = vi.fn(async () => {
      throw new Error('Not like that');
    });
    render(<SavedForm variant={variant} save={save} />, { wrapper: withQueries });
    submit();
    submit();
    await screen.findByText('Not like that');
    expect(save).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      submit();
      expect(save).toHaveBeenCalledTimes(2);
    });
  });

  it('can be neither closed nor sent twice while saving', () => {
    const { onOpenChange, onSubmit } = open({ pending: true });
    submit();
    press('Cancel');
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('takes the question back when saving starts, because nothing can be dropped by then', async () => {
    const onOpenChange = vi.fn();
    const dialog = (pending: boolean) => (
      <FormDialog
        open
        dirty
        title="Edit"
        {...{ variant, pending, onOpenChange }}
        onSubmit={vi.fn()}
      >
        <input aria-label="Name" />
      </FormDialog>
    );
    const { rerender } = render(dialog(false));
    press('Cancel');
    const discard = await screen.findByRole('button', { name: 'Discard changes' });
    rerender(dialog(true));
    // It can still be pressed while it fades out.
    fireEvent.click(discard);
    expect(onOpenChange).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    // Not again by itself when saving fails.
    rerender(dialog(false));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('locks its fields while it saves, and gives the focus back once that is done', async () => {
    const dialog = (props: Partial<FormDialogProps>) => (
      <FormDialog
        open
        title="Edit"
        {...{ variant }}
        onOpenChange={vi.fn()}
        onSubmit={vi.fn()}
        {...props}
      >
        <input aria-label="Name" />
      </FormDialog>
    );
    const { rerender } = render(dialog({}));
    const name = screen.getByLabelText('Name');
    await waitFor(() => expect(document.activeElement).toBe(name));
    rerender(dialog({ pending: true }));
    expect(isLocked(name)).toBe(true);
    // The switches and checkboxes of the app are no controls of the browser.
    expect(name.closest('fieldset')?.inert).toBe(true);
    // A locked field loses the focus, which would then be outside of the dialog.
    expect(document.activeElement).not.toBe(name);
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
    rerender(dialog({ errors: ['Not like that'] }));
    expect(isLocked(name)).toBe(false);
    expect(name.closest('fieldset')?.inert).toBe(false);
    expect(document.activeElement).toBe(name);

    // Whoever went to a button meanwhile stays there.
    rerender(dialog({ pending: true }));
    const button = screen.getByRole('button', { name: 'Saving…' });
    button.focus();
    rerender(dialog({}));
    expect(document.activeElement).toBe(button);
  });

  it('is held while it checks something before it saves, but its fields stay in use', () => {
    const { onOpenChange, onSubmit } = open({ checking: true });
    expect(isLocked(screen.getByLabelText('Name'))).toBe(false);
    submit();
    press('Cancel');
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('leaves the focus on the button while saving, for when that fails', () => {
    const { onSubmit } = open({ pending: true });
    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Saving…' });
    // A button with this gives up the focus, and nothing gives it back.
    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(button);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('can be closed but not sent while there is nothing to send yet', () => {
    const { onOpenChange, onSubmit } = open({ submitDisabled: true });
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true);
    submit();
    expect(onSubmit).not.toHaveBeenCalled();
    press('Cancel');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('lists what has to be put right', () => {
    open({ errors: ['Enter a name.', 'Choose a colour.'] });
    expect(screen.getByRole('alert').textContent).toContain('Enter a name.Choose a colour.');
  });
});

describe('while Back waits for an answer', () => {
  async function goBack() {
    const { blockers, inRouter, ask } = fakeHistory();
    const dialog = (props: Partial<FormDialogProps> = {}) =>
      inRouter(
        <FormDialog open dirty title="Edit" onOpenChange={vi.fn()} onSubmit={vi.fn()} {...props}>
          <input aria-label="Name" />
        </FormDialog>,
      );
    const { rerender, unmount } = render(dialog());
    const answered = vi.fn();
    const back = async () => {
      await act(async () => {
        void Promise.resolve(ask('BACK')).then(answered);
      });
      await screen.findByRole('alertdialog');
    };
    await back();
    expect(answered).not.toHaveBeenCalled();
    return { blockers, ask, back, answered, unmount, change: (p: object) => rerender(dialog(p)) };
  }
  const isGone = () => waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

  it('takes the question back when Forward has undone it, and asks again after that', async () => {
    const { ask, back, answered } = await goBack();
    let answer: unknown;
    await act(async () => {
      answer = ask('GO', 0);
    });
    // To hold this one would load the page again, and so would an answer to the first.
    expect(answer).toBe(false);
    expect(answered).not.toHaveBeenCalled();
    await isGone();
    await back();
    press('Keep editing');
    await waitFor(() => expect(answered.mock.calls).toEqual([[true]]));
  });

  it.each([
    ['the form closes', { open: false }],
    ['there is nothing left to lose', { dirty: false }],
  ])('stays on the page once %s', async (_, props) => {
    const { blockers, answered, change } = await goBack();
    await act(async () => change(props));
    expect(answered.mock.calls).toEqual([[true]]);
    expect(blockers.size).toBe(0);
    await isGone();
  });

  it('stays on the page, and holds it no longer, once the form is gone', async () => {
    const { blockers, answered, unmount } = await goBack();
    await act(async () => unmount());
    expect(answered.mock.calls).toEqual([[true]]);
    expect(blockers.size).toBe(0);
  });
});

describe('forgets what the server refused after a change', () => {
  const choices = [
    { value: 'a', label: 'First' },
    { value: 'b', label: 'Second' },
  ];
  /** A form with one control, right after the server refused what was in it. */
  async function refused(control: ReactNode) {
    const dialog = (pending: boolean) => (
      <FormDialog
        open
        title="Edit"
        pending={pending}
        errors={pending ? [] : ['Not on that day']}
        onOpenChange={vi.fn()}
        onSubmit={vi.fn()}
      >
        {control}
      </FormDialog>
    );
    const { rerender } = renderWithReference(dialog(true));
    rerender(dialog(false));
    expect(screen.getByRole('alert').textContent).toBe('Not on that day');
  }
  const isForgotten = () => waitFor(() => expect(screen.queryByRole('alert')).toBeNull());

  it('through a picker', async () => {
    await refused(<AccountPicker label="Account" value={null} onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('combobox'));
    fireEvent.click(await screen.findByRole('option', { name: 'Everyday' }));
    await isForgotten();
  });

  it('through a list', async () => {
    await refused(
      <Select items={choices} value="a" onValueChange={vi.fn()}>
        <SelectTrigger aria-label="Kind">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {choices.map(({ value, label }) => (
            <SelectItem key={value} value={value}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>,
    );
    fireEvent.click(screen.getByRole('combobox'));
    const option = await screen.findByRole('option', { name: 'Second' });
    fireEvent.pointerDown(option);
    fireEvent.click(option);
    await isForgotten();
  });

  it('through a few choices side by side', async () => {
    await refused(<SegmentedControl label="Kind" options={choices} value="a" onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Second' }));
    await isForgotten();
  });

  it('through a tag that is taken off', async () => {
    await refused(<TagPicker label="Tags" value={[testId(30)]} onChange={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /^Remove / }));
    await isForgotten();
  });

  it('through the name of a payee from the list', async () => {
    await refused(<PayeeInput aria-label="Payee" value="" onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('combobox'));
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowDown' });
    fireEvent.click((await screen.findAllByRole('option'))[0] as HTMLElement);
    await isForgotten();
  });

  it('through a button that changes a value', async () => {
    const onClick = vi.fn();
    await refused(<EditButton onClick={onClick}>No colour</EditButton>);
    press('No colour');
    expect(onClick).toHaveBeenCalledOnce();
    await isForgotten();
  });
});

/** Holds a dialog open until its action runs, like a page does. */
function Closing({ children }: { children: (open: boolean, close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(true);
  return children(open, () => setOpen(false));
}

it('sends the form once when the button is pressed again while the dialog closes', () => {
  const onSubmit = vi.fn();
  render(
    <Closing>
      {(open, close) => (
        <FormDialog
          open={open}
          title="Edit tag"
          onOpenChange={vi.fn()}
          onSubmit={() => {
            onSubmit();
            close();
          }}
        >
          <input aria-label="Name" />
        </FormDialog>
      )}
    </Closing>,
  );
  const form = screen.getByRole('textbox').closest('form') as HTMLFormElement;
  fireEvent.submit(form);
  fireEvent.submit(form);
  expect(onSubmit).toHaveBeenCalledOnce();
});

it('confirms once when the button is pressed again while the dialog closes', () => {
  const onConfirm = vi.fn();
  render(
    <Closing>
      {(open, close) => (
        <ConfirmDialog
          open={open}
          title="Merge tags"
          confirmLabel="Merge"
          onOpenChange={vi.fn()}
          onConfirm={() => {
            onConfirm();
            close();
          }}
        />
      )}
    </Closing>,
  );
  const form = screen.getByRole('alertdialog').querySelector('form') as HTMLFormElement;
  fireEvent.submit(form);
  fireEvent.submit(form);
  expect(onConfirm).toHaveBeenCalledOnce();
});

it('confirms once for two presses in one moment, and is not closed by Escape in that moment', async () => {
  const [remove, onOpenChange] = [vi.fn(async () => {}), vi.fn()];
  render(<Question {...{ remove, onOpenChange }} />, { wrapper: withQueries });
  const dialog = screen.getByRole('alertdialog');
  const form = dialog.querySelector('form') as HTMLFormElement;
  fireEvent.submit(form);
  fireEvent.submit(form);
  fireEvent.keyDown(dialog, { key: 'Escape' });
  await act(async () => {});
  expect(remove).toHaveBeenCalledTimes(1);
  expect(onOpenChange).not.toHaveBeenCalled();
});

it('neither confirms nor closes a confirmation that is under way', () => {
  const [onConfirm, onOpenChange] = [vi.fn(), vi.fn()];
  render(
    <ConfirmDialog
      open
      pending
      title="Merge tags"
      confirmLabel="Merge"
      {...{ onConfirm, onOpenChange }}
    />,
  );
  const dialog = screen.getByRole('alertdialog');
  fireEvent.submit(dialog.querySelector('form') as HTMLFormElement);
  press('Cancel');
  fireEvent.keyDown(dialog, { key: 'Escape' });
  expect(onConfirm).not.toHaveBeenCalled();
  expect(onOpenChange).not.toHaveBeenCalled();
});

it('keeps a form opened from another form from submitting both', () => {
  const outer = vi.fn();
  const inner = vi.fn();
  render(
    <form onSubmit={outer}>
      <FormDialog open title="New category" onOpenChange={vi.fn()} onSubmit={inner}>
        <input aria-label="Name" />
      </FormDialog>
    </form>,
  );
  submit();
  expect(inner).toHaveBeenCalledOnce();
  expect(outer).not.toHaveBeenCalled();
});

function GoneOpener({ kind }: { kind: 'form' | 'question' }) {
  const [open, setOpen] = useState<boolean>();
  const props = {
    open: open ?? false,
    onOpenChange: setOpen,
    title: 'Edit tag',
    finalFocus: () => screen.getByRole('main', { hidden: true }),
  };
  return (
    <main tabIndex={-1}>
      {open === undefined && (
        <button type="button" onClick={() => setOpen(true)}>
          Go
        </button>
      )}
      {kind === 'form' ? (
        <FormDialog {...props} onSubmit={() => {}}>
          <input aria-label="Name" />
        </FormDialog>
      ) : (
        <ConfirmDialog {...props} confirmLabel="Yes" onConfirm={() => {}} />
      )}
    </main>
  );
}

it.each(['form', 'question'] as const)(
  'gives the focus of a %s to what the caller names',
  async (kind) => {
    render(<GoneOpener kind={kind} />);
    screen.getByRole('button', { name: 'Go' }).focus();
    press('Go');
    press('Cancel');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('main')));
  },
);

it('leaves the focus in the question that it asks while that is carried out', async () => {
  const dialog = (pending: boolean) => (
    <FormDialog open title="Edit tag" {...{ pending }} onOpenChange={vi.fn()} onSubmit={vi.fn()}>
      <input aria-label="Name" />
      <ConfirmDialog
        open
        title="Merge tags"
        confirmLabel="Merge"
        onOpenChange={vi.fn()}
        onConfirm={vi.fn()}
      >
        <a href="/">More</a>
      </ConfirmDialog>
    </FormDialog>
  );
  const { rerender } = render(dialog(false));
  const more = await screen.findByRole('link', { name: 'More' });
  more.focus();
  rerender(dialog(true));
  expect(isLocked(screen.getByLabelText('Name'))).toBe(true);
  expect(document.activeElement).toBe(more);
  rerender(dialog(false));
  expect(document.activeElement).toBe(more);
});

it('dims the form behind the question that it asks', () => {
  const dimmed = () => document.querySelectorAll('[data-slot="dialog-overlay"]').length;
  render(
    <FormDialog open dirty title="Edit tag" onOpenChange={vi.fn()} onSubmit={vi.fn()}>
      <input aria-label="Name" />
    </FormDialog>,
  );
  expect(dimmed()).toBe(1);
  press('Cancel');
  expect(dimmed()).toBe(2);
});

it('locks a typed confirmation until the exact name is entered', () => {
  const onConfirm = vi.fn();
  render(
    <ConfirmDialog
      open
      onOpenChange={vi.fn()}
      title="Delete account"
      confirmLabel="Delete"
      typeToConfirm="Everyday"
      onConfirm={onConfirm}
    />,
  );
  const field = screen.getByRole('textbox', { name: /Everyday/ });
  const confirm = screen.getByRole<HTMLButtonElement>('button', { name: 'Delete' });
  fireEvent.change(field, { target: { value: 'everyday' } });
  expect(confirm.disabled).toBe(true);
  submit();
  expect(onConfirm).not.toHaveBeenCalled();

  fireEvent.change(field, { target: { value: ' Everyday ' } });
  expect(confirm.disabled).toBe(false);
  submit();
  expect(onConfirm).toHaveBeenCalledOnce();
});

it('takes a name from before with two spaces as the page shows it', () => {
  render(
    <ConfirmDialog
      open
      onOpenChange={vi.fn()}
      title="Delete account"
      confirmLabel="Delete"
      typeToConfirm="Every  day"
      onConfirm={vi.fn()}
    />,
  );
  const confirm = screen.getByRole<HTMLButtonElement>('button', { name: 'Delete' });
  for (const [typed, isLocked] of [
    ['Everyday', true],
    ['every day', true],
    ['Every day', false],
    ['Every  day', false],
  ] as const) {
    fireEvent.change(screen.getByRole('textbox'), { target: { value: typed } });
    expect(confirm.disabled, typed).toBe(isLocked);
  }
});

it('takes a word in capitals too, as a phone may write it, and asks for none', () => {
  render(
    <ConfirmDialog
      open
      onOpenChange={vi.fn()}
      title="Replace all"
      confirmLabel="Replace"
      typeToConfirm="replace"
      anyCase
      onConfirm={vi.fn()}
    />,
  );
  const field = screen.getByRole('textbox', { name: /replace/ });
  expect(field.getAttribute('autocapitalize')).toBe('none');
  expect(field.getAttribute('spellcheck')).toBe('false');
  const confirm = screen.getByRole<HTMLButtonElement>('button', { name: 'Replace' });
  for (const [typed, isLocked] of [
    ['Replac', true],
    ['Replace', false],
    ['REPLACE ', false],
  ] as const) {
    fireEvent.change(field, { target: { value: typed } });
    expect(confirm.disabled).toBe(isLocked);
  }
});

it('has room for a choice below the question, outside its description', () => {
  render(
    <ConfirmDialog
      open
      onOpenChange={vi.fn()}
      title="Undo import"
      description="Seven will go."
      confirmLabel="Undo"
      onConfirm={vi.fn()}
    >
      <fieldset>
        <legend>Changed ones</legend>
      </fieldset>
    </ConfirmDialog>,
  );
  const choice = screen.getByRole('group', { name: 'Changed ones' });
  expect(choice.closest('p')).toBeNull();
  expect(screen.getByText('Seven will go.').contains(choice)).toBe(false);
});
