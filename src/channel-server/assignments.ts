import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Channel } from '../channel/index.js';
import { type Issue, issuesOf } from '../shared/cockpit-error.js';
import { deepFrozen } from '../shared/deep-frozen.js';
import type { Standing } from './asked-call.js';
import type { ServedCaller } from './caller.js';
import type { EventStream } from './event-stream.js';
import { ChannelClosedError, type HeldCall, type HeldCalls } from './held-calls.js';
import type { JsonRpcId } from './json-rpc.js';
import { LOOP_ANSWER } from './loop-tools.js';
import type { OpenRequests, Schema } from './open-requests.js';
import { type OwnerOf, RecentSettlements } from './recent-settlements.js';
import type {
  AssignOutcome,
  CancelOutcome,
  ChannelAssignment,
  ChannelCall,
  ChannelPresence,
  ChannelSinks,
} from './records.js';
import { misfitError, type ToolResult, textResult, toolError } from './tool-results.js';

/** The limits of the loop, each as the runtime was given it. */
export interface AssignmentLimits {
  /** How many assignments wait in a connection's line at most; 0 queues nothing. */
  readonly lineLimit: number;
  /** How long after the work it held ended a connection still counts as working. */
  readonly graceMs: number;
  /** How long a connection that holds an assignment may make no call before the assignment is lost. */
  readonly silenceLimitMs: number;
}

/** What the loop needs. */
export interface AssignmentsOptions {
  /** The declaration, checked. */
  readonly channel: Channel;
  readonly clock: () => Date;
  readonly limits: AssignmentLimits;
  /**
   * For agents across a network, where a call may be lost with what it
   * carried: a waiting call made while its connection holds an assignment is
   * held for so long, then given that assignment again. Without it such a
   * call is refused, and nothing is asked of a call before it is written to.
   */
  readonly givingAgain?: { readonly firstMs: number; readonly laterMs: number } | undefined;
  /** Whose memory of settlements a connection's is; one for all by default. */
  readonly ownerOf?: OwnerOf | undefined;
  /** Holds each waiting call open. */
  readonly held: HeldCalls;
  /** The declared requests: those made within an assignment end with its cancellation. */
  readonly requests: Pick<OpenRequests, 'endWithin'>;
  /** Told of each assignment and presence; what they throw is theirs to catch. */
  readonly told: Pick<
    ChannelSinks,
    'assignmentQueued' | 'assignmentTaken' | 'assignmentSettled' | 'presenceChanged'
  >;
}

/** The outcome of a check made before a call's step. */
export type Checked = Awaited<ReturnType<Schema['safeParseAsync']>>;

/** A call of the tool an agent waits on, at its step. */
export interface WaitingCall {
  readonly connection: string;
  /** Who made it, where the runtime is told more of a caller than its connection. */
  readonly caller?: ServedCaller | undefined;
  readonly rpcId: JsonRpcId;
  /** The call's `_meta` as received, frozen. */
  readonly meta: Readonly<Record<string, unknown>>;
  /** The agent's own mark of the call, when it carries one. */
  readonly ref?: string | undefined;
  readonly progressToken?: JsonRpcId | undefined;
  /** The call's event stream, begun. */
  readonly stream: EventStream;
}

/** A call that returns an assignment, or says it cannot be done, at its step: what it named, checked before. */
export interface EndingCall {
  readonly connection: string;
  /** The `assignment` argument as received. */
  readonly given: unknown;
  /** That argument, checked as a text. */
  readonly assignment: Checked;
}

type SettledState = 'done' | 'failed' | 'cancelled' | 'lost';

/** How a connection's place is given to another. */
export interface Succession {
  /** What the older's agent is told, as a tool error. */
  readonly told: string;
  /** What becomes of the assignment the older holds. */
  readonly held: 'lost' | 'passed';
}

/** The news a connection's next call is answered with: the assignment it held ended without it, or its place was given to another. */
export interface LoopNews {
  /** The assignment that ended, and how; none for an agent that held none as its place was given away. */
  readonly ended?:
    | { readonly assignment: string; readonly state: 'cancelled' | 'lost' }
    | undefined;
  /** The tool error that tells the agent. */
  readonly answer: ToolResult;
}

/** The assignment a connection holds, and what its agent knows of it. */
interface Holding {
  /** The assignment as it was taken, by this connection or the one its place came from. */
  record: ChannelAssignment;
  /**
   * `taken`: the assignment is open. `cancelled` or `lost`: it is settled so
   * for the app, and the agent's next call is answered with it.
   */
  told: 'taken' | 'cancelled' | 'lost';
  /** How many times it was given again. */
  given: number;
  /** While a waiting call is open: the time before it is given again, running or over. */
  hold?: { readonly timer: ReturnType<typeof setTimeout>; over: boolean } | undefined;
}

/** How an assignment ended, and which connection held it, or was to have it. */
interface Settled {
  readonly state: SettledState;
  readonly connection: string;
}

/** A waiting call held open. */
interface Waiting {
  readonly call: HeldCall;
  readonly meta: Readonly<Record<string, unknown>>;
  readonly ref: string | undefined;
}

/** One connection's place in the loop. */
interface Loop {
  readonly connection: string;
  /** Whether the connection was closed: nothing is given to it any more. */
  closed: boolean;
  /** The open waiting call. */
  waiting?: Waiting | undefined;
  /** Across a network: a second one, standing by to have the first's place if nobody is there to hear that one. */
  standby?: Waiting | undefined;
  held?: Holding | undefined;
  /** Its place was given to another, and its agent was not told yet: what its next call is answered with. */
  displaced?: { readonly text: string; readonly ended: LoopNews['ended'] } | undefined;
  /** The queued assignments, in order. */
  readonly line: ChannelAssignment[];
  /** Runs after the work held ended, until a waiting call or its end. */
  grace?: ReturnType<typeof setTimeout> | undefined;
  /** Runs while an assignment is held and no request of the connection, or made within it, is open. */
  silence?: ReturnType<typeof setTimeout> | undefined;
  /** When the connection's last call came, or it took what it holds, or its last request ended. */
  silentSince: string;
  /** Whether the silence limit passed since the connection's last call. */
  lapsed: boolean;
  /** The presence last worked out, and when its state began. */
  state: ChannelPresence['state'];
  since: string;
  /** The presence last told; before any was, the absence a connection with no loop reads as. */
  shown: ChannelPresence;
}

/**
 * The assignment loop: for each connection, the waiting call it has open,
 * the assignment it holds and the line behind it; `assign` and `cancel`;
 * presence, the grace after an assignment ended and the silence limit.
 *
 * After every step: a waiting call is open only while its connection holds
 * nothing and its line is empty, but across a network, where the head waits
 * until the call was asked about, and an assignment held is given again; an assignment is taken only as the one its
 * connection holds; each open assignment is in one place, a line or a
 * connection's hold.
 *
 * Everything that moves a loop runs inside one {@link Assignments.step}:
 * each assignment is told as it changes, then, once at the step's end, each
 * connection that became absent has its line settled lost, and each
 * presence that changed is told.
 *
 * A sink may call back into the runtime while it is told (`cancel`,
 * `closeConnection`): so an assignment leaves its place, and its
 * connection's hold says what came of it, before its sink is told, and
 * nothing read before a sink is trusted after it.
 */
export class Assignments {
  readonly #options: AssignmentsOptions;
  /** Each connection's loop, in the order they began. */
  readonly #loops = new Map<string, Loop>();
  /** The loop of each open assignment, by id. */
  readonly #open = new Map<string, Loop>();
  readonly #settled: RecentSettlements<Settled>;
  /** The mark of each connection's waiting call served last, kept until the connection is closed. */
  readonly #served = new Map<string, string>();
  /** How many declared requests of each connection are open. */
  readonly #openRequests = new Map<string, number>();
  /** How many are open that were made within each assignment, whichever connection holds it now. */
  readonly #openWithin = new Map<string, number>();
  /** The loops the running step moved. */
  readonly #moved = new Set<Loop>();
  #depth = 0;

  /** @param options - See {@link AssignmentsOptions}. */
  constructor(options: AssignmentsOptions) {
    this.#options = options;
    this.#settled = new RecentSettlements(options.ownerOf);
  }

  /**
   * Runs one synchronous step of the loop: what moves in it is told as the
   * class says, the presences once, at its end. A step within a step is
   * part of it.
   *
   * @param move - What the step does.
   * @returns What `move` returned.
   */
  step<T>(move: () => T): T {
    this.#depth += 1;
    try {
      return move();
    } finally {
      if (this.#depth === 1) this.#tellWhatMoved();
      this.#depth -= 1;
    }
  }

  /**
   * Hands an assignment to a connection.
   *
   * @param connection - The connection, as `authenticate` gives it.
   * @param message - The assignment's name in the declaration.
   * @param input - What the app sends, unchecked.
   * @returns The assignment, `taken` by a waiting agent or `queued` behind
   * the work its connection is on; or why it was refused, checked in this
   * order: `unknown-kind`, `invalid-input` (an input that does not fit, or
   * that JSON cannot write), `no-agent` (no agent of the connection is in
   * the loop), `line-full`. What the input schema's check throws is thrown
   * as it is.
   * @throws {@link ChannelClosedError} once closed.
   */
  async assign(connection: string, message: string, input: unknown): Promise<AssignOutcome> {
    const closed = () =>
      new ChannelClosedError(`the assignment ${JSON.stringify(message)} was handed`);
    if (this.#options.held.closed) throw closed();
    const declared = Object.hasOwn(this.#options.channel, message)
      ? this.#options.channel[message]
      : undefined;
    if (declared?.kind !== 'assignment') return { refused: 'unknown-kind' };
    const parsed = await (declared.input as unknown as Schema).safeParseAsync(input);
    if (!parsed.success) {
      return { refused: 'invalid-input', issues: issuesOf(parsed.error.issues) };
    }
    const unwritable = jsonIssue(parsed.data);
    if (unwritable !== undefined) return { refused: 'invalid-input', issues: [unwritable] };
    // One synchronous step from here: only the connection's place now decides.
    return this.step((): AssignOutcome => {
      if (this.#options.held.closed) throw closed();
      const loop = this.#loops.get(connection);
      // The one that stood by has its place then, and may be gone too.
      while (loop?.waiting?.call.gone === true) this.#letGo(loop);
      if (loop === undefined || this.#stateOf(loop) === 'absent') return { refused: 'no-agent' };
      return this.#hand(loop, message, parsed.data);
    });
  }

  /**
   * Cancels an assignment: one queued leaves its line, and each one behind
   * it is told its new place; one taken is settled at once, each request
   * made within it answered with the cancellation, and its agent told at its
   * next call.
   *
   * @param id - The assignment's id.
   * @param owner - Who cancels, where connections have owners: an
   * assignment of another owner's is an id never known. Anybody's without it.
   * @returns The assignment, `cancelled`; or `already-settled` with its
   * state, for one settled before; or `unknown-id`.
   * @throws {@link ChannelClosedError} once closed.
   */
  cancel(id: string, owner?: string): CancelOutcome {
    if (this.#options.held.closed) {
      throw new ChannelClosedError(`the assignment ${id} was cancelled`);
    }
    return this.step((): CancelOutcome => {
      const loop = this.#open.get(id);
      if (loop === undefined) {
        const state = this.#settled.of(id, owner)?.state;
        return state === undefined
          ? { refused: 'unknown-id' }
          : { refused: 'already-settled', state };
      }
      if (owner !== undefined && this.#options.ownerOf?.(loop.connection) !== owner) {
        return { refused: 'unknown-id' };
      }
      const held = loop.held;
      if (held?.record.id !== id) {
        const at = loop.line.findIndex((queued) => queued.id === id);
        const [queued] = loop.line.splice(at, 1);
        const cancelled = this.#settle(queued as ChannelAssignment, 'cancelled');
        this.#tellPlaces(loop);
        return { cancelled };
      }
      held.told = 'cancelled';
      this.#moved.add(loop);
      const cancelled = this.#settle(held.record, 'cancelled');
      // A request answered with the cancellation told the agent: it holds nothing from
      // here, unless a sink told of all this closed its connection meanwhile.
      const text = LOOP_ANSWER.cancelled(id);
      const told = this.#options.requests.endWithin(id, text);
      if (loop.held !== held) return { cancelled };
      const answered = this.#answerWaiting(loop, text);
      if (told || answered) this.#release(loop);
      return { cancelled };
    });
  }

  /**
   * Reads a connection's presence.
   *
   * @param connection - The connection.
   * @returns Its presence; for one the loop knows nothing of, `absent` since now.
   */
  presence(connection: string): ChannelPresence {
    const loop = this.#loops.get(connection);
    return loop === undefined
      ? deepFrozen({ connection, state: 'absent', since: this.#now() })
      : this.#presenceOf(loop);
  }

  /**
   * Lists the open assignments.
   *
   * @returns Connection by connection in the order their loops began: each
   * connection's taken one, then its line in order.
   */
  assignments(): readonly ChannelAssignment[] {
    return [...this.#loops.values()].flatMap(({ held, line }) =>
      held?.told === 'taken' ? [held.record, ...line] : line,
    );
  }

  /**
   * Gives a connection's place to another, in one step: see
   * `ChannelServer.succeed`, whose order this is.
   *
   * @param from - The connection that has the place.
   * @param to - The connection it is given to.
   * @param how - See {@link Succession}.
   */
  succeed(from: string, to: string, how: Succession): void {
    this.step(() => {
      const older = this.#loops.get(from);
      if (older === undefined) return;
      const newer = this.#loops.get(to) ?? this.#begin(to);
      newer.displaced = undefined;
      this.#moved.add(older);
      this.#moved.add(newer);
      const { waiting, standby } = older;
      older.waiting = undefined;
      older.standby = undefined;
      standby?.call.answer(toolError(how.told));
      const answered = waiting?.call.gone === false;
      waiting?.call.answer(toolError(how.told));
      this.#endGrace(older);
      if (how.held === 'lost') this.#loseTo(older, how.told, answered);
      else this.#passHeld(older, newer);
      this.#watchSilence(older);
      this.#tellPresence(older);
      // Read once the older's end was told: a sink told of it may have cancelled any of these.
      const passed = newer.held;
      if (how.held === 'passed' && passed?.told === 'taken') {
        this.#options.told.assignmentTaken(passed.record);
      }
      // One may have closed the newer too: the line is then lost where it is.
      if (newer.closed) return;
      for (const queued of older.line.splice(0)) {
        this.#open.set(queued.id, newer);
        newer.line.push(queued);
      }
      this.#tellLine(newer);
    });
  }

  /**
   * Reads the marks a connection is known by: see `ChannelServer.marksOf`.
   *
   * @param connection - The connection.
   */
  marksOf(connection: string): readonly string[] {
    const { waiting, standby } = this.#loops.get(connection) ?? {};
    const refs =
      waiting === undefined ? [this.#served.get(connection)] : [waiting.ref, standby?.ref];
    return refs.filter((ref) => ref !== undefined);
  }

  /**
   * A call was refused before the loop heard of it: an agent whose place was
   * given to another, refused with the very text it was to be told, has been
   * told.
   *
   * @param connection - The call's connection.
   * @param text - What the call was refused with.
   */
  refused(connection: string, text: string): void {
    const loop = this.#loops.get(connection);
    if (loop?.displaced?.text !== text) return;
    loop.displaced = undefined;
    this.#moved.add(loop);
  }

  /**
   * A call of a tool of the server came on a connection: its silence ends,
   * and when its place was given to another, or the assignment it held was
   * cancelled or lost meanwhile, this call is the one that tells it.
   *
   * @param connection - The connection.
   * @param waits - Whether it is a waiting call. Across a network, one made
   * while an assignment is held is no sign of life for it: an agent that
   * only goes round would hold it for ever.
   * @returns What ended, with the tool error to answer the call with,
   * whatever its tool, in place of anything it asked for; nothing when there
   * is none to tell.
   */
  called(connection: string, waits: boolean): LoopNews | undefined {
    const loop = this.#loops.get(connection);
    if (loop === undefined) return undefined;
    if (waits && this.#options.givingAgain !== undefined && loop.held?.told === 'taken') return;
    const { lapsed } = loop;
    loop.lapsed = false;
    this.#heard(loop);
    const { held, displaced } = loop;
    if (displaced !== undefined) {
      loop.displaced = undefined;
      return { ended: displaced.ended, answer: toolError(displaced.text) };
    }
    if (held === undefined || held.told === 'taken') return undefined;
    if (lapsed && !waits && this.#options.givingAgain !== undefined) {
      // Out of the loop since its limit: another may have its place, which a waiting call alone takes.
      this.#endHold(held);
      loop.held = undefined;
    } else this.#release(loop);
    const { id } = held.record;
    const text = held.told === 'cancelled' ? LOOP_ANSWER.cancelled(id) : LOOP_ANSWER.lost(id);
    return { ended: { assignment: id, state: held.told }, answer: toolError(text) };
  }

  /**
   * Names the assignment a call is made within.
   *
   * @param connection - The call's connection.
   * @returns The id of the assignment it holds, taken; none otherwise.
   */
  heldBy(connection: string): string | undefined {
    const held = this.#loops.get(connection)?.held;
    return held?.told === 'taken' ? held.record.id : undefined;
  }

  /**
   * Takes a waiting call: refused while its connection holds an assignment
   * or waits already; given the head of the line when there is one, each
   * one behind it then told its new place; else held open until an
   * assignment is handed. Across a network, one made while another is open
   * is held too, one at most, until the first's agent answers a ping, and it
   * is then refused, or does not, and it has the first's place; and one made
   * while an assignment is held is given that one again, after a while.
   *
   * @param call - See {@link WaitingCall}.
   * @returns The call's result; nothing when the call is held.
   */
  next(call: WaitingCall): ToolResult | undefined {
    const { connection } = call;
    const known = this.#loops.get(connection);
    const { givingAgain } = this.#options;
    if (known?.held !== undefined && givingAgain === undefined) {
      return toolError(LOOP_ANSWER.holdsOne(named(known.held)));
    }
    if (known?.waiting !== undefined) return this.#second(known, known.waiting, call);
    const loop = known ?? this.#begin(connection);
    this.#endGrace(loop);
    this.#moved.add(loop);
    this.#serve(connection, call.ref);
    if (loop.held !== undefined) {
      loop.waiting = this.#holdOpen(loop, call);
      this.#goOn(loop, loop.waiting);
      return undefined;
    }
    const head = loop.line.shift();
    if (head !== undefined) {
      const taken = this.#take(loop, head);
      this.#tellPlaces(loop);
      return handedOver(taken);
    }
    loop.waiting = this.#holdOpen(loop, call);
    return undefined;
  }

  /**
   * Takes a result: the assignment `done` when the call names the one its
   * connection holds, through that assignment's own tool, with a result
   * that fits and that JSON can write as its schema gives it.
   *
   * @param call - What the call named.
   * @param message - The assignment the tool called returns.
   * @param result - The `result` argument, checked with that assignment's output schema.
   * @returns The call's result: taken, or why not and what to do.
   */
  returned(call: EndingCall, message: string, result: Checked): ToolResult {
    const held = this.#endable(call);
    if ('answer' in held) return held.answer;
    if (held.record.message !== message) return toolError(LOOP_ANSWER.otherKindsTool(named(held)));
    if (!result.success) return misfitError(under('result', result.error.issues));
    const unwritable = jsonIssue(result.data);
    if (unwritable !== undefined) {
      return toolError(LOOP_ANSWER.unwritable(named(held), unwritable.message));
    }
    this.#release(held.loop);
    const { id } = this.#settle(held.record, 'done', { output: result.data });
    return textResult(LOOP_ANSWER.returned(id));
  }

  /**
   * Takes a failure: the assignment `failed` when the call names the one
   * its connection holds and gives a reason.
   *
   * @param call - What the call named.
   * @param reason - The `reason` argument, checked as a text that is not empty.
   * @returns The call's result: taken, or why not and what to do.
   */
  failed(call: EndingCall, reason: Checked): ToolResult {
    const held = this.#endable(call);
    if ('answer' in held) return held.answer;
    if (!reason.success) return misfitError(under('reason', reason.error.issues));
    this.#release(held.loop);
    const { id } = this.#settle(held.record, 'failed', { reason: reason.data as string });
    return textResult(LOOP_ANSWER.failed(id));
  }

  /**
   * A declared request opened: no silence is counted while it is open, of
   * its connection, nor of the one that holds the assignment it was made
   * within, by then another when the place was passed on.
   *
   * @param call - The request's call.
   */
  requestOpened(call: ChannelCall): void {
    this.#countRequest(call, 1);
  }

  /**
   * A declared request settled: a silence it held back is counted from here,
   * once no other does.
   *
   * @param call - The request's call.
   */
  requestSettled(call: ChannelCall): void {
    this.#countRequest(call, -1);
  }

  /**
   * Closes a connection. One that waits is let go first, in a step of its
   * own, and told absent: whoever is then told its requests settled finds
   * no agent said to wait. Then its held calls are released (its requests
   * settled), the assignment it holds lost, its line lost in order, and the
   * connection absent.
   *
   * @param connection - The connection.
   */
  closeConnection(connection: string): void {
    const waiting = this.#loops.get(connection);
    if (waiting?.waiting !== undefined) {
      this.step(() => {
        this.#endGrace(waiting);
        waiting.standby?.call.drop();
        waiting.standby = undefined;
        this.#letGo(waiting);
      });
    }
    this.step(() => {
      this.#served.delete(connection);
      this.#options.held.closeConnection(connection);
      const loop = this.#loops.get(connection);
      if (loop === undefined) return;
      loop.closed = true;
      // What its agent was not told yet is forgotten with it: it can call no more.
      const held = loop.held;
      loop.held = undefined;
      loop.displaced = undefined;
      loop.lapsed = false;
      this.#endHold(held);
      this.#endGrace(loop);
      this.#watchSilence(loop);
      this.#moved.add(loop);
      if (held?.told === 'taken') this.#settle(held.record, 'lost');
    });
  }

  /** Forgets one owner's settled assignments. */
  forget(owner: string): void {
    this.#settled.forget(owner);
  }

  /** Forgets the assignments settled before a time. */
  forgetBefore(time: Date): void {
    this.#settled.forgetBefore(time);
  }

  /** Stops the loop, as the runtime closes: the timers cleared, nothing settled, nobody told. */
  close(): void {
    for (const loop of this.#loops.values()) {
      clearTimeout(loop.grace);
      clearTimeout(loop.silence);
      this.#endHold(loop.held);
      loop.waiting = undefined;
      loop.standby = undefined;
    }
    this.#loops.clear();
    this.#open.clear();
    this.#moved.clear();
    this.#served.clear();
  }

  /** A waiting call is served: its mark, or that it has none, is what its connection is known by. */
  #serve(connection: string, ref: string | undefined): void {
    if (ref === undefined) this.#served.delete(connection);
    else this.#served.set(connection, ref);
  }

  /**
   * An older agent's hold ends as its place is given to another: the
   * requests made within it cancelled, then it is lost. The agent is told at
   * its next call, unless a call of its was answered with the text here.
   */
  #loseTo(older: Loop, text: string, answered: boolean): void {
    const id = older.held?.told === 'taken' ? older.held.record.id : undefined;
    const told = id !== undefined && this.#options.requests.endWithin(id, text);
    // Read after the sinks were told: one of them may have ended the hold itself.
    const { held } = older;
    older.held = undefined;
    older.lapsed = false;
    this.#endHold(held);
    this.#endGrace(older);
    if (!answered && !told) {
      const ended = held && {
        assignment: held.record.id,
        state: held.told === 'cancelled' ? held.told : ('lost' as const),
      };
      older.displaced = { text, ended };
    }
    if (held?.told === 'taken') this.#settle(held.record, 'lost');
  }

  /**
   * What an agent holds goes to its new connection, as it stands: open, or
   * ended and not told yet, the time before it is given again running on.
   */
  #passHeld(older: Loop, newer: Loop): void {
    const { held } = older;
    if (held === undefined) return;
    // A silence held back by a request that stays with the older's connection is counted from here.
    const wasAsking = this.#asksTheApp(older);
    older.held = undefined;
    held.record = deepFrozen({ ...held.record, connection: newer.connection });
    newer.held = held;
    newer.lapsed = older.lapsed;
    if (held.told === 'taken') this.#open.set(held.record.id, newer);
    newer.silentSince = wasAsking && !this.#asksTheApp(newer) ? this.#now() : older.silentSince;
    this.#watchSilence(newer);
  }

  /** The assignment a result or a failure may end, with its loop; or what that call is answered with instead. */
  #endable(
    call: EndingCall,
  ): (Holding & { readonly loop: Loop }) | { readonly answer: ToolResult } {
    const { connection, given, assignment } = call;
    const loop = this.#loops.get(connection);
    const held = loop?.held;
    const ended = typeof given === 'string' ? this.#endedBy(connection, given) : undefined;
    if (ended !== undefined) {
      const text = LOOP_ANSWER.alreadyEnded(given as string, ended, held && named(held));
      return { answer: textResult(text) };
    }
    if (loop === undefined || held === undefined) {
      // An id that reads is answered by name; anything else has nothing to name.
      const text =
        typeof given === 'string' ? LOOP_ANSWER.notYours(given, undefined) : LOOP_ANSWER.holdNone;
      return { answer: toolError(text) };
    }
    if (!assignment.success) {
      return { answer: misfitError(under('assignment', assignment.error.issues)) };
    }
    if (assignment.data !== held.record.id) {
      return {
        answer: toolError(LOOP_ANSWER.notYours(assignment.data as string, named(held))),
      };
    }
    return { ...held, loop };
  }

  /**
   * How a connection itself ended an assignment it names again: across a
   * network the answer to the first may have been lost, and "no longer
   * yours" would read as a refusal of the work.
   */
  #endedBy(connection: string, id: string): 'done' | 'failed' | undefined {
    const settled = this.#options.givingAgain && this.#settled.of(id);
    if (settled?.connection !== connection) return undefined;
    return settled.state === 'done' || settled.state === 'failed' ? settled.state : undefined;
  }

  /** Hands an assignment to a connection in the loop: to its waiting call, else into its line while it has room. */
  #hand(loop: Loop, message: string, input: unknown): AssignOutcome {
    const { lineLimit } = this.#options.limits;
    // The one being delivered to the call that waits is not behind any work.
    const delivers = loop.waiting !== undefined && loop.held === undefined;
    const room = lineLimit + (delivers ? 1 : 0);
    if (loop.line.length >= room) {
      return { refused: 'line-full', limit: lineLimit };
    }
    const handed = {
      id: randomUUID(),
      connection: loop.connection,
      message,
      input,
      state: 'queued',
      since: this.#now(),
    } as const;
    this.#open.set(handed.id, loop);
    if (loop.waiting === undefined || this.#options.givingAgain !== undefined) {
      const queued: ChannelAssignment = deepFrozen({ ...handed, place: loop.line.length + 1 });
      loop.line.push(queued);
      this.#options.told.assignmentQueued(queued);
      // Asked once `assign` resolved: whoever handed it learns that it is in line before what came of it.
      queueMicrotask(() => {
        const { waiting } = loop;
        if (waiting !== undefined && loop.line[0]?.id === queued.id) this.#goOn(loop, waiting);
      });
      return { assignment: queued };
    }
    return { assignment: this.#handOver(loop, loop.waiting, handed) };
  }

  /** Makes an assignment the one a connection holds, and writes it as its waiting call's result. */
  #handOver(loop: Loop, waiting: Waiting, handed: ChannelAssignment): ChannelAssignment {
    loop.waiting = undefined;
    const taken = this.#take(loop, handed);
    waiting.call.answer(handedOver(taken));
    this.#refuseStanding(loop);
    return taken;
  }

  /**
   * Goes on with what a waiting call is open for: the assignment its
   * connection holds, to be given again once its time is over; else the head
   * of the line, to be delivered; else nothing yet.
   *
   * @param standing - How the call stands, when that was asked already; else
   * it is asked now, if there is anything to write.
   */
  #goOn(loop: Loop, waiting: Waiting, standing?: Promise<Standing>): void {
    const { held, line } = loop;
    if (held === undefined) {
      if (line.length > 0) this.#deliver(loop, waiting, standing ?? waiting.call.ask());
    } else if (held.hold === undefined) this.#beginHold(held);
    else if (held.hold.over) {
      this.#giveAgain(loop, waiting, held, standing ?? waiting.call.ask());
    }
  }

  /**
   * Begins the time before an assignment is given again: short the first
   * time, for a result sent beside the call may be on its way; long each
   * later one, for each giving costs the agent a turn.
   */
  #beginHold(held: Holding): void {
    const { firstMs, laterMs } = this.#options.givingAgain ?? { firstMs: 0, laterMs: 0 };
    const hold = {
      over: false,
      timer: setTimeout(
        () => {
          hold.over = true;
          // Its connection by now: the place may have passed to the agent's new one.
          const loop = this.#open.get(held.record.id);
          if (loop?.held === held && loop.waiting !== undefined) this.#goOn(loop, loop.waiting);
        },
        held.given === 0 ? firstMs : laterMs,
      ),
    };
    held.hold = hold;
  }

  #endHold(held: Holding | undefined): void {
    if (held === undefined) return;
    clearTimeout(held.hold?.timer);
    held.hold = undefined;
  }

  /** Gives the assignment a connection holds to its waiting call again, once that call is known to be heard. */
  #giveAgain(loop: Loop, waiting: Waiting, held: Holding, standing: Promise<Standing>): void {
    void standing.then(({ is }) => {
      if (is !== 'there' || loop.waiting !== waiting || loop.held !== held) return;
      this.step(() => {
        if (waiting.call.gone) return this.#letGo(loop);
        this.#endHold(held);
        held.given += 1;
        this.#answer(loop, waiting, handedOver(held.record, LOOP_ANSWER.givenAgain));
      });
    });
  }

  /** Answers a loop's waiting call: the one that stood by for it is not needed. */
  #answer(loop: Loop, waiting: Waiting, result: ToolResult): void {
    loop.waiting = undefined;
    waiting.call.answer(result);
    this.#refuseStanding(loop);
  }

  /** Answers the waiting call of an agent whose assignment ended, when it has one open; tells whether it was heard. */
  #answerWaiting(loop: Loop, text: string): boolean {
    const { waiting } = loop;
    if (waiting === undefined) return false;
    const heard = !waiting.call.gone;
    this.#answer(loop, waiting, toolError(text));
    return heard;
  }

  /**
   * Gives a waiting call the head of the line once it is known how the call
   * stands: at once when its agent is there, at a later round when nobody
   * could tell. The head is one that came before the question was asked: a
   * token may have been given up since.
   */
  #deliver(loop: Loop, waiting: Waiting, standing: Promise<Standing>): void {
    const asked = new Set(loop.line.map(({ id }) => id));
    void standing.then(({ is }) => {
      if (is !== 'there') return;
      this.step(() => {
        if (loop.waiting !== waiting) return;
        const [head] = loop.line;
        if (head === undefined) return;
        if (!asked.has(head.id)) return this.#goOn(loop, waiting);
        if (waiting.call.gone) return this.#letGo(loop);
        loop.line.shift();
        this.#handOver(loop, waiting, head);
        this.#tellPlaces(loop);
      });
    });
  }

  /** Holds a waiting call open, whether it waits or stands by for the one that does. */
  #holdOpen(loop: Loop, call: WaitingCall): Waiting {
    const waiting: Waiting = {
      meta: call.meta,
      ref: call.ref,
      call: this.#options.held.hold({
        connection: call.connection,
        caller: call.caller,
        rpcId: call.rpcId,
        progressToken: call.progressToken,
        stream: call.stream,
        released: () => {
          if (loop.waiting === waiting) this.step(() => this.#letGo(loop));
          else if (loop.standby === waiting) loop.standby = undefined;
        },
        round: (standing) => {
          if (loop.waiting !== waiting) return;
          if (loop.standby !== undefined) this.#standBy(loop, waiting, loop.standby);
          this.#goOn(loop, waiting, standing);
        },
        missed: () => {
          if (loop.waiting !== waiting || loop.standby === undefined) return;
          waiting.call.answer(toolError(LOOP_ANSWER.replaced));
          this.step(() => this.#letGo(loop));
        },
      }),
    };
    return waiting;
  }

  /** A waiting call beside the one open: refused, or, across a network, standing by for it. */
  #second(loop: Loop, first: Waiting, call: WaitingCall): ToolResult | undefined {
    if (this.#options.givingAgain === undefined) return toolError(LOOP_ANSWER.alreadyWaiting);
    if (loop.standby !== undefined) return toolError(LOOP_ANSWER.alreadyWaitingAcross);
    const second = this.#holdOpen(loop, call);
    loop.standby = second;
    this.#standBy(loop, first, second);
    return undefined;
  }

  /** Refuses the call that stands by once the first's agent answered the ping out, or one sent now. */
  #standBy(loop: Loop, first: Waiting, second: Waiting): void {
    void first.call.ping().then(({ is }) => {
      if (is !== 'there' || loop.waiting !== first || loop.standby !== second) return;
      this.#refuseStanding(loop);
    });
  }

  /** The first call was heard, or answered: the one that stood by for it is not needed. */
  #refuseStanding(loop: Loop): void {
    const { standby } = loop;
    loop.standby = undefined;
    standby?.call.answer(toolError(LOOP_ANSWER.alreadyWaitingAcross));
  }

  #begin(connection: string): Loop {
    const now = this.#now();
    const loop: Loop = {
      connection,
      closed: false,
      line: [],
      silentSince: now,
      lapsed: false,
      state: 'absent',
      since: now,
      shown: { connection, state: 'absent', since: now },
    };
    this.#loops.set(connection, loop);
    return loop;
  }

  /**
   * Tells each assignment of a line whose place changed: after what moved
   * them was told. A line about to be emptied whole (its connection absent)
   * is told no place.
   */
  #tellPlaces(loop: Loop): void {
    if (this.#stateOf(loop) !== 'absent') this.#tellLine(loop);
  }

  /** Tells each assignment of a line not told yet where it now stands, in line order, as a new record. */
  #tellLine({ connection, line }: Loop): void {
    for (let at = 0; at < line.length; ) {
      const queued = line[at] as ChannelAssignment;
      if (queued.place === at + 1 && queued.connection === connection) {
        at += 1;
        continue;
      }
      const moved: ChannelAssignment = deepFrozen({ ...queued, connection, place: at + 1 });
      line[at] = moved;
      const { length } = line;
      this.#options.told.assignmentQueued(moved);
      // A sink told of a place may cancel another: the line is then read anew.
      if (line.length !== length) at = 0;
    }
  }

  /** Makes an assignment its connection's own: `taken`, told, its silence counted from here. */
  #take(loop: Loop, queued: ChannelAssignment): ChannelAssignment {
    const taken: ChannelAssignment = deepFrozen({
      ...unplaced(queued),
      state: 'taken',
      takenAt: this.#now(),
    });
    loop.held = { record: taken, told: 'taken', given: 0 };
    this.#options.told.assignmentTaken(taken);
    this.#heard(loop);
    return taken;
  }

  /** Settles an assignment: out of the open ones and remembered before anyone is told. */
  #settle(
    record: ChannelAssignment,
    state: SettledState,
    outcome: { readonly output?: unknown; readonly reason?: string } = {},
  ): ChannelAssignment {
    this.#open.delete(record.id);
    const { id, connection } = record;
    const at = this.#options.clock();
    this.#settled.remember(id, { state, connection }, { connection, at });
    const settled: ChannelAssignment = deepFrozen({
      ...unplaced(record),
      state,
      settledAt: at.toISOString(),
      ...outcome,
    });
    this.#options.told.assignmentSettled(settled);
    return settled;
  }

  /**
   * A call of the agent's ended what its connection held: it holds nothing,
   * and the grace begins; or, when a waiting call of its is open, that call
   * now waits for work as any other.
   */
  #release(loop: Loop): void {
    this.#endHold(loop.held);
    loop.held = undefined;
    this.#watchSilence(loop);
    this.#endGrace(loop);
    if (loop.waiting !== undefined) {
      this.#moved.add(loop);
      this.#goOn(loop, loop.waiting);
      return;
    }
    const grace = setTimeout(() => {
      // Only the grace it was set as, and only while nothing took its place.
      if (loop.grace !== grace || loop.held !== undefined || loop.waiting !== undefined) return;
      this.step(() => {
        loop.grace = undefined;
        this.#moved.add(loop);
      });
    }, this.#options.limits.graceMs);
    loop.grace = grace;
    this.#moved.add(loop);
  }

  #endGrace(loop: Loop): void {
    clearTimeout(loop.grace);
    loop.grace = undefined;
  }

  /**
   * The agent let go of its waiting call, or its stream is gone: it waits no
   * more, unless by the call that stood by, which has the place at once.
   */
  #letGo(loop: Loop): void {
    loop.waiting?.call.drop();
    const { standby } = loop;
    loop.waiting = standby;
    loop.standby = undefined;
    this.#moved.add(loop);
    if (standby === undefined) {
      // A time that ended with nothing given does not count.
      this.#endHold(loop.held);
      return;
    }
    this.#serve(loop.connection, standby.ref);
    this.#goOn(loop, standby);
  }

  /** The connection was heard from: its silence is counted from now. */
  #heard(loop: Loop): void {
    loop.silentSince = this.#now();
    this.#watchSilence(loop);
    this.#moved.add(loop);
  }

  #countRequest({ connection, assignment }: ChannelCall, change: 1 | -1): void {
    count(this.#openRequests, connection, change);
    if (assignment !== undefined) count(this.#openWithin, assignment, change);
    const its = this.#loops.get(connection);
    const holder = assignment === undefined ? undefined : this.#open.get(assignment);
    this.step(() => {
      for (const loop of new Set([its, holder])) {
        if (loop === undefined) continue;
        if (this.#asksTheApp(loop)) this.#watchSilence(loop);
        else this.#heard(loop);
        this.#moved.add(loop);
      }
    });
  }

  /** Whether a request the app has not answered holds a connection's silence back. */
  #asksTheApp({ connection, held }: Loop): boolean {
    return (
      this.#openRequests.has(connection) ||
      (held !== undefined && this.#openWithin.has(held.record.id))
    );
  }

  /**
   * Sets the silence limit, from when the connection was last heard, or
   * clears it: it runs only while the connection holds an assignment it was
   * heard from since, and has no request open.
   */
  #watchSilence(loop: Loop): void {
    clearTimeout(loop.silence);
    loop.silence = undefined;
    if (loop.held === undefined || loop.lapsed || this.#asksTheApp(loop)) return;
    const since = loop.silentSince;
    const ran = this.#options.clock().getTime() - Date.parse(since);
    const silence = setTimeout(() => {
      // Only the silence it was set for.
      if (loop.silence !== silence || loop.silentSince !== since) return;
      this.step(() => this.#lapse(loop));
    }, this.#options.limits.silenceLimitMs - ran);
    loop.silence = silence;
  }

  /** The silence limit passed: what is still taken is lost, and the connection absent until it calls. */
  #lapse(loop: Loop): void {
    loop.silence = undefined;
    const held = loop.held;
    if (held === undefined) return;
    loop.lapsed = true;
    this.#moved.add(loop);
    if (held.told !== 'taken') return;
    held.told = 'lost';
    this.#endHold(held);
    this.#settle(held.record, 'lost');
    // A call waiting for it to be given again is the one that tells the agent.
    if (loop.held !== held) return;
    if (this.#answerWaiting(loop, LOOP_ANSWER.lost(held.record.id))) loop.held = undefined;
  }

  /**
   * The end of a step: each connection that became absent has its line
   * settled lost, in order, before its presence is told; a loop with
   * nothing left to tell its agent is dropped.
   */
  #tellWhatMoved(): void {
    while (this.#moved.size > 0) {
      const [loop] = this.#moved;
      this.#moved.delete(loop as Loop);
      if (loop !== undefined && this.#loops.get(loop.connection) === loop) this.#tell(loop);
    }
  }

  #tell(loop: Loop): void {
    const state = this.#stateOf(loop);
    if (state === 'absent') {
      // One at a time: each stays in the line until it is settled, so that a sink
      // told of one lost may cancel one behind it.
      for (let queued = loop.line.shift(); queued !== undefined; queued = loop.line.shift()) {
        this.#settle(queued, 'lost');
      }
      if (loop.held === undefined && loop.displaced === undefined) {
        this.#loops.delete(loop.connection);
      }
    }
    this.#tellPresence(loop);
  }

  /** Tells a connection's presence, when it is not the one last told. */
  #tellPresence(loop: Loop): void {
    const state = this.#stateOf(loop);
    if (state !== loop.state) {
      loop.state = state;
      loop.since = this.#now();
    }
    const presence = this.#presenceOf(loop);
    if (isDeepStrictEqual(presence, loop.shown)) return;
    loop.shown = presence;
    this.#options.told.presenceChanged(presence);
  }

  #stateOf(loop: Loop): ChannelPresence['state'] {
    // Across a network a waiting call may be open beside an assignment held.
    if (loop.held !== undefined) return loop.lapsed ? 'absent' : 'working';
    if (loop.waiting !== undefined) return 'waiting';
    return loop.grace === undefined ? 'absent' : 'working';
  }

  #presenceOf(loop: Loop): ChannelPresence {
    const { connection, state, since } = loop;
    const silent = state === 'working' && !this.#asksTheApp(loop);
    return deepFrozen({
      connection,
      state,
      since,
      ...(silent ? { silentSince: loop.silentSince } : {}),
      ...(state === 'waiting' && loop.waiting !== undefined ? { meta: loop.waiting.meta } : {}),
    });
  }

  #now(): string {
    return this.#options.clock().toISOString();
  }
}

/** Counts one more of something, or one less; nothing is kept of what there is none of. */
function count(counts: Map<string, number>, of: string, change: 1 | -1): void {
  const now = (counts.get(of) ?? 0) + change;
  if (now > 0) counts.set(of, now);
  else counts.delete(of);
}

/** An assignment without its place in line: only a queued one says where it stands. */
function unplaced(assignment: ChannelAssignment): Omit<ChannelAssignment, 'place'> {
  const { place: _place, ...rest } = assignment;
  return rest;
}

/** The assignment held, as a text names it. */
function named(held: Holding): { id: string; kind: string } {
  return { id: held.record.id, kind: held.record.message };
}

/** An assignment as its agent is sent it: one text, JSON, a note in it when it is given again. */
function handedOver({ id, message, input }: ChannelAssignment, note?: string): ToolResult {
  return textResult(JSON.stringify({ id, kind: message, input, note }));
}

/** Why JSON cannot write a value, as an issue of the whole value; nothing when it can. */
function jsonIssue(value: unknown): Issue | undefined {
  try {
    JSON.stringify(value);
    return undefined;
  } catch (error) {
    return { path: [], message: error instanceof Error ? error.message : String(error) };
  }
}

/** A checked argument's issues, each path from the call's arguments. */
function under(
  argument: string,
  issues: readonly { readonly path: readonly PropertyKey[]; readonly message: string }[],
): Issue[] {
  return issuesOf(issues).map(({ path, message }) => ({ path: [argument, ...path], message }));
}
