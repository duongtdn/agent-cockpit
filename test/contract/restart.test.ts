import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { z } from 'zod';
import { readInputBoxView } from '../../src/claude-code/screen-reading.ts';
import type { Job } from '../../src/server/index.ts';
import type { Session } from '../../src/shared/session.ts';
import { eventually } from '../support/eventually.ts';
import { heldTurn, toolUse, turn } from '../support/fake-api/index.ts';
import { PATIENCE } from '../support/patience.ts';
import { findTranscript } from '../support/transcript-files.ts';
import { agentWill, untilShown } from './asks-harness.ts';
import {
  type ContractCockpit,
  type HookPayload,
  SAID_KEY,
  sessionAfter,
  startContractCockpit,
} from './cockpit-harness.ts';
import { pressOnDialog } from './dialog-keys.ts';

/**
 * The pinned agent across a restart of the app's server: a cockpit closed
 * while its session goes on in tmux, then created anew on the same state
 * folder. What the agent keeps (the address and token it was launched
 * with, its transcript, its screen) is what the new cockpit finds the
 * session by, and its hooks reach the new listener.
 */

const keyed = z.object({ key: z.string() });

/** A job with no prompt: its session waits at `idle` for the person. */
const READY = {
  id: 'ready',
  title: 'Open a session',
  args: keyed,
  key: ({ key }: z.output<typeof keyed>) => key,
} satisfies Job<typeof keyed>;

const PERMISSION_DIALOG = 'Do you want to proceed?';

/** The session of the key, as the cockpit (the new one, after a restart) lists it now. */
function listed(cockpit: ContractCockpit, key = SAID_KEY): Session | undefined {
  return cockpit.cockpit.sessions.list().find((session) => session.key === key);
}

/** The entries of the transcript of the conversation the key's session was launched in. */
function transcriptOf(cockpit: ContractCockpit, key = SAID_KEY): Record<string, unknown>[] {
  const path = findTranscript(cockpit.configFolder, cockpit.conversationOf(key));
  if (path === undefined) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** Whether a transcript entry is the prompt, given by the person or the app. */
function isPrompt(entry: Record<string, unknown>, prompt: string): boolean {
  if (entry.type !== 'user') return false;
  const content = (entry.message as { content?: unknown } | undefined)?.content;
  if (typeof content === 'string') return content === prompt;
  return (
    Array.isArray(content) &&
    content.some((block: { type?: string; text?: string }) => block.text === prompt)
  );
}

/** Waits until the agent recorded the prompt, and gives the entry's time. */
function promptRecordedAt(cockpit: ContractCockpit, prompt: string): Promise<string> {
  return agentWill(cockpit, () => {
    const entry = transcriptOf(cockpit).find((each) => isPrompt(each, prompt));
    if (entry === undefined) throw new Error(`The transcript records no prompt ${prompt}.`);
    return entry.timestamp as string;
  });
}

/** The hooks the cockpit read from a point on, of the key's session. */
function hooksSince(cockpit: ContractCockpit, from: number, key = SAID_KEY): HookPayload[] {
  return cockpit.hooksRead
    .slice(from)
    .filter((request) => request.key === key)
    .map((request) => request.body as HookPayload);
}

it('200 — the pinned agent’s hooks reach a restarted cockpit: a busy session is listed busy since its prompt’s entry, its Stop read by the new cockpit, idle with the reply; a send is then taken', async () => {
  const cockpit = await startContractCockpit();
  cockpit.api.script(heldTurn(turn('First reply.')), turn('Second reply.'));
  await cockpit.say('the first prompt');
  const held = await cockpit.api.heldRequest();
  await cockpit.sessionIn(SAID_KEY, 'busy');
  const promptAt = await promptRecordedAt(cockpit, 'the first prompt');

  await cockpit.restart();
  const hooksFrom = cockpit.hooksRead.length;
  const from = cockpit.timeline.length;

  expect(listed(cockpit)).toMatchObject({ state: 'busy', since: promptAt });
  held.release();
  const idle = await sessionAfter(cockpit, 'idle', from);
  expect(idle).toMatchObject({ lastMessage: 'First reply.' });
  expect(hooksSince(cockpit, hooksFrom).map((hook) => hook.hook_event_name)).toContain('Stop');
  const sentFrom = cockpit.timeline.length;
  const sent = await cockpit.send(SAID_KEY, 'the second prompt');
  expect(sent).toEqual({ action: 'sent', state: expect.stringMatching(/^(busy|idle)$/) });
  expect(await sessionAfter(cockpit, 'idle', sentFrom)).toMatchObject({
    lastMessage: 'Second reply.',
  });
});

it('201 — a session launched with no prompt, its input box shown, is idle after a restart; a run with a prompt on its key is then sent and taken', async () => {
  const cockpit = await startContractCockpit({ jobs: [READY as unknown as Job] });
  cockpit.api.script(turn('Ready now.'));
  await cockpit.run(READY.id, { key: SAID_KEY });
  await cockpit.sessionIn(SAID_KEY, 'idle');
  const session = cockpit.terminal(SAID_KEY);
  await eventually(
    async () => expect(readInputBoxView(await session.screen())).toBeDefined(),
    undefined,
    PATIENCE.agentStep,
  );

  await cockpit.restart();
  const from = cockpit.timeline.length;

  expect(listed(cockpit)).toMatchObject({ state: 'idle' });
  const ran = await cockpit.say('now the prompt');
  expect(ran).toEqual({ action: 'sent', state: expect.stringMatching(/^(busy|idle)$/) });
  expect(await sessionAfter(cockpit, 'idle', from)).toMatchObject({ lastMessage: 'Ready now.' });
});

it('209 — an ask held when the cockpit closes: the agent shows its dialog; after the restart the session waits in the terminal on no listed ask; Enter on its first option brings its PostToolUse to the new cockpit, then idle', async () => {
  const cockpit = await startContractCockpit();
  cockpit.api.script(
    turn(toolUse('Bash', { command: 'touch after.txt', description: 'Run touch after.txt' })),
    turn('Done.'),
  );
  await cockpit.say('make the file');
  await cockpit.sessionIn(SAID_KEY, 'waiting');
  const session = cockpit.terminal(SAID_KEY);
  await untilShown(session, PERMISSION_DIALOG);

  await cockpit.restart();
  const hooksFrom = cockpit.hooksRead.length;
  const from = cockpit.timeline.length;

  expect(listed(cockpit)).toMatchObject({ state: 'waiting', pending: [{ kind: 'terminal' }] });
  const [pending] = (listed(cockpit) as Extract<Session, { state: 'waiting' }>).pending;
  expect(pending).not.toHaveProperty('id');
  await untilShown(session, PERMISSION_DIALOG);
  await pressOnDialog(session, 'Enter', (screen) => !screen?.includes(PERMISSION_DIALOG));
  const ran = await agentWill(cockpit, () => {
    const hook = hooksSince(cockpit, hooksFrom).find(
      (payload) => payload.hook_event_name === 'PostToolUse',
    );
    if (hook === undefined) throw new Error('Waited for PostToolUse at the new cockpit.');
    return hook;
  });
  expect(ran).toMatchObject({ tool_name: 'Bash', tool_input: { command: 'touch after.txt' } });
  expect(await sessionAfter(cockpit, 'idle', from)).toMatchObject({ lastMessage: 'Done.' });
});

it('210 — an interrupt of a busy session the restarted cockpit found: interrupted, the session idle', async () => {
  const cockpit = await startContractCockpit();
  cockpit.api.script(heldTurn(turn('Thinking it over.')));
  await cockpit.say('think it over');
  await cockpit.api.heldRequest();
  await cockpit.sessionIn(SAID_KEY, 'busy');
  await promptRecordedAt(cockpit, 'think it over');

  await cockpit.restart();

  expect(listed(cockpit)).toMatchObject({ state: 'busy' });
  expect(await cockpit.interrupt(SAID_KEY)).toEqual({ action: 'interrupted', state: 'idle' });
  expect(listed(cockpit)).toMatchObject({ state: 'idle' });
});
