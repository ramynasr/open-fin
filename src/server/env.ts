/** Settings read from the environment, shared by the server, the seed script and vite.config.ts. */
export interface Env {
  host: string;
  webPort: number;
  apiPort: number;
  databasePath: string;
}

export function readEnv(source: NodeJS.ProcessEnv): Env {
  return {
    // Open Fin has no login yet, so it stays on this machine unless told otherwise.
    host: source.HOST || '127.0.0.1',
    webPort: readPort(source, 'PORT', 5173),
    apiPort: readPort(source, 'API_PORT', 8787),
    databasePath: source.OPENFIN_DB || './data/openfin.db',
  };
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
