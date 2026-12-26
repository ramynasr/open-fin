import { useRouter } from '@tanstack/react-router';
import { useEffect, useState } from 'react';

const isIn = (section: string, { pathname }: { pathname: string }) =>
  pathname.startsWith(`${section}/`);

const nameOfPage = () => document.title.replace(/ – Open Fin$/, '');

/**
 * What a browser does when it loads another page, which it leaves to an app that changes its page
 * itself: the keyboard starts at the new page, and a screen reader says which one it is. Another
 * filter, period or dialog is the same page, with the focus where it was.
 */
export function PageChange() {
  const router = useRouter();
  const [announced, setAnnounced] = useState('');

  useEffect(() => {
    let focusBefore: Element | null = null;
    // A page of one record has the name of the record as its title once that has loaded.
    const title = new MutationObserver(() => setAnnounced(nameOfPage()));
    const stop = [
      router.subscribe('onBeforeNavigate', ({ pathChanged }) => {
        title.disconnect();
        focusBefore = document.activeElement;
        if (pathChanged) setAnnounced('');
      }),
      router.subscribe('onRendered', ({ fromLocation, toLocation, pathChanged }) => {
        // The browser has announced the page it loaded.
        if (!fromLocation || !pathChanged) return;
        setAnnounced(nameOfPage());
        title.observe(document.head, { childList: true, characterData: true, subtree: true });
        const { activeElement } = document;
        // Or the new page has put it where it belongs, in a field or a dialog.
        if (activeElement !== document.body && activeElement !== focusBefore) return;
        // From one settings page to the next, the menu they share is not new.
        const isInside = isIn('/settings', fromLocation) && isIn('/settings', toLocation);
        const page = document.getElementById(isInside ? 'settings-content' : 'content');
        page?.focus({ preventScroll: true });
      }),
    ];
    return () => {
      title.disconnect();
      for (const unsubscribe of stop) unsubscribe();
    };
  }, [router]);

  return (
    <div aria-live="polite" className="sr-only">
      {announced}
    </div>
  );
}
