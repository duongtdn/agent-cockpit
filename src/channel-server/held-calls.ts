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
  readonly rpcId: JsonRpcId;
  readonly stream: EventStream;
  readonly timer: ReturnType<typeof setInterval> | undefined;
  readonly released: () => void;
}

/** A cancellation that matched nothing yet, waiting on the requests in flight when it came. */
interface KeptCancellation {
  readonly connection: string;
  readonly rpcId: JsonRpcId;
  readonly waitingOn: Set<Arrival>;
}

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

/** An HTTP request in flight, with what was in flight when it was accepted: a cancellation it carries waits on no other. */
export interface AcceptedArrival extends Arrival {
  readonly before: ReadonlySet<Arrival>;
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
  readonly #inFlight = new Set<Arrival>();
  readonly #arriving = new Set<Arriving>();
  readonly #kept = new Set<KeptCancellation>();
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
   * Counts an HTTP request in flight from now on, remembering what was in
   * flight before it, which a cancellation it carries may wait on.
   *
   * @returns The request in flight.
   */
  accept(): AcceptedArrival {
    const before = new Set(this.#inFlight);
    let settled = false;
    const arrival = {
      before,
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
   * flight when it came, and lapses when none is left: it never touches a
   * call accepted after it.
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
    const waitingOn = new Set([...carrier.before].filter((other) => this.#inFlight.has(other)));
    if (waitingOn.size > 0) this.#kept.add({ connection, rpcId, waitingOn });
  }

  /**
   * Holds a call open: until answered, dropped, released by the agent or
   * ended by {@link close}; its progress sent meanwhile.
   *
   * @param call - See {@link HoldingCall}.
   * @returns The held call.
   */
  hold(call: HoldingCall): HeldCall {
    const { connection, rpcId, progressToken, stream, released } = call;
    let progress = 0;
    const timer =
      progressToken === undefined
        ? undefined
        : setInterval(() => {
            if (this.#held.has(held)) stream.send(rpcProgress(progressToken, ++progress));
          }, this.#progressIntervalMs);
    const held: Held = { connection, rpcId, stream, timer, released };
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
    for (const kept of [...this.#kept]) if (kept.connection === connection) this.#kept.delete(kept);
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
  #known(arrival: Arrival, arriving: Arriving | undefined): void {
    this.#inFlight.delete(arrival);
    this.#authenticated.delete(arrival);
    for (const kept of [...this.#kept]) {
      if (!kept.waitingOn.delete(arrival)) continue;
      if (
        arriving !== undefined &&
        arriving.connection === kept.connection &&
        arriving.rpcId === kept.rpcId
      ) {
        arriving.cancelled = true;
        this.#kept.delete(kept);
      } else if (kept.waitingOn.size === 0) {
        this.#kept.delete(kept);
      }
    }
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
