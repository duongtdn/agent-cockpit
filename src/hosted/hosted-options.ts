import type { IncomingMessage } from 'node:http';
import { z } from 'zod';
import type { Channel } from '../channel/index.js';
import { declarationIssues } from '../channel-server/index.js';
import {
  type CheckedLoopLimits,
  loopLimits,
  loopLimitsOf,
  unknownLoopLimits,
} from '../channel-server/loop-limits.js';
import { webOrigin } from '../http/origins.js';
import type { ChannelShape } from '../shared/channel-shape.js';
import { CockpitError, type Issue, issuesOf, unknownNames } from '../shared/cockpit-error.js';

type Duration = `${bigint}${'ms' | 's' | 'm' | 'h'}`;

/** What `createHostedCockpit` takes; generic over the app's channel declaration. */
export interface HostedCockpitOptions<C extends ChannelShape> {
  /** The app's name: what the agent is told of the server, 1 or more letters, digits, `_` or `-`. */
  readonly name: string;
  /**
   * The app's channel: a declaration from `@duongtdn/agent-cockpit/channel`
   * (`defineChannel`), the very one a cockpit of sessions takes.
   */
  readonly channel: C;
  /**
   * Whose a bearer token is: the user's id, a text of 1 to 256 characters,
   * or nothing (`undefined`, `null`) for a token the app does not know.
   * Asked at every request of an agent's, and again before anything of the
   * app's is written to a call held open. It may be asynchronous. One that
   * throws, rejects, gives anything else or takes over 10 seconds tells
   * nothing: the request is refused with a text that asks for it again, the
   * calls held open stay, and `on('error')` is told. What it throws is
   * given to the app as it is: put no token in it.
   */
  readonly authenticate: (
    token: string,
  ) => string | null | undefined | Promise<string | null | undefined>;
  /**
   * Whose a browser's request is: the user's id, the one `authenticate`
   * gives for their agents, or nothing (`undefined`, `null`) for one that
   * is signed in to no account. It is given the request as Node made it, its
   * body not read, and reads the app's own cookie from its headers. Asked at
   * every request of a page's and at every WebSocket handshake, once the
   * `Host` and the `Origin` passed. It may be asynchronous. One that
   * throws, rejects, gives anything else or takes over 10 seconds tells
   * nothing: the request is refused, the page's streams go on trying, and
   * `on('error')` is told, given what it threw as it is.
   */
  readonly browserUser: (
    request: IncomingMessage,
  ) => string | null | undefined | Promise<string | null | undefined>;
  /**
   * The app's own origins, one at least, each as a browser sends it
   * (`https://app.example`). A browser is served only from a page of one of
   * them, at a `Host` of one of them: `localhost` too only where it is
   * listed. A page of a listed origin can act as whoever is signed in: list
   * none the app does not trust as itself.
   */
  readonly origins: readonly string[];
  /** The assignment loop's limits, as `createCockpit` takes them. */
  readonly assignments?: {
    readonly lineLimit?: number;
    readonly grace?: Duration;
    readonly silenceLimit?: Duration;
  };
  /** What one user may hold of the server. */
  readonly limits?: {
    /** The largest body of one request, in bytes, a whole number from 1,024 (1 MiB). */
    readonly callBytes?: number;
    /** How many keys of a user may have an agent in the assignment loop at once, from 1 (8). */
    readonly keysPerUser?: number;
    /** How many calls of a user may be held open at once, from 1 (32); as many of their requests may be arriving. */
    readonly callsPerUser?: number;
  };
}

/** The options once checked, each limit with its value. */
export interface CheckedHostedOptions {
  readonly name: string;
  readonly channel: Channel;
  readonly authenticate: (token: string) => unknown;
  readonly browserUser: (request: IncomingMessage) => unknown;
  readonly origins: readonly string[];
  /** The assignment loop's limits the app gave, durations in milliseconds. */
  readonly loopLimits: CheckedLoopLimits;
  readonly callBytes: number;
  readonly keysPerUser: number;
  readonly callsPerUser: number;
}

const ORIGINS_FORM = "Expected the app's own origins, a list of one or more.";
const NAME_FORM = 'Expected a name of 1 or more letters, digits, _ or -.';

const wholeFrom = (least: number) =>
  z
    .int({ error: `Expected a whole number from ${least.toLocaleString('en-US')}.` })
    .min(least, `Expected a whole number from ${least.toLocaleString('en-US')}.`);

const limits = z.object(
  {
    callBytes: wholeFrom(1024).default(1024 * 1024),
    keysPerUser: wholeFrom(1).default(8),
    callsPerUser: wholeFrom(1).default(32),
  },
  { error: "Expected a user's limits, an object." },
);

const options = z.object({
  name: z.string({ error: NAME_FORM }).regex(/^[A-Za-z0-9_-]+$/, NAME_FORM),
  authenticate: z.custom<(token: string) => unknown>(
    (value) => typeof value === 'function',
    "Expected a function from a token to its user's id.",
  ),
  browserUser: z.custom<(request: IncomingMessage) => unknown>(
    (value) => typeof value === 'function',
    "Expected a function from a browser's request to its user's id.",
  ),
  origins: z.array(webOrigin, { error: ORIGINS_FORM }).min(1, ORIGINS_FORM),
  assignments: loopLimits.optional(),
  limits: limits.prefault({}),
});

/** The options by name; the channel is checked by the runtime's own rules. */
const OPTION_NAMES = [...Object.keys(options.shape), 'channel'];
const LIMIT_NAMES = Object.keys(limits.shape);

/**
 * Checks `createHostedCockpit`'s options.
 *
 * @param given - What the app gave, unchecked: an app in JavaScript gives anything.
 * @returns The options, each limit with its value.
 * @throws `CockpitError` `invalid-options` with every issue found; an
 * option this version does not know is one.
 */
export function checkHostedOptions(given: unknown): CheckedHostedOptions {
  if (typeof given !== 'object' || given === null) {
    throw refused([{ path: [], message: 'Expected the options, an object.' }]);
  }
  const { channel, limits, assignments } = given as Record<string, unknown>;
  const parsed = options.safeParse(given);
  const issues = [
    ...unknownNames(given, OPTION_NAMES, [], 'Not an option of this version of the cockpit.'),
    ...unknownLoopLimits(assignments, ['assignments']),
    ...(typeof limits === 'object' && limits !== null
      ? unknownNames(limits, LIMIT_NAMES, ['limits'], 'Not a limit of this version of the cockpit.')
      : []),
    ...(parsed.success ? [] : issuesOf(parsed.error.issues)),
    ...declarationIssues(channel).map(({ path, message }) => ({
      path: ['channel', ...path],
      message,
    })),
  ];
  if (!parsed.success || issues.length > 0) throw refused(issues);
  return {
    name: parsed.data.name,
    channel: channel as Channel,
    authenticate: parsed.data.authenticate,
    browserUser: parsed.data.browserUser,
    origins: parsed.data.origins,
    loopLimits: loopLimitsOf(parsed.data.assignments),
    ...parsed.data.limits,
  };
}

function refused(issues: readonly Issue[]): CockpitError<'invalid-options'> {
  return new CockpitError('invalid-options', "The hosted cockpit's options do not fit.", {
    issues,
  });
}
