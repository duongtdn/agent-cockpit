import { once } from 'node:events';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { claudeCode } from '../../src/claude-code/index.ts';
import type { Driver } from '../../src/server/driver.ts';
import {
  type Cockpit,
  type CockpitOptions,
  createCockpit,
  type Job,
} from '../../src/server/index.ts';
import type { SessionHost } from '../../src/server/session-host/session-host.ts';
import { SessionHostError } from '../../src/server/session-host/session-host-error.ts';
import { createTmuxSessionHost } from '../../src/server/session-host/tmux-session-host.ts';
import type { Ask, AskSettled } from '../../src/shared/ask.ts';
import type {
  ChannelAssignment,
  ChannelPresence,
  ChannelRequest,
  ChannelSettled,
} from '../../src/shared/channel.ts';
import { isCockpitError } from '../../src/shared/cockpit-error.ts';
import type { Session } from '../../src/shared/session.ts';
import { writeAgentShim } from '../support/agent-shim.ts';
import { HOUSE, QUEST, readEvents, rpc, toolCall, UUID } from '../support/channel-client.ts';
import { eventually } from '../support/eventually.ts';
import { ofTheCall } from '../support/fake-agent/agent.ts';
import { fakeAgentCommand } from '../support/fake-agent/launching.ts';
import {
  type AskedCall,
  answerInTerminal,
  release,
  type Step,
  writeScript,
} from '../support/fake-agent/script.ts';
import { transcriptPathFor } from '../support/fake-agent/transcript.ts';
import { firstStanding } from '../support/first-standing.ts';
import { type NodeHttpApp, startNodeHttpApp } from '../support/node-http-app.ts';
import { recordedPayload } from '../support/recorded-hooks.ts';
import { screenFirst } from '../support/screen-first.ts';
import { openedSocket, post } from '../support/wire-client.ts';

/**
 * A restarted server: `createCockpit` again, on the state folder of a
 * cockpit that was closed while its sessions went on in tmux. Real tmux,
 * real files, the fake agent through the `claude` shim; the driver is
 * Claude Code's, which reads the fake agent's transcripts.
 */

const explain = {
  id: 'explain',
  title: 'Explain a file',
  args: z.object({ file: z.string().min(1) }),
  key: ({ file }: { file: string }) => `explain-${file.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
  prompt: ({ file }: { file: string }) => `Explain ${file}`,
} satisfies Job<z.ZodObject<{ file: z.ZodString }>>;

/** The key of the session `explain` runs on the file `a`. */
const KEY = 'explain-a';

/** The port an app that runs its jobs in-process gives: the one its browser-facing server would listen on. */
const APP_PORT = 4310;

const REPLY = 'Explained.';

let root: string;
let configFolder: string;
let made = 0;
const cleanups: (() => Promise<void>)[] = [];

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'cockpit-restart-')));
  const shims = join(root, 'bin');
  mkdirSync(shims);
  writeAgentShim(shims, fakeAgentCommand());
  configFolder = join(root, 'config');
  // The driver launches `claude` from the server's PATH, and reads the
  // conversations where the agents it launched keep them.
  vi.stubEnv('PATH', `${shims}:${process.env.PATH}`);
  vi.stubEnv('CLAUDE_CONFIG_DIR', configFolder);
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

/** An app's cockpit, in folders of its own: {@link cockpit} names the one created last. */
interface App {
  readonly options: CockpitOptions;
  readonly directory: string;
  readonly stateDirectory: string;
  /** The app's tmux host, as the test reads and drives it. */
  readonly host: SessionHost;
  cockpit: Cockpit;
}

/** The options of an app of its own, in folders of its own; its tmux server shut down after the test. */
function appOptions(
  driver: Driver = claudeCode(),
  more: Partial<CockpitOptions> = {},
): Omit<App, 'cockpit'> {
  made += 1;
  const name = `restart-${process.pid}-${made}`;
  const directory = join(root, `work-${made}`);
  mkdirSync(directory);
  const stateDirectory = join(root, `state-${made}`);
  const host = createTmuxSessionHost({ appName: name });
  cleanups.push(() => host.shutDown());
  const options: CockpitOptions = {
    name,
    directory,
    driver,
    jobs: [explain as unknown as Job],
    stateDirectory,
    port: APP_PORT,
    ...more,
  };
  return { options, directory, stateDirectory, host };
}

/** Starts an app's cockpit; whichever cockpit it names last is closed after the test. */
async function startApp(driver?: Driver, more?: Partial<CockpitOptions>): Promise<App> {
  const app: App = { ...appOptions(driver, more), cockpit: undefined as unknown as Cockpit };
  app.cockpit = await createCockpit(app.options);
  cleanups.push(() => app.cockpit.close());
  return app;
}

/**
 * Restarts the app's server: closes its cockpit, the sessions going on in
 * tmux, and creates one anew on the same state folder.
 */
async function restart(app: App, options: Partial<CockpitOptions> = {}): Promise<void> {
  await app.cockpit.close();
  app.cockpit = await createCockpit({ ...app.options, ...options });
}

function sessionOf(app: App, key = KEY): Session | undefined {
  return app.cockpit.sessions.list().find((session) => session.key === key);
}

/** Waits until the key's session is in a state, and gives it. */
function inState<S extends Session['state']>(app: App, state: S, key = KEY) {
  return eventually(() => {
    const session = sessionOf(app, key);
    expect(session?.state).toBe(state);
    return session as Extract<Session, { state: S }>;
  });
}

/** Runs `explain` on a file with a script; the run settles as it does, the test waits for states. */
function runScript(app: App, script: readonly Step[], file = 'a'): Promise<unknown> {
  writeScript(app.directory, script);
  const running = app.cockpit.run('explain', { file });
  // A run that never settled is cut by the close; the states are what the test reads.
  running.catch(() => {});
  return running;
}

/** Waits until the key's tmux session runs the fake agent itself: the shim exec'd it, its launch past. */
async function agentRuns(app: App, key = KEY): Promise<void> {
  await eventually(async () => {
    const running = await app.host.processOf(key);
    expect(running).toBeDefined();
    expect(readFileSync(`/proc/${running?.pid}/cmdline`, 'utf8')).toContain('fake-agent');
  });
}

function sessionFolderOf(app: App, key = KEY): string {
  return join(app.stateDirectory, 'sessions', key);
}

function launchPathOf(app: App, key = KEY): string {
  return join(sessionFolderOf(app, key), 'launch.json');
}

/** The conversation the key's launch file says the session was launched in. */
function launchedConversation(app: App, key = KEY): string {
  const file = JSON.parse(readFileSync(launchPathOf(app, key), 'utf8')) as {
    launch: { conversationId: string };
  };
  return file.launch.conversationId;
}

/**
 * Waits until the key's record names its conversation, and gives it: the
 * record is written once the launch settled, and the session may be listed,
 * even waiting on an ask, before.
 */
function recordedConversation(app: App, key = KEY): Promise<string> {
  return eventually(() => {
    const conversationId = sessionOf(app, key)?.record?.conversationId;
    expect(conversationId).toBeDefined();
    return conversationId as string;
  });
}

/** The fake agent's transcript of a conversation in the app's folder, its entries parsed. */
function transcriptOf(app: App, conversationId: string): Record<string, unknown>[] {
  const path = transcriptPathFor(configFolder, app.directory, conversationId);
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** Waits until the transcript's last entry passes a test, and gives its time. */
function recordedAt(
  app: App,
  conversationId: string,
  isIt: (entry: Record<string, unknown>) => boolean,
): Promise<string> {
  return eventually(() => {
    const last = transcriptOf(app, conversationId).at(-1);
    expect(last !== undefined && isIt(last)).toBe(true);
    return (last as { timestamp: string }).timestamp;
  });
}

const isPromptEntry = (entry: Record<string, unknown>) =>
  entry.type === 'user' && typeof (entry.message as { content?: unknown }).content === 'string';

const isTurnEnd = (entry: Record<string, unknown>) =>
  entry.type === 'system' && entry.subtype === 'stop_hook_summary';

const isCall = (entry: Record<string, unknown>) =>
  entry.type === 'assistant' &&
  ((entry.message as { content: { type: string }[] }).content[0]?.type ?? '') === 'tool_use';

/** A loopback port no program holds now. */
async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** What an operation rejected with; `'resolved'` when it did not reject. */
function failureOf(operation: Promise<unknown>): Promise<unknown> {
  return operation.then(
    () => 'resolved',
    (thrown: unknown) => thrown,
  );
}

/** The asks of a key the cockpit holds pending now, as a follower is given them at once. */
function pendingAsks(app: App, key = KEY): Ask[] {
  const pending: Ask[] = [];
  const stop = app.cockpit.asks.follow(key, (ask) => pending.push(ask));
  stop();
  return pending;
}

/** Waits until the key's session waits on the app's ask, and gives the ask. */
function appsAsk(app: App, key = KEY): Promise<Ask> {
  return eventually(() => {
    const [ask] = pendingAsks(app, key);
    expect(ask).toMatchObject({ answerable: 'app' });
    expect(sessionOf(app, key)).toMatchObject({
      state: 'waiting',
      pending: [{ kind: 'ask', id: ask?.id }],
    });
    return ask as Ask;
  });
}

/** The asks the cockpit named now settles from here on, as an app's handler is told them. */
function settlementsOf(app: App): AskSettled[] {
  const settled: AskSettled[] = [];
  app.cockpit.asks.on('settled', (settlement) => settled.push(settlement));
  return settled;
}

/** The pending things the key's waiting session lists. */
function listedPending(app: App, key = KEY) {
  const session = sessionOf(app, key);
  expect(session?.state).toBe('waiting');
  return (session as Extract<Session, { state: 'waiting' }>).pending;
}

/** The input of the question the contract suite recorded asked: its questions. */
const QUESTION_INPUT = recordedPayload('PermissionRequest', ofTheCall('AskUserQuestion'))
  .tool_input as Record<string, unknown>;

/** A call asked in the session's turn, with its dialog drawn first, held for the app until the restart. */
async function heldAcrossRestart(call: AskedCall) {
  const app = await startApp(screenFirst(claudeCode(), 's8-permission-dialog', 'agent'));
  void runScript(app, [{ do: 'turn', reply: REPLY, asks: [call] }]);
  const asked = await appsAsk(app);
  const conversation = await recordedConversation(app);
  const callAt = await recordedAt(app, conversation, isCall);
  await restart(app);
  return { app, asked, callAt, settled: settlementsOf(app) };
}

/** The app's cockpit, served on a `node:http` app of the test's, the cockpit named last served. */
async function servedApp(app: App): Promise<NodeHttpApp> {
  const served = await startNodeHttpApp('127.0.0.1');
  cleanups.push(() => served.close());
  served.serve(app.cockpit);
  return served;
}

/** The token the cockpit's link carries now. */
function tokenOf(cockpit: Cockpit): string {
  return new URL(cockpit.link('http://127.0.0.1:8765/')).hash.replace('#cockpit=', '');
}

/** Where the channel stands, as the wire's `/follow/channel` first says it to a page. */
async function channelAtConnection(served: NodeHttpApp, app: App) {
  const follower = await openedSocket(`${served.base.replace(/^http/, 'ws')}/follow/channel`, {
    token: tokenOf(app.cockpit),
  });
  const first = await follower.next(() => true);
  follower.socket.close();
  await follower.closed;
  return JSON.parse(String(first)) as {
    type: string;
    pending: unknown[];
    settled: ChannelSettled[];
    at: string;
    assignments: ChannelAssignment[];
    assignmentsSettled: ChannelAssignment[];
    presence: ChannelPresence[];
  };
}

/** The channel of an app that declared {@link QUEST}. */
function questOf(app: App) {
  return (app.cockpit as unknown as Cockpit<typeof QUEST>).channel;
}

/**
 * Makes a call of the channel as the agent's MCP client of a key's session
 * does: the fake agent plays no answered call, so the test posts to the
 * channel's endpoint itself, with the launch's token as the session's
 * `mcp.json` gives it. Comes back once the call's stream is open; the
 * stream is cut after the test.
 */
function agentCalls(app: App, id: number, tool: string, input: unknown = {}): Promise<Response> {
  const config = JSON.parse(readFileSync(join(sessionFolderOf(app), 'mcp.json'), 'utf8')) as {
    mcpServers: Record<string, { url: string; headers: Record<string, string> }>;
  };
  const [server] = Object.values(config.mcpServers) as [
    { url: string; headers: Record<string, string> },
  ];
  const cut = new AbortController();
  cleanups.push(async () => cut.abort());
  return rpc(server.url, toolCall(id, tool, input), {
    token: null,
    headers: server.headers,
    path: new URL(server.url).pathname,
    signal: cut.signal,
  });
}

/** The app's channel, as a cockpit of {@link HOUSE} gives it. */
function channelOf(app: App) {
  return (app.cockpit as unknown as Cockpit<typeof HOUSE>).channel;
}

/** The call of the app's channel the scripts make. */
const REVIEW = { message: 'awaitReview', input: { summary: 'Two floors.' } };

/** Waits until the app's follow of `awaitReview` was given a request, and gives it. */
async function requestFollowed(app: App): Promise<ChannelRequest> {
  const requests: ChannelRequest[] = [];
  channelOf(app).follow('awaitReview', (request) => requests.push(request));
  return eventually(() => {
    expect(requests).toHaveLength(1);
    return requests[0] as ChannelRequest;
  });
}

describe('a live session, after the server restarts on its state folder', () => {
  it('is `starting` when its agent has not taken the launch prompt yet; its record names the launch’s conversation, with no run; the prompt’s hooks reach the new server', async () => {
    const app = await startApp();
    void runScript(app, [{ do: 'hold' }, { do: 'turn', reply: REPLY }]);
    await inState(app, 'starting');
    await agentRuns(app);

    await restart(app);

    expect(sessionOf(app)).toMatchObject({ state: 'starting' });
    expect(sessionOf(app)?.record).toEqual({
      conversationId: launchedConversation(app),
      earlierConversations: [],
      history: [],
    });
    release(app.directory);
    expect(await inState(app, 'idle')).toMatchObject({ lastMessage: REPLY });
  });

  it('is `busy` while its agent works on the prompt, since the prompt’s time in the transcript; its turn’s end reaches the new server', async () => {
    const app = await startApp();
    await runScript(app, [{ do: 'turn', reply: REPLY, holdAfterPrompt: true }]);
    const busy = await inState(app, 'busy');
    const conversation = busy.record?.conversationId as string;
    const promptAt = await recordedAt(app, conversation, isPromptEntry);

    await restart(app);

    expect(sessionOf(app)).toMatchObject({ state: 'busy', since: promptAt });
    release(app.directory);
    expect(await inState(app, 'idle')).toMatchObject({ lastMessage: REPLY });
  });

  it('is `idle` after a turn, since its end in the transcript, with its last message; the agent’s own exit then reaches the new server', async () => {
    const app = await startApp();
    await runScript(app, [{ do: 'turn', reply: REPLY }, { do: 'hold' }, { do: 'exit' }]);
    const idle = await inState(app, 'idle');
    const endedAt = await recordedAt(app, idle.record?.conversationId as string, isTurnEnd);

    await restart(app);

    expect(sessionOf(app)).toMatchObject({ state: 'idle', since: endedAt, lastMessage: REPLY });
    release(app.directory);
    expect(await inState(app, 'ended')).toMatchObject({ reason: 'agent-exit' });
  });

  it('is `waiting` in the terminal at a start-up dialog, and is watched at it: the person leaving it ends it `declined`', async () => {
    const app = await startApp(screenFirst(claudeCode(), 's1-trust-0', 'wait'));
    void runScript(app, []);
    await eventually(() =>
      expect(sessionOf(app)).toMatchObject({
        state: 'waiting',
        pending: [{ kind: 'terminal', dialog: 'trust-folder' }],
      }),
    );

    await restart(app);

    expect(sessionOf(app)).toMatchObject({
      state: 'waiting',
      pending: [{ kind: 'terminal', dialog: 'trust-folder' }],
    });
    await app.host.sendKeys(KEY, ['Enter']);
    expect(await inState(app, 'ended')).toMatchObject({
      reason: 'declined',
      dialog: 'trust-folder',
    });
  });

  it('is `waiting` in the terminal on a permission whose held hook the close dropped, taken back from the record by a new id, answerable in the terminal only, since its call’s entry; the person’s Yes settles it `terminal`, then `idle`', async () => {
    const input = { command: 'touch b', description: 'Touch b' };
    const { app, asked, callAt, settled } = await heldAcrossRestart({ tool: 'Bash', input });

    const [taken] = pendingAsks(app);
    expect(pendingAsks(app)).toEqual([
      {
        id: expect.any(String),
        key: KEY,
        kind: 'permission',
        tool: 'Bash',
        input,
        description: 'Touch b',
        answerable: 'terminal',
        since: callAt,
      },
    ]);
    expect(taken?.id).not.toBe(asked.id);
    expect(listedPending(app)).toEqual([{ kind: 'terminal', id: taken?.id }]);
    await expect(
      app.cockpit.asks.answer(taken?.id as string, { allow: true }),
    ).rejects.toMatchObject({ code: 'terminal-only' });
    expect(sessionOf(app)?.state).toBe('waiting');
    answerInTerminal(app.directory, 'yes');
    await eventually(() => expect(settled).toEqual([{ id: taken?.id, key: KEY, by: 'terminal' }]));
    expect(await inState(app, 'idle')).toMatchObject({ lastMessage: REPLY });
  });

  it('is `waiting` in the terminal on a question held across the restart, taken back with its questions; the person’s Esc settles it `cancelled` by the record’s interruption, then `idle`', async () => {
    const { app, asked, callAt, settled } = await heldAcrossRestart({
      tool: 'AskUserQuestion',
      input: QUESTION_INPUT,
    });

    const [taken] = pendingAsks(app);
    expect(pendingAsks(app)).toEqual([
      {
        id: expect.any(String),
        key: KEY,
        kind: 'question',
        questions: (asked as Extract<Ask, { kind: 'question' }>).questions,
        answerable: 'terminal',
        since: callAt,
      },
    ]);
    expect(listedPending(app)).toEqual([{ kind: 'terminal', id: taken?.id }]);
    answerInTerminal(app.directory, 'esc');
    await eventually(() => expect(settled).toEqual([{ id: taken?.id, key: KEY, by: 'cancelled' }]));
    expect(await inState(app, 'idle')).not.toHaveProperty('lastMessage');
  });

  it('is `waiting` in the terminal on a plan held across the restart, taken back with its plan; the person’s amended No ends the batch, settling it `terminal`, then `idle`', async () => {
    const { app, callAt, settled } = await heldAcrossRestart({
      tool: 'ExitPlanMode',
      input: { plan: '# Plan' },
    });

    const [taken] = pendingAsks(app);
    expect(pendingAsks(app)).toEqual([
      {
        id: expect.any(String),
        key: KEY,
        kind: 'plan',
        plan: '# Plan',
        answerable: 'terminal',
        since: callAt,
      },
    ]);
    answerInTerminal(app.directory, 'amended-no');
    await eventually(() => expect(settled).toEqual([{ id: taken?.id, key: KEY, by: 'terminal' }]));
    expect(await inState(app, 'idle')).toMatchObject({ lastMessage: REPLY });
  });

  it('is `waiting` on a channel request across two restarts, by the id the app was given, settled `lost` once by each new server and refused an answer; the person’s Esc then leaves it `idle`', async () => {
    const app = await startApp(claudeCode(), { channel: HOUSE } as Partial<CockpitOptions>);
    void runScript(app, [{ do: 'turn', reply: REPLY, channelCall: REVIEW }]);
    const request = await requestFollowed(app);
    expect(request.id).toMatch(UUID);
    await eventually(() =>
      expect(listedPending(app)).toEqual([{ kind: 'request', id: request.id }]),
    );
    await recordedAt(app, await recordedConversation(app), isCall);

    for (let restarts = 1; restarts <= 2; restarts += 1) {
      await restart(app);
      const served = await servedApp(app);

      expect(listedPending(app)).toEqual([{ kind: 'request', id: request.id }]);
      const standing = await channelAtConnection(served, app);
      expect(standing.pending).toEqual([]);
      expect(standing).toMatchObject({
        assignments: [],
        assignmentsSettled: [],
        presence: [],
      });
      expect(standing.settled.filter((settled) => settled.id === request.id)).toEqual([
        expect.objectContaining({ id: request.id, message: 'awaitReview', by: 'lost' }),
      ]);
      await expect(channelOf(app).respond(request.id, { approved: true })).rejects.toMatchObject({
        code: 'already-settled',
        by: 'lost',
      });
    }
    answerInTerminal(app.directory, 'esc');
    expect(await inState(app, 'idle')).not.toHaveProperty('pending');
  });

  it('keeps no assignment: one taken and one queued before it are in no list of the new first message; the new cockpit replays none to a follower and refuses a cancel of either unknown-id, 404 over HTTP; the session is `busy`, listing no wait for work', async () => {
    const app = await startApp(claudeCode(), { channel: QUEST } as Partial<CockpitOptions>);
    void runScript(app, [{ do: 'stay-busy' }]);
    await inState(app, 'busy');
    const presences: ChannelPresence[] = [];
    questOf(app).followPresence((presence) => void presences.push(presence));
    const waiting = await agentCalls(app, 1, 'next_assignment');
    await eventually(() => expect(presences.at(-1)).toMatchObject({ state: 'waiting' }));
    const taken = await questOf(app).assign({ key: KEY }, 'check', { code: 'a' });
    await readEvents(waiting).rest();
    const queued = await questOf(app).assign({ key: KEY }, 'check', { code: 'b' });
    const before = await channelAtConnection(await servedApp(app), app);
    expect(before.assignments).toEqual(JSON.parse(JSON.stringify([taken, queued])));
    expect(before.assignments.map((assignment) => assignment.state)).toEqual(['taken', 'queued']);

    await restart(app);
    const served = await servedApp(app);
    const replayed: ChannelAssignment[] = [];
    questOf(app).followAssignments('check', (assignment) => void replayed.push(assignment));

    const after = await channelAtConnection(served, app);
    expect(after).toMatchObject({
      assignments: [],
      assignmentsSettled: [],
      presence: [],
    });
    for (const { id } of [taken, queued]) {
      await expect(questOf(app).cancel(id)).rejects.toMatchObject({ code: 'unknown-id', id });
      const overHttp = await post(
        `${served.base}/channel/cancel`,
        { id },
        { token: tokenOf(app.cockpit) },
      );
      expect(overHttp.status).toBe(404);
      expect(JSON.parse(overHttp.body)).toMatchObject({ error: { code: 'unknown-id', id } });
    }
    expect(replayed).toEqual([]);
    expect(sessionOf(app)).toMatchObject({ state: 'busy' });
    expect(sessionOf(app)).not.toHaveProperty('pending');
  });

  it('is `waiting` on both an ask and a channel request held across the restart, each settled by its own end: the person’s Yes the ask at its PostToolUse, still waiting on the request; Esc then `idle`', async () => {
    const app = await startApp(screenFirst(claudeCode(), 's8-permission-dialog', 'agent'), {
      channel: HOUSE,
    } as Partial<CockpitOptions>);
    const call = { tool: 'Bash', input: { command: 'touch b', description: 'Touch b' } };
    void runScript(app, [{ do: 'turn', reply: REPLY, channelCall: REVIEW, asks: [call] }]);
    const request = await requestFollowed(app);
    await eventually(() => {
      const pending = listedPending(app);
      expect(pending).toHaveLength(2);
      expect(pending).toContainEqual({ kind: 'request', id: request.id });
      expect(pending).toContainEqual({ kind: 'ask', id: pendingAsks(app)[0]?.id });
    });
    await recordedAt(app, await recordedConversation(app), isCall);

    await restart(app);
    const settled = settlementsOf(app);

    const [taken] = pendingAsks(app);
    expect(taken).toMatchObject({ kind: 'permission', tool: 'Bash', answerable: 'terminal' });
    const pending = listedPending(app);
    expect(pending).toHaveLength(2);
    expect(pending).toContainEqual({ kind: 'terminal', id: taken?.id });
    expect(pending).toContainEqual({ kind: 'request', id: request.id });
    answerInTerminal(app.directory, 'yes');
    await eventually(() => expect(settled).toEqual([{ id: taken?.id, key: KEY, by: 'terminal' }]));
    await eventually(() =>
      expect(listedPending(app)).toEqual([{ kind: 'request', id: request.id }]),
    );
    answerInTerminal(app.directory, 'esc');
    expect(await inState(app, 'idle')).not.toHaveProperty('pending');
  });

  it('is `waiting` in the terminal with no ask when its dialog shows and the record never holds the call within the wait, since its prompt’s entry; the call recorded and the person’s Yes then end the turn', async () => {
    const app = await startApp(screenFirst(claudeCode(), 's8-permission-dialog', 'agent'));
    const call = { tool: 'Bash', input: { command: 'touch b', description: 'Touch b' } };
    void runScript(app, [
      { do: 'turn', reply: REPLY, asks: [{ ...call, recordWhenReleased: true }] },
    ]);
    await appsAsk(app);
    const conversation = await recordedConversation(app);
    const promptAt = await recordedAt(app, conversation, isPromptEntry);

    await restart(app);

    expect(sessionOf(app)).toMatchObject({ state: 'waiting', since: promptAt });
    expect(listedPending(app)).toEqual([{ kind: 'terminal' }]);
    expect(pendingAsks(app)).toEqual([]);
    release(app.directory);
    await recordedAt(app, conversation, isCall);
    answerInTerminal(app.directory, 'yes');
    expect(await inState(app, 'idle')).toMatchObject({ lastMessage: REPLY });
  });

  it('is `waiting` on the permission taken back when the record catches up with its dialog while the new server reads it again', async () => {
    const driver = screenFirst(claudeCode(), 's8-permission-dialog', 'agent');
    const app = await startApp(driver);
    const input = { command: 'touch b', description: 'Touch b' };
    void runScript(app, [
      { do: 'turn', reply: REPLY, asks: [{ tool: 'Bash', input, recordWhenReleased: true }] },
    ]);
    await appsAsk(app);
    const conversation = await recordedConversation(app);
    await recordedAt(app, conversation, isPromptEntry);
    const reading = firstStanding(driver);

    const restarting = restart(app, { driver: reading.driver });
    const first = await reading.read(conversation);
    expect(first.standing).toMatchObject({ kind: 'in-turn', calls: [] });
    release(app.directory);
    await restarting;

    const [taken] = pendingAsks(app);
    expect(taken).toMatchObject({
      kind: 'permission',
      tool: 'Bash',
      input,
      answerable: 'terminal',
    });
    expect(listedPending(app)).toEqual([{ kind: 'terminal', id: taken?.id }]);
    answerInTerminal(app.directory, 'yes');
    expect(await inState(app, 'idle')).toMatchObject({ lastMessage: REPLY });
  });

  it('is `waiting` in the terminal, naming no dialog, when its screen shows a dialog and nothing is recorded since its launch', async () => {
    const app = await startApp(screenFirst(claudeCode(), 's8-permission-dialog', 'wait'));
    void runScript(app, []);
    await inState(app, 'starting');
    await eventually(async () =>
      expect((await app.host.readScreen(KEY)).text).toContain('Do you want to proceed?'),
    );

    await restart(app);

    expect(listedPending(app)).toEqual([{ kind: 'terminal' }]);
  });
});

describe('live sessions whose tmux server is killed under a running server', () => {
  it('are each ended `lost`, resumable, an ask of theirs settled `cancelled`, neither launched again; a run of another key then starts a new tmux server', async () => {
    const app = await startApp();
    void runScript(app, [{ do: 'turn', reply: REPLY }, { do: 'hold' }], 'a');
    await inState(app, 'idle', 'explain-a');
    const call = { tool: 'Bash', input: { command: 'touch b', description: 'Touch b' } };
    void runScript(app, [{ do: 'turn', reply: REPLY, asks: [call] }], 'b');
    const asked = await appsAsk(app, 'explain-b');
    const settled = settlementsOf(app);

    await app.host.shutDown();

    for (const key of ['explain-a', 'explain-b']) {
      expect(await inState(app, 'ended', key)).toMatchObject({ reason: 'lost', canResume: true });
    }
    expect(settled).toEqual([{ id: asked.id, key: 'explain-b', by: 'cancelled' }]);
    expect(pendingAsks(app, 'explain-b')).toEqual([]);
    void runScript(app, [{ do: 'turn', reply: REPLY }], 'c');
    expect(await inState(app, 'idle', 'explain-c')).toMatchObject({ lastMessage: REPLY });
    expect(await app.host.list()).toEqual(['explain-c']);
  });
});

describe('a live session the restarted server cannot observe', () => {
  it('is ended `unobservable` when its hooks go to an address the new server does not listen on', async () => {
    const app = await startApp();
    void runScript(app, [{ do: 'hold' }, { do: 'turn', reply: REPLY }]);
    await inState(app, 'starting');
    await agentRuns(app);
    const remembered = Number(readFileSync(join(app.stateDirectory, 'agent-port'), 'utf8'));
    const agentPort = await freePort();
    expect(agentPort).not.toBe(remembered);

    await restart(app, { agentPort });

    expect(await inState(app, 'ended')).toMatchObject({ reason: 'unobservable' });
    expect(await app.host.isLive(KEY)).toBe(false);
  });

  it('is ended `unobservable` when it has no launch file, its record kept', async () => {
    const app = await startApp();
    await runScript(app, [{ do: 'turn', reply: REPLY }, { do: 'hold' }, { do: 'exit' }]);
    const { record } = await inState(app, 'idle');
    await app.cockpit.close();
    rmSync(launchPathOf(app), { force: true });

    await restart(app);

    expect(await inState(app, 'ended')).toMatchObject({
      reason: 'unobservable',
      record: { conversationId: record?.conversationId },
    });
  });

  it('is killed, and not listed, when it has neither a launch file nor a record', async () => {
    const app: App = { ...appOptions(), cockpit: undefined as unknown as Cockpit };
    await app.host.start({
      name: 'stray',
      folder: app.directory,
      command: 'sh',
      args: ['-c', 'read answer'],
      environment: { set: {}, remove: [] },
      size: { columns: 80, rows: 24 },
    });

    app.cockpit = await createCockpit(app.options);
    cleanups.push(() => app.cockpit.close());

    expect(app.cockpit.sessions.list().map((session) => session.key)).not.toContain('stray');
    expect(await app.host.isLive('stray')).toBe(false);
  });
});

describe('the launch file, after a restart', () => {
  it('is refused when it is a symbolic link, as the state folder’s other files are; the lock released, a start with the file its own adopts the session', async () => {
    const app = await startApp();
    await runScript(app, [{ do: 'turn', reply: REPLY }, { do: 'hold' }, { do: 'exit' }]);
    await inState(app, 'idle');
    await app.cockpit.close();
    expect(readdirSync(sessionFolderOf(app))).toContain('launch.json');
    const elsewhere = join(root, `launch-elsewhere-${made}.json`);
    renameSync(launchPathOf(app), elsewhere);
    symlinkSync(elsewhere, launchPathOf(app));

    const refused = await failureOf(
      createCockpit(app.options).then((created) => {
        app.cockpit = created;
      }),
    );

    expect(refused).toMatchObject({
      code: 'invalid-options',
      issues: [{ path: ['stateDirectory'], message: expect.stringContaining(launchPathOf(app)) }],
    });
    rmSync(launchPathOf(app));
    renameSync(elsewhere, launchPathOf(app));
    app.cockpit = await createCockpit(app.options);
    expect(sessionOf(app)).toMatchObject({ state: 'idle', lastMessage: REPLY });
  });
});

describe('the app’s operations on a session the restarted server found', () => {
  it('ends it, `app`, and removes it: the key unknown, its folder and launch file gone', async () => {
    const app = await startApp();
    await runScript(app, [{ do: 'turn', reply: REPLY }, { do: 'hold' }]);
    await inState(app, 'idle');

    await restart(app);

    expect(sessionOf(app)).toMatchObject({ state: 'idle' });
    expect(await app.cockpit.end(KEY)).toEqual({ action: 'ended', stoppedTasks: [] });
    expect(sessionOf(app)).toMatchObject({ state: 'ended', reason: 'app' });
    expect(await app.host.isLive(KEY)).toBe(false);
    expect(await app.cockpit.remove(KEY)).toEqual({ action: 'removed' });
    expect(sessionOf(app)).toBeUndefined();
    expect(existsSync(sessionFolderOf(app))).toBe(false);
  });
});

describe('a session the host missed as the server started', () => {
  /** Has tmux say once, at its next list, that it runs no server: its own server runs all the same. */
  function missedByTheNextList(): () => boolean {
    const stubs = mkdtempSync(join(root, 'tmux-missing-'));
    const path = process.env.PATH ?? '';
    const told = join(stubs, 'told');
    writeFileSync(
      join(stubs, 'tmux'),
      `#!/bin/sh
PATH='${path}'
case "$*" in
*'list-panes -a'*) if mkdir '${told}' 2>/dev/null; then echo 'server exited unexpectedly' >&2; exit 1; fi ;;
esac
exec tmux "$@"
`,
    );
    chmodSync(join(stubs, 'tmux'), 0o755);
    vi.stubEnv('PATH', `${stubs}:${path}`);
    cleanups.push(async () => void vi.stubEnv('PATH', path));
    return () => existsSync(told);
  }

  it('is taken back by the next operation on its key, its agent the same and heard again', async () => {
    const app = await startApp();
    void runScript(app, [{ do: 'turn', reply: REPLY, holdAfterPrompt: true }, { do: 'hold' }]);
    await inState(app, 'busy');
    await recordedConversation(app);
    const agent = await app.host.processOf(KEY);
    const wasMissed = missedByTheNextList();

    await restart(app);
    expect(wasMissed()).toBe(true);
    expect(sessionOf(app)).toMatchObject({ state: 'ended', reason: 'lost' });

    expect(await failureOf(app.cockpit.send(KEY, 'Go on.'))).toMatchObject({
      code: 'wrong-state',
      state: 'busy',
    });
    expect(await app.host.processOf(KEY)).toEqual(agent);
    release(app.directory);
    await inState(app, 'idle');
  });
});

describe('a host that fails as the server starts', () => {
  let stubs: string;
  let realPath: string | undefined;

  /** Puts a `tmux` of the script's first on the server's PATH, until the test's end. */
  function tmuxThatRuns(script: string): void {
    stubs = join(root, `tmux-stub-${made}`);
    mkdirSync(stubs, { recursive: true });
    const executable = join(stubs, 'tmux');
    writeFileSync(
      executable,
      `#!/bin/sh\ncase "$*" in\n*-V*) echo "tmux 3.4" ;;\n${script}\n*) exit 1 ;;\nesac\n`,
    );
    chmodSync(executable, 0o755);
    realPath = process.env.PATH;
    vi.stubEnv('PATH', `${stubs}:${realPath}`);
  }

  /** Gives the server its own tmux again. */
  function realTmux(): void {
    vi.stubEnv('PATH', realPath);
  }

  afterEach(() => {
    realTmux();
  });

  it('fails `host-unavailable` when the host cannot list its sessions, and keeps no lock', async () => {
    const app: App = { ...appOptions(), cockpit: undefined as unknown as Cockpit };
    tmuxThatRuns('*list-panes*) echo "lost server" >&2; exit 1 ;;');

    const failure = await failureOf(
      createCockpit(app.options).then((created) => {
        app.cockpit = created;
        cleanups.push(() => created.close());
      }),
    );

    realTmux();
    expect(failure).toMatchObject({ code: 'host-unavailable' });
    expect(isCockpitError(failure, 'host-unavailable')).toBe(true);
    expect((failure as Error).cause).toBeInstanceOf(SessionHostError);
    expect((failure as Error).cause).toMatchObject({ reason: 'host-failed' });
    app.cockpit = await createCockpit(app.options);
    cleanups.push(() => app.cockpit.close());
  });

  it('fails `host-unavailable` when it cannot kill a session it does not keep, closing the listener it opened and the lock', async () => {
    const agentPort = await freePort();
    const app: App = { ...appOptions(), cockpit: undefined as unknown as Cockpit };
    const options = { ...app.options, agentPort };
    tmuxThatRuns(
      '*list-panes*) echo "0.0 4242 stray" ;;\n*kill-session*) echo "cannot kill" >&2; exit 1 ;;',
    );

    const failure = await failureOf(
      createCockpit(options).then((created) => {
        app.cockpit = created;
        cleanups.push(() => created.close());
      }),
    );

    realTmux();
    expect(failure).toMatchObject({ code: 'host-unavailable' });
    const taken = createServer().listen(agentPort, '127.0.0.1');
    await once(taken, 'listening');
    await new Promise((resolve) => taken.close(resolve));
    app.cockpit = await createCockpit(options);
    cleanups.push(() => app.cockpit.close());
  });
});
