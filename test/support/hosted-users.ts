import { expect } from 'vitest';
import type {
  ChannelAssignment,
  ChannelCall,
  ChannelPresence,
  ChannelRequest,
  ChannelSettled,
} from '../../src/hosted/index.ts';
import type { ChannelMessage, ChannelServerMessage } from '../../src/shared/wire.ts';
import { gate } from './channel-client.ts';
import {
  type HostedAgent,
  type HostedExchange,
  type HostedWorld,
  settle,
  type ToldRecord,
} from './hosted-world.ts';

/**
 * Two users of a hosted cockpit whose pages are looked at, built to collide:
 * the same keys, the same messages, the same JSON-RPC ids, inputs alike but
 * for a mark; and what a page of a user's is to have been sent, made of what
 * the app was told.
 */

/** The users of the pages' tests: names found in no text but an id's. */
export const ANN = 'ann@quest.example';
export const BOB = 'bob@quest.example';

/** A lookup that waits: it ends in what it is told to. */
export interface HeldLookup {
  readonly lookup: () => Promise<unknown>;
  readonly end: () => void;
}

/** Holds a lookup until the test ends it: in a user, in nobody, or by a throw. */
export function held(ends: string | undefined | (() => never)): HeldLookup {
  const waiting = gate();
  return {
    lookup: () => waiting.wait().then(() => (typeof ends === 'function' ? ends() : ends)),
    end: waiting.release,
  };
}

/** A user of two agents, one that works at `k1` and one that waits at `k2`; its JSON-RPC ids count from 1. */
export interface HostedUser {
  readonly user: string;
  readonly works: HostedAgent;
  readonly waits: HostedAgent;
  /** The agent at `k1` says something. */
  says(text: string): Promise<HostedExchange>;
  /** It asks: the call is held, and the request's id is given beside it. */
  asks(question: string): Promise<{ readonly call: HostedExchange; readonly id: string }>;
  /** It waits for work at `k1`. */
  comesForWork(): Promise<HostedExchange>;
  /** It returns an assignment, with a note. */
  returns(id: string, notes: string): Promise<HostedExchange>;
  /** The app hands work to `k1`. */
  handed(code: string): Promise<ChannelAssignment>;
}

/** Makes a user, its two agents connected, the second in the loop. */
export async function hostedUser(world: HostedWorld, user: string): Promise<HostedUser> {
  const works = await world.connected(user, 'k1');
  const waits = await world.connected(user, 'k2');
  let count = 0;
  const next = () => {
    count += 1;
    return { rpcId: count };
  };
  await waits.wait(undefined, next());
  return {
    user,
    works,
    waits,
    says: (text) => works.call('say', { text }, next()),
    async asks(question) {
      const call = await works.call('ask', { question }, next());
      return { call, id: idsOpened(world, user).at(-1) ?? 'none was opened' };
    },
    comesForWork: () => works.wait(undefined, next()),
    returns: (id, notes) =>
      works.call('return_check', { assignment: id, result: { passed: true, notes } }, next()),
    handed: (code) => world.assign(user, 'k1', code),
  };
}

/** The ids of the requests a user's agents opened, in order. */
export function idsOpened(world: Pick<HostedWorld, 'told'>, user: string): string[] {
  return world.told
    .filter(({ line, record }) => line.startsWith('opened') && record.target.user === user)
    .map(({ record }) => (record as unknown as ChannelCall).id);
}

/** What a page is sent as the app is told a record: the same, its target the key alone. */
export function pageMessageOf({
  record,
}: ToldRecord): Exclude<ChannelServerMessage, ChannelMessage> {
  const { target, ...rest } = record;
  const page = { ...rest, target: { key: target.key } } as unknown;
  if ('kind' in rest) return { type: 'channel-call', call: page as ChannelCall };
  if ('by' in rest) return { type: 'channel-settled', ...(page as ChannelSettled) };
  if ('message' in rest) {
    return { type: 'channel-assignment', assignment: page as ChannelAssignment };
  }
  return { type: 'channel-presence', presence: page as ChannelPresence };
}

/** What a page of a user's is to be sent of all the app was told, in the order told. */
export function messagesFor(told: readonly ToldRecord[], user: string) {
  return told.filter(({ record }) => record.target.user === user).map(pageMessageOf);
}

/** The lists of a first message. */
export type Lists = Omit<ChannelMessage, 'type' | 'epoch' | 'at' | 'viewer'>;

const NONE: Lists = {
  pending: [],
  settled: [],
  assignments: [],
  assignmentsSettled: [],
  presence: [],
};

/**
 * Where a channel stands after messages, taken one after another as a page
 * takes them.
 *
 * @param messages - The live ones, in order.
 * @param from - Where it stood before them.
 */
export function standingAfter(messages: readonly ChannelServerMessage[], from = NONE): Lists {
  const pending = new Map(from.pending.map((each) => [each.id, each]));
  const open = new Map(from.assignments.map((each) => [each.id, each]));
  const present = new Map(from.presence.map((each) => [each.connection, each]));
  const settled = [...from.settled];
  const assignmentsSettled = [...from.assignmentsSettled];
  for (const message of messages) {
    if (message.type === 'channel-call') {
      const { call } = message;
      if (call.kind === 'request') pending.set(call.id, call as ChannelRequest);
    } else if (message.type === 'channel-settled') {
      const { type: _type, ...record } = message;
      pending.delete(record.id);
      settled.push(record);
    } else if (message.type === 'channel-assignment') {
      const { assignment } = message;
      if (assignment.state === 'queued' || assignment.state === 'taken') {
        open.set(assignment.id, assignment);
      } else {
        open.delete(assignment.id);
        assignmentsSettled.push(assignment);
      }
    } else if (message.type === 'channel-presence') {
      const { presence } = message;
      if (presence.state === 'absent') present.delete(presence.connection);
      else present.set(presence.connection, presence);
    }
  }
  return {
    pending: [...pending.values()],
    settled,
    assignments: [...open.values()],
    assignmentsSettled,
    presence: [...present.values()],
  };
}

/** The open requests of a user, read by a page of its own that comes and goes. */
export async function pendingOf(world: HostedWorld, user: string): Promise<string[]> {
  return (await firstOf(world, user)).pending.map(({ id }) => id);
}

/** What a page of a user's that comes now is told first. */
export async function firstOf(world: HostedWorld, user: string): Promise<ChannelMessage> {
  const page = await world.page(user);
  const { first } = page;
  page.leaves('closed');
  await settle();
  return first;
}

/** A refusal's body: its code and what it carries beside its message. */
export function refusalIn(body: unknown): Record<string, unknown> {
  const { error } = (body ?? {}) as { error?: Record<string, unknown> };
  expect(error?.name).toBe('CockpitError');
  const { name: _name, message: _message, ...rest } = error ?? {};
  return rest;
}
