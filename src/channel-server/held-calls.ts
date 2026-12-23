import { AskedCall, type AskedCallOptions, type AskingTimes, type Standing } from './asked-call.js';
import type { ServedCaller } from './caller.js';
import type { EventStream } from './event-stream.js';
import { type JsonRpcId, rpcProgress, rpcResult } from './json-rpc.js';
import type { ToolResult } from './tool-results.js';

/**
 * Why something asked of the runtime was refused: it was closed first. It
 * carries no code, since no request of an app's can mend it.
 */
export class ChannelClosedError extends Error {
  override readonly name = 'ChannelClosedError';

  /** @param attempt - What was being done, as the words that end "The channel was closed before …". */
  constructor(attempt: string) {
    super(`The channel was closed before ${attempt}.`);
  }
}

/** What holding a call open needs. */
export interface HoldingCall {
  /** The connection the call came on. */
  readonly connection: string;
  /** Who made it, where the runtime is told more of a caller than its connection. */
  readonly caller?: ServedCaller | undefined;
  /** The call's JSON-RPC id: a cancellation names it, the result carries it. */
  readonly rpcId: JsonRpcId;
  /** The call's own progress token; no progress without one. */
  readonly progressToken?: JsonRpcId | undefined;
  /** The call's event stream, begun. */
  readonly stream: EventStream;
  /**
   * The agent let go of the call: it cancelled it, its stream closed, or
   * its connection was closed; or, across a network, it is there no more.
   * Called once at most, never after `answer` or
   * `drop`, never by `close()`.
   */
  readonly released: () => void;
  /**
   * Across a network, the call was asked about in a round of its own, with
   * nothing written for it: how it stands, once known.
   */
  readonly round?: ((standing: Promise<Standing>) => void) | undefined;
  /**
   * Across a network, its agent did not answer: called before the call is
   * released for it, unless this answers it.
   */
  readonly missed?: (() => void) | undefined;
}

/** What holding calls open across a network needs. */
export interface RemoteHolding extends AskingTimes {
  readonly clock: () => Date;
  /** Closes the connection of a call whose token is no longer its user's. */
  readonly closeConnection: (connection: string) => void;
  /** Told what the app's own function threw, asked about a token. */
  readonly reportFailure: AskedCallOptions['reportFailure'];
}

/** A call held open, as its owner uses it. */
export interface HeldCall {
  /** Whether its stream can no longer carry an event, or nobody can be taken to hear it. */
  readonly gone: boolean;
  /**
   * Asks whether something may be written to it: whether the app still knows
   * its token, and its agent is there. Nothing to ask of one that is not
   * across a network: it is `there`.
   */
  ask(): Promise<Standing>;
  /** Asks its agent alone, by the ping out already or by one sent now. */
  ping(): Promise<Standing>;
  /**
   * Writes its result, stops its progress and ends its stream. Once: it
   * does nothing for a call answered, dropped or released before.
   *
   * @param result - The `tools/call` result.
   */
  answer(result: ToolResult): void;
  /** Lets go of it with no result: its progress stopped, its stream ended, `released` not called. */
  drop(): void;
}

interface Held {
  readonly connection: string;
  readonly caller: ServedCaller | undefined;
  readonly rpcId: JsonRpcId;
  readonly stream: EventStream;
  readonly timer: ReturnType<typeof setInterval> | undefined;
  readonly released: () => void;
  readonly missed: (() => void) | undefined;
  /** Its caller, told that it is held no more. */
  readonly ended: (() => void) | undefined;
  /** Across a network: how it is asked about. */
  asked?: AskedCall;
  /** When its stream was last written to. */
  writtenAt: number;
}

/** How long a stream across a network may stay unwritten before its agent is taken to have given the call up. */
const STILL_MS = 120_000;

const THERE = Promise.resolve<Standing>({ is: 'there' });

/** A cancellation that matched nothing yet, waiting on the requests in flight when it came. */
interface KeptCancellation {
  readonly rpcId: JsonRpcId;
  /** The number of the request that carried it: it waits on those accepted before. */
  readonly carriedBy: number;
}

/** How many cancellations that match nothing yet are kept for a connection: the oldest goes first. */
const CANCELLATIONS_KEPT = 32;

/**
 * An HTTP request the endpoint accepted, in flight until its JSON-RPC id and
 * connection are known or it is answered otherwise.
 */
export interface Arrival {
  /** Its token was found to be a connection's: closing that connection drops the call it carries. */
  authenticated(connection: string): void;
  /** It turned out to be no call of a tool of the server, or was answered otherwise. */
  answered(): void;
  /** It turned out to be a call of a tool of the server: arriving until its check ends. */
  call(connection: string, rpcId: JsonRpcId, stream: EventStream): ArrivingCall;
}

/** An HTTP request in flight, numbered as it was accepted: a cancellation it carries waits on none accepted after. */
export interface AcceptedArrival extends Arrival {
  readonly number: number;
}

/** A call of a tool of the server whose input is being checked. */
export interface ArrivingCall {
  /** Whether a cancellation of it came, or the runtime closed, while it was checked: it is then dropped. */
  readonly dropped: boolean;
  /** Its check ended: from here its stream is its own step's to end, whatever closes its connection in it. */
  checked(): void;
  /** Its step ended: held, answered or dropped. */
  leave(): void;
}

interface Arriving {
  readonly connection: string;
  readonly rpcId: JsonRpcId;
  readonly stream: EventStream;
  checking: boolean;
  cancelled: boolean;
}

/**
 * The calls the runtime holds open, whatever they are for: those in flight,
 * arriving and held; the cancellations kept against what was in flight when
 * they came; progress; a connection closed; the runtime closed. It knows no
 * HTTP (each held call has the event stream the endpoint gives it) and
 * nothing of what a call waits for: its owner is told when the agent let go
 * of it.
 *
 * A call leaves the held ones before anything is written or told: no write
 * and no telling once it was answered, dropped or released.
 */
export class HeldCalls {
  readonly #progressIntervalMs: number;
  readonly #remote: RemoteHolding | undefined;
  /** The connections an agent answered a ping of, each kept until it is closed. */
  readonly #answering = new Set<string>();
  readonly #held = new Set<Held>();
  /** In the order they were accepted. */
  readonly #inFlight = new Set<AcceptedArrival>();
  /** How many requests were accepted. */
  #accepted = 0;
  readonly #arriving = new Set<Arriving>();
  /** By connection, oldest first. */
  readonly #kept = new Map<string, KeptCancellation[]>();
  /** The connection of each request in flight whose token was read, and whether it was closed since. */
  readonly #authenticated = new Map<Arrival, { readonly connection: string; closed: boolean }>();
  #closed = false;

  /**
   * @param options - `progressIntervalMs`, the interval of a held call's
   * progress notifications; `remote`, for agents across a network: without
   * it a call lives as long as its stream.
   */
  constructor(options: {
    readonly progressIntervalMs: number;
    readonly remote?: RemoteHolding | undefined;
  }) {
    this.#progressIntervalMs = options.progressIntervalMs;
    this.#remote = options.remote;
  }

  /** Whether {@link close} was called. */
  get closed(): boolean {
    return this.#closed;
  }

  /** Whether the agents are across a network: a call held is then asked about before anything is written for it. */
  get remote(): boolean {
    return this.#remote !== undefined;
  }

  /**
   * Counts an HTTP request in flight from now on, numbered: a cancellation
   * it carries may wait on those in flight accepted before it.
   *
   * @returns The request in flight.
   */
  accept(): AcceptedArrival {
    this.#accepted += 1;
    let settled = false;
    const arrival: AcceptedArrival = {
      number: this.#accepted,
      authenticated: (connection: string) => {
        this.#authenticated.set(arrival, { connection, closed: false });
      },
      answered: () => {
        if (settled) return;
        settled = true;
        this.#known(arrival, undefined);
      },
      call: (connection: string, rpcId: JsonRpcId, stream: EventStream): ArrivingCall => {
        const closed = this.#authenticated.get(arrival)?.closed === true;
        const arriving: Arriving = {
          connection,
          rpcId,
          stream,
          checking: true,
          cancelled: closed,
        };
        this.#arriving.add(arriving);
        settled = true;
        this.#known(arrival, arriving);
        return {
          get dropped() {
            return arriving.cancelled;
          },
          checked: () => {
            arriving.checking = false;
          },
          leave: () => {
            this.#arriving.delete(arriving);
          },
        };
      },
    };
    this.#inFlight.add(arrival);
    return arrival;
  }

  /**
   * Acts on a `notifications/cancelled`: releases every held call of the
   * connection whose JSON-RPC id is `rpcId`, and drops every such call
   * arriving. Matching none, it waits, once, on the requests that were in
   * flight when it came, and lapses when none is left, or when 32 later ones
   * of its connection wait: it never touches a call accepted after it.
   *
   * @param connection - The connection it came on.
   * @param rpcId - The id it names.
   * @param carrier - The HTTP request that carried it.
   */
  cancel(connection: string, rpcId: JsonRpcId, carrier: AcceptedArrival): void {
    carrier.answered();
    let matched = false;
    for (const held of [...this.#held]) {
      if (held.connection === connection && held.rpcId === rpcId) {
        this.#release(held);
        matched = true;
      }
    }
    for (const arriving of this.#arriving) {
      if (arriving.connection === connection && arriving.rpcId === rpcId) {
        arriving.cancelled = true;
        matched = true;
      }
    }
    if (matched) return;
    if (!this.#arrivesBefore(carrier.number)) return;
    const kept = this.#kept.get(connection) ?? [];
    kept.push({ rpcId, carriedBy: carrier.number });
    if (kept.length > CANCELLATIONS_KEPT) kept.shift();
    this.#kept.set(connection, kept);
  }

  /**
   * Acts on a `notifications/cancelled` whose sender could not be judged:
   * releases the held call it names, when it is one of those the sender may
   * end. It waits on nothing.
   *
   * @param callers - The callers whose calls it may end.
   * @param rpcId - The id it names.
   */
  cancelOf(callers: readonly ServedCaller[], rpcId: JsonRpcId): void {
    for (const held of [...this.#held]) {
      if (held.caller === undefined || held.rpcId !== rpcId) continue;
      if (callers.includes(held.caller)) this.#release(held);
    }
  }

  /**
   * Holds a call open: until answered, dropped, released by the agent or
   * ended by {@link close}; its progress sent meanwhile.
   *
   * @param call - See {@link HoldingCall}.
   * @returns The held call.
   */
  hold(call: HoldingCall): HeldCall {
    const { connection, caller, rpcId, progressToken, stream, released, missed } = call;
    let progress = 0;
    const timer =
      progressToken === undefined
        ? undefined
        : setInterval(() => {
            if (this.#held.has(held)) this.#write(held, rpcProgress(progressToken, ++progress));
          }, this.#progressIntervalMs);
    const held: Held = {
      connection,
      caller,
      rpcId,
      stream,
      timer,
      released,
      missed,
      ended: caller?.held?.(),
      writtenAt: this.#now(),
    };
    this.#held.add(held);
    stream.onClose(() => this.#release(held));
    if (this.#remote !== undefined) {
      held.asked = this.#asking(held, this.#remote, call.round);
      void held.asked.ping();
    }
    const still = () => this.#isStill(held);
    return {
      get gone() {
        return stream.gone || still();
      },
      ask: () => held.asked?.ask() ?? THERE,
      ping: () => held.asked?.ping() ?? THERE,
      answer: (result) => {
        if (!this.#takenOut(held)) return;
        stream.send(rpcResult(rpcId, result));
        stream.end();
      },
      drop: () => {
        const cut = still();
        if (!this.#takenOut(held)) return;
        if (cut) stream.end('cut');
        else stream.end();
      },
    };
  }

  /**
   * A connection answered a message of the runtime's: the ping out on one of
   * its held calls, or nothing. One that comes late revives nothing.
   *
   * @param connection - The connection.
   * @param id - The id answered.
   * @param carrier - The request that brought it.
   */
  answered(connection: string, id: JsonRpcId, carrier: AcceptedArrival): void {
    for (const { connection: asked, asked: call } of this.#held) {
      if (asked === connection && call?.answered(id, carrier.number) === true) {
        this.#answering.add(connection);
        return;
      }
    }
  }

  /**
   * Closes a connection: releases each of its held calls, ends the stream of
   * each of its calls arriving, marks each request in flight whose token was
   * found to be its, to be dropped once read, and forgets the cancellations it kept
   * waiting.
   *
   * @param connection - The connection.
   */
  closeConnection(connection: string): void {
    for (const held of [...this.#held]) {
      if (held.connection === connection) this.#release(held);
    }
    for (const arriving of this.#arriving) {
      if (arriving.connection === connection) this.#drop(arriving);
    }
    for (const read of this.#authenticated.values()) {
      if (read.connection === connection) read.closed = true;
    }
    this.#kept.delete(connection);
    this.#answering.delete(connection);
  }

  /**
   * Closes the registry: each held call's progress stops and its stream
   * ends with no event, as does that of a call still arriving; nobody is told.
   */
  close(): void {
    this.#closed = true;
    for (const held of this.#held) {
      clearInterval(held.timer);
      held.stream.end();
      held.asked?.end();
      held.ended?.();
    }
    this.#held.clear();
    this.#answering.clear();
    for (const arriving of this.#arriving) this.#drop(arriving);
    this.#kept.clear();
  }

  /** A call arriving will not be served: its stream ends now, however long its check takes yet. */
  #drop(arriving: Arriving): void {
    arriving.cancelled = true;
    if (arriving.checking) arriving.stream.end();
  }

  /** An HTTP request in flight has its id known: as a call arriving, or as nothing to wait on. */
  #known(arrival: AcceptedArrival, arriving: Arriving | undefined): void {
    this.#inFlight.delete(arrival);
    this.#authenticated.delete(arrival);
    for (const [connection, kept] of this.#kept) {
      const left = kept.filter(({ rpcId, carriedBy }) => {
        if (
          arriving?.connection === connection &&
          arriving.rpcId === rpcId &&
          arrival.number < carriedBy
        ) {
          arriving.cancelled = true;
          return false;
        }
        return this.#arrivesBefore(carriedBy);
      });
      if (left.length === 0) this.#kept.delete(connection);
      else this.#kept.set(connection, left);
    }
  }

  /** Whether a request accepted before another, by its number, is still in flight. */
  #arrivesBefore(number: number): boolean {
    const [oldest] = this.#inFlight;
    return oldest !== undefined && oldest.number < number;
  }

  /** How a held call is asked about across a network. */
  #asking(held: Held, remote: RemoteHolding, round: HoldingCall['round']): AskedCall {
    return new AskedCall({
      ...remote,
      caller: held.caller,
      accepted: () => this.#accepted,
      write: (message) => this.#write(held, message),
      everAnswered: () => this.#answering.has(held.connection),
      missed: () => {
        held.missed?.();
        this.#cut(held);
      },
      refused: () => remote.closeConnection(held.connection),
      round: (standing) => round?.(standing),
    });
  }

  /** Writes a message on a held call's stream; `false`, and the call over, when it stayed unwritten too long. */
  #write(held: Held, message: object): boolean {
    if (this.#isStill(held)) {
      this.#cut(held);
      return false;
    }
    held.stream.send(message);
    held.writtenAt = this.#now();
    return true;
  }

  /**
   * Whether nothing was written to a held call for so long that its agent
   * gave it up, telling nobody: the process, or its machine, stood still.
   */
  #isStill(held: Held): boolean {
    return this.#remote !== undefined && this.#now() - held.writtenAt >= STILL_MS;
  }

  /** The time by the clock; none is read where no agent is across a network. */
  #now(): number {
    return this.#remote?.clock().getTime() ?? 0;
  }

  /** Nobody hears a held call any more: its connection destroyed, its owner told. */
  #cut(held: Held): void {
    if (!this.#takenOut(held)) return;
    held.stream.end('cut');
    held.released();
  }

  /** The agent let go of a held call: its stream ended, its owner told. Nothing for one no longer held. */
  #release(held: Held): void {
    if (!this.#takenOut(held)) return;
    held.stream.end();
    held.released();
  }

  /** Takes a call out of the held ones, its progress stopped; `false` when it was not among them. */
  #takenOut(held: Held): boolean {
    if (!this.#held.delete(held)) return false;
    clearInterval(held.timer);
    held.asked?.end();
    held.ended?.();
    return true;
  }
}
