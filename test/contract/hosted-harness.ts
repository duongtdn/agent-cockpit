import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, onTestFinished } from 'vitest';
import type { AgentSession, TranscriptEntry } from '../support/agent-session.ts';
import { cameTrue, eventually } from '../support/eventually.ts';
import {
  type FakeApi,
  type LoggedRequest,
  type ScriptedAnswer,
  startFakeApi,
  toolUse,
  turn,
} from '../support/fake-api/index.ts';
import {
  type HostedTlsSite,
  type HostedTlsSiteOptions,
  LOOP_TOOL,
  startHostedTlsSite,
} from '../support/hosted-tls-site.ts';
import { blocksOf, blockText, entryBlocks } from '../support/message-blocks.ts';
import { PATIENCE } from '../support/patience.ts';
import { agentFoldersOutside } from '../support/real-agent/run-root.ts';
import { type UsersAgent, usersAgent } from '../support/real-agent/users-agent.ts';
import { runAll } from '../support/run-all.ts';
import type { SiteRequest } from '../support/site-requests.ts';
import { chooseRole, trustFolder, untilShows } from './dialog-keys.ts';
import { assertNoUnexpectedPath, boxOf, textsOf } from './harness.ts';

/**
 * The site of a hosted cockpit, met by the pinned agent started as a user
 * starts it: by the commands the site shows, over TLS, with no driver and no
 * `--settings`.
 */

/** One answer of the scripted model: given, or made of what the model was given. */
export type ModelAnswer = ScriptedAnswer | ((request: LoggedRequest) => ScriptedAnswer);

/**
 * Gives what the model was given since it last wrote: a tool's result, a
 * prompt, a notice of the agent's, joined by line breaks.
 *
 * @param request - The request that carries it.
 */
export function newlyGiven(request: LoggedRequest): string {
  const messages = request.body?.messages ?? [];
  return messages
    .slice(messages.findLastIndex(({ role }) => role === 'assistant') + 1)
    .flatMap(({ content }) => blocksOf(content).map(blockText))
    .join('\n');
}

/** An assignment's id as a text gives it, in the JSON the site hands it in; `none` when it gives none. */
export function assignmentIn(text: string): string {
  return /\{"id":"([0-9a-f-]{36})","kind":"check"/u.exec(text)?.[1] ?? 'none';
}

/** The model asks for work. */
export const asksForWork: ScriptedAnswer = turn(toolUse(LOOP_TOOL.next));

/** The model returns the assignment it was just given, by the id it reads there. */
export const returnsWhatItWasGiven = (request: LoggedRequest): ScriptedAnswer =>
  turn(
    toolUse(LOOP_TOOL.return, {
      assignment: assignmentIn(newlyGiven(request)),
      result: { holds: true },
    }),
  );

/**
 * Tells whether the agent told its model that its waiting call goes on in the
 * background: a call of the tool was given its result, in the transcript,
 * since the one still open at the site came. The transcript may lag the site,
 * and hold the result of an earlier call alone.
 */
export function waitsInTheBackground(
  site: HostedTlsSite,
  entries: readonly TranscriptEntry[],
): boolean {
  const open = site.waitingCalls().at(-1);
  if (open === undefined) return false;
  const calls = new Set(
    entries
      .flatMap(entryBlocks)
      .filter(({ type, name }) => type === 'tool_use' && name === LOOP_TOOL.next)
      .map(({ id }) => id),
  );
  return entries
    .filter(({ timestamp }) => Date.parse(String(timestamp)) >= open.at)
    .flatMap(entryBlocks)
    .some(({ type, tool_use_id }) => type === 'tool_result' && calls.has(tool_use_id));
}

/** How many times Enter is pressed on a prompt that stays in the box, as the driver does. */
const ENTER_PRESSES = 3;

/**
 * Types a prompt into the input box and submits it, as the contract rows do
 * where a hook tells it was taken: here the transcript does.
 *
 * @throws Error when it is not taken after a few Enters.
 */
export async function typesPrompt(session: AgentSession, prompt: string): Promise<void> {
  const prompts = () => textsOf(session, 'user').filter((text) => text === prompt).length;
  const before = prompts();
  await session.type(prompt);
  await eventually(
    async () => expect((await boxOf(session))?.text).toContain(prompt),
    undefined,
    PATIENCE.agentStep,
  );
  for (let enters = 1; enters <= ENTER_PRESSES; enters++) {
    await session.press('Enter');
    if (await cameTrue(() => prompts() > before, PATIENCE.submit)) return;
  }
  throw new Error(`The prompt was not taken in ${ENTER_PRESSES} Enters: ${prompt}`);
}

/** Trusts the folder as the person does, and waits until the agent takes prompts. */
export async function trustsTheFolder(session: AgentSession): Promise<void> {
  await untilShows(session, trustFolder);
  await chooseRole(session, trustFolder, 'yes');
  await eventually(
    async () => expect(await boxOf(session)).toBeDefined(),
    undefined,
    PATIENCE.agentStep,
  );
}

/** What a row is made of. */
export interface HostedRow {
  readonly api: FakeApi;
  readonly site: HostedTlsSite;
  readonly agent: UsersAgent;
  /** Adds what the scripted model answers next, in order. */
  script(...answers: readonly ModelAnswer[]): void;
  /** What the model was given in each request so far, since it last wrote. */
  given(): readonly string[];
  /** Waits for what a step of the agent's brings: a request nothing was scripted for, or a fault of the site's, ends the wait. */
  until<T>(check: () => T | Promise<T>, patienceMs?: number): Promise<T>;
  /**
   * Writes, as the agent does once its person answered "don't ask again" to
   * each of the loop's tools it calls here, that they run without an ask.
   */
  remembersItsTools(): Promise<void>;
  /** Starts the agent of a folder whose entry is there, trusts it, and waits until it listed the site's tools. */
  connects(): Promise<AgentSession>;
  /**
   * Waits until the agent waits for work in the background, its turn ended:
   * the call is open at the site, the model was told it goes on, and what it
   * then said is recorded.
   */
  waits(session: AgentSession, said: string): Promise<void>;
  /** Waits until an assignment is done, and gives the calls that returned it. */
  done(id: string): Promise<readonly SiteRequest[]>;
}

/** What a test chooses about its row. */
export interface HostedRowOptions extends HostedTlsSiteOptions {
  /** Variables the agent is given beside its recipe. */
  readonly variables?: Readonly<Record<string, string>>;
}

/** A move of a waiting call to the background after 4 s, in place of the agent's 120. */
export const MOVED_SOON = { CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '4000' } as const;

/**
 * Starts the site, a scripted API and the folders of an agent that talks to
 * both, for the running test, and ends them when it finishes, passed or
 * failed; nothing of the agent's runs yet. The test then fails if the agent
 * asked for what nothing was scripted, if the site went wrong, or if a process
 * or a file was left.
 */
export async function startHostedRow(options: HostedRowOptions = {}): Promise<HostedRow> {
  const { variables, ...siteOptions } = options;
  const closers: (() => Promise<void>)[] = [];
  const finalChecks: (() => void | Promise<void>)[] = [];
  onTestFinished(() => runAll([...closers.reverse(), ...finalChecks]));

  const answers: ModelAnswer[] = [];
  const api = await startFakeApi({
    fallback: (request) => {
      const next = answers.shift();
      return typeof next === 'function' ? next(request) : next;
    },
  });
  closers.push(() => api.close());
  finalChecks.push(
    () => api.assertNothingUnexpected(),
    () => assertNoUnexpectedPath(api),
  );
  const site = await startHostedTlsSite(siteOptions);
  closers.push(() => site.close());
  const assertNoFault = () => expect(site.faults()).toEqual([]);
  finalChecks.push(assertNoFault);
  const agent = await usersAgent({
    api: { kind: 'scripted', origin: api.baseUrl },
    endpoint: site.origin,
    plainPort: site.plainPort,
    certificate: site.certificate,
    ...(variables === undefined ? {} : { variables }),
  });
  closers.push(() => agent.close());
  finalChecks.push(() => assertNothingLeftOf(agent.root));

  const until: HostedRow['until'] = (check, patienceMs = PATIENCE.agentStep) =>
    eventually(
      check,
      () => {
        api.assertNothingUnexpected();
        assertNoFault();
      },
      patienceMs,
    );
  return {
    api,
    site,
    agent,
    script: (...more) => void answers.push(...more),
    given: () =>
      api
        .requests()
        .filter(({ kind }) => kind === 'conversation')
        .map(newlyGiven),
    until,
    async remembersItsTools() {
      const folder = join(agent.workFolder, '.claude');
      await mkdir(folder);
      const permissions = { allow: [LOOP_TOOL.next, LOOP_TOOL.return] };
      await writeFile(
        join(folder, 'settings.local.json'),
        `${JSON.stringify({ permissions }, null, 2)}\n`,
      );
    },
    async connects() {
      const from = site.requests().length;
      const session = await agent.start(site.commands.start);
      await trustsTheFolder(session);
      await until(() =>
        expect(
          site
            .requests()
            .slice(from)
            .find(({ asks }) => asks === 'tools/list')?.status,
        ).toBe(200),
      );
      return session;
    },
    waits: (session, said) =>
      until(() => {
        expect(waitsInTheBackground(site, session.transcript())).toBe(true);
        expect(textsOf(session, 'assistant').at(-1)).toBe(said);
        expect(site.presence()).toBe('waiting');
      }),
    async done(id) {
      await until(() => expect(site.statesOf(id).at(-1)?.state).toBe('done'));
      return site
        .requests()
        .filter(
          ({ tool, arguments: given }) => tool === 'return_check' && given?.assignment === id,
        );
    },
  };
}

/**
 * Checks that nothing is left of a run whose root is removed.
 *
 * @throws When a process still names the root, or something of the agent's was written outside it.
 */
export async function assertNothingLeftOf(root: string): Promise<void> {
  expect(existsSync(root)).toBe(false);
  expect(agentFoldersOutside(root)).toEqual([]);
  // A process the agent started ends a moment after it.
  await eventually(() => expect(processesNaming(root)).toEqual([]), undefined, PATIENCE.exit);
}

/** The processes whose arguments name a path, on a system that has `/proc`. */
function processesNaming(path: string): string[] {
  if (!existsSync('/proc/self/cmdline')) return [];
  return readdirSync('/proc')
    .filter((name) => /^\d+$/u.test(name) && Number(name) !== process.pid)
    .flatMap((name) => {
      try {
        const command = readFileSync(join('/proc', name, 'cmdline'), 'utf8');
        return command.includes(path) ? [`${name} ${command.replaceAll('\0', ' ')}`] : [];
      } catch {
        return []; // It ended meanwhile.
      }
    });
}

/**
 * Waits until the session's first prompt is in its transcript.
 *
 * @returns The permission mode it was submitted in, as the transcript records it.
 */
export function modeOfTheFirstPrompt(session: AgentSession): Promise<unknown> {
  return eventually(
    () => {
      const prompt = session
        .transcript()
        .find(({ permissionMode }) => permissionMode !== undefined);
      expect(prompt).toBeDefined();
      return prompt?.permissionMode;
    },
    undefined,
    PATIENCE.agentStep,
  );
}
