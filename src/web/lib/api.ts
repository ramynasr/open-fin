import { QueryClient } from '@tanstack/react-query';
import { type ClientResponse, hc } from 'hono/client';
import { z } from 'zod';
import type { AppType } from '@/server/app';

/** Typed client for every endpoint. Send requests with `send(api.health.$get())`. */
export const { api } = hc<AppType>('/');

const errorBody = z.object({
  error: z.object({ code: z.string(), message: z.string(), details: z.unknown() }),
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

/** The JSON a request was answered with. Throws an `ApiError` for anything but a success. */
export async function send<T>(request: Promise<ClientResponse<T>>): Promise<T> {
  let response: ClientResponse<T>;
  try {
    response = await request;
  } catch {
    throw new ApiError(0, 'unreachable', 'The Open Fin server did not answer');
  }
  const body: unknown = await response.json().catch(() => undefined);
  if (response.ok && (body !== undefined || response.status === 204)) return body as T;
  const { data } = errorBody.safeParse(body);
  if (!data) {
    throw new ApiError(
      response.status,
      'unexpected',
      'The server sent an answer the app cannot read',
    );
  }
  const { code, message, details } = data.error;
  throw new ApiError(response.status, code, message, details);
}

/** Repeats a failed read up to three times, unless the server refused it and would do so again. */
export const createQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: {
        retry: (count, error) =>
          count < 3 && !(error instanceof ApiError && error.status >= 400 && error.status < 500),
      },
    },
  });
