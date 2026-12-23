import { request as httpRequest } from 'node:http';
import { expect, it } from 'vitest';
import { turn } from '../support/fake-api/index.ts';
import { HOSTED_TEXT } from '../support/hosted-numbers.ts';
import { type HostedTlsSite, TOKENS } from '../support/hosted-tls-site.ts';
import { workOf } from '../support/http-agent.ts';
import { textsOf } from './harness.ts';
import {
  asksForWork,
  MOVED_SOON,
  returnsWhatItWasGiven,
  startHostedRow,
  typesPrompt,
} from './hosted-harness.ts';

/**
 * The assignment loop of an agent across a network, as the pinned agent lives
 * it: a waiting call it moves to the background, and what ends one from the
 * site's side. The model is scripted; it reads an assignment's id in what it
 * is given, never from the test.
 */

it('237 — A waiting call the agent moved to the background brings an assignment all the same, by a notice in a turn of its own: the model returns it, once, and waits again, twice, no prompt typed between', async () => {
  const row = await startHostedRow({ variables: MOVED_SOON });
  const { agent, site, script, given } = row;
  await agent.setUp(site.commands, TOKENS.first);
  await row.remembersItsTools();
  const session = await row.connects();
  script(asksForWork, turn('Waiting 1.'));
  await typesPrompt(session, 'take assignments');

  for (const round of [1, 2]) {
    await row.waits(session, `Waiting ${round}.`);
    const told = given().length;
    script(returnsWhatItWasGiven, asksForWork, turn(`Waiting ${round + 1}.`));
    const { id } = await site.assign(`Claim ${round}.`);
    const returns = await row.done(id);

    expect(given()[told]).toContain('<task-notification>');
    expect(given()[told]).toContain(id);
    expect(returns).toHaveLength(1);
    expect(site.statesOf(id).map(({ state }) => state)).toEqual(['queued', 'taken', 'done']);
  }
  await row.waits(session, 'Waiting 3.');
  expect(textsOf(session, 'user').filter((text) => text === 'take assignments')).toHaveLength(1);
});

it("238 — The app's server restarted under a waiting agent: its closing alone ends the call, the model is told it failed, and its next call waits with the new server, which gives it work", async () => {
  const row = await startHostedRow({ variables: MOVED_SOON });
  const { agent, site, script, given } = row;
  await agent.setUp(site.commands, TOKENS.first);
  await row.remembersItsTools();
  const session = await row.connects();
  script(asksForWork, turn('Waiting.'));
  await typesPrompt(session, 'take assignments');
  await row.waits(session, 'Waiting.');
  const [before] = site.waitingCalls();

  let toldAt = Number.POSITIVE_INFINITY;
  script(
    () => {
      toldAt = Date.now();
      return asksForWork;
    },
    returnsWhatItWasGiven,
    asksForWork,
    turn('Waiting again.'),
  );
  await site.swap();
  await row.until(() => expect(site.presence()).toBe('waiting'));
  const [after] = site.waitingCalls();

  expect(given()[2]).toContain('<status>failed</status>');
  expect(after?.at).toBeGreaterThanOrEqual(toldAt);
  expect(after?.session).toBeDefined();
  expect(after?.session).not.toBe(before?.session);
  const { id } = await site.assign('Claim after the restart.');
  expect(await row.done(id)).toHaveLength(1);
  await row.waits(session, 'Waiting again.');
});

it("239 — Another agent takes the place: the older one's background call ends with a notice that says to stop and how to have the place back, whole, and the next assignment goes to the newer", async () => {
  const row = await startHostedRow({ variables: MOVED_SOON });
  const { agent, site, script, given } = row;
  await agent.setUp(site.commands, TOKENS.first);
  await row.remembersItsTools();
  const session = await row.connects();
  script(asksForWork, turn('Waiting.'), turn('I stopped.'));
  await typesPrompt(session, 'take assignments');
  await row.waits(session, 'Waiting.');
  const [older] = site.waitingCalls();
  const told = site.presences().length;

  const newer = site.anotherAgent();
  await newer.begin();
  const call = await newer.call('next_assignment');
  await row.until(() => expect(textsOf(session, 'assistant').at(-1)).toBe('I stopped.'));

  expect(given()[2]).toContain('<task-notification>');
  expect(given()[2]).toContain(HOSTED_TEXT.stop);
  expect(older?.endedAt).toBeDefined();
  expect(
    site
      .presences()
      .slice(told)
      .map(({ state }) => state),
  ).toEqual(['absent', 'waiting']);
  const { id } = await site.assign('Claim for the newer.');
  expect((await workOf(call)).id).toBe(id);
  expect(site.waitingCalls()).toEqual([]);
});

/** A request to another place of the same user's, whose body never ends: it counts while it is received. */
function receivedForever(site: HostedTlsSite): { drop(): void } {
  const sent = httpRequest({
    host: '127.0.0.1',
    port: site.plainPort,
    agent: false,
    method: 'POST',
    path: '/agent/go',
    headers: {
      authorization: `Bearer ${TOKENS.first}`,
      'content-type': 'application/json',
      'content-length': '200',
    },
  });
  sent.on('error', () => {});
  sent.write('{');
  return { drop: () => void sent.destroy() };
}

it('244 — Over the bound on open calls the call of the model is answered 429, the model is given what the site says of it, whole, and its next call waits on the same connection', async () => {
  const row = await startHostedRow({ callsPerUser: 2 });
  const { agent, site, script, given } = row;
  await agent.setUp(site.commands, TOKENS.first);
  await row.remembersItsTools();
  const session = await row.connects();
  const elsewhere = () => site.requests().filter(({ path }) => path === '/agent/go');
  const held = [receivedForever(site), receivedForever(site)];
  await row.until(() => expect(elsewhere()).toHaveLength(2));

  script(asksForWork, turn('Told.'));
  await typesPrompt(session, 'take assignments');
  await row.until(() => expect(textsOf(session, 'assistant')).toEqual(['Told.']));

  const [refused] = site.requests().filter(({ asks }) => asks === 'tools/call');
  expect.soft(refused?.status).toBe(429);
  expect(given()[1]).toContain(HOSTED_TEXT.tooManyCalls);

  for (const each of held) each.drop();
  await row.until(() =>
    expect(elsewhere().every(({ endedAt }) => endedAt !== undefined)).toBe(true),
  );
  script(asksForWork);
  await typesPrompt(session, 'take assignments again');
  await row.until(() => expect(site.presence()).toBe('waiting'));
  expect(site.waitingCalls().map((call) => call.session)).toEqual([refused?.session]);
});
