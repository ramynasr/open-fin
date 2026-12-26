import { isIPv6 } from 'node:net';

const minute = 60_000;
const hour = 60 * minute;

/** Wrong passwords from one address before it has to wait. */
const free = 5;
const firstWait = minute / 2;
const longestWait = 15 * minute;
/** How long an address without attempts is remembered. */
const memory = 24 * hour;
const mostAddresses = 1000;
/** Wrong passwords from all addresses together, for whoever has many of them. */
const mostPerHour = 100;

interface Tries {
  wrong: number;
  last: number;
  blockedUntil: number;
}

/**
 * Slows down guessing. An attempt counts as wrong from the moment it begins, so that sending many at
 * once gets no further than one after another. Kept in memory: a restart forgets it.
 */
export class Attempts {
  readonly #now: () => number;
  readonly #tries = new Map<string, Tries>();
  #recent: number[] = [];

  /** The clock only has to run evenly, whatever the time of day is changed to. */
  constructor(now: () => number = () => performance.now()) {
    this.#now = now;
  }

  /** How long the next attempt has to wait in milliseconds. Asking is no attempt. */
  waitFor(from: string): number {
    const now = this.#now();
    this.#recent = this.#recent.filter((time) => time > now - hour);
    const { blockedUntil = 0 } = this.#tries.get(network(from)) ?? {};
    if (blockedUntil > now) return blockedUntil - now;
    const [oldest] = this.#recent;
    return oldest !== undefined && this.#recent.length >= mostPerHour ? oldest + hour - now : 0;
  }

  /** Gives how long to wait in milliseconds, or 0 when the attempt may go ahead. */
  begin(from: string): number {
    const now = this.#now();
    const key = network(from);
    const left = this.waitFor(from);
    if (left > 0) return left;
    for (const [other, { last }] of this.#tries) {
      if (last <= now - memory) this.#tries.delete(other);
    }

    const wrong = (this.#tries.get(key)?.wrong ?? 0) + 1;
    const wait = wrong < free ? 0 : Math.min(firstWait * 2 ** (wrong - free), longestWait);
    // Taken out first, so that the map stays in the order of the last attempts.
    this.#tries.delete(key);
    this.#tries.set(key, { wrong, last: now, blockedUntil: now + wait });
    this.#recent.push(now);
    const [longestAgo] = this.#tries.keys();
    if (longestAgo !== undefined && this.#tries.size > mostAddresses) {
      this.#tries.delete(longestAgo);
    }
    return 0;
  }

  /** The password was right: the address starts again from nothing. */
  succeed(from: string) {
    this.#tries.delete(network(from));
    this.#recent.pop();
  }
}

/** One household or machine usually has 2^64 IPv6 addresses to choose from, so those count as one. */
export function network(address: string): string {
  const plain = address.replace(/%.*$/, '').replace(/^::ffff:(?=[\d.]+$)/i, '');
  // Everyone on the same cable shares the first half of these.
  if (!isIPv6(plain) || /^fe80:/i.test(plain)) return plain;
  const [head = '', tail] = plain.split('::');
  const groups = (part: string) => part.split(':').filter(Boolean);
  const start = groups(head);
  const missing = tail === undefined ? 0 : 8 - start.length - groups(tail).length;
  const all = [...start, ...Array<string>(missing).fill('0'), ...groups(tail ?? '')];
  return all.slice(0, 4).join(':').toLowerCase();
}
