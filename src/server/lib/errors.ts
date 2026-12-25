import { STATUS_CODES } from 'node:http';
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { ZodError } from 'zod';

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
  const code = reason.toLowerCase().replaceAll(/\W+/g, '_');
  return c.json({ error: { code, message: message || reason } }, status);
}
