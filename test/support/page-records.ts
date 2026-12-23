import type {
  ChannelAssignment,
  ChannelCall,
  ChannelPresence,
  ChannelRequest,
} from '../../src/client/index.ts';
import type { ChannelServerMessage } from '../../src/shared/wire.ts';
import { CLOCK_START } from './channel-client.ts';
import { ANN, BOB } from './hosted-users.ts';
import { markOf } from './page-answers.ts';

/**
 * The channels of a hosted cockpit's two people: what is under way in each, the
 * messages that tell it to a page, and what a page is told of it.
 */

/** When the records below were made. */
const at = (second: number): string => new Date(CLOCK_START + second * 1000).toISOString();

/** What each person's agents have under way: every kind of record, the person's name in each. */
export interface TheirRecords {
  readonly request: ChannelRequest;
  /** Another, that comes live. */
  readonly later: ChannelRequest;
  readonly notice: ChannelCall;
  readonly work: ChannelAssignment;
  readonly presence: ChannelPresence;
}

function recordsOf(user: string): TheirRecords {
  const key = `key-of-${user}`;
  const place = { connection: `connection-of-${user}`, target: { key } };
  const request: ChannelRequest = {
    id: `request-of-${user}`,
    message: 'ask',
    kind: 'request',
    input: { question: `What does ${user} ask?` },
    since: at(1),
    ...place,
  };
  return {
    request,
    later: { ...request, id: `later-request-of-${user}`, since: at(5) },
    notice: {
      ...request,
      id: `notice-of-${user}`,
      message: 'say',
      kind: 'notice',
      input: { text: `${user} says.` },
    },
    work: {
      id: `work-of-${user}`,
      message: 'check',
      input: { code: `code of ${user}`, strict: false },
      since: at(2),
      ...place,
      state: 'taken',
      takenAt: at(3),
    },
    presence: { state: 'working', since: at(3), silentSince: at(3), ...place },
  };
}

export const OF_ANN = recordsOf(ANN);
export const OF_BOB = recordsOf(BOB);
export const RECORDS: Readonly<Record<string, TheirRecords>> = { [ANN]: OF_ANN, [BOB]: OF_BOB };

/** How a first message differs from one of the person's whole channel. */
export interface FirstMessage {
  /** Another mark than the person's; none for `null`. */
  readonly viewer?: string | null;
  /** Whether nothing is left of what was under way: a server started anew. */
  readonly restarted?: boolean;
  /** When it was taken. */
  readonly at?: string;
}

export const FIRST_AT = at(10);

/** The first message of a connection of a person's: all they have under way. */
export function firstMessage(user: string, given: FirstMessage = {}): string {
  const { viewer = markOf(user), restarted = false } = given;
  const { request, work, presence } = RECORDS[user] as TheirRecords;
  return JSON.stringify({
    type: 'channel',
    pending: restarted ? [] : [request],
    settled: [],
    epoch: restarted ? 'bbbbbbbbbbbb' : 'aaaaaaaaaaaa',
    at: given.at ?? FIRST_AT,
    assignments: restarted ? [] : [work],
    assignmentsSettled: [],
    presence: restarted ? [] : [presence],
    ...(viewer === null ? {} : { viewer }),
  });
}

const live = (message: ChannelServerMessage): string => JSON.stringify(message);

/** Every kind of live message of a person's, a settlement of what their first message had among them. */
export function liveMessages(user: string): string[] {
  const { request, later, notice, work, presence } = RECORDS[user] as TheirRecords;
  const { id, message, connection, target } = request;
  return [
    live({ type: 'channel-call', call: notice }),
    live({ type: 'channel-call', call: later }),
    live({
      type: 'channel-settled',
      id,
      message,
      by: 'app',
      at: at(20),
      connection,
      ...(target === undefined ? {} : { target }),
    }),
    live({ type: 'channel-assignment', assignment: { ...work, id: `more-${work.id}` } }),
    live({ type: 'channel-presence', presence: { ...presence, since: at(21) } }),
  ];
}

/** A line of what a page was told: which handler, and what it was given. */
export type Told = readonly [handler: string, ...given: unknown[]];

/** What a page is told of a person's whole channel, in the order it followed. */
export const all = (user: string): Told[] => {
  const { request, work, presence } = RECORDS[user] as TheirRecords;
  return [
    ['ask', request],
    ['check', work],
    ['presence', presence],
  ];
};
export const CONNECTED: Told = ['connected'];

/** What a page that held a person's whole channel is told once a server started anew knows none of it. */
export const allLost = (user: string, when = FIRST_AT): Told[] => {
  const { request, work } = RECORDS[user] as TheirRecords;
  const { id, message, connection, target } = request;
  return [
    ['ask settled', { id, message, by: 'lost', at: when, connection, target }],
    ['check', { ...work, state: 'lost', settledAt: when }],
    ['presence', { state: 'absent', since: when, connection, target }],
  ];
};
