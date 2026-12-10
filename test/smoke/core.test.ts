import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { z } from 'zod';
import { askAt, askingCockpit, settlementOf, turnEnded } from '../contract/asks-harness.ts';
import { SAID_KEY, startContractCockpit } from '../contract/cockpit-harness.ts';
import { toolUse, turn } from '../support/fake-api/index.ts';

/**
 * CI's sanity check: the cockpit's main journeys, once each, on the pinned
 * agent against the scripted API. Each waits only for effects the cockpit
 * reports, with nothing set on the agent's timing: no key raced against a
 * dialog, no Esc at a chosen moment. The behaviors in detail are the
 * regression suites', run before a push (`pnpm check`).
 */

it('runs a job: the session starts with its prompt and goes idle with the answer; a send is answered in the same conversation; end ends it; a run resumes it', async () => {
  const cockpit = await startContractCockpit();
  cockpit.api.script(turn('The first answer.'), turn('The second answer.'), turn('The third.'));

  const started = await cockpit.say('the first prompt');
  await turnEnded(cockpit, 'The first answer.');
  const conversation = cockpit.conversationOf(SAID_KEY);
  const sent = await cockpit.send(SAID_KEY, 'the second prompt');
  await turnEnded(cockpit, 'The second answer.');
  const ended = await cockpit.end(SAID_KEY);
  const endedSession = await cockpit.sessionIn(SAID_KEY, 'ended');
  const resumed = await cockpit.say('the third prompt');
  await turnEnded(cockpit, 'The third.');

  expect(started).toMatchObject({ action: 'started' });
  expect(sent).toMatchObject({ action: 'sent' });
  expect(ended).toMatchObject({ action: 'ended' });
  expect(endedSession).toMatchObject({ state: 'ended', reason: 'app', canResume: true });
  expect(resumed).toMatchObject({ action: 'resumed' });
  expect(cockpit.conversationOf(SAID_KEY)).toBe(conversation);
});

it("offers the agent's permission ask to the app: the app's allow runs the call and the turn goes on", async () => {
  const asking = await askingCockpit();
  const { cockpit } = asking;
  const command = 'touch allowed.txt';
  cockpit.api.script(
    turn(toolUse('Bash', { command, description: `Run ${command}` })),
    turn('Done.'),
  );

  await cockpit.say('make the file');
  const ask = await askAt(asking, 0);
  await cockpit.cockpit.asks.answer(ask.id, { allow: true });
  await turnEnded(cockpit, 'Done.');

  expect(ask).toMatchObject({ tool: 'Bash', answerable: 'app' });
  expect(await settlementOf(asking, ask.id)).toMatchObject({ by: 'app' });
  expect(existsSync(join(cockpit.workFolder, 'allowed.txt'))).toBe(true);
});

it('makes a one-shot call with an output schema: the value fits it', async () => {
  const cockpit = await startContractCockpit({ api: { isSideRequest: () => false } });
  cockpit.api.script(turn(toolUse('StructuredOutput', { translation: 'Chào' })));

  const result = await cockpit.cockpit.oneShot('Translate "hello".', {
    model: 'haiku',
    output: z.object({ translation: z.string() }),
  });

  expect(result.result).toEqual({ translation: 'Chào' });
});
