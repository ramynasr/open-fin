import { moveClock, shiftVariable } from './clock.ts';

/** Loaded into every process of a run on another date. See `OPENFIN_TEST_DATE` in ARCHITECTURE.md. */
moveClock(Number(process.env[shiftVariable] ?? 0));
