import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer as createWebServer } from 'node:http';
import { type AddressInfo, createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Page } from '@playwright/test';
import { openWhole, settle } from './pages';
import { quiet } from './quiet';
import {
  keptOutput,
  lastOutput,
  onFreePort,
  run,
  scratchFolder,
  started,
  startServer,
  stop,
  viteCacheFolder,
} from './server';
import { expect, startVite, test } from './test';

// What the other specs rely on: their servers, and the wait until a page is done.

/** Runs a few lines in a Node process of its own, which `stop` can end. */
function script(lines: string) {
  const child = spawn(process.execPath, ['-e', lines], { stdio: 'pipe', detached: true });
  return { child, output: lastOutput(child) };
}

test('a server whose port is taken at the last moment starts on another one', async ({ app }) => {
  const starts = {
    app: startServer,
    vite: (port: number) => startVite(port, app.url, join(viteCacheFolder(), 'harness')),
  };
  for (const [name, start] of Object.entries(starts)) {
    const other = createServer();
    const tried: number[] = [];
    try {
      const server = await onFreePort(async (port) => {
        tried.push(port);
        if (tried.length === 1) await once(other.listen(port, '127.0.0.1'), 'listening');
        return start(port);
      });
      try {
        expect(tried, name).toHaveLength(2);
        expect(server.url, name).toBe(`http://127.0.0.1:${tried[1]}`);
        expect((await fetch(`${server.url}/api/health`)).status, name).toBe(200);
      } finally {
        await server.stop();
      }
    } finally {
      other.close();
    }
  }
});

test('a server that fails for another reason is not started again', async () => {
  let count = 0;
  const start = onFreePort(async () => {
    count += 1;
    throw new Error('The database is broken');
  });
  await expect(start).rejects.toThrow('The database is broken');
  expect(count).toBe(1);
});

test('a script that does not start in time, or ends before, fails', async () => {
  const server = run('start', {
    API_PORT: 'none',
    OPENFIN_DB: join(scratchFolder(), 'never-made.db'),
  });
  try {
    await expect(started(server, 'is listening on')).rejects.toThrow('It ended early');
    // Written as it ended, and there for the message all the same.
    expect(server.output()).toContain('API_PORT must be a port number');
  } finally {
    await stop(server.child);
  }

  const busy = script('console.log("busy"); setInterval(() => {}, 1000)');
  try {
    await started(busy, 'busy');
    expect(busy.child.stdout.listenerCount('data'), 'only what keeps the output').toBe(1);
    await expect(started(busy, 'ready', 200)).rejects.toThrow('did not say “ready” within 0.2 s');
  } finally {
    await stop(busy.child);
  }
});

test('only the last part of what a server says is kept', async () => {
  const { child, output } = script(`
    for (let line = 0; line < 20000; line += 1) console.log('line ' + line);
    console.log('the end');
  `);
  await once(child, 'close');
  expect(output()).toHaveLength(keptOutput);
  expect(output()).toMatch(/line 19999\nthe end\n$/);
});

test('a server that does not stop when it is told to is killed, and fails', async () => {
  const stubborn = script(`
    process.on('SIGTERM', () => {});
    setInterval(() => {}, 1000);
    console.log('ready');
  `);
  await started(stubborn, 'ready');
  await expect(stop(stubborn.child, 200)).rejects.toThrow('did not stop within 0.2 s');
  expect(stubborn.child.signalCode).toBe('SIGKILL');
});

test('a page is quiet once it has drawn every answer and asks for nothing more', async ({
  page,
}) => {
  await page.goto('/goals');
  await quiet(page);
  // Each request is made after the answer to the one before is drawn.
  await page.route('**/api/health?*', async (route) => {
    await new Promise((done) => setTimeout(done, 300));
    await route.continue();
  });
  const ask = () =>
    page.evaluate(() => {
      const steps = document.body.appendChild(document.createElement('output'));
      const next = async (step: number) => {
        await (await fetch(`/api/health?step=${step}`)).json();
        requestAnimationFrame(() => {
          steps.textContent += `${step} `;
          if (step < 3) setTimeout(() => next(step + 1));
        });
      };
      void next(1);
    });
  await ask();
  await quiet(page);
  expect(await page.locator('body > output').textContent()).toBe('1 2 3 ');
});

test('a page that is never quiet fails, and says what it waits for', async ({ page }) => {
  await page.goto('/goals');
  await quiet(page);
  await page.route('**/api/health?*', () => {});
  await page.evaluate(() => {
    void fetch('/api/health?never').catch(() => {});
  });
  await expect(quiet(page, 500)).rejects.toThrow(/No answer yet to:\nGET .*\/api\/health\?never/);
});

test('a page is quiet too when it does not read an answer to its end', async ({ page }) => {
  await page.goto('/goals');
  await quiet(page);
  await page.evaluate(async () => {
    Object.assign(window, { kept: await fetch('/api/health') });
  });
  await quiet(page, 5000);
});

test('a page is not quiet while it reads an answer that comes slowly', async ({ page }) => {
  const server = createWebServer(async (request, response) => {
    if (request.url !== '/slow') {
      response.setHeader('content-type', 'text/html');
      response.end(`<script>
        fetch('/slow').then((answer) => answer.text()).then((text) => { document.title = text; });
      </script>`);
      return;
    }
    response.write('all ');
    await sleep(1500);
    response.end('of it');
  }).listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
    await quiet(page);
    expect(await page.title()).toBe('all of it');
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('an answer that cannot be read, with nobody to notice, is a console error', async ({
  page,
  consoleErrors,
}) => {
  await page.goto('/goals');
  await quiet(page);
  await page.evaluate(() => {
    void new Response('not JSON').json();
  });
  await expect.poll(() => consoleErrors.length).toBe(1);
  // Which would fail this test as well.
  expect(consoleErrors.splice(0)[0]).toContain('not valid JSON');
});

test('a page has settled once a late answer is drawn and stands still', async ({ page }) => {
  await page.goto('/goals');
  await settle(page);
  await page.route('**/api/health?*', async (route) => {
    await sleep(300);
    await route.continue();
  });
  await page.evaluate(() => {
    const ask = async () => {
      await (await fetch('/api/health?late')).json();
      const late = document.body.appendChild(document.createElement('output'));
      const turn = [{ rotate: '0deg' }, { rotate: '360deg' }];
      late.animate(turn, { duration: 1000, iterations: Infinity });
      late.animate([{ opacity: 0 }, { opacity: 1 }], 1500);
    };
    void ask();
  });
  await settle(page);
  const late = page.locator('body > output');
  expect(await late.count()).toBe(1);
  expect(await late.evaluate((element) => getComputedStyle(element).opacity)).toBe('1');
  expect(await late.evaluate((element) => element.getAnimations().length), 'it still turns').toBe(
    1,
  );
});

/** Plants a fault in every page, 300 ms after the last answer that it gets. */
const plant = (page: Page, fault: 'wide' | 'refused') =>
  page.addInitScript((fault) => {
    const ask = window.fetch;
    let timer = 0;
    window.fetch = async (...request) => {
      const answer = await ask(...request);
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (fault === 'refused') void ask('/api/nope');
        else document.body.appendChild(document.createElement('hr')).style.width = '3000px';
      }, 300);
      return answer;
    };
  }, fault);

test('the sweep of all pages finds a fault that comes shortly after the last answer', async ({
  page,
  consoleErrors,
}) => {
  await plant(page, 'wide');
  await expect(openWhole(page, '/recurring', 'Recurring')).rejects.toThrow('sideways scroll');
  expect(consoleErrors).toEqual([]);
});

test('the sweep of all pages finds a request that fails shortly after the last answer', async ({
  page,
  consoleErrors,
}) => {
  await plant(page, 'refused');
  await expect(openWhole(page, '/net-worth', 'Net worth')).rejects.toThrow('404 GET');
  // Which would fail this test as well.
  expect(consoleErrors.splice(0)).toHaveLength(1);
});
