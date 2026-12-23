import { randomUUID } from 'node:crypto';
import type { ServedCaller } from './caller.js';
import { type JsonRpcId, rpcPing } from './json-rpc.js';

/** How often a call held open across a network is asked about, and how long its agent has to answer. */
export interface AskingTimes {
  readonly askEveryMs: number;
  readonly pingWithinMs: number;
}

/** Whether a call may be written to, as one question about it, or both, came out. */
export type Standing =
  | { readonly is: 'there' }
  /** Nobody could tell: the app's function failed, with this cause. The next round asks again. */
  | { readonly is: 'unjudged'; readonly cause: unknown }
  /** The call is held no more. */
  | { readonly is: 'over' };

/** What asking about a call needs of its holder. */
export interface AskedCallOptions extends AskingTimes {
  /** Who made the call; one told by its token alone always stands. */
  readonly caller: ServedCaller | undefined;
  readonly clock: () => Date;
  /** Writes a message on the call's own stream; `false` when the call turned out to be over. */
  readonly write: (message: object) => boolean;
  /** How many requests the runtime accepted: each is numbered so. */
  readonly accepted: () => number;
  /** Whether an agent of the call's connection ever answered a ping. */
  readonly everAnswered: () => boolean;
  /** The agent did not answer in time, though it can: the call is over. */
  readonly missed: () => void;
  /** The token is no longer its user's: the connection is to be closed. */
  readonly refused: () => void;
  /** Told what the app's function threw. */
  readonly reportFailure: (cause: unknown, where: 'authenticate') => void;
  /** Told of each round, both questions asked. */
  readonly round: (standing: Promise<Standing>) => void;
}

interface Ping {
  readonly id: string;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly standing: Promise<Standing>;
  readonly conclude: (standing: Standing) => void;
  /** The number of the last request accepted in its time, once that passed: an answer in a later one is late. */
  lastInTime?: number;
}

const THERE: Standing = { is: 'there' };
const OVER: Standing = { is: 'over' };

/**
 * A call held open for an agent across a network, where an open stream says
 * nothing of who hears it: whether the app still knows its token, asked of
 * the app, and whether its agent is there, asked by a ping on the call's own
 * stream, one at a time. Both are asked in rounds, and whenever something is
 * to be written.
 *
 * A missed ping proves nothing on a connection that never answered one, and
 * nothing while the app's function fails for the call's token: the answer
 * may have been refused for it.
 */
export class AskedCall {
  readonly #options: AskedCallOptions;
  readonly #rounds: ReturnType<typeof setInterval>;
  /** The ping out. */
  #ping: Ping | undefined;
  #over = false;

  /** @param options - See {@link AskedCallOptions}. */
  constructor(options: AskedCallOptions) {
    this.#options = options;
    this.#rounds = setInterval(() => {
      const standing = this.ask();
      if (!this.#over) options.round(standing);
    }, options.askEveryMs);
  }

  /**
   * Asks both questions: the app's from now on, the agent's by the ping out
   * already, or by one sent now.
   *
   * @returns `there` once both said so; `unjudged` as soon as the app could
   * not tell; `over` once the call is.
   */
  async ask(): Promise<Standing> {
    const pinged = this.ping();
    const known = await this.#lookUp();
    return known.is === 'there' ? pinged : known;
  }

  /**
   * Asks the agent alone, by the ping out already, or by one sent now.
   *
   * @returns `there` for an answer in time, or a missed one that proves nothing.
   */
  ping(): Promise<Standing> {
    if (this.#ping !== undefined) return this.#ping.standing;
    if (this.#over) return Promise.resolve(OVER);
    const id = randomUUID();
    const sentAt = this.#options.clock();
    if (!this.#options.write(rpcPing(id))) return Promise.resolve(OVER);
    let conclude: Ping['conclude'] = () => {};
    const standing = new Promise<Standing>((resolve) => {
      conclude = resolve;
    });
    const timer = setTimeout(() => void this.#unanswered(ping, sentAt), this.#options.pingWithinMs);
    const ping: Ping = { id, timer, standing, conclude };
    this.#ping = ping;
    return standing;
  }

  /**
   * The connection answered a ping.
   *
   * @param id - The ping's id.
   * @param request - The number of the request that brought the answer.
   * @returns Whether it is the one out on this call, and the answer in time.
   */
  answered(id: JsonRpcId, request: number): boolean {
    if (this.#ping?.id !== id) return false;
    if (request > (this.#ping.lastInTime ?? request)) return false;
    this.#conclude(this.#ping, THERE);
    return true;
  }

  /** The call is held no more: nothing more is asked, and what waits on an answer is told so. */
  end(): void {
    this.#over = true;
    clearInterval(this.#rounds);
    if (this.#ping !== undefined) this.#conclude(this.#ping, OVER);
  }

  #conclude(ping: Ping, standing: Standing): void {
    clearTimeout(ping.timer);
    this.#ping = undefined;
    ping.conclude(standing);
  }

  /** The time to answer passed. An answer being let in as it passes is waited for, and read before the verdict. */
  async #unanswered(ping: Ping, sentAt: Date): Promise<void> {
    ping.lastInTime = this.#options.accepted();
    let failed: { readonly cause: unknown } | undefined;
    try {
      failed = await this.#options.caller?.unjudgedSince(sentAt);
    } catch (cause) {
      this.#options.reportFailure(cause, 'authenticate');
      failed = { cause };
    }
    if (this.#ping !== ping) return;
    if (failed !== undefined) this.#conclude(ping, { is: 'unjudged', cause: failed.cause });
    else if (!this.#options.everAnswered()) this.#conclude(ping, THERE);
    else this.#options.missed();
  }

  /** Asks the app whether the token still stands; each time it cannot tell is reported. */
  async #lookUp(): Promise<Standing> {
    let stands: boolean | undefined;
    try {
      stands = await this.#options.caller?.stands();
    } catch (cause) {
      this.#options.reportFailure(cause, 'authenticate');
      return this.#over ? OVER : { is: 'unjudged', cause };
    }
    if (this.#over) return OVER;
    if (stands !== false) return THERE;
    this.#options.refused();
    return OVER;
  }
}
