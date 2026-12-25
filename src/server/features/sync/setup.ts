import type { SyncProviderId } from '../../../shared/sync.ts';
import { mock } from './mock.ts';
import { type HttpClient, ProviderError, type SyncProvider } from './provider.ts';
import { simplefin } from './simplefin.ts';

const providers: Record<SyncProviderId, SyncProvider> = { simplefin, mock };

interface Setup {
  /** How to reach real providers. Null when this copy may not: then only demo banks work. */
  http: HttpClient | null;
}

// The server sets the client in production only, so tests and development cannot reach a bank.
let setup: Setup = { http: null };

export function configureSync(next: Setup) {
  setup = next;
}

export const offeredProviders = (): SyncProviderId[] => (setup.http ? ['simplefin'] : ['mock']);

export const providerOf = ({ provider }: { provider: string }): SyncProvider =>
  providers[provider as SyncProviderId];

/** Whether connections to this provider work in this copy of the app. */
export const isUsable = (provider: SyncProvider) => provider.id === 'mock' || setup.http !== null;

export const sendRequest: HttpClient = (request) => {
  if (!setup.http) throw new ProviderError('demo_only');
  return setup.http(request);
};
