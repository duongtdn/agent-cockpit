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
 * A failure prints its seed, its path and the shrunk sequence with its
 * `replayPath`; run it again with `INTERLEAVINGS_SEED`, `INTERLEAVINGS_PATH`
 * and `INTERLEAVINGS_REPLAY_PATH` set to them.
 * A feature that adds an event adds its command to {@link COMMANDS}.
 */

import { isDeepStrictEqual } from 'node:util';
import fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Activity, createActivity } from '../../src/server/activity/activity.ts';
import { ACTIVITY_RECORD_WAIT_MS } from '../../src/server/activity/order.ts';
import type { HeldHook } from '../../src/server/agent-listener/agent-listener.ts';
import type { Asks } from '../../src/server/asks/asks.ts';
import type { DriverEvent, RecordAnchor } from '../../src/server/driver.ts';
import { SessionHostError } from '../../src/server/session-host/session-host-error.ts';
import { ATTACH_INTERVAL_MS } from '../../src/server/sessions/attach-watch.ts';
import type { JobRuns } from '../../src/server/sessions/job-runs.ts';
import {
  createSessionChannels,
  type SessionChannels,
} from '../../src/server/sessions/session-channels.ts';
import {
  createSessions,
  INPUT_BOX_BOUND_MS,
  LIVENESS_INTERVAL_MS,
  PROMPT_BOUND_MS,
  type Sessions,
  SessionsClosedError,
} from '../../src/server/sessions/sessions.ts';
import { START_DEADLINE_MS } from '../../src/server/sessions/start-up-watch.ts';
import { openUnitsOfWork, type UnitsOfWork } from '../../src/server/sessions/units-of-work.ts';
import type { UnitRecord } from '../../src/server/state/records.ts';
import { createTerminalHolds, type TerminalHolds } from '../../src/server/terminal-hold.ts';
import type { LiveActivityEvent } from '../../src/shared/activity.ts';
import type { Ask } from '../../src/shared/ask.ts';
import type { ChannelSettled } from '../../src/shared/channel.ts';
import { CockpitError, isCockpitError } from '../../src/shared/cockpit-error.ts';
import type { Session } from '../../src/shared/session.ts';
import { HOUSE } from '../support/channel-client.ts';
import {
  callInMemory,
  cancelInMemory,
  type InMemoryExchange,
} from '../support/channel-in-memory.ts';
import { DRIVER_DEFAULTS } from '../support/driver-defaults.ts';
import { PATIENCE } from '../support/patience.ts';
import {
  ASK_BY_KEYS_PATH,
  ASK_PATH,
  ASKED_IN_TERMINAL_PATH,
  askSettledPath,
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
  readonly exchange: InMemoryExchange;
  /** How many times the key's channel had closed when the call was made. */
  readonly closuresBefore: number;
  /** Whether its body is held back, to be sent by a later command. */
  held: boolean;
}

/** The answers an app gives a request: one that fits, one that does not. */
const REQUEST_ANSWERS = { fits: { approved: true }, misfit: { approved: 'yes' } } as const;

/**
 * The channel as the world drives it: the agent's calls made in memory, the
 * app's answers, and what the properties M1–M7 look at.
 */
class ChannelWatch {
  /** Each breach of M1–M7: `M<n> <what>`. */
  readonly breaches: string[] = [];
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
  #nextRpcId = 0;

  /** Whether the cockpit closed: from then on nobody is told, and nothing is checked. */
  readonly #isClosed: () => boolean;
  /**
   * Told the key of each request as it is told opened, and whether it is a
   * background task's: its session listed it in the step before, when the
   * world could not yet tell whose it is.
   */
  readonly #requestOpened: (key: string, ofATask: boolean) => void;

  constructor(
    channels: SessionChannels,
    hooks: RecordingHookAccess,
    sessions: () => Sessions,
    isClosed: () => boolean,
    requestOpened: (key: string, ofATask: boolean) => void,
  ) {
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
      ({ id, by }) => {
        const told = (this.#settledTold.get(id) ?? 0) + 1;
        this.#settledTold.set(id, told);
        this.#settledBy.set(id, by);
        if (told > 1) this.breaches.push(`M3 told again ${id}`);
      },
    );
  }

  /** The requests of a key told opened and not yet told settled, in the order they opened. */
  openOf(key: string): string[] {
    return this.#opened
      .filter((each) => each.key === key && !this.#settledBy.has(each.id))
      .map(({ id }) => id);
  }

  /** Checks a session as it is told: M1, M2, M3. */
  seeSession(session: Session): void {
    if (this.#isClosed()) return;
    const listed =
      session.state === 'waiting'
        ? session.pending.flatMap((each) => (each.kind === 'request' ? [each.id ?? ''] : []))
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

  /** The agent of the key calls a message, its own call or a task's, with the key's token now. */
  call(
    key: string,
    message: 'awaitReview' | 'publishModel',
    options: {
      readonly task?: string;
      readonly misfit?: boolean;
      readonly held?: boolean;
      readonly token?: string;
    },
    hear: (path: string) => void,
  ): void {
    const token = options.token ?? this.#hooks.tokenOf(key);
    if (token === undefined) return;
    const rpcId = ++this.#nextRpcId;
    const ref = `ref-${rpcId}`;
    if (options.task !== undefined) hear(taskCallStartedPath(options.task, ref));
    const args =
      message === 'publishModel'
        ? { rooms: options.misfit === true ? [{ name: 3 }] : [{ name: 'Hall' }] }
        : { summary: options.misfit === true ? 3 : 'Two floors.' };
    const exchange = callInMemory(this.#channels.handle, {
      token,
      message,
      arguments: args,
      rpcId,
      meta: { 'claudecode/toolUseId': ref },
      bodyHeld: options.held === true,
    });
    this.#calls.push({
      key,
      token,
      message,
      arguments: args,
      rpcId,
      ref,
      exchange,
      closuresBefore: this.#closures.get(key) ?? 0,
      held: options.held === true,
    });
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
    const made = this.#pick(key, pick);
    if (made !== undefined) cancelInMemory(this.#channels.handle, made.token, made.rpcId);
  }

  /** The agent closes the connection of one of the key's calls. */
  closeConnection(key: string, pick: number): void {
    this.#pick(key, pick)?.exchange.close();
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
   * The app answers a request: one drawn from every request id issued, or
   * one never issued; checked as M4 says.
   */
  respond(
    pick: number | 'unknown',
    given: keyof typeof REQUEST_ANSWERS,
    closed: () => boolean,
  ): void {
    const id =
      pick === 'unknown'
        ? 'no-such-request'
        : (this.#opened[pick % Math.max(this.#opened.length, 1)]?.id ?? 'no-such-request');
    const issued = this.#opened.some((each) => each.id === id);
    const settledBefore = this.#settledBy.get(id);
    const openBefore = issued && settledBefore === undefined;
    this.#channels.respond(id, REQUEST_ANSWERS[given]).then(
      () => {
        if (settledBefore !== undefined)
          this.breaches.push(`M4 answer to ${id} settled ${settledBefore} taken`);
        if (given === 'misfit') this.breaches.push(`M4 misfit answer to ${id} taken`);
      },
      (refused: unknown) => {
        if (closed() && !(refused instanceof CockpitError)) return;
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

  /** Whether the key's session lists background tasks' requests alone. */
  listsTasksRequestsAlone(key: string): boolean {
    const session = this.#sessions().session(key);
    return (
      session?.state === 'waiting' &&
      session.pending.every(
        (each) => each.kind === 'request' && this.taskRequests.has(each.id ?? ''),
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

  #pick(key: string, pick: number): MadeCall | undefined {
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
  checkTheRefusals(closed: boolean): void {
    for (const { made, why } of this.#mustBeRefused.splice(0)) {
      const { status } = made.exchange;
      if (status === undefined) this.#mustBeRefused.push({ made, why });
      else if (status !== 401 && !(closed && status === 503)) {
        this.breaches.push(`M7 ${made.key} call ${why} answered ${status}`);
      }
    }
  }
}

/** The core and the units of work on their doubles, and what the properties look at. */
class World {
  readonly host: FakeHost = createFakeHost();
  readonly asks: Asks = createTestAsks();
  readonly holds: FakeHolds = createFakeHolds();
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
  readonly sessions: Sessions;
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
  units: UnitsOfWork | undefined;
  closed = false;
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
  /** What each key's screen shows, as a command last showed it. */
  readonly #shown = new Map<string, string>();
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
  readonly hooks: RecordingHookAccess = createRecordingHookAccess();
  readonly channels: SessionChannels = createSessionChannels({
    declaration: HOUSE,
    serverInfo: { name: 'house', version: '0.0.0' },
    url: 'http://127.0.0.1:4000/channel',
    callRefOf: (meta) => this.#driver.callRefOf(meta),
    reportFailure: (cause) => this.channelFailures.push(String(cause)),
  });
  /** What the channel's runtime reported failing: nothing, ever. */
  readonly channelFailures: string[] = [];
  readonly channel: ChannelWatch = new ChannelWatch(
    this.channels,
    this.hooks,
    () => this.sessions,
    () => this.closed,
    (key, ofATask) => {
      // A call of the session's own, as its ask is: its own turn goes on.
      if (!ofATask) this.#ownTurnMoved(key, false);
      else this.#seeIdles(this.sessions.list().filter((session) => session.key === key));
    },
  );

  /** The activity of every key, followed from the open. */
  readonly activity: Activity = createActivity({
    session: (key) => this.sessions.session(key),
    conversationOf: (key) => this.sessions.conversationOf(key),
    asks: this.asks,
    channel: this.channels,
    appTurnTaken: (key, turn) => {
      this.units?.appTurnTaken(key, turn).catch((error: unknown) => {
        // A close settles every operation of the queue unwritten: no record is written after it.
        if (!this.closed)
          this.activityBreaches.push(`${key} app turn ${turn} not written: ${error}`);
      });
    },
  });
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
   * the order heard, a moment later.
   */
  readonly #handedAt = new Map<string, { readonly heard: number; readonly text: string }>();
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

  constructor({ exitOnSignal, escWithdraws, slowness, idleTimeoutMs, elicitations }: Setting) {
    this.#idleTimeoutMs = idleTimeoutMs;
    this.#elicitationsOption = elicitations;
    const driver = this.#driver;
    Object.assign(driver, {
      interrupting: { ...driver.interrupting, terminalAsk: { keys: TERMINAL_ASK_KEYS } },
    });
    driver.promptFitsLaunch = (prompt) => prompt.length <= COMMAND_LINE_LIMIT;
    // The driver's watch tells where its reading of the record began, once it read the file's size.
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
            from: this.#recordSize.get(conversation.conversationId) ?? 0,
          },
        ]);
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
    const revoke = this.hooks.revoke.bind(this.hooks);
    this.hooks.revoke = (key) => {
      // Its going written, or a launch that failed: the core closed its channel first.
      this.channel.closedFor(key, 'going');
      revoke(key);
    };
    this.sessions = createSessions({
      host: this.host,
      driver,
      hooks: this.hooks,
      channel: this.channels,
      folders: stubFolders(),
      environment: () => ({ PATH: '/usr/bin' }),
      admitAgent: async () => {},
      confinement: async () => ({
        stateRoots: ['/state'],
        appAddresses: [],
        listener: { host: '127.0.0.1', port: 4000 },
      }),
      holds: this.#countedHolds(),
      asks: this.asks,
      signal: (pid) => {
        const key = KEYS.find((each) => this.host.pidOf(each) === pid);
        if (key === undefined) return;
        this.#ending.add(key);
        this.channel.closedFor(key, 'signal');
        this.channel.sendAgainAsSignalled(key);
        if (exitOnSignal) this.host.exit(key);
      },
      elicitations,
      activity: {
        ...this.activity,
        launching: (key) => {
          this.#launchingFacts.set(key, []);
          this.activity.launching(key);
        },
        launched: (key) => {
          const held = this.#launchingFacts.get(key) ?? [];
          this.#launchingFacts.delete(key);
          this.#noteTold(key, held);
          this.activity.launched(key);
        },
        launchFailed: (key, conversation) => {
          // The activity drops what a launch that failed told: none of it counts.
          this.#launchingFacts.delete(key);
          this.activity.launchFailed(key, conversation);
        },
        told: (key, facts) => {
          const held = this.#launchingFacts.get(key);
          if (held === undefined) this.#noteTold(key, facts);
          else held.push(...facts);
          this.activity.told(key, facts);
        },
        forget: (key) => {
          this.#forgotten(key);
          this.activity.forget(key);
        },
        gone: (key) => {
          this.activity.gone(key);
          // What was held is told under its turn first; then the session's end closes it, telling nothing.
          this.#openTurnOf.set(key, null);
          // Its turns and tasks close here, once what was held is out: the list may tell the end
          // before. A later session may tell a task before any prompt (a Stop's list): it is its own.
          this.#closeTheSession(key);
        },
      },
    });
    this.channels.bind(this.sessions);
    for (const key of KEYS) this.activity.follow(key, (event) => this.#seeActivity(key, event));
    this.#watchTheLaunches();
    this.sessions.follow((list) => {
      this.#seeEnds(list);
      this.#seeIdles(list);
      for (const session of list) this.channel.seeSession(session);
    });
    this.#watchTheAsks();
    this.#watchTheEndabilityCounts();
    this.#watchTheInterrupts();
    this.#watchTheIdleEnds();
    this.#watchTheEndsAsked();
  }

  async open({ maxSessions, idleTimeoutMs }: Setting): Promise<void> {
    this.units = await openUnitsOfWork({
      sessions: this.sessions,
      records: this.records,
      jobs: JOBS,
      driver: { launchSettings: () => ({}), canResume: async () => true },
      environment: () => ({ PATH: '/usr/bin' }),
      folders: stubFolders(),
      ...(maxSessions === undefined ? {} : { maxSessions }),
      ...(idleTimeoutMs === undefined ? {} : { idleTimeoutMs }),
    });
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
   * last prompt passed withdrawn into the box by an early Esc, or nothing
   * yet.
   */
  show(key: string, screen: 'input-box' | 'dialog' | 'withdrawn' | 'blank'): void {
    this.#shown.set(key, screen);
    if (screen === 'blank') this.host.show(key, '');
    else if (screen === 'withdrawn') {
      // A prompt shown withdrawn while an interrupt runs is read so: its own turn rests (I7).
      if (this.#interruptsRunning.has(key)) this.#restSeenInTheInterrupt.add(key);
      this.host.show(key, withdrawnScreen(this.lastPrompt.get(key) ?? ''));
    } else this.host.show(key, stubScreen(screen === 'dialog' ? 'onboarding' : 'input-box'));
  }

  /**
   * Makes the transcript of the key's session record an interruption, as the
   * driver reports it. Nothing is recorded while no follow reads the
   * session's transcript (its launch not yet started on the host): the core
   * could not hear it, and its own turn goes on.
   */
  recordInterruption(key: string): void {
    const conversationId = this.sessions.conversationOf(key);
    const following = this.#driver.follows.findLast(
      (each) => !each.stopped && each.conversation.conversationId === conversationId,
    );
    if (following === undefined) return;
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
  #countedHolds(): TerminalHolds {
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
      ({ action }) => action === 'started' && this.#checkTheAppsPrompt(key, told, prompt),
      () => {},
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
      ({ action }) => action === 'sent' && this.#checkTheAppsPrompt(key, told, prompt),
      () => {
        // A prompt the agent did not take, its box cleared: a take of it heard later is none of the app's.
        if (this.#handedAt.get(key)?.text === prompt) this.#handedAt.delete(key);
      },
    );
    this.call(`send ${file}`, sending);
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
        kept.some((turn) => !anyTold.has(turn)) ||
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
   * Checks the prompt of a run or send that the agent took: once a prompt
   * with its text, heard since the cockpit handed it, was told (and no prompt with
   * no text, which no note can match), one of them is the app's. One told
   * before it was handed, a run's typed prompt still to type among them, is
   * no prompt the app sent.
   */
  #checkTheAppsPrompt(key: string, told: number, prompt: string): void {
    const handed = this.#handedAt.get(key);
    // Handed before the call, or another prompt handed since (a send typed ahead of a run's).
    if (handed === undefined || handed.heard < told) return;
    if (handed.text.trimEnd() !== prompt.trimEnd()) return;
    const prompts = (this.#promptsOf.get(key) ?? [])
      .slice(handed.heard)
      .flatMap((event) => (event.type === 'prompt' ? [event] : []));
    if (prompts.some((event) => event.text === undefined || event.source === 'agent')) return;
    const same = prompts.filter((event) => event.text === prompt);
    if (same.length > 0 && !same.some((event) => event.source === 'app')) {
      this.activityBreaches.push(
        `${key} the app's prompt told ${same.map((e) => e.source).join(',')}`,
      );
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
    const listed = new Set(this.unitsOfWork.list().map((session) => session.key));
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
    this.closed = true;
    this.call('close', this.unitsOfWork.close());
    this.channels.close();
    this.sessions.close();
    this.activity.close();
  }

  /** The agent of the key calls `awaitReview`, its own call or a task's: only an agent on the host calls. */
  request(key: string, task?: Task, held = false): void {
    if (this.host.pidOf(key) === undefined) return;
    this.#sessionStarts(key);
    if (task !== undefined && this.sessions.session(key)?.state === 'starting') return;
    if (task !== undefined && this.sessions.session(key)?.state === 'idle')
      this.#idleBeneath.add(key);
    this.channel.call(
      key,
      'awaitReview',
      { ...(task === undefined ? {} : { task }), held },
      (path) => this.receive(key, path),
    );
  }

  /** The agent of the key publishes a notice, or calls with an input that does not fit. */
  notice(key: string, misfit: boolean): void {
    if (this.host.pidOf(key) === undefined) return;
    this.#sessionStarts(key);
    const message = misfit ? 'awaitReview' : 'publishModel';
    this.channel.call(key, message, { misfit }, (path) => this.receive(key, path));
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
    for (let waited = 0; waited < DRAIN_MS; waited += DRAIN_STEP_MS) {
      for (const key of KEYS) this.host.exit(key);
      await vi.advanceTimersByTimeAsync(DRAIN_STEP_MS);
    }
    // What the activity's order still holds waits for its record no longer than this.
    await vi.advanceTimersByTimeAsync(ACTIVITY_RECORD_WAIT_MS);
  }

  /**
   * The agent asks about a new call: held for the app, on a request the
   * interrupt's reply stops or on one only keys stop, or in its terminal
   * only.
   */
  ask(key: string, way: 'held' | 'held-by-keys' | 'in-terminal' | 'elicited'): void {
    const call = `call-${[...this.#calls.values()].flat().length + 1}`;
    this.#calls.set(key, [...(this.#calls.get(key) ?? []), call]);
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
    };
    this.receive(key, `${path[way]}${call}`);
    const hook = this.holds.held[held];
    if (hook !== undefined) this.#callOfHeld.set(hook, call);
    if (way === 'elicited') this.#checkTheHold(call, hook, this.asks.pending(key).length > opened);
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
    for (const [hook, call] of this.#callOfHeld) if (call === ref) hook.closeByAgent();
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
    if (
      [ASK_SETTLED_PREFIX, CALL_FINISHED_PATH, TOOL_RAN_PATH].some((each) => path.startsWith(each))
    ) {
      this.#wordAt.set(key, Date.now());
    }
    const ownTurn = ownTurnMove(path);
    this.#hearing = path;
    try {
      this.sessions.receive({ key, path, body: {} }, (onClosed) =>
        this.#seeingTheInterruptReply(key, this.holds.hold(onClosed)),
      );
    } finally {
      this.#hearing = undefined;
    }
    if (ownTurn !== undefined) this.#ownTurnMoved(key, ownTurn);
  }

  /**
   * Checks the asks against the sessions once a command ran: each session
   * lists exactly its asks pending, in the order they opened, and no hook is
   * held for an ask settled or a session ended. After the close neither
   * the core nor the hooks move again.
   */
  checkTheAsks(): void {
    this.channel.checkTheRefusals(this.closed);
    if (this.closed) return;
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
    if (!this.#taskOfCall.has(call) || this.#askOfCall.has(call)) return false;
    const key = [...this.#taskCalls].find(([, calls]) => calls.includes(call))?.[0];
    if (key === undefined) return false;
    return (this.#countsOut.get(key) ?? 0) > 0 || this.#mayPressKeys(key);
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
      const told = this.#settledTold.get(id) ?? 0;
      if (told !== 1) this.askBreaches.push(`told ${told} times ${id}`);
    }
  }

  #watchTheAsks(): void {
    this.asks.follow('*', (ask) => {
      const call = refOf(ask);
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
    for (const [hook, of] of this.#callOfHeld) if (of === call) this.#handedOver.add(hook);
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
      this.#ending.delete(options.name);
      this.#gone.delete(options.name);
      this.#startedAt.set(options.name, Date.now());
      this.channel.reopenedFor(options.name);
      this.#ownTurnMoved(options.name, false);
      this.#idleBeneath.delete(options.name);
      if (this.failNextStart) {
        this.failNextStart = false;
        await elapsed(LAUNCH_FAILS_AFTER_MS);
        throw new SessionHostError('host-failed', 'tmux failed to start the session.');
      }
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
    host.sendText = async (name, text, pacing) => {
      this.#write(name, `text:${text}`);
      this.#handedAt.set(name, { heard: this.#toldOf(name), text });
      await sendText(name, text, pacing);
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
      this.#whileInterrupting(key, () => interruptAndEnd(key, reason));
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
        try {
          const result = await interrupt(key);
          if (result.action === 'interrupted') this.#checkTheInterrupted(key, result.state);
          return result;
        } finally {
          this.#interruptsRunning.delete(key);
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

  /** Whether a session waits on background tasks' asks alone. */
  #waitsOnTasksAlone(session: Session | undefined): boolean {
    return (
      session?.state === 'waiting' &&
      session.pending.every(
        (each) =>
          each.id !== undefined &&
          (this.#taskAsks.has(each.id) || this.channel.taskRequests.has(each.id)),
      )
    );
  }

  /** Marks each end for idleness begun on a session that something held, or too soon, as the end begins. */
  #watchTheIdleEnds(): void {
    const end = this.sessions.end.bind(this.sessions);
    this.sessions.end = (key, reason) => {
      if (reason === 'idle-timeout') {
        const session = this.sessions.session(key);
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
    let settled = false;
    return () => {
      if (settled) return;
      settled = true;
      const left = (this.#endsAsked.get(key) ?? 1) - 1;
      if (left === 0) this.#endsAsked.delete(key);
      else this.#endsAsked.set(key, left);
    };
  }

  /**
   * Counts the interrupt's keys pressed while it runs: an end's whole run,
   * its interrupt's inside it, is one mark.
   */
  async #whileInterrupting<T>(key: string, run: () => Promise<T>): Promise<T> {
    const outermost = !this.#interrupting.has(key);
    if (outermost) {
      this.#interrupting.set(key, 0);
      this.#settledByTheReply.set(key, new Set());
    }
    try {
      return await run();
    } finally {
      if (outermost) {
        this.#interrupting.delete(key);
        this.#settledByTheReply.delete(key);
        this.#stoppedByTheReply.delete(key);
        this.#terminalPressedAt.delete(key);
      }
    }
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
    // A write to a session gone is refused by the host: nothing reaches an agent.
    if (this.host.pidOf(key) === undefined) return;
    if (this.channel.listsARequest(key) && !this.#interrupting.has(key)) {
      this.channel.breaches.push(`M6 ${key} ${write} pressed while a request is listed`);
    }
    const ownTurnOver = this.#ownTurnOver.has(key) || this.#idleBeneath.has(key);
    // The interrupt's choice of keys: its first press, not the busy keys after a form it closed first.
    const chosenPress = firstPress && !this.#terminalPressedAt.has(key);
    if (chosenPress && ownTurnOver && this.channel.listsTasksRequestsAlone(key)) {
      this.channel.breaches.push(`M6 ${key} busy keys over tasks' requests alone`);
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

/** A command that does something to the world, then lets every promise it began move on. */
function command(label: string, act: (world: World) => unknown): Command {
  return {
    check: () => true,
    async run(_model, world) {
      await act(world);
      await vi.advanceTimersByTimeAsync(0);
      world.checkTheAsks();
    },
    toString: () => label,
  };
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
      command(`run ${job} ${file}${fresh ? ' fresh' : ''}`, (world) => {
        world.lastPrompt.set(keyOf(file), job === 'long' ? LONG_PROMPT : `Explain ${file}.`);
        world.run(job, file, fresh);
      }),
    ),
  },
  {
    weight: 3,
    arbitrary: fc.tuple(file, fc.constantFrom('Hello.', LONG_PROMPT)).map(([file, prompt]) =>
      command(`send ${file} ${prompt.length}`, (world) => {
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
        command(`open ${file}${fresh ? ' fresh' : ''}`, (world) =>
          world.call(`open ${file}`, world.unitsOfWork.open(keyOf(file), { fresh })),
        ),
      ),
  },
  {
    weight: 2,
    arbitrary: file.map((file) =>
      command(`interrupt ${file}`, (world) =>
        world.call(`interrupt ${file}`, world.unitsOfWork.interrupt(keyOf(file))),
      ),
    ),
  },
  {
    weight: 2,
    arbitrary: file.map((file) =>
      command(`interrupt ${file}, the app answering just after`, async (world) => {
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
      command(`end ${file}`, (world) =>
        world.call(`end ${file}`, world.sessions.end(keyOf(file), 'app')),
      ),
    ),
  },
  {
    weight: 2,
    arbitrary: file.map((file) =>
      command(`end-unit ${file}`, (world) =>
        world.call(`end-unit ${file}`, world.unitsOfWork.end(keyOf(file))),
      ),
    ),
  },
  {
    weight: 2,
    arbitrary: file.map((file) => command(`remove ${file}`, (world) => world.remove(keyOf(file)))),
  },
  { weight: 1, arbitrary: fc.constant(command('close', (world) => world.close())) },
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
      command(`release-calls ${file}`, (world) => world.channel.releaseHeld(keyOf(file))),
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
          closes
            ? world.channel.closeConnection(keyOf(file), pick)
            : world.channel.cancel(keyOf(file), pick),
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
        command(`respond ${pick} ${given}`, (world) =>
          world.channel.respond(pick, given, () => world.closed),
        ),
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
        command(`answer ${file} ${given}`, (world) => world.answer(keyOf(file), given)),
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
      command(`page-attach ${file}`, (world) => world.pageAttach(keyOf(file))),
    ),
  },
  {
    weight: 2,
    arbitrary: fc
      .tuple(file, fc.constantFrom('attach' as const, 'task-asked' as const, 'task-form' as const))
      .map(([file, meanwhile]) =>
        command(`interrupt-with-keys-held ${file} ${meanwhile}`, (world) =>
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
});

/** How many sequences a run of the suite tries: a fraction of a second on a laptop. */
const RUNS = 300;

/** What begins the id of a conversation an agent moved to by itself. */
const CLEARED = 'cleared-';

/** The seed, path and commands' path of a failure to replay, as its report gives them. */
function replay(): { parameters: fc.Parameters<unknown>; replayPath?: string } {
  const {
    INTERLEAVINGS_SEED: seed,
    INTERLEAVINGS_PATH: path,
    INTERLEAVINGS_REPLAY_PATH: replayPath,
  } = process.env;
  return {
    parameters: {
      numRuns: RUNS,
      ...(seed === undefined ? {} : { seed: Number(seed) }),
      ...(path === undefined ? {} : { path }),
    },
    ...(replayPath === undefined ? {} : { replayPath }),
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('the sessions, whatever the order of what happens to them', () => {
  it(
    'leave no session between two phases, every call settled, each end told once, nothing typed into a session being ended, no interrupt pressing twice or resolved on a session not idle, no removed key known nor its record come back, no session held ended for idleness, every ask settled and told once, a session waiting exactly on its pending asks, no hook held past its ask, no key pressed while an ask the app can answer is pending but an interrupt’s one press after its reply or for an oldest held ask that takes none, no reply to such an ask, a late answer refused with what settled its ask, an input request held exactly under `elicitations: app`, no hook with a closing reply let go, a form shown in the terminal closed before the turn is stopped, an answer told only with a terminal settlement; a background task’s ask: I1 never settled by the own turn, I2 never given the interrupt’s reply, I3 no key over one in the terminal, I4 a hand-over released once and written nothing, I5 handed over once, only to the terminal, never during an interrupt, I6 the session back to its own turn’s state, I7 an interrupt over only once its own turn is, I8 counted only while held, I9 none in the terminal while a key is pressed; a channel request: M1 never listed nor told on a closed channel, M2 listed exactly while open, in order, M3 settled and told once, M4 every answer resolved or refused for a reason, M5 settled before its agent is signalled or killed, M6 no key over one but an interrupt’s, M7 nothing opened by an earlier token, a closed channel or a body held across its close; the activity: A1 every key’s events in cursor order, its follower given exactly what is held, A2 a prompt the app sent and the agent took told `app` and one typed in the terminal never, A3 a marker or text of the record told in its own turn, none closing a newer one, A4 nothing held of before a removal, A5 once drained nothing held back and every prompt taken told once, A6 no turn or task of an earlier session told, A7 places in the record never back, A8 each move to a new conversation told once with its reason, E1 the app’s turns kept in the record',
    async () => {
      const { parameters, replayPath } = replay();
      await fc.assert(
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
              await world.open(setting);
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
              world.channel.checkTheRefusals(world.closed);
              expect(world.channel.breaches).toEqual([]);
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
              expect(world.activityBreaches).toEqual([]);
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
        parameters,
      );
      // Its many sequences take a few seconds alone, more beside the other files under coverage.
    },
    PATIENCE.integrationTest,
  );
});
