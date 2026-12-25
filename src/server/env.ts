import { isIPv6 } from 'node:net';

/** Settings read from the environment, shared by the server, the seed script and vite.config.ts. */
export interface Env {
  host: string;
  /** Host names the server answers to, besides this machine's own. */
  allowedHosts: string[];
  webPort: number;
  apiPort: number;
  databasePath: string;
  /** Connections go to invented banks, and nothing is ever sent to a real one. */
  demoBanks: boolean;
}

export function readEnv(source: NodeJS.ProcessEnv): Env {
  // Open Fin has no login yet, so it stays on this machine unless told otherwise.
  const host = source.OPENFIN_HOST || '127.0.0.1';
  return {
    host,
    allowedHosts: [host, ...readHosts(source, 'OPENFIN_ALLOWED_HOSTS')],
    webPort: readPort(source, 'PORT', 5173),
    // Development has its own port, so it never talks to an installed copy with real records.
    apiPort: readPort(source, 'API_PORT', source.NODE_ENV === 'production' ? 8787 : 8788),
    databasePath: source.OPENFIN_DB || './data/openfin.db',
    // Development has no way to turn this off, so that code being worked on never reaches a bank.
    demoBanks:
      source.NODE_ENV !== 'production' || !['', '0'].includes(source.OPENFIN_DEMO_BANKS ?? ''),
  };
}

/** Where a client on this machine reaches the API. */
export function apiUrl({ host, apiPort }: Env): string {
  const isWildcard = host === '0.0.0.0' || host === '::';
  return `http://${isWildcard ? '127.0.0.1' : urlHost(host)}:${apiPort}`;
}

/** A host name or address as it appears in a URL, where IPv6 addresses need brackets. */
export function urlHost(host: string): string {
  return isIPv6(host) ? `[${host}]` : host;
}

/** The host name in a `Host` header or setting, without its port. Undefined if it is not one. */
export function hostName(value: string): string | undefined {
  const url = `http://${urlHost(value)}`;
  return URL.canParse(url) ? new URL(url).hostname : undefined;
}

function readHosts(source: NodeJS.ProcessEnv, name: string): string[] {
  const entries = (source[name] ?? '').split(',').map((entry) => entry.trim());
  return entries.filter(Boolean).map((entry) => {
    // A URL parser would read "nas.local/fin" as "nas.local", and "*" as an ordinary name.
    const host = /[/*]/.test(entry) ? undefined : hostName(entry);
    if (!host) throw new Error(`${name} must list host names, got "${entry}"`);
    return host;
  });
}

function readPort(source: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = source[name];
  if (!raw) return fallback;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${name} must be a port number from 1 to 65535, got "${raw}"`);
  }
  return port;
}
