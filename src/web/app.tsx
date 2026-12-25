import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { useState } from 'react';
import { Messages } from '@/web/components/messages';
import { TooltipProvider } from '@/web/components/ui/tooltip';
import { createQueryClient } from '@/web/lib/api';
import type { AppRouter } from '@/web/router';

export function App({ router }: { router: AppRouter }) {
  const [queryClient] = useState(createQueryClient);
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delay={300}>
        <RouterProvider router={router} />
        <Messages />
      </TooltipProvider>
    </QueryClientProvider>
  );
}
