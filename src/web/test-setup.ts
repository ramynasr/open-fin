import { configure } from '@testing-library/react';
import { vi } from 'vitest';
import { initialPreferences } from '@/shared/data';

// How long `findBy…` and `waitFor` wait. Whichever test opens a page first also loads its code, which
// can take many times the usual second on a busy machine. A test that passes takes no longer.
configure({ asyncUtilTimeout: 15_000 });

// Every page asks for the preferences. A test with its own server need not know: it gets those of a
// new installation, and a test about preferences undoes this with `vi.unmock`.
vi.mock('@/web/lib/load-preferences', () => ({
  loadPreferences: async () => initialPreferences,
}));
