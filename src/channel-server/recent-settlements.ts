/**
 * How many settlements are remembered, by the runtime and by the core for a
 * page's first message alike: enough that an answer or a cancel that comes
 * late is told what happened.
 */
export const SETTLEMENTS_KEPT = 1_000;

/** The same for each owner, where connections have owners. */
const KEPT_AN_OWNER = 200;

/** How many bytes of what was settled are kept: for each owner, or for all where there is one. */
const BYTES_KEPT = 1024 * 1024;

/** The same over all the owners together. */
const BYTES_KEPT_IN_ALL = 64 * 1024 * 1024;

/** What keeping one costs beside its own bytes, counted where there are owners: many of nothing are something. */
const ENTRY_BYTES = 256;

/** Whose the memory of a connection's settlements is; one owner of them all without it. */
export type OwnerOf = (connection: string) => string;

interface Entry<How> {
  readonly how: How;
  readonly owner: string;
  /** When it was settled, in milliseconds. */
  readonly at: number;
  readonly bytes: number;
}

interface Owned {
  readonly ids: Set<string>;
  bytes: number;
}

/**
 * How the most recent of what a channel settled ended, by id: so that what
 * comes late for one is refused as settled, with how, and not as unknown.
 * The oldest is forgotten first, each owner's among its own; past the bytes
 * of all together, the oldest of the owner that holds most, so that no
 * owner pushes out what another keeps.
 */
export class RecentSettlements<How> {
  readonly #ownerOf: OwnerOf | undefined;
  /** Every owner's, oldest first. */
  readonly #settled = new Map<string, Entry<How>>();
  /** What each owner with one keeps. */
  readonly #owners = new Map<string, Owned>();
  #bytes = 0;

  /** @param ownerOf - See {@link OwnerOf}. */
  constructor(ownerOf?: OwnerOf) {
    this.#ownerOf = ownerOf;
  }

  /**
   * Remembers a settlement.
   *
   * @param id - The id of what was settled.
   * @param how - How it ended.
   * @param of - The connection it was settled for, when, and how many bytes
   * keeping it takes when that is worth counting. One that alone passes the
   * bytes kept is not remembered: it would push every other out.
   */
  remember(
    id: string,
    how: How,
    of: { readonly connection: string; readonly at: Date; readonly bytes?: number },
  ): void {
    const { connection, at, bytes = 0 } = of;
    if (bytes > BYTES_KEPT) return;
    this.#drop(id);
    const owner = this.#ownerOf?.(connection) ?? '';
    const counted = this.#ownerOf === undefined ? bytes : bytes + ENTRY_BYTES;
    const owned = this.#owners.get(owner) ?? { ids: new Set<string>(), bytes: 0 };
    this.#owners.set(owner, owned);
    this.#settled.set(id, { how, owner, at: at.getTime(), bytes: counted });
    owned.ids.add(id);
    owned.bytes += counted;
    this.#bytes += counted;
    const most = this.#ownerOf === undefined ? SETTLEMENTS_KEPT : KEPT_AN_OWNER;
    while (owned.ids.size > most || owned.bytes > BYTES_KEPT) this.#dropOldest(owned);
    while (this.#bytes > BYTES_KEPT_IN_ALL) this.#dropOldest(this.#largest());
  }

  /**
   * Tells how something ended.
   *
   * @param id - Its id.
   * @param owner - Whose alone; anybody's without it.
   * @returns How it ended; nothing for an id never settled, forgotten, or another owner's.
   */
  of(id: string, owner?: string): How | undefined {
    const entry = this.#settled.get(id);
    return owner === undefined || entry?.owner === owner ? entry?.how : undefined;
  }

  /**
   * Tells how each one remembered ended, oldest first.
   *
   * @param owner - Whose alone; everybody's without it.
   */
  all(owner?: string): How[] {
    // An owner's are found by their ids: not looked for among everybody's.
    const ids = owner === undefined ? this.#settled.keys() : (this.#owners.get(owner)?.ids ?? []);
    return [...ids].flatMap((id) => {
      const entry = this.#settled.get(id);
      return entry === undefined ? [] : [entry.how];
    });
  }

  /**
   * Forgets an owner's.
   *
   * @param owner - The owner.
   */
  forget(owner: string): void {
    for (const id of [...(this.#owners.get(owner)?.ids ?? [])]) this.#drop(id);
  }

  /**
   * Forgets those settled before a time.
   *
   * @param time - The time.
   */
  forgetBefore(time: Date): void {
    for (const [id, { at }] of [...this.#settled]) if (at < time.getTime()) this.#drop(id);
  }

  #largest(): Owned {
    return [...this.#owners.values()].reduce((most, each) =>
      each.bytes > most.bytes ? each : most,
    );
  }

  #dropOldest({ ids }: Owned): void {
    const [oldest] = ids;
    if (oldest !== undefined) this.#drop(oldest);
  }

  /** Forgets one, and its owner with the last. */
  #drop(id: string): void {
    const entry = this.#settled.get(id);
    if (entry === undefined) return;
    this.#settled.delete(id);
    this.#bytes -= entry.bytes;
    const owned = this.#owners.get(entry.owner);
    if (owned === undefined) return;
    owned.ids.delete(id);
    owned.bytes -= entry.bytes;
    if (owned.ids.size === 0) this.#owners.delete(entry.owner);
  }
}
