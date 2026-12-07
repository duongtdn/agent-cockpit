import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eventually } from '../support/eventually.ts';
import {
  batchWhoseCalls,
  CANNOT_PLAY_STATUS,
  OF_THE_SESSION,
  ofTheCall,
  STOP_WITH_NO_TASK,
  TERMINATED_STATUS,
} from '../support/fake-agent/agent.ts';
import { fakeAgentCommand } from '../support/fake-agent/launching.ts';
import {
  type AskedCall,
  answerInTerminal,
  release,
  type Step,
  writeScript,
} from '../support/fake-agent/script.ts';
import { transcriptPathFor } from '../support/fake-agent/transcript.ts';
import { versionOutput } from '../support/fake-agent/version.ts';
import { type HookReceiver, startHookReceiver } from '../support/hooks/hook-receiver.ts';
import type { CallOutcome } from '../support/hooks/payload-recording.ts';
import { recordedPayload } from '../support/recorded-hooks.ts';

let root: string;
let configFolder: string;
let receiver: HookReceiver;
let runs = 0;
const running: ChildProcess[] = [];

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'cockpit-fake-agent-')));
  configFolder = join(root, 'config');
});

beforeEach(async () => {
  receiver = await startHookReceiver();
});

afterEach(async () => {
  for (const child of running.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await once(child, 'close');
    }
  }
  await receiver.close();
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

/** A fake agent run as a process of the test's own, with Claude Code's command line. */
interface Run {
  readonly child: ChildProcess;
  readonly folder: string;
  readonly sessionId: string;
  /** Fulfilled once the process ended, with its status, its error output and all it printed. */
  readonly ended: Promise<{ status: number | null; errors: string; printed: string }>;
}

function run(
  options: {
    script?: readonly Step[];
    prompt?: string;
    resume?: boolean;
    environment?: Record<string, string | undefined>;
    /** The MCP configuration file the launch names, as the cockpit's names its channel's. */
    mcpConfig?: string;
  } = {},
): Run {
  runs += 1;
  const folder = join(root, `work-${runs}`);
  mkdirSync(folder);
  if (options.script !== undefined) writeScript(folder, options.script);
  const settingsFile = join(root, `settings-${runs}.json`);
  writeFileSync(settingsFile, JSON.stringify(receiver.settings()));
  const sessionId = randomUUID();
  const agent = fakeAgentCommand();
  const child = spawn(
    agent.command,
    [
      ...agent.args,
      options.resume === true ? '--resume' : '--session-id',
      sessionId,
      '--settings',
      settingsFile,
      '--permission-mode',
      'default',
      ...(options.mcpConfig === undefined ? [] : ['--mcp-config', options.mcpConfig]),
      ...(options.prompt === undefined ? [] : ['--', options.prompt]),
    ],
    {
      cwd: folder,
      env: options.environment ?? { PATH: process.env.PATH, CLAUDE_CONFIG_DIR: configFolder },
    },
  );
  running.push(child);
  let errors = '';
  let printed = '';
  child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
    errors += chunk;
  });
  child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
    printed += chunk;
  });
  const ended = once(child, 'close').then(([status]) => ({
    status: status as number | null,
    errors,
    printed,
  }));
  return { child, folder, sessionId, ended };
}

/** The values the run's payloads carry: its session's. */
function valuesOf({ folder, sessionId }: Run) {
  const transcriptPath = transcriptPathFor(configFolder, folder, sessionId);
  return { sessionId, transcriptPath, cwd: folder, root: dirname(folder) };
}

/** The payloads the receiver got by HTTP, in order. */
const posted = () => receiver.received.filter((hook) => hook.via === 'http');

/** The events the receiver got by HTTP, in order. */
const postedEvents = () => posted().map((hook) => hook.event);

/** The call a turn asks for in these tests. */
const CALL: AskedCall = {
  tool: 'Bash',
  input: { command: 'touch b.txt', description: 'Create b.txt' },
};

/** A turn on the launch's prompt that asks for {@link CALL}. */
const ASKING_TURN: Step = { do: 'turn', reply: 'Made b.txt.', asks: [CALL] };

/** {@link ASKING_TURN}, then the agent's own exit: what it fired is all there once it ended. */
const ASK_THEN_EXIT: readonly Step[] = [ASKING_TURN, { do: 'exit' }];

/** {@link ASKING_TURN}, then a wait: the process, and any connection it left open, stay. */
const ASK_THEN_HOLD: readonly Step[] = [ASKING_TURN, { do: 'hold' }];

/** The reply of a `PermissionRequest` hook that decides, as the cockpit writes one. */
const decision = (decided: Record<string, unknown>) => ({
  hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: decided },
});

/** The transcript's entries, parsed, in order; none before the file is written. */
function transcriptEntries(agent: Run): Record<string, unknown>[] {
  const path = valuesOf(agent).transcriptPath;
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** The texts of the transcript's entries of text, in order: a prompt, a text, a marker. */
function transcriptTexts(agent: Run): string[] {
  return transcriptEntries(agent).flatMap((entry) => {
    const content = (entry.message as { content?: unknown } | undefined)?.content;
    if (typeof content === 'string') return [content];
    const [block] = Array.isArray(content) ? (content as { type: string; text?: string }[]) : [];
    return block?.type === 'text' && block.text !== undefined ? [block.text] : [];
  });
}

/** What each entry of the transcript is: `user`, `assistant text`, `assistant tool_use`, `system <subtype>`. */
function transcriptKinds(agent: Run): string[] {
  return transcriptEntries(agent).map((entry) => {
    if (entry.type === 'system') return `system ${entry.subtype}`;
    const content = (entry.message as { content?: unknown }).content;
    const [block] = Array.isArray(content) ? (content as { type: string }[]) : [];
    return entry.type === 'assistant' ? `assistant ${block?.type}` : 'user';
  });
}

/** Waits for something the run brings; fails with what it said if it ended first. */
async function whileRunning<T>(agent: Run, waiting: Promise<T>): Promise<T> {
  const ended = agent.ended.then(({ status, errors }) => {
    throw new Error(`the fake agent ended with ${status}: ${errors}`);
  });
  ended.catch(() => {});
  return Promise.race([waiting, ended]);
}

/** Runs a script that asks, its `PermissionRequest` held, and gives the held hook. */
async function asking(script: readonly Step[] = ASK_THEN_EXIT) {
  receiver.hold('PermissionRequest');
  const agent = run({ script, prompt: 'Make b.txt' });
  const permission = await whileRunning(agent, receiver.next('PermissionRequest'));
  return { agent, permission };
}

describe('the fake agent', () => {
  it("says the pinned agent's version on --version, as Claude Code does, and starts nothing", async () => {
    const agent = fakeAgentCommand();
    const child = spawn(agent.command, [...agent.args, '--version'], {
      env: { PATH: process.env.PATH },
    });
    let output = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      output += chunk;
    });
    const [status] = await once(child, 'close');

    expect(status).toBe(0);
    expect(output).toMatch(/^\d+\.\d+\.\d+ \(Claude Code\)\n$/);
    expect(receiver.events()).toEqual([]);
  });

  it('says the version a test sets', async () => {
    const agent = fakeAgentCommand();
    const child = spawn(agent.command, [...agent.args, '--version'], {
      env: { PATH: process.env.PATH, FAKE_AGENT_VERSION: '99.0.0' },
    });
    let output = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      output += chunk;
    });
    await once(child, 'close');

    expect(output).toBe(versionOutput('99.0.0'));
  });

  it("refuses to run without a configuration folder of the test's: it never writes the person's", async () => {
    const { ended } = run({ script: [], environment: { PATH: process.env.PATH } });

    const { status, errors } = await ended;
    expect(status).toBe(1);
    expect(errors).toContain('CLAUDE_CONFIG_DIR is not set');
    expect(receiver.events()).toEqual([]);
  });

  it("plays a turn on the launch's prompt with the payloads recorded of the real agent, its session's values in them, and draws nothing", async () => {
    const agent = run({ script: [{ do: 'turn', reply: 'Explained.' }], prompt: 'Explain a.ts' });
    const values = valuesOf(agent);

    await receiver.next('Stop');

    expect(posted().map((hook) => hook.payload)).toEqual([
      { ...recordedPayload('UserPromptSubmit', OF_THE_SESSION, values), prompt: 'Explain a.ts' },
      {
        ...recordedPayload('Stop', STOP_WITH_NO_TASK, values),
        last_assistant_message: 'Explained.',
      },
    ]);
    expect((await receiver.next('SessionStart')).payload).toEqual(
      recordedPayload('SessionStart', { source: 'startup' }, values),
    );
    expect(existsSync(values.transcriptPath)).toBe(true);
    agent.child.kill('SIGTERM');
    expect((await agent.ended).printed).toBe('');
  });

  it('works on the prompt until it is ended: SIGTERM fires SessionEnd, then it exits with 143', async () => {
    const agent = run({ script: [{ do: 'stay-busy' }], prompt: 'Explain a.ts' });
    await receiver.next('UserPromptSubmit');

    agent.child.kill('SIGTERM');

    expect((await agent.ended).status).toBe(TERMINATED_STATUS);
    expect((await receiver.next('SessionEnd')).payload).toEqual(
      recordedPayload('SessionEnd', { reason: 'other' }, valuesOf(agent)),
    );
  });

  it('holds until the test releases it, then exits by itself: SessionEnd of its own exit, status 0', async () => {
    const agent = run({ script: [{ do: 'hold' }, { do: 'exit' }] });
    await receiver.next('SessionStart');
    expect(agent.child.exitCode).toBeNull();

    release(agent.folder);

    expect((await agent.ended).status).toBe(0);
    expect((await receiver.next('SessionEnd')).payload).toEqual(
      recordedPayload('SessionEnd', { reason: 'prompt_input_exit' }, valuesOf(agent)),
    );
  });

  /** Waits for the run's `SessionStart`; fails with what it said if it ended first. */
  async function started(agent: Run): Promise<void> {
    await whileRunning(agent, receiver.next('SessionStart'));
  }

  it("holds before the turn that takes the launch's prompt, as an agent yet to take it: SessionStart, nothing until released, then the turn", async () => {
    const agent = run({
      script: [{ do: 'hold' }, { do: 'turn', reply: 'Explained.' }, { do: 'exit' }],
      prompt: 'Explain a.ts',
    });

    await started(agent);
    expect(postedEvents()).not.toContain('UserPromptSubmit');
    expect(transcriptEntries(agent)).toEqual([]);
    expect(agent.child.exitCode).toBeNull();

    release(agent.folder);

    expect((await agent.ended).status).toBe(0);
    expect(postedEvents()).toEqual(['UserPromptSubmit', 'Stop', 'SessionEnd']);
    expect(transcriptTexts(agent)).toEqual(['Explain a.ts', 'Explained.']);
  });

  it('holds a turn once its prompt is taken, as a model at work: UserPromptSubmit and its entry, nothing until released, then Stop and its entry', async () => {
    const agent = run({
      script: [{ do: 'turn', reply: 'Explained.', holdAfterPrompt: true }, { do: 'exit' }],
      prompt: 'Explain a.ts',
    });

    await started(agent);
    await receiver.next('UserPromptSubmit');
    await eventually(() => expect(transcriptKinds(agent)).toEqual(['user']));
    expect(postedEvents()).not.toContain('Stop');
    expect(agent.child.exitCode).toBeNull();

    release(agent.folder);

    expect((await agent.ended).status).toBe(0);
    expect(postedEvents()).toEqual(['UserPromptSubmit', 'Stop', 'SessionEnd']);
    expect(transcriptKinds(agent)).toEqual(['user', 'assistant text', 'system stop_hook_summary']);
  });

  describe('asks for a call', () => {
    /** What the run's payloads of the call carry: its turn's prompt id, and its PreToolUse's id. */
    function idsOf(agent: Run) {
      const values = valuesOf(agent);
      return {
        prompt_id: recordedPayload('UserPromptSubmit', OF_THE_SESSION, values).prompt_id,
        tool_use_id: recordedPayload('PreToolUse', ofTheCall(CALL.tool), values).tool_use_id,
      };
    }

    /** The recorded PostToolBatch of a call that ended so, made the run's call's. */
    function batchOfTheCall(agent: Run, outcome: CallOutcome, call: Record<string, unknown> = {}) {
      const { prompt_id, tool_use_id } = idsOf(agent);
      const batch = recordedPayload('PostToolBatch', batchWhoseCalls(outcome), valuesOf(agent));
      const [recordedCall] = batch.tool_calls as Record<string, unknown>[];
      return {
        ...batch,
        prompt_id,
        tool_calls: [
          { ...recordedCall, tool_name: CALL.tool, tool_input: CALL.input, tool_use_id, ...call },
        ],
      };
    }

    it("fires the recorded PreToolUse then PermissionRequest for the call, its turn's prompt id in both, and waits on the held hook", async () => {
      const { agent, permission } = await asking();
      const values = valuesOf(agent);
      const { prompt_id } = idsOf(agent);

      expect(postedEvents()).toEqual(['UserPromptSubmit', 'PreToolUse', 'PermissionRequest']);
      expect(posted()[1]?.payload).toEqual({
        ...recordedPayload('PreToolUse', ofTheCall(CALL.tool), values),
        tool_input: CALL.input,
        prompt_id,
      });
      expect(permission.payload).toEqual({
        ...recordedPayload('PermissionRequest', ofTheCall(CALL.tool), values),
        tool_input: CALL.input,
        prompt_id,
      });
      expect(permission.isOpen()).toBe(true);
    });

    it('on allow, fires PostToolUse of the call and the PostToolBatch of a call that ran, then ends the turn', async () => {
      const { agent, permission } = await asking();

      permission.answer(decision({ behavior: 'allow' }));

      expect((await agent.ended).status).toBe(0);
      expect((await receiver.next('PostToolUse')).payload).toEqual({
        ...recordedPayload('PostToolUse', ofTheCall(CALL.tool), valuesOf(agent)),
        tool_input: CALL.input,
        ...idsOf(agent),
      });
      expect((await receiver.next('PostToolBatch')).payload).toEqual(batchOfTheCall(agent, 'ran'));
      expect(postedEvents().slice(3)).toEqual([
        'PostToolUse',
        'PostToolBatch',
        'Stop',
        'SessionEnd',
      ]);
    });

    it("writes a turn's texts after its asks and before its end's entry: one assistant text entry each, whole; no MessageDisplay", async () => {
      const texts = ['Made it.', 'Checked it.'];
      const { agent, permission } = await asking([{ ...ASKING_TURN, texts }, { do: 'exit' }]);

      permission.answer(decision({ behavior: 'allow' }));

      expect((await agent.ended).status).toBe(0);
      expect(transcriptKinds(agent)).toEqual([
        'user',
        'assistant tool_use',
        'user',
        'assistant text',
        'assistant text',
        'assistant text',
        'system stop_hook_summary',
      ]);
      expect(transcriptTexts(agent)).toEqual(['Make b.txt', ...texts, 'Made b.txt.']);
      expect(postedEvents().slice(3)).toEqual([
        'PostToolUse',
        'PostToolBatch',
        'Stop',
        'SessionEnd',
      ]);
    });

    it("writes the call's result once its PostToolUse was posted, in the kept transcript's shape", async () => {
      receiver.hold('PostToolUse');
      const { agent, permission } = await asking();
      permission.answer(decision({ behavior: 'allow' }));

      const after = await receiver.next('PostToolUse');
      expect(transcriptKinds(agent)).toEqual(['user', 'assistant tool_use']);
      after.answer({});
      expect((await agent.ended).status).toBe(0);

      const { tool_use_id } = idsOf(agent);
      const result = transcriptEntries(agent)[2] as Record<string, unknown>;
      expect(result).toMatchObject({
        type: 'user',
        promptId: idsOf(agent).prompt_id,
        message: {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id, is_error: false, content: expect.any(String) },
          ],
        },
      });
      // The kept entry's shape: its keys hold the fake's, its message's and its block's are the same.
      const kept = JSON.parse(
        readFileSync(
          new URL('../fixtures/transcripts/turn-with-calls.jsonl', import.meta.url),
          'utf8',
        ).split('\n')[4] as string,
      ) as Record<string, unknown>;
      const keysOf = (entry: Record<string, unknown>) => {
        const message = entry.message as { content: Record<string, unknown>[] };
        return [Object.keys(message).sort(), Object.keys(message.content[0] as object).sort()];
      };
      expect(keysOf(result)).toEqual(keysOf(kept));
      expect(Object.keys(result).filter((key) => !(key in kept))).toEqual([]);
    });

    it("writes a denied call's result, an error holding the deny's message, once its PostToolBatch was posted", async () => {
      receiver.hold('PostToolBatch');
      const { agent, permission } = await asking();
      permission.answer(decision({ behavior: 'deny', message: 'Not now' }));

      const batch = await receiver.next('PostToolBatch');
      expect(transcriptKinds(agent)).toEqual(['user', 'assistant tool_use']);
      batch.answer({});
      expect((await agent.ended).status).toBe(0);

      expect(transcriptEntries(agent)[2]).toMatchObject({
        type: 'user',
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: idsOf(agent).tool_use_id,
              is_error: true,
              content: 'Not now',
            },
          ],
        },
      });
    });

    it('writes the entries the order waits on, each after its hook: the prompt with its id, the call with its id, the end', async () => {
      receiver.hold('UserPromptSubmit');
      receiver.hold('PreToolUse');
      receiver.hold('PermissionRequest');
      receiver.hold('Stop');
      const agent = run({ script: ASK_THEN_EXIT, prompt: 'Make b.txt' });

      const submitted = await receiver.next('UserPromptSubmit');
      expect(transcriptEntries(agent)).toEqual([]);
      submitted.answer({});
      const before = await receiver.next('PreToolUse');
      const [prompt] = transcriptEntries(agent);
      expect(prompt).toMatchObject({
        type: 'user',
        promptId: (submitted.payload as Record<string, unknown>).prompt_id,
        promptSource: 'typed',
        message: { role: 'user', content: 'Make b.txt' },
      });
      expect(transcriptKinds(agent)).toEqual(['user']);
      before.answer({});
      const permission = await receiver.next('PermissionRequest');
      expect(transcriptEntries(agent)[1]).toMatchObject({
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [
            {
              type: 'tool_use',
              id: (before.payload as Record<string, unknown>).tool_use_id,
              name: CALL.tool,
              input: CALL.input,
            },
          ],
        },
      });
      permission.answer(decision({ behavior: 'allow' }));
      const stop = await receiver.next('Stop');
      expect(transcriptKinds(agent).at(-1)).toBe('assistant text');
      stop.answer({});

      expect((await agent.ended).status).toBe(0);
      expect(transcriptKinds(agent).at(-1)).toBe('system stop_hook_summary');
    });

    it.each([
      [
        'with a message, the message its result',
        { message: 'Not now' },
        { tool_response: 'Not now' },
      ],
      ["bare, the agent's own text its result", {}, {}],
    ])(
      'on deny %s, fires the PostToolBatch of a denied call, the call not run, and ends the turn',
      async (_how, message, call) => {
        const { agent, permission } = await asking();

        permission.answer(decision({ behavior: 'deny', ...message }));

        expect((await agent.ended).status).toBe(0);
        expect((await receiver.next('PostToolBatch')).payload).toEqual(
          batchOfTheCall(agent, 'denied', call),
        );
        expect(postedEvents().slice(3)).toEqual(['PostToolBatch', 'Stop', 'SessionEnd']);
      },
    );

    it('on deny with interrupt, ends the turn as an interruption: the marker in the transcript, no Stop', async () => {
      const { agent, permission } = await asking();

      permission.answer(decision({ behavior: 'deny', interrupt: true }));

      expect((await agent.ended).status).toBe(0);
      expect(postedEvents().slice(3)).toEqual(['SessionEnd']);
      expect(transcriptTexts(agent)).toEqual([
        'Make b.txt',
        '[Request interrupted by user for tool use]',
      ]);
    });

    it("on the person's Esc, closes the held connection and ends the turn as an interruption", async () => {
      const { agent, permission } = await asking();

      answerInTerminal(agent.folder, 'esc');

      await permission.closedBySender;
      expect((await agent.ended).status).toBe(0);
      expect(postedEvents().slice(3)).toEqual(['SessionEnd']);
      expect(transcriptTexts(agent).at(-1)).toBe('[Request interrupted by user for tool use]');
    });

    it("on the person's Yes, fires PostToolUse and the PostToolBatch of a call that ran, the connection left open, the turn going on", async () => {
      const { agent, permission } = await asking(ASK_THEN_HOLD);

      answerInTerminal(agent.folder, 'yes');

      await receiver.next('Stop');
      expect((await receiver.next('PostToolBatch')).payload).toEqual(batchOfTheCall(agent, 'ran'));
      expect(postedEvents().slice(3)).toEqual(['PostToolUse', 'PostToolBatch', 'Stop']);
      expect(permission.isOpen()).toBe(true);
    });

    it('waits for the person in the terminal when the server drops the held connection, and goes on alive on their Yes', async () => {
      const { agent, permission } = await asking(ASK_THEN_HOLD);

      permission.drop();
      answerInTerminal(agent.folder, 'yes');

      await receiver.next('PostToolUse');
      await receiver.next('Stop');
      expect(postedEvents().slice(3)).toEqual(['PostToolUse', 'PostToolBatch', 'Stop']);
      expect(agent.child.exitCode).toBeNull();
    });

    it("on the person's amended No, fires the PostToolBatch of a refused call, the connection left open, the turn going on", async () => {
      const { agent, permission } = await asking(ASK_THEN_HOLD);

      answerInTerminal(agent.folder, 'amended-no');

      await receiver.next('Stop');
      expect((await receiver.next('PostToolBatch')).payload).toEqual(
        batchOfTheCall(agent, 'refused'),
      );
      expect(postedEvents().slice(3)).toEqual(['PostToolBatch', 'Stop']);
      expect(permission.isOpen()).toBe(true);
    });
  });

  describe("calls the app's channel", () => {
    /** The name the launch's MCP configuration gives the channel's server: not the recorded one. */
    const SERVER = 'app-1';
    const AUTHORIZATION = 'Bearer channel-token';
    const REVIEW = { message: 'awaitReview', input: { summary: 'Two floors.' } };
    const TOOL = `mcp__${SERVER}__${REVIEW.message}`;
    const RECORDED_TOOL = `mcp__house__${REVIEW.message}`;

    /** A message the stand-in got: its headers and its JSON-RPC body. */
    interface Arrived {
      readonly headers: IncomingHttpHeaders;
      readonly body: Record<string, unknown>;
    }

    let arrived: Arrived[];
    let streams: ServerResponse[];
    let closeServer: () => Promise<void>;

    /**
     * Stands for the channel's endpoint: a `tools/call` answered as an event
     * stream from the start and kept open, any other message 202. Writes
     * the launch's MCP configuration naming it, and gives its path.
     */
    async function standInChannel(): Promise<string> {
      arrived = [];
      streams = [];
      const server = createServer((request, response) => {
        let text = '';
        request.setEncoding('utf8').on('data', (chunk: string) => {
          text += chunk;
        });
        request.on('end', () => {
          const body = JSON.parse(text) as Record<string, unknown>;
          arrived.push({ headers: request.headers, body });
          if (body.method === 'tools/call') {
            response.writeHead(200, { 'content-type': 'text/event-stream' });
            response.flushHeaders();
            streams.push(response);
          } else {
            response.writeHead(202).end();
          }
        });
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      closeServer = () => {
        server.closeAllConnections();
        return new Promise((resolve) => server.close(() => resolve()));
      };
      const { port } = server.address() as AddressInfo;
      const config = join(root, `mcp-${randomUUID()}.json`);
      writeFileSync(
        config,
        JSON.stringify({
          mcpServers: {
            [SERVER]: {
              type: 'http',
              url: `http://127.0.0.1:${port}/mcp`,
              headers: { Authorization: AUTHORIZATION },
              timeout: 3_600_000,
            },
          },
        }),
      );
      return config;
    }

    afterEach(async () => {
      await closeServer();
    });

    /** Runs a turn that calls the channel, and waits until its `tools/call` arrived. */
    async function calling(): Promise<{ agent: Run; call: Arrived }> {
      const mcpConfig = await standInChannel();
      const agent = run({
        script: [{ do: 'turn', reply: 'Reviewed.', channelCall: REVIEW }],
        prompt: 'Ask for a review',
        mcpConfig,
      });
      const call = await whileRunning(
        agent,
        eventually(() => {
          const found = arrived.find((message) => message.body.method === 'tools/call');
          expect(found).toBeDefined();
          return found as Arrived;
        }),
      );
      return { agent, call };
    }

    it("fires the recorded PreToolUse of the channel's tool, named by the launch's server, records the call with that hook's id, then posts tools/call with the configuration's headers and that id in _meta", async () => {
      const { agent, call } = await calling();
      const values = valuesOf(agent);
      const recorded = recordedPayload('PreToolUse', ofTheCall(RECORDED_TOOL), values);
      const before = posted()[1]?.payload as Record<string, unknown>;

      expect(postedEvents()).toEqual(['UserPromptSubmit', 'PreToolUse']);
      expect(before).toEqual({
        ...recorded,
        tool_name: TOOL,
        tool_input: REVIEW.input,
        prompt_id: recordedPayload('UserPromptSubmit', OF_THE_SESSION, values).prompt_id,
        mcp_server: { ...(recorded.mcp_server as object), name: SERVER },
      });
      expect(transcriptEntries(agent)[1]).toMatchObject({
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', id: before.tool_use_id, name: TOOL, input: REVIEW.input }],
        },
      });
      expect(call.headers.authorization).toBe(AUTHORIZATION);
      expect(call.headers.accept).toBe('application/json, text/event-stream');
      expect(call.body).toEqual({
        jsonrpc: '2.0',
        id: expect.any(Number),
        method: 'tools/call',
        params: {
          name: REVIEW.message,
          arguments: REVIEW.input,
          _meta: { 'claudecode/toolUseId': before.tool_use_id, progressToken: call.body.id },
        },
      });
    });

    it("takes no notice of the stream closed with no result; Esc then records the interruption, fires no hook, sends the call's cancellation, and ends the turn alive", async () => {
      const { agent, call } = await calling();

      streams[0]?.end();
      answerInTerminal(agent.folder, 'esc');

      await eventually(() =>
        expect(transcriptTexts(agent).at(-1)).toBe('[Request interrupted by user for tool use]'),
      );
      await eventually(() =>
        expect(arrived.map((message) => message.body.method)).toEqual([
          'tools/call',
          'notifications/cancelled',
        ]),
      );
      expect(arrived[1]?.body).toMatchObject({
        params: { requestId: call.body.id },
      });
      expect(arrived[1]?.headers.authorization).toBe(AUTHORIZATION);
      expect(postedEvents()).toEqual(['UserPromptSubmit', 'PreToolUse']);
      expect(agent.child.exitCode).toBeNull();
    });

    it("refuses a result on the stream, saying why, with status 70: the agent's PostToolUse of its own channel call was never recorded", async () => {
      const { agent, call } = await calling();

      streams[0]?.write(
        `data: ${JSON.stringify({ jsonrpc: '2.0', id: call.body.id, result: { content: [] } })}\n\n`,
      );

      const { status, errors } = await agent.ended;
      expect(status).toBe(CANNOT_PLAY_STATUS);
      expect(errors).toContain('result');
      expect(postedEvents()).toEqual(['UserPromptSubmit', 'PreToolUse']);
    });

    it("waits for the channel's call before it ends an ask's batch: Yes fires the ask's PostToolUse and no PostToolBatch; Esc then ends the turn", async () => {
      receiver.hold('PermissionRequest');
      const mcpConfig = await standInChannel();
      const agent = run({
        script: [
          { do: 'turn', reply: 'Reviewed.', channelCall: REVIEW, asks: [CALL] },
          { do: 'hold' },
        ],
        prompt: 'Ask for a review',
        mcpConfig,
      });
      await whileRunning(agent, receiver.next('PermissionRequest'));
      const [channelCall, ownCall] = transcriptEntries(agent)
        .slice(1)
        .map((entry) => (entry.message as { content: { id: string }[] }).content[0]?.id);
      expect(channelCall).not.toBe(ownCall);

      answerInTerminal(agent.folder, 'yes');
      await receiver.next('PostToolUse');
      answerInTerminal(agent.folder, 'esc');

      await eventually(() =>
        expect(transcriptTexts(agent).at(-1)).toBe('[Request interrupted by user for tool use]'),
      );
      expect(postedEvents()).toEqual([
        'UserPromptSubmit',
        'PreToolUse',
        'PreToolUse',
        'PermissionRequest',
        'PostToolUse',
      ]);
      expect(agent.child.exitCode).toBeNull();
    });
  });

  it("records an ask's call only once the test releases it, its PermissionRequest held meanwhile; Yes then fires its PostToolUse", async () => {
    const lagging: AskedCall = { ...CALL, recordWhenReleased: true };
    const { agent, permission } = await asking([
      { do: 'turn', reply: 'Made b.txt.', asks: [lagging] },
      { do: 'hold' },
    ]);
    expect(transcriptKinds(agent)).toEqual(['user']);

    release(agent.folder);

    await eventually(() => expect(transcriptKinds(agent)).toEqual(['user', 'assistant tool_use']));
    expect(transcriptEntries(agent)[1]).toMatchObject({
      message: {
        content: [
          {
            type: 'tool_use',
            id: (posted()[1] as { payload: Record<string, unknown> }).payload.tool_use_id,
            name: CALL.tool,
            input: CALL.input,
          },
        ],
      },
    });
    expect(permission.isOpen()).toBe(true);
    answerInTerminal(agent.folder, 'yes');
    await receiver.next('PostToolUse');
    await receiver.next('Stop');
  });

  it('ends on SIGHUP as on SIGTERM, as the agent does when its terminal goes: SessionEnd `other`, then it exits', async () => {
    const agent = run({ script: [{ do: 'stay-busy' }], prompt: 'Explain a.ts' });
    await receiver.next('UserPromptSubmit');

    agent.child.kill('SIGHUP');

    expect((await receiver.next('SessionEnd')).payload).toEqual(
      recordedPayload('SessionEnd', { reason: 'other' }, valuesOf(agent)),
    );
    expect((await agent.ended).status).toBe(TERMINATED_STATUS);
  });

  it.each([
    ['a step it does not play', { script: [{ do: 'type' }] as unknown as Step[] }, 'step 1'],
    ['a prompt its script does not take', { script: [], prompt: 'hi' }, 'no step takes it'],
    ['a resumed conversation', { script: [], resume: true }, '--resume'],
  ])('refuses %s, saying why, with status 70', async (_what, options, why) => {
    const { status, errors } = await run(options).ended;

    expect(status).toBe(CANNOT_PLAY_STATUS);
    expect(errors).toContain(why);
    expect(receiver.events()).toEqual([]);
  });
});
