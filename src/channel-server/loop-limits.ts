import { z } from 'zod';
import { type Issue, unknownNames } from '../shared/cockpit-error.js';
import { MAX_TIMER_DELAY_MS } from '../shared/timer-delay.js';

const UNIT_MS = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000 } as const;

const DURATION = /^([1-9][0-9]*)(ms|s|m|h)$/;

/** What a duration must be, as the words that begin the refusal of one that is not. */
export const DURATION_ALONE_FORM =
  "Expected a duration, a whole number from 1 with its unit ('<n>ms', '<n>s', '<n>m' or '<n>h')";

/**
 * A duration an app gives as a text, read as its milliseconds.
 *
 * @param form - What refuses a value that is no duration.
 * @returns The schema: the milliseconds, at most what a timer waits.
 */
export const durationOr = (form: string) =>
  z
    .string({ error: form })
    .regex(DURATION, form)
    .transform((text) => {
      const [, count, unit] = DURATION.exec(text) as RegExpExecArray;
      return Number(count) * UNIT_MS[unit as keyof typeof UNIT_MS];
    })
    .refine(
      (ms) => ms <= MAX_TIMER_DELAY_MS,
      'Expected a duration of at most 2,147,483,647 ms (about 24.8 days): a longer one no timer waits.',
    );

/** A limit that is a duration: nothing turns it off. */
const limitDuration = durationOr(`${DURATION_ALONE_FORM}.`);

/** The assignment loop's limits, as an app gives them: `lineLimit`, `grace` and `silenceLimit`. */
export const loopLimits = z.object(
  {
    lineLimit: z.int({ error: 'Expected a whole number, 0 or more.' }).min(0).optional(),
    grace: limitDuration.optional(),
    silenceLimit: limitDuration.optional(),
  },
  { error: "Expected the assignment loop's limits, an object." },
);

const LIMIT_NAMES: readonly string[] = Object.keys(loopLimits.shape);

/** The loop's limits an app gave, checked, durations in milliseconds: the runtime's own for each one absent. */
export interface CheckedLoopLimits {
  readonly lineLimit?: number;
  readonly graceMs?: number;
  readonly silenceLimitMs?: number;
}

/**
 * Gives the checked limits as the runtime names them.
 *
 * @param parsed - What {@link loopLimits} gave; nothing when the app gave none.
 * @returns Those the app gave.
 */
export function loopLimitsOf(parsed: z.infer<typeof loopLimits> | undefined): CheckedLoopLimits {
  const { lineLimit, grace, silenceLimit } = parsed ?? {};
  return {
    ...(lineLimit === undefined ? {} : { lineLimit }),
    ...(grace === undefined ? {} : { graceMs: grace }),
    ...(silenceLimit === undefined ? {} : { silenceLimitMs: silenceLimit }),
  };
}

/**
 * The names among the loop's limits this version does not take.
 *
 * @param given - The limits, as the app gave them.
 * @param path - Where they stand in the options.
 * @returns One issue for each; none for what is no object.
 */
export function unknownLoopLimits(given: unknown, path: readonly string[]): Issue[] {
  if (typeof given !== 'object' || given === null) return [];
  return unknownNames(
    given,
    LIMIT_NAMES,
    path,
    'Not a limit of the assignment loop in this version of the cockpit.',
  );
}
