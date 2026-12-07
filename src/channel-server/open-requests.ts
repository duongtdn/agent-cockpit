import { CockpitError, issuesOf } from '../shared/cockpit-error.js';
import { deepFrozen } from '../shared/deep-frozen.js';
import type { EventStream } from './event-stream.js';
import { type JsonRpcId, rpcProgress, rpcResult } from './json-rpc.js';
import type { ChannelCall, ChannelSettlement, ChannelSinks } from './records.js';

/** A schema a value is checked with: the app's zod schema, whichever copy of zod made it. */
export interface Schema {
  safeParseAsync(value: unknown): Promise<
    | { readonly success: true; readonly data: unknown }
    | {
        readonly success: false;
        readonly error: {
          readonly issues: readonly {
            readonly path: readonly PropertyKey[];
            readonly message: string;
          }[];
        };
      }
  >;
}

/**
 * Why an answer was refused: the runtime was closed first. It carries no
 * code, since no request of an app's can mend it.
 */
export class ChannelClosedError extends Error {
  override readonly name = 'ChannelClosedError';

  /** @param id - The id of the request answered. */
  constructor(id: string) {
    super(`The channel was closed before the answer to the request ${id}.`);
  }
}

/** How many settled requests are remembered, to refuse a late answer `already-settled` rather than `unknown-id`. */
const SETTLED_KEPT = 1_000;

/** What opening a request needs. */
export interface OpeningRequest {
  /** The call, frozen. */
  readonly call: ChannelCall;
  /** The call's JSON-RPC id: a cancellation names it, the result carries it. */
  readonly rpcId: JsonRpcId;
  /** The request's output schema, which an answer must fit. */
  readonly output: Schema;
  /** The call's own progress token; no progress without one. */
  readonly progressToken?: JsonRpcId | undefined;
  /** The call's event stream, begun. */
  readonly stream: EventStream;
}

/** What the registry needs. */
export interface OpenRequestsOptions {
  readonly clock: () => Date;
  /** The interval of a request's progress notifications. */
  readonly progressIntervalMs: number;
  /** Told of each request opened and settled; what they throw is theirs to catch. */
  readonly told: Pick<ChannelSinks, 'requestOpened' | 'requestSettled'>;
}

interface Open {
  readonly call: ChannelCall;
  readonly rpcId: JsonRpcId;
  readonly output: Schema;
  readonly stream: EventStream;
  readonly timer: ReturnType<typeof setInterval> | undefined;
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
  /** It turned out to be no call of a declared message, or was answered otherwise. */
  answered(): void;
  /** It turned out to be a call of a declared message: arriving until its check ends. */
  call(connection: string, rpcId: JsonRpcId): ArrivingCall;
}

/** An HTTP request in flight, with what was in flight when it was accepted: a cancellation it carries waits on no other. */
export interface AcceptedArrival extends Arrival {
  readonly before: ReadonlySet<Arrival>;
}

/** A call of a declared message whose input is being checked. */
export interface ArrivingCall {
  /** Whether a cancellation of it came, or the registry closed, while it was checked: it is then dropped. */
  readonly dropped: boolean;
  /** Its check ended: opened, delivered, refused or dropped. */
  leave(): void;
}

interface Arriving {
  readonly connection: string;
  readonly rpcId: JsonRpcId;
  cancelled: boolean;
}

/**
 * The channel's requests: those in flight, arriving, open and settled; the
 * cancellations kept against what was in flight when they came; `respond`'s
 * checks; progress. It knows no HTTP: each open request holds the event
 * stream the endpoint gives it.
 *
 * Every path that writes or settles first checks, in the same synchronous
 * step, that the request is still open, and takes it out of the open ones
 * before anything else: no write and no settlement once a request is
 * settled, and no call opened once it is cancelled or closed.
 */
export class OpenRequests {
  readonly #options: OpenRequestsOptions;
  readonly #open = new Map<string, Open>();
  readonly #settled = new Map<string, ChannelSettlement['by']>();
  readonly #inFlight = new Set<Arrival>();
  readonly #arriving = new Set<Arriving>();
  readonly #kept = new Set<KeptCancellation>();
  /** The connection of each request in flight whose token was read, and whether it was closed since. */
  readonly #authenticated = new Map<Arrival, { readonly connection: string; closed: boolean }>();
  #closed = false;

  /** @param options - See {@link OpenRequestsOptions}. */
  constructor(options: OpenRequestsOptions) {
    this.#options = options;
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
   * Acts on a `notifications/cancelled`: settles every open request of the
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
    for (const open of [...this.#open.values()]) {
      if (open.call.connection === connection && open.rpcId === rpcId) {
        this.#settle(open, 'cancelled');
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
   * Opens a request: pending until answered, cancelled, its connection
   * closed or the registry closed; its progress sent while open.
   *
   * @param request - See {@link OpeningRequest}.
   */
  open(request: OpeningRequest): void {
    const { call, rpcId, output, progressToken, stream } = request;
    let progress = 0;
    const timer =
      progressToken === undefined
        ? undefined
        : setInterval(() => {
            if (this.#open.has(call.id)) stream.send(rpcProgress(progressToken, ++progress));
          }, this.#options.progressIntervalMs);
    const open: Open = { call, rpcId, output, stream, timer };
    this.#open.set(call.id, open);
    stream.onClose(() => {
      if (this.#open.get(call.id) === open) this.#settle(open, 'cancelled');
    });
    this.#options.told.requestOpened(call);
  }

  /**
   * Answers a request: the answer checked against its output schema, then,
   * in one synchronous step, written as its result and the request settled
   * `app`.
   *
   * @param id - The request's id.
   * @param output - The answer, unchecked.
   * @returns A promise fulfilled once the answer is written.
   * @throws `CockpitError`, checked in this order: `already-settled` with
   * `by` for a request settled before (or found with its connection gone,
   * then settled `cancelled`); `unknown-id` for an id never opened, a
   * notice's, or forgotten; `invalid-answer` with `issues` for an answer
   * that does not fit, or that JSON cannot write. What the output schema's
   * check throws is thrown as it is.
   * @throws {@link ChannelClosedError} once closed, before any check.
   */
  async respond(id: string, output: unknown): Promise<void> {
    const { output: schema } = this.#answerable(id);
    const parsed = await schema.safeParseAsync(output);
    if (!parsed.success) throw invalidAnswer(id, issuesOf(parsed.error.issues));
    const text = jsonText(id, parsed.data);
    const open = this.#answerable(id);
    if (open.stream.gone) {
      this.#settle(open, 'cancelled');
      throw alreadySettled(id, 'cancelled');
    }
    open.stream.send(rpcResult(open.rpcId, { content: [{ type: 'text', text }] }));
    this.#answered(open, parsed.data);
  }

  /**
   * Holds a request no call of this registry opened as settled `lost`, so
   * that an answer to it is refused `already-settled`. Nobody is told.
   *
   * @param id - The request's id.
   * @returns `false`, holding nothing, when a request of that id is open:
   * a live request is never settled by another's loss.
   */
  lost(id: string): boolean {
    if (this.#open.has(id)) return false;
    this.#remember(id, 'lost');
    return true;
  }

  /** The open requests' calls, in the order they opened. */
  pending(): readonly ChannelCall[] {
    return [...this.#open.values()].map(({ call }) => call);
  }

  /**
   * Closes the registry: each open request's progress stops and its stream
   * ends with no event; nothing is settled or told; a call still arriving
   * is dropped when its check ends.
   */
  close(): void {
    this.#closed = true;
    for (const open of this.#open.values()) {
      clearInterval(open.timer);
      open.stream.end();
    }
    this.#open.clear();
    for (const arriving of this.#arriving) arriving.cancelled = true;
    this.#kept.clear();
  }

  /** The open request of an id an answer may be given to, or the refusal of that answer. */
  #answerable(id: string): Open {
    if (this.#closed) throw new ChannelClosedError(id);
    const by = this.#settled.get(id);
    if (by !== undefined) throw alreadySettled(id, by);
    const open = this.#open.get(id);
    if (open === undefined) {
      throw new CockpitError('unknown-id', `No channel request has the id ${JSON.stringify(id)}.`, {
        id,
      });
    }
    return open;
  }

  /**
   * Closes a connection: settles each of its open requests `cancelled`,
   * marks each of its calls arriving, and each request in flight whose
   * token was found to be its, to be dropped at its check, and forgets the
   * cancellations it kept waiting.
   *
   * @param connection - The connection.
   */
  closeConnection(connection: string): void {
    for (const open of [...this.#open.values()]) {
      if (open.call.connection === connection) this.#settle(open, 'cancelled');
    }
    for (const arriving of this.#arriving) {
      if (arriving.connection === connection) arriving.cancelled = true;
    }
    for (const read of this.#authenticated.values()) {
      if (read.connection === connection) read.closed = true;
    }
    for (const kept of [...this.#kept]) if (kept.connection === connection) this.#kept.delete(kept);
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

  /** Settles an open request `cancelled`, and tells it. */
  #settle(open: Open, by: 'cancelled'): void {
    this.#options.told.requestSettled(deepFrozen(this.#takenOut(open, by)));
  }

  /** Settles an open request `app`, and tells it with the answer written. */
  #answered(open: Open, output: unknown): void {
    this.#options.told.requestSettled(deepFrozen({ ...this.#takenOut(open, 'app'), output }));
  }

  /** Takes a request out of the open ones, its progress stopped, its stream ended, its settlement remembered. */
  #takenOut(open: Open, by: ChannelSettlement['by']): ChannelSettlement {
    const { id, connection, message } = open.call;
    this.#open.delete(id);
    clearInterval(open.timer);
    open.stream.end();
    this.#remember(id, by);
    return { id, connection, message, by, at: this.#options.clock().toISOString() };
  }

  #remember(id: string, by: ChannelSettlement['by']): void {
    this.#settled.set(id, by);
    if (this.#settled.size <= SETTLED_KEPT) return;
    const [oldest] = this.#settled.keys();
    if (oldest !== undefined) this.#settled.delete(oldest);
  }
}

/** The answer as the text the agent reads: JSON, `null` for nothing. */
function jsonText(id: string, answer: unknown): string {
  try {
    return JSON.stringify(answer) ?? 'null';
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw invalidAnswer(id, [{ path: [], message }]);
  }
}

function invalidAnswer(
  id: string,
  issues: CockpitError<'invalid-answer'>['issues'],
): CockpitError<'invalid-answer'> {
  return new CockpitError('invalid-answer', `The answer does not fit the channel request ${id}.`, {
    id,
    issues,
  });
}

function alreadySettled(id: string, by: ChannelSettlement['by']): CockpitError<'already-settled'> {
  return new CockpitError(
    'already-settled',
    `The channel request ${id} was settled before this answer.`,
    { id, by },
  );
}
