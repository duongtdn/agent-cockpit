import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { toolUse, turn } from '../support/fake-api/index.ts';
import { TOKENS } from '../support/hosted-tls-site.ts';
import { PATIENCE } from '../support/patience.ts';
import {
  anyInterruption,
  goneOf,
  permission,
  pressOnDialog,
  typeRole,
  untilRecorded,
  untilShows,
} from './dialog-keys.ts';
import {
  asksForWork,
  MOVED_SOON,
  modeOfTheFirstPrompt,
  returnsWhatItWasGiven,
  startHostedRow,
  typesPrompt,
} from './hosted-harness.ts';

/**
 * What an agent a user starts asks its person, and what the site asks it: the
 * agent asks before the site's tool and before the machine's, and answers the
 * cockpit that asks whether it is still there.
 */

it('240 — Within an assignment, a command still asks in the terminal, and does not run before an answer, nor after an Esc', async () => {
  const row = await startHostedRow();
  const { agent, site, script } = row;
  await agent.setUp(site.commands, TOKENS.first);
  // Only the machine's own tool is left to ask about.
  await row.remembersItsTools();
  const session = await row.connects();
  const made = join(agent.workFolder, 'made');
  script(asksForWork, turn(toolUse('Bash', { command: 'touch made', description: 'Make a file' })));
  await typesPrompt(session, 'take assignments');
  expect(await modeOfTheFirstPrompt(session)).toBe('default');
  await row.until(() => expect(site.presence()).toBe('waiting'));

  const { id } = await site.assign('Claim that needs a file.');
  await untilShows(session, permission, undefined, row.until);

  expect(existsSync(made)).toBe(false);
  expect(site.presence()).toBe('working');
  await pressOnDialog(session, 'Escape', goneOf(permission));
  await untilRecorded(session, anyInterruption);
  expect(existsSync(made)).toBe(false);
  expect(site.statesOf(id).map(({ state }) => state)).toEqual(['queued', 'taken']);
});

it("241 — The site's waiting tool asks the person at its first call: until their Yes the site has no call and the place is absent, then it waits", async () => {
  const row = await startHostedRow();
  const { agent, site, script } = row;
  await agent.setUp(site.commands, TOKENS.first);
  const session = await row.connects();
  script(asksForWork);
  await typesPrompt(session, 'take assignments');
  expect(await modeOfTheFirstPrompt(session)).toBe('default');

  await untilShows(session, permission, undefined, row.until);
  const asked = site.requests().map(({ asks }) => asks);
  expect(asked).toContain('tools/list');
  expect(asked).not.toContain('tools/call');
  expect(site.presence()).toBe('absent');

  await typeRole(session, permission, 'yes');
  await row.until(() => expect(site.presence()).toBe('waiting'));
  expect(site.waitingCalls()).toHaveLength(1);
});

it('242 — A call held in the background answers the site’s pings, on its own connection: after a whole beat it is still the same call, and an assignment is taken at once, and done', {
  timeout: PATIENCE.longContractTest,
}, async () => {
  const row = await startHostedRow({ variables: MOVED_SOON });
  const { agent, site, script } = row;
  await agent.setUp(site.commands, TOKENS.first);
  await row.remembersItsTools();
  const session = await row.connects();
  script(asksForWork, turn('Waiting.'));
  await typesPrompt(session, 'take assignments');
  await row.waits(session, 'Waiting.');
  const [held] = site.waitingCalls();

  // The first ping goes out as the call is held: only the second shows that it is held through a beat.
  await row.until(() => expect(held?.pings[1]?.answeredBy).toBeDefined(), PATIENCE.hostedBeat);
  expect(held?.pings[1]?.answeredBy?.session).toBe(held?.session);
  expect(site.waitingCalls()).toEqual([held]);

  script(returnsWhatItWasGiven, asksForWork, turn('Waiting again.'));
  const { id } = await site.assign('Claim after a while.');
  await row.until(() => expect(site.statesOf(id).map(({ state }) => state)).toContain('taken'));
  expect(await row.done(id)).toHaveLength(1);
  await row.waits(session, 'Waiting again.');
});
