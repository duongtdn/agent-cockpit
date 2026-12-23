import type { LoopTool } from '../shared/channel-shape.js';

/**
 * Who a request is from, as `authenticate` tells it when a token alone does
 * not: the one that gives it knows its users and tells their clients apart,
 * the runtime knows neither.
 */
export type Caller =
  /** A client known. */
  | (ServedCaller & { readonly connection: string })
  /**
   * A sender that names no client: its `initialize` makes it one, by
   * `begin`, or is refused there. It may also send `ping`; anything else
   * needs a client.
   */
  | (ServedCaller & { readonly begin: () => { readonly session: string } | RefusedCaller })
  | RefusedCaller;

/** A caller whose request is served, for as long as `valid` says so. */
export interface ServedCaller {
  /** Whether the request may still be served: read in each step that acts for it, once its body is in. */
  readonly valid: () => boolean;
  /** Asks the app again whether the token still stands; rejects when the app's function fails. */
  readonly stands: () => Promise<boolean>;
  /**
   * What the app's function failed with last for this very token since a
   * time, by a request or by `stands`; nothing when it did not fail. A
   * lookup of it under way is waited for, with the request it lets in.
   */
  readonly unjudgedSince: (time: Date) => Promise<{ readonly cause: unknown } | undefined>;
  /**
   * Told as a call of this request is held open; gives what is told, once,
   * as it is held no more, whatever ended it.
   */
  readonly held?: () => () => void;
}

/** A request refused before its body is read (or, from `begin`, before it is served). */
export interface RefusedCaller {
  readonly refused: 400 | 401 | 404 | 405 | 429 | 503;
  /** What the agent may read; none for 401. */
  readonly text?: string;
  /**
   * With 503, for a token that could not be judged: the callers of the held
   * calls opened with this very token, on the session the request names. Its
   * body is then read, 8 KiB at most and for `withinMs`, and a cancellation
   * in it that names one of those calls ends that call; nothing else of it is
   * acted on.
   */
  readonly mayCancel?: { readonly calls: readonly ServedCaller[]; readonly withinMs: number };
}

/** A call as the gate is asked about it: one of a tool of the loop, or a declared request whose input fits. */
export interface GatedCall {
  readonly connection: string;
  /** The loop's tool called, or `request` for a declared request. */
  readonly tool: LoopTool['tool'] | 'request';
  /** The agent's own mark of the call, by `callRefOf`; none when it carries none. */
  readonly ref: string | undefined;
}
