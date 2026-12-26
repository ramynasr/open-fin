import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { useState } from 'react';
import { Messages } from '@/web/components/messages';
import { TooltipProvider } from '@/web/components/ui/tooltip';
import { LoginPage } from '@/web/features/access/login-page';
import { createQueryClient } from '@/web/lib/api';
import { useReplacements } from '@/web/lib/data-version';
import { PreferencesProvider } from '@/web/lib/preferences';
import { useSignedOut } from '@/web/lib/sign-in';
import type { AppRouter } from '@/web/router';

export function App({ router }: { router: AppRouter }) {
  const [queryClient] = useState(createQueryClient);
  const replacements = useReplacements(queryClient);
  const isSignedOut = useSignedOut(queryClient);
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delay={300}>
        {isSignedOut ? (
          <LoginPage />
        ) : (
          // After a restore the page stays, and only its records are loaded anew.
          <PreferencesProvider key={replacements} waits={replacements === 0}>
            <RouterProvider router={router} />
          </PreferencesProvider>
        )}
        {/* What a change says that ends after signing out is not for whoever sits there. */}
        {!isSignedOut && <Messages />}
      </TooltipProvider>
    </QueryClientProvider>
  );
}
