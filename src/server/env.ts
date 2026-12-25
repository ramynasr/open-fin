/** Settings read from the environment, shared by the server, the seed script and vite.config.ts. */
export interface Env {
  host: string;
  /** Host names the server answers to, besides this machine's own. */
  allowedHosts: string[];
  webPort: number;
  apiPort: number;
  databasePath: string;
}

export function readEnv(source: NodeJS.ProcessEnv): Env {
  // Open Fin has no login yet, so it stays on this machine unless told otherwise.
  const host = source.OPENFIN_HOST || '127.0.0.1';
  const extraHosts = (source.OPENFIN_ALLOWED_HOSTS ?? '').split(',').map((name) => name.trim());
  return {
    host,
    allowedHosts: [host, ...extraHosts.filter(Boolean)],
    webPort: readPort(source, 'PORT', 5173),
    // Development has its own port, so it never talks to an installed copy with real records.
    apiPort: readPort(source, 'API_PORT', source.NODE_ENV === 'production' ? 8787 : 8788),
    databasePath: source.OPENFIN_DB || './data/openfin.db',
  };
}

/** Where a client on this machine reaches the API. */
export function apiUrl({ host, apiPort }: Env): string {
  const isWildcard = host === '0.0.0.0' || host === '::';
  return `http://${isWildcard ? '127.0.0.1' : urlHost(host)}:${apiPort}`;
}

/** A host name or address as it appears in a URL, where IPv6 addresses need brackets. */
export function urlHost(host: string): string {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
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
