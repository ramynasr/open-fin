import { describe, expect, it } from 'vitest';
import { apiUrl, readEnv } from './env.ts';

describe('readEnv', () => {
  it('listens on this machine only by default', () => {
    expect(readEnv({ NODE_ENV: 'production' })).toEqual({
      host: '127.0.0.1',
      allowedHosts: ['127.0.0.1'],
      webPort: 5173,
      apiPort: 8787,
      databasePath: './data/openfin.db',
      demoBanks: false,
    });
  });

  it('uses demo banks when told to, and always outside production', () => {
    const production = { NODE_ENV: 'production' };
    expect(readEnv({ ...production, OPENFIN_DEMO_BANKS: '1' }).demoBanks).toBe(true);
    expect(readEnv({ ...production, OPENFIN_DEMO_BANKS: '0' }).demoBanks).toBe(false);
    expect(readEnv({ OPENFIN_DEMO_BANKS: '0' }).demoBanks).toBe(true);
    expect(readEnv({ NODE_ENV: 'test' }).demoBanks).toBe(true);
  });

  it('keeps the development API off the port of an installed copy', () => {
    expect(readEnv({}).apiPort).toBe(8788);
  });

  it('reads overrides', () => {
    expect(
      readEnv({
        OPENFIN_HOST: '0.0.0.0',
        OPENFIN_ALLOWED_HOSTS: 'NAS.local:8787, fin.home.example, fd00::5, [fd00::6]:8787,',
        PORT: '5201',
        API_PORT: '5301',
        OPENFIN_DB: '/tmp/a.db',
      }),
    ).toEqual({
      host: '0.0.0.0',
      allowedHosts: ['0.0.0.0', 'nas.local', 'fin.home.example', '[fd00::5]', '[fd00::6]'],
      webPort: 5201,
      apiPort: 5301,
      databasePath: '/tmp/a.db',
      demoBanks: true,
    });
  });

  it.each(['my nas', '*', '*.home.example', 'nas.local/fin', 'http://nas.local'])(
    'rejects the allowed host %s, which is not a host name',
    (host) => {
      expect(() => readEnv({ OPENFIN_ALLOWED_HOSTS: host })).toThrow(/OPENFIN_ALLOWED_HOSTS/);
    },
  );

  it.each(['abc', '0', '70000', '80.5'])('rejects the port %s by name', (port) => {
    expect(() => readEnv({ API_PORT: port })).toThrow(/API_PORT/);
  });
});

describe('apiUrl', () => {
  it.each([
    ['127.0.0.1', 'http://127.0.0.1:8788'],
    ['0.0.0.0', 'http://127.0.0.1:8788'],
    ['::', 'http://127.0.0.1:8788'],
    ['192.168.1.20', 'http://192.168.1.20:8788'],
    ['::1', 'http://[::1]:8788'],
  ])('reaches a server listening on %s', (host, url) => {
    expect(apiUrl({ ...readEnv({}), host })).toBe(url);
  });
});
