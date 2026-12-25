import { STATUS_CODES } from 'node:http';
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { ZodError } from 'zod';

type FailureStatus = 400 | 401 | 404 | 409 | 413 | 422 | 429 | 503;

class Failure extends HTTPException {
  readonly code: string | undefined;
  readonly details: unknown;

  constructor(status: FailureStatus, message: string, code?: string, details?: unknown) {
    super(status, { message });
    this.code = code;
    this.details = details;
  }
}

/**
 * Ends the request with an error the owner can read, for example `fail(404, 'No such account')`.
 * Give a `code` when the web app must tell this error from others with the same status.
 */
export function fail(
  status: FailureStatus,
  message: string,
  { code, details }: { code?: string; details?: unknown } = {},
): never {
  throw new Failure(status, message, code, details);
}

/** Answers every error in the shape `{ error: { code, message, details? } }`. */
export function handleError(error: Error, c: Context) {
  if (!(error instanceof HTTPException)) {
    console.error(error);
    return c.json(
      { error: { code: 'internal', message: 'Something went wrong on the server' } },
      500,
    );
  }

  const { status, message, cause } = error;
  if (cause instanceof ZodError) {
    return c.json({ error: { code: 'validation', message, details: cause.issues } }, status);
  }
  const reason = STATUS_CODES[status] ?? 'Error';
  const { code, details } = error instanceof Failure ? error : {};
  return c.json(
    {
      error: {
        code: code ?? reason.toLowerCase().replaceAll(/\W+/g, '_'),
        message: message || reason,
        details,
      },
    },
    status,
  );
}
