import { preferencesSchema } from '@/shared/data';
import { api, send } from './api';

/** A module of its own, so that `test-setup.ts` can answer it for every test of a page. */
export const loadPreferences = async () =>
  preferencesSchema.parse(await send(api.data.preferences.$get()));
