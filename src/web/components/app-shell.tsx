import { Link } from '@tanstack/react-router';
import { cn } from 'cn';
import { LogOut, Menu, MonitorSmartphone, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { type ReactNode, useRef, useState } from 'react';
import { Button, buttonVariants } from '@/web/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from '@/web/components/ui/sheet';
import { useHasPassword, useSignOut } from '@/web/features/access/api';
import { useInstallState } from '@/web/features/install/install';
import { mainNav } from '@/web/lib/nav';
import { useFocusAfterSignIn } from '@/web/lib/sign-in';
import { readStored, writeStored } from '@/web/lib/storage';
import { useMediaQuery } from '@/web/lib/use-media-query';
import { PrivacyToggle, ThemeToggle, Toggle } from './display-toggles';
import { FinMark } from './fin-mark';
import { NoticeBell } from './notice-bell';
import { PageChange } from './page-change';

/** Below this width a full sidebar would leave tables no room for their figures. */
const TABLET = '(width < 64rem)';
/** Each width keeps its own choice. A tablet starts with the icons alone. */
const COLLAPSED_KEYS = {
  wide: 'openfin.sidebar-collapsed',
  tablet: 'openfin.sidebar-collapsed-tablet',
};

/** The frame around every page: a sidebar on wide screens and tablets, a top bar and drawer on phones. */
export function AppShell({ children }: { children: ReactNode }) {
  useFocusAfterSignIn();
  return (
    <div className="flex min-h-dvh flex-col md:flex-row print:block">
      {/* biome-ignore lint/a11y/useValidAnchor: it leads to a place on the page, as a link does */}
      <a
        href="#content"
        // Following the link would add a page to the history, for Back to go to.
        onClick={(event) => {
          event.preventDefault();
          document.getElementById('content')?.focus();
        }}
        className="sr-only z-50 rounded-md bg-primary px-3 py-2 text-primary-foreground focus:not-sr-only focus:fixed focus:top-[calc(0.75rem+var(--safe-top))] focus:left-[calc(0.75rem+var(--safe-left))]"
      >
        Skip to content
      </a>
      <Sidebar />
      <TopBar />
      <main
        id="content"
        tabIndex={-1}
        className="min-w-0 flex-1 pr-(--safe-right) pb-(--safe-bottom) outline-none max-md:pl-(--safe-left) md:not-print:pt-(--safe-top)"
      >
        {children}
      </main>
      <PageChange />
    </div>
  );
}

function Sidebar() {
  const hasPassword = useHasPassword();
  const { signOut, isPending } = useSignOut();
  const [choices, setChoices] = useState(() => ({
    wide: readStored(COLLAPSED_KEYS.wide) === 'true',
    tablet: readStored(COLLAPSED_KEYS.tablet) !== 'false',
  }));
  const width = useMediaQuery(TABLET) ? 'tablet' : 'wide';
  const collapsed = choices[width];
  const label = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
  const Icon = collapsed ? PanelLeftOpen : PanelLeftClose;

  function toggle() {
    writeStored(COLLAPSED_KEYS[width], String(!collapsed));
    setChoices({ ...choices, [width]: !collapsed });
  }

  return (
    <div
      className={cn(
        'sticky top-0 hidden h-dvh shrink-0 flex-col bg-sidebar pt-[calc(1rem+var(--safe-top))] pr-3 pb-[calc(1rem+var(--safe-bottom))] pl-[calc(0.75rem+var(--safe-left))] transition-[width] duration-200 md:flex print:hidden',
        collapsed ? 'w-[calc(4rem+var(--safe-left))]' : 'w-[calc(14rem+var(--safe-left))]',
      )}
    >
      <Brand collapsed={collapsed} />
      <MainNav collapsed={collapsed} />
      <div className={cn('flex gap-1 pt-3', collapsed ? 'flex-col' : 'justify-between')}>
        <div className={cn('flex gap-1', collapsed && 'flex-col')}>
          <NoticeBell />
          <ThemeToggle />
          <PrivacyToggle />
          {hasPassword && (
            <Toggle icon={LogOut} label="Sign out" disabled={isPending} onPress={signOut} />
          )}
        </div>
        <Button variant="ghost" size="icon-lg" aria-label={label} title={label} onClick={toggle}>
          <Icon />
        </Button>
      </div>
    </div>
  );
}

function TopBar() {
  const hasPassword = useHasPassword();
  const { signOut, isPending } = useSignOut();
  const [open, setOpen] = useState(false);
  const isPageChosen = useRef(false);
  const handleOpenChange = (next: boolean) => {
    isPageChosen.current = false;
    setOpen(next);
  };
  const leaveForPage = () => {
    isPageChosen.current = true;
    setOpen(false);
  };
  const isOpenedAsApp = useInstallState() === 'opened';
  const menuItem =
    'mt-0.5 h-11 shrink-0 justify-start gap-3 px-2.5 font-normal text-muted-foreground';
  return (
    <header className="sticky top-0 z-30 flex h-[calc(3.5rem+var(--safe-top))] items-center gap-2 border-b bg-sidebar pt-(--safe-top) pr-[max(0.5rem,var(--safe-right))] pl-[max(0.5rem,var(--safe-left))] md:hidden print:hidden">
      <Sheet open={open} onOpenChange={handleOpenChange}>
        <SheetTrigger
          render={<Button variant="ghost" className="size-11" aria-label="Open menu" />}
        >
          <Menu className="size-5" />
        </SheetTrigger>
        <SheetContent
          side="left"
          className="gap-0 bg-sidebar pt-[calc(1rem+var(--safe-top))] pr-3 pb-[calc(1rem+var(--safe-bottom))] pl-[calc(0.75rem+var(--safe-left))]"
          // Back to the button, unless it was left for a page.
          finalFocus={() => {
            if (!isPageChosen.current) return true;
            // Not as the answer: that would be the first control in it.
            document.getElementById('content')?.focus();
            return false;
          }}
        >
          <SheetTitle className="sr-only">Menu</SheetTitle>
          <SheetDescription className="sr-only">Sections of Open Fin</SheetDescription>
          <Brand />
          <MainNav onNavigate={leaveForPage} />
          {!isOpenedAsApp && (
            <Link
              to="/settings/install"
              onClick={leaveForPage}
              className={cn(buttonVariants({ variant: 'ghost' }), menuItem)}
            >
              <MonitorSmartphone aria-hidden className="size-4.5" strokeWidth={1.75} />
              Install Open Fin
            </Link>
          )}
          {hasPassword && (
            <Button variant="ghost" className={menuItem} disabled={isPending} onClick={signOut}>
              <LogOut className="size-4.5" strokeWidth={1.75} />
              Sign out
            </Button>
          )}
        </SheetContent>
      </Sheet>
      <Brand />
      <div className="ml-auto flex">
        <NoticeBell />
        <PrivacyToggle />
        <ThemeToggle />
      </div>
    </header>
  );
}

function Brand({ collapsed = false }: { collapsed?: boolean }) {
  return (
    <div className="flex h-9 items-center gap-2.5 px-2.5 md:mb-4">
      <FinMark className="h-5 shrink-0 text-signal" />
      <span className={cn('text-base font-bold font-stretch-[116%]', collapsed && 'sr-only')}>
        Open Fin
      </span>
    </div>
  );
}

function MainNav({
  collapsed = false,
  onNavigate,
}: {
  collapsed?: boolean;
  onNavigate?: () => void;
}) {
  return (
    <nav
      aria-label="Main"
      className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto max-md:mt-3"
    >
      {mainNav.map(({ to, label, icon: Icon }) => (
        <Link
          key={to}
          to={to}
          onClick={onNavigate}
          title={collapsed ? label : undefined}
          activeOptions={{ exact: to === '/' }}
          className="group relative flex h-9 shrink-0 items-center gap-3 rounded-md px-2.5 text-muted-foreground outline-none hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-[status=active]:bg-card data-[status=active]:font-semibold data-[status=active]:text-foreground max-md:h-11 md:pointer-coarse:h-10 last:mt-auto"
        >
          <Icon aria-hidden className="size-4.5 shrink-0" strokeWidth={1.75} />
          <span className={cn(collapsed && 'sr-only')}>{label}</span>
          {/* The current section carries the fin, breaking the row's bottom edge. */}
          <FinMark
            className={cn(
              'absolute bottom-0 hidden text-signal group-data-[status=active]:block',
              collapsed ? 'right-0.5 h-2' : 'right-2.5 h-3.5',
            )}
          />
        </Link>
      ))}
    </nav>
  );
}
