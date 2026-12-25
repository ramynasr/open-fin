import { describe, expect, it } from 'vitest';
import { readEnv } from './env.ts';

describe('readEnv', () => {
  it('listens on this machine only by default', () => {
    expect(readEnv({})).toEqual({
      host: '127.0.0.1',
      webPort: 5173,
      apiPort: 8787,
      databasePath: './data/openfin.db',
    });
  });

  it('reads overrides', () => {
    expect(
      readEnv({ HOST: '0.0.0.0', PORT: '5201', API_PORT: '5301', OPENFIN_DB: '/tmp/a.db' }),
    ).toEqual({ host: '0.0.0.0', webPort: 5201, apiPort: 5301, databasePath: '/tmp/a.db' });
  });

  it.each(['abc', '0', '70000', '80.5'])('rejects the port %s by name', (port) => {
    expect(() => readEnv({ API_PORT: port })).toThrow(/API_PORT/);
  });
});
