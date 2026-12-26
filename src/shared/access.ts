import { z } from 'zod';

export const passwordLength = { min: 8, max: 200 };

/** A password to set. Spaces count, also at the ends. */
export const newPassword = z
  .string()
  .min(passwordLength.min, `Use at least ${passwordLength.min} characters`)
  .max(passwordLength.max, `Use at most ${passwordLength.max} characters`);

/** One to check. Its length is not judged, so that the answer is only right or wrong. */
export const givenPassword = z.string().min(1, 'Enter the password').max(1000, 'That is too long');

export const signInRequest = z.object({ password: givenPassword });
/** `current` is needed as soon as there is a password. */
export const passwordChange = z.object({ current: givenPassword.optional(), next: newPassword });
export const passwordRemoval = z.object({ current: givenPassword });

export interface AccessStatus {
  /** Whether Open Fin asks for a password at all. */
  hasPassword: boolean;
  signedIn: boolean;
}

/** In the details of an answer after which no password is looked at for a while. */
export const waitDetails = z.object({ waitSeconds: z.number() });
export type WaitDetails = z.infer<typeof waitDetails>;

/** In minutes when it is long, and then never less than it is. */
export function waitText(seconds: number): string {
  const [count, unit] = seconds < 60 ? [seconds, 'second'] : [Math.ceil(seconds / 60), 'minute'];
  return `${count} ${unit}${count === 1 ? '' : 's'}`;
}

/** The code of the error for whoever is not signed in. No other answer has the status 401. */
export const loginNeeded = 'login_needed';
