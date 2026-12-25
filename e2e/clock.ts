/** How far a run on another date is ahead. The configs set it in the environment for all processes. */
export const shiftVariable = 'OPENFIN_CLOCK_SHIFT';

const hourInToronto = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Toronto',
  hour: 'numeric',
  hourCycle: 'h23',
});

/**
 * The milliseconds from now to noon of `OPENFIN_TEST_DATE`, or null for a run on today's date. Noon in
 * the time zone of the tests, which the process that asks need not be in.
 */
export function shiftToTestDate(): string | null {
  const date = process.env.OPENFIN_TEST_DATE;
  if (!date) return null;
  const near = new Date(`${date}T17:00:00Z`);
  // The day after 28 February 2027 would otherwise pass for 29 February.
  if (Number.isNaN(near.getTime()) || near.toISOString().slice(0, 10) !== date) {
    throw new Error(`OPENFIN_TEST_DATE is not a date as YYYY-MM-DD: ${date}`);
  }
  const noon = near.getTime() - (Number(hourInToronto.format(near)) - 12) * 3_600_000;
  return String(noon - Date.now());
}

/** Moves the clock of this process or page. Pages get this function alone, so it uses no other. */
export function moveClock(shift: number) {
  globalThis.Date = new Proxy(Date, {
    construct: (date, values, target) =>
      Reflect.construct(date, values.length > 0 ? values : [date.now() + shift], target),
    get: (date, key) => (key === 'now' ? () => date.now() + shift : Reflect.get(date, key)),
  });
}
