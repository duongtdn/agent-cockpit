import { isUserId } from './places.js';

/** How long a function of the app's may take to say whose a request is. */
export const LOOKUP_MS = 10_000;

/** What came of asking whose a request is. */
export type Judged =
  | { readonly is: 'user'; readonly user: string }
  | { readonly is: 'nobody' }
  /** The app's function failed: whose the request is, is not known. */
  | { readonly is: 'failed'; readonly cause: unknown }
  /** A user the app revoked while it was asked: what it said may be of before. */
  | { readonly is: 'revoked' }
  /** The cockpit was closed meanwhile. */
  | { readonly is: 'closed' };

/** Asks a function of the app's whose a request is: for so long and no longer, and no longer than the cockpit is open. */
export class UserLookup {
  readonly #name: string;
  /** Of each lookup under way, the users revoked since it began: it gives none of them. */
  readonly #underWay = new Set<Set<string>>();
  /** What cuts each wait short. */
  readonly #waits = new Set<() => void>();
  #closed = false;

  /** @param name - The function's name, for what its failures say. */
  constructor(name: 'authenticate' | 'browserUser') {
    this.#name = name;
  }

  /**
   * Asks the app.
   *
   * @param call - Calls its function; its answer is checked here.
   * @param known - Told the user in the very step the lookup ends in: what
   * must not miss a revocation right after, which whoever awaits the
   * promise would, is done there. Never told a user revoked meanwhile, nor
   * anyone once closed.
   * @returns What came of it. It never rejects.
   */
  async ask(call: () => unknown, known: (user: string) => void = () => {}): Promise<Judged> {
    const revoked = new Set<string>();
    this.#underWay.add(revoked);
    const judged = await this.#judged(call);
    this.#underWay.delete(revoked);
    // Read here, and not told by a wait cut short: it may have ended just before.
    if (this.#closed) return { is: 'closed' };
    if (judged.is !== 'user') return judged;
    if (revoked.has(judged.user)) return { is: 'revoked' };
    known(judged.user);
    return judged;
  }

  /**
   * Waits for a promise so long and no longer, nor once closed.
   *
   * @param ms - How long.
   * @param promise - The promise.
   * @param late - Stands in for it then.
   */
  within<T>(ms: number, promise: Promise<T>, late: () => T): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const end = (): void => {
        clearTimeout(timer);
        this.#waits.delete(cut);
      };
      const cut = (): void => {
        end();
        try {
          resolve(late());
        } catch (cause) {
          reject(cause);
        }
      };
      const timer = setTimeout(cut, ms);
      this.#waits.add(cut);
      promise.finally(end).then(resolve, reject);
    });
  }

  /**
   * Refuses a user to each lookup under way. One that begins after gives
   * them again: this is no ban.
   *
   * @param user - The user.
   */
  revoke(user: string): void {
    for (const revoked of this.#underWay) revoked.add(user);
  }

  /** Ends every wait: each lookup under way gives `closed`. */
  close(): void {
    this.#closed = true;
    for (const cut of [...this.#waits]) cut();
  }

  async #judged(call: () => unknown): Promise<Judged> {
    try {
      const user = await this.within(
        LOOKUP_MS,
        // In a function of its own: what it throws at once is a failure as any other.
        (async () => call())(),
        () => {
          throw new Error(`The function ${this.#name} gave no answer in 10 seconds.`);
        },
      );
      if (user === undefined || user === null) return { is: 'nobody' };
      if (isUserId(user)) return { is: 'user', user };
      throw new TypeError(
        `The function ${this.#name} gave neither a user's id, a text of 1 to 256 characters, nor nothing.`,
      );
    } catch (cause) {
      return { is: 'failed', cause };
    }
  }
}
