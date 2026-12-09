/**
 * @module-tag agent
 * These rows run the pinned agent alone, no code of the cockpit's: its
 * behavior, checked when the pin moves and before a push, not by CI's gate.
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { toolUse, turn } from '../support/fake-api/index.ts';
import { conversationTexts, startContractAgent, userTexts } from './harness.ts';

it('1 — SessionStart arrives as a command hook, not as an HTTP hook', async () => {
  const agent = await startContractAgent();
  agent.api.script(turn('Hello.'));

  const session = await agent.startNew({ prompt: 'hello' });
  const start = await agent.hook('SessionStart');
  // The turn's HTTP hooks came after the start: an HTTP SessionStart would have come before them.
  const stop = await agent.hook('Stop');

  expect(start.via).toBe('command');
  expect(start.payload).toMatchObject({
    hook_event_name: 'SessionStart',
    source: 'startup',
    session_id: session.id,
  });
  expect(stop.via).toBe('http');
  expect(
    agent.hooks.received.filter((hook) => hook.event === 'SessionStart').map((hook) => hook.via),
  ).toEqual(['command']);
});

it('2 — A prompt given on the command line is submitted without keys, for a new and a resumed session', async () => {
  const agent = await startContractAgent();
  agent.api.script(turn('First answer.'), turn('Second answer.'));

  const session = await agent.startNew({ prompt: 'the prompt of a new session' });
  const first = await agent.hook('UserPromptSubmit');
  await agent.hook('Stop');
  await agent.end(session, 'SIGTERM');
  await agent.resume(session.id, { prompt: 'the prompt of a resumed session' });
  const second = await agent.hook('UserPromptSubmit');
  await agent.hook('Stop');

  expect(first.payload.prompt).toBe('the prompt of a new session');
  expect(second.payload.prompt).toBe('the prompt of a resumed session');
  agent.api.assertScriptUsedUp();
});

it('3 — --resume <uuid> keeps the session id and the conversation', async () => {
  const agent = await startContractAgent();
  agent.api.script(turn('The earlier answer.'), turn('The later answer.'));
  const session = await agent.startNew({ prompt: 'the earlier prompt' });
  await agent.hook('SessionStart');
  await agent.hook('Stop');
  await agent.end(session, 'SIGTERM');

  const resumed = await agent.resume(session.id, { prompt: 'the later prompt' });
  const start = await agent.hook('SessionStart');
  await agent.hook('Stop');

  expect(start.payload).toMatchObject({ source: 'resume', session_id: session.id });
  // The agent adds texts of its own around what was said; the conversation is these, in order.
  const said = ['the earlier prompt', 'The earlier answer.', 'the later prompt'];
  const texts = conversationTexts(
    await agent.waitFor('the second conversation request', agent.api.conversationRequest(2)),
  );
  expect(texts.filter((text) => said.includes(text))).toEqual(said);
  // The agent writes its transcript a moment behind its hooks: the prompt may follow the Stop.
  await agent.eventually(() =>
    expect(userTexts(resumed)).toEqual(['the earlier prompt', 'the later prompt']),
  );
});

it('38 — --resume finds a conversation from another folder, and the agent then works in the folder it was launched in', async () => {
  const agent = await startContractAgent();
  agent.api.script(
    turn('The earlier answer.'),
    turn(toolUse('Bash', { command: 'pwd > where.txt', description: 'Say where it runs' })),
    turn('Done.'),
  );
  const session = await agent.startNew({ prompt: 'the earlier prompt' });
  await agent.hook('SessionStart');
  await agent.hook('UserPromptSubmit');
  await agent.hook('Stop');
  await agent.end(session, 'SIGTERM');
  const elsewhere = join(agent.workFolder, 'elsewhere');
  mkdirSync(elsewhere);

  await agent.resume(session.id, { prompt: 'say where you run', folder: elsewhere });
  const start = await agent.hook('SessionStart');
  const submitted = await agent.hook('UserPromptSubmit');
  await agent.hook('Stop');
  const texts = conversationTexts(
    await agent.waitFor('the second conversation request', agent.api.conversationRequest(2)),
  );

  expect(start.payload).toMatchObject({ source: 'resume', session_id: session.id, cwd: elsewhere });
  expect(submitted.payload).toMatchObject({ session_id: session.id, cwd: elsewhere });
  expect(texts).toContain('the earlier prompt');
  expect(readFileSync(join(elsewhere, 'where.txt'), 'utf8')).toBe(`${elsewhere}\n`);
});
