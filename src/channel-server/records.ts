import type { Issue } from '../shared/cockpit-error.js';

/**
 * A call of the agent's whose input fits its message: a notice delivered,
 * or a request opened. Frozen to its deepest field before any sink sees it.
 */
export interface ChannelCall {
  /** Its id, as the runtime's `idOf` gave it (a random UUID by default): a request's is the id `respond` takes. */
  readonly id: string;
  /** The connection it came on, as `authenticate` gave it. */
  readonly connection: string;
  /** The message's name in the declaration: the tool called. */
  readonly message: string;
  readonly kind: 'notice' | 'request';
  /** The input as the message's schema gives it: defaults filled, transforms applied. */
  readonly input: unknown;
  /** The arguments as received, before the schema: what the agent's own record of the call holds. */
  readonly arguments: unknown;
  /** When its input was found to fit, ISO 8601. */
  readonly since: string;
  /** The call's `_meta` as received (the agent's own id of the call among it); `{}` when none. */
  readonly meta: Readonly<Record<string, unknown>>;
}

/** A call of a declared message whose input does not fit: answered as a tool error. */
export interface ChannelRefusal {
  readonly connection: string;
  readonly message: string;
  readonly kind: 'notice' | 'request';
  /** The arguments as received, frozen. */
  readonly arguments: unknown;
  /** Each way they do not fit. */
  readonly issues: readonly Issue[];
  /** When it was refused, ISO 8601. */
  readonly at: string;
  readonly meta: Readonly<Record<string, unknown>>;
}

/** A request that left the open ones: answered by the app, cancelled, or lost with an earlier process. */
export interface ChannelSettlement {
  readonly id: string;
  readonly connection: string;
  readonly message: string;
  /**
   * `app` when answered; `cancelled` when the agent cancelled it, its
   * connection closed, or an answer found the connection gone; `lost` when
   * it was pending in an earlier process of the app, whose stream to the
   * agent went with it.
   */
  readonly by: 'app' | 'cancelled' | 'lost';
  /** When it was settled, ISO 8601. */
  readonly at: string;
  /** For `app`: the answer written to the agent, as the output schema gave it. */
  readonly output?: unknown;
}

/**
 * What the runtime tells of what it learns, each fact once, synchronously,
 * in the step that makes it. What a sink throws goes to `reportFailure` and
 * changes nothing the agent reads.
 */
export interface ChannelSinks {
  /** A notice delivered. */
  notice(call: ChannelCall): void;
  /** A request opened: pending until settled. */
  requestOpened(call: ChannelCall): void;
  /** A request settled; always after its `requestOpened`. */
  requestSettled(settlement: ChannelSettlement): void;
  /** A call refused for an input that does not fit. */
  callRefused(refusal: ChannelRefusal): void;
}
