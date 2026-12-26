import { type ReactNode, useRef } from 'react';
import { PageShell } from '@/web/components/page-shell';
import { Button } from '@/web/components/ui/button';
import { useOnePress } from '@/web/lib/use-one-press';
import { useKeptFocus } from '../accounts/use-kept-focus';
import { askToInstall, type InstallState, useInstallState } from './install';

const texts: Record<InstallState, ReactNode> = {
  opened: 'You are using the installed app. There is nothing left to do here.',
  installed:
    'Open Fin is installed. Look for its icon on your home screen or among your apps. On a phone it can take a few seconds to appear.',
  ask: 'Your browser asks once more before it adds the app.',
  'by-hand':
    'An iPhone or iPad does not let a page do this for you. In Safari it takes three steps:',
  'not-yet':
    'Your browser has not offered to install Open Fin yet. It does so after about half a minute of use, unless the app is installed already. You can also look for “Install” in the menu of the browser.',
  'not-now':
    'Your browser does not offer to install Open Fin right now. It may do so again later. You can also look for “Install” in the menu of the browser.',
  insecure:
    'Open Fin can only be installed from an address that starts with https, and this one does not. The README says how to set one up.',
  unable:
    'This browser does not let a page install Open Fin. Look for “Install” or “Add to Home screen” in its menu. In Safari on a Mac, choose File, then Add to Dock. If there is nothing like that, open this page in Chrome.',
};

export function InstallPage() {
  const state = useInstallState();
  const heading = useRef<HTMLHeadingElement>(null);
  const { press } = useOnePress();
  // The button goes away once it is answered.
  const keepsFocus = useKeptFocus([state], () => heading.current);
  return (
    <PageShell
      title="Install"
      description="Open Fin can open like any other app: with an icon of its own, and without the bars of the browser."
    >
      <div className="max-w-xl space-y-6">
        <section
          aria-labelledby="install-here"
          className="space-y-3 rounded-xl border bg-card p-4 sm:p-5"
          {...keepsFocus}
        >
          <h2 id="install-here" ref={heading} tabIndex={-1} className="text-base outline-none">
            On this device
          </h2>
          <p role="status">{texts[state]}</p>
          {state === 'ask' && <Button onClick={() => press(askToInstall)}>Install Open Fin</Button>}
          {state === 'by-hand' && <StepsByHand />}
        </section>
        <p className="text-muted-foreground">
          This adds an icon and no copy of your records. The app still has to reach the machine that
          Open Fin runs on.
        </p>
      </div>
    </PageShell>
  );
}

/** In the words of the iPhone User Guide for iOS 27, "Turn a website into an app in Safari". */
function StepsByHand() {
  return (
    <>
      <ol className="list-decimal space-y-2 pl-5">
        <li>
          Tap the menu button beside the address, then <b>Share</b>. If Safari shows the Share
          button itself, a square with an arrow, tap that.
        </li>
        <li>
          Scroll down and tap <b>Add to Home Screen</b>. If it is not there, tap <b>Edit Actions</b>{' '}
          at the end of the list to add it.
        </li>
        <li>
          Leave <b>Open as Web App</b> on and tap <b>Add</b>.
        </li>
      </ol>
      <p className="text-muted-foreground">
        These are the words of iOS 27. An older version can differ a little.
      </p>
    </>
  );
}
