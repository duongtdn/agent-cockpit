import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { z } from 'zod';
import { readInputBoxView } from '../../src/claude-code/screen-reading.ts';
import type { Job } from '../../src/server/index.ts';
import type { Ask, AskSettled } from '../../src/shared/ask.ts';
import type { Session } from '../../src/shared/session.ts';
import type { AgentSession } from '../support/agent-session.ts';
import { HOUSE } from '../support/channel-client.ts';
import { elicitServerOf, FORM_SHOWN, serverListed } from '../support/elicitations.ts';
import { cameTrue, eventually } from '../support/eventually.ts';
import { heldTurn, toolUse, turn } from '../support/fake-api/index.ts';
import { PATIENCE, POLL } from '../support/patience.ts';
import {
  ONE_QUESTION,
  PLAN,
  PLAN_DIALOG,
  planFileNamedIn,
  QUESTION_DIALOG,
} from '../support/questions-and-plans.ts';
import { findTranscript } from '../support/transcript-files.ts';
import { agentWill, askAt, askingCockpit, turnEnded, untilShown } from './asks-harness.ts';
import {
  type ContractCockpit,
  type HookPayload,
  SAID_KEY,
  sessionAfter,
  startContractCockpit,
} from './cockpit-harness.ts';
import { pressOnDialog } from './dialog-keys.ts';
import { acceptFlat } from './form-keys.ts';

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

/** The asks of the key the cockpit holds pending now, as a follower is given them at once. */
function pendingAsks(cockpit: ContractCockpit, key = SAID_KEY): Ask[] {
  const pending: Ask[] = [];
  const stop = cockpit.cockpit.asks.follow(key, (ask) => pending.push(ask));
  stop();
  return pending;
}

/** The settlements the cockpit named now tells from here on, as an app's handler is told them. */
function settlementsOf(cockpit: ContractCockpit): AskSettled[] {
  const settled: AskSettled[] = [];
  cockpit.cockpit.asks.on('settled', (settlement) => settled.push(settlement));
  return settled;
}

/** The pending things the key's session lists, waiting. */
function listedPending(cockpit: ContractCockpit, key = SAID_KEY) {
  const session = listed(cockpit, key);
  expect(session?.state).toBe('waiting');
  return (session as Extract<Session, { state: 'waiting' }>).pending;
}

/** Waits until the cockpit told an ask settled. */
function settledAs(cockpit: ContractCockpit, settled: AskSettled[], id: string) {
  return agentWill(cockpit, () => {
    const found = settled.find((settlement) => settlement.id === id);
    if (found === undefined) throw new Error(`Waited for the ask ${id} to be settled.`);
    return found;
  });
}

/** The ids of the calls the session's transcript records, in order. */
function recordedCallIds(cockpit: ContractCockpit, key = SAID_KEY): unknown[] {
  return transcriptOf(cockpit, key).flatMap((entry) => {
    const content = (entry.message as { content?: unknown } | undefined)?.content;
    return Array.isArray(content)
      ? content
          .filter((block: { type?: string }) => block.type === 'tool_use')
          .map((block: { id?: unknown }) => block.id)
      : [];
  });
}

/**
 * Presses Esc on a session busy in its turn until it is idle, as the
 * cockpit's following tells: again only once a whole patience passed with
 * no effect, a few times at most.
 */
async function escapedToIdle(cockpit: ContractCockpit, session: AgentSession, from: number) {
  const idle = () =>
    cockpit.timeline
      .slice(from)
      .some((moment) => 'session' in moment && moment.session.state === 'idle');
  for (let presses = 1; presses <= 3; presses += 1) {
    await session.press('Escape');
    if (await cameTrue(idle, PATIENCE.keyWithoutEffect, POLL.session)) return;
  }
  throw new Error(`Three Escs left the session ${await session.screen()}`);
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

it('209 — an ask held when the cockpit closes: after the restart the session waits in the terminal on the ask taken back from the record, a permission of the call by a new id, answerable in the terminal only; Enter on its first option settles it `terminal` at its PostToolUse, then idle', async () => {
  const asking = await askingCockpit();
  const { cockpit } = asking;
  const input = { command: 'touch after.txt', description: 'Run touch after.txt' };
  cockpit.api.script(turn(toolUse('Bash', input)), turn('Done.'));
  await cockpit.say('make the file');
  const asked = await askAt(asking, 0);
  const session = cockpit.terminal(SAID_KEY);
  await untilShown(session, PERMISSION_DIALOG);

  await cockpit.restart();
  const settled = settlementsOf(cockpit);
  const hooksFrom = cockpit.hooksRead.length;
  const from = cockpit.timeline.length;

  const [taken] = pendingAsks(cockpit);
  expect(pendingAsks(cockpit)).toEqual([
    {
      id: expect.any(String),
      key: SAID_KEY,
      kind: 'permission',
      tool: 'Bash',
      input,
      description: 'Run touch after.txt',
      answerable: 'terminal',
      since: expect.any(String),
    },
  ]);
  expect(taken?.id).not.toBe(asked.id);
  expect(listedPending(cockpit)).toEqual([{ kind: 'terminal', id: taken?.id }]);
  await untilShown(session, PERMISSION_DIALOG);
  await pressOnDialog(session, 'Enter', (screen) => !screen?.includes(PERMISSION_DIALOG));
  expect(await settledAs(cockpit, settled, taken?.id as string)).toMatchObject({ by: 'terminal' });
  expect(hooksSince(cockpit, hooksFrom).map((hook) => hook.hook_event_name)).toContain(
    'PostToolUse',
  );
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

it('211 — a question held when the cockpit closes is taken back from the record with its questions, answerable in the terminal only; an option chosen in the terminal settles it `terminal`, then idle. 42 — With the hook server gone, a held question shows in the terminal', async () => {
  const asking = await askingCockpit();
  const { cockpit } = asking;
  cockpit.api.script(turn(toolUse('AskUserQuestion', ONE_QUESTION)), turn('Picked.'));
  await cockpit.say('ask me');
  const asked = await askAt(asking, 0);
  const session = cockpit.terminal(SAID_KEY);
  await untilShown(session, QUESTION_DIALOG);

  await cockpit.restart();
  const settled = settlementsOf(cockpit);
  const from = cockpit.timeline.length;

  const [taken] = pendingAsks(cockpit);
  expect(taken).toMatchObject({
    kind: 'question',
    questions: (asked as Extract<Ask, { kind: 'question' }>).questions,
    answerable: 'terminal',
  });
  expect(listedPending(cockpit)).toEqual([{ kind: 'terminal', id: taken?.id }]);
  await pressOnDialog(session, 'Enter', (screen) => !screen?.includes(QUESTION_DIALOG));
  expect(await settledAs(cockpit, settled, taken?.id as string)).toMatchObject({ by: 'terminal' });
  expect(await sessionAfter(cockpit, 'idle', from)).toMatchObject({ lastMessage: 'Picked.' });
});

it('212 — a plan held when the cockpit closes, in plan mode, is taken back from the record with its plan; Esc in the terminal, recorded and told by no hook, settles it `cancelled`, then idle', async () => {
  const asking = await askingCockpit({ driver: { permissionMode: 'plan' } });
  const { cockpit } = asking;
  cockpit.api.script(turn('Hello.'));
  await cockpit.say('hi');
  await turnEnded(cockpit, 'Hello.');
  const planFile = planFileNamedIn(
    cockpit.api
      .requests()
      .filter((request) => request.kind === 'conversation')
      .at(-1)?.body,
  );
  cockpit.api.script(
    turn(toolUse('Write', { file_path: planFile, content: PLAN })),
    turn(toolUse('ExitPlanMode', {})),
  );
  await cockpit.send(SAID_KEY, 'plan it');
  const asked = await askAt(asking, 0);
  const session = cockpit.terminal(SAID_KEY);
  await untilShown(session, PLAN_DIALOG);

  await cockpit.restart();
  const settled = settlementsOf(cockpit);
  const from = cockpit.timeline.length;

  const [taken] = pendingAsks(cockpit);
  expect(asked).toMatchObject({ kind: 'plan', plan: PLAN });
  expect(taken).toMatchObject({ kind: 'plan', plan: PLAN, answerable: 'terminal' });
  expect(listedPending(cockpit)).toEqual([{ kind: 'terminal', id: taken?.id }]);
  const hooksFrom = cockpit.hooksRead.length;
  await pressOnDialog(session, 'Escape', (screen) => !screen?.includes(PLAN_DIALOG));
  expect(await settledAs(cockpit, settled, taken?.id as string)).toMatchObject({
    by: 'cancelled',
  });
  await sessionAfter(cockpit, 'idle', from);
  expect(hooksSince(cockpit, hooksFrom)).toEqual([]);
});

it('213 — an MCP form held for the app when the cockpit closes: after the restart the session waits in the terminal with no ask listed, the record holding no form; accepted in the terminal, it leaves waiting, then idle', async () => {
  const asking = await askingCockpit({
    shim: { mcpServers: elicitServerOf },
    driver: { permissions: { allow: ['mcp__elicit'] } },
    elicitations: 'app',
  });
  const { cockpit } = asking;
  cockpit.api.script(turn('Hello.'));
  await cockpit.say('hi');
  await turnEnded(cockpit, 'Hello.');
  await agentWill(cockpit, () => {
    if (!serverListed(cockpit.root)) throw new Error("The agent did not list the form's server.");
  });
  cockpit.api.script(turn(toolUse('mcp__elicit__choose_roof', {})), turn('After the form.'));
  await cockpit.send(SAID_KEY, 'call it');
  await askAt(asking, 0);
  const session = cockpit.terminal(SAID_KEY);

  // The agent draws the form only once its hook is dropped, a moment after the close.
  await cockpit.restart({ beforeStart: () => untilShown(session, FORM_SHOWN) });
  const from = cockpit.timeline.length;

  expect(listedPending(cockpit)).toEqual([{ kind: 'terminal' }]);
  expect(pendingAsks(cockpit)).toEqual([]);
  await acceptFlat(session);
  expect(await sessionAfter(cockpit, 'idle', from)).toMatchObject({
    lastMessage: 'After the form.',
  });
});

it('214 — a channel request held when the cockpit closes: after the restart the session waits on it by the id the app was given, made from the agent’s call as its record keeps it, the request settled `lost` and an answer refused; Esc in the terminal, told by no hook, ends the wait', async () => {
  const asking = await askingCockpit({ channel: HOUSE });
  const { cockpit } = asking;
  const tool = `mcp__${cockpit.name}__awaitReview`;
  cockpit.api.script(turn('Hello.'));
  await cockpit.say('hi');
  await turnEnded(cockpit, 'Hello.');
  const offered = () =>
    cockpit.api
      .requests()
      .some(
        (request) => request.kind === 'conversation' && JSON.stringify(request.body).includes(tool),
      );
  for (let round = 1; !offered(); round += 1) {
    if (round > 5) throw new Error("The model was never offered the channel's tools.");
    cockpit.api.script(turn(`Ready ${round}.`));
    await cockpit.send(SAID_KEY, `ready ${round}?`);
    await turnEnded(cockpit, `Ready ${round}.`);
  }
  const requests: string[] = [];
  cockpit.channel.follow('awaitReview', (request) => requests.push(request.id));
  cockpit.api.script(turn(toolUse(tool, { summary: 'Two floors.' })));
  await cockpit.send(SAID_KEY, 'ask for a review');
  const [requestId] = await agentWill(cockpit, () => {
    if (requests.length === 0) throw new Error('Waited for the channel request.');
    return requests;
  });
  const called = await agentWill(cockpit, () => {
    const hook = hooksSince(cockpit, 0).find(
      (payload) => payload.hook_event_name === 'PreToolUse' && payload.tool_name === tool,
    );
    if (hook === undefined) throw new Error("Waited for the channel call's PreToolUse.");
    return hook.tool_use_id;
  });
  await agentWill(cockpit, () => {
    if (!recordedCallIds(cockpit).includes(called)) throw new Error('Waited for the call’s entry.');
  });
  const session = cockpit.terminal(SAID_KEY);

  await cockpit.restart();
  const hooksFrom = cockpit.hooksRead.length;
  const from = cockpit.timeline.length;

  expect(listedPending(cockpit)).toEqual([{ kind: 'request', id: requestId }]);
  await expect(
    cockpit.channel.respond(requestId as string, { approved: true }),
  ).rejects.toMatchObject({ code: 'already-settled', by: 'lost' });
  await escapedToIdle(cockpit, session, from);
  expect(hooksSince(cockpit, hooksFrom).filter((hook) => hook.tool_name === tool)).toEqual([]);
});
