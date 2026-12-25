import { hc } from 'hono/client';
import type { AppType } from '@/server/app';

/** Typed client for every endpoint, for example `api.health.$get()`. */
export const { api } = hc<AppType>('/');
