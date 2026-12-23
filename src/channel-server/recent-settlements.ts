/**
 * How many settlements are remembered, by the runtime and by the core for a
 * page's first message alike: enough that an answer or a cancel that comes
 * late is told what happened.
 */
export const SETTLEMENTS_KEPT = 1_000;

/**
 * How the most recent of what the runtime settled ended, by id: so that
 * what comes late for one is refused as settled, with how, and not as
 * unknown. The oldest is forgotten first.
 */
export class RecentSettlements<How> {
  readonly #settled = new Map<string, How>();

  /**
   * Remembers a settlement.
   *
   * @param id - The id of what was settled.
   * @param how - How it ended.
   */
  remember(id: string, how: How): void {
    this.#settled.set(id, how);
    if (this.#settled.size <= SETTLEMENTS_KEPT) return;
    const [oldest] = this.#settled.keys();
    if (oldest !== undefined) this.#settled.delete(oldest);
  }

  /**
   * Tells how something ended.
   *
   * @param id - Its id.
   * @returns How it ended; nothing for an id never settled, or forgotten.
   */
  of(id: string): How | undefined {
    return this.#settled.get(id);
  }
}
