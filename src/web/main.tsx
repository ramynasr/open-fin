import '@/web/lib/zod-setup';
// Early, as the browser may offer to install the app before any page is there.
import '@/web/features/install/install';
import '@/web/styles/app.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from '@/web/app';
import { createAppRouter } from '@/web/router';

const container = document.getElementById('root');
if (!container) throw new Error('index.html has no #root element');

createRoot(container).render(
  <StrictMode>
    <App router={createAppRouter()} />
  </StrictMode>,
);
