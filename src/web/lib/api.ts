import { QueryClient } from '@tanstack/react-query';
import { type ClientResponse, hc } from 'hono/client';
import type { SuccessStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import type { AppType } from '@/server/app';
import { dataReplaced } from '@/shared/data';
import { fetchData, mayBeOld } from './data-version';
import { noteRefreshes } from './failed-refreshes';

/** Typed client for every endpoint. Send requests with `send(api.health.$get())`. */
export const { api } = hc<AppType>('/', { fetch: fetchData });

const errorBody = z.object({
  error: z.object({ code: z.string(), message: z.string(), details: z.unknown().optional() }),
});

/** Every way a request can fail. The message can be shown to the owner. */
export class ApiError extends Error {
  /** The HTTP status, or 0 when there was no answer. */
  readonly status: number;
  /** What the server called it, `unreachable`, or `unexpected` for an answer not from the API. */
  readonly code: string;
  readonly details: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** Whether it was meant for records that others took the place of, so that it must not be sent again. */
export const isForReplaced = (error: unknown): boolean =>
  error instanceof ApiError && error.code === dataReplaced.code;

// biome-ignore lint/suspicious/noExplicitAny: stands for the answer of any endpoint
type AnyResponse = ClientResponse<any, any, any>;

/** What the successful answers of an endpoint hold. Answers with an error status are left out. */
type Answer<R> =
  R extends ClientResponse<infer T, infer Status, infer _Format>
    ? [Extract<Status, SuccessStatusCode>] extends [never]
      ? never
      : T
    : never;

/**
 * The body a request was answered with: JSON, text, or null when the answer has none, as with a 204.
 * Throws an `ApiError` for anything but a success. Not for downloads: link to those with a plain `<a href download>`,
 * or use `sendForFile`.
 */
export async function send<R extends AnyResponse>(request: Promise<R>): Promise<Answer<R>> {
  let response: R;
  try {
    response = await request;
  } catch {
    throw new ApiError(0, 'unreachable', 'The Open Fin server did not answer');
  }
  const body = await readBody(response);
  if (response.ok && body !== undefined) return body as Answer<R>;
  const { data } = errorBody.safeParse(body);
  if (response.ok || !data) {
    throw new ApiError(
      response.status,
      'unexpected',
      'The server sent an answer the app cannot read',
    );
  }
  const { code, message, details } = data.error;
  throw new ApiError(response.status, code, message, details);
}

/** `send` for a request that is answered with a file. A link does for a file that GET gives. */
export async function sendForFile(request: Promise<AnyResponse>): Promise<Blob> {
  const response = await request.catch(() => undefined);
  if (!response?.ok) return send(request) as Promise<never>;
  return response.blob().catch(() => {
    throw new ApiError(0, 'unreachable', 'The file did not arrive in full');
  });
}

/** Undefined for what the API never sends: broken or empty JSON, or a page from something between. */
async function readBody(response: AnyResponse): Promise<unknown> {
  const type = response.headers.get('content-type') ?? '';
  try {
    const text = await response.text();
    if (text === '' && (type === '' || response.status === 204 || response.status === 205)) {
      return null;
    }
    if (type.startsWith('application/json')) return JSON.parse(text);
    if (type.startsWith('text/') && !type.startsWith('text/html')) return text;
  } catch {}
  return undefined;
}

/**
 * Repeats a failed read up to three times, unless the server refused it and would do so again.
 * The server is often this same machine, so requests are sent even when the browser is offline.
 */
export function createQueryClient() {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        networkMode: 'always',
        // Whatever is opened is asked for again. What is there already only when it may have changed.
        refetchOnWindowFocus: mayBeOld,
        // Off by default for a query that does not wait for the network.
        refetchOnReconnect: true,
        retry: (count, error) =>
          count < 3 && !(error instanceof ApiError && error.status >= 400 && error.status < 500),
      },
      mutations: { networkMode: 'always' },
    },
  });
  noteRefreshes(client.getQueryCache());
  return client;
}
