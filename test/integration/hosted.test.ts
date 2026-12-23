import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import { text } from 'node:stream/consumers';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agentFastify, cockpitFastify } from '../../src/fastify/index.ts';
import {
  type ChannelAssignment,
  createHostedCockpit,
  type HostedCockpit,
  type HostedCockpitOptions,
  type HostedPlace,
} from '../../src/hosted/index.ts';
import { QUEST, toolError } from '../support/channel-client.ts';
import { eventually } from '../support/eventually.ts';
import { HOSTED, HOSTED_TEXT } from '../support/hosted-numbers.ts';
import { SITE } from '../support/hosted-pages.ts';
import { idsOpened, messagesFor } from '../support/hosted-users.ts';
import type { ToldRecord } from '../support/hosted-world.ts';
import { HttpAgent, type OpenCall, resultOf, workOf } from '../support/http-agent.ts';
import { HttpPage } from '../support/http-page.ts';

// A hosted cockpit behind an app's own server, `node:http` or Fastify, as its users' agents and
// pages reach it: real connections, one held for each call that waits and for each page that
// follows, others beside them for all else.

const MOUNT = '/agent';
const PAGES_MOUNT = '/cockpit';
/** What a machine may keep of a stream nobody reads, both sockets' buffers together. */
const BUFFERED_BYTES = 16 * 1024 * 1024;
const USERS = new Map([
  ['token-of-ann', 'ann'],
  ['token-of-bob', 'bob'],
]);

let server: Server;
let port: number;
let cockpit: HostedCockpit<typeof QUEST>;
let told: (ChannelAssignment<'check', unknown, unknown> & HostedPlace)[];
let presences: string[];
/** Every record the app was told, in order. */
let records: ToldRecord[];
let failures: Error[];
/** Whether the app reads each body itself before it hands the request over. */
let parsesFirst: boolean;

beforeEach(async () => {
  told = [];
  presences = [];
  records = [];
  failures = [];
  parsesFirst = false;
  cockpit = newCockpit();
  cockpit.channel.followAssignments('check', (assignment) => told.push(assignment));
  cockpit.channel.followPresence(({ state, target }) =>
    presences.push(`${state} ${target.user}/${target.key}`),
  );
  cockpit.on('error', (error) => failures.push(error));
  server = createServer(async (request, response) => {
    const url = request.url ?? '/';
    if (url.startsWith(`${PAGES_MOUNT}/`)) {
      request.url = url.slice(PAGES_MOUNT.length);
      return cockpit.handle(request, response);
    }
    if (!url.startsWith(`${MOUNT}/`)) return void response.writeHead(418).end();
    request.url = url.slice(MOUNT.length);
    if (parsesFirst) await text(request);
    cockpit.handleAgent(request, response);
  });
  server.on('upgrade', (request, socket, head) => {
    request.url = request.url?.slice(PAGES_MOUNT.length);
    cockpit.upgrade(request, socket, head);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  port = (server.address() as AddressInfo).port;
});

afterEach(async () => {
  await cockpit.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

/** A cockpit whose users are known by a token and by a cookie, all it tells kept. */
function newCockpit(limits: HostedCockpitOptions<typeof QUEST>['limits'] = {}) {
  const made = createHostedCockpit({
    name: 'quest',
    channel: QUEST,
    authenticate: async (token) => USERS.get(token),
    browserUser: async ({ headers }) => /^session=of-(\w+)$/.exec(headers.cookie ?? '')?.[1],
    origins: [SITE],
    limits,
  });
  const keep = (record: HostedPlace, line = '') => void records.push({ line, record });
  made.channel.follow(
    'ask',
    (request) => keep(request, 'opened'),
    (settled) => keep(settled),
  );
  made.channel.followAssignments('check', (assignment) => keep(assignment));
  made.channel.followPresence((presence) => keep(presence));
  return made;
}

/** A page of a user's. */
const pageOf = (user: string): HttpPage => new HttpPage(port, PAGES_MOUNT, `session=of-${user}`);

/** The id of the request a user's agent opened last. */
const askedBy = (user: string): string => idsOpened({ told: records }, user).at(-1) ?? 'none';

/** An agent of a user's, at one of their keys. */
const agentOf = (user: string, key: string): HttpAgent =>
  new HttpAgent(port, `${MOUNT}/${key}`, `token-of-${user}`);

describe('agents of an app’s users, over real connections', () => {
  it('each wait, answer their pings beside the call, and return their own work, whoever shares a key or a user', async () => {
    const places = [
      ['ann', 'k1'],
      ['bob', 'k1'],
      ['ann', 'k2'],
    ] as const;
    const agents = places.map(([user, key]) => ({ user, key, agent: agentOf(user, key) }));
    for (const { agent } of agents) expect(await agent.begin()).toBe(200);
    const waiting = await Promise.all(agents.map(({ agent }) => agent.call('next_assignment')));
    await eventually(() => expect(presences).toHaveLength(3));

    for (const { user, key } of agents) {
      await cockpit.channel.assign({ user, key }, 'check', { code: `for ${user}/${key}` });
    }
    for (const [index, { user, key, agent }] of agents.entries()) {
      const call = waiting[index] as OpenCall;
      const work = await workOf(call);
      expect(work.input.code).toBe(`for ${user}/${key}`);
      expect(call.pings()).toBeGreaterThanOrEqual(1);
      await resultOf(
        await agent.call('return_check', {
          assignment: work.id,
          result: { passed: true, notes: `by ${user}/${key}` },
        }),
      );
    }

    const done = told.flatMap((each) =>
      each.state === 'done' ? [{ target: each.target, output: each.output }] : [],
    );
    expect(done).toEqual(
      places.map(([user, key]) => ({
        target: { user, key },
        output: { passed: true, notes: `by ${user}/${key}` },
      })),
    );
    for (const { agent } of agents) {
      expect(agent.answered.length).toBeGreaterThanOrEqual(1);
      expect(new Set(agent.answered)).toEqual(new Set([202]));
    }
    expect(failures).toEqual([]);
  });
});

describe('pages of an app’s users, over real connections', () => {
  it('are each told their own user’s and that alone, whole, and answer their own agent, not another’s', async () => {
    const [ann, bob] = [agentOf('ann', 'k1'), agentOf('bob', 'k1')];
    for (const agent of [ann, bob]) expect(await agent.begin()).toBe(200);
    const early = { ann: await pageOf('ann').follow(), bob: await pageOf('bob').follow() };
    const anns = await ann.call('ask', { question: 'Which, Ann?' });
    const bobs = await bob.call('ask', { question: 'Which, Bob?' });
    await eventually(() => expect(records).toHaveLength(2));
    const late = { ann: await pageOf('ann').follow(), bob: await pageOf('bob').follow() };

    expect(await pageOf('bob').answer(askedBy('ann'), { answer: 'Mine.' })).toEqual([
      404,
      'unknown-id',
    ]);
    expect(await pageOf('ann').answer(askedBy('ann'), { answer: 'This one.' })).toEqual([
      204,
      undefined,
    ]);

    expect(await resultOf(anns)).toMatchObject({ content: [{ text: '{"answer":"This one."}' }] });
    await eventually(() => expect(early.ann.messages).toHaveLength(3));
    for (const user of ['ann', 'bob'] as const) {
      const own = messagesFor(records, user);
      expect(early[user].messages.slice(1)).toEqual(own);
      expect(early[user].messages[0]).toMatchObject({ type: 'channel', pending: [] });
      const [asked, ...after] = own;
      const pending = asked?.type === 'channel-call' ? [asked.call] : [];
      expect(late[user].messages[0]).toMatchObject({ type: 'channel', pending });
      expect(late[user].messages.slice(1)).toEqual(after);
    }
    expect(bobs.result()).toBeUndefined();
    expect(failures).toEqual([]);
    for (const { leave } of [...Object.values(early), ...Object.values(late)]) leave();
  });
});

describe('a hosted cockpit mounted on Fastify, both its sides', () => {
  /** More than Fastify reads of a body by itself, and less than the cockpit does here. */
  const LARGE_BYTES = 1.5 * 1024 * 1024;
  const CALL_BYTES = 2 * 1024 * 1024;

  it('serves an agent and a page, no body of theirs read by Fastify, and leaves the app its own routes', async () => {
    await cockpit.close();
    cockpit = newCockpit({ callBytes: CALL_BYTES });
    cockpit.on('error', (error) => failures.push(error));
    const app = Fastify();
    app.post('/echo', async (request) => ({ echoed: request.body }));
    await app.register(cockpitFastify(cockpit), { prefix: PAGES_MOUNT });
    await app.register(agentFastify(cockpit), { prefix: MOUNT });
    await app.listen({ port: 0, host: '127.0.0.1' });
    port = (app.server.address() as AddressInfo).port;
    try {
      const agent = agentOf('ann', 'k1');
      expect(await agentOf('ann', 'k1').begin(CALL_BYTES + 1)).toBe(413);
      expect(await agent.begin(LARGE_BYTES)).toBe(200);
      const page = await pageOf('ann').follow();
      const call = await agent.call('ask', { question: 'Which?' });
      await eventually(() => expect(page.messages).toHaveLength(2));

      expect(await pageOf('ann').answer(askedBy('ann'), { answer: 'This one.' })).toEqual([
        204,
        undefined,
      ]);
      expect(await resultOf(call)).toMatchObject({
        content: [{ text: '{"answer":"This one."}' }],
      });
      const waits = await agent.call('next_assignment');
      await cockpit.channel.assign({ user: 'ann', key: 'k1' }, 'check', { code: 'x' });
      expect((await workOf(waits)).input.code).toBe('x');

      const echo = await fetch(`http://127.0.0.1:${port}/echo`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"a":1}',
      });
      expect(await echo.json()).toEqual({ echoed: { a: 1 } });
      expect(failures).toEqual([]);
      page.leave();
    } finally {
      await cockpit.close();
      app.server.closeAllConnections();
      await app.close();
    }
  });
});

describe('a body with no end', () => {
  /** Sends one until its connection ends, `most` at most: a connection open still by then fails the test. */
  async function sendWithNoEnd(): Promise<{ answer: string; sent: number; most: number }> {
    const socket = connect(port, '127.0.0.1');
    await once(socket, 'connect');
    let answer = '';
    let closed = false;
    socket.on('data', (chunk) => {
      answer += chunk.toString('latin1');
    });
    socket.on('error', () => {});
    socket.on('close', () => {
      closed = true;
    });
    const head = [
      `POST ${MOUNT}/k1 HTTP/1.1`,
      'Host: 127.0.0.1',
      'Authorization: Bearer token-of-ann',
      'Content-Type: application/json',
      'Transfer-Encoding: chunked',
    ];
    socket.write(`${head.join('\r\n')}\r\n\r\n`);

    const chunk = `10000\r\n${' '.repeat(0x10000)}\r\n`;
    let sent = 0;
    const most = HOSTED.bodyBytes + BUFFERED_BYTES;
    const send = () => {
      while (!socket.destroyed && sent <= most) {
        sent += 0x10000;
        if (!socket.write(chunk)) return void socket.once('drain', send);
      }
    };
    send();

    await eventually(() => expect(closed).toBe(true));
    return { answer, sent, most };
  }

  it('is answered 413 and cut, little more of it sent than the limit; the next request is served', async () => {
    const { answer, sent, most } = await sendWithNoEnd();

    expect(answer).toMatch(/^HTTP\/1\.1 413 /);
    expect(answer.toLowerCase()).toContain('connection: close');
    expect(sent).toBeLessThanOrEqual(most);
    expect(await agentOf('ann', 'k1').begin()).toBe(200);
  });

  it('has its connection ended by a closed cockpit too', async () => {
    await cockpit.close();

    const { sent, most } = await sendWithNoEnd();

    expect(sent).toBeLessThanOrEqual(most);
  });
});

describe('a handler mounted behind a body parser', () => {
  it('answers 500 at once and tells the app why', async () => {
    parsesFirst = true;

    expect(await agentOf('ann', 'k1').begin()).toBe(500);
    expect(failures.map(({ message }) => message)).toEqual([
      expect.stringContaining('ahead of any body parser'),
    ]);
  });
});

describe('an agent whose connection is gone as it waits', () => {
  it('is told absent, and its place is an older agent’s to take', async () => {
    const [older, newer] = [agentOf('ann', 'k1'), agentOf('ann', 'k1')];
    await older.begin();
    await newer.begin();
    const olders = await older.call('next_assignment');
    await eventually(() => expect(presences).toEqual(['waiting ann/k1']));
    const newers = await newer.call('next_assignment');
    expect(await resultOf(olders)).toEqual(toolError(HOSTED_TEXT.stop));

    const from = presences.length;
    newers.destroy();
    await eventually(() => expect(presences.slice(from)).toEqual(['absent ann/k1']));
    const again = await older.call('next_assignment');
    await cockpit.channel.assign({ user: 'ann', key: 'k1' }, 'check', { code: 'for the older' });

    expect((await workOf(again)).input.code).toBe('for the older');
  });
});
