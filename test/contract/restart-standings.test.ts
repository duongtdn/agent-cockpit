import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { claudeCode } from '../../src/claude-code/index.ts';
import type {
  AgentStanding,
  Conversation,
  OpenCall,
  RecordStanding,
} from '../../src/server/driver.ts';
import { heldTurn, TEXT_WRITTEN, toolUse, turn } from '../support/fake-api/index.ts';
import type { AgentSession, TranscriptEntry } from '../support/real-agent/runner.ts';
import { findTranscript } from '../support/transcript-files.ts';
import { anyInterruption, isRecordOf, permission, untilShows } from './dialog-keys.ts';
import {
  type ContractAgent,
  sameText,
  spinnerRow,
  startContractAgent,
  submitInputBox,
  submitPrompt,
} from './harness.ts';

/**
 * Where the pinned agent stands, by its own record and its screen, in each
 * state a cockpit started again under a live session may find it in: the
 * driver's reading of the record (`readStanding`) and its sign that the
 * agent waits for a prompt (`readyForAPrompt`), on the agent's own files
 * and drawing.
 */

const driver = claudeCode();

/** The conversation a session works in, as the cockpit gives it to the driver. */
function conversationOf(agent: ContractAgent, session: AgentSession): Conversation {
  return {
    conversationId: session.id,
    directory: agent.workFolder,
    environment: { HOME: join(agent.root, 'home'), CLAUDE_CONFIG_DIR: join(agent.root, 'config') },
  };
}

/** Where the session's agent stands since a launch, by the driver's reading of its record. */
function standingOf(
  agent: ContractAgent,
  session: AgentSession,
  since?: string,
): Promise<RecordStanding> {
  return driver.readStanding(conversationOf(agent, session), since === undefined ? {} : { since });
}

/** The time the agent recorded an entry at, as the driver gives times. */
function timeOf(entry: TranscriptEntry | undefined): string {
  if (typeof entry?.timestamp !== 'string') throw new Error('The entry says no time.');
  return new Date(entry.timestamp).toISOString();
}

/** The session's last entry that a test tells. */
function lastEntry(
  session: AgentSession,
  test: (entry: TranscriptEntry) => boolean,
): TranscriptEntry | undefined {
  return session.transcript().findLast(test);
}

const isPromptEntry = (entry: TranscriptEntry) =>
  entry.type === 'user' && entry.promptSource !== undefined;

const isTurnEnd = (entry: TranscriptEntry) =>
  entry.type === 'system' && entry.subtype === 'stop_hook_summary';

/** The blocks of an entry's message, when its content is a list of them. */
function blocksOf(entry: TranscriptEntry): Record<string, unknown>[] {
  const content = (entry.message as { content?: unknown } | undefined)?.content;
  return Array.isArray(content) ? (content as Record<string, unknown>[]) : [];
}

const isCallOf = (tool: string) => (entry: TranscriptEntry) =>
  entry.type === 'assistant' && blocksOf(entry).some((block) => block.name === tool);

const isMarker = (entry: TranscriptEntry) =>
  blocksOf(entry).some((block) => isRecordOf(block.text as string, anyInterruption));

/** The open call a `tool_use` entry records, as the driver tells it. */
function openCallOf(entry: TranscriptEntry | undefined): OpenCall {
  const block = blocksOf(entry ?? {}).find((each) => each.type === 'tool_use');
  return {
    ref: String(block?.id),
    tool: String(block?.name),
    input: block?.input as OpenCall['input'],
    at: timeOf(entry),
  };
}

/** Checks the standing read, and that its offset ends a whole line the record holds. */
async function expectStanding(
  agent: ContractAgent,
  session: AgentSession,
  since: string | undefined,
  standing: AgentStanding,
): Promise<void> {
  const read = await standingOf(agent, session, since);
  const transcript = findTranscript(join(agent.root, 'config'), session.id) as string;
  const written = readFileSync(transcript);

  expect({ tasks: read.tasks, standing: read.standing }).toEqual({ tasks: [], standing });
  expect(read.offset).toBeGreaterThan(0);
  expect(read.offset).toBeLessThanOrEqual(written.length);
  expect(written[read.offset - 1]).toBe(0x0a);
}

/** Waits until the session's turn is over in its record: its end and its duration written. */
async function turnRecorded(agent: ContractAgent, session: AgentSession): Promise<void> {
  await agent.eventually(() =>
    expect(lastEntry(session, (entry) => entry.subtype === 'turn_duration')).toBeDefined(),
  );
}

/** A session at a permission dialog of a `Bash` call, which no hook holds. */
async function atAPermissionDialog(): Promise<{ agent: ContractAgent; session: AgentSession }> {
  const agent = await startContractAgent({ permissions: {} });
  agent.api.script(turn(toolUse('Bash', { command: 'touch made', description: 'Make a file' })));
  const session = await agent.startNew({ prompt: 'make' });
  await agent.hook('PermissionRequest');
  await untilShows(session, permission, undefined, agent.eventually);
  await agent.eventually(() => expect(lastEntry(session, isCallOf('Bash'))).toBeDefined());
  return { agent, session };
}

async function readyWhenLaunchedWithNoPrompt(): Promise<void> {
  const agent = await startContractAgent();
  const session = await agent.startNew();
  await agent.hook('SessionStart');

  await agent.eventually(async () =>
    expect(driver.screenStateSigns.readyForAPrompt(await session.screen())).toBe(true),
  );
}

async function notReadyWhileATurnIsHeld(): Promise<void> {
  const agent = await startContractAgent();
  agent.api.script(heldTurn(turn('Later.')));
  const session = await agent.startNew({ prompt: 'think' });
  const held = await agent.waitFor('the request the API holds', agent.api.heldRequest());
  const screen = await agent.eventually(async () => {
    const shown = await session.screen();
    expect(spinnerRow(shown)).toBeDefined();
    return shown;
  });

  expect(driver.screenStateSigns.readyForAPrompt(screen)).toBe(false);
  held.release();
  await agent.hook('Stop');
}

async function notReadyWhileACompactionIsHeld(): Promise<void> {
  const agent = await startContractAgent();
  // A turn to compact, then the compaction's first request, held until the Esc.
  agent.api.script(turn('Something to compact.'), heldTurn());
  const session = await agent.startNew({ prompt: 'say one line' });
  await turnRecorded(agent, session);
  await session.type('/compact');
  await submitInputBox(agent, session, (box) => sameText(box, '/compact'), 'PreCompact');
  const held = await agent.waitFor('the request the API holds', agent.api.heldRequest());
  const screen = await agent.eventually(async () => {
    const shown = await session.screen();
    expect(spinnerRow(shown)).toBeDefined();
    return shown;
  });

  expect(driver.screenStateSigns.readyForAPrompt(screen)).toBe(false);
  await session.press('Escape');
  await agent.waitFor('the end of the hold', held.ended);
}

async function notReadyAtAPermissionDialog(): Promise<void> {
  const { session } = await atAPermissionDialog();

  expect(driver.screenStateSigns.readyForAPrompt(await session.screen())).toBe(false);
}

it(
  '202 — readyForAPrompt reads the pinned agent waiting for a prompt on a session launched with none',
  readyWhenLaunchedWithNoPrompt,
);

it(
  '202 — readyForAPrompt does not read the pinned agent ready while a turn is held',
  notReadyWhileATurnIsHeld,
);

it(
  '202 — readyForAPrompt does not read the pinned agent ready while /compact is held',
  notReadyWhileACompactionIsHeld,
);

it(
  '202 — readyForAPrompt does not read the pinned agent ready at a permission dialog',
  notReadyAtAPermissionDialog,
);

it('203 — a session launched with no prompt, ready, records nothing: readStanding reads nothing, at offset 0', async () => {
  const agent = await startContractAgent();
  const since = new Date().toISOString();
  const session = await agent.startNew();
  await agent.hook('SessionStart');
  await agent.eventually(async () =>
    expect(driver.readScreen(await session.screen())).toEqual({ shows: 'input-box' }),
  );

  expect(await standingOf(agent, session, since)).toEqual({
    offset: 0,
    tasks: [],
    standing: { kind: 'nothing' },
  });
});

async function restingAfterATurn(): Promise<void> {
  const agent = await startContractAgent();
  agent.api.script(turn('Hello.'));
  const since = new Date().toISOString();
  const session = await agent.startNew({ prompt: 'hi' });
  await agent.hook('Stop');
  await turnRecorded(agent, session);

  await expectStanding(agent, session, since, {
    kind: 'resting',
    at: timeOf(lastEntry(session, isTurnEnd)),
    lastMessage: 'Hello.',
  });
}

async function restingAfterAnEscOnADialog(): Promise<void> {
  const since = new Date().toISOString();
  const { agent, session } = await atAPermissionDialog();
  await session.press('Escape');
  await agent.eventually(() => expect(lastEntry(session, isMarker)).toBeDefined());

  await expectStanding(agent, session, since, {
    kind: 'resting',
    at: timeOf(lastEntry(session, isMarker)),
  });
}

it(
  "204 — readStanding reads the pinned agent resting after a turn, with the turn's last text. 44 — The transcript tells a finished turn",
  restingAfterATurn,
);

it(
  '204 — readStanding reads the pinned agent resting after an Esc on a permission dialog, with no text',
  restingAfterAnEscOnADialog,
);

it('205 — a turn held on the API, the agent recording only its bookkeeping after the prompt: readStanding reads it in its turn, the prompt withdrawable, no call open', async () => {
  const agent = await startContractAgent();
  agent.api.script(heldTurn(turn('Later.')));
  const since = new Date().toISOString();
  const session = await agent.startNew({ prompt: 'think' });
  const held = await agent.waitFor('the request the API holds', agent.api.heldRequest());
  // The bookkeeping the agent writes once its request is on its way.
  await agent.eventually(() =>
    expect(lastEntry(session, (entry) => entry.type === 'api-request')).toBeDefined(),
  );

  await expectStanding(agent, session, since, {
    kind: 'in-turn',
    at: timeOf(lastEntry(session, isPromptEntry)),
    withdrawable: 'think',
    calls: [],
  });
  held.release();
  await agent.hook('Stop');
});

async function inTurnWithAToolRunning(): Promise<void> {
  const agent = await startContractAgent();
  // A command that runs until the test makes the file it waits for.
  const command = 'until [ -e go ]; do sleep 0.1; done';
  agent.api.script(turn(toolUse('Bash', { command, description: 'Wait' })), turn('Done.'));
  const since = new Date().toISOString();
  const session = await agent.startNew({ prompt: 'wait' });
  await agent.hook('PreToolUse');
  const screen = await agent.eventually(async () => {
    const shown = await session.screen();
    expect(shown).toContain(command);
    expect(spinnerRow(shown)).toBeDefined();
    return shown;
  });
  // The agent writes its record a moment behind what it shows.
  await agent.eventually(() => expect(lastEntry(session, isCallOf('Bash'))).toBeDefined());

  await expectStanding(agent, session, since, {
    kind: 'in-turn',
    at: timeOf(lastEntry(session, isPromptEntry)),
    calls: [openCallOf(lastEntry(session, isCallOf('Bash')))],
  });
  expect(driver.readScreen(screen)).toEqual({ shows: 'nothing' });
  writeFileSync(join(agent.workFolder, 'go'), '');
  await agent.hook('Stop');
}

async function inTurnAtAPermissionDialog(): Promise<void> {
  const since = new Date().toISOString();
  const { agent, session } = await atAPermissionDialog();

  await expectStanding(agent, session, since, {
    kind: 'in-turn',
    at: timeOf(lastEntry(session, isPromptEntry)),
    calls: [openCallOf(lastEntry(session, isCallOf('Bash')))],
  });
  expect(driver.readScreen(await session.screen())).toEqual({ shows: 'unknown' });
}

it(
  "206 — a tool running: readStanding reads the turn with the Bash call open, its input; the screen shows the spinner's row over the box. 44 — Only the screen tells a dialog from a running tool",
  inTurnWithAToolRunning,
);

it(
  '206 — a permission dialog no hook holds records as a running tool does: readStanding reads the turn with the Bash call open, its input; the screen shows no box',
  inTurnAtAPermissionDialog,
);

it("207 — /compact held on the API records nothing yet: readStanding reads the turn before's rest, its time and its last text", async () => {
  const agent = await startContractAgent();
  // A turn to compact, then the compaction's first request, held until the Esc.
  agent.api.script(turn('Something to compact.'), heldTurn());
  const since = new Date().toISOString();
  const session = await agent.startNew({ prompt: 'say one line' });
  await turnRecorded(agent, session);
  await session.type('/compact');
  await submitInputBox(agent, session, (box) => sameText(box, '/compact'), 'PreCompact');
  const held = await agent.waitFor('the request the API holds', agent.api.heldRequest());

  await expectStanding(agent, session, since, {
    kind: 'resting',
    at: timeOf(lastEntry(session, isTurnEnd)),
    lastMessage: 'Something to compact.',
  });
  await session.press('Escape');
  await agent.waitFor('the end of the hold', held.ended);
});

it("208 — a conversation whose turn SIGTERM cut, resumed with no prompt: readStanding since the resume's launch reads nothing; the whole record, the cut turn's prompt", async () => {
  const agent = await startContractAgent();
  const prompt = 'Write an essay.';
  // Held once its text is written: the agent is writing its answer.
  agent.api.script(heldTurn(turn('The essay begins here'), { afterEvents: TEXT_WRITTEN }));
  const first = await agent.startNew();
  await agent.hook('SessionStart');
  await submitPrompt(agent, first, prompt);
  await agent.waitFor('the request the API holds', agent.api.heldRequest());
  await agent.end(first, 'SIGTERM');
  const cut = timeOf(lastEntry(first, isPromptEntry));

  const since = new Date().toISOString();
  const resumed = await agent.resume(first.id);
  await agent.hook('SessionStart');
  await agent.eventually(async () =>
    expect(driver.readScreen(await resumed.screen())).toEqual({ shows: 'input-box' }),
  );

  const read = await standingOf(agent, resumed, since);
  expect(read.standing).toEqual({ kind: 'nothing' });
  expect(read.tasks).toEqual([]);
  expect((await standingOf(agent, resumed)).standing).toEqual({
    kind: 'in-turn',
    at: cut,
    withdrawable: prompt,
    calls: [],
  });
});
