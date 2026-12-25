/** How far a run on another date is ahead. The configs set it in the environment for all processes. */
export const shiftVariable = 'OPENFIN_CLOCK_SHIFT';

/** The milliseconds from now to noon of `OPENFIN_TEST_DATE`, or null for a run on today's date. */
export function shiftToTestDate(): string | null {
  const date = process.env.OPENFIN_TEST_DATE;
  if (!date) return null;
  const noon = Date.parse(`${date}T12:00:00`);
  if (Number.isNaN(noon)) throw new Error(`OPENFIN_TEST_DATE is not a date: ${date}`);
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
