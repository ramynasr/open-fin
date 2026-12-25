/*
 * Looking through every transaction can take long, and there is only one thread. So the work is done
 * in slices, with other requests in between, and stops when it is too much. These limits are in
 * steps, not in time, so that a rule that works today does not fail tomorrow on a busy machine: a
 * slice takes some 20 ms, one rule at most a second or two, and all together some ten.
 */
export const slice = 10_000_000;
export const mostForRule = 500_000_000;
export const mostForAll = 2_000_000_000;
