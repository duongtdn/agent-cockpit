import type { ChannelWatcher, FollowedChannel } from '../channel-server/page-channel.js';
import type {
  ChannelAssignment,
  ChannelCall,
  ChannelPresence,
  ChannelSettled,
} from '../shared/channel.js';
import type { ChannelMessage } from '../shared/wire.js';
import type { HostedTarget } from './places.js';

/** Where the channel stands, as a page is sent it first. */
type Snapshot = Omit<ChannelMessage, 'type' | 'viewer'>;

/** Any record of the channel. */
type ChannelRecord = ChannelCall | ChannelSettled | ChannelAssignment | ChannelPresence;

/** What the views are made of: the channel of every user. */
export interface PageSource {
  /**
   * Tells where the channel stands.
   *
   * @param user - Whose settlements it holds; of the rest it may hold everybody's.
   */
  snapshot(user: string): Snapshot;
  /**
   * Tells what happens on the channel, whoever's it is.
   *
   * @returns A function that stops telling it.
   */
  watch(watcher: ChannelWatcher): () => void;
}

/**
 * The channel as each user's pages may see it: the records of that user's
 * own agents and no other, the user's id taken out of each. Everything a
 * page is sent of the channel is made here.
 */
export class PageViews {
  readonly #source: PageSource;
  /** The watchers of each user's pages, in the order they came. No user without one is kept. */
  readonly #watchers = new Map<string, Set<ChannelWatcher>>();
  /** A page's copy of each record, for as long as the record is held: one for all of its user's pages. */
  readonly #copies = new WeakMap<ChannelRecord, ChannelRecord>();
  readonly #stop: () => void;

  /** @param source - See {@link PageSource}: watched once, whatever the pages. */
  constructor(source: PageSource) {
    this.#source = source;
    // Whole, so that an event more of the channel does not compile until it is told here.
    const each: Required<Omit<ChannelWatcher, 'failed'>> = {
      call: (call) => this.#tell(call, (page, copy) => page.call(copy)),
      settled: (settled) => this.#tell(settled, (page, copy) => page.settled(copy)),
      assignment: (assignment) => this.#tell(assignment, (page, copy) => page.assignment(copy)),
      presence: (presence) => this.#tell(presence, (page, copy) => page.presence(copy)),
    };
    this.#stop = source.watch(each);
  }

  /**
   * Gives the channel as a user's pages follow it.
   *
   * @param user - The user.
   */
  viewOf(user: string): FollowedChannel {
    return {
      snapshot: () => {
        const { epoch, at, ...lists } = this.#source.snapshot(user);
        return { epoch, at, ...this.#listsOf(lists, user) };
      },
      watch: (watcher) => {
        const pages = this.#watchers.get(user) ?? new Set<ChannelWatcher>();
        pages.add(watcher);
        this.#watchers.set(user, pages);
        return () => {
          pages.delete(watcher);
          if (pages.size === 0 && this.#watchers.get(user) === pages) this.#watchers.delete(user);
        };
      },
    };
  }

  /** Ends the one watch: no page is told anything more. */
  close(): void {
    this.#stop();
    this.#watchers.clear();
  }

  /** Tells a record to its user's pages; to nobody one whose place is gone. */
  #tell<Told extends ChannelRecord>(
    record: Told,
    give: (page: ChannelWatcher, copy: Told) => void,
  ): void {
    const user = userOf(record);
    if (user === undefined) return;
    for (const page of [...(this.#watchers.get(user) ?? [])]) {
      try {
        give(page, this.#copyOf(record));
      } catch (cause) {
        // The page's own to deal with: the others are still told.
        page.failed?.(cause);
      }
    }
  }

  /** Each list, a user's records alone. A member of the first message that is no list of records does not compile. */
  #listsOf<Lists extends { readonly [List in keyof Lists]: readonly ChannelRecord[] }>(
    lists: Lists,
    user: string,
  ): Lists {
    const theirs = Object.entries<readonly ChannelRecord[]>(lists).map(([list, records]) => [
      list,
      records.filter((record) => userOf(record) === user).map((record) => this.#copyOf(record)),
    ]);
    return Object.fromEntries(theirs);
  }

  /** A record as a page is sent it: its target the key alone. */
  #copyOf<Told extends ChannelRecord>(record: Told): Told {
    const made = this.#copies.get(record);
    if (made !== undefined) return made as Told;
    const copy = Object.freeze({ ...record, target: { key: record.target?.key } }) as Told;
    this.#copies.set(record, copy);
    return copy;
  }
}

/** Whose a record is; nobody's when its connection has no place any more. */
function userOf({ target }: ChannelRecord): string | undefined {
  return (target as HostedTarget | undefined)?.user;
}
