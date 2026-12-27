import { setTimeout as sleep } from 'node:timers/promises';
import type { Browser, Page, Request } from '@playwright/test';

interface Requests {
  /** Those without a whole answer so far, and when the answer began, once it has. */
  open: Map<Request, number | null>;
  /** How many there were since the page was opened. */
  begun: number;
}

/**
 * How long the rest of an answer may take, in ms. The browser never calls one finished that the app does
 * not read to its end, such as when it only looks at the headers.
 */
const longestRest = 500;

const requestsOf = new WeakMap<Page, Requests>();

/** Keeps count of what every page of this browser asks for, for `quiet`. */
export function watchRequests(browser: Browser) {
  const watch = (page: Page) => {
    const requests: Requests = { open: new Map(), begun: 0 };
    requestsOf.set(page, requests);
    page.on('request', (request) => {
      requests.open.set(request, null);
      requests.begun += 1;
    });
    page.on('response', (response) => {
      const request = response.request();
      // Scripts and styles are always read.
      if (request.resourceType() === 'fetch' && requests.open.has(request))
        requests.open.set(request, Date.now());
    });
    // One that a page leaves behind as it moves on to another address fails as well.
    page.on('requestfinished', (request) => requests.open.delete(request));
    page.on('requestfailed', (request) => requests.open.delete(request));
  };
  browser.on('context', (context) => context.on('page', watch));
}

/**
 * Waits until every request of a page is answered and the page is through with the answers: it has drawn
 * them, has nothing left to do, and asked for nothing more. It can be called again on the same page, unlike
 * `waitForLoadState('networkidle')`, which waits once for each address that is opened and then never again.
 */
export async function quiet(page: Page, limit = 15_000) {
  const requests = requestsOf.get(page);
  if (!requests) throw new Error('This page is of a browser that e2e/test.ts did not start');
  const unanswered = () =>
    [...requests.open]
      .filter(([, answered]) => answered === null || Date.now() - answered < longestRest)
      .map(([request]) => request);
  const start = Date.now();
  while (Date.now() - start < limit) {
    if (unanswered().length > 0) {
      await sleep(10);
      continue;
    }
    const before = requests.begun;
    await page.evaluate(async () => {
      // An answer is told, drawn and acted on one after the other.
      for (let turn = 0; turn < 3; turn += 1) {
        await new Promise(requestAnimationFrame);
        await new Promise((done) => requestIdleCallback(done, { timeout: 1000 }));
      }
    });
    if (requests.begun === before) return;
  }
  const left = unanswered().map((request) => `${request.method()} ${request.url()}`);
  throw new Error(
    `The page was not quiet within ${limit / 1000} s. ${
      left.length > 0 ? `No answer yet to:\n${left.join('\n')}` : 'It goes on asking for more.'
    }`,
  );
}
