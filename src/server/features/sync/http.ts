import { type LookupAddress, lookup } from 'node:dns';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { type HttpClient, ProviderError } from './provider.ts';

/** Addresses of this machine, the home network and other places that no provider on the internet has. */
const local = new BlockList();
for (const [network, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const) {
  local.addSubnet(network, bits, 'ipv4');
}
/** Public IPv6 addresses all lie in 2000::/3. These parts of it hold others inside them. */
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
for (const [network, bits] of [
  ['2001::', 32],
  ['2001:db8::', 32],
  ['2002::', 16],
] as const) {
  local.addSubnet(network, bits, 'ipv6');
}

export function isPublicAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) return !local.check(address, 'ipv4');
  return version === 6 && globalV6.check(address, 'ipv6') && !local.check(address, 'ipv6');
}

/** Whether a host may be called, as far as its name says. The address behind a name is checked later. */
export function isPublicHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (isIP(host)) return isPublicAddress(host);
  return host.includes('.') && !/\.(localhost|local|internal|lan|home\.arpa)$/i.test(host);
}

interface Options {
  /** For tests of this client only: plain http, and a server on this machine. */
  allowLocal?: boolean;
  timeoutMs?: number;
  maxBytes?: number;
}

/**
 * The only code that contacts a provider. It verifies certificates, refuses private addresses also
 * when a public name leads to one, follows no redirect, and stops at a time and size limit. Not
 * `fetch`, which cannot check the address it connects to.
 */
export function createHttpClient({
  allowLocal = false,
  timeoutMs = 30_000,
  maxBytes = 10_000_000,
}: Options = {}): HttpClient {
  const lookupPublic: LookupFunction = (hostname, options, done) =>
    lookup(hostname, { ...options, all: true }, (error, found: LookupAddress[]) => {
      if (error) return done(error, []);
      if (!allowLocal && !found.every(({ address }) => isPublicAddress(address))) {
        return done(new ProviderError('address'), []);
      }
      const [first] = found;
      if (options.all || !first) done(null, found);
      else done(null, first.address, first.family);
    });

  return ({ method, url, headers }) =>
    new Promise((resolve, reject) => {
      const isPlain = allowLocal && url.protocol === 'http:';
      const literal = url.hostname.replace(/^\[|\]$/g, '');
      const isRefused = !allowLocal && isIP(literal) !== 0 && !isPublicAddress(literal);
      if ((url.protocol !== 'https:' && !isPlain) || url.username || url.password || isRefused) {
        reject(new ProviderError('address'));
        return;
      }
      let isOver = false;
      const finish = (settle: () => void) => {
        if (isOver) return;
        isOver = true;
        clearTimeout(deadline);
        settle();
        request.destroy();
      };
      const fail = (error: Error) =>
        finish(() =>
          reject(error instanceof ProviderError ? error : new ProviderError('unreachable')),
        );
      const request = (isPlain ? httpRequest : httpsRequest)(
        url,
        {
          method,
          lookup: lookupPublic,
          // A connection of its own, so that each one goes through the check above.
          agent: false,
          rejectUnauthorized: true,
          headers: {
            accept: 'application/json, text/plain',
            'user-agent': 'open-fin',
            ...(method === 'POST' && { 'content-length': 0 }),
            ...headers,
          },
        },
        (response) => {
          const chunks: Buffer[] = [];
          let size = 0;
          response.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > maxBytes) fail(new ProviderError('too_large'));
            else chunks.push(chunk);
          });
          response.on('error', fail);
          response.on('end', () => {
            const body = Buffer.concat(chunks).toString('utf8');
            finish(() => resolve({ status: response.statusCode ?? 0, body }));
          });
        },
      );
      // One limit for all of it, whatever the server sends in the meantime and however slowly.
      const deadline = setTimeout(() => fail(new ProviderError('timeout')), timeoutMs);
      request.on('error', fail);
      // An answer with status 101 is no error and no response. Nobody asked for another protocol.
      request.on('upgrade', (_response, socket) => {
        socket.destroy();
        fail(new ProviderError('unavailable'));
      });
      request.on('close', () => fail(new ProviderError('unreachable')));
      request.end();
    });
}
