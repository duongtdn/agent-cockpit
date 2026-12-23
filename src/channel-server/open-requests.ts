import { CockpitError, issuesOf } from '../shared/cockpit-error.js';
import { deepFrozen } from '../shared/deep-frozen.js';
import type { ServedCaller } from './caller.js';
import type { EventStream } from './event-stream.js';
import { ChannelClosedError, type HeldCall, type HeldCalls } from './held-calls.js';
import type { JsonRpcId } from './json-rpc.js';
import { type OwnerOf, RecentSettlements } from './recent-settlements.js';
import type { ChannelCall, ChannelSettlement, ChannelSinks } from './records.js';
import { textResult, toolError } from './tool-results.js';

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

/** What opening a request needs. */
export interface OpeningRequest {
  /** The call, frozen. */
  readonly call: ChannelCall;
  /** Who made it, where the runtime is told more of a caller than its connection. */
  readonly caller?: ServedCaller | undefined;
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
  /** Whose memory of settlements a connection's is; one for all by default. */
  readonly ownerOf?: OwnerOf | undefined;
  /** Holds each request's call open: its stream, its progress, the agent's cancellation of it. */
  readonly held: HeldCalls;
  /** Told of each request opened and settled; what they throw is theirs to catch. */
  readonly told: Pick<ChannelSinks, 'requestOpened'> & {
    /** Told with the call it settles. */
    requestSettled(settlement: ChannelSettlement, call: ChannelCall): void;
  };
}

interface Open {
  readonly call: ChannelCall;
  readonly output: Schema;
  readonly held: HeldCall;
}

/**
 * The channel's declared requests: those open and settled, and `respond`'s
 * checks. Each open request's call is held by {@link HeldCalls}, which
 * tells when the agent let go of it.
 *
 * Every path that writes or settles first checks, in the same synchronous
 * step, that the request is still open, and takes it out of the open ones
 * before anything else: no write and no settlement once a request is
 * settled.
 */
export class OpenRequests {
  readonly #options: OpenRequestsOptions;
  readonly #open = new Map<string, Open>();
  readonly #settled: RecentSettlements<ChannelSettlement['by']>;

  /** @param options - See {@link OpenRequestsOptions}. */
  constructor(options: OpenRequestsOptions) {
    this.#options = options;
    this.#settled = new RecentSettlements(options.ownerOf);
  }

  /**
   * Opens a request: pending until answered, cancelled, its connection
   * closed or the runtime closed; its progress sent while open.
   *
   * @param request - See {@link OpeningRequest}.
   */
  open(request: OpeningRequest): void {
    const { call, caller, rpcId, output, progressToken, stream } = request;
    const held = this.#options.held.hold({
      connection: call.connection,
      caller,
      rpcId,
      progressToken,
      stream,
      released: () => {
        const open = this.#open.get(call.id);
        if (open?.call === call) this.#letGo(open);
      },
    });
    this.#open.set(call.id, { call, output, held });
    this.#options.told.requestOpened(call);
  }

  /**
   * Answers a request: the answer checked against its output schema, then,
   * in one synchronous step, written as its result and the request settled
   * `app`.
   *
   * @param id - The request's id.
   * @param output - The answer, unchecked.
   * @param owner - Who answers, where connections have owners: a request
   * of another owner's is an id never opened. Anybody's without it.
   * @returns A promise fulfilled once the answer is written.
   * @throws `CockpitError`, checked in this order: `already-settled` with
   * `by` for a request settled before (or found with its connection gone,
   * then settled `cancelled`); `unknown-id` for an id never opened, a
   * notice's, or forgotten; `invalid-answer` with `issues` for an answer
   * that does not fit, or that JSON cannot write. What the output schema's
   * check throws is thrown as it is. Across a network, an answer whose agent
   * could not be asked about is refused `internal-failure` where
   * `authenticate`, with its `cause`, and the request stays open; one whose
   * agent is there no more, `already-settled`.
   * @throws {@link ChannelClosedError} once closed, before any check.
   */
  async respond(id: string, output: unknown, owner?: string): Promise<void> {
    const { output: schema } = this.#answerable(id, owner);
    const parsed = await schema.safeParseAsync(output);
    if (!parsed.success) throw invalidAnswer(id, issuesOf(parsed.error.issues));
    const text = jsonText(id, parsed.data);
    if (this.#options.held.remote) {
      const standing = await this.#answerable(id, owner).held.ask();
      if (standing.is === 'unjudged') throw unjudged(id, standing.cause);
    }
    const open = this.#answerable(id, owner);
    if (open.held.gone) {
      this.#letGo(open);
      throw alreadySettled(id, 'cancelled');
    }
    const settlement = this.#takenOut(open, 'app');
    open.held.answer(textResult(text));
    this.#options.told.requestSettled(
      deepFrozen({ ...settlement, output: parsed.data }),
      open.call,
    );
  }

  /**
   * Ends each open request made within an assignment, as its cancellation
   * does: its call answered with a tool error and the request settled
   * `cancelled`. One whose stream is gone is settled with nothing written.
   *
   * @param assignment - The assignment's id, as the requests' call records carry it.
   * @param text - What the agent reads as the tool error.
   * @returns Whether a call was answered: the agent was told.
   */
  endWithin(assignment: string, text: string): boolean {
    let answered = false;
    for (const open of [...this.#open.values()]) {
      if (open.call.assignment !== assignment) continue;
      if (open.held.gone) {
        this.#letGo(open);
        continue;
      }
      const settlement = this.#takenOut(open, 'cancelled');
      open.held.answer(toolError(text));
      this.#options.told.requestSettled(deepFrozen(settlement), open.call);
      answered = true;
    }
    return answered;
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
    this.#settled.remember(id, 'lost', { connection: '', at: this.#options.clock() });
    return true;
  }

  /** The open requests' calls, in the order they opened. */
  pending(): readonly ChannelCall[] {
    return [...this.#open.values()].map(({ call }) => call);
  }

  /** Forgets one owner's settled requests. */
  forget(owner: string): void {
    this.#settled.forget(owner);
  }

  /** Forgets the requests settled before a time. */
  forgetBefore(time: Date): void {
    this.#settled.forgetBefore(time);
  }

  /** Forgets the open requests, as the runtime closes: nothing is settled or told. */
  close(): void {
    this.#open.clear();
  }

  /** The open request of an id an answer of an owner's may be given to, or the refusal of that answer. */
  #answerable(id: string, owner: string | undefined): Open {
    if (this.#options.held.closed) {
      throw new ChannelClosedError(`the answer to the request ${id}`);
    }
    const by = this.#settled.of(id, owner);
    if (by !== undefined) throw alreadySettled(id, by);
    const open = this.#open.get(id);
    if (open === undefined || !this.#isOf(open, owner)) {
      throw new CockpitError('unknown-id', `No channel request has the id ${JSON.stringify(id)}.`, {
        id,
      });
    }
    return open;
  }

  /** Whether a request is an owner's; anybody's is, where none is named. */
  #isOf({ call }: Open, owner: string | undefined): boolean {
    return owner === undefined || this.#options.ownerOf?.(call.connection) === owner;
  }

  /** Settles an open request `cancelled` with nothing written, and tells it. */
  #letGo(open: Open): void {
    const settlement = this.#takenOut(open, 'cancelled');
    open.held.drop();
    this.#options.told.requestSettled(deepFrozen(settlement), open.call);
  }

  /** Takes a request out of the open ones, its settlement remembered. */
  #takenOut(open: Open, by: ChannelSettlement['by']): ChannelSettlement {
    const { id, connection, message } = open.call;
    this.#open.delete(id);
    const at = this.#options.clock();
    this.#settled.remember(id, by, { connection, at });
    return { id, connection, message, by, at: at.toISOString() };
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

function unjudged(id: string, cause: unknown): CockpitError<'internal-failure'> {
  return new CockpitError(
    'internal-failure',
    `The answer to the channel request ${id} was not given: the app could not tell whether its agent's token still stands.`,
    { where: 'authenticate', cause },
  );
}

function alreadySettled(id: string, by: ChannelSettlement['by']): CockpitError<'already-settled'> {
  return new CockpitError(
    'already-settled',
    `The channel request ${id} was settled before this answer.`,
    { id, by },
  );
}
