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
   * its connection was closed. Called once at most, never after `answer` or
   * `drop`, never by `close()`.
   */
  readonly released: () => void;
}

/** A call held open, as its owner uses it. */
export interface HeldCall {
  /** Whether its stream can no longer carry an event. */
  readonly gone: boolean;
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
}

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
  call(connection: string, rpcId: JsonRpcId): ArrivingCall;
}

/** An HTTP request in flight, numbered as it was accepted: a cancellation it carries waits on none accepted after. */
export interface AcceptedArrival extends Arrival {
  readonly number: number;
}

/** A call of a tool of the server whose input is being checked. */
export interface ArrivingCall {
  /** Whether a cancellation of it came, or the runtime closed, while it was checked: it is then dropped. */
  readonly dropped: boolean;
  /** Its check ended: held, answered or dropped. */
  leave(): void;
}

interface Arriving {
  readonly connection: string;
  readonly rpcId: JsonRpcId;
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

  /** @param options - `progressIntervalMs`, the interval of a held call's progress notifications. */
  constructor(options: { readonly progressIntervalMs: number }) {
    this.#progressIntervalMs = options.progressIntervalMs;
  }

  /** Whether {@link close} was called. */
  get closed(): boolean {
    return this.#closed;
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
      call: (connection: string, rpcId: JsonRpcId): ArrivingCall => {
        const closed = this.#authenticated.get(arrival)?.closed === true;
        const arriving: Arriving = { connection, rpcId, cancelled: closed };
        this.#arriving.add(arriving);
        settled = true;
        this.#known(arrival, arriving);
        return {
          get dropped() {
            return arriving.cancelled;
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
    const { connection, caller, rpcId, progressToken, stream, released } = call;
    let progress = 0;
    const timer =
      progressToken === undefined
        ? undefined
        : setInterval(() => {
            if (this.#held.has(held)) stream.send(rpcProgress(progressToken, ++progress));
          }, this.#progressIntervalMs);
    const held: Held = { connection, caller, rpcId, stream, timer, released };
    this.#held.add(held);
    stream.onClose(() => this.#release(held));
    return {
      get gone() {
        return stream.gone;
      },
      answer: (result) => {
        if (!this.#takenOut(held)) return;
        stream.send(rpcResult(rpcId, result));
        stream.end();
      },
      drop: () => {
        if (this.#takenOut(held)) stream.end();
      },
    };
  }

  /**
   * Closes a connection: releases each of its held calls, marks each of its
   * calls arriving, and each request in flight whose token was found to be
   * its, to be dropped at its check, and forgets the cancellations it kept
   * waiting.
   *
   * @param connection - The connection.
   */
  closeConnection(connection: string): void {
    for (const held of [...this.#held]) {
      if (held.connection === connection) this.#release(held);
    }
    for (const arriving of this.#arriving) {
      if (arriving.connection === connection) arriving.cancelled = true;
    }
    for (const read of this.#authenticated.values()) {
      if (read.connection === connection) read.closed = true;
    }
    this.#kept.delete(connection);
  }

  /**
   * Closes the registry: each held call's progress stops and its stream
   * ends with no event; nobody is told; a call still arriving is dropped
   * when its check ends.
   */
  close(): void {
    this.#closed = true;
    for (const held of this.#held) {
      clearInterval(held.timer);
      held.stream.end();
    }
    this.#held.clear();
    for (const arriving of this.#arriving) arriving.cancelled = true;
    this.#kept.clear();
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
    return true;
  }
}
