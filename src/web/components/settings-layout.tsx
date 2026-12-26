import { Link, useLocation } from '@tanstack/react-router';
import { type ReactNode, useEffect, useRef } from 'react';
import { settingsNav } from '@/web/lib/nav';

/** Settings pages share a second menu: a column on wide screens, a scrolling strip on narrow ones. */
export function SettingsLayout({ children }: { children: ReactNode }) {
  const menu = useRef<HTMLElement>(null);
  const { pathname } = useLocation();

  // biome-ignore lint/correctness/useExhaustiveDependencies: the current link changes with the path
  useEffect(() => {
    menu.current
      ?.querySelector('[aria-current="page"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [pathname]);

  return (
    <div className="lg:flex">
      <nav
        ref={menu}
        aria-label="Settings"
        className="no-scrollbar flex shrink-0 gap-1 overflow-x-auto border-b px-4 py-2 md:px-8 lg:w-48 lg:flex-col lg:gap-0.5 lg:border-b-0 lg:px-3 lg:py-7"
      >
        {settingsNav.map(({ to, label }) => (
          <Link
            key={to}
            to={to}
            className="flex h-10 shrink-0 items-center rounded-md px-3 text-muted-foreground outline-none hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-[status=active]:bg-accent data-[status=active]:font-semibold data-[status=active]:text-foreground lg:h-8"
          >
            {label}
          </Link>
        ))}
      </nav>
      <div id="settings-content" tabIndex={-1} className="min-w-0 flex-1 outline-none">
        {children}
      </div>
    </div>
  );
}
