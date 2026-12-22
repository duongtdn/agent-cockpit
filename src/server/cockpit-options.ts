import { stat } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { resolve } from 'node:path';
import { z } from 'zod';
import type { Channel } from '../channel/index.js';
import { declarationIssues } from '../channel-server/index.js';
import { type ChannelShape, toolNamesOf } from '../shared/channel-shape.js';
import { CockpitError, type Issue, issuesOf } from '../shared/cockpit-error.js';
import type { Driver, SessionNetwork } from './driver.js';
import { jobDefinitionIssues } from './job-definitions.js';
import type { Job } from './jobs.js';
import { MAX_TIMER_DELAY_MS } from './sessions/idle-timeout.js';
import type { UnitsOfWorkOptions } from './sessions/units-of-work.js';

/**
 * What `createCockpit` takes; generic over the app's channel declaration,
 * whose types reach `cockpit.channel`.
 */
export interface CockpitOptions<C extends ChannelShape | undefined = ChannelShape | undefined> {
  /**
   * The app's name: its tmux socket, its state folder and its lock are
   * named after it. Any non-empty text; with a channel, 1 or more letters,
   * digits, `_` or `-` (for Claude Code: the agent spells its tool names
   * `mcp__<name>__<message>` with it, each at most 128 characters).
   */
  readonly name: string;
  /**
   * The app's folder, where its sessions run: an existing folder, absolute
   * or relative to the server's working folder.
   */
  readonly directory: string;
  /** The driver of the agent the sessions run: `claudeCode(…)`. */
  readonly driver: Driver;
  /**
   * The jobs the app offers, each with an id of its own. A job's `driver`
   * part is checked by the driver, and refused as the driver's own options
   * are when it opens the network of a cockpit opened beyond loopback.
   */
  readonly jobs: readonly Job[];
  /**
   * The names of the variables of the server's environment that no
   * session's agent gets: the app's secrets. Each launch starts from the
   * server's environment at that moment without them; the driver then
   * removes its agent's own (for Claude Code, every `CLAUDE_CODE_*` and
   * `CLAUDECODE`). The agent's own settings files, the person's, may still
   * give it variables: those are the person's. The app's tmux server is
   * not given them either, and drops them from its global environment.
   * This is hygiene, not a boundary: the agent runs as the app's user, and
   * a process of that user can read the app's own environment
   * (`/proc/<pid>/environ`).
   */
  readonly hiddenEnv?: readonly string[];
  /**
   * The folder the cockpit keeps its own files in — the folder itself, not
   * a parent of it; by default `$XDG_STATE_HOME/agent-cockpit/<name>`
   * (`~/.local/state` when `XDG_STATE_HOME` is unset). It is the cockpit's
   * own, so private: created readable by the app's user alone when
   * missing; one that exists must be a folder of the user's, never a
   * symbolic link, and is narrowed to the user alone; every folder above
   * it must be the user's or root's, writable by others only with the
   * sticky bit, by its group only so or when the group is the user's
   * private one (missing ones are created `0755`). A file the cockpit
   * reads in it must be a regular file of the user's: one others could read
   * is narrowed, the app's token minted anew. Otherwise `createCockpit`
   * rejects with `invalid-options`.
   */
  readonly stateDirectory?: string;
  /**
   * The port of the cockpit's agent-facing listener, on `127.0.0.1`; by
   * default one the system chooses at the first start, then the same one
   * at every start.
   */
  readonly agentPort?: number;
  /**
   * Opens the cockpit beyond loopback: a remote request — from another
   * address, or carrying a forwarding header — is served only when this
   * resolves `true`; it needs no app token. Without it every remote request
   * is refused. A function that throws or rejects refuses the request, and
   * the failure goes to the cockpit's `error` handlers. `authorize: (req)
   * => cockpit.verify(req)` opens remote access by the link. A driver whose
   * sessions are open — their commands reach the network beyond the
   * allow-list, or their file tools write unasked — refuses it unless the
   * app accepted that in the driver's options. It must settle: the request waits for it, and
   * the cockpit sets no time limit on it (bounding it is the app's); one
   * still pending when the cockpit closes is answered 503. It is asked once
   * a request: a request whose admission overlaps a renewal of the token
   * (`renewToken`) is not admitted, whatever it resolves, but answered 503
   * with `Retry-After`, and asked afresh when it comes back as a new one.
   */
  readonly authorize?: (request: IncomingMessage) => boolean | Promise<boolean>;
  /**
   * The origins, beyond `127.0.0.1` and `localhost` on any port, that a
   * request's `Origin` may be and its `Host` may name: each as a browser
   * sends it (`https://app.example`, `http://10.0.0.5:8765`), no path.
   */
  readonly origins?: readonly string[];
  /**
   * The terminal's switch: `'on'` (the default) follows the other surfaces;
   * `'loopback'` refuses every remote terminal request, opened or not;
   * `'off'` refuses every terminal request, local ones included. Unless it
   * is `'off'`, the terminal needs `node-pty`, which the app declares
   * itself: the cockpit loads it as it starts, and refuses to start,
   * `terminal-unavailable`, when it cannot. An app that mounts no terminal
   * sets `'off'` and needs no `node-pty`.
   */
  readonly terminal?: 'on' | 'loopback' | 'off';
  /**
   * The port, or the ports, the app's browser-facing server listens on,
   * which every session's sandbox is kept from. Required with the neutral
   * handler: a launch while no port of the app's is known is refused
   * (`no-app-port`). The Fastify adapter reads it once the server listens.
   */
  readonly port?: number | readonly number[];
  /**
   * The most sessions live at once, a whole number from 1; no cap when
   * left out. At the cap, a launch first ends the `idle` session idle
   * longest that has no background task, no terminal attached and no call
   * of the app's under way on its key (its `reason` `session-cap`), else
   * is refused `session-cap-reached`.
   */
  readonly maxSessions?: number;
  /**
   * How long a session stays `idle` before the cockpit ends it (its
   * `reason` `idle-timeout`): a whole number from 1 with its unit,
   * `'<n>ms'`, `'<n>s'`, `'<n>m'` or `'<n>h'`, at most 2,147,483,647 ms
   * (about 24.8 days); `false` ends no session for idleness. 30 minutes
   * (`'30m'`) when left out. The time counts from when the session became
   * `idle`; any other state, and every new `idle`, starts it again. A
   * session held when its timeout passes (a background task running, a
   * terminal attached or a call of the app's under way on its key) is not
   * ended then: it is checked again one timeout later, and again after
   * each check that finds it held, and ended at the first check that finds
   * it `idle` and held by nothing: within one timeout of the hold going,
   * however long the hold lasted. An end that fails is written to
   * `console.error`, not to `on('error')` (which carries only the failures
   * answered with a bare 500), and is tried again one timeout later.
   */
  readonly idleTimeout?: `${bigint}${'ms' | 's' | 'm' | 'h'}` | false;
  /**
   * Who answers an MCP server's input request (an elicitation) in every
   * session: `'terminal'`, when left out, leaves it to the agent's own
   * terminal, offered to the app answerable there only, with the person's
   * answer on its settlement; `'app'` holds it and offers it to the app,
   * the terminal showing only that the agent waits. A request the cockpit
   * cannot check (a field or keyword it does not read, a URL that is no
   * absolute `http` or `https` one) is the terminal's either way, and
   * opens no ask.
   */
  readonly elicitations?: 'terminal' | 'app';
  /**
   * The app's channel: a declaration from `@duongtdn/agent-cockpit/channel`
   * (`defineChannel`), which the agent of every session is served as tools
   * of an MCP server named after the app. Checked as the cockpit starts:
   * one that does not fit refuses the options with `invalid-options`.
   */
  readonly channel?: C;
  /**
   * The limits of the assignment loop, each left to its default when not
   * given: `lineLimit`, how many assignments wait behind the one an agent
   * works on before `assign` is refused `line-full`, a whole number from 0
   * (16); `grace`, how long an agent that returned a result and holds
   * nothing stays in the loop before it is `absent` and its line `lost`
   * (`'30s'`); `silenceLimit`, how long an agent that holds an assignment
   * may make no call before the assignment is `lost` (`'1h'`). The two
   * durations take `idleTimeout`'s form, a whole number from 1 with its
   * unit; nothing turns one off. Without an assignment in the channel they
   * change nothing.
   */
  readonly assignments?: {
    readonly lineLimit?: number;
    readonly grace?: `${bigint}${'ms' | 's' | 'm' | 'h'}`;
    readonly silenceLimit?: `${bigint}${'ms' | 's' | 'm' | 'h'}`;
  };
}

/** The options once checked: the app's folder absolute, the access options with their values. */
export interface CheckedCockpitOptions extends Omit<CockpitOptions, 'channel'> {
  /** The app's channel, checked; none when left out. */
  readonly channel?: Channel;
  /** The origins allowed beyond loopback; none when left out. */
  readonly origins: readonly string[];
  /** The terminal's switch; `'on'` when left out. */
  readonly terminal: 'on' | 'loopback' | 'off';
  /** The app's ports the app gave; none when left out. */
  readonly ports: readonly number[];
  /** The variables hidden from every session; none when left out. */
  readonly hiddenEnv: readonly string[];
  /** The idle timeout in milliseconds; absent when the app turned it off. */
  readonly idleTimeoutMs?: number;
  /** Who answers an MCP server's input request; `'terminal'` when left out. */
  readonly elicitations: 'terminal' | 'app';
  /** The assignment loop's limits the app gave, durations in milliseconds: the runtime's own for each one absent. */
  readonly assignmentLimits: {
    readonly lineLimit?: number;
    readonly graceMs?: number;
    readonly silenceLimitMs?: number;
  };
}

/**
 * The limits the units of work are opened with, from the checked options:
 * the cap on live sessions and the idle timeout, each when the app has one.
 *
 * @param checked - The options {@link checkCockpitOptions} gave.
 * @returns `maxSessions` and `idleTimeoutMs`, each absent when there is none.
 */
export function unitsOfWorkLimits(
  checked: CheckedCockpitOptions,
): Pick<UnitsOfWorkOptions, 'maxSessions' | 'idleTimeoutMs'> {
  return {
    ...(checked.maxSessions === undefined ? {} : { maxSessions: checked.maxSessions }),
    ...(checked.idleTimeoutMs === undefined ? {} : { idleTimeoutMs: checked.idleTimeoutMs }),
  };
}

const JOB_FIELDS: readonly string[] = [
  'id',
  'title',
  'description',
  'args',
  'key',
  'prompt',
  'driver',
  'options',
  'directory',
  'fresh',
];

const OPTION_NAMES: readonly string[] = [
  'name',
  'directory',
  'driver',
  'jobs',
  'hiddenEnv',
  'stateDirectory',
  'agentPort',
  'authorize',
  'origins',
  'terminal',
  'port',
  'maxSessions',
  'idleTimeout',
  'elicitations',
  'channel',
  'assignments',
];

const ASSIGNMENT_LIMIT_NAMES: readonly string[] = ['lineLimit', 'grace', 'silenceLimit'];

const isFunction = (value: unknown): boolean => typeof value === 'function';

const DRIVER_FUNCTIONS: readonly string[] = [
  'launch',
  'readHook',
  'canResume',
  'readRecord',
  'agentVersion',
  'checkPart',
  'environmentIssues',
  'networkOf',
  'modeAfterPlan',
  'readScreen',
  'oneShotCommand',
  'readOneShot',
];

/**
 * Tells a zod schema from anything else an app in JavaScript may give: an
 * object with `safeParse`, all the cockpit calls on it.
 *
 * @param value - What the app gave.
 * @returns Whether it is one.
 */
export function isZodSchema(value: unknown): value is z.ZodType {
  return (
    typeof value === 'object' &&
    value !== null &&
    isFunction((value as { safeParse?: unknown }).safeParse)
  );
}

const schemaLike = z.custom<z.ZodType>(isZodSchema, 'Expected a zod schema.');

const job = z.object({
  id: z.string().min(1),
  title: z.string(),
  description: z.string().optional(),
  args: schemaLike,
  key: z.custom(isFunction, 'Expected a function from the arguments to the key.'),
  prompt: z.custom(isFunction, 'Expected a function from the arguments to the prompt.').optional(),
  // Its own driver checks it: the core does not know its shape.
  driver: z.unknown().optional(),
  // Checked against the job's schema once it is known to be one.
  options: z.unknown().optional(),
  directory: z.unknown().optional(),
  fresh: z.unknown().optional(),
});

const driver = z.custom<Driver>(
  (value) =>
    typeof value === 'object' &&
    value !== null &&
    DRIVER_FUNCTIONS.every((name) => isFunction((value as Record<string, unknown>)[name])) &&
    Array.isArray((value as { terminalKeys?: unknown }).terminalKeys),
  'Expected a driver, as claudeCode(…) gives one.',
);

const port = z.int().min(1).max(65535);

const variableName = z
  .string()
  .regex(/^[^=\0]+$/, "Expected a variable's name: not empty, with no = or NUL in it.");

const origin = z
  .string()
  .refine(
    isWebOrigin,
    'Expected an origin as a browser sends it: http: or https:, the host in lower case, a port or none, no path (https://app.example).',
  );

/** An `http:` or `https:` origin as a browser sends it: what `URL` gives back as its own origin. */
function isWebOrigin(text: string): boolean {
  const url = URL.canParse(text) ? new URL(text) : undefined;
  return (url?.protocol === 'http:' || url?.protocol === 'https:') && url.origin === text;
}

/** The idle timeout when the app gives none: 30 minutes. */
const DEFAULT_IDLE_TIMEOUT_MS = 30 * 60_000;

const UNIT_MS = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000 } as const;

const DURATION = /^([1-9][0-9]*)(ms|s|m|h)$/;

const DURATION_ALONE_FORM =
  "Expected a duration, a whole number from 1 with its unit ('<n>ms', '<n>s', '<n>m' or '<n>h')";

const DURATION_FORM = `${DURATION_ALONE_FORM}, or false.`;

/** A duration, read as its milliseconds: what is no duration is refused with the form given. */
const durationOr = (form: string) =>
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

const duration = durationOr(DURATION_FORM);

/** A limit of the assignment loop that is a duration: nothing turns it off. */
const limitDuration = durationOr(`${DURATION_ALONE_FORM}.`);

/** The assignment loop's limits, as the app gives them. */
const assignments = z.object(
  {
    lineLimit: z.int({ error: 'Expected a whole number, 0 or more.' }).min(0).optional(),
    grace: limitDuration.optional(),
    silenceLimit: limitDuration.optional(),
  },
  { error: "Expected the assignment loop's limits, an object." },
);

/** The idle timeout: a duration's milliseconds, or `false` (off). */
const idleTimeout = z.union([z.literal(false), duration], { error: DURATION_FORM });

const options = z.object({
  name: z.string().min(1),
  directory: z.string().min(1),
  driver,
  jobs: z.array(job),
  hiddenEnv: z.array(variableName).optional(),
  stateDirectory: z.string().min(1).optional(),
  agentPort: port.optional(),
  authorize: z.custom(isFunction, 'Expected a function from the request to a boolean.').optional(),
  origins: z.array(origin).optional(),
  terminal: z.enum(['on', 'loopback', 'off']).optional(),
  port: z.union([port, z.array(port).min(1)]).optional(),
  maxSessions: z.int().min(1).optional(),
  idleTimeout: idleTimeout.optional(),
  elicitations: z.enum(['terminal', 'app'], { error: "Expected 'terminal' or 'app'." }).optional(),
  // Checked by the runtime's own rules, then the driver's: see channelOptionIssues.
  channel: z.unknown().optional(),
  assignments: assignments.optional(),
});

/**
 * Checks `createCockpit`'s options: what this version takes, of the right
 * kinds, the jobs' ids unique, each job's arguments an object schema that
 * JSON Schema can describe, its option sources for its fields, its
 * `directory` a function and its `fresh` `true`, each job's driver part
 * fitting the driver,
 * the app's folder an existing folder, and no cockpit opened beyond
 * loopback with a driver, or a job, whose sessions are open (their network,
 * or their unasked writes) and the app did not accept it. An option or a job's field that a later version
 * takes is refused rather than silently ignored.
 *
 * @param given - What the app gave, unchecked: an app in JavaScript gives anything.
 * @returns The options, the app's folder absolute, the access options with
 * their values.
 * @throws `CockpitError` `invalid-options` with every issue found.
 */
export async function checkCockpitOptions(given: unknown): Promise<CheckedCockpitOptions> {
  if (typeof given !== 'object' || given === null) {
    throw invalidOptions([{ path: [], message: 'Expected the options, an object.' }]);
  }
  const parsed = options.safeParse(given);
  const issues = [
    ...unknownNames(given, OPTION_NAMES, [], 'Not an option of this version of the cockpit.'),
    ...unknownLimits((given as { assignments?: unknown }).assignments),
    ...jobIssues((given as { jobs?: unknown }).jobs),
    ...(parsed.success ? [] : issuesOf(parsed.error.issues)),
    ...channelOptionIssues(given as CheckedCockpitOptions, parsed.success),
  ];
  if (!parsed.success || issues.length > 0) throw invalidOptions(issues);
  const checked = given as CheckedCockpitOptions;
  const jobsIssues = [
    ...jobsDefinitionIssues(checked),
    ...openNetworkIssues(checked),
    ...jobsPartIssues(checked),
  ];
  if (jobsIssues.length > 0) throw invalidOptions(jobsIssues);
  const directory = resolve(checked.directory);
  if (!(await isFolder(directory))) {
    throw invalidOptions([{ path: ['directory'], message: `No folder at ${directory}.` }]);
  }
  const idleTimeoutMs = idleTimeoutMsOf(parsed.data.idleTimeout);
  return {
    ...checked,
    directory,
    origins: checked.origins ?? [],
    terminal: checked.terminal ?? 'on',
    ports: checked.port === undefined ? [] : [checked.port].flat(),
    hiddenEnv: checked.hiddenEnv ?? [],
    elicitations: checked.elicitations ?? 'terminal',
    assignmentLimits: assignmentLimitsOf(parsed.data.assignments),
    ...(idleTimeoutMs === undefined ? {} : { idleTimeoutMs }),
  };
}

/**
 * The issues of the channel option: its declaration's, by the runtime's
 * own rules, each path under `channel`; then, only for a declaration with
 * none and options of the right shape, the driver's of the app's name and
 * the messages' full tool names.
 */
function channelOptionIssues(given: CheckedCockpitOptions, shaped: boolean): Issue[] {
  if (given.channel === undefined) return [];
  const declared = declarationIssues(given.channel).map(({ path, message }) => ({
    path: ['channel', ...path],
    message,
  }));
  if (declared.length > 0 || !shaped) return declared;
  return given.driver.channelIssues(given.name, toolNamesOf(given.channel));
}

/** The checked limits of the assignment loop, as the runtime names them: those the app gave. */
function assignmentLimitsOf(
  parsed: z.infer<typeof assignments> | undefined,
): CheckedCockpitOptions['assignmentLimits'] {
  const { lineLimit, grace, silenceLimit } = parsed ?? {};
  return {
    ...(lineLimit === undefined ? {} : { lineLimit }),
    ...(grace === undefined ? {} : { graceMs: grace }),
    ...(silenceLimit === undefined ? {} : { silenceLimitMs: silenceLimit }),
  };
}

/** A checked idle timeout's milliseconds: the default when left out, none when off. */
function idleTimeoutMsOf(parsed: number | false | undefined): number | undefined {
  if (parsed === false) return undefined;
  return parsed ?? DEFAULT_IDLE_TIMEOUT_MS;
}

/**
 * Refuses a cockpit opened beyond loopback whose driver's sessions act
 * beyond its lines without asking — their network, or their file tools'
 * writes: they could read a token that works from afar. The app accepts it
 * in the driver's options.
 */
function openNetworkIssues({ authorize, driver }: CheckedCockpitOptions): Issue[] {
  const refusal = openNetworkRefusal(authorize, driver.networkOf());
  if (refusal === undefined) return [];
  return [
    {
      path: ['driver'],
      message: `The cockpit is opened beyond loopback (authorize), and the driver's sessions act beyond the cockpit's lines without asking the person. ${refusal}`,
    },
  ];
}

/** Each job's definition issues, their paths from the options. */
function jobsDefinitionIssues(options: CheckedCockpitOptions): Issue[] {
  return options.jobs.flatMap((job, index) =>
    jobDefinitionIssues(job).map(({ path, message }) => ({
      path: ['jobs', index, ...path],
      message,
    })),
  );
}

/** Each job's part issues, their paths from the options. */
function jobsPartIssues(options: CheckedCockpitOptions): Issue[] {
  return options.jobs.flatMap((job, index) =>
    jobPartIssues(options, job).map(({ path, message }) => ({
      path: ['jobs', index, ...path],
      message,
    })),
  );
}

/**
 * Checks a job's driver part, as the cockpit launches it: the driver's
 * check of its shape, then how far its sessions act unasked — refused, as
 * the driver's own options are, when the cockpit is opened beyond loopback
 * and the app did not accept it.
 *
 * @param options - The cockpit's options: its driver and its `authorize`.
 * @param job - The job, its `driver` unchecked.
 * @returns Every issue found, each path from the job; none for a job with
 * no part.
 */
export function jobPartIssues(
  { authorize, driver }: Pick<CockpitOptions, 'authorize' | 'driver'>,
  job: Pick<Job, 'id' | 'driver'>,
): Issue[] {
  if (job.driver === undefined) return [];
  const shape = driver
    .checkPart(job.driver)
    .map(({ path, message }) => ({ path: ['driver', ...path], message }));
  if (shape.length > 0) return shape;
  const refusal = openNetworkRefusal(authorize, driver.networkOf(job.driver));
  if (refusal === undefined) return [];
  return [
    {
      path: ['driver'],
      message: `The cockpit is opened beyond loopback (authorize), and the sessions of the job ${JSON.stringify(job.id)} act beyond the cockpit's lines without asking the person. ${refusal}`,
    },
  ];
}

/**
 * Why a cockpit opened beyond loopback must not have sessions of this
 * reach, launched or moved there: the driver's reason, when it is open and
 * not accepted.
 *
 * @param authorize - The cockpit's `authorize`: none on loopback alone.
 * @param network - The sessions' reach, as the driver tells it.
 * @returns The reason, or none when the reach is allowed.
 */
export function openNetworkRefusal(
  authorize: CockpitOptions['authorize'],
  network: SessionNetwork,
): string | undefined {
  if (authorize === undefined || network.reach === 'confined' || network.accepted) return undefined;
  return network.reason;
}

/** The issues of the jobs beyond their schema: fields of a later version, ids given twice. */
function jobIssues(jobs: unknown): Issue[] {
  if (!Array.isArray(jobs)) return [];
  const seen = new Set<unknown>();
  return jobs.flatMap((each: unknown, index) => {
    if (typeof each !== 'object' || each === null) return [];
    const { id } = each as { id?: unknown };
    const twice = seen.has(id)
      ? [{ path: ['jobs', index, 'id'], message: `Another job has the id ${JSON.stringify(id)}.` }]
      : [];
    seen.add(id);
    return [
      ...unknownNames(
        each,
        JOB_FIELDS,
        ['jobs', index],
        'Not a job field of this version of the cockpit.',
      ),
      ...twice,
    ];
  });
}

function unknownNames(
  value: object,
  known: readonly string[],
  path: readonly (string | number)[],
  message: string,
): Issue[] {
  return Object.keys(value)
    .filter((name) => !known.includes(name))
    .map((name) => ({ path: [...path, name], message }));
}

/** The names among the assignment loop's limits this version does not take; none for what is no object. */
function unknownLimits(given: unknown): Issue[] {
  if (typeof given !== 'object' || given === null) return [];
  return unknownNames(
    given,
    ASSIGNMENT_LIMIT_NAMES,
    ['assignments'],
    'Not a limit of the assignment loop in this version of the cockpit.',
  );
}

async function isFolder(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

function invalidOptions(issues: readonly Issue[]): CockpitError<'invalid-options'> {
  return new CockpitError('invalid-options', "The cockpit's options do not fit.", { issues });
}
