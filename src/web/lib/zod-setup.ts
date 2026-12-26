import { config } from 'zod';

/**
 * Zod writes itself faster checks as code, which the policy of the page refuses (see `secured` on the
 * server). It settles that as each schema is made, so this comes before anything that makes one.
 */
config({ jitless: true });
