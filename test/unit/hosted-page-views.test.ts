import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChannelWatcher } from '../../src/channel-server/page-channel.ts';
import { PageViews } from '../../src/hosted/page-views.ts';
import type { ChannelMessage } from '../../src/shared/wire.ts';

/**
 * One user's part of the channel, alone: the views of its pages on a source
 * the test tells. What a whole hosted cockpit sends a page is the page tests'
 * own (`hosted-browser-*`).
 */

type Snapshot = Omit<ChannelMessage, 'type'>;
type Lists = Omit<Snapshot, 'epoch' | 'at'>;
type Kind = keyof typeof RECORDS;

const AT = '2026-11-29T10:00:00.000Z';

const ann = { user: 'ann', key: 'k1' };
const bob = { user: 'bob', key: 'k1' };

const call = {
  id: 'r-1',
  message: 'ask',
  kind: 'request',
  input: { question: 'Which?' },
  since: AT,
  connection: 'c-1',
} as const;
const settled = { id: 'r-1', message: 'ask', by: 'app', at: AT, connection: 'c-1' } as const;
const assignment = {
  id: 'a-1',
  message: 'check',
  input: { code: 'x' },
  since: AT,
  connection: 'c-1',
  state: 'taken',
  takenAt: AT,
} as const;
const presence = { state: 'waiting', since: AT, connection: 'c-1' } as const;

/** A record of each kind a watcher is told, with no target: its connection's place is gone. */
const RECORDS = { call, settled, assignment, presence };

/** A record of each list of the first message, with no target: a list more on the wire does not compile until it has its row. */
const LISTED: { readonly [L in keyof Lists]: Lists[L][number] } = {
  pending: call,
  settled,
  assignments: assignment,
  assignmentsSettled: { ...assignment, state: 'done', settledAt: AT, output: { passed: true } },
  presence,
};

const KINDS = Object.keys(RECORDS) as Kind[];

/** The source the views are of: told by the test, and counted. */
let source: {
  snapshot(): Snapshot;
  watch: ReturnType<typeof vi.fn<(watcher: ChannelWatcher) => () => void>>;
};
let stopped: number;
let watchers: Set<ChannelWatcher>;
let lists: Lists;
let views: PageViews;

beforeEach(() => {
  stopped = 0;
  watchers = new Set();
  lists = { pending: [], settled: [], assignments: [], assignmentsSettled: [], presence: [] };
  source = {
    snapshot: () => ({ epoch: '0123456789ab', at: AT, ...lists }),
    watch: vi.fn((watcher: ChannelWatcher) => {
      watchers.add(watcher);
      return () => {
        stopped += 1;
        watchers.delete(watcher);
      };
    }),
  };
  views = new PageViews(source);
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Tells a record of a kind as the channel does. */
function tell(kind: Kind, record: object): void {
  for (const watcher of watchers) (watcher[kind] as (record: object) => void)(record);
}

/** A page's watcher of a user, what it is told noted. */
function watching(user: string) {
  const told: [Kind, unknown][] = [];
  const failures: unknown[] = [];
  const watcher = Object.fromEntries(
    KINDS.map((kind) => [kind, (record: unknown) => told.push([kind, record])]),
  ) as unknown as ChannelWatcher;
  const stop = views
    .viewOf(user)
    .watch({ ...watcher, failed: (cause: unknown) => failures.push(cause) });
  return { told, failures, stop };
}

describe('a record with no target, whose connection has no place', () => {
  it.each(KINDS)(
    'told live is told to no page and throws nothing, the next one told: %s',
    (kind) => {
      const page = watching('ann');

      expect(() => tell(kind, RECORDS[kind])).not.toThrow();
      tell(kind, { ...RECORDS[kind], target: ann });

      expect(page.told).toEqual([[kind, { ...RECORDS[kind], target: { key: 'k1' } }]]);
      expect(page.failures).toEqual([]);
    },
  );

  it.each(Object.keys(LISTED) as (keyof Lists)[])(
    'in a list of the first message is in no page’s: %s',
    (list) => {
      const record = LISTED[list];
      lists = { ...lists, [list]: [record, { ...record, target: ann }, record] };

      expect(views.viewOf('ann').snapshot()[list]).toEqual([{ ...record, target: { key: 'k1' } }]);
      expect(views.viewOf('bob').snapshot()[list]).toEqual([]);
    },
  );
});

describe('the pages of the views', () => {
  it('are all served by one watch of the channel', () => {
    for (const user of ['ann', 'ann', 'bob']) watching(user);
    views.viewOf('ann').snapshot();

    expect(source.watch).toHaveBeenCalledTimes(1);
  });

  it('that stopped are told no more; another of the same user is', () => {
    const [gone, stays, other] = [watching('ann'), watching('ann'), watching('bob')];
    tell('call', { ...call, target: ann });

    gone.stop();
    tell('settled', { ...settled, target: ann });
    tell('call', { ...call, target: bob });

    expect(gone.told.map(([kind]) => kind)).toEqual(['call']);
    expect(stays.told.map(([kind]) => kind)).toEqual(['call', 'settled']);
    expect(other.told.map(([kind]) => kind)).toEqual(['call']);
  });

  it('are told nothing once the views are closed, their one watch ended', () => {
    const page = watching('ann');
    const [channel] = watchers;

    views.close();
    channel?.call({ ...call, target: ann });

    expect(stopped).toBe(1);
    expect(watchers.size).toBe(0);
    expect(page.told).toEqual([]);
  });
});
