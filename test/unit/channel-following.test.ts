import { beforeEach, describe, expect, it } from 'vitest';
import {
  type ChannelFollowing,
  createChannelFollowing,
} from '../../src/channel-server/channel-following.ts';
import type { ChannelCall } from '../../src/channel-server/index.ts';
import { createTellings } from '../../src/channel-server/tellings.ts';
import { HOSTED } from '../support/hosted-numbers.ts';

// The settled requests a snapshot tells, alone: given the runtime's records through its sinks,
// each connection named `<owner>/<agent>`.

const START = Date.parse('2026-11-29T10:00:00.000Z');
const time = (ms: number) => new Date(START + ms);

let open: ChannelCall[];
let following: ChannelFollowing;

beforeEach(() => {
  open = [];
  following = createChannelFollowing({
    placeOf: (connection) => ({ target: { user: ownerOf(connection), key: 'k' } }),
    ownerOf,
    pending: () => open,
    tellings: createTellings(),
  });
});

function ownerOf(connection: string): string {
  return connection.split('/')[0] as string;
}

/** Opens a request of a connection and settles it, answered, at a time. */
function settled(id: string, connection: string, at = time(0)): void {
  const call: ChannelCall = {
    id,
    connection,
    message: 'ask',
    kind: 'request',
    input: {},
    arguments: {},
    since: time(0).toISOString(),
    meta: {},
  };
  open = [call];
  following.sinks.requestOpened(call);
  open = [];
  following.sinks.requestSettled({
    id,
    connection,
    message: 'ask',
    by: 'app',
    at: at.toISOString(),
    output: {},
  });
}

const remembered = () => following.snapshot().settled.map(({ id }) => id);

describe('the settled requests of several owners', () => {
  it('are kept 200 an owner, over all its connections: the 201st drops its own first, no other’s', () => {
    settled('other', 'u2/a');
    settled('first', 'u1/a');
    const ids = Array.from({ length: HOSTED.perOwnerKept }, (_, index) => `r-${index}`);
    for (const id of ids.slice(0, -1)) settled(id, 'u1/b');
    expect(remembered()).toEqual(['other', 'first', ...ids.slice(0, -1)]);

    settled(ids.at(-1) as string, 'u1/b');
    expect(remembered()).toEqual(['other', ...ids]);
  });

  it('are forgotten by owner, and by age', () => {
    settled('old-1', 'u1/a', time(0));
    settled('old-2', 'u2/a', time(999));
    settled('new-1', 'u1/a', time(1000));
    settled('new-2', 'u2/a', time(1000));

    following.forgetBefore(time(1000));
    expect(remembered()).toEqual(['new-1', 'new-2']);
    following.forget('u1');
    expect(remembered()).toEqual(['new-2']);
  });

  it('are told for one owner alone, over all its connections, oldest first; for none, everybody’s', () => {
    settled('a-1', 'u1/a');
    settled('b-1', 'u2/a');
    settled('a-2', 'u1/b');
    settled('b-2', 'u2/a');
    settled('a-3', 'u1/a');

    const of = (owner?: string) => following.snapshot(owner).settled.map(({ id }) => id);
    expect(of('u1')).toEqual(['a-1', 'a-2', 'a-3']);
    expect(of('u2')).toEqual(['b-1', 'b-2']);
    expect(of('u3')).toEqual([]);
    expect(of()).toEqual(['a-1', 'b-1', 'a-2', 'b-2', 'a-3']);
  });
});
