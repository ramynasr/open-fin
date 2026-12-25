import { configure } from '@testing-library/react';

// How long `findBy…` and `waitFor` wait. Whichever test opens a page first also loads its code, which
// can take many times the usual second on a busy machine. A test that passes takes no longer.
configure({ asyncUtilTimeout: 15_000 });
