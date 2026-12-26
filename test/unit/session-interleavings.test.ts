/**
 * Random interleavings of what an app, its agents, a person and time do to
 * the sessions, against the sessions core and the units of work on their
 * test doubles, with fake timers. Whatever the order, once time has passed
 * every bound and every agent has exited: no session is left between two
 * phases, every call settled, each session's end was told once, nothing
 * was typed into a session after the cockpit asked it to end, no key
 * pressed into it once an end was asked but that end's interrupt's (no
 * withdrawn prompt cleared, no first prompt typed), no
 * interrupt, an end's own among them, pressed its keys twice, nor resolved
 * `interrupted` on a session not `idle`, a key removed and not run since
 * is unknown, with no record, and nothing of a removed record — its
 * conversations, its history — comes back into the key's record when it
 * is run again, and no session was ended for idleness while a terminal
 * was attached to it, a background task ran in it, or it was not `idle`
 * since the timeout or longer, as its end began. The agent's asks: each
 * settled once and told once, a session `waiting` exactly while it lists
 * an ask still pending (and listing every one), no hook held once its ask
 * settled or its session ended (but those an interrupt's reply settled,
 * until that interrupt is over), every answer resolved or refused for a
 * reason the app is told, an answer to an ask settled before refused
 * `already-settled` with what settled it, and no key pressed into a
 * session while an ask the app can answer is pending in it, but the one
 * press of the interrupt's keys an interrupt makes once its reply went
 * unconfirmed (a Yes in the terminal had left that hook unread) or when
 * the oldest held ask it found takes no reply (a request no reply
 * interrupts, which keys stop); and no interrupt's reply written to a
 * hook whose ask takes none. An MCP server's input requests: held under
 * `elicitations: 'app'` and never under `'terminal'`; no hook of an ask
 * with a closing reply let go with `{}`, each replied to once at most; an
 * interrupt over a form shown in the terminal presses the terminal's keys
 * once, then the busy keys at most once, and those only after a word that
 * the form closed or its bound; and a settlement carries an answer only
 * when a person answered in the terminal.
 *
 * A background task's asks, routed by the terminals attached and handed to
 * one that attaches: (I1) none settled by the session's own turn's end,
 * batch end or interrupt; (I2) no task's hook written an interrupt's
 * reply; (I3) no key pressed into a session while a task's ask answerable
 * in the terminal only is pending in it; (I4) a hook handed to the
 * terminal released `{}` once and never written a reply; (I5) an ask's
 * `answerable` changed at most once, only from `app` to `terminal`, only
 * for a task's ask, never while an interrupt of its session is under way;
 * (I6) a session `waiting` exactly while it lists a pending ask, and,
 * once a task's ask settled, never `busy` when its own turn was over (its
 * hooks told it ended or interrupted, or it was listed `idle` as the task
 * asked) and has not moved since; (I7) an interrupt resolved
 * `interrupted` only in a state its session was listed in while it ran
 * (`idle`, or `waiting` on tasks' asks alone), and `waiting` only once its
 * own turn was seen over beneath (its hooks, its prompt withdrawn, or
 * listed `idle`); (I8) a session counted for its terminals by the attach
 * watch only while it holds a task's ask for the app; (I9) no task's ask
 * answerable in the terminal (opened so, or handed over) while a key of
 * its session is being pressed. The rule "no key
 * while an ask the app can answer is pending" holds for the session's own
 * asks, and "no hook with a closing reply let go" but for a hand-over to
 * the terminal.
 *
 * The activity of every key is followed from the open: (A1) each key's
 * events come in cursor order, and a key never removed was given exactly
 * what its buffer holds; (A2) a prompt the app sent and the agent took is
 * told `app`, one typed in the terminal never; (A3) a marker or a text
 * read from the record is told in its own turn, and no marker closes a
 * newer turn: every other event of a turn open carries it; (A4) a follow
 * opened once a key is removed holds nothing of before; (A5) once drained,
 * nothing is held back, and every prompt taken was told once; (A6) no
 * event carries a turn of an earlier session of its key, and no task's
 * finish names a task started in one; (A7) each key's places in the
 * agent's record never go back, the conversations in the order the key
 * worked in them, a conversation's head before any entry of it; (A8) each
 * move of a key to a new conversation (a launch in a new one whose agent
 * reported, the agent's own move) is told once, by a `conversation-began`
 * with the launch's reason (`cleared` for the agent's own), and an event's
 * conversation changes only at one; (E1) once drained,
 * a key never removed holds in its record every turn told `app`, once
 * each, and a removed key none told before its removal.
 *
 * The app's server restarts under its live sessions: the cockpit closes,
 * the sessions go on in the host, and a new cockpit takes back each one it
 * finds, its state rebuilt from what its agent recorded, read late or
 * early against what the agent does meanwhile; the app calls the new one
 * only once it opened. Every rule above holds over restarts, each counted
 * from the cockpit that opened last, and: (R-a) nothing of a key is told
 * between a restart and its rebuilt course, and its first state told after
 * the restart is that course; (R-b) every hook its agent sent while it was
 * taken back is told after the course, in the order sent, every prompt
 * taken told once; (R-c) no ask is open whose hook was closed while its
 * session was taken back; (R-d) no key is written into a session being
 * taken back; (R-e) once drained, no session is still being taken back;
 * (R-f) a session whose agent reports to another address than the new
 * cockpit's, or that left no launch, ends `unobservable`; (R-g) a found
 * session whose record holds one call of its own open behind a dialog
 * lists one ask of it, answerable in the terminal only (none for an MCP
 * tool's call), no call has two asks pending, and no ask taken back stays
 * pending once its call ended in the record; (R-h) each of the channel's
 * calls open in the record of a found session is settled `lost` by the new
 * cockpit under the id the app was given, once per cockpit, no other
 * request is, and every answer to it after is refused (`unknown-id` or
 * `already-settled`); a session the new cockpit missed as it started is
 * listed ended, hears nothing, and is taken back by the next operation on
 * its key under the same rules, counted from then; a call recorded after the new cockpit began is on
 * its way to it, and not lost; (R-i) a session lists a request settled `lost` only
 * while its call is open in the record. The agent records its calls, the
 * channel's among them, and their ends; its record may lag a dialog it
 * shows, a reading then read again.
 *
 * The assignment loop, through the channel's public members: the agent
 * waits for work (its own call or a background task's), the app hands it
 * assignments and cancels them, the agent returns one, says it cannot be
 * done, names another id or returns a result that does not fit; and the
 * app's handler re-enters the cockpit when a command armed it: told of an
 * assignment, it cancels one or hands another, there and then, or starts a
 * follower; and a follower started late re-enters it at the first record it
 * is given, one that stood as it began or one told since; and a follower of
 * the requests started late cancels the assignment the first request it is
 * given was made within. (W1) a live
 * session lists `next-assignment` exactly while its agent's presence is
 * `waiting`, read at every list told and once each command ran, but for a
 * session being taken back; (W2) every assignment a cockpit told `queued`
 * or `taken` is told settled exactly once by that cockpit before its agent
 * is signalled, killed or gone, unless that cockpit closed first; (W3) no
 * key is pressed into a session while it lists `next-assignment`, but an
 * interrupt's one press, and none for a task's waiting call over an own
 * turn that is over; (W4) a found session lists no `next-assignment` for a
 * waiting call open since before the cockpit's start, and no request is
 * listed nor told `lost` for a call of a tool of the loop; (W5) every
 * `assign` and every `cancel` the app made resolved, or was refused for a
 * reason the app is told: `invalid-input` exactly for an input that does
 * not fit, else `agent-absent` or `line-full`; `unknown-id` only for an id
 * this cockpit never issued; (W6) every follower of a cockpit (two of the
 * assignment's message, and the wire's watch) is told the same sequence
 * for each assignment: `queued` any number of times at falling places,
 * then `taken` at most once, then one settlement, nothing after, and no
 * record twice; one started late is told the end of that sequence, for
 * each assignment open as it began and each handed since; (W7) a follower
 * of the requests started late is given each request open as it began and
 * each opened since, once, then told it settled, once.
 *
 * What it tries is said in `test/support/generated-tests.ts`: a fixed seed,
 * unless its variables name another. A failure prints the shrunk sequence
 * and the command that replays it.
 * A feature that adds an event adds its command to {@link COMMANDS}.
 */

import { isDeepStrictEqual } from 'node:util';
import fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { assignment, defineChannel } from '../../src/channel/index.ts';
import { type Activity, createActivity } from '../../src/server/activity/activity.ts';
import { ACTIVITY_RECORD_WAIT_MS } from '../../src/server/activity/order.ts';
import type { HeldHook } from '../../src/server/agent-listener/agent-listener.ts';
import type { Asks } from '../../src/server/asks/asks.ts';
import type {
  DriverEvent,
  HookOutcome,
  OpenCall,
  RecordAnchor,
  RecordStanding,
} from '../../src/server/driver.ts';
import { SessionHostError } from '../../src/server/session-host/session-host-error.ts';
import { ATTACH_INTERVAL_MS } from '../../src/server/sessions/attach-watch.ts';
import type { JobRuns } from '../../src/server/sessions/job-runs.ts';
import {
  type FoundSession,
  findLiveSession,
  findLiveSessions,
} from '../../src/server/sessions/live-sessions.ts';
import { requestIdOf } from '../../src/server/sessions/request-ids.ts';
import {
  createSessionChannels,
  type SessionChannels,
} from '../../src/server/sessions/session-channels.ts';
import {
  createSessions,
  INPUT_BOX_BOUND_MS,
  LIVENESS_INTERVAL_MS,
  PROMPT_BOUND_MS,
  RECORD_LAG_BOUND_MS,
  type Sessions,
  SessionsClosedError,
} from '../../src/server/sessions/sessions.ts';
import { START_DEADLINE_MS } from '../../src/server/sessions/start-up-watch.ts';
import { openUnitsOfWork, type UnitsOfWork } from '../../src/server/sessions/units-of-work.ts';
import type { UnitRecord } from '../../src/server/state/records.ts';
import { createTerminalHolds, type TerminalHolds } from '../../src/server/terminal-hold.ts';
import type { LiveActivityEvent } from '../../src/shared/activity.ts';
import type { Ask } from '../../src/shared/ask.ts';
import type {
  CancelResult,
  ChannelAssignment,
  ChannelPresence,
  ChannelSettled,
} from '../../src/shared/channel.ts';
import { CockpitError, isCockpitError } from '../../src/shared/cockpit-error.ts';
import type { Session } from '../../src/shared/session.ts';
import { HOUSE } from '../support/channel-client.ts';
import {
  callInMemory,
  cancelInMemory,
  type InMemoryExchange,
} from '../support/channel-in-memory.ts';
import { DRIVER_DEFAULTS } from '../support/driver-defaults.ts';
import { checkGenerated, GENERATED_TESTS, runOf, timeoutOf } from '../support/generated-tests.ts';
import {
  ASK_BY_KEYS_PATH,
  ASK_PATH,
  ASKED_IN_TERMINAL_PATH,
  askSettledPath,
  CALL_ENDED_PATH,
  CALL_FINISHED_PATH,
  CONVERSATION_PATH,
  createFakeHolds,
  createFakeHost,
  createMemoryRecords,
  createRecordingHookAccess,
  createStubDriver,
  createTestAsks,
  ELICITED_PATH,
  type FakeHeldHook,
  type FakeHolds,
  type FakeHost,
  type MemoryRecords,
  PROMPT_PATH,
  type RecordingHookAccess,
  type StubDriver,
  type StubFolders,
  type StubSettling,
  stubFolders,
  stubScreen,
  TOOL_RAN_PATH,
  TURN_PROMPT_PATH,
  TYPING_PATIENCE_MS,
  taskAskPath,
  taskBatchEndedPath,
  taskCallStartedPath,
  taskElicitedPath,
  turnPromptPath,
  withdrawnScreen,
} from '../support/sessions-doubles.ts';

const T0 = new Date('2026-11-27T10:00:00.000Z');
const APP = '/apps/demo';
const FILES = ['a', 'b', 'c'] as const;
type File = (typeof FILES)[number];
const KEYS = FILES.map(keyOf);
/** A prompt longer than the stub's command line takes: typed once the agent is ready. */
const LONG_PROMPT = `Explain everything, at length: ${'every part. '.repeat(4)}`;

/** A prompt a person types in the terminal: the cockpit never sends it. */
const TERMINAL_PROMPT = 'Typed in the terminal.';

/** The prompt of a turn the agent begins itself, a background task's notification. */
const AGENTS_NOTIFICATION = '<task-notification>\n<task-id>a1</task-id>\n</task-notification>';

/** The entries of an agent's record the world's agents reach. */
type RecordedEntry = 'prompt' | 'call' | 'result' | 'turnEnd' | 'compaction' | 'notification';
/** The longest prompt the stub driver passes on the command line. */
const COMMAND_LINE_LIMIT = 40;
/** Longer than any bound of the core, of the driver's end, and of the stub's typing. */
const PAST_EVERY_BOUND_MS =
  START_DEADLINE_MS +
  INPUT_BOX_BOUND_MS +
  PROMPT_BOUND_MS +
  TYPING_PATIENCE_MS +
  DRIVER_DEFAULTS.ending.boundMs +
  DRIVER_DEFAULTS.interrupting.boundMs +
  RECORD_LAG_BOUND_MS +
  2 * LIVENESS_INTERVAL_MS;
/** How long the drain lets time pass: every bound, for each of a few launches queued one after another. */
const DRAIN_MS = 3 * PAST_EVERY_BOUND_MS;
/** How often the drain makes every agent exit: within the liveness watch's interval. */
const DRAIN_STEP_MS = LIVENESS_INTERVAL_MS / 2;

/** The background tasks whose asks the world's agents raise: `a1` is the one the stub's turn ends list. */
const TASKS = ['a1', 'b2'] as const;
type Task = (typeof TASKS)[number];

/** The own turn's events that settle no background task's ask, as hook paths. */
const OWN_TURN_ENDS: readonly string[] = ['/turn-ended', '/batch-ended', '/turn-failed'];

/** How long a start that fails takes before it fails: one of the commands' ticks. */
const LAUNCH_FAILS_AFTER_MS = 200;

/** The stub driver's interrupt keys, as a write of them reads. */
const INTERRUPT_KEYS = DRIVER_DEFAULTS.interrupting.busy.keys.join(' ');

/** The keys the world's driver presses for an ask answerable in the terminal only: told apart from the busy keys. */
const TERMINAL_ASK_KEYS = ['C-['];

/** The start of the path of the driver's word on how an ask ended. */
const ASK_SETTLED_PREFIX = askSettledPath('', 'cancelled').split(':')[0] ?? '';

/** The terminal's keys, as a write of them reads. */
const TERMINAL_KEYS = TERMINAL_ASK_KEYS.join(' ');

/** How long an interrupt waits for a word that a form shown in the terminal closed. */
const INTERRUPT_BOUND_MS = DRIVER_DEFAULTS.interrupting.boundMs;

/** The stub driver's reply that stops a turn holding an ask the app can answer. */
const INTERRUPT_REPLY = DRIVER_DEFAULTS.interrupting.appAsk.reply;

/** Waits on the fake clock: a double's call that takes time. */
function elapsed(ms: number): Promise<void> {
  return ms === 0 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, ms));
}

function keyOf(file: File): string {
  return `explain-${file}`;
}

/**
 * What a run's options vary: the cap, the idle timeout, whether an agent
 * exits when it is signalled, whether an Esc puts the prompt back into the
 * input box, as an agent that had not begun on it does, and how long the
 * host takes to kill a
 * session or count its terminals, and the driver to tell whether a
 * conversation can resume.
 */
interface Setting {
  readonly maxSessions: number | undefined;
  readonly idleTimeoutMs: number | undefined;
  readonly exitOnSignal: boolean;
  readonly escWithdraws: boolean;
  readonly slowness: Slowness;
  /** Whether an MCP server's input requests are held for the app or let go to the terminal. */
  readonly elicitations: 'terminal' | 'app';
  /**
   * Where a restarted cockpit's agent listener is: at the address the
   * earlier one had, or at another, so that every session it finds reports
   * to an address lost.
   */
  readonly listenerAfterRestart: 'same-address' | 'another-address';
}

/** How long a call to a double takes, in milliseconds of the fake clock. */
interface Slowness {
  readonly kill: number;
  readonly count: number;
  readonly resume: number;
}

/** Nothing is modelled: the properties are checked on the real core once the commands ran. */
type Model = object;

/** A call made of the core or the units of work, and whether it settled. */
interface Call {
  readonly label: string;
  settled: boolean;
  /** What it rejected with, when it did. */
  failure?: unknown;
}

/** Why an answer may be refused: each a refusal the app is told. */
const ANSWER_REFUSALS: readonly string[] = [
  'unknown-id',
  'already-settled',
  'terminal-only',
  'invalid-answer',
];

/** The answers an app gives: each kind of answer, one that fits no ask, and one to an id never opened. */
type AnswerGiven = 'allow' | 'remember' | 'deny' | 'invalid' | 'unknown-id';

const ANSWERS: Readonly<Record<Exclude<AnswerGiven, 'unknown-id'>, unknown>> = {
  allow: { allow: true },
  remember: { allow: true, remember: 'session' },
  deny: { allow: false, message: 'Not that.' },
  invalid: { allow: 'yes' },
};

/** The answers an app gives an input request, of the same kinds. */
const INPUT_ANSWERS: Readonly<Record<Exclude<AnswerGiven, 'unknown-id'>, unknown>> = {
  allow: { action: 'accept', values: { roof: 'flat' } },
  remember: { action: 'accept', values: { roof: 'pitched' } },
  deny: { action: 'decline' },
  invalid: { action: 'accept', values: { roof: 'domed' } },
};

/** The call a stub ask is about, as its content names it. */
function refOf(ask: Ask): string {
  if (ask.kind === 'input') return ask.message.replace(/^Which roof, for (.*)\?$/, '$1');
  const command = ask.kind === 'permission' ? ask.input.command : undefined;
  return String(command).replace(/^touch /, '');
}

/** A call of the agent's to the channel, as the world made it. */
interface MadeCall {
  readonly key: string;
  readonly token: string;
  readonly message: string;
  readonly arguments: unknown;
  readonly rpcId: number;
  readonly ref: string;
  /** The background task that made it; none for the session's own call. */
  readonly task: string | undefined;
  readonly exchange: InMemoryExchange;
  /** How many times the key's channel had closed when the call was made. */
  readonly closuresBefore: number;
  /** Whether its body is held back, to be sent by a later command. */
  held: boolean;
}

/** The answers an app gives a request: one that fits, one that does not. */
const REQUEST_ANSWERS = { fits: { approved: true }, misfit: { approved: 'yes' } } as const;

/** The world's declaration: the house's notice and request, and one assignment. */
const HOUSE_WITH_WORK = defineChannel({
  ...HOUSE,
  check: assignment({
    description: 'Check a claim about the house.',
    input: z.object({ claim: z.string() }),
    output: z.object({ holds: z.boolean() }),
  }),
});

/** The tool an agent waits for its next assignment on. */
const NEXT_ASSIGNMENT = 'next_assignment';
/** The tool that returns the result of a `check`. */
const RETURN_CHECK = 'return_check';
/** The tool that says an assignment cannot be done. */
const FAIL_ASSIGNMENT = 'fail_assignment';
/** The tools of the assignment loop, as the world's declaration serves them. */
const LOOP_TOOLS: readonly string[] = [NEXT_ASSIGNMENT, RETURN_CHECK, FAIL_ASSIGNMENT];

/** What a channel call of the world's agents calls: a message of the house's, or a tool of the loop. */
type CalledTool =
  | 'awaitReview'
  | 'publishModel'
  | typeof NEXT_ASSIGNMENT
  | typeof RETURN_CHECK
  | typeof FAIL_ASSIGNMENT;

/** The inputs an app hands with an assignment: one that fits, one that does not. */
const ASSIGNMENT_INPUTS = { fits: { claim: 'Two floors.' }, misfit: { claim: 2 } } as const;

/** The results an agent returns: one that fits the assignment's output, one that does not. */
const RESULTS = { fits: { holds: true }, misfit: { holds: 'yes' } } as const;

/** An id no cockpit ever issued. */
const NO_SUCH_ASSIGNMENT = 'no-such-assignment';

/** The loop's limits in the world: a line and bounds short enough for the commands to reach. */
const LOOP_LIMITS = { lineLimit: 2, graceMs: 1_000, silenceLimitMs: 5_000 } as const;

/** The states that settle an assignment. */
const SETTLED_STATES: readonly string[] = ['done', 'failed', 'cancelled', 'lost'];

/** Who is told of a cockpit's assignments: two followers of the message, and the wire's watch. */
const FOLLOWERS = ['first', 'second', 'wire'] as const;
/** One of them, or a follower of the message started late. */
type Follower = (typeof FOLLOWERS)[number] | `late ${number}`;

/** What a follower does of the loop, once, from inside its handler as it is told of an assignment. */
type LoopAct =
  | { readonly act: 'cancel'; readonly which: 'same' | 'newest-open' | number }
  | { readonly act: 'assign'; readonly key: string };

/** What the app's first follower does so, once armed: an act of the loop, or a late follower started, itself armed. */
type Reentry = LoopAct | { readonly act: 'follow'; readonly then: LoopAct };

/** One telling of an assignment to a follower: its state, and its place while queued. */
interface Telling {
  readonly state: ChannelAssignment['state'];
  readonly place: number | undefined;
  readonly record: ChannelAssignment;
}

/** Whether a tool is one of the assignment loop's. */
function isLoopTool(tool: string | undefined): boolean {
  return tool !== undefined && LOOP_TOOLS.includes(tool);
}

/** What a cockpit's channel watch shares with the watches of the cockpits before and after it. */
interface AcrossRestarts {
  /** The next JSON-RPC id of an agent's call: no two calls share one, nor their own ids, whichever cockpit they reach. */
  nextRpcId(): number;
  /** The requests the app was told opened by the cockpits before this one: it may answer any. */
  earlierRequests(): readonly string[];
  /** Told each request the cockpit settles `lost`, as it is told. */
  lostTold(settled: ChannelSettled): void;
  /** Whether a cockpit, this one or one before, settled the request `lost`. */
  settledLostEver(id: string): boolean;
  /** Notes a breach of R-h. */
  breach(what: string): void;
  /** Told each id a cockpit issued for an assignment, once: the app may cancel any, the agent name any. */
  assignmentIssued(id: string): void;
  /** Every id issued for an assignment, by this cockpit or one before it. */
  assignmentsEver(): readonly string[];
  /** Told the assignment a key's agent was handed, as its cockpit told it taken. */
  handed(key: string, id: string): void;
  /** Whether the key's session is being taken back by the cockpit open now. */
  isTakenBack(key: string): boolean;
  /** Notes a breach of W1–W7. */
  loopBreach(what: string): void;
}

/** Whether a session lists the entry of an agent that waits for its next assignment. */
function listsWork(session: Session | undefined): boolean {
  return (
    session?.state === 'waiting' && session.pending.some((each) => each.kind === 'next-assignment')
  );
}

/**
 * The channel as the world drives it: the agent's calls made in memory, the
 * app's answers, the assignments it hands and cancels, and what the
 * properties M1–M7 and W1–W7 look at.
 */
class ChannelWatch {
  /** Each breach of M1–M7: `M<n> <what>`, in a list every cockpit's watch adds to. */
  readonly breaches: string[];
  readonly #channels: SessionChannels;
  readonly #hooks: RecordingHookAccess;
  readonly #sessions: () => Sessions;
  readonly #calls: MadeCall[] = [];
  /** Every request told opened, in order: its id and key. */
  readonly #opened: { readonly id: string; readonly key: string }[] = [];
  /** The requests of background tasks. */
  readonly taskRequests = new Set<string>();
  /** What settled each request, as it was told, and how many times it was told. */
  readonly #settledBy = new Map<string, ChannelSettled['by']>();
  readonly #settledTold = new Map<string, number>();
  /** The keys whose launch's channel is closed now, as the world saw the core close it. */
  readonly #closed = new Set<string>();
  /** How many times each key's channel was seen to close. */
  readonly #closures = new Map<string, number>();
  /** The calls that must be refused 401 once the runtime read their token (M7). */
  readonly #mustBeRefused: { readonly made: MadeCall; readonly why: string }[] = [];
  readonly #restarts: AcrossRestarts;
  /** What each follower was told of each assignment, in order, by id. */
  readonly #tellings = new Map<Follower, Map<string, Telling[]>>(
    FOLLOWERS.map((each) => [each, new Map()]),
  );
  /** The followers started late, in the order they began. */
  readonly #late: Follower[] = [];
  /** The requests each follower of them started late was given, by id: `opened`, then what settled it. */
  readonly #lateRequests: Map<string, string>[] = [];
  /** The key of each assignment this cockpit issued, by id, in the order issued. */
  readonly #issued = new Map<string, string>();
  /** The assignments whose followers were seen to disagree: each noted once. */
  readonly #disagreed = new Set<string>();
  /** The presence the app was last told of each key's agent. */
  readonly #presenceTold = new Map<string, ChannelPresence['state']>();
  /** What the first follower does from inside its handler at its next telling, once armed. */
  #armed: Reentry | undefined;
  /** The app's calls of `assign` and `cancel` not yet settled, by label. */
  readonly #appCallsOut = new Set<string>();
  /** How many of them the app made. */
  #appCalls = 0;

  /** Whether the cockpit closed: from then on nobody is told, and nothing is checked. */
  readonly #isClosed: () => boolean;
  /**
   * Told the key of each request as it is told opened, and whether it is a
   * background task's: its session listed it in the step before, when the
   * world could not yet tell whose it is. Told the same of a waiting call of
   * the session's own as its session lists it.
   */
  readonly #requestOpened: (key: string, ofATask: boolean) => void;

  constructor(
    channels: SessionChannels,
    hooks: RecordingHookAccess,
    sessions: () => Sessions,
    isClosed: () => boolean,
    requestOpened: (key: string, ofATask: boolean) => void,
    breaches: string[],
    restarts: AcrossRestarts,
  ) {
    this.breaches = breaches;
    this.#restarts = restarts;
    this.#channels = channels;
    this.#hooks = hooks;
    this.#sessions = sessions;
    this.#isClosed = isClosed;
    this.#requestOpened = requestOpened;
    channels.on('awaitReview', (call) => {
      const key = call.session?.key ?? '';
      if (this.#opened.some(({ id }) => id === call.id))
        this.breaches.push(`M3 opened again ${call.id}`);
      if (this.#settledBy.has(call.id)) this.breaches.push(`M3 opened once settled ${call.id}`);
      if (this.#closed.has(key))
        this.breaches.push(`M1 ${key} ${call.id} told on a closed channel`);
      this.#opened.push({ id: call.id, key });
      if (call.task !== undefined) this.taskRequests.add(call.id);
      this.#requestOpened(key, call.task !== undefined);
    });
    channels.on('publishModel', (call) => {
      const key = call.session?.key ?? '';
      if (this.#closed.has(key)) this.breaches.push(`M1 ${key} notice told on a closed channel`);
    });
    channels.follow(
      'awaitReview',
      () => {},
      (settled) => {
        const { id, by } = settled;
        const told = (this.#settledTold.get(id) ?? 0) + 1;
        this.#settledTold.set(id, told);
        this.#settledBy.set(id, by);
        if (told > 1) this.breaches.push(`M3 told again ${id}`);
        if (settled.by === 'lost') this.#restarts.lostTold(settled);
      },
    );
    for (const follower of ['first', 'second'] as const) {
      channels.followAssignments('check', (told) => this.#toldAssignment(follower, told));
    }
    channels.watch({
      call: () => {},
      settled: () => {},
      assignment: (told) => this.#toldAssignment('wire', told),
      presence: () => {},
    });
    channels.followPresence((presence) => {
      const key = presence.session?.key;
      if (key === undefined || this.#isClosed()) return;
      this.#presenceTold.set(key, presence.state);
      // A waiting call of the session's own: its own turn goes on, as for a request of its own.
      // Noted as the call comes, as a request is, not as the session lists it: one taken back
      // lists it only once live, after hooks that came later.
      if (presence.state === 'waiting' && !this.waitsForWorkAsATask(key)) {
        this.#requestOpened(key, false);
      }
    });
  }

  /**
   * A follower is told of an assignment: checked as W6 says, each follower
   * by what it was told before. The first follower's tellings are the
   * app's knowledge: the ids issued, what each agent was handed; and its
   * handler re-enters the cockpit when a command armed it.
   */
  #toldAssignment(follower: Follower, told: ChannelAssignment): void {
    if (this.#isClosed()) return;
    const of = this.#tellings.get(follower) ?? new Map<string, Telling[]>();
    const before = of.get(told.id) ?? [];
    const last = before.at(-1);
    const place = told.state === 'queued' ? told.place : undefined;
    const what = `${follower} told ${told.id} ${told.state}${place === undefined ? '' : ` at ${place}`}`;
    if (before.some((each) => each.record === told)) this.#breach(`W6 ${what}, a record given it`);
    if (last === undefined && SETTLED_STATES.includes(told.state)) {
      this.#breach(`W6 ${what}, never told open`);
    } else if (last !== undefined && SETTLED_STATES.includes(last.state)) {
      this.#breach(`W6 ${what} once ${last.state}`);
    } else if (told.state === 'queued') {
      if (place === undefined || !Number.isInteger(place) || place < 1) {
        this.#breach(`W6 ${what}: no place in a line`);
      } else if (last?.state === 'taken') this.#breach(`W6 ${what} once taken`);
      else if (last?.place !== undefined && place >= last.place) {
        this.#breach(`W6 ${what} after place ${last.place}`);
      }
    } else if (told.state === 'taken' && last?.state === 'taken') {
      this.#breach(`W6 ${what} twice`);
    }
    of.set(told.id, [...before, { state: told.state, place, record: told }]);
    if (follower !== 'first') return;
    const key = told.session?.key ?? '';
    if (!this.#issued.has(told.id)) {
      this.#issued.set(told.id, key);
      this.#restarts.assignmentIssued(told.id);
    }
    if (told.state === 'taken') this.#restarts.handed(key, told.id);
    this.#reenter(told);
  }

  /** Arms the first follower: at its next telling, once, its handler cancels an assignment or hands one. */
  arm(reentry: Reentry): void {
    this.#armed = reentry;
  }

  /** The first follower's handler, armed, calls the cockpit from inside the telling under way. */
  #reenter(told: ChannelAssignment): void {
    const armed = this.#armed;
    if (armed === undefined) return;
    this.#armed = undefined;
    if (armed.act === 'follow') this.followLate(armed.then);
    else this.#act(armed, told);
  }

  /** A handler told of an assignment cancels one, or hands one, there and then. */
  #act(act: LoopAct, told: ChannelAssignment): void {
    if (act.act === 'assign') this.assign(act.key, 'fits');
    else if (act.which === 'same') this.#cancel(told.id);
    else if (act.which === 'newest-open') this.#cancel(this.#newestOpen() ?? told.id);
    else this.cancelAssignment(act.which);
  }

  /** The app starts one more follower, whose handler acts at the first record it is given. */
  followLate(then: LoopAct): void {
    const follower: Follower = `late ${this.#late.length + 1}`;
    this.#late.push(follower);
    this.#tellings.set(follower, new Map());
    let armed = true;
    this.#channels.followAssignments('check', (told) => {
      this.#toldAssignment(follower, told);
      if (!armed || this.#isClosed()) return;
      armed = false;
      this.#act(then, told);
    });
  }

  #breach(what: string): void {
    this.#restarts.loopBreach(what);
  }

  /** Notes a call of the app's to the loop, until it settles (W5). */
  #appCall(what: string): string {
    this.#appCalls += 1;
    const label = `${what} (${this.#appCalls})`;
    this.#appCallsOut.add(label);
    return label;
  }

  /** The state an assignment was told settled in, as the first follower was told; none while it is open, or unknown. */
  #settledStateOf(id: string): string | undefined {
    const last = this.#tellings.get('first')?.get(id)?.at(-1);
    return last !== undefined && SETTLED_STATES.includes(last.state) ? last.state : undefined;
  }

  /** The assignments of a key this cockpit issued and has not told settled, in the order issued. */
  #openAssignmentsOf(key: string): string[] {
    return [...this.#issued]
      .filter(([id, of]) => of === key && this.#settledStateOf(id) === undefined)
      .map(([id]) => id);
  }

  /** The assignment this cockpit issued last among those it has not told settled: one behind others, when a line stands. */
  #newestOpen(): string | undefined {
    return [...this.#issued.keys()].findLast((id) => this.#settledStateOf(id) === undefined);
  }

  /**
   * The app hands the key's agent an assignment, with an input that fits or
   * not: every outcome and every refusal the app is told is taken, checked
   * as W5 says.
   */
  assign(key: string, given: keyof typeof ASSIGNMENT_INPUTS): void {
    const label = this.#appCall(`assign ${key} ${given}`);
    this.#channels.assign({ key }, 'check', ASSIGNMENT_INPUTS[given]).then(
      (handed: ChannelAssignment) => {
        this.#appCallsOut.delete(label);
        if (given === 'misfit') this.#breach(`W5 ${label} taken, its input a misfit`);
        if (handed.state !== 'queued' && handed.state !== 'taken')
          this.#breach(`W5 ${label} resolved ${handed.state}`);
        if (this.#isClosed()) return;
        const tellings = this.#tellings.get('first')?.get(handed.id) ?? [];
        if (!tellings.some((each) => each.record === handed))
          this.#breach(`W5 ${label} resolved with a record its follower was not given`);
      },
      (refused: unknown) => {
        this.#appCallsOut.delete(label);
        if (this.#isClosed() && !(refused instanceof CockpitError)) return;
        const fine =
          given === 'misfit'
            ? isCockpitError(refused, 'invalid-input')
            : isCockpitError(refused, 'agent-absent') || isCockpitError(refused, 'line-full');
        if (!fine) this.#breach(`W5 ${label} refused ${String(refused)}`);
      },
    );
  }

  /**
   * The app cancels an assignment: one drawn from every id issued, by this
   * cockpit or one before it, or one never issued; checked as W5 says.
   */
  cancelAssignment(pick: number | 'none'): void {
    const ever = this.#restarts.assignmentsEver();
    this.#cancel(
      pick === 'none'
        ? NO_SUCH_ASSIGNMENT
        : (ever[pick % Math.max(ever.length, 1)] ?? NO_SUCH_ASSIGNMENT),
    );
  }

  /**
   * Cancels by id. A cancel that did it finds the assignment open and tells
   * it `cancelled`; one with nothing to do says the state its followers
   * are told (within a telling under way, maybe only once that telling is
   * over); `unknown-id` only for an id this cockpit never issued.
   */
  #cancel(id: string): void {
    const label = this.#appCall(`cancel ${id}`);
    const mine = this.#issued.has(id);
    const settledBefore = this.#settledStateOf(id);
    this.#channels.cancel(id).then(
      (result: CancelResult) => {
        this.#appCallsOut.delete(label);
        if (this.#isClosed()) return;
        const told = this.#settledStateOf(id);
        const fine =
          result.action === 'cancelled'
            ? settledBefore === undefined && result.state === 'cancelled' && told === 'cancelled'
            : result.action === 'nothing-to-cancel' && result.state === told;
        if (!mine || !fine) {
          this.#breach(
            `W5 ${label} resolved ${result.action} ${result.state}, told ${told ?? 'open'}${mine ? '' : ', never issued here'}`,
          );
        }
      },
      (refused: unknown) => {
        this.#appCallsOut.delete(label);
        if (this.#isClosed() && !(refused instanceof CockpitError)) return;
        if (!isCockpitError(refused, 'unknown-id') || mine)
          this.#breach(`W5 ${label} refused ${String(refused)}`);
      },
    );
  }

  /** The waiting call of the key's agent that its cockpit holds: made with its launch's token, sent whole, not ended. */
  #waitingCallOf(key: string): MadeCall | undefined {
    const token = this.#hooks.tokenOf(key);
    return this.#calls.find(
      (each) =>
        each.key === key &&
        each.token === token &&
        each.message === NEXT_ASSIGNMENT &&
        !each.held &&
        !each.exchange.ended &&
        each.exchange.status === 200,
    );
  }

  /** Whether the waiting call the key's agent holds is a background task's. */
  waitsForWorkAsATask(key: string): boolean {
    return this.#waitingCallOf(key)?.task !== undefined;
  }

  /** Whether the key's session lists `next-assignment` now. */
  listsWorkAwaited(key: string): boolean {
    return listsWork(this.#sessions().session(key));
  }

  /**
   * Checks W1 on a session: it lists `next-assignment` exactly while its
   * agent's presence is `waiting`.
   */
  #checkTheWait(session: Session, when: string): void {
    const lists = listsWork(session);
    const { state } = this.#channels.presence({ key: session.key });
    if (lists !== (state === 'waiting')) {
      this.#breach(
        `W1 ${session.key} ${lists ? 'lists' : 'does not list'} next-assignment, its agent ${state}, ${when}`,
      );
    }
  }

  /** The app starts one more follower of the requests: at the first it is given, it cancels the assignment that one was made within. */
  followRequestsLate(): void {
    const given = new Map<string, string>();
    const who = `W7 late follower ${this.#lateRequests.push(given)}`;
    let armed = true;
    this.#channels.follow(
      'awaitReview',
      ({ id, assignment }) => {
        if (given.has(id)) this.#breach(`${who} given ${id} again, ${given.get(id)}`);
        given.set(id, 'opened');
        if (!armed || this.#isClosed()) return;
        armed = false;
        if (assignment !== undefined) this.#cancel(assignment);
      },
      ({ id, by }) => {
        // One settled `lost` as its session is taken back was opened by no cockpit it follows.
        if (by === 'lost') return;
        if (given.get(id) !== 'opened')
          this.#breach(`${who} told ${id} ${by}, ${given.get(id) ?? 'never given it'}`);
        given.set(id, by);
      },
    );
  }

  /** Checks W7 once a command ran: what each late follower of the requests holds open is what is open. */
  #checkLateRequests(): void {
    const open = this.#channels
      .snapshot()
      .pending.filter(({ message }) => message === 'awaitReview')
      .map(({ id }) => id);
    this.#lateRequests.forEach((given, at) => {
      const held = [...given].filter(([, last]) => last === 'opened').map(([id]) => id);
      if (held.toSorted().join() !== open.toSorted().join())
        this.#breach(`W7 late follower ${at + 1} holds [${held}] open, with [${open}] open`);
    });
  }

  /**
   * Checks the loop once a command ran: W1 on every session listed but one
   * being taken back, with the presence the app was last told; W6, that the
   * followers were told the same of each assignment, those started late the
   * end of it.
   */
  checkTheLoop(): void {
    if (this.#isClosed()) return;
    this.#checkLateRequests();
    for (const session of this.#sessions().list()) {
      if (this.#restarts.isTakenBack(session.key)) continue;
      this.#checkTheWait(session, 'once the command ran');
      const told = this.#presenceTold.get(session.key) ?? 'absent';
      const { state } = this.#channels.presence({ key: session.key });
      if (told !== state)
        this.#breach(`W1 ${session.key} told ${told}, its agent ${state}, once the command ran`);
    }
    const ids = new Set([...this.#tellings.values()].flatMap((each) => [...each.keys()]));
    for (const id of ids) {
      if (this.#disagreed.has(id)) continue;
      const whole = this.#sequenceOf('first', id);
      const isOpen = this.#settledStateOf(id) === undefined;
      const agree =
        FOLLOWERS.every((follower) => this.#sequenceOf(follower, id) === whole) &&
        this.#late.every((follower) => {
          const end = this.#sequenceOf(follower, id);
          // One settled before it began is told it nothing.
          return end === '' ? !isOpen : whole.endsWith(end);
        });
      if (agree) continue;
      this.#disagreed.add(id);
      const told = [...FOLLOWERS, ...this.#late].map(
        (follower) => `${follower} [${this.#sequenceOf(follower, id)}]`,
      );
      this.#breach(`W6 ${id} told ${told.join(' ')}`);
    }
  }

  /** What a follower was told of an assignment, in order, as one text; empty when it was told nothing. */
  #sequenceOf(follower: Follower, id: string): string {
    const told = this.#tellings.get(follower)?.get(id) ?? [];
    return told.map(({ state, place }) => `${state}${place ?? ''}`).join();
  }

  /**
   * Checks, once every agent exited, that every assignment this cockpit
   * issued was told settled (W2; W6 holds that none is told so twice).
   */
  checkEveryAssignmentSettled(): void {
    for (const [id, key] of this.#issued) {
      if (this.#settledStateOf(id) === undefined)
        this.#breach(`W2 ${key} ${id} never told settled`);
    }
  }

  /** Checks, once drained, that every `assign` and `cancel` the app made of this cockpit settled (W5). */
  checkTheAppsLoopCalls(): void {
    for (const label of this.#appCallsOut) this.#breach(`W5 ${label} never settled`);
  }

  /** Whether the cockpit settled the request `lost`: one pending as the server before it stopped. */
  settledLost(id: string): boolean {
    return this.#settledBy.get(id) === 'lost';
  }

  /** How many calls the key's agent made of this cockpit. */
  callsOf(key: string): number {
    return this.#calls.filter((each) => each.key === key).length;
  }

  /** The requests of a key told opened and not yet told settled, in the order they opened. */
  openOf(key: string): string[] {
    return this.#opened
      .filter((each) => each.key === key && !this.#settledBy.has(each.id))
      .map(({ id }) => id);
  }

  /**
   * Checks a session as it is told: M1, M2, M3, and W1, but on the first
   * list told of a session taken back, whose course is told before what was
   * heard meanwhile is listed.
   */
  seeSession(session: Session, firstOfOneTakenBack: boolean): void {
    if (this.#isClosed()) return;
    if (!firstOfOneTakenBack) this.#checkTheWait(session, 'as it is listed');
    // A request settled lost as the session was taken back stays listed while the agent waits on
    // its call: R-i's, not the channel's open ones.
    const listed =
      session.state === 'waiting'
        ? session.pending.flatMap((each) =>
            each.kind === 'request' && !this.settledLost(each.id ?? '') ? [each.id ?? ''] : [],
          )
        : [];
    if (listed.length > 0 && this.#closed.has(session.key)) {
      this.breaches.push(`M1 ${session.key} lists [${listed}] on a closed channel`);
    }
    for (const id of listed) {
      if (this.#settledBy.has(id)) this.breaches.push(`M3 ${session.key} lists settled ${id}`);
    }
    const open = this.#channels
      .snapshot()
      .pending.filter((each) => each.session?.key === session.key)
      .map(({ id }) => id);
    if (listed.join() !== open.join()) {
      this.breaches.push(`M2 ${session.key} lists [${listed}] with [${open}] open`);
    }
  }

  /**
   * The agent of the key calls a message or a tool of the loop, its own
   * call or a task's, with the key's token now.
   */
  call(
    key: string,
    message: CalledTool,
    options: {
      readonly task?: string;
      readonly misfit?: boolean;
      readonly held?: boolean;
      readonly token?: string;
      /** The arguments of a call of a tool of the loop. */
      readonly arguments?: unknown;
    },
    hear: (path: string) => void,
  ): MadeCall | undefined {
    const token = options.token ?? this.#hooks.tokenOf(key);
    if (token === undefined) return undefined;
    const rpcId = this.#restarts.nextRpcId();
    const ref = `ref-${rpcId}`;
    if (options.task !== undefined) hear(taskCallStartedPath(options.task, ref));
    const args =
      options.arguments ??
      (message === 'publishModel'
        ? { rooms: options.misfit === true ? [{ name: 3 }] : [{ name: 'Hall' }] }
        : { summary: options.misfit === true ? 3 : 'Two floors.' });
    const exchange = callInMemory(this.#channels.handle, {
      token,
      message,
      arguments: args,
      rpcId,
      meta: { 'claudecode/toolUseId': ref },
      bodyHeld: options.held === true,
    });
    const made: MadeCall = {
      key,
      token,
      message,
      arguments: args,
      rpcId,
      ref,
      task: options.task,
      exchange,
      closuresBefore: this.#closures.get(key) ?? 0,
      held: options.held === true,
    };
    this.#calls.push(made);
    return made;
  }

  /** A call with the key's previous launch's token: refused (M7). */
  callWithEarlierToken(key: string): void {
    const token = this.#hooks.tokensOf(key).at(-2);
    if (token === undefined) return;
    const before = this.#calls.length;
    this.call(key, 'awaitReview', { token }, () => {});
    const made = this.#calls[before];
    if (made !== undefined) this.#expectRefused(made, 'an earlier token');
  }

  /** Sends the held bodies of the key's calls: a call held across a close of its channel opens nothing (M7). */
  async releaseHeld(key: string): Promise<void> {
    const held = this.#calls.filter((each) => each.key === key && each.held);
    const openedBefore = this.#opened.length;
    // A close while the bodies are read is no close across the hold: a call opened before it is settled by it.
    const closuresAtRelease = this.#closures.get(key) ?? 0;
    for (const each of held) {
      each.held = false;
      each.exchange.release();
    }
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);
    const closedAcross = held.filter((each) => closuresAtRelease > each.closuresBefore);
    if (closedAcross.length > 0 && closedAcross.length === held.length) {
      const opened = this.#opened.slice(openedBefore).filter((each) => each.key === key);
      if (opened.length > 0)
        this.breaches.push(`M7 ${key} held across a close opened ${opened.length}`);
    }
  }

  /** The agent cancels one of the key's calls, drawn from every one it made. */
  cancel(key: string, pick: number): void {
    const made = this.pick(key, pick);
    if (made !== undefined) cancelInMemory(this.#channels.handle, made.token, made.rpcId);
  }

  /** The agent closes the connection of one of the key's calls. */
  closeConnection(key: string, pick: number): void {
    this.pick(key, pick)?.exchange.close();
  }

  /**
   * The agent, signalled, sends again each call of its launch still
   * unanswered on a new connection, before it exits (spike e1): each is
   * refused, its channel closed (M7).
   */
  sendAgainAsSignalled(key: string): void {
    const token = this.#hooks.tokenOf(key);
    const unanswered = this.#calls.filter(
      (each) => each.key === key && each.token === token && !each.held && !each.exchange.ended,
    );
    for (const each of unanswered) {
      each.exchange.close();
      const again = callInMemory(this.#channels.handle, {
        token: each.token,
        message: each.message,
        arguments: each.arguments,
        rpcId: each.rpcId,
        meta: { 'claudecode/toolUseId': each.ref },
      });
      this.#expectRefused({ ...each, exchange: again, held: false }, 'sent again as signalled');
    }
  }

  /**
   * The app answers a request: one drawn from every request id issued, by
   * this cockpit or one before it, or one never issued; checked as M4 says.
   */
  respond(pick: number | 'unknown', given: keyof typeof REQUEST_ANSWERS): void {
    const issuedEver = [
      ...this.#opened.map((each) => each.id),
      ...this.#restarts.earlierRequests(),
    ];
    const id =
      pick === 'unknown'
        ? 'no-such-request'
        : (issuedEver[pick % Math.max(issuedEver.length, 1)] ?? 'no-such-request');
    const issued = this.#opened.some((each) => each.id === id);
    const settledBefore = this.#settledBy.get(id);
    const openBefore = issued && settledBefore === undefined;
    const lost = this.#restarts.settledLostEver(id);
    this.#channels.respond(id, REQUEST_ANSWERS[given]).then(
      () => {
        if (settledBefore !== undefined)
          this.breaches.push(`M4 answer to ${id} settled ${settledBefore} taken`);
        if (given === 'misfit') this.breaches.push(`M4 misfit answer to ${id} taken`);
        if (lost) this.#restarts.breach(`R-h answer to ${id} settled lost taken`);
      },
      (refused: unknown) => {
        if (this.#isClosed() && !(refused instanceof CockpitError)) return;
        const refusedPlainly =
          isCockpitError(refused, 'unknown-id') || isCockpitError(refused, 'already-settled');
        if (lost && !refusedPlainly)
          this.#restarts.breach(`R-h answer to ${id} settled lost refused ${String(refused)}`);
        const by = this.#settledBy.get(id);
        const fine =
          (isCockpitError(refused, 'already-settled') && by !== undefined && refused.by === by) ||
          (isCockpitError(refused, 'unknown-id') && !issued) ||
          (isCockpitError(refused, 'invalid-answer') && given === 'misfit' && openBefore);
        if (!fine) this.breaches.push(`M4 answer to ${id} refused ${String(refused)}`);
      },
    );
  }

  /**
   * The world saw the core close the key's channel (its agent signalled or
   * killed, its going written, a launch that failed): every request of the
   * launch told settled before (M5).
   */
  closedFor(key: string, what: string): void {
    if (!this.#isClosed()) {
      for (const id of this.openOf(key)) this.breaches.push(`M5 ${key} ${id} open at the ${what}`);
      for (const id of this.#openAssignmentsOf(key))
        this.#breach(`W2 ${key} ${id} open at the ${what}`);
    }
    if (!this.#closed.has(key)) this.#closures.set(key, (this.#closures.get(key) ?? 0) + 1);
    this.#closed.add(key);
  }

  /** The key's channel opens again: a new start, or a kill that failed. */
  reopenedFor(key: string): void {
    this.#closed.delete(key);
  }

  /** Whether the key's session lists a request now. */
  listsARequest(key: string): boolean {
    const session = this.#sessions().session(key);
    return session?.state === 'waiting' && session.pending.some((each) => each.kind === 'request');
  }

  /** Whether the key's session lists background tasks' channel calls alone: their requests, their waiting call. */
  listsTasksCallsAlone(key: string): boolean {
    const session = this.#sessions().session(key);
    return (
      session?.state === 'waiting' &&
      session.pending.every(
        (each) =>
          (each.kind === 'request' && this.taskRequests.has(each.id ?? '')) ||
          (each.kind === 'next-assignment' && this.waitsForWorkAsATask(key)),
      )
    );
  }

  /** Checks, once every agent exited, that every request opened was told settled exactly once (M3). */
  checkEveryRequestSettled(): void {
    for (const { id } of this.#opened) {
      const told = this.#settledTold.get(id) ?? 0;
      if (told !== 1) this.breaches.push(`M3 told ${told} times ${id}`);
    }
  }

  /** The requests the app was told opened, in order. */
  openedIds(): string[] {
    return this.#opened.map(({ id }) => id);
  }

  /** One of the key's calls, drawn from every one it made of this cockpit. */
  pick(key: string, pick: number): MadeCall | undefined {
    const ofKey = this.#calls.filter((each) => each.key === key);
    return ofKey[pick % Math.max(ofKey.length, 1)];
  }

  /** A call that must be refused 401 once the runtime read its token. */
  #expectRefused(made: MadeCall, why: string): void {
    this.#mustBeRefused.push({ made, why });
  }

  /**
   * Checks, once a command ran, that each call that had to be refused and
   * was answered was refused (M7): 401, or 503 once the cockpit closed.
   */
  checkTheRefusals(): void {
    const closed = this.#isClosed();
    for (const { made, why } of this.#mustBeRefused.splice(0)) {
      const { status } = made.exchange;
      if (status === undefined) this.#mustBeRefused.push({ made, why });
      else if (status !== 401 && !(closed && status === 503)) {
        this.breaches.push(`M7 ${made.key} call ${why} answered ${status}`);
      }
    }
  }
}

/** The address of the agent listener of the app's server: the first, or another after a restart. */
function listenerUrl(moves: number): string {
  return `http://127.0.0.1:${4000 + moves}`;
}

/**
 * One process of the app's server, with the cockpit it opened: a restart
 * closes it, its process gone, and opens another over the same host and
 * state folder.
 */
interface Cockpit {
  /** Its agent listener's address. */
  readonly url: string;
  readonly asks: Asks;
  /** The hooks its listener holds: those of a cockpit closed are dropped with its listener. */
  readonly holds: FakeHolds;
  readonly hooks: RecordingHookAccess;
  readonly channels: SessionChannels;
  readonly channel: ChannelWatch;
  readonly activity: Activity;
  /** The state folder's sessions, as its process reaches them. */
  readonly folders: StubFolders;
  readonly sessions: Sessions;
  /** Its units of work, once opened: the app calls it only from then. */
  units: UnitsOfWork | undefined;
  /** The sessions it found live as it started and is taking back, or took, by key. */
  readonly adoptions: Map<string, Adoption>;
  closed: boolean;
  /** Whether its process is gone: nothing it began reaches the host or the state folder from then on. */
  retired: boolean;
}

/** A session a restarted cockpit found live, as the world follows its taking back. */
interface Adoption {
  readonly found: FoundSession;
  /** When the cockpit that takes it back began. */
  readonly startedAt: string;
  /** Whether its agent reports to another address than the cockpit's, or it left no launch: none of its hooks reaches it. */
  readonly unobservable: boolean;
  /** The last reading of its record the cockpit was given, once given: a reading read again replaces it. */
  standing?: RecordStanding;
  /** What its screen showed as that reading was given: the cockpit reads it next. */
  screenAtReading?: Screen | undefined;
  /** Whether a hook or a channel call of its agent reached the cockpit while it was taken back. */
  heardMeanwhile: boolean;
  /** The prompts taken its agent told the cockpit while it was taken back, in order: `<turn>:<prompt>`. */
  readonly promptsKept: string[];
  /** The prompts taken the cockpit told the activity since the restart, in order: `<turn>:<prompt>`. */
  readonly promptsTold: string[];
  /** Its first state told, once told. */
  firstTold?: Session;
  /** Whether its end was told. */
  endTold: boolean;
}

/** An entry a world's agent wrote in its record, as a reading of where the agent stands sees it. */
interface RecordedFact {
  readonly kind: 'prompt' | 'call' | 'result' | 'end' | 'marker';
  /** When it was written, on the fake clock: a call the record lags carries its own time. */
  readonly at: string;
  /** A prompt's text. */
  readonly text?: string;
  /** A call's reference, or the reference of the call a result is of. */
  readonly ref?: string;
  /** A call's tool: `Bash` for a permission, an MCP tool's for a form; none for the channel's. */
  readonly tool?: string;
  /** The channel's message a call of the channel calls. */
  readonly channel?: string;
}

/** The tool of a call whose ask is an MCP server's form: an MCP tool's, as the record names it. */
const FORM_TOOL = 'mcp__house-tools__pick_roof';

/** What a session's screen shows, as a command or the agent's dialog last showed it. */
type Screen = 'input-box' | 'dialog' | 'withdrawn' | 'blank' | 'ask-dialog';

/** Whether a screen shows no input box: a dialog of the agent's, as a rebuild reads one. */
function showsADialog(screen: Screen | undefined): boolean {
  return screen === 'dialog' || screen === 'ask-dialog';
}

/** A reading of a found session's record held, for a command to give. */
interface HeldReading {
  readonly conversationId: string;
  /** Since when the reading counts: the launch's time; none with no launch file. */
  readonly since: string | undefined;
  readonly gate: { open(): void };
}

/**
 * Where an agent stands by the entries it recorded since its launch, as a
 * driver reads it: in a turn since its last prompt with no end or marker
 * after it (its calls with no result open), resting after one, or nothing.
 */
function standingOf(
  recorded: readonly RecordedFact[],
  since: string | undefined,
  offset: number,
): RecordStanding {
  const facts = since === undefined ? recorded : recorded.filter((fact) => fact.at >= since);
  const last = facts.findLastIndex((fact) => fact.kind !== 'call' && fact.kind !== 'result');
  const turnFact = facts[last];
  if (turnFact === undefined) return { offset, tasks: [], standing: { kind: 'nothing' } };
  if (turnFact.kind !== 'prompt') {
    return { offset, tasks: [], standing: { kind: 'resting', at: turnFact.at } };
  }
  const after = facts.slice(last + 1);
  const finished = new Set(after.flatMap((fact) => (fact.kind === 'result' ? [fact.ref] : [])));
  const calls = after.flatMap((fact) =>
    fact.kind === 'call' && fact.ref !== undefined && !finished.has(fact.ref)
      ? [openCallOf(fact, fact.ref)]
      : [],
  );
  const withdrawable =
    after.length === 0 && turnFact.text !== undefined ? { withdrawable: turnFact.text } : {};
  return {
    offset,
    tasks: [],
    standing: { kind: 'in-turn', at: turnFact.at, calls, ...withdrawable },
  };
}

/** A call recorded and open, as a driver reads it: its tool and input as the stub's asks name them. */
function openCallOf(fact: RecordedFact, ref: string): OpenCall {
  if (fact.channel !== undefined) {
    return {
      ref,
      tool: `mcp__house__${fact.channel}`,
      input: isLoopTool(fact.channel) ? {} : { summary: 'Two floors.' },
      at: fact.at,
      channel: fact.channel,
    };
  }
  const tool = fact.tool ?? 'Bash';
  const input =
    tool === 'Bash' ? { command: `touch ${ref}` } : { message: `Which roof, for ${ref}?` };
  return { ref, tool, input, at: fact.at };
}

/** The calls of the agent's own open in a reading, oldest first: the channel's waits on no person. */
function ownCallsOf(standing: RecordStanding['standing']): readonly OpenCall[] {
  return standing.kind === 'in-turn'
    ? byTime(standing.calls.filter((call) => call.channel === undefined))
    : [];
}

/**
 * The channel's calls open in a reading, oldest first, that the agent
 * recorded by the cockpit's start: the requests a rebuild settles lost. One
 * recorded since is on its way to the cockpit; a call of a tool of the
 * assignment loop is no request, and is set aside.
 */
function lostCallsOf(standing: RecordStanding['standing'], startedAt: string): OpenCall[] {
  return standing.kind === 'in-turn'
    ? byTime(
        standing.calls.filter(
          (call) =>
            call.channel !== undefined &&
            !isLoopTool(call.channel) &&
            Date.parse(call.at) <= Date.parse(startedAt),
        ),
      )
    : [];
}

/** The calls of the assignment loop's tools open in a reading: neither requests nor calls of the agent's own. */
function loopCallsOf(standing: RecordStanding['standing']): readonly OpenCall[] {
  return standing.kind === 'in-turn'
    ? standing.calls.filter((call) => isLoopTool(call.channel))
    : [];
}

/** The items, oldest first, those of one time in their order. */
function byTime<T extends { readonly at: string }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** A prompt taken, as R-b compares those kept and those told. */
function promptTaken(event: DriverEvent): string[] {
  return event.type === 'prompt-taken' ? [`${event.turn ?? '-'}:${event.prompt ?? '-'}`] : [];
}

/**
 * The states a found session's rebuilt course may be in, by where its
 * agent stands and its screen: a dialog the record does not explain, or
 * the channel's call, keeps it waiting; a call of the assignment loop's
 * open in the record keeps nothing waiting.
 */
function coursesOf(
  { standing }: RecordStanding,
  screen: Screen | undefined,
  startedAt: string,
): readonly Session['state'][] {
  if (standing.kind === 'resting') return showsADialog(screen) ? ['idle', 'waiting'] : ['idle'];
  if (standing.kind === 'in-turn') {
    const waits = showsADialog(screen) || lostCallsOf(standing, startedAt).length > 0;
    return waits ? ['waiting'] : ['busy'];
  }
  return ['starting', 'idle', 'waiting'];
}

/**
 * When a found session's rebuilt course is since, by where its agent
 * stands and its screen: a turn's or a rest's time, or the oldest call it
 * waits on; none where the reading does not tell it.
 */
function sinceOf(
  standing: RecordStanding['standing'],
  screen: Screen | undefined,
  startedAt: string,
): string | undefined {
  if (standing.kind === 'resting') return standing.at;
  if (standing.kind !== 'in-turn') return undefined;
  const waitedOn = [
    ...(showsADialog(screen) ? ownCallsOf(standing) : []),
    ...lostCallsOf(standing, startedAt),
  ];
  return byTime(waitedOn)[0]?.at ?? standing.at;
}

/** A call of the channel's the world's agent made, as its record follows it. */
interface ChannelCallMade {
  readonly key: string;
  readonly made: MadeCall;
  /** The conversation the agent recorded it in. */
  readonly conversationId: string;
  /** The cockpit it reached. */
  readonly cockpit: Cockpit;
  /** Whether the agent recorded its end. */
  over: boolean;
  /** Whether its cockpit closed under it: the agent waits on it still, unaware, until it gives it up. */
  cut: boolean;
}

/** An ask a cockpit took back as a found session went live: its key, its call, the conversation recording it. */
interface AskTakenBack {
  readonly key: string;
  readonly call: string;
  readonly conversationId: string;
}

/** The core and the units of work on their doubles, and what the properties look at. */
class World {
  readonly host: FakeHost = createFakeHost();
  /** The state folder's sessions, the launch files among them: what a restart finds. */
  readonly #folders: StubFolders = stubFolders();
  /** The cockpit open now: the last one opened. */
  #now: Cockpit;
  readonly #setting: Setting;
  /** How many times the app's server restarted. */
  #restarts = 0;
  /** What the app does once its cockpit opened, in order, held while it starts. */
  readonly #appQueue: ((world: World) => unknown)[] = [];
  /** The reading of each found session's record, held until a command gives it, by key. */
  readonly #heldReadings = new Map<string, HeldReading>();
  /** What each conversation's record holds, as the world's agents wrote it. */
  readonly #recorded = new Map<string, RecordedFact[]>();
  /** The conversation each key's agent works in, as it knows it. */
  readonly #agentConversation = new Map<string, string>();
  /** The keys whose agent reports where the cockpit open now does not listen: none of its hooks reaches it. */
  #lostAgents = new Set<string>();
  /** The held hooks closed while their session was taken back (R-c). */
  readonly #closedWhileAdopting = new Set<FakeHeldHook>();
  /** The keys a kill failed on since the last restart: their end may not be the one asked. */
  readonly #killFailed = new Set<string>();
  /** The keys a kill failed on, until their next start: what their agent told while it was out went unheard. */
  readonly #unheardInAKill = new Set<string>();
  /** The app's turns the records kept as a cockpit closed for a restart: told, or held untold. */
  readonly #appTurnsKeptAtARestart = new Set<string>();
  /** The asks left pending by a cockpit as it closed: settled by nobody, told to nobody. */
  readonly #asksOfAClosedCockpit = new Set<string>();
  /** Each breach of R-a–R-i: `R-<x> <what>`. */
  readonly restartBreaches: string[] = [];
  /** The own calls of the channel's the world's agents made, in order. */
  readonly #channelCalls: ChannelCallMade[] = [];
  /** How many calls of the channel's the agents made, whichever cockpit they reached. */
  #rpcIds = 0;
  /** The id of the request each call of the channel's opened, as a cockpit told the app, by the agent's id of the call. */
  readonly #requestOfCall = new Map<string, string>();
  /** The requests a cockpit settled lost, by id: the key, the call, the conversation recording it. */
  readonly #lostRequests = new Map<string, AskTakenBack>();
  /** The asks a cockpit took back as a found session went live, by id. */
  readonly #takenBackAsks = new Map<string, AskTakenBack>();
  /** The call whose ask the driver described as a found session goes live, until that ask opens. */
  #reopening: string | undefined;
  /** The calls whose asks the process of the cockpit open now read from their hooks. */
  #asksRead = new Set<string>();
  /** The calls whose asks a process before it read. */
  readonly #asksReadBefore = new Set<string>();
  /** Each key's calls whose dialog its agent shows in its terminal. */
  readonly #dialogs = new Map<string, Set<string>>();
  /** Each key's calls asked while its record lagged, with the conversation they go in: a later command writes them. */
  readonly #lagging = new Map<
    string,
    { readonly conversationId: string; readonly fact: RecordedFact }[]
  >();
  /** Each conversation of a found session whose record the cockpit open now was given to read: its key and since when it counts. */
  readonly #readingsGiven = new Map<
    string,
    { readonly key: string; readonly since: string | undefined }
  >();
  /**
   * The interruptions recorded in each conversation of a session being
   * taken back since its record was last read: its follow from that
   * reading reads them.
   */
  readonly #markersUnread = new Map<string, number>();
  /** A hook as the agent sent it, read with no process's memory: the world's own bookkeeping. */
  readonly #readHookAsSent: StubDriver['readHook'];
  /** Each breach of M1–M7, by every cockpit's channel watch. */
  readonly channelBreaches: string[] = [];
  /** Each breach of W1–W6, by every cockpit's channel watch and the world: `W<n> <what>`. */
  readonly loopBreaches: string[] = [];
  /** Every id a cockpit issued for an assignment, in order, whichever cockpit issued it. */
  readonly #assignmentsIssued: string[] = [];
  /** The assignment each key's agent was last handed, whichever cockpit handed it. */
  readonly #handed = new Map<string, string>();
  /** Every cockpit's channel watch, in order. */
  readonly #channelWatches: ChannelWatch[] = [];
  /** Each breach of the asks' properties, as it was seen: `<what> <id or key>`. */
  readonly askBreaches: string[] = [];
  /**
   * Each write into a session while an ask the app can answer was pending
   * in it, but an interrupt's one press after its reply: `<key> <write>`.
   */
  readonly writesWhileAsked: string[] = [];
  /** Each interrupt's reply written to a held hook whose ask takes none: `<key> <call>`. */
  readonly repliesToAsksByKeys: string[] = [];
  /** The calls whose asks are held on a request no reply interrupts. */
  readonly #callsByKeys = new Set<string>();
  /** The references of each key's MCP elicitations, in order. */
  readonly #elicitations = new Map<string, string[]>();
  /** The held hooks of asks that have a closing reply. */
  readonly #closingHooks: FakeHeldHook[] = [];
  /** When each key's running interrupt pressed the terminal's keys. */
  readonly #terminalPressedAt = new Map<string, number>();
  /** When a word last came on each key that an ask's form or call ended. */
  readonly #wordAt = new Map<string, number>();
  /** Each press of the busy keys after the terminal's, before a word or the bound: `<key>`. */
  readonly busyKeysTooEarly: string[] = [];
  readonly #elicitationsOption: 'terminal' | 'app';
  /** The id of each ask opened, by the call it is about. */
  readonly #askOfCall = new Map<string, string>();
  /** How many times each ask opened was told settled. */
  readonly #settledTold = new Map<string, number>();
  /** What settled each ask, as it was told. */
  readonly #settledBy = new Map<string, string>();
  /**
   * The asks of each key whose interrupt runs settled `cancelled` in the
   * step another of its hooks was given the interrupt's reply: their hooks
   * may stay open, the agent closing them, until that interrupt is over.
   */
  readonly #settledByTheReply = new Map<string, Set<string>>();
  /** The keys whose running interrupt stopped its turn by the reply. */
  readonly #stoppedByTheReply = new Set<string>();
  /** The key one of whose hooks was given the interrupt's reply in the step running now. */
  #repliedToInterrupt: string | undefined;
  /** The calls each key's agent asked about, in order. */
  readonly #calls = new Map<string, string[]>();
  /** The calls each key's background tasks asked about, in order. */
  readonly #taskCalls = new Map<string, string[]>();
  /** The background task each task's call is of. */
  readonly #taskOfCall = new Map<string, Task>();
  /** The ids of the asks of background tasks. */
  readonly #taskAsks = new Set<string>();
  /** Who could answer each ask, as it was last given. */
  readonly #answerable = new Map<string, Ask['answerable']>();
  /** How many times each ask's `answerable` changed. */
  readonly #answerableChanges = new Map<string, number>();
  /** The held hooks of the asks handed to the terminal. */
  readonly #handedOver = new Set<FakeHeldHook>();
  /** The hook path being heard, synchronously, or `marker` while an interruption is reported. */
  #hearing: string | undefined;
  /** The keys a background task's ask settled on since their own turn last moved. */
  readonly #taskAskSettledSince = new Set<string>();
  /** The keys listed `idle` as a background task asked, their own turn not moved since. */
  readonly #idleBeneath = new Set<string>();
  /** The keys whose own turn ended or was interrupted, as their hooks told, since its last prompt or call. */
  readonly #ownTurnOver = new Set<string>();
  /** How many background tasks' asks opened on each key. */
  readonly #taskAsksOpened = new Map<string, number>();
  /** How many times each key's terminals were counted, as the host was asked. */
  readonly #countsAsked = new Map<string, number>();
  /** How many of those counts the units of work asked, to tell whether a session is endable. */
  readonly #endabilityCounts = new Map<string, number>();
  /** How many key presses into each key's session are out: written, not yet done. */
  readonly #keysOut = new Map<string, number>();
  /** How many counts of each key's terminals are out. */
  readonly #countsOut = new Map<string, number>();
  /** Each breach of the background tasks' asks' properties: `I<n> <what>`. */
  readonly taskBreaches: string[] = [];
  /** The call each held hook is about. */
  readonly #callOfHeld = new Map<FakeHeldHook, string>();
  readonly calls: Call[] = [];
  /** Each key whose end was told again without a launch between. */
  readonly endsToldTwice: string[] = [];
  /** Each write into a session whose end was under way: `<key> <write>`. */
  readonly writesAfterEnd: string[] = [];
  /**
   * Each write into a session while an end asked of the core runs, but
   * its interrupt's keys: `<key> <write>`.
   */
  readonly writesAfterEndAsked: string[] = [];
  /** The last prompt passed to each key's session, which its hook tells taken. */
  readonly lastPrompt = new Map<string, string>();
  /**
   * Each press of the interrupt's keys that its interrupt had pressed
   * already, or that no interrupt pressed: `<key> <keys>`.
   */
  readonly keysPressedAgain: string[] = [];
  /**
   * Each end for idleness begun on a session that was not `idle` since the
   * timeout or longer, or had a terminal attached or a background task
   * running: `<key> <why>`.
   */
  readonly idleEndsOfHeld: string[] = [];
  /** How many terminals are attached to each key's session, as the host counts them. */
  readonly #attached = new Map<string, number>();
  readonly records: MemoryRecords = createMemoryRecords();
  /** Whether the host's next start fails, a while after it began: the agent's hooks may come meanwhile. */
  failNextStart = false;
  /** The keys whose agent the cockpit asked to end or killed, until their next start. */
  readonly #ending = new Set<string>();
  /**
   * The keys whose agent's process is gone, until their next start: the core
   * ends the session once it sees so, and drops what it hears from then.
   */
  readonly #gone = new Set<string>();
  readonly #lastSeen = new Map<string, Session>();
  readonly #driver: StubDriver = createStubDriver();
  /** How many ends asked of the core run on each key, its own and its cap's or idle timeout's. */
  readonly #endsAsked = new Map<string, number>();
  /** The keys whose interrupt runs in the core, with how many times it pressed the interrupt's keys. */
  readonly #interrupting = new Map<string, number>();
  /** How many calls that interrupt run on each key, one inside another or side by side. */
  readonly #interruptCalls = new Map<string, number>();
  /**
   * How many holds of each key's page terminals the core has taken: it
   * takes one while it types a prompt or clears the box (and while it
   * awaits a first prompt's box), when keys of its own go in.
   */
  readonly #pageKeysHeld = new Map<string, number>();
  /** The keys an interrupt asked of the core (no end's) runs on: the mark of an interrupt under way. */
  readonly #interruptsRunning = new Set<string>();
  /** The keys whose interrupt runs in the core and saw its session listed `idle`. */
  readonly #idleSeen = new Set<string>();
  /**
   * The keys whose own turn was seen to rest since their interrupt began:
   * a turn's end or the marker heard (also while ending), or the prompt
   * drawn back into the box by the interrupt's keys, read on screen.
   */
  readonly #restSeenInTheInterrupt = new Set<string>();
  /** What each key's screen shows, as a command or its agent's dialog last showed it. */
  readonly #shown = new Map<string, Screen>();
  /** The keys whose interrupt runs in the core and saw its session listed waiting on background tasks' asks alone. */
  readonly #tasksAloneSeen = new Set<string>();
  /**
   * Each key whose last run or remove asked was a remove, with whether it
   * resolved, `removed` or with nothing to remove: no run asked before it
   * can record the key after it.
   */
  readonly #removals = new Map<string, { resolved: boolean }>();
  /** The conversations of every record removed, by key: those its current one, earlier ones and history name. */
  readonly #removedConversations = new Map<string, Set<string>>();

  readonly #idleTimeoutMs: number | undefined;
  /** What the channel's runtime reported failing: nothing, ever. */
  readonly channelFailures: string[] = [];

  /**
   * The turns told `app` of each key since its last removal resolved, each
   * with its conversation, and those told before it.
   */
  readonly #appTurnsTold = new Map<string, { turn: string; conversation: string }[]>();
  readonly #appTurnsRemoved = new Map<string, Set<string>>();
  /** The turns and tasks of each key's earlier sessions: none may be told again (A6). */
  readonly #closedTurns = new Map<string, Set<string>>();
  readonly #closedTasks = new Map<string, Set<string>>();
  /** Each key's turns and tasks told since its session last ended. */
  readonly #sessionTurns = new Map<string, Set<string>>();
  readonly #sessionTasks = new Map<string, Set<string>>();
  /** What each key's launch under way told the activity, counted once its start is confirmed. */
  readonly #launchingFacts = new Map<string, DriverEvent[]>();
  /** The conversation each key's agent last named, as the activity was told it (A8). */
  readonly #conversationTold = new Map<string, string>();
  /** The moves of each key to a new conversation the activity was told, since its last forget (A8). */
  readonly #movesOf = new Map<string, string[]>();
  /** The conversation each key's events carry now, as they were told (A8). */
  readonly #conversationOfEvents = new Map<string, string>();
  /** The conversations each key's places named, in order (A7). */
  readonly #conversationOrder = new Map<string, string[]>();
  /** How many markers each key was told before its last forget (A8). */
  readonly #markersBefore = new Map<string, number>();
  /**
   * Each launch's conversation, with the conversation its key had when it
   * was asked (its live session's, else its record's): none for a resume.
   */
  readonly #launchedIn = new Map<string, { left: string | undefined }>();
  /** The conversation each key's launch began with none kept before it: its events need no marker (A8). */
  readonly #beganUntold = new Map<string, string>();
  /** The keys whose agent told its SessionStart since its last start. */
  readonly #started = new Set<string>();
  /** How many conversations the agents moved to by themselves. */
  #clears = 0;
  /** The last place each key's events were placed at in the agent's record (A7). */
  readonly #lastPlace = new Map<string, { conversation: string; offset: number; k: number }>();
  /** The bytes each conversation's record holds, as the world's agents wrote it. */
  readonly #recordSize = new Map<string, number>();
  /** Each key's activity as its follower from the open was given it. */
  readonly #activityOf = new Map<string, LiveActivityEvent[]>();
  /** The keys a remove was asked of: their follower's events no longer stand for what is held. */
  readonly #everRemoved = new Set<string>();
  /** The time each key's last prompt was told, since its last removal resolved. */
  readonly #promptToldAt = new Map<string, string>();
  /**
   * How many events each key's follower was given when the app last ran
   * it: a run's session reads its agent's record from where it stands, so
   * none of the record of a session before is read late in it.
   */
  readonly #toldBeforeRun = new Map<string, number>();
  /**
   * When the host last started each key's agent: a session's record holds
   * only its own turns, so a prompt told before is of a session before,
   * even one whose prompts the order let out after the next run began.
   */
  readonly #startedAt = new Map<string, number>();
  /**
   * How many prompts each key's agent was heard taking, since its last
   * forget, when the cockpit last handed it a prompt: on the command line
   * it started, or typed, and the text it handed. Its prompts are told in
   * the order heard, a moment later. Dropped as the host starts a new
   * process of the agent, which was handed nothing yet.
   */
  readonly #handedAt = new Map<string, { readonly heard: number; readonly text: string }>();
  /**
   * The prompts each key's agent took while a run or a send that resolved
   * handed its own, since its last forget: from which to which of them, in
   * the order heard, and the text handed.
   */
  readonly #appsPrompts = new Map<
    string,
    readonly { readonly from: number; readonly to: number; readonly text: string }[]
  >();
  /** Each key's `prompt` events since its last forget, one per prompt its agent was heard taking. */
  readonly #promptsOf = new Map<string, LiveActivityEvent[]>();
  /**
   * Each breach of the activity's rules, as it was seen: (a) a cursor not
   * past the one before, (b) a prompt the cockpit never sent told `app`, or
   * one it sent and the agent took told otherwise, (c) a marker or text of
   * the record told in another turn than its own, or a marker closing a
   * newer turn, (d) an event of before a removal held after it, (e) a fact
   * still held once drained, or a prompt told other than once.
   */
  readonly activityBreaches: string[] = [];
  /** The turn each key's activity has open, as its follower sees it; `null` for none. */
  readonly #openTurnOf = new Map<string, string | undefined | null>();
  /** How many prompts each key's agent took, as the sessions told the activity, since its last forget. */
  readonly #promptsTaken = new Map<string, number>();
  /** The turns the key's agent named its prompts, in order. */
  readonly #turnsOf = new Map<string, string[]>();
  /** How many turns the agents named. */
  #turnsNamed = 0;

  constructor(setting: Setting) {
    const { escWithdraws, slowness, idleTimeoutMs, elicitations } = setting;
    this.#setting = setting;
    this.#idleTimeoutMs = idleTimeoutMs;
    this.#elicitationsOption = elicitations;
    const driver = this.#driver;
    Object.assign(driver, {
      interrupting: { ...driver.interrupting, terminalAsk: { keys: TERMINAL_ASK_KEYS } },
    });
    driver.promptFitsLaunch = (prompt) => prompt.length <= COMMAND_LINE_LIMIT;
    const readHook = driver.readHook.bind(driver);
    this.#readHookAsSent = readHook;
    driver.readHook = (request) => this.#readByTheProcess(readHook(request));
    // A record read again reads what the agent wrote since: a found session's last reading.
    const readStanding = driver.readStanding.bind(driver);
    driver.readStanding = async (conversation, options) => {
      const given = await readStanding(conversation, options);
      return this.#readAgain(conversation.conversationId) ?? given;
    };
    const askOfCall = driver.askOfCall.bind(driver);
    driver.askOfCall = (call) => {
      const ask = askOfCall(call);
      if (ask !== undefined) this.#reopening = call.ref;
      return ask;
    };
    // The driver's watch tells where its reading of the record began: where a reading of where
    // the agent stands stopped, or the file's size.
    const follow = driver.follow.bind(driver);
    driver.follow = (conversation, report) => {
      const stop = follow(conversation, report);
      const following = driver.follows.at(-1);
      queueMicrotask(() => {
        if (following?.stopped !== false) return;
        report([
          {
            type: 'record-begun',
            conversation: conversation.conversationId,
            from: conversation.from ?? this.#recordSize.get(conversation.conversationId) ?? 0,
          },
        ]);
        this.#readTheMarkersUnread(conversation.conversationId, report);
      });
      return stop;
    };
    const canResume = driver.canResume.bind(driver);
    driver.canResume = async (conversation) => {
      await elapsed(slowness.resume);
      return canResume(conversation);
    };
    this.#watchTheHost(slowness, escWithdraws);
    this.#watchTheRemovals();
    // An agent draws its input box unless a command shows another screen.
    for (const key of KEYS) this.show(key, 'input-box');
    this.#now = this.#openCockpit(listenerUrl(0));
    this.#watchTheCockpit();
  }

  get sessions(): Sessions {
    return this.#now.sessions;
  }

  get asks(): Asks {
    return this.#now.asks;
  }

  get holds(): FakeHolds {
    return this.#now.holds;
  }

  get hooks(): RecordingHookAccess {
    return this.#now.hooks;
  }

  get channel(): ChannelWatch {
    return this.#now.channel;
  }

  /** The activity of every key, followed from the open of the cockpit open now. */
  get activity(): Activity {
    return this.#now.activity;
  }

  get units(): UnitsOfWork | undefined {
    return this.#now.units;
  }

  /** Whether the cockpit open now was closed, by the app or as it failed to start. */
  get closed(): boolean {
    return this.#now.closed;
  }

  /**
   * Opens a cockpit in a process of the app's server, its agent listener at
   * the address: its asks, its channel, its activity and its core, on the
   * world's host and state folder.
   */
  #openCockpit(url: string): Cockpit {
    const asks = createTestAsks();
    const hooks = createRecordingHookAccess(url);
    const channels = createSessionChannels({
      declaration: HOUSE_WITH_WORK,
      serverInfo: { name: 'house', version: '0.0.0' },
      url: 'http://127.0.0.1:4000/channel',
      callRefOf: (meta) => this.#driver.callRefOf(meta),
      reportFailure: (cause) => this.channelFailures.push(String(cause)),
      assignments: LOOP_LIMITS,
    });
    const channel = new ChannelWatch(
      channels,
      hooks,
      () => cockpit.sessions,
      () => cockpit.closed,
      (key, ofATask) => {
        // A request of a session being taken back is listed by the channel at once, its place
        // given as for a live one; no app follows before the start resolves, once it is listed.
        // A call of the session's own, as its ask is: its own turn goes on.
        if (!ofATask) this.#ownTurnMoved(key, false);
        else this.#seeIdles(this.sessions.list().filter((session) => session.key === key));
      },
      this.channelBreaches,
      {
        nextRpcId: () => ++this.#rpcIds,
        earlierRequests: () =>
          this.#channelWatches
            .filter((each) => each !== channel)
            .flatMap((each) => each.openedIds()),
        lostTold: (settled) => this.#lostTold(settled),
        settledLostEver: (id) => this.#lostRequests.has(id),
        breach: (what) => this.restartBreaches.push(what),
        assignmentIssued: (id) => this.#assignmentsIssued.push(id),
        assignmentsEver: () => this.#assignmentsIssued,
        handed: (key, id) => this.#handed.set(key, id),
        isTakenBack: (key) => this.#isAdopting(key),
        loopBreach: (what) => this.loopBreaches.push(what),
      },
    );
    this.#channelWatches.push(channel);
    channels.records((record) => {
      if (record.type === 'call' && record.kind === 'request' && record.ref !== undefined)
        this.#requestOfCall.set(record.ref, record.id);
    });
    const activity = createActivity({
      session: (key) => cockpit.sessions.session(key),
      conversationOf: (key) => cockpit.sessions.conversationOf(key),
      asks,
      channel: channels,
      appTurnTaken: (key, turn) => {
        cockpit.units?.appTurnTaken(key, turn).catch((error: unknown) => {
          // A close settles every operation of the queue unwritten: no record is written after it.
          if (!cockpit.closed)
            this.activityBreaches.push(`${key} app turn ${turn} not written: ${error}`);
        });
      },
    });
    const revoke = hooks.revoke.bind(hooks);
    hooks.revoke = (key) => {
      // Its going written, or a launch that failed: the core closed its channel first.
      channel.closedFor(key, 'going');
      revoke(key);
    };
    const folders = this.#ofItsProcess(() => cockpit, this.#folders);
    const cockpit: Cockpit = {
      url,
      asks,
      holds: createFakeHolds(),
      hooks,
      channels,
      channel,
      activity,
      folders,
      sessions: this.#createSessions(() => cockpit, {
        asks,
        hooks,
        channels,
        channel,
        activity,
        folders,
      }),
      units: undefined,
      adoptions: new Map(),
      closed: false,
      retired: false,
    };
    return cockpit;
  }

  /** The core of a cockpit, on the world's doubles as its process reaches them. */
  #createSessions(
    cockpit: () => Cockpit,
    parts: Pick<Cockpit, 'asks' | 'hooks' | 'channels' | 'channel' | 'activity' | 'folders'>,
  ): Sessions {
    const { asks, hooks, channels, channel, activity, folders } = parts;
    return createSessions({
      host: this.#ofItsProcess(cockpit, this.host),
      driver: this.#driver,
      hooks,
      channel: channels,
      folders,
      environment: () => ({ PATH: '/usr/bin' }),
      admitAgent: async () => {},
      confinement: async () => ({
        stateRoots: ['/state'],
        appAddresses: [],
        listener: { host: '127.0.0.1', port: 4000 },
      }),
      holds: this.#countedHolds(cockpit),
      asks,
      signal: (pid) => {
        if (cockpit().retired) return;
        const key = KEYS.find((each) => this.host.pidOf(each) === pid);
        if (key === undefined) return;
        this.#ending.add(key);
        channel.closedFor(key, 'signal');
        channel.sendAgainAsSignalled(key);
        if (this.#setting.exitOnSignal) this.host.exit(key);
      },
      elicitations: this.#setting.elicitations,
      activity: {
        ...activity,
        launching: (key) => {
          this.#launchingFacts.set(key, []);
          activity.launching(key);
        },
        launched: (key) => {
          const held = this.#launchingFacts.get(key) ?? [];
          this.#launchingFacts.delete(key);
          this.#noteTold(key, held);
          activity.launched(key);
        },
        launchFailed: (key, began) => {
          // The activity drops what a launch that failed told: none of it counts.
          this.#launchingFacts.delete(key);
          activity.launchFailed(key, began);
        },
        told: (key, facts) => {
          this.#seeToldOfAFoundSession(cockpit(), key, facts);
          const held = this.#launchingFacts.get(key);
          if (held === undefined) this.#noteTold(key, facts);
          else held.push(...facts);
          activity.told(key, facts);
        },
        forget: (key) => {
          this.#forgotten(key);
          activity.forget(key);
        },
        gone: (key) => {
          activity.gone(key);
          // What was held is told under its turn first; then the session's end closes it, telling nothing.
          this.#openTurnOf.set(key, null);
          // Its turns and tasks close here, once what was held is out: the list may tell the end
          // before. A later session may tell a task before any prompt (a Stop's list): it is its own.
          this.#closeTheSession(key);
        },
      },
    });
  }

  /**
   * What a cockpit's process reaches outside itself, the host or the state
   * folder: nothing once the process is gone, as a restart leaves it.
   */
  #ofItsProcess<T extends object>(cockpit: () => Cockpit, target: T): T {
    return new Proxy(target, {
      get: (of, name) => {
        const value: unknown = Reflect.get(of, name);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) =>
          cockpit().retired
            ? Promise.reject(new SessionHostError('host-failed', 'The process is gone.'))
            : value.apply(of, args);
      },
    });
  }

  /** Follows what the cockpit open now tells, and marks what its core is asked. */
  #watchTheCockpit(): void {
    const cockpit = this.#now;
    cockpit.channels.bind(cockpit.sessions);
    for (const key of KEYS) {
      cockpit.activity.follow(key, (event) => this.#seeActivity(key, event));
    }
    this.#watchTheLaunches();
    cockpit.sessions.follow((list) => {
      // What a cockpit whose process is gone would have told, nobody hears.
      if (cockpit.retired) return;
      const firstTold = new Set(
        list
          .filter(({ key }) => {
            const adoption = cockpit.adoptions.get(key);
            return adoption !== undefined && adoption.firstTold === undefined;
          })
          .map(({ key }) => key),
      );
      this.#seeFoundSessions(cockpit, list);
      this.#seeEnds(list);
      this.#seeIdles(list);
      for (const session of list) cockpit.channel.seeSession(session, firstTold.has(session.key));
      if (!cockpit.closed) this.#checkTheLostListed(list);
    });
    this.#watchTheAsks();
    this.#watchTheEndabilityCounts();
    this.#watchTheInterrupts();
    this.#watchTheIdleEnds();
    this.#watchTheEndsAsked();
  }

  async open(): Promise<void> {
    this.#now.units = await this.#openUnits();
  }

  /** Opens the units of work of the cockpit open now, over the sessions it found live, if any. */
  #openUnits(found: readonly FoundSession[] = []): Promise<UnitsOfWork> {
    const cockpit = this.#now;
    const { maxSessions, idleTimeoutMs } = this.#setting;
    return openUnitsOfWork({
      sessions: this.sessions,
      records: this.records,
      jobs: JOBS,
      driver: { launchSettings: () => ({}), canResume: async () => true },
      environment: () => ({ PATH: '/usr/bin' }),
      folders: this.#now.folders,
      found: {
        sessions: found,
        appFolder: APP,
        takeBack: (key) => this.#takeBack(cockpit, key),
      },
      ...(maxSessions === undefined ? {} : { maxSessions }),
      ...(idleTimeoutMs === undefined ? {} : { idleTimeoutMs }),
    });
  }

  /**
   * The app's server restarts: its cockpit closes and its process is gone,
   * the sessions left on the host; a new one, its listener at the same
   * address or another, finds them and takes each back, the reading of each
   * record held until a command gives it, and opens its units of work once
   * every one is taken back or gone. The app calls it only then.
   */
  async restart(missed?: string): Promise<void> {
    const before = this.#now;
    if (!before.closed) this.close();
    before.retired = true;
    // The app never had a cockpit whose start had not resolved: it called nothing of it.
    this.#appQueue.length = 0;
    for (const { gate } of this.#heldReadings.values()) gate.open();
    this.#heldReadings.clear();
    await vi.advanceTimersByTimeAsync(0);
    // What the process gone read and was given dies with it.
    this.#readingsGiven.clear();
    this.#markersUnread.clear();
    for (const ref of this.#asksRead) this.#asksReadBefore.add(ref);
    this.#asksRead = new Set();
    this.#checkThePromptsKept(before);
    this.#forgetTheClosedCockpit(before);
    this.#restarts += 1;
    const url = listenerUrl(
      this.#setting.listenerAfterRestart === 'same-address' ? 0 : this.#restarts,
    );
    const live = await findLiveSessions({
      host: this.host,
      folders: this.#folders,
      records: this.records,
      appFolder: APP,
    });
    const found = live.filter(({ key }) => key !== missed);
    // From the listener's opening to the adoption's first step nothing waits: no hook comes between.
    const cockpit = this.#openCockpit(url);
    this.#now = cockpit;
    this.#watchTheCockpit();
    this.#lostAgents = new Set(
      live
        // One missed reports to a cockpit that holds no token of it, until it is taken back.
        .filter((each) => each.launch?.address.url !== url || each.key === missed)
        .map((each) => each.key),
    );
    for (const each of found) this.#followTheAdoption(cockpit, each);
    const adopting = cockpit.sessions.adopt(found, url);
    this.call('adopt', adopting);
    adopting
      .then(() => this.#openUnits(found))
      .then(
        (units) => {
          cockpit.units = units;
        },
        (error: unknown) => this.#failedToStart(cockpit, error),
      );
    // What an agent does from here on, it does after the cockpit began.
    await vi.advanceTimersByTimeAsync(1);
  }

  /** Follows the taking back of a session found live, the reading of its record held. */
  #followTheAdoption(cockpit: Cockpit, found: FoundSession): void {
    const { key, conversationId, launch } = found;
    if (conversationId === undefined) return;
    cockpit.adoptions.set(key, {
      found,
      startedAt: new Date().toISOString(),
      unobservable: this.#lostAgents.has(key),
      heardMeanwhile: false,
      promptsKept: [],
      promptsTold: [],
      endTold: false,
    });
    this.#heldReadings.set(key, {
      conversationId,
      since: launch?.launchedAt,
      gate: this.#driver.holdStanding(conversationId),
    });
  }

  /** Takes back the session of a key the restart missed, as an operation on the key finds it live. */
  async #takeBack(cockpit: Cockpit, key: string): Promise<FoundSession | undefined> {
    const left = await findLiveSession(key, {
      host: this.#ofItsProcess(() => cockpit, this.host),
      folders: cockpit.folders,
      records: this.records,
      appFolder: APP,
    });
    if (left === undefined || cockpit !== this.#now) return left;
    const url = cockpit.url;
    if (left.launch?.address.url === url) this.#lostAgents.delete(key);
    this.#followTheAdoption(cockpit, left);
    await cockpit.sessions.adopt([left], url);
    return left;
  }

  /**
   * A start that failed, as `createCockpit` fails: what it opened closed,
   * the sessions left on the host; the app has no cockpit to call.
   */
  #failedToStart(cockpit: Cockpit, error: unknown): void {
    // A start a later restart superseded closed with its process.
    if (cockpit !== this.#now || error instanceof SessionsClosedError) return;
    cockpit.closed = true;
    cockpit.channels.close();
    cockpit.sessions.close();
    cockpit.activity.close();
    this.#appQueue.length = 0;
  }

  /**
   * What the world kept of a closed cockpit that the next one starts
   * without: its activity (in memory) and what the world mapped of it, the
   * marks of the operations it ran (aborted with it, and none of the new
   * one's), the turns it was told and never wrote (a close writes nothing
   * more), the asks it left pending, the ends it told.
   */
  #forgetTheClosedCockpit(before: Cockpit): void {
    // What began a launch's new conversation was handed to the closed activity alone, to tell
    // at its agent's first word: a word that reaches the new cockpit tells no move (A8), and
    // the record keeps no history entry of a launch that never settled.
    this.#launchedIn.clear();
    for (const key of KEYS) {
      this.#forgotten(key);
      this.#activityOf.delete(key);
      this.#markersBefore.set(key, 0);
      this.#lastPlace.delete(key);
      this.#toldBeforeRun.delete(key);
      this.#promptToldAt.delete(key);
      const kept = this.records.get(key)?.appTurns ?? [];
      // Written as the agent took it, its prompt held for the record by an activity now closed.
      for (const turn of kept) this.#appTurnsKeptAtARestart.add(turn);
      const told = this.#appTurnsTold.get(key);
      if (told !== undefined) {
        this.#appTurnsTold.set(
          key,
          told.filter(({ turn }) => kept.includes(turn)),
        );
      }
    }
    for (const marks of [
      this.#launchingFacts,
      this.#interrupting,
      this.#interruptCalls,
      this.#settledByTheReply,
      this.#terminalPressedAt,
      this.#endsAsked,
      this.#pageKeysHeld,
      this.#lastSeen,
    ]) {
      marks.clear();
    }
    // Listed idle as a task asked, or its own turn over as its hooks told: what the closed
    // cockpit knew, which the next one learns anew from the record.
    for (const marks of [
      this.#idleBeneath,
      this.#ownTurnOver,
      this.#stoppedByTheReply,
      this.#interruptsRunning,
      this.#idleSeen,
      this.#tasksAloneSeen,
      this.#restSeenInTheInterrupt,
      this.#ending,
      this.#killFailed,
      this.#unheardInAKill,
    ]) {
      marks.clear();
    }
    for (const ask of before.asks.pending('*')) this.#asksOfAClosedCockpit.add(ask.id);
  }

  /**
   * The reading of a found session's record is given: where its agent
   * stands by what it recorded since its launch, read up to where its
   * record ends now.
   */
  giveStanding(key: string): void {
    const held = this.#heldReadings.get(key);
    if (held === undefined) return;
    this.#heldReadings.delete(key);
    const { conversationId, since, gate } = held;
    this.#readingsGiven.set(conversationId, { key, since });
    const standing = standingOf(
      this.#recorded.get(conversationId) ?? [],
      since,
      this.#recordSize.get(conversationId) ?? 0,
    );
    this.#driver.standings.set(conversationId, standing);
    const adoption = this.#now.adoptions.get(key);
    if (adoption !== undefined) adoption.standing = standing;
    gate.open();
  }

  /**
   * A reading of a found session's record, once its first was given: where
   * its agent stands by what it wrote until now, the cockpit's last reading
   * of it, with the screen it reads next. None for a record the world gave
   * no reading of.
   */
  #readAgain(conversationId: string): RecordStanding | undefined {
    const given = this.#readingsGiven.get(conversationId);
    if (given === undefined) return undefined;
    const standing = standingOf(
      this.#recorded.get(conversationId) ?? [],
      given.since,
      this.#recordSize.get(conversationId) ?? 0,
    );
    const adoption = this.#now.adoptions.get(given.key);
    if (adoption !== undefined) {
      adoption.standing = standing;
      // A screen of an agent gone says nothing new: the one last seen stands, none before any.
      if (this.host.pidOf(given.key) !== undefined)
        adoption.screenAtReading = this.#shown.get(given.key);
    }
    // The reading holds every interruption recorded so far: none is left for the follow.
    this.#markersUnread.delete(conversationId);
    return standing;
  }

  /** The interruptions a found session's follow reads, recorded after its last reading. */
  #readTheMarkersUnread(conversationId: string, report: (events: DriverEvent[]) => void): void {
    const unread = this.#markersUnread.get(conversationId) ?? 0;
    const key = this.#readingsGiven.get(conversationId)?.key;
    this.#markersUnread.delete(conversationId);
    if (key === undefined) return;
    for (let marker = 0; marker < unread; marker += 1) {
      this.#hearing = 'marker';
      try {
        report([{ type: 'interrupted' }]);
      } finally {
        this.#hearing = undefined;
      }
      this.#ownTurnMoved(key, true);
    }
  }

  /**
   * A hook as the driver of the cockpit open now reads it: the asks it read
   * are its own; a call whose ask only a process before it read ends as one
   * it never saw asked (`call-ended`).
   */
  #readByTheProcess(outcome: HookOutcome): HookOutcome {
    const asked = outcome.events.flatMap((event) =>
      event.type === 'asked-in-terminal' ? [event.ask.ref] : [],
    );
    if (outcome.ask !== undefined) asked.push(outcome.ask.ref);
    for (const ref of asked) this.#asksRead.add(ref);
    const events = outcome.events.map(
      (event): DriverEvent =>
        event.type === 'call-finished' &&
        this.#asksReadBefore.has(event.ref) &&
        !this.#asksRead.has(event.ref)
          ? { type: 'call-ended', ref: event.ref, outcome: 'done' }
          : event,
    );
    return { ...outcome, events };
  }

  /** Does what the app does, once its cockpit opened: no app calls one before `createCockpit` resolves. */
  async asTheApp(act: (world: World) => unknown): Promise<void> {
    if (this.#now.units === undefined) {
      if (!this.#now.closed) this.#appQueue.push(act);
      return;
    }
    if (this.#appQueue.length > 0) this.#appQueue.push(act);
    else await act(this);
  }

  /** What the app did while its cockpit started, done now that it opened. */
  async letTheAppIn(): Promise<void> {
    while (this.#now.units !== undefined && this.#appQueue.length > 0) {
      await this.#appQueue.shift()?.(this);
      await vi.advanceTimersByTimeAsync(0);
    }
  }

  /** Whether the key's session was found live by the cockpit open now, and is being taken back. */
  #isAdopting(key: string): boolean {
    const { adoptions, sessions } = this.#now;
    return (
      adoptions.get(key)?.firstTold === undefined &&
      adoptions.has(key) &&
      sessions.liveKeys().includes(key) &&
      !sessions.list().some((session) => session.key === key)
    );
  }

  /** Notes that the key's agent was heard while its session is being taken back. */
  #heardWhileAdopting(key: string, path?: string): void {
    const adoption = this.#now.adoptions.get(key);
    if (adoption === undefined || !this.#isAdopting(key)) return;
    adoption.heardMeanwhile = true;
    if (path === undefined) return;
    const { events } = this.#readHookAsSent({ key, path, body: {} });
    adoption.promptsKept.push(...events.flatMap(promptTaken));
  }

  /** Checks R-b on what the core tells the activity of a found session: nothing before its course. */
  #seeToldOfAFoundSession(cockpit: Cockpit, key: string, facts: readonly DriverEvent[]): void {
    const adoption = cockpit.adoptions.get(key);
    if (adoption === undefined || cockpit !== this.#now) return;
    if (facts.length > 0 && this.#isAdopting(key)) {
      this.restartBreaches.push(
        `R-b ${key} told ${facts.map((fact) => fact.type)} before its course`,
      );
    }
    adoption.promptsTold.push(...facts.flatMap(promptTaken));
  }

  /** Checks R-a and R-f on a list the cockpit tells: a found session's first state, and its end. */
  #seeFoundSessions(cockpit: Cockpit, list: readonly Session[]): void {
    for (const session of list) {
      const adoption = cockpit.adoptions.get(session.key);
      if (adoption === undefined) continue;
      if (adoption.firstTold === undefined) {
        adoption.firstTold = session;
        this.#checkTheCourse(cockpit, adoption, session);
      }
      if (session.state !== 'ended' || adoption.endTold) continue;
      adoption.endTold = true;
      const taken = adoption.firstTold.state !== 'ended';
      if (
        taken &&
        adoption.unobservable &&
        session.reason !== 'unobservable' &&
        !this.#killFailed.has(session.key)
      ) {
        this.restartBreaches.push(`R-f ${session.key} ended ${session.reason}`);
      }
    }
  }

  /**
   * Checks R-a on the first state told of a found session: told once its
   * record was read (or an end, its agent gone before), in a course its
   * reading rebuilds, from the reading's time, unless its agent was heard
   * meanwhile.
   */
  #checkTheCourse(cockpit: Cockpit, adoption: Adoption, session: Session): void {
    const { standing, heardMeanwhile, screenAtReading, startedAt } = adoption;
    const { key, state } = session;
    const gone = state === 'ended' && this.host.pidOf(key) === undefined;
    if (standing === undefined) {
      if (!gone) this.restartBreaches.push(`R-a ${key} told ${state} before its reading`);
      return;
    }
    if (state !== 'ended') this.#checkTheRequestLost(cockpit, adoption);
    this.#checkNoLoopCallTakenBack(adoption, session);
    if (heardMeanwhile || gone) return;
    const courses = coursesOf(standing, screenAtReading, startedAt);
    if (!courses.includes(state)) {
      this.restartBreaches.push(
        `R-a ${key} told ${state} for ${JSON.stringify(standing.standing)} at ${screenAtReading}`,
      );
      return;
    }
    const since = sinceOf(standing.standing, screenAtReading, startedAt);
    if (courses.length === 1 && since !== undefined && session.since !== since) {
      this.restartBreaches.push(`R-a ${key} ${state} since ${session.since}, its reading ${since}`);
    }
    this.#checkTheAskTakenBack(cockpit, adoption, session);
  }

  /**
   * Checks W4 on the first state told of a found session: it lists no
   * request for a call of a tool of the assignment loop open in its
   * reading, and, its agent not heard meanwhile, no `next-assignment` (the
   * waiting call its record holds open is not held by this cockpit).
   */
  #checkNoLoopCallTakenBack(adoption: Adoption, session: Session): void {
    const { key, conversationId } = adoption.found;
    if (adoption.standing === undefined || conversationId === undefined) return;
    if (session.state !== 'waiting') return;
    const ofTheLoop = loopCallsOf(adoption.standing.standing).map((call) =>
      requestIdOf(key, conversationId, call.ref),
    );
    for (const each of session.pending) {
      if (each.kind === 'request' && ofTheLoop.includes(each.id ?? ''))
        this.loopBreaches.push(`W4 ${key} lists the request ${each.id} for a call of the loop`);
    }
    if (!adoption.heardMeanwhile && listsWork(session))
      this.loopBreaches.push(`W4 ${key} lists next-assignment as it is taken back`);
  }

  /**
   * Checks R-g on the first state told of a found session its agent was not
   * heard meanwhile: one call of its own open behind a dialog is listed by
   * one ask of it, answerable in the terminal only; an MCP tool's call, by
   * a wait in the terminal with no ask.
   */
  #checkTheAskTakenBack(cockpit: Cockpit, adoption: Adoption, session: Session): void {
    const { standing, screenAtReading } = adoption;
    const [only, ...others] = standing === undefined ? [] : ownCallsOf(standing.standing);
    if (!showsADialog(screenAtReading) || only === undefined || others.length > 0) return;
    const { key } = session;
    const terminal =
      session.state === 'waiting' ? session.pending.filter((each) => each.kind === 'terminal') : [];
    const listed = `${session.state} ${JSON.stringify(terminal)}`;
    if (only.tool.startsWith('mcp__')) {
      if (terminal.length !== 1 || terminal[0]?.id !== undefined)
        this.restartBreaches.push(`R-g ${key} lists ${listed} for the form of ${only.ref}`);
      return;
    }
    const ask = cockpit.asks.pending(key).find((each) => each.id === terminal[0]?.id);
    if (
      terminal.length !== 1 ||
      ask === undefined ||
      ask.answerable !== 'terminal' ||
      refOf(ask) !== only.ref
    ) {
      this.restartBreaches.push(`R-g ${key} lists ${listed} for ${only.ref}`);
    }
  }

  /**
   * Checks R-h on a found session gone live: each of the channel's calls
   * open by its last reading was settled lost by the id made from the call,
   * unless a request of that id opened live in the new cockpit, pending or
   * settled.
   */
  #checkTheRequestLost(cockpit: Cockpit, adoption: Adoption): void {
    const { key, conversationId } = adoption.found;
    if (adoption.standing === undefined || conversationId === undefined) return;
    for (const lost of lostCallsOf(adoption.standing.standing, adoption.startedAt)) {
      const id = requestIdOf(key, conversationId, lost.ref);
      const { pending, settled } = cockpit.channels.snapshot();
      if (pending.some((each) => each.id === id)) continue;
      // A request of that id opened live in this cockpit and settled meanwhile is the call's.
      if (settled.some((each) => each.id === id && each.by !== 'lost')) continue;
      if (!cockpit.channel.settledLost(id))
        this.restartBreaches.push(`R-h ${key} ${lost.ref} open, ${id} not settled lost`);
    }
  }

  /**
   * Checks R-h on a settlement `lost` as the cockpit open now tells it: of
   * one of the channel's calls open in its session's last reading, by the
   * id the app was told for that call, if it was.
   */
  #lostTold({ id, session }: ChannelSettled): void {
    const key = session?.key ?? '';
    const adoption = this.#now.adoptions.get(key);
    const conversationId = adoption?.found.conversationId;
    const ofTheLoop =
      adoption?.standing === undefined || conversationId === undefined
        ? undefined
        : loopCallsOf(adoption.standing.standing).find(
            (call) => requestIdOf(key, conversationId, call.ref) === id,
          );
    if (ofTheLoop !== undefined) {
      this.loopBreaches.push(
        `W4 ${key} ${id} settled lost for ${ofTheLoop.channel} ${ofTheLoop.ref}`,
      );
      return;
    }
    const lost =
      adoption?.standing === undefined || conversationId === undefined
        ? undefined
        : lostCallsOf(adoption.standing.standing, adoption.startedAt).find(
            (call) => requestIdOf(key, conversationId, call.ref) === id,
          );
    if (lost === undefined || conversationId === undefined) {
      this.restartBreaches.push(`R-h ${key} ${id} settled lost, of no call open by its reading`);
      return;
    }
    const told = this.#requestOfCall.get(lost.ref);
    if (told !== undefined && told !== id)
      this.restartBreaches.push(`R-h ${key} ${lost.ref} told as ${told}, settled lost as ${id}`);
    this.#lostRequests.set(id, { key, call: lost.ref, conversationId });
  }

  /** Whether a call is open in a conversation's record: written, with no result of it and no end or interruption of its turn after it. */
  #callOpenInTheRecord(conversationId: string, ref: string): boolean {
    const facts = this.#recorded.get(conversationId) ?? [];
    const at = facts.findIndex((fact) => fact.kind === 'call' && fact.ref === ref);
    return (
      at >= 0 &&
      !facts
        .slice(at + 1)
        .some(
          (fact) =>
            fact.kind === 'end' ||
            fact.kind === 'marker' ||
            (fact.kind === 'result' && fact.ref === ref),
        )
    );
  }

  /**
   * Whether what the key's agent recorded is not yet the cockpit's to
   * know: its agent reports where the cockpit does not listen, its session
   * ends, a kill that failed had it unheard meanwhile, or an interruption
   * waits for its follow to read it.
   */
  #recordAhead(key: string, conversationId: string): boolean {
    return (
      this.#lostAgents.has(key) ||
      this.#ending.has(key) ||
      this.#unheardInAKill.has(key) ||
      this.#gone.has(key) ||
      this.#markersUnread.has(conversationId)
    );
  }

  /** Checks R-i on a list the cockpit open now tells: a request settled lost is listed only while its call is open in the record. */
  #checkTheLostListed(list: readonly Session[]): void {
    for (const session of list) {
      if (session.state !== 'waiting') continue;
      for (const each of session.pending) {
        const lost = each.kind === 'request' ? this.#lostRequests.get(each.id ?? '') : undefined;
        if (lost === undefined || !this.channel.settledLost(each.id ?? '')) continue;
        if (this.#recordAhead(lost.key, lost.conversationId)) continue;
        if (!this.#callOpenInTheRecord(lost.conversationId, lost.call))
          this.restartBreaches.push(`R-i ${lost.key} lists ${each.id}, its call ${lost.call} over`);
      }
    }
  }

  /**
   * Checks R-g on the asks of the cockpit open now once a command ran (a
   * session's list is told before the asks it settles): an ask taken back
   * is pending only while its call is open in the record, and no call has
   * two asks pending.
   */
  #checkTheAsksTakenBack(): void {
    const asked = new Set<string>();
    for (const ask of this.asks.pending('*')) {
      const call = `${ask.key} ${refOf(ask)}`;
      if (!this.#taskAsks.has(ask.id) && asked.has(call))
        this.restartBreaches.push(`R-g ${call} has two asks pending`);
      asked.add(call);
      const back = this.#takenBackAsks.get(ask.id);
      if (back === undefined || this.#recordAhead(back.key, back.conversationId)) continue;
      if (!this.#callOpenInTheRecord(back.conversationId, back.call))
        this.restartBreaches.push(`R-g ${back.key} ${ask.id} pending, its call ${back.call} over`);
    }
  }

  /** Checks R-b on a cockpit's found sessions taken back: the prompts kept told first, in order. */
  #checkThePromptsKept(cockpit: Cockpit): void {
    for (const [key, adoption] of cockpit.adoptions) {
      const { firstTold, promptsKept, promptsTold } = adoption;
      if (firstTold === undefined || firstTold.state === 'ended') continue;
      const told = promptsTold.slice(0, promptsKept.length);
      if (!isDeepStrictEqual(told, promptsKept)) {
        this.restartBreaches.push(`R-b ${key} kept [${promptsKept}], told [${told}]`);
      }
    }
  }

  /** Checks R-b on the cockpit open now, once drained. */
  checkThePromptsKept(): void {
    this.#checkThePromptsKept(this.#now);
  }

  /** The keys still being taken back (R-e). */
  stillAdopting(): string[] {
    return KEYS.filter((key) => this.#isAdopting(key));
  }

  /** Checks R-c: no ask open whose hook closed while its session was taken back. */
  #checkNoAskOfAHookClosed(): void {
    const pending = this.asks.pending('*');
    for (const hook of this.#closedWhileAdopting) {
      const call = this.#callOfHeld.get(hook);
      if (call !== undefined && pending.some((ask) => refOf(ask) === call)) {
        this.restartBreaches.push(`R-c ${call} open, its hook closed while taken back`);
      }
    }
  }

  /** Checks every cockpit's channel calls that had to be refused (M7). */
  checkTheRefusals(): void {
    for (const watch of this.#channelWatches) watch.checkTheRefusals();
  }

  /** The agent of the key writes in its record, if it runs: in the conversation it works in. */
  #recordFact(key: string, fact: Omit<RecordedFact, 'at'>): void {
    const conversationId = this.#agentConversation.get(key);
    if (conversationId !== undefined) {
      this.#recordFactIn(key, conversationId, { ...fact, at: new Date().toISOString() });
    }
  }

  /** The agent of the key writes in a conversation's record, if it runs. */
  #recordFactIn(key: string, conversationId: string, fact: RecordedFact): void {
    if (this.host.pidOf(key) === undefined) return;
    const recorded = this.#recorded.get(conversationId) ?? [];
    recorded.push(fact);
    this.#recorded.set(conversationId, recorded);
  }

  /**
   * What the key's agent records as it sends a hook: a prompt taken, a
   * call's result, a turn's end; and the dialogs it closes.
   */
  #recordTheHook(key: string, path: string): void {
    for (const event of this.#readHookAsSent({ key, path, body: {} }).events) {
      if (event.type === 'conversation') this.#agentConversation.set(key, event.conversationId);
      else if (event.type === 'prompt-taken') {
        this.#recordFact(key, {
          kind: 'prompt',
          ...(event.prompt === undefined ? {} : { text: event.prompt }),
        });
      } else if (event.type === 'turn-ended' || event.type === 'turn-failed') {
        this.#recordFact(key, { kind: 'end' });
        this.#dialogsClosed(key);
      } else if (event.type === 'call-finished' || event.type === 'call-ended') {
        this.#recordFact(key, { kind: 'result', ref: event.ref });
        this.#dialogClosed(key, event.ref);
      } else if (event.type === 'ask-settled') this.#dialogClosed(key, event.ref);
      else if (event.type === 'batch-ended' && event.task === undefined) this.#dialogsClosed(key);
    }
  }

  /** The key's agent shows the dialog of a call in its terminal, if it runs. */
  #showsItsDialog(key: string, call: string): void {
    if (this.host.pidOf(key) === undefined) return;
    this.#dialogs.set(key, (this.#dialogs.get(key) ?? new Set()).add(call));
    this.#showTheDialogs(key);
  }

  /** The key's agent closes the dialog of a call: its end, or its answer in the terminal. */
  #dialogClosed(key: string, call: string): void {
    this.#dialogs.get(key)?.delete(call);
    this.#showTheDialogs(key);
  }

  /** The key's agent closes every dialog of its turn: the turn ended, or was stopped. */
  #dialogsClosed(key: string): void {
    this.#dialogs.delete(key);
    this.#showTheDialogs(key);
  }

  /** Shows a dialog over the key's input box while its agent shows one, the input box once none: another screen a command showed stands. */
  #showTheDialogs(key: string): void {
    const shown = this.#shown.get(key);
    const asking = (this.#dialogs.get(key)?.size ?? 0) > 0;
    if (asking && shown === 'input-box') this.show(key, 'ask-dialog');
    else if (!asking && shown === 'ask-dialog') this.show(key, 'input-box');
  }

  /**
   * The listener of a cockpit closing goes with it: each hook it held for
   * an ask of a session's own is dropped, and the agent shows that ask's
   * dialog in its terminal.
   */
  #dialogsOfTheHooksDropped(cockpit: Cockpit): void {
    for (const ask of cockpit.asks.pending('*')) {
      const call = refOf(ask);
      if (!this.#taskAsks.has(ask.id) && this.#calls.get(ask.key)?.includes(call))
        this.#showsItsDialog(ask.key, call);
    }
  }

  /** The key's agent writes in its record, late, the calls it asked about while its record lagged. */
  recordCatchesUp(key: string): void {
    const lagging = this.#lagging.get(key) ?? [];
    this.#lagging.delete(key);
    for (const { conversationId, fact } of lagging) this.#recordFactIn(key, conversationId, fact);
  }

  /** A time just past the idle timeout: 1 ms when there is none. */
  get pastTheIdleTimeoutMs(): number {
    return (this.#idleTimeoutMs ?? 0) + 1;
  }

  /** Attaches terminals to a key's session, or detaches them, as a page or a person does. */
  attach(key: string, count: number): void {
    this.#attached.set(key, count);
    this.host.attachTerminals(key, count);
  }

  get unitsOfWork(): UnitsOfWork {
    if (this.units === undefined) throw new Error('The units of work are not open.');
    return this.units;
  }

  /**
   * Shows a screen in a session: its input box, a start-up dialog, the
   * last prompt passed withdrawn into the box by an early Esc, nothing
   * yet, or the dialog of a call its agent asks about.
   */
  show(key: string, screen: Screen): void {
    this.#shown.set(key, screen);
    if (screen === 'blank') this.host.show(key, '');
    else if (screen === 'ask-dialog') this.host.show(key, stubScreen('dialog'));
    else if (screen === 'withdrawn') {
      // A prompt shown withdrawn while an interrupt runs is read so: its own turn rests (I7).
      if (this.#interruptsRunning.has(key)) this.#restSeenInTheInterrupt.add(key);
      this.host.show(key, withdrawnScreen(this.lastPrompt.get(key) ?? ''));
    } else this.host.show(key, stubScreen(screen === 'dialog' ? 'onboarding' : 'input-box'));
  }

  /**
   * Makes the transcript of the key's session record an interruption, as the
   * driver reports it. While no follow reads the session's transcript (its
   * launch not yet started on the host, or its session being taken back)
   * the core does not hear it, and its own turn goes on.
   */
  recordInterruption(key: string): void {
    this.#recordFact(key, { kind: 'marker' });
    const conversationId = this.sessions.conversationOf(key);
    const following = this.#driver.follows.findLast(
      (each) => !each.stopped && each.conversation.conversationId === conversationId,
    );
    // An agent that runs writes it whether or not a cockpit reads its record: a reading later sees it.
    this.#recordFact(key, { kind: 'marker' });
    this.#dialogsClosed(key);
    if (following === undefined) {
      // A session being taken back: its follow, from its last reading, reads it.
      const found = this.#now.adoptions.get(key)?.found.conversationId;
      if (found !== undefined && this.#isAdopting(key) && this.host.pidOf(key) !== undefined)
        this.#markersUnread.set(found, (this.#markersUnread.get(found) ?? 0) + 1);
      return;
    }
    this.#sessionStarts(key);
    this.#hearing = 'marker';
    try {
      following.report([{ type: 'interrupted' }]);
    } finally {
      this.#hearing = undefined;
    }
    this.#ownTurnMoved(key, true);
  }

  /** The terminals' holds of the core, each counted while it lasts. */
  #countedHolds(cockpit: () => Cockpit): TerminalHolds {
    const holds = createTerminalHolds();
    return {
      ...holds,
      hold: (key) => {
        this.#pageKeysHeld.set(key, (this.#pageKeysHeld.get(key) ?? 0) + 1);
        const release = holds.hold(key);
        let released = false;
        return () => {
          if (!released) {
            released = true;
            // A closed cockpit's holds were forgotten with it.
            if (cockpit() === this.#now)
              this.#pageKeysHeld.set(key, (this.#pageKeysHeld.get(key) ?? 1) - 1);
          }
          release();
        };
      },
    };
  }

  /** The agent's process of the key exits by itself, as the host will report it. */
  processGone(key: string): void {
    // What the core saw of its turn stands; what it may hear from now on is not sure.
    this.#gone.add(key);
    this.host.exit(key);
  }

  /** Makes a call, kept to see whether it settles. */
  call(label: string, promise: Promise<unknown>): void {
    const call: Call = { label, settled: false };
    this.calls.push(call);
    promise.then(
      () => {
        call.settled = true;
      },
      (failure: unknown) => {
        call.settled = true;
        call.failure = failure;
      },
    );
  }

  /** Runs a job, as the app asks. */
  run(job: string, file: File, fresh: boolean): void {
    const key = keyOf(file);
    this.#removals.delete(key);
    const prompt = this.lastPrompt.get(key) ?? '';
    const told = this.#toldOf(key);
    this.#toldBeforeRun.set(key, this.#activityOf.get(key)?.length ?? 0);
    // Its prompt is handed from now on, not before: one handed earlier was another call's.
    this.#handedAt.delete(key);
    const running = this.unitsOfWork.run(job, { file }, { fresh });
    running.then(
      ({ action }) => action === 'started' && this.#noteTheAppsPrompt(key, told, prompt),
      () => this.#notHanded(key, prompt),
    );
    this.call(`run ${job} ${file}`, running);
  }

  /** Sends a prompt, as the app asks. */
  send(file: File, prompt: string): void {
    const key = keyOf(file);
    const told = this.#toldOf(key);
    this.#handedAt.delete(key);
    const sending = this.unitsOfWork.send(key, prompt);
    sending.then(
      ({ action }) => action === 'sent' && this.#noteTheAppsPrompt(key, told, prompt),
      () => this.#notHanded(key, prompt),
    );
    this.call(`send ${file}`, sending);
  }

  /**
   * Drops the handing of a run's or send's prompt once the call failed: the
   * agent did not take it, its box cleared, so that a take of its text heard
   * later is none of the app's, though a launch still to settle has the same.
   */
  #notHanded(key: string, prompt: string): void {
    if (this.#handedAt.get(key)?.text === prompt) this.#handedAt.delete(key);
  }

  /** Removes a unit of work, as the app asks. */
  remove(key: string): void {
    const removal = { resolved: false };
    this.#removals.set(key, removal);
    this.#everRemoved.add(key);
    const toldBefore = this.#activityOf.get(key)?.at(-1)?.cursor;
    const removing = this.unitsOfWork.remove(key).then(({ action }) => {
      removal.resolved = true;
      const removed = this.#appTurnsRemoved.get(key) ?? new Set();
      for (const { turn } of this.#appTurnsTold.get(key) ?? []) removed.add(turn);
      this.#appTurnsRemoved.set(key, removed);
      this.#appTurnsTold.delete(key);
      this.#promptToldAt.delete(key);
      if (action === 'removed' && toldBefore !== undefined)
        this.#checkNothingHeldOf(key, toldBefore);
    });
    this.call(`remove ${key}`, removing);
  }

  /** Records an event of a key's activity, and checks the cursor and the source rules on it. */
  #seeActivity(key: string, event: LiveActivityEvent): void {
    const told = this.#activityOf.get(key) ?? [];
    const before = told.at(-1);
    if (before !== undefined && placeOf(event.cursor) <= placeOf(before.cursor)) {
      this.activityBreaches.push(`${key} cursor ${event.cursor} after ${before.cursor}`);
    }
    told.push(event);
    this.#activityOf.set(key, told);
    this.#seeTheTurn(key, event);
    this.#seeTheSession(key, event);
    this.#seeTheConversation(key, event);
    if (event.type !== 'prompt') return;
    this.#promptsOf.set(key, [...(this.#promptsOf.get(key) ?? []), event]);
    if (this.#removals.get(key)?.resolved !== false) this.#promptToldAt.set(key, event.at);
    if (event.text === TERMINAL_PROMPT && event.source === 'app') {
      this.activityBreaches.push(`${key} a prompt typed in the terminal told app`);
    }
  }

  /**
   * Checks the turn an event is told in: one of the record (a message, an
   * interruption) is told in any turn, its own; every other event carries
   * the turn open, as the prompts and the ends told it. A marker closes the
   * open turn only when it is its own; a conversation's beginning carries
   * no turn and closes none.
   */
  #seeTheTurn(key: string, event: LiveActivityEvent): void {
    const open = this.#openTurnOf.get(key) ?? null;
    if (event.type === 'conversation-began') {
      // Of no turn, and closing none: what the turn open tells after it is still that turn's.
      if ('turn' in event) this.activityBreaches.push(`${key} a conversation began in a turn`);
      return;
    }
    if (event.type === 'prompt') {
      this.#openTurnOf.set(key, event.turn);
      return;
    }
    if (event.type === 'message') return;
    if (event.type === 'interrupted') {
      if (open !== null && event.turn === open) this.#openTurnOf.set(key, null);
      return;
    }
    if (event.turn !== (open ?? undefined)) {
      this.activityBreaches.push(
        `${key} ${event.type} told in turn ${event.turn} while ${open} is open`,
      );
    }
    if (event.type === 'turn-ended') this.#openTurnOf.set(key, null);
  }

  /** The key's activity forgotten: its mapping starts anew, and so do what the world counts of it. */
  #forgotten(key: string): void {
    this.#openTurnOf.delete(key);
    this.#conversationTold.delete(key);
    this.#movesOf.delete(key);
    this.#beganUntold.delete(key);
    this.#markersBefore.set(key, this.#markersOf(key).length);
    this.#conversationOfEvents.delete(key);
    this.#conversationOrder.delete(key);
    this.#checkTheAppsPromptsOf(key);
    this.#appsPrompts.delete(key);
    this.#promptsTaken.delete(key);
    this.#promptsOf.delete(key);
    this.#handedAt.delete(key);
  }

  /** Names the next turn of the key's agent. */
  nameTurn(key: string): string {
    this.#turnsNamed += 1;
    const turn = `turn-${this.#turnsNamed}`;
    this.#turnsOf.set(key, [...(this.#turnsOf.get(key) ?? []), turn]);
    return turn;
  }

  /**
   * The record of the key's session reaches an entry: its last prompt's,
   * its last call's or that call's result, its turn's end, a compaction's
   * boundary, or a task's notification.
   */
  recordEntry(key: string, entry: RecordedEntry): void {
    const call = this.#calls.get(key)?.at(-1) ?? 'call-none';
    const anchor: RecordAnchor =
      entry === 'turnEnd'
        ? { turnEnd: true }
        : entry === 'prompt'
          ? { prompt: this.#turnsOf.get(key)?.at(-1) ?? 'turn-none' }
          : entry === 'call'
            ? { call }
            : entry === 'result'
              ? { result: call }
              : entry === 'compaction'
                ? { compaction: true }
                : { notification: TASKS[0] };
    this.#reportFromTheRecord(key, [{ type: 'recorded', anchor }]);
  }

  /**
   * The agent's SessionStart, before anything else it tells or writes: it
   * names the conversation, the launch's. Once per start of the key's agent.
   */
  #sessionStarts(key: string): void {
    if (this.#started.has(key)) return;
    const conversationId = this.sessions.conversationOf(key);
    if (conversationId === undefined) return;
    this.#started.add(key);
    this.receive(key, `${CONVERSATION_PATH}${conversationId}`);
  }

  /** Notes each launch's conversation, and the one its key leaves (A8). */
  #watchTheLaunches(): void {
    const { sessions } = this;
    const launch = sessions.launch.bind(sessions);
    sessions.launch = (asked) => {
      const left = asked.resume
        ? undefined
        : (sessions.conversationOf(asked.key) ?? this.records.get(asked.key)?.conversationId);
      // A resume of a conversation launched before its agent named it: that launch's move still stands.
      if (!(asked.resume && this.#launchedIn.has(asked.conversationId))) {
        this.#launchedIn.set(asked.conversationId, { left });
      }
      return launch(asked);
    };
  }

  /** Reports facts read from the record of the key's session, as the driver's transcript watch does. */
  #reportFromTheRecord(key: string, facts: DriverEvent[]): void {
    this.#sessionStarts(key);
    const conversationId = this.sessions.conversationOf(key);
    const following = this.#driver.follows.findLast(
      (each) => !each.stopped && each.conversation.conversationId === conversationId,
    );
    this.#hearing = 'marker';
    try {
      following?.report(
        following === undefined
          ? facts
          : this.#spanned(following.conversation.conversationId, facts),
      );
    } finally {
      this.#hearing = undefined;
    }
  }

  /** Gives the record's facts of one entry their span, the entry written after the conversation's last. */
  #spanned(conversation: string, facts: readonly DriverEvent[]): DriverEvent[] {
    const from = this.#recordSize.get(conversation) ?? 0;
    this.#recordSize.set(conversation, from + 10);
    const span = { conversation, from, to: from + 10 };
    return facts.map((fact) =>
      fact.type === 'message' ||
      fact.type === 'interrupted' ||
      fact.type === 'recorded' ||
      fact.type === 'command-done'
        ? { ...fact, span }
        : fact,
    );
  }

  /** Notes what the activity was told of a key, for the checks: prompts taken, moves (A8). */
  #noteTold(key: string, facts: readonly DriverEvent[]): void {
    const taken = facts.filter((fact) => fact.type === 'prompt-taken').length;
    this.#promptsTaken.set(key, (this.#promptsTaken.get(key) ?? 0) + taken);
    // The activity's mapping of the key begins in the conversation the session works in then.
    if (!this.#conversationTold.has(key)) {
      this.#conversationTold.set(key, this.sessions.conversationOf(key) ?? '');
    }
    for (const fact of facts) {
      if (fact.type !== 'conversation') continue;
      const before = this.#conversationTold.get(key);
      const launched = this.#launchedIn.get(fact.conversationId);
      this.#launchedIn.delete(fact.conversationId);
      // A launch's SessionStart moves from the conversation the key had then (none for a resume); the agent's own, from the one it worked in.
      const left = launched === undefined ? before : launched.left;
      if (left !== undefined && left !== '' && left !== fact.conversationId) {
        this.#movesOf.set(key, [...(this.#movesOf.get(key) ?? []), fact.conversationId]);
      } else if (launched !== undefined && left === undefined) {
        // The key had no conversation the cockpit kept (its last launch failed): no move to tell.
        this.#beganUntold.set(key, fact.conversationId);
      }
      this.#conversationTold.set(key, fact.conversationId);
    }
  }

  /** The key's session ended: its turns and tasks are of an earlier session from now on (A6). */
  #closeTheSession(key: string): void {
    const turns = this.#closedTurns.get(key) ?? new Set();
    for (const turn of this.#sessionTurns.get(key) ?? []) turns.add(turn);
    this.#closedTurns.set(key, turns);
    const tasks = this.#closedTasks.get(key) ?? new Set();
    for (const task of this.#sessionTasks.get(key) ?? []) tasks.add(task);
    this.#closedTasks.set(key, tasks);
    this.#sessionTurns.delete(key);
    this.#sessionTasks.delete(key);
  }

  /**
   * Checks A6 and A7 on an event: it carries no turn of an earlier
   * session of its key, a task's finish names no task of one, and its
   * place in the agent's record is not before the last one's in the same
   * conversation.
   */
  #seeTheSession(key: string, event: LiveActivityEvent): void {
    const turn = 'turn' in event ? event.turn : undefined;
    if (turn !== undefined) {
      if (this.#closedTurns.get(key)?.has(turn))
        this.activityBreaches.push(`${key} ${event.type} in ${turn} of an earlier session`);
      if (event.type === 'prompt')
        this.#sessionTurns.set(key, (this.#sessionTurns.get(key) ?? new Set()).add(turn));
    }
    if (event.type === 'task-started') {
      this.#closedTasks.get(key)?.delete(event.task.id);
      this.#sessionTasks.set(key, (this.#sessionTasks.get(key) ?? new Set()).add(event.task.id));
    }
    if (event.type === 'task-finished' && this.#closedTasks.get(key)?.has(event.task.id)) {
      this.activityBreaches.push(`${key} task ${event.task.id} of an earlier session finished`);
    }
    if (event.type === 'prompt' && event.source === 'app' && event.turn !== undefined) {
      const told = { turn: event.turn, conversation: event.conversation };
      this.#appTurnsTold.set(key, [...(this.#appTurnsTold.get(key) ?? []), told]);
    }
    const place = this.activity.placeBefore(key, event.cursor);
    if (place === undefined) return;
    const order = this.#conversationOrder.get(key) ?? [];
    if (order.at(-1) !== place.conversation) {
      if (order.includes(place.conversation)) {
        this.activityBreaches.push(
          `${key} placed back in ${place.conversation} after ${order.at(-1)}`,
        );
      }
      this.#conversationOrder.set(key, [...order, place.conversation]);
    }
    if (place.offset === undefined) return;
    const last = this.#lastPlace.get(key);
    if (
      last !== undefined &&
      last.conversation === place.conversation &&
      (place.offset < last.offset || (place.offset === last.offset && place.k < last.k))
    ) {
      this.activityBreaches.push(
        `${key} placed at ${place.offset}.${place.k} after ${last.offset}.${last.k} in ${place.conversation}`,
      );
    }
    this.#lastPlace.set(key, {
      conversation: place.conversation,
      offset: place.offset,
      k: place.k,
    });
  }

  /** Checks A8 on an event: its conversation changes only at a marker, which names the new one. */
  #seeTheConversation(key: string, event: LiveActivityEvent): void {
    const before = this.#conversationOfEvents.get(key);
    this.#conversationOfEvents.set(key, event.conversation);
    if (event.type === 'conversation-began') {
      if (event.conversation === before) {
        this.activityBreaches.push(`${key} began ${event.conversation} it already worked in`);
      }
      return;
    }
    if (this.#beganUntold.get(key) === event.conversation) this.#beganUntold.delete(key);
    else if (before !== undefined && before !== '' && event.conversation !== before) {
      this.activityBreaches.push(
        `${key} ${event.type} in ${event.conversation} with no marker after ${before}`,
      );
    }
  }

  /**
   * Checks A8 once drained: each key's moves told the activity, each by one
   * marker in order, with the launch's reason, `cleared` for the agent's own; once closed, the first of them.
   */
  checkTheMoves(): void {
    for (const key of KEYS) {
      const told = this.#markersOf(key).slice(this.#markersBefore.get(key) ?? 0);
      const heard = this.#movesOf.get(key) ?? [];
      // A close drops the followers and what the order still held: a move held then is never
      // told, so a closed world's markers are the first of its moves, in order.
      const moves = this.closed ? heard.slice(0, told.length) : heard;
      if (
        told.length !== moves.length ||
        told.some((marker, index) => marker.conversation !== moves[index])
      ) {
        this.activityBreaches.push(
          `${key} moved to ${heard.join(', ') || 'none'}, told ${told.map((marker) => marker.conversation).join(', ') || 'none'}`,
        );
        continue;
      }
      const history = this.records.get(key)?.history ?? [];
      for (const marker of told) {
        if (marker.type !== 'conversation-began') continue;
        const expected = marker.conversation.startsWith(CLEARED)
          ? 'cleared'
          : history.find(
              (entry) => entry.conversationId === marker.conversation && entry.action === 'started',
            )?.reason;
        if (expected !== undefined && marker.reason !== expected) {
          this.activityBreaches.push(
            `${key} ${marker.conversation} began ${marker.reason}, not ${expected}`,
          );
        }
      }
    }
  }

  #markersOf(key: string): LiveActivityEvent[] {
    return (this.#activityOf.get(key) ?? []).filter((event) => event.type === 'conversation-began');
  }

  /**
   * The agent of the key moves to a conversation of its own, as `/clear`
   * does: while it is idle, typed by a person once the agent's record
   * holds the turn before (what the hooks told of it is out by then).
   */
  async clear(key: string): Promise<void> {
    await vi.advanceTimersByTimeAsync(ACTIVITY_RECORD_WAIT_MS);
    if (this.sessions.session(key)?.state !== 'idle') return;
    this.#clears += 1;
    this.receive(key, `${CONVERSATION_PATH}${CLEARED}${this.#clears}`);
  }

  /** Checks E1 once drained: the app's turns each key's record holds. */
  checkTheAppTurnsKept(): void {
    for (const key of KEYS) {
      const record = this.records.get(key);
      const kept = record?.appTurns ?? [];
      const removed = this.#appTurnsRemoved.get(key) ?? new Set();
      const stale = kept.filter((turn) => removed.has(turn));
      if (stale.length > 0)
        this.activityBreaches.push(`${key} record keeps ${stale} of before its removal`);
      if (this.#everRemoved.has(key) || record === undefined) continue;
      // History reads only the conversations the record lists: a launch that failed after its
      // agent took the prompt lists none, and its turn, kept or not, is never read.
      const listed = new Set([
        record.conversationId,
        ...record.earlierConversations,
        ...record.history.map((entry) => entry.conversationId),
      ]);
      const toldAll = this.#appTurnsTold.get(key) ?? [];
      const told = toldAll.flatMap(({ turn, conversation }) =>
        listed.has(conversation) ? [turn] : [],
      );
      const anyTold = new Set(toldAll.map(({ turn }) => turn));
      if (
        told.some((turn) => !kept.includes(turn)) ||
        kept.some((turn) => !anyTold.has(turn) && !this.#appTurnsKeptAtARestart.has(turn)) ||
        new Set(kept).size !== kept.length
      ) {
        this.activityBreaches.push(`${key} record keeps app turns ${kept}, told ${told}`);
      }
    }
  }

  /**
   * Checks A5 once drained: a fact told now to each key's activity is
   * given at once (nothing is held back before it), and every prompt its
   * agent took was told once.
   */
  checkNothingHeld(): void {
    for (const key of KEYS) {
      const told = this.#activityOf.get(key) ?? [];
      const before = told.length;
      // A compaction is held for its boundary: the probe tells both, as the record would.
      this.activity.told(key, [
        { type: 'compaction-ended', done: { trigger: 'manual' } },
        { type: 'recorded', anchor: { compaction: true } },
      ]);
      const after = this.#activityOf.get(key) ?? [];
      if (after.length !== before + 1 || after.at(-1)?.type !== 'compacted') {
        this.activityBreaches.push(`${key} something still held once drained`);
      }
      if (this.#everRemoved.has(key)) continue;
      const prompts = after.filter((event) => event.type === 'prompt').length;
      const taken = this.#promptsTaken.get(key) ?? 0;
      if (prompts !== taken) {
        this.activityBreaches.push(`${key} ${taken} prompts taken, ${prompts} told`);
      }
    }
  }

  /** How many prompts the key's agent was heard taking since its last forget. */
  #toldOf(key: string): number {
    return this.#promptsTaken.get(key) ?? 0;
  }

  /**
   * Notes the prompts the key's agent was heard taking from the handing of
   * a run's or send's prompt until the call resolved, for
   * {@link checkTheAppsPrompts}: they are told a moment later. One taken
   * before it was handed, a run's typed prompt still to type among them, is
   * no prompt the app sent.
   */
  #noteTheAppsPrompt(key: string, told: number, prompt: string): void {
    const handed = this.#handedAt.get(key);
    // Handed before the call, or another prompt handed since (a send typed ahead of a run's).
    if (handed === undefined || handed.heard < told) return;
    if (handed.text.trimEnd() !== prompt.trimEnd()) return;
    const noted = { from: handed.heard, to: this.#toldOf(key), text: prompt };
    this.#appsPrompts.set(key, [...(this.#appsPrompts.get(key) ?? []), noted]);
  }

  /**
   * Checks the prompt of each run or send that the agent took, once told:
   * of those taken from its handing until its call resolved, one with its
   * text is the app's (unless one had no text, which no note can match, or
   * was the agent's own).
   */
  checkTheAppsPrompts(): void {
    for (const key of KEYS) this.#checkTheAppsPromptsOf(key);
  }

  #checkTheAppsPromptsOf(key: string): void {
    for (const { from, to, text } of this.#appsPrompts.get(key) ?? []) {
      const prompts = (this.#promptsOf.get(key) ?? [])
        .slice(from, to)
        .flatMap((event) => (event.type === 'prompt' ? [event] : []));
      if (prompts.some((event) => event.text === undefined || event.source === 'agent')) continue;
      const same = prompts.filter((event) => event.text === text);
      if (same.length > 0 && !same.some((event) => event.source === 'app')) {
        this.activityBreaches.push(
          `${key} the app's prompt told ${same.map((e) => e.source).join(',')}`,
        );
      }
    }
  }

  /** Checks a follow opened once a key was removed: nothing it holds was told before the remove was asked. */
  #checkNothingHeldOf(key: string, toldBefore: string): void {
    if (this.closed) return;
    const held: LiveActivityEvent[] = [];
    this.activity.follow(key, (event) => held.push(event))();
    const old = held.filter((event) => placeOf(event.cursor) <= placeOf(toldBefore));
    if (old.length > 0)
      this.activityBreaches.push(`${key} held ${old.length} of before its removal`);
  }

  /** Checks each key never removed: its follower from the open was given what is held, no more, no less. */
  checkTheActivityHeld(): void {
    for (const key of KEYS) {
      if (this.#everRemoved.has(key)) continue;
      const held: LiveActivityEvent[] = [];
      this.activity.follow(key, (event) => held.push(event))();
      if (!isDeepStrictEqual(held, this.#activityOf.get(key) ?? [])) {
        this.activityBreaches.push(`${key} its follower was given other than what is held`);
      }
    }
  }

  /**
   * Makes the transcript of the key's session record, late, the
   * interruption of the turn before the one last told in that session: it
   * is told in its own turn, and the turn open goes on.
   */
  recordStaleInterruption(key: string): void {
    const toldAt = this.#promptToldAt.get(key);
    if (toldAt === undefined || this.#removals.get(key)?.resolved === false) return;
    const prompts = (this.#activityOf.get(key) ?? [])
      .slice(this.#toldBeforeRun.get(key) ?? 0)
      .filter((event) => event.type === 'prompt')
      .filter((event) => Date.parse(event.at) >= (this.#startedAt.get(key) ?? 0));
    const earlier = prompts.at(-2)?.turn;
    if (earlier === undefined) return;
    const told = this.#activityOf.get(key)?.length ?? 0;
    this.#reportFromTheRecord(key, [
      { type: 'interrupted', at: new Date(Date.parse(toldAt) - 1).toISOString(), turn: earlier },
    ]);
    const markers = (this.#activityOf.get(key) ?? []).slice(told);
    if (markers.some((event) => event.type !== 'interrupted' || event.turn !== earlier)) {
      this.activityBreaches.push(`${key} a late marker of ${earlier} told otherwise`);
    }
  }

  /** Each conversation of a removed record that the key's record names again: `<key> <conversation>`. */
  removedConversationsKept(): string[] {
    return [...this.#removedConversations].flatMap(([key, removed]) => {
      const record = this.records.get(key);
      if (record === undefined) return [];
      return conversationsOf(record)
        .filter((conversationId) => removed.has(conversationId))
        .map((conversationId) => `${key} ${conversationId}`);
    });
  }

  /** The keys removed and not run since that are still listed, or still recorded. */
  removedButKnown(): string[] {
    const listed = new Set((this.units?.list() ?? []).map((session) => session.key));
    return [...this.#removals]
      .filter(([key, { resolved }]) => resolved && (listed.has(key) || this.records.get(key)))
      .map(([key]) => key);
  }

  unsettled(): string[] {
    return this.calls.filter((call) => !call.settled).map((call) => call.label);
  }

  /** The calls that failed with anything but what an app is told: a fault of the cockpit's. */
  faults(): string[] {
    return this.calls
      .filter(({ failure }) => failure !== undefined && !isToldToTheApp(failure))
      .map(({ label, failure }) => `${label}: ${String(failure)}`);
  }

  close(): void {
    const cockpit = this.#now;
    this.#cutTheChannelCalls(cockpit);
    this.#dialogsOfTheHooksDropped(cockpit);
    cockpit.closed = true;
    if (cockpit.units !== undefined) this.call('close', cockpit.units.close());
    cockpit.channels.close();
    cockpit.sessions.close();
    cockpit.activity.close();
  }

  /** The agent of the key calls `awaitReview`, its own call or a task's: only an agent on the host calls. */
  request(key: string, task?: Task, held = false): void {
    if (this.host.pidOf(key) === undefined) return;
    this.#sessionStarts(key);
    if (task !== undefined && this.sessions.session(key)?.state === 'starting') return;
    if (task !== undefined && this.sessions.session(key)?.state === 'idle')
      this.#idleBeneath.add(key);
    this.#calledWhileAdopting(key);
    const made = this.channel.call(
      key,
      'awaitReview',
      { ...(task === undefined ? {} : { task }), held },
      (path) => this.receive(key, path),
    );
    this.#recordTheChannelCall(key, made, task);
  }

  /**
   * The agent records a call of the channel's it made, and hears its end
   * later: a task's calls are in its own record; the session's, in the
   * conversation its agent works in.
   */
  #recordTheChannelCall(key: string, made: MadeCall | undefined, task: Task | undefined): void {
    const conversationId = this.#agentConversation.get(key);
    if (made === undefined || task !== undefined || conversationId === undefined) return;
    this.#recordFact(key, { kind: 'call', ref: made.ref, channel: made.message });
    this.#channelCalls.push({
      key,
      made,
      conversationId,
      cockpit: this.#now,
      over: false,
      cut: false,
    });
  }

  /** The agent of the key calls `next_assignment`, its own call or a task's: it waits for work. */
  awaitWork(key: string, task?: Task): void {
    if (this.host.pidOf(key) === undefined) return;
    this.#sessionStarts(key);
    if (task !== undefined && this.sessions.session(key)?.state === 'starting') return;
    if (task !== undefined && this.sessions.session(key)?.state === 'idle')
      this.#idleBeneath.add(key);
    this.#calledWhileAdopting(key);
    const made = this.channel.call(
      key,
      NEXT_ASSIGNMENT,
      { ...(task === undefined ? {} : { task }), arguments: {} },
      (path) => this.receive(key, path),
    );
    this.#recordTheChannelCall(key, made, task);
  }

  /**
   * The agent of the key returns a result: for the assignment it was last
   * handed, for one drawn from every id ever issued, or one that does not
   * fit.
   */
  returnWork(key: string, how: 'held' | 'another-id' | 'misfit', pick: number): void {
    const result = how === 'misfit' ? RESULTS.misfit : RESULTS.fits;
    const assignment = how === 'another-id' ? this.#assignmentEver(pick) : this.#handedTo(key);
    this.#callTheLoop(key, RETURN_CHECK, { assignment, result });
  }

  /** The agent of the key says the assignment it was last handed cannot be done. */
  failWork(key: string): void {
    this.#callTheLoop(key, FAIL_ASSIGNMENT, {
      assignment: this.#handedTo(key),
      reason: 'No such house.',
    });
  }

  /** The id of the assignment the key's agent was last handed; one never issued while it was handed none. */
  #handedTo(key: string): string {
    return this.#handed.get(key) ?? NO_SUCH_ASSIGNMENT;
  }

  /** One of every id ever issued for an assignment; one never issued while there is none. */
  #assignmentEver(pick: number): string {
    const ever = this.#assignmentsIssued;
    return ever[pick % Math.max(ever.length, 1)] ?? NO_SUCH_ASSIGNMENT;
  }

  /** A call of the agent's own to a tool of the loop that names an assignment: only an agent on the host calls. */
  #callTheLoop(key: string, tool: CalledTool, args: unknown): void {
    if (this.host.pidOf(key) === undefined) return;
    this.#sessionStarts(key);
    this.#calledWhileAdopting(key);
    const made = this.channel.call(key, tool, { arguments: args }, (path) =>
      this.receive(key, path),
    );
    this.#recordTheChannelCall(key, made, undefined);
  }

  /** Checks every cockpit's calls of `assign` and `cancel`: each settled (W5). */
  checkTheAppsLoopCalls(): void {
    for (const watch of this.#channelWatches) watch.checkTheAppsLoopCalls();
  }

  /**
   * The agent hears the end of each call of the channel's the cockpit open
   * now ended: answered, refused, or its stream ended by a cancel or a
   * close of its connection.
   */
  seeTheChannelCallsEnd(): void {
    for (const each of this.#channelCalls) {
      if (each.over || each.cut || each.cockpit !== this.#now) continue;
      const { status, ended } = each.made.exchange;
      if (ended || (status !== undefined && status !== 200)) this.#channelCallEnded(each);
    }
  }

  /** The agent records a call of the channel's ended, and its tool hook tells it. */
  #channelCallEnded(each: ChannelCallMade): void {
    each.over = true;
    if (this.host.pidOf(each.key) !== undefined)
      this.receive(each.key, `${CALL_ENDED_PATH}${each.made.ref}`);
  }

  /**
   * A cockpit closes under the calls of the channel's still open on it:
   * their streams end with no result, which the agent does not see; it
   * waits on each still.
   */
  #cutTheChannelCalls(cockpit: Cockpit): void {
    this.seeTheChannelCallsEnd();
    for (const each of this.#channelCalls) {
      if (each.cockpit === cockpit && !each.over) each.cut = true;
    }
  }

  /**
   * The agent cancels one of the key's calls of the channel's, or closes
   * its connection: one of the cockpit open now, as the channel then
   * settles it; or one it still waits on of a cockpit closed under it,
   * which it gives up by its own limit, its tool hook telling the call
   * ended.
   */
  giveUpACall(key: string, pick: number, closes: boolean): void {
    const ofThisCockpit = this.channel.callsOf(key);
    const cut = this.#channelCalls.filter((each) => each.key === key && each.cut && !each.over);
    const at = pick % Math.max(ofThisCockpit + cut.length, 1);
    const earlier = cut[at - ofThisCockpit];
    if (earlier === undefined) {
      const made = this.channel.pick(key, at);
      if (closes) this.channel.closeConnection(key, at);
      else this.channel.cancel(key, at);
      const tracked = this.#channelCalls.find((each) => each.made === made && !each.over);
      if (tracked !== undefined) this.#channelCallEnded(tracked);
      return;
    }
    if (this.host.pidOf(key) === undefined) return;
    this.#channelCallEnded(earlier);
  }

  /** The agent of the key publishes a notice, or calls with an input that does not fit. */
  notice(key: string, misfit: boolean): void {
    if (this.host.pidOf(key) === undefined) return;
    this.#sessionStarts(key);
    const message = misfit ? 'awaitReview' : 'publishModel';
    this.#calledWhileAdopting(key);
    this.channel.call(key, message, { misfit }, (path) => this.receive(key, path));
  }

  /** Notes a channel call of the key's agent that reaches a cockpit taking its session back. */
  #calledWhileAdopting(key: string): void {
    if (this.hooks.tokenOf(key) !== undefined) this.#heardWhileAdopting(key);
  }

  /** The held bodies of the key's channel calls are sent. */
  releaseCalls(key: string): Promise<void> {
    this.#calledWhileAdopting(key);
    return this.channel.releaseHeld(key);
  }

  /** A call with the key's previous launch's token, as an agent left from it would make. */
  requestWithEarlierToken(key: string): void {
    this.channel.callWithEarlierToken(key);
  }

  /**
   * Lets time pass every bound a few times over, every agent exiting as
   * soon as it starts: the operations still queued on a key, each of which
   * may launch its session again, run out too.
   */
  async drain(): Promise<void> {
    // Every reading still held is given, late: the cockpit opens, and the app's calls go in.
    for (const key of [...this.#heldReadings.keys()]) this.giveStanding(key);
    await vi.advanceTimersByTimeAsync(0);
    await this.letTheAppIn();
    for (let waited = 0; waited < DRAIN_MS; waited += DRAIN_STEP_MS) {
      for (const key of KEYS) this.host.exit(key);
      // An operation queued may have begun to take a session back meanwhile.
      for (const key of [...this.#heldReadings.keys()]) this.giveStanding(key);
      await vi.advanceTimersByTimeAsync(DRAIN_STEP_MS);
    }
    // What the activity's order still holds waits for its record no longer than this.
    await vi.advanceTimersByTimeAsync(ACTIVITY_RECORD_WAIT_MS);
  }

  /**
   * The agent asks about a new call: held for the app, on a request the
   * interrupt's reply stops or on one only keys stop, or in its terminal
   * only, its record holding the call or lagging it.
   */
  ask(key: string, way: 'held' | 'held-by-keys' | 'in-terminal' | 'elicited' | 'lagging'): void {
    const call = `call-${[...this.#calls.values()].flat().length + 1}`;
    this.#calls.set(key, [...(this.#calls.get(key) ?? []), call]);
    const tool = way === 'elicited' ? FORM_TOOL : 'Bash';
    // The agent records its call before it asks about it, or a moment after it shows its dialog.
    if (way !== 'lagging') this.#recordFact(key, { kind: 'call', ref: call, tool });
    else this.#lagBehind(key, { kind: 'call', ref: call, tool, at: new Date().toISOString() });
    // A held elicitation takes no reply: keys stop its turn.
    if (way === 'held-by-keys' || way === 'elicited') this.#callsByKeys.add(call);
    if (way === 'elicited') this.#elicitations.set(key, [...this.#elicitationsOf(key), call]);
    const held = this.holds.held.length;
    const opened = this.asks.pending(key).length;
    const path = {
      held: ASK_PATH,
      'held-by-keys': ASK_BY_KEYS_PATH,
      'in-terminal': ASKED_IN_TERMINAL_PATH,
      elicited: ELICITED_PATH,
      lagging: ASKED_IN_TERMINAL_PATH,
    };
    this.receive(key, `${path[way]}${call}`);
    const hook = this.holds.held[held];
    if (hook !== undefined) this.#callOfHeld.set(hook, call);
    if (way === 'elicited') this.#checkTheHold(call, hook, this.asks.pending(key).length > opened);
    // An ask held for the app shows no dialog until its hook is let go; a form let go at once does.
    const inTheTerminal =
      way === 'in-terminal' ||
      way === 'lagging' ||
      (way === 'elicited' && this.#elicitationsOption === 'terminal');
    if (inTheTerminal) this.#showsItsDialog(key, call);
  }

  /** The key's agent will write an entry of its record late, in the conversation it works in now. */
  #lagBehind(key: string, fact: RecordedFact): void {
    const conversationId = this.#agentConversation.get(key);
    if (this.host.pidOf(key) === undefined || conversationId === undefined) return;
    this.#lagging.set(key, [...(this.#lagging.get(key) ?? []), { conversationId, fact }]);
  }

  /**
   * A background task asks about a new call, a permission or a form, with
   * this many terminals attached, or the count failing.
   */
  taskAsk(key: string, task: Task, kind: 'permission' | 'form', count: 0 | 1 | 'failing'): void {
    // A task runs only once the session's own turn launched it: never in a session still starting.
    if (this.sessions.session(key)?.state === 'starting') return;
    const call = `task-call-${[...this.#taskCalls.values()].flat().length + 1}`;
    this.#taskCalls.set(key, [...(this.#taskCalls.get(key) ?? []), call]);
    this.#taskOfCall.set(call, task);
    if (count === 'failing')
      this.host.failNextCount(new SessionHostError('host-failed', 'tmux failed.'));
    else this.attach(key, count);
    if (kind === 'form') this.#elicitations.set(key, [...this.#elicitationsOf(key), call]);
    if (this.sessions.session(key)?.state === 'idle') this.#idleBeneath.add(key);
    const held = this.holds.held.length;
    this.receive(key, kind === 'form' ? taskElicitedPath(task, call) : taskAskPath(task, call));
    const hook = this.holds.held[held];
    if (hook === undefined) return;
    this.#callOfHeld.set(hook, call);
    if (kind !== 'form') return;
    this.#closingHooks.push(hook);
    // Held back while the cockpit may press keys into its session, an interrupt or its own
    // typing (I9), let go once they are over.
    if (this.#elicitationsOption === 'terminal' && !this.#mayPressKeys(key)) {
      this.taskBreaches.push(`form ${call} held under elicitations: terminal`);
    }
  }

  /** A person answers Yes on a task's ask in the terminal: its call, picked among every one the key's tasks asked, finishes. */
  taskYes(key: string, pick: number): void {
    const calls = this.#taskCalls.get(key) ?? [];
    const call = calls[pick % Math.max(calls.length, 1)];
    if (call !== undefined) this.receive(key, `${CALL_FINISHED_PATH}${call}`);
  }

  /** The agent closes a task's held hook (the task stopped, or its server gave up): one picked among those still open. */
  taskHookClosed(key: string, pick: number): void {
    const calls = new Set(this.#taskCalls.get(key));
    const open = this.holds.held.filter(
      (each) => each.end === 'open' && calls.has(this.#callOfHeld.get(each) ?? ''),
    );
    const hook = open[pick % Math.max(open.length, 1)];
    if (hook === undefined) return;
    this.#hearing = 'closed';
    try {
      hook.closeByAgent();
    } finally {
      this.#hearing = undefined;
    }
  }

  /** A page attaches its terminal to the key's session through the cockpit. */
  pageAttach(key: string): void {
    this.attach(key, 1);
    this.call(`attach ${key}`, this.sessions.attach(key, { columns: 80, rows: 24 }));
  }

  /**
   * An interrupt whose first key press waits in the host, while a terminal
   * attaches (and the watch ticks) or a task asks with one attached; then
   * the press goes in.
   */
  async interruptWithKeysHeld(
    key: string,
    meanwhile: 'attach' | 'task-asked' | 'task-form',
  ): Promise<void> {
    const pressed = this.host.holdNextSendKeys();
    this.call(`interrupt ${key}`, this.unitsOfWork.interrupt(key));
    await vi.advanceTimersByTimeAsync(0);
    if (meanwhile === 'attach') {
      this.attach(key, 1);
      await vi.advanceTimersByTimeAsync(ATTACH_INTERVAL_MS);
    } else if (meanwhile === 'task-asked') this.taskAsk(key, 'a1', 'permission', 1);
    // Under `elicitations: terminal` a task's form is the terminal's whatever the terminals.
    else this.taskAsk(key, 'a1', 'form', 0);
    pressed.open();
  }

  /**
   * Checks, at a tick of the attach watch's interval, that no busy or
   * waiting session holding no task's ask for the app was counted.
   */
  async tickTheWatch(): Promise<void> {
    const unheld = KEYS.filter(
      (key) => this.#countedOnlyWhileHeld(key) && (this.#countsOut.get(key) ?? 0) === 0,
    );
    const before = new Map(
      unheld.map((key) => [key, [this.#coresCounts(key), this.#taskAsksOpened.get(key) ?? 0]]),
    );
    await vi.advanceTimersByTimeAsync(ATTACH_INTERVAL_MS);
    for (const [key, [counts, opened]] of before) {
      // An ask opened and handed over within the tick was held, and counted, meanwhile.
      if ((this.#taskAsksOpened.get(key) ?? 0) > (opened ?? 0)) continue;
      if (this.#countedOnlyWhileHeld(key) && this.#coresCounts(key) > (counts ?? 0)) {
        this.taskBreaches.push(`I8 ${key} counted holding no task's ask`);
      }
    }
  }

  /** Whether the key's session is one the idle timeout never counts, and holds no task's ask for the app. */
  #countedOnlyWhileHeld(key: string): boolean {
    const state = this.sessions.session(key)?.state;
    if (state !== 'busy' && state !== 'waiting') return false;
    return !this.asks
      .pending(key)
      .some((ask) => ask.answerable === 'app' && this.#taskAsks.has(ask.id));
  }

  /** Checks, once every agent exited, that each hook handed to the terminal was released once and written nothing. */
  checkTheHandOvers(): void {
    for (const hook of this.#handedOver) {
      const call = this.#callOfHeld.get(hook);
      if (hook.releases !== 1) this.taskBreaches.push(`I4 ${call} released ${hook.releases} times`);
      if (hook.replies.length > 0) this.taskBreaches.push(`I4 ${call} written a reply`);
    }
  }

  /** Whether a pending ask is a background task's let go to the terminal. */
  #isTasksInTheTerminal(ask: Ask): boolean {
    return ask.answerable === 'terminal' && this.#taskAsks.has(ask.id);
  }

  /** Keeps whether the key's own turn is over: a turn's end or interruption, or a prompt or call of its. */
  #ownTurnMoved(key: string, over: boolean): void {
    if (over) this.#restSeenInTheInterrupt.add(key);
    // Being ended, or its process gone, the session may hear its hooks or not: nothing is sure of its turn.
    if (this.#ending.has(key) || this.#gone.has(key)) {
      this.#idleBeneath.delete(key);
      this.#ownTurnOver.delete(key);
      return;
    }
    this.#taskAskSettledSince.delete(key);
    if (over) this.#ownTurnOver.add(key);
    else {
      this.#idleBeneath.delete(key);
      this.#ownTurnOver.delete(key);
    }
  }

  #elicitationsOf(key: string): string[] {
    return this.#elicitations.get(key) ?? [];
  }

  /** An elicitation that opened an ask is held under `'app'` and never under `'terminal'`. */
  #checkTheHold(call: string, hook: FakeHeldHook | undefined, opened: boolean): void {
    if (hook !== undefined) this.#closingHooks.push(hook);
    if (this.#elicitationsOption === 'terminal' && hook !== undefined) {
      this.askBreaches.push(`elicitation ${call} held for the terminal`);
    }
    if (this.#elicitationsOption === 'app' && opened && hook === undefined) {
      this.askBreaches.push(`elicitation ${call} let go for the app`);
    }
  }

  /**
   * The driver tells how one of the key's elicitations ended: a person's
   * answer in the terminal, or nobody's; the one picked among every one the
   * key's agent asked, settled or not.
   */
  formEnded(key: string, pick: number, how: StubSettling): void {
    const refs = this.#elicitationsOf(key);
    const ref = refs[pick % Math.max(refs.length, 1)];
    if (ref === undefined) return;
    this.receive(key, askSettledPath(ref, how));
    if (how !== 'cancelled') return;
    // A server that gives up on a held request: the agent closes its hook too.
    for (const [hook, call] of this.#callOfHeld) {
      if (call === ref && this.holds.held.includes(hook)) hook.closeByAgent();
    }
  }

  /** Checks, once every agent exited, that no hook of an ask with a closing reply was let go or replied to twice. */
  checkTheClosingReplies(): void {
    for (const hook of this.#closingHooks) {
      const call = this.#callOfHeld.get(hook);
      if (hook.releases > 0 && !this.#handedOver.has(hook))
        this.askBreaches.push(`let go ${call} with {}`);
      if (hook.replies.length > 1)
        this.askBreaches.push(`replied ${hook.replies.length} times ${call}`);
    }
  }

  /**
   * A person answers Yes in the terminal: the oldest call of the key whose
   * ask is pending finishes (or its last call, its ask settled already),
   * told by the hook whose path begins so.
   */
  finishCall(key: string, hook: string): void {
    const calls = this.#calls.get(key) ?? [];
    const pending = new Set(this.asks.pending(key).map((ask) => ask.id));
    const call = calls.find((each) => pending.has(this.#askOfCall.get(each) ?? '')) ?? calls.at(-1);
    if (call !== undefined) this.receive(key, `${hook}${call}`);
  }

  /** A person answers a plain "No" in the terminal: the agent closes the oldest hook of the key it holds open. */
  closeHeld(key: string): void {
    const calls = new Set(this.#calls.get(key));
    const hook = this.holds.held.find(
      (each) => each.end === 'open' && calls.has(this.#callOfHeld.get(each) ?? ''),
    );
    hook?.closeByAgent();
    const call = hook === undefined ? undefined : this.#callOfHeld.get(hook);
    if (call === undefined) return;
    // The call refused: the agent records it so, and closes its dialog.
    this.#recordFact(key, { kind: 'result', ref: call });
    this.#dialogClosed(key, call);
  }

  /** The app answers the oldest pending ask of the key (or the last it opened, or an id never opened). */
  answer(key: string, given: AnswerGiven): void {
    const opened = (this.#calls.get(key) ?? []).flatMap((call) => this.#askOfCall.get(call) ?? []);
    const id =
      given === 'unknown-id'
        ? 'no-such-ask'
        : (this.asks.pending(key)[0]?.id ?? opened.at(-1) ?? 'no-such-ask');
    const kind = this.asks.pending(key).find((ask) => ask.id === id)?.kind;
    const answers = kind === 'input' ? INPUT_ANSWERS : ANSWERS;
    const answer = given === 'unknown-id' ? ANSWERS.allow : answers[given];
    const remembered = this.asks.settled(key).some((settled) => settled.id === id);
    const settledBy = remembered ? this.#settledBy.get(id) : undefined;
    this.asks.answer(id, answer).then(
      () => {
        if (settledBy !== undefined)
          this.askBreaches.push(`answer ${id} settled ${settledBy} taken`);
      },
      (refused: unknown) => {
        if (!(refused instanceof CockpitError && ANSWER_REFUSALS.includes(refused.code))) {
          this.askBreaches.push(`answer ${id} failed: ${String(refused)}`);
        } else if (settledBy !== undefined && !isSettledBy(refused, settledBy)) {
          this.askBreaches.push(`answer ${id} settled ${settledBy} refused ${refused.message}`);
        }
      },
    );
  }

  /** Sends a hook of a key's agent, held when the core holds it. */
  receive(key: string, path: string): void {
    this.#sessionStarts(key);
    this.#recordTheHook(key, path);
    // An agent reporting where the cockpit does not listen: its hooks fail, unheard.
    if (this.#lostAgents.has(key)) return;
    this.#heardWhileAdopting(key, path);
    if (
      [ASK_SETTLED_PREFIX, CALL_FINISHED_PATH, CALL_ENDED_PATH, TOOL_RAN_PATH].some((each) =>
        path.startsWith(each),
      )
    ) {
      this.#wordAt.set(key, Date.now());
    }
    const ownTurn = ownTurnMove(path);
    this.#hearing = path;
    try {
      this.sessions.receive({ key, path, body: {} }, (onClosed) =>
        this.#seeingTheInterruptReply(key, this.#hold(key, onClosed)),
      );
    } finally {
      this.#hearing = undefined;
    }
    if (ownTurn !== undefined) this.#ownTurnMoved(key, ownTurn);
  }

  /** Holds a hook as the listener does, noting its close while its session is taken back (R-c). */
  #hold(key: string, onClosed: () => void): HeldHook {
    const hook = this.holds.hold(() => {
      // The world's holds are fake ones: the hook a test closes as the agent would.
      if (this.#isAdopting(key)) this.#closedWhileAdopting.add(hook as FakeHeldHook);
      onClosed();
    });
    return hook;
  }

  /**
   * Checks the asks against the sessions once a command ran: each session
   * lists exactly its asks pending, in the order they opened, and no hook is
   * held for an ask settled or a session ended. After the close neither
   * the core nor the hooks move again.
   */
  checkTheAsks(): void {
    this.checkTheRefusals();
    if (this.closed) return;
    this.channel.checkTheLoop();
    this.#checkNoAskOfAHookClosed();
    this.#checkTheLostListed(this.sessions.list());
    this.#checkTheAsksTakenBack();
    for (const key of KEYS) {
      const session = this.sessions.session(key);
      const listed =
        session?.state === 'waiting'
          ? session.pending.flatMap((each) => (each.kind === 'request' ? [] : (each.id ?? [])))
          : [];
      const pending = this.asks.pending(key).map((ask) => ask.id);
      if (listed.join() !== pending.join()) {
        this.askBreaches.push(`${key} lists [${listed}] with [${pending}] pending`);
      }
      const restedBeneath =
        (this.#idleBeneath.has(key) || this.#ownTurnOver.has(key)) &&
        this.#taskAskSettledSince.has(key);
      if (session?.state === 'busy' && restedBeneath) {
        this.taskBreaches.push(`I6 ${key} busy once a task's ask settled, its own turn over`);
      }
    }
    const pending = new Set(this.asks.pending('*').map((ask) => ask.id));
    for (const [hook, call] of this.#callOfHeld) {
      // A closed cockpit's listener dropped its hooks with it.
      if (!this.holds.held.includes(hook)) continue;
      if (hook.end !== 'open' || this.#heldBeforeItsAsk(call)) continue;
      const id = this.#askOfCall.get(call) ?? call;
      if (!pending.has(id) && !this.#settledInARunningInterrupt(id)) {
        this.askBreaches.push(`held after settled ${id}`);
      }
    }
  }

  /**
   * Whether a task's call is held, its ask not opened yet, while its key's
   * terminals are counted, or while an interrupt of its session runs (a
   * form held back from the terminal).
   */
  #heldBeforeItsAsk(call: string): boolean {
    if (this.#askOfCall.has(call)) return false;
    // A session taken back opens the asks it holds once its course is set.
    const own = [...this.#calls].find(([, calls]) => calls.includes(call))?.[0];
    if (own !== undefined) return this.#isAdopting(own);
    if (!this.#taskOfCall.has(call)) return false;
    const key = [...this.#taskCalls].find(([, calls]) => calls.includes(call))?.[0];
    if (key === undefined) return false;
    return (this.#countsOut.get(key) ?? 0) > 0 || this.#mayPressKeys(key) || this.#isAdopting(key);
  }

  /** Whether the core may press keys into the key's session now: an interrupt, or its own typing. */
  #mayPressKeys(key: string): boolean {
    return this.#interrupting.has(key) || (this.#pageKeysHeld.get(key) ?? 0) > 0;
  }

  /**
   * Whether an ask was settled by an interrupt's reply, that interrupt
   * still running, its session not ended, and no signal reached its
   * agent's process nor kill its session since (as {@link #ending} marks
   * them: an end whose signal found no process is not marked).
   */
  #settledInARunningInterrupt(id: string): boolean {
    return [...this.#settledByTheReply].some(
      ([key, ids]) =>
        ids.has(id) && !this.#ending.has(key) && this.sessions.session(key)?.state !== 'ended',
    );
  }

  /** A held hook that marks the step in which the core writes the interrupt's reply on it. */
  #seeingTheInterruptReply(key: string, hook: HeldHook): HeldHook {
    return {
      reply: (body) => {
        const outcome = hook.reply(body);
        const call = this.#callOfHeld.get(hook as FakeHeldHook) ?? '';
        if (isDeepStrictEqual(body, INTERRUPT_REPLY) && this.#callsByKeys.has(call)) {
          this.repliesToAsksByKeys.push(`${key} ${call}`);
        }
        if (isDeepStrictEqual(body, INTERRUPT_REPLY) && this.#taskOfCall.has(call)) {
          this.taskBreaches.push(`I2 ${key} ${call} written the interrupt's reply`);
        }
        if (outcome === 'written' && isDeepStrictEqual(body, INTERRUPT_REPLY)) {
          this.#repliedToInterrupt = key;
          if (this.#interrupting.has(key)) this.#stoppedByTheReply.add(key);
          // The step ends with the synchronous code that wrote it.
          void Promise.resolve().then(() => {
            this.#repliedToInterrupt = undefined;
          });
        }
        return outcome;
      },
      release: () => hook.release(),
    };
  }

  /** Checks, once every agent exited, that every ask opened was told settled exactly once. */
  checkEveryAskSettled(): void {
    for (const id of this.#askOfCall.values()) {
      if (this.#asksOfAClosedCockpit.has(id)) continue;
      const told = this.#settledTold.get(id) ?? 0;
      if (told !== 1) this.askBreaches.push(`told ${told} times ${id}`);
    }
  }

  #watchTheAsks(): void {
    this.asks.follow('*', (ask) => {
      if (this.#isAdopting(ask.key))
        this.restartBreaches.push(`R-a ${ask.key} ask opened meanwhile`);
      const call = refOf(ask);
      if (call === this.#reopening) {
        const conversationId = this.#now.adoptions.get(ask.key)?.found.conversationId ?? '';
        this.#takenBackAsks.set(ask.id, { key: ask.key, call, conversationId });
      }
      this.#reopening = undefined;
      this.#askOfCall.set(call, ask.id);
      if (this.#taskOfCall.has(call) && !this.#taskAsks.has(ask.id)) {
        this.#taskAsks.add(ask.id);
        this.#taskAsksOpened.set(ask.key, (this.#taskAsksOpened.get(ask.key) ?? 0) + 1);
      }
      this.#seeAnswerable(ask, call);
    });
    this.asks.on('settled', ({ id, key, by }) => this.#seeTaskAskSettled(id, key, by));
    this.asks.on('settled', ({ id, key, by, answer }) => {
      if (answer !== undefined && by !== 'terminal')
        this.askBreaches.push(`answer told ${by} ${id}`);
      const told = (this.#settledTold.get(id) ?? 0) + 1;
      this.#settledTold.set(id, told);
      this.#settledBy.set(id, by);
      if (told > 1) this.askBreaches.push(`told again ${id}`);
      if (by === 'cancelled' && this.#repliedToInterrupt === key) {
        this.#settledByTheReply.get(key)?.add(id);
      }
    });
  }

  /** A change of who can answer an ask: once, from `app` to `terminal`, a task's, no interrupt of its session under way. */
  #seeAnswerable(ask: Ask, call: string): void {
    const before = this.#answerable.get(ask.id);
    this.#answerable.set(ask.id, ask.answerable);
    const toTheTerminal = before !== 'terminal' && ask.answerable === 'terminal';
    if (toTheTerminal && this.#taskAsks.has(ask.id) && (this.#keysOut.get(ask.key) ?? 0) > 0) {
      this.taskBreaches.push(`I9 ${ask.key} ${ask.id} in the terminal while a key is pressed`);
    }
    // A task's ask let go as it opened: its held hook was let go with `{}` too.
    if (before === undefined && ask.answerable === 'terminal') this.#handOver(call);
    if (before === undefined || before === ask.answerable) return;
    const changes = (this.#answerableChanges.get(ask.id) ?? 0) + 1;
    this.#answerableChanges.set(ask.id, changes);
    const what = `${ask.key} ${call} ${before} to ${ask.answerable}`;
    if (changes > 1) this.taskBreaches.push(`I5 changed again ${what}`);
    if (before !== 'app' || ask.answerable !== 'terminal') this.taskBreaches.push(`I5 ${what}`);
    if (!this.#taskAsks.has(ask.id)) this.taskBreaches.push(`I5 not a task's ${what}`);
    if (this.#interruptsRunning.has(ask.key))
      this.taskBreaches.push(`I5 while interrupting ${what}`);
    this.#handOver(call);
  }

  /** Marks the held hook of a call's ask as handed to the terminal. */
  #handOver(call: string): void {
    // A hook the listener of a cockpit closed holds no more: an ask taken back since has none.
    for (const [hook, of] of this.#callOfHeld) {
      if (of === call && this.holds.held.includes(hook)) this.#handedOver.add(hook);
    }
  }

  /**
   * A task's ask is never settled by the own turn's end, batch end or
   * interruption: not as such a hook is heard, nor by an interrupt that
   * runs while nothing is heard and its session is not ending.
   */
  #seeTaskAskSettled(id: string, key: string, by: string): void {
    if (!this.#taskAsks.has(id)) return;
    this.#taskAskSettledSince.add(key);
    const hearing = this.#hearing;
    if (hearing === 'marker' || (hearing !== undefined && OWN_TURN_ENDS.includes(hearing))) {
      this.taskBreaches.push(`I1 ${key} ${id} settled ${by} by ${hearing}`);
    }
    const byTheInterrupt =
      hearing === undefined &&
      by === 'cancelled' &&
      this.#interrupting.has(key) &&
      !this.#endsAsked.has(key) &&
      !this.#ending.has(key) &&
      this.host.pidOf(key) !== undefined;
    if (byTheInterrupt) this.taskBreaches.push(`I1 ${key} ${id} settled by the interrupt`);
  }

  /** Tells the counts the units of work ask apart from the attach watch's. */
  #watchTheEndabilityCounts(): void {
    const terminalsAttached = this.sessions.terminalsAttached.bind(this.sessions);
    this.sessions.terminalsAttached = (key) => {
      this.#endabilityCounts.set(key, (this.#endabilityCounts.get(key) ?? 0) + 1);
      return terminalsAttached(key);
    };
  }

  /** The counts of a key's terminals but the units of work's: the core's own. */
  #coresCounts(key: string): number {
    return (this.#countsAsked.get(key) ?? 0) - (this.#endabilityCounts.get(key) ?? 0);
  }

  /** Keeps the conversations of each record as it is removed. */
  #watchTheRemovals(): void {
    const { records } = this;
    const remove = records.remove.bind(records);
    records.remove = async (key) => {
      const record = records.get(key);
      if (record !== undefined) {
        const removed = this.#removedConversations.get(key) ?? new Set();
        for (const conversationId of conversationsOf(record)) removed.add(conversationId);
        this.#removedConversations.set(key, removed);
      }
      await remove(key);
    };
  }

  /** Marks the ends the cockpit asks of the host, and the writes it makes. */
  #watchTheHost(slowness: Slowness, escWithdraws: boolean): void {
    const { host } = this;
    const start = host.start.bind(host);
    host.start = async (options) => {
      this.#started.delete(options.name);
      this.#lostAgents.delete(options.name);
      const conversationId = this.sessions.conversationOf(options.name);
      if (conversationId === undefined) this.#agentConversation.delete(options.name);
      else this.#agentConversation.set(options.name, conversationId);
      this.#ending.delete(options.name);
      this.#gone.delete(options.name);
      this.#unheardInAKill.delete(options.name);
      // A new process of the agent: no dialog of the last one shown, nothing of it left to record.
      this.#dialogs.delete(options.name);
      this.#lagging.delete(options.name);
      this.#showTheDialogs(options.name);
      this.#startedAt.set(options.name, Date.now());
      this.channel.reopenedFor(options.name);
      this.#ownTurnMoved(options.name, false);
      this.#idleBeneath.delete(options.name);
      if (this.failNextStart) {
        this.failNextStart = false;
        await elapsed(LAUNCH_FAILS_AFTER_MS);
        throw new SessionHostError('host-failed', 'tmux failed to start the session.');
      }
      // One typed into the process before went with it: a take of its text here is none of the app's.
      this.#handedAt.delete(options.name);
      // A prompt that fits the command line was handed with it.
      const prompt = this.lastPrompt.get(options.name);
      if (prompt !== undefined && this.#driver.promptFitsLaunch(prompt)) {
        this.#handedAt.set(options.name, { heard: this.#toldOf(options.name), text: prompt });
      }
      await start(options);
    };
    const kill = host.kill.bind(host);
    host.kill = async (name) => {
      this.#ending.add(name);
      this.channel.closedFor(name, 'kill');
      await elapsed(slowness.kill);
      try {
        return await kill(name);
      } catch (error) {
        // A kill that failed leaves the session live: it takes keys again, its channel opens again.
        this.#ending.delete(name);
        this.#killFailed.add(name);
        this.#unheardInAKill.add(name);
        this.channel.reopenedFor(name);
        throw error;
      }
    };
    const countAttached = host.countAttached.bind(host);
    host.countAttached = async (name) => {
      this.#countsAsked.set(name, (this.#countsAsked.get(name) ?? 0) + 1);
      this.#countsOut.set(name, (this.#countsOut.get(name) ?? 0) + 1);
      try {
        await elapsed(slowness.count);
        return await countAttached(name);
      } finally {
        this.#countsOut.set(name, (this.#countsOut.get(name) ?? 1) - 1);
      }
    };
    const sendText = host.sendText.bind(host);
    host.sendText = async (name, text) => {
      this.#write(name, `text:${text}`);
      this.#handedAt.set(name, { heard: this.#toldOf(name), text });
      await sendText(name, text);
    };
    const sendKeys = host.sendKeys.bind(host);
    host.sendKeys = async (name, keys) => {
      const write = keys.join(' ');
      this.#write(name, write);
      this.#keysOut.set(name, (this.#keysOut.get(name) ?? 0) + 1);
      try {
        await sendKeys(name, keys);
      } finally {
        this.#keysOut.set(name, (this.#keysOut.get(name) ?? 1) - 1);
      }
      if (escWithdraws && write === INTERRUPT_KEYS) {
        this.show(name, 'withdrawn');
        this.#restSeenInTheInterrupt.add(name);
      }
    };
  }

  /**
   * Marks each interrupt the core runs, from its start until it settled,
   * and each end that may interrupt first: the keys an end presses are its
   * interrupt's.
   */
  #watchTheInterrupts(): void {
    const interruptAndEnd = this.sessions.interruptAndEnd.bind(this.sessions);
    this.sessions.interruptAndEnd = (key, reason) =>
      this.#whileInterrupting(key, () => interruptAndEnd(key, reason), reason === 'unobservable');
    const interruptToEnd = this.sessions.interruptToEnd.bind(this.sessions);
    // Its end interrupts again a turn begun since its first half: a mark of its own.
    this.sessions.interruptToEnd = async (key, reason) => {
      const ending = await this.#whileInterrupting(key, () => interruptToEnd(key, reason));
      return {
        end: () => this.#whileInterrupting(key, () => ending.end()),
        abandon: () => ending.abandon(),
      };
    };
    const interrupt = this.sessions.interrupt.bind(this.sessions);
    this.sessions.interrupt = (key) =>
      this.#whileInterrupting(key, async () => {
        this.#idleSeen.delete(key);
        this.#tasksAloneSeen.delete(key);
        this.#restSeenInTheInterrupt.delete(key);
        // A prompt shown withdrawn already is read so as the interrupt runs: its own turn rests.
        if (this.#shown.get(key) === 'withdrawn') this.#restSeenInTheInterrupt.add(key);
        if (this.#waitsOnTasksAlone(this.sessions.session(key))) this.#tasksAloneSeen.add(key);
        this.#interruptsRunning.add(key);
        const cockpit = this.#now;
        try {
          const result = await interrupt(key);
          if (result.action === 'interrupted') this.#checkTheInterrupted(key, result.state);
          return result;
        } finally {
          // A closed cockpit's marks were forgotten with it.
          if (cockpit === this.#now) this.#interruptsRunning.delete(key);
        }
      });
  }

  /**
   * An interrupt resolved `interrupted` only in a state its session was
   * listed in while it ran (or, waiting, as it began): `idle`, or waiting
   * on background tasks' asks alone; `waiting` only once the own turn
   * beneath those asks, which is not listed, was seen over.
   */
  #checkTheInterrupted(key: string, state: string): void {
    const seen = state === 'waiting' ? this.#tasksAloneSeen : this.#idleSeen;
    if (!seen.has(key)) this.taskBreaches.push(`I7 ${key} interrupted ${state}, never listed so`);
    // Beneath a task's ask the own turn is not listed: its hooks, or its prompt withdrawn, tell it over.
    const ownTurnSeenOver =
      this.#ownTurnOver.has(key) ||
      this.#idleSeen.has(key) ||
      this.#restSeenInTheInterrupt.has(key);
    if (state === 'waiting' && !ownTurnSeenOver) {
      this.taskBreaches.push(`I7 ${key} interrupted waiting, its own turn not seen over`);
    }
  }

  /** Whether a session waits on background tasks' asks alone: their asks, their requests, their waiting call. */
  #waitsOnTasksAlone(session: Session | undefined): boolean {
    return (
      session?.state === 'waiting' &&
      session.pending.every((each) =>
        each.kind === 'next-assignment'
          ? this.channel.waitsForWorkAsATask(session.key)
          : each.id !== undefined &&
            (this.#taskAsks.has(each.id) || this.channel.taskRequests.has(each.id)),
      )
    );
  }

  /** Marks each end for idleness begun on a session that something held, or too soon, as the end begins. */
  #watchTheIdleEnds(): void {
    // The core of the cockpit open now: an end its closed units of work began before a restart
    // still reaches it, and is refused there.
    const { sessions } = this;
    const end = sessions.end.bind(sessions);
    sessions.end = (key, reason) => {
      if (reason === 'idle-timeout') {
        const session = sessions.session(key);
        if (session?.state !== 'idle') this.idleEndsOfHeld.push(`${key} ${session?.state}`);
        else if (session.backgroundTasks !== undefined) this.idleEndsOfHeld.push(`${key} tasks`);
        else if (Date.now() - Date.parse(session.since) < (this.#idleTimeoutMs ?? 0)) {
          this.idleEndsOfHeld.push(`${key} idle since ${session.since}`);
        }
        if ((this.#attached.get(key) ?? 0) > 0) this.idleEndsOfHeld.push(`${key} attached`);
      }
      return end(key, reason);
    };
  }

  /**
   * Marks each end asked of the core, from its call until it settled: an
   * end in two halves, from its interrupt until its end ran or was
   * abandoned.
   */
  #watchTheEndsAsked(): void {
    const interruptAndEnd = this.sessions.interruptAndEnd.bind(this.sessions);
    this.sessions.interruptAndEnd = (key, reason) =>
      this.#whileEnding(key, () => interruptAndEnd(key, reason));
    const end = this.sessions.end.bind(this.sessions);
    this.sessions.end = (key, reason) => this.#whileEnding(key, () => end(key, reason));
    const interruptToEnd = this.sessions.interruptToEnd.bind(this.sessions);
    this.sessions.interruptToEnd = async (key, reason) => {
      const settled = this.#endAsked(key);
      try {
        const ending = await interruptToEnd(key, reason);
        return {
          end: () => ending.end().finally(settled),
          abandon: () => {
            ending.abandon();
            settled();
          },
        };
      } catch (error) {
        settled();
        throw error;
      }
    };
  }

  async #whileEnding<T>(key: string, run: () => Promise<T>): Promise<T> {
    const settled = this.#endAsked(key);
    try {
      return await run();
    } finally {
      settled();
    }
  }

  /** Marks an end asked of the core on a key: the function given marks it settled, once. */
  #endAsked(key: string): () => void {
    this.#endsAsked.set(key, (this.#endsAsked.get(key) ?? 0) + 1);
    const cockpit = this.#now;
    let settled = false;
    return () => {
      if (settled) return;
      settled = true;
      if (cockpit !== this.#now) return;
      const left = (this.#endsAsked.get(key) ?? 1) - 1;
      if (left === 0) this.#endsAsked.delete(key);
      else this.#endsAsked.set(key, left);
    };
  }

  /**
   * Counts the interrupt's keys pressed while it runs: an end's whole run,
   * its interrupt's inside it, is one mark.
   */
  async #whileInterrupting<T>(
    key: string,
    run: () => Promise<T>,
    endOfAFoundSession = false,
  ): Promise<T> {
    const cockpit = this.#now;
    const calls = this.#interruptCalls.get(key) ?? 0;
    this.#interruptCalls.set(key, calls + 1);
    if (calls === 0) this.#markAnInterrupt(key);
    try {
      return await run();
    } finally {
      if (cockpit === this.#now) {
        const left = (this.#interruptCalls.get(key) ?? 1) - 1;
        if (left > 0) this.#interruptCalls.set(key, left);
        else this.#interruptCalls.delete(key);
        if (left === 0) this.#unmarkTheInterrupt(key);
        // The core's own end of a found session it cannot observe runs beside the app's calls,
        // which wait for it: one still running once it is over interrupts anew.
        else if (endOfAFoundSession) this.#markAnInterrupt(key);
      }
    }
  }

  #markAnInterrupt(key: string): void {
    this.#unmarkTheInterrupt(key);
    this.#interrupting.set(key, 0);
    this.#settledByTheReply.set(key, new Set());
  }

  #unmarkTheInterrupt(key: string): void {
    this.#interrupting.delete(key);
    this.#settledByTheReply.delete(key);
    this.#stoppedByTheReply.delete(key);
    this.#terminalPressedAt.delete(key);
  }

  #write(key: string, write: string): void {
    const firstPress = write === INTERRUPT_KEYS && this.#interrupting.get(key) === 0;
    const fallbackAfterTheReply = firstPress && this.#stoppedByTheReply.has(key);
    const forAnAskByKeys =
      firstPress && !this.#stoppedByTheReply.has(key) && this.#oldestHeldByKeys(key);
    // The second step of an interrupt over a form shown in the terminal: the turn's asks it settled first.
    const afterTheForm = firstPress && this.#terminalPressedAt.has(key);
    if (afterTheForm) this.#checkTheWait(key);
    if (write === TERMINAL_KEYS && this.#interrupting.has(key)) {
      if (this.#terminalPressedAt.has(key)) this.keysPressedAgain.push(`${key} ${write}`);
      this.#terminalPressedAt.set(key, Date.now());
    }
    if (write === INTERRUPT_KEYS) this.#pressedToInterrupt(key, write);
    if (this.#isAdopting(key)) this.restartBreaches.push(`R-d ${key} ${write} while taken back`);
    // A write to a session gone is refused by the host: nothing reaches an agent.
    if (this.host.pidOf(key) === undefined) return;
    if (this.channel.listsARequest(key) && !this.#interrupting.has(key)) {
      this.channel.breaches.push(`M6 ${key} ${write} pressed while a request is listed`);
    }
    const waitsForWork = this.channel.listsWorkAwaited(key);
    if (waitsForWork && !this.#interrupting.has(key)) {
      this.loopBreaches.push(`W3 ${key} ${write} pressed while it waits for work`);
    }
    const ownTurnOver = this.#ownTurnOver.has(key) || this.#idleBeneath.has(key);
    // The interrupt's choice of keys: its first press, not the busy keys after a form it closed first.
    const chosenPress = firstPress && !this.#terminalPressedAt.has(key);
    if (chosenPress && ownTurnOver && this.channel.listsTasksCallsAlone(key)) {
      if (waitsForWork) this.loopBreaches.push(`W3 ${key} busy keys over a task's wait for work`);
      else this.channel.breaches.push(`M6 ${key} busy keys over tasks' requests alone`);
    }
    const allowedPress = fallbackAfterTheReply || forAnAskByKeys || afterTheForm;
    const ownAsks = this.asks.pending(key).filter((ask) => !this.#taskAsks.has(ask.id));
    if (!allowedPress && ownAsks.some((ask) => ask.answerable === 'app')) {
      this.writesWhileAsked.push(`${key} ${write}`);
    }
    if (this.asks.pending(key).some((ask) => this.#isTasksInTheTerminal(ask))) {
      this.taskBreaches.push(`I3 ${key} ${write} pressed over a task's ask in the terminal`);
    }
    if (this.#ending.has(key)) this.writesAfterEnd.push(`${key} ${write}`);
    else if (this.#endsAsked.has(key) && write !== INTERRUPT_KEYS && write !== TERMINAL_KEYS) {
      this.writesAfterEndAsked.push(`${key} ${write}`);
    }
  }

  /** The busy keys after the terminal's come only once a word came since, or the bound passed. */
  #checkTheWait(key: string): void {
    const pressedAt = this.#terminalPressedAt.get(key) ?? 0;
    const word = (this.#wordAt.get(key) ?? Number.NEGATIVE_INFINITY) >= pressedAt;
    if (!word && Date.now() - pressedAt < INTERRUPT_BOUND_MS) this.busyKeysTooEarly.push(key);
  }

  /** Whether the oldest ask of the key the app can answer is held on a request only keys stop. */
  #oldestHeldByKeys(key: string): boolean {
    const oldest = this.asks
      .pending(key)
      .find((ask) => ask.answerable === 'app' && !this.#taskAsks.has(ask.id));
    if (oldest === undefined) return false;
    return [...this.#callsByKeys].some((call) => this.#askOfCall.get(call) === oldest.id);
  }

  #pressedToInterrupt(key: string, keys: string): void {
    const pressed = this.#interrupting.get(key);
    if (pressed !== 0) this.keysPressedAgain.push(`${key} ${keys}`);
    if (pressed !== undefined) this.#interrupting.set(key, pressed + 1);
  }

  #seeIdles(list: readonly Session[]): void {
    for (const session of list) {
      if (!this.#interrupting.has(session.key)) continue;
      if (session.state === 'idle') this.#idleSeen.add(session.key);
      if (this.#waitsOnTasksAlone(session)) this.#tasksAloneSeen.add(session.key);
    }
  }

  #seeEnds(list: readonly Session[]): void {
    for (const session of list) {
      const before = this.#lastSeen.get(session.key);
      if (before?.state === 'ended' && session.state === 'ended' && before !== session) {
        this.endsToldTwice.push(session.key);
      }
      this.#lastSeen.set(session.key, session);
    }
  }
}

/** Every conversation a record names: its current one, its earlier ones, its history's. */
function conversationsOf(record: UnitRecord): string[] {
  return [
    record.conversationId,
    ...record.earlierConversations,
    ...record.history.map((entry) => entry.conversationId),
  ];
}

/**
 * How a hook moves the session's own turn: over at its end, going on at a
 * prompt, a call or an ask of its own; nothing for any other (a task's).
 */
function ownTurnMove(path: string): boolean | undefined {
  if (path.startsWith('/turn-ended')) return true;
  const goesOn = [
    PROMPT_PATH,
    TURN_PROMPT_PATH,
    '/start-and-take',
    '/working',
    // A background shell's call ends in its turn: `working`, as any call's end.
    '/shell-started',
    ASK_PATH,
    ASK_BY_KEYS_PATH,
    ASKED_IN_TERMINAL_PATH,
    ELICITED_PATH,
    TOOL_RAN_PATH,
  ];
  return goesOn.some((start) => path.startsWith(start)) ? false : undefined;
}

/** The place a cursor names in its stream. */
function placeOf(cursor: string): number {
  return Number(cursor.slice(cursor.lastIndexOf('.') + 1));
}

/** Whether an answer's refusal says the ask was settled before, by what settled it. */
function isSettledBy(refused: CockpitError, by: string): boolean {
  return isCockpitError(refused, 'already-settled') && refused.by === by;
}

/** Whether an error is one a call tells the app: a refusal, the close, the host's failure. */
function isToldToTheApp(error: unknown): boolean {
  return (
    error instanceof CockpitError ||
    error instanceof SessionsClosedError ||
    error instanceof SessionHostError
  );
}

/** The app's jobs: `explain` passes its prompt on the command line, `long` types it once the agent is ready. */
const JOBS: JobRuns = {
  read(jobId, args) {
    const { file } = args as { file: File };
    const prompt = jobId === 'long' ? LONG_PROMPT : `Explain ${file}.`;
    const run = {
      jobId,
      key: keyOf(file),
      prompt,
      args,
      folder: { path: APP, relative: '.' },
      fresh: false,
    };
    return { key: run.key, prompt, checked: async () => run };
  },
  makeFolder: async (folder) => folder,
  recordedFolder: async (relative) => ({ path: APP, relative }),
};

type Command = fc.AsyncCommand<Model, World>;

/**
 * A command that does something to the world, then lets every promise it
 * began move on, and the app make the calls it held while its cockpit
 * started.
 */
function command(label: string, act: (world: World) => unknown): Command {
  return {
    check: () => true,
    async run(_model, world) {
      await act(world);
      await vi.advanceTimersByTimeAsync(0);
      await world.letTheAppIn();
      world.seeTheChannelCallsEnd();
      await vi.advanceTimersByTimeAsync(0);
      world.checkTheAsks();
    },
    toString: () => label,
  };
}

/** A command of the app's: made once its cockpit opened, as no app calls one before. */
function appCommand(label: string, act: (world: World) => unknown): Command {
  return command(label, (world) => world.asTheApp(act));
}

const file = fc.constantFrom(...FILES);
const fresh = fc.boolean();

/**
 * What may happen, one arbitrary per kind of event, weighted by how often
 * it comes: a later feature adds its own here.
 */
const COMMANDS: fc.WeightedArbitrary<Command>[] = [
  {
    weight: 4,
    arbitrary: fc.tuple(fc.constantFrom('explain', 'long'), file, fresh).map(([job, file, fresh]) =>
      appCommand(`run ${job} ${file}${fresh ? ' fresh' : ''}`, (world) => {
        world.lastPrompt.set(keyOf(file), job === 'long' ? LONG_PROMPT : `Explain ${file}.`);
        world.run(job, file, fresh);
      }),
    ),
  },
  {
    weight: 3,
    arbitrary: fc.tuple(file, fc.constantFrom('Hello.', LONG_PROMPT)).map(([file, prompt]) =>
      appCommand(`send ${file} ${prompt.length}`, (world) => {
        world.lastPrompt.set(keyOf(file), prompt);
        world.send(file, prompt);
      }),
    ),
  },
  {
    weight: 2,
    arbitrary: fc
      .tuple(file, fresh)
      .map(([file, fresh]) =>
        appCommand(`open ${file}${fresh ? ' fresh' : ''}`, (world) =>
          world.call(`open ${file}`, world.unitsOfWork.open(keyOf(file), { fresh })),
        ),
      ),
  },
  {
    weight: 2,
    arbitrary: file.map((file) =>
      appCommand(`interrupt ${file}`, (world) =>
        world.call(`interrupt ${file}`, world.unitsOfWork.interrupt(keyOf(file))),
      ),
    ),
  },
  {
    weight: 2,
    arbitrary: file.map((file) =>
      appCommand(`interrupt ${file}, the app answering just after`, async (world) => {
        world.call(`interrupt ${file}`, world.unitsOfWork.interrupt(keyOf(file)));
        await vi.advanceTimersByTimeAsync(0);
        world.answer(keyOf(file), 'allow');
      }),
    ),
  },
  {
    weight: 2,
    arbitrary: file.map((file) =>
      command(`marker ${file}`, (world) => world.recordInterruption(keyOf(file))),
    ),
  },
  {
    weight: 1,
    arbitrary: file.map((file) =>
      command(`stale-marker ${file}`, (world) => world.recordStaleInterruption(keyOf(file))),
    ),
  },
  {
    weight: 2,
    arbitrary: fc
      .tuple(
        file,
        fc.constantFrom<RecordedEntry>(
          'prompt',
          'call',
          'result',
          'turnEnd',
          'compaction',
          'notification',
        ),
      )
      .map(([file, entry]) =>
        command(`recorded ${file} ${entry}`, (world) => world.recordEntry(keyOf(file), entry)),
      ),
  },
  {
    weight: 2,
    arbitrary: file.map((file) =>
      appCommand(`end ${file}`, (world) =>
        world.call(`end ${file}`, world.sessions.end(keyOf(file), 'app')),
      ),
    ),
  },
  {
    weight: 2,
    arbitrary: file.map((file) =>
      appCommand(`end-unit ${file}`, (world) =>
        world.call(`end-unit ${file}`, world.unitsOfWork.end(keyOf(file))),
      ),
    ),
  },
  {
    weight: 2,
    arbitrary: file.map((file) =>
      appCommand(`remove ${file}`, (world) => world.remove(keyOf(file))),
    ),
  },
  { weight: 1, arbitrary: fc.constant(appCommand('close', (world) => world.close())) },
  { weight: 1, arbitrary: fc.constant(command('restart', (world) => world.restart())) },
  {
    // The host says once, as the server starts, that a session that lives does not.
    weight: 1,
    arbitrary: file.map((file) =>
      command(`restart-missing ${file}`, (world) => world.restart(keyOf(file))),
    ),
  },
  {
    weight: 2,
    arbitrary: fc
      .tuple(
        file,
        fc.constantFrom(
          'held',
          'in-terminal',
          'lagging',
          'elicited',
          'request',
          'request-and-ask',
          'two-asks',
          'await-work',
          'await-work-and-request',
        ),
      )
      .map(([file, pending]) =>
        command(`restart-in-a-turn ${file} ${pending}`, (world) => {
          // What a server stopping in the middle of a turn leaves pending, as it often does.
          const key = keyOf(file);
          world.receive(key, turnPromptPath(world.nameTurn(key), world.lastPrompt.get(key) ?? ''));
          if (pending === 'await-work' || pending === 'await-work-and-request') {
            // The agent parked in the loop: its waiting call open, alone or beside a request of its own.
            world.awaitWork(key);
            if (pending === 'await-work-and-request') world.request(key);
            return world.restart();
          }
          if (pending === 'request' || pending === 'request-and-ask') world.request(key);
          if (pending === 'request-and-ask' || pending === 'two-asks')
            world.ask(key, 'in-terminal');
          else if (pending !== 'request') world.ask(key, pending);
          if (pending === 'two-asks') world.ask(key, 'held');
          return world.restart();
        }),
      ),
  },
  {
    weight: 2,
    arbitrary: file.map((file) =>
      command(`standing ${file}`, (world) => world.giveStanding(keyOf(file))),
    ),
  },
  {
    weight: 1,
    arbitrary: fc.constant(
      command('the next launch fails', (world) => {
        world.failNextStart = true;
      }),
    ),
  },
  {
    weight: 1,
    arbitrary: fc.constant(
      command('the next kill fails', (world) =>
        world.host.failNextKill(new SessionHostError('host-failed', 'tmux failed to kill.')),
      ),
    ),
  },
  {
    weight: 4,
    arbitrary: fc
      .tuple(file, fc.constantFrom<Task | 'own'>('own', ...TASKS))
      .map(([file, who]) =>
        command(`request ${file} ${who === 'own' ? 'own' : `task ${who}`}`, (world) =>
          world.request(keyOf(file), who === 'own' ? undefined : who),
        ),
      ),
  },
  {
    weight: 2,
    arbitrary: file.map((file) =>
      command(`request-held ${file}`, (world) => world.request(keyOf(file), undefined, true)),
    ),
  },
  {
    weight: 2,
    arbitrary: file.map((file) =>
      command(`release-calls ${file}`, (world) => world.releaseCalls(keyOf(file))),
    ),
  },
  {
    weight: 1,
    arbitrary: file.map((file) =>
      command(`request-earlier-token ${file}`, (world) =>
        world.requestWithEarlierToken(keyOf(file)),
      ),
    ),
  },
  {
    weight: 2,
    arbitrary: fc
      .tuple(file, fc.boolean())
      .map(([file, misfit]) =>
        command(`${misfit ? 'misfit' : 'notice'} ${file}`, (world) =>
          world.notice(keyOf(file), misfit),
        ),
      ),
  },
  {
    weight: 2,
    arbitrary: fc
      .tuple(file, fc.nat({ max: 7 }), fc.boolean())
      .map(([file, pick, closes]) =>
        command(`${closes ? 'connection-closed' : 'cancel'} ${file} ${pick}`, (world) =>
          world.giveUpACall(keyOf(file), pick, closes),
        ),
      ),
  },
  {
    weight: 3,
    arbitrary: fc
      .tuple(
        fc.oneof(fc.nat({ max: 15 }), fc.constant('unknown' as const)),
        fc.constantFrom('fits' as const, 'misfit' as const),
      )
      .map(([pick, given]) =>
        appCommand(`respond ${pick} ${given}`, (world) => world.channel.respond(pick, given)),
      ),
  },
  {
    weight: 5,
    arbitrary: fc
      .tuple(file, fc.constantFrom<Task | 'own'>('own', 'own', 'own', ...TASKS))
      .map(([file, who]) =>
        command(`await-work ${file} ${who === 'own' ? 'own' : `task ${who}`}`, (world) =>
          world.awaitWork(keyOf(file), who === 'own' ? undefined : who),
        ),
      ),
  },
  {
    weight: 5,
    arbitrary: fc
      .tuple(file, fc.constantFrom('fits' as const, 'fits' as const, 'misfit' as const))
      .map(([file, given]) =>
        appCommand(`assign ${file} ${given}`, (world) => world.channel.assign(keyOf(file), given)),
      ),
  },
  {
    weight: 4,
    arbitrary: fc
      .tuple(
        file,
        fc.constantFrom('held' as const, 'held' as const, 'another-id' as const, 'misfit' as const),
        fc.nat({ max: 15 }),
      )
      .map(([file, how, pick]) =>
        command(`return ${file} ${how}${how === 'another-id' ? ` ${pick}` : ''}`, (world) =>
          world.returnWork(keyOf(file), how, pick),
        ),
      ),
  },
  {
    weight: 1,
    arbitrary: file.map((file) => command(`fail ${file}`, (world) => world.failWork(keyOf(file)))),
  },
  {
    weight: 2,
    arbitrary: fc
      .oneof(fc.nat({ max: 15 }), fc.constant('none' as const))
      .map((pick) =>
        appCommand(`cancel-assignment ${pick}`, (world) => world.channel.cancelAssignment(pick)),
      ),
  },
  {
    weight: 1,
    arbitrary: fc
      .oneof(fc.constant('same' as const), fc.nat({ max: 15 }))
      .map((which) =>
        appCommand(`on-next-telling cancel ${which}`, (world) =>
          world.channel.arm({ act: 'cancel', which }),
        ),
      ),
  },
  {
    weight: 1,
    arbitrary: file.map((file) =>
      appCommand(`on-next-telling assign ${file}`, (world) =>
        world.channel.arm({ act: 'assign', key: keyOf(file) }),
      ),
    ),
  },
  {
    weight: 2,
    arbitrary: fc
      .tuple(
        fc.boolean(),
        fc.oneof(
          fc
            .constantFrom('same' as const, 'newest-open' as const, 'newest-open' as const)
            .map((which): LoopAct => ({ act: 'cancel', which })),
          file.map((file): LoopAct => ({ act: 'assign', key: keyOf(file) })),
        ),
      )
      .map(([inATelling, then]) => {
        const what = then.act === 'cancel' ? `cancel ${then.which}` : `assign ${then.key}`;
        return inATelling
          ? appCommand(`on-next-telling follow-and ${what}`, (world) =>
              world.channel.arm({ act: 'follow', then }),
            )
          : appCommand(`follow-and ${what}`, (world) => world.channel.followLate(then));
      }),
  },
  {
    weight: 2,
    arbitrary: fc.constant(
      appCommand('follow-requests-and cancel', (world) => world.channel.followRequestsLate()),
    ),
  },
  {
    weight: 8,
    arbitrary: fc
      .tuple(
        file,
        fc.constantFrom(
          'ready',
          'start-and-take',
          'prompt',
          'working',
          'turn-ended',
          'turn-ended-with-a-task',
          'turn-ended-with-no-task',
          'task-finished',
          'message',
          'call-ended',
          'terminal-prompt',
          'shell-started',
          'notification',
        ),
      )
      .map(([file, hook]) =>
        command(`hook ${file} ${hook}`, (world) => {
          const key = keyOf(file);
          const prompt = world.lastPrompt.get(key) ?? '';
          if (hook === 'notification') {
            // A task's notification: its finish, then the agent's own prompt.
            world.receive(key, '/task-finished');
            world.receive(key, turnPromptPath(world.nameTurn(key), AGENTS_NOTIFICATION));
            return;
          }
          const path =
            hook === 'prompt'
              ? turnPromptPath(world.nameTurn(key), prompt)
              : hook === 'terminal-prompt'
                ? turnPromptPath(world.nameTurn(key), TERMINAL_PROMPT)
                : `/${hook}`;
          world.receive(key, path);
        }),
      ),
  },
  {
    weight: 1,
    arbitrary: file.map((file) => command(`clear ${file}`, (world) => world.clear(keyOf(file)))),
  },
  {
    weight: 4,
    arbitrary: fc
      .tuple(
        file,
        fc.constantFrom(
          'asked',
          'asked-by-keys',
          'asked-in-terminal',
          'asked-lagging',
          'asked-of-concurrent-calls',
          'elicited',
          'elicited-beside-permission',
          'yes',
          'yes-failing',
          'plain-no',
          'amended-no',
        ),
      )
      .map(([file, act]) =>
        command(`ask ${file} ${act}`, (world) => {
          const key = keyOf(file);
          if (act === 'asked') world.ask(key, 'held');
          else if (act === 'asked-by-keys') world.ask(key, 'held-by-keys');
          else if (act === 'asked-in-terminal') world.ask(key, 'in-terminal');
          // Its dialog on screen, its call not yet in its record: a reading then reads it again.
          else if (act === 'asked-lagging') world.ask(key, 'lagging');
          else if (act === 'asked-of-concurrent-calls') {
            // Concurrent calls of one batch: held by either way, one in the terminal only, a form.
            world.ask(key, 'held');
            world.ask(key, 'held-by-keys');
            world.ask(key, 'in-terminal');
            world.ask(key, 'elicited');
          } else if (act === 'elicited') world.ask(key, 'elicited');
          else if (act === 'elicited-beside-permission') {
            world.ask(key, 'held');
            world.ask(key, 'elicited');
          }
          // A tool that ran tells the turn works too (`PostToolUse`); one that failed only its end (`PostToolUseFailure`).
          else if (act === 'yes') world.finishCall(key, TOOL_RAN_PATH);
          else if (act === 'yes-failing') world.finishCall(key, CALL_FINISHED_PATH);
          else if (act === 'plain-no') world.closeHeld(key);
          else world.receive(key, '/batch-ended');
        }),
      ),
  },
  {
    weight: 1,
    arbitrary: file.map((file) =>
      command(`record-catches-up ${file}`, (world) => world.recordCatchesUp(keyOf(file))),
    ),
  },
  {
    weight: 2,
    arbitrary: fc
      .tuple(
        file,
        fc.nat({ max: 7 }),
        fc.constantFrom<StubSettling>('accepted', 'cancelled-in-terminal', 'cancelled'),
      )
      .map(([file, pick, how]) =>
        command(`form ${file} ${pick} ${how}`, (world) => world.formEnded(keyOf(file), pick, how)),
      ),
  },
  {
    weight: 3,
    arbitrary: fc
      .tuple(
        file,
        fc.constantFrom<AnswerGiven>('allow', 'remember', 'deny', 'invalid', 'unknown-id'),
      )
      .map(([file, given]) =>
        appCommand(`answer ${file} ${given}`, (world) => world.answer(keyOf(file), given)),
      ),
  },
  {
    weight: 4,
    arbitrary: fc
      .tuple(
        file,
        fc.constantFrom(...TASKS),
        fc.constantFrom('permission' as const, 'form' as const),
        fc.constantFrom(0 as const, 1 as const, 'failing' as const),
      )
      .map(([file, task, kind, count]) =>
        command(`task-asked ${file} ${task} ${kind} ${count}`, (world) =>
          world.taskAsk(keyOf(file), task, kind, count),
        ),
      ),
  },
  {
    weight: 3,
    arbitrary: fc
      .tuple(
        file,
        fc.oneof(
          fc.nat({ max: 7 }).map((pick) => ({ act: 'yes' as const, pick })),
          fc.constantFrom(...TASKS).map((task) => ({ act: 'no' as const, task })),
          fc.nat({ max: 7 }).map((pick) => ({ act: 'hook-closed' as const, pick })),
        ),
      )
      .map(([file, told]) =>
        command(`task ${file} ${JSON.stringify(told)}`, (world) => {
          const key = keyOf(file);
          if (told.act === 'yes') world.taskYes(key, told.pick);
          else if (told.act === 'no') world.receive(key, taskBatchEndedPath(told.task));
          else world.taskHookClosed(key, told.pick);
        }),
      ),
  },
  {
    weight: 2,
    arbitrary: file.map((file) =>
      appCommand(`page-attach ${file}`, (world) => world.pageAttach(keyOf(file))),
    ),
  },
  {
    weight: 2,
    arbitrary: fc
      .tuple(file, fc.constantFrom('attach' as const, 'task-asked' as const, 'task-form' as const))
      .map(([file, meanwhile]) =>
        appCommand(`interrupt-with-keys-held ${file} ${meanwhile}`, (world) =>
          world.interruptWithKeysHeld(keyOf(file), meanwhile),
        ),
      ),
  },
  {
    weight: 2,
    arbitrary: fc.constant(
      command(`tick ${ATTACH_INTERVAL_MS} (the attach watch)`, (world) => world.tickTheWatch()),
    ),
  },
  {
    weight: 2,
    arbitrary: fc
      .tuple(file, fc.constantFrom('input-box', 'dialog', 'withdrawn', 'blank'))
      .map(([file, screen]) =>
        command(`screen ${file} ${screen}`, (world) => world.show(keyOf(file), screen)),
      ),
  },
  {
    weight: 2,
    arbitrary: file.map((file) =>
      command(`gone ${file}`, (world) => world.processGone(keyOf(file))),
    ),
  },
  {
    weight: 2,
    arbitrary: fc
      .tuple(file, fc.constantFrom(0, 1))
      .map(([file, count]) =>
        command(`attach ${file} ${count}`, (world) => world.attach(keyOf(file), count)),
      ),
  },
  {
    weight: 2,
    arbitrary: fc.constant(
      command('tick past the idle timeout', (world) =>
        vi.advanceTimersByTimeAsync(world.pastTheIdleTimeoutMs),
      ),
    ),
  },
  {
    weight: 4,
    arbitrary: fc
      .constantFrom(
        200,
        LIVENESS_INTERVAL_MS,
        TYPING_PATIENCE_MS,
        INPUT_BOX_BOUND_MS,
        START_DEADLINE_MS,
      )
      .map((ms) => command(`tick ${ms}`, () => vi.advanceTimersByTimeAsync(ms))),
  },
];

const delay = fc.constantFrom(0, 300, LIVENESS_INTERVAL_MS + 500);
const setting: fc.Arbitrary<Setting> = fc.record({
  maxSessions: fc.constantFrom(undefined, 1, 2),
  idleTimeoutMs: fc.constantFrom(undefined, 500, 3_000),
  exitOnSignal: fc.boolean(),
  escWithdraws: fc.boolean(),
  slowness: fc.record({ kill: delay, count: delay, resume: delay }),
  elicitations: fc.constantFrom('terminal' as const, 'app' as const),
  listenerAfterRestart: fc.constantFrom('same-address' as const, 'another-address' as const),
});

/** What begins the id of a conversation an agent moved to by itself. */
const CLEARED = 'cleared-';

afterEach(() => {
  vi.useRealTimers();
});

describe('the sessions, whatever the order of what happens to them', () => {
  it(
    'leave no session between two phases, every call settled, each end told once, nothing typed into a session being ended, no interrupt pressing twice or resolved on a session not idle, no removed key known nor its record come back, no session held ended for idleness, every ask settled and told once, a session waiting exactly on its pending asks, no hook held past its ask, no key pressed while an ask the app can answer is pending but an interrupt’s one press after its reply or for an oldest held ask that takes none, no reply to such an ask, a late answer refused with what settled its ask, an input request held exactly under `elicitations: app`, no hook with a closing reply let go, a form shown in the terminal closed before the turn is stopped, an answer told only with a terminal settlement; a background task’s ask: I1 never settled by the own turn, I2 never given the interrupt’s reply, I3 no key over one in the terminal, I4 a hand-over released once and written nothing, I5 handed over once, only to the terminal, never during an interrupt, I6 the session back to its own turn’s state, I7 an interrupt over only once its own turn is, I8 counted only while held, I9 none in the terminal while a key is pressed; a channel request: M1 never listed nor told on a closed channel, M2 listed exactly while open, in order, M3 settled and told once, M4 every answer resolved or refused for a reason, M5 settled before its agent is signalled or killed, M6 no key over one but an interrupt’s, M7 nothing opened by an earlier token, a closed channel or a body held across its close; the activity: A1 every key’s events in cursor order, its follower given exactly what is held, A2 a prompt the app sent and the agent took told `app` and one typed in the terminal never, A3 a marker or text of the record told in its own turn, none closing a newer one, A4 nothing held of before a removal, A5 once drained nothing held back and every prompt taken told once, A6 no turn or task of an earlier session told, A7 places in the record never back, A8 each move to a new conversation told once with its reason, E1 the app’s turns kept in the record; over restarts of the app’s server: R-a nothing of a found session told before its rebuilt course, which is told first, R-b every hook heard while it is taken back told after it, in order, every prompt taken once, R-c no ask open whose hook closed meanwhile, R-d no key written into it meanwhile, R-e once drained none still taken back, R-f one whose agent reports to a lost address, or that left no launch, ended `unobservable`, R-g one call of its own open behind a dialog listed by one ask of it answerable in the terminal only, no call with two asks, none taken back pending past its call’s end, R-h each of the channel’s calls open settled `lost` under the id the app was given, once per cockpit, no other, every answer to it refused, R-i a request settled `lost` listed only while its call is open; the assignment loop: W1 a session listing `next-assignment` exactly while its agent’s presence is `waiting`, W2 every assignment told open settled once before its agent is signalled, killed or gone, W3 no key over a wait for work but an interrupt’s, W4 no wait for work and no request `lost` taken back from a call of the loop open in the record, W5 every `assign` and `cancel` resolved or refused for a reason, W6 every follower told the same of each assignment, `queued` at falling places, `taken` once, settled once, from handlers that re-enter too, W7 a follower of the requests started late given each open one once, then told it settled',
    async () => {
      const { replayPath } = runOf(GENERATED_TESTS.interleavings);
      await checkGenerated(
        GENERATED_TESTS.interleavings,
        fc.asyncProperty(
          setting,
          fc.commands([fc.oneof(...COMMANDS)], {
            size: 'medium',
            ...(replayPath === undefined ? {} : { replayPath }),
          }),
          async (setting, commands) => {
            vi.useFakeTimers({ now: T0 });
            const world = new World(setting);
            try {
              await world.open();
              await fc.asyncModelRun(() => ({ model: {}, real: world }), commands);
              await world.drain();

              expect(world.unsettled()).toEqual([]);
              expect(world.faults()).toEqual([]);
              expect(world.endsToldTwice).toEqual([]);
              expect(world.writesAfterEnd).toEqual([]);
              expect(world.writesAfterEndAsked).toEqual([]);
              expect(world.keysPressedAgain).toEqual([]);
              expect(world.removedButKnown()).toEqual([]);
              expect(world.removedConversationsKept()).toEqual([]);
              expect(world.idleEndsOfHeld).toEqual([]);
              if (!world.closed) world.checkEveryAskSettled();
              if (!world.closed) world.checkTheClosingReplies();
              if (!world.closed) world.checkTheHandOvers();
              if (!world.closed) world.channel.checkEveryRequestSettled();
              if (!world.closed) world.channel.checkEveryAssignmentSettled();
              world.checkTheAppsLoopCalls();
              world.checkTheRefusals();
              expect(world.channelBreaches).toEqual([]);
              expect(world.loopBreaches).toEqual([]);
              expect(world.channelFailures).toEqual([]);
              expect(world.taskBreaches).toEqual([]);
              expect(world.busyKeysTooEarly).toEqual([]);
              expect(world.askBreaches).toEqual([]);
              expect(world.writesWhileAsked).toEqual([]);
              expect(world.repliesToAsksByKeys).toEqual([]);
              if (!world.closed) world.checkNothingHeld();
              if (!world.closed) world.checkTheActivityHeld();
              if (!world.closed) world.checkTheAppTurnsKept();
              world.checkTheMoves();
              world.checkTheAppsPrompts();
              expect(world.activityBreaches).toEqual([]);
              if (!world.closed) world.checkThePromptsKept();
              // Closed as an operation was taking one back, a cockpit follows it no further.
              if (!world.closed) expect(world.stillAdopting()).toEqual([]);
              expect(world.restartBreaches).toEqual([]);
              if (!world.closed) {
                expect(world.sessions.liveKeys()).toEqual([]);
                const notEnded = world.sessions.list().filter((each) => each.state !== 'ended');
                expect(notEnded).toEqual([]);
              }
            } finally {
              if (!world.closed) world.close();
              vi.useRealTimers();
            }
          },
        ),
      );
      // Its many sequences take a few seconds alone, more beside the other files under coverage.
    },
    timeoutOf(GENERATED_TESTS.interleavings),
  );
});
