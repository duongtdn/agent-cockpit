// The app's store of houses: what the agent published and what it awaits,
// kept by the server, since the cockpit keeps no notice. In memory: it is
// gone when the server stops. A real app keeps it in its own storage.

import { withModel, withReviewAsked } from './house-rules.js';

/**
 * Creates the store, keyed by house (its session's key), applying the rules
 * of `house-rules.js`.
 *
 * @returns The store's operations.
 */
export function createHouses() {
  /** @type {Map<string, { model?: any, awaited?: { version: number, summary: string, since?: string } }>} */
  const entries = new Map();
  const entryOf = (key) => entries.get(key) ?? {};

  return {
    /** Takes a model the agent published. */
    published(key, model) {
      entries.set(key, withModel(entryOf(key), model));
    },
    /** Takes a review the agent asked for, to come later, and when it asked. */
    reviewAsked(key, { version, summary }, since) {
      entries.set(key, withReviewAsked(entryOf(key), { version, summary, since }));
    },
    /**
     * Lists the houses, sorted by key: copies, so that what a caller does
     * with them is not the store's.
     *
     * @returns {{ key: string, model?: any, awaited?: { version: number, summary: string, since?: string } }[]}
     */
    list() {
      return [...entries]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([key, entry]) => structuredClone({ key, ...entry }));
    },
    /**
     * Takes out the review awaited of a house, so that only one answer of it
     * is sent.
     *
     * @returns The awaited review; `'not-awaited'` when none is,
     * `'stale-review'` when one of another version is (and is left).
     */
    claim(key, version) {
      const { awaited, ...rest } = entryOf(key);
      if (awaited === undefined) return 'not-awaited';
      if (awaited.version !== version) return 'stale-review';
      entries.set(key, rest);
      return awaited;
    },
    /**
     * Puts a claimed review back, when its answer could not be sent; a
     * review asked for since, or a newer model, wins over it.
     */
    restore(key, awaited) {
      entries.set(key, withReviewAsked(entryOf(key), awaited));
    },
  };
}
