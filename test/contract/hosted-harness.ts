import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, onTestFinished } from 'vitest';
import { z } from 'zod';
import { assignment, defineChannel } from '../../src/channel/index.ts';
import { type ClaudeCodeSetup, claudeCodeSetup } from '../../src/claude-code/index.ts';
import {
  type ChannelAssignment,
  createHostedCockpit,
  type HostedCockpit,
} from '../../src/hosted/index.ts';
import type { AgentSession, TranscriptEntry } from '../support/agent-session.ts';
import { cameTrue, eventually } from '../support/eventually.ts';
import {
  type FakeApi,
  type LoggedRequest,
  type RequestMessage,
  type ScriptedAnswer,
  startFakeApi,
  toolUse,
  turn,
} from '../support/fake-api/index.ts';
import { HttpAgent } from '../support/http-agent.ts';
import { PATIENCE } from '../support/patience.ts';
import { agentFoldersOutside } from '../support/real-agent/run-root.ts';
import { type UsersAgent, usersAgent } from '../support/real-agent/users-agent.ts';
import { runAll } from '../support/run-all.ts';
import { noteState } from '../support/timeline.ts';
import { chooseRole, trustFolder, untilShows } from './dialog-keys.ts';
import { assertNoUnexpectedPath, boxOf, textsOf } from './harness.ts';

/**
 * An app's own site with a hosted cockpit, met by the pinned agent started as
 * a user starts it: by the commands the site shows, over TLS, with no driver
 * and no `--settings`. The site sees every request of the agent's, and tells
 * it on one clock with what the app is told of the assignments and of the
 * agent's presence.
 */

/** The site's name for its server, its one user and the place their agent works at. */
export const QUEST = 'quest';
const USER = 'ann';
export const PLACE = 'rust';

/** The site's declaration: work that a model does with no tool of its own. */
export const CLAIMS = defineChannel({
  check: assignment({
    description: 'Check whether a claim holds, with no tool: by thinking alone.',
    input: z.object({ claim: z.string() }),
    output: z.object({ holds: z.boolean() }),
  }),
});

/** The tools of the loop, as the agent names them. */
export const LOOP_TOOL = {
  next: `mcp__${QUEST}__next_assignment`,
  return: `mcp__${QUEST}__return_check`,
  fail: `mcp__${QUEST}__fail_assignment`,
} as const;

/** The tokens the site gives its user, one after the other: made up, as the launch guard asks. */
export const TOKENS = { first: 'made-up-first', second: 'made-up-second' } as const;

/** Whose a bearer is; its text is never told. */
export type Bearer = 'none' | 'no-token' | 'first' | 'second' | 'unknown';

/** A request as the site saw it, its later fields filled in as it goes on. */
export interface SiteRequest {
  /** Its place among the site's requests, from 1. */
  readonly number: number;
  /** When it came, on the machine's clock. */
  readonly at: number;
  /** The agent the user started comes by TLS; another agent of theirs, the test's, does not. */
  readonly by: "the user's agent" | 'another agent';
  readonly method: string;
  readonly path: string;
  readonly bearer: Bearer;
  /** The connection's id, once it has one. */
  readonly session: string | undefined;
  /** What it asks, by its JSON-RPC method, or that it answers a ping; none until its body is read. */
  readonly asks?: string;
  readonly id?: unknown;
  /** The tool it calls, and with what. */
  readonly tool?: string;
  readonly arguments?: Readonly<Record<string, unknown>>;
  /** The pings sent on it: each ping's id, and the request that answered it. */
  readonly pings: readonly { readonly id: unknown; readonly answeredBy?: SiteRequest }[];
  /** The text its call was answered with, as the cockpit wrote it, delivered or cut. */
  readonly answer?: string;
  /** Its answer's connection was cut by the test. */
  readonly cut?: true;
  readonly status?: number;
  /** When its connection was done with it; none while it is open. */
  readonly endedAt?: number;
}

/** A state the app was told of, and when. */
export interface Told {
  readonly at: number;
  readonly state: string;
}

/** The site. */
export interface HostedTlsSite {
  /** Its origin over TLS, `https://127.0.0.2:<port>`. */
  readonly origin: string;
  /** The port the same cockpit is reached at in plain `http:`, on 127.0.0.1. */
  readonly plainPort: number;
  /** Its certificate and that certificate's key, as PEM, made for the run. */
  readonly certificate: string;
  readonly key: string;
  /** The commands it shows its user. */
  readonly commands: ClaudeCodeSetup['commands'];
  /** Every request, in the order they came. */
  requests(): readonly SiteRequest[];
  /** The calls of `next_assignment` the user's agent has open now. */
  waitingCalls(): readonly SiteRequest[];
  /** The states told of an assignment, in order. */
  statesOf(id: string): readonly Told[];
  /** The presences told of the place, in order. */
  presences(): readonly Told[];
  /** The place's presence now. */
  presence(): string;
  /** What went wrong at the site: what the cockpit told `error`, and what its handler threw. */
  faults(): readonly string[];
  /** Hands the place an assignment. */
  assign(claim: string): Promise<ChannelAssignment>;
  /** Destroys a request's connection. */
  cut(request: SiteRequest): void;
  /** Destroys, once, the connection of the user's agent's next call of a tool that is answered, in place of the answer. */
  cutTheNextAnswerOf(tool: 'next_assignment' | 'return_check'): void;
  /** Knows the second token alone, and ends what the first one's agents had open. */
  renewToken(): Promise<void>;
  /**
   * Restarts the app's server behind the same addresses: closes the cockpit,
   * waits until the calls it held are over by that alone, destroys the
   * connections left, and serves a new cockpit.
   */
  swap(): Promise<void>;
  /** Another agent of the user's, the test's own, at a place. */
  anotherAgent(place?: string): HttpAgent;
  /** Closes the cockpit, every connection and both listeners. Safe to call twice. */
  close(): Promise<void>;
}

const runFile = promisify(execFile);

/**
 * Makes a certificate for the site's address, which signs for no other, and
 * its key; no file is left of either.
 *
 * @throws Error when the machine has no `openssl`: Node makes no certificate.
 */
async function certificateFor(address: string): Promise<{ certificate: string; key: string }> {
  const request = [
    ...['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes'],
    // No configuration of the machine's, which would add extensions.
    ...['-config', '/dev/null', '-days', '2', '-subj', '/CN=made-for-a-run'],
    ...['-addext', `subjectAltName=IP:${address}`],
    ...['-addext', 'basicConstraints=critical,CA:FALSE'],
    ...['-keyout', '-', '-out', '-'],
  ];
  const { stdout } = await runFile('openssl', request).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    throw new Error('openssl is not installed: the hosted rows need it');
  });
  const block = (name: string): string => {
    const found = new RegExp(`-----BEGIN ${name}-----[^-]+-----END ${name}-----\n`).exec(stdout);
    if (found === null) throw new Error(`openssl gave no ${name}.`);
    return found[0];
  };
  return { certificate: block('CERTIFICATE'), key: block('PRIVATE KEY') };
}

type Writable<Thing> = { -readonly [Name in keyof Thing]: Thing[Name] };
/** A request as the site fills it in. */
type Seen = Writable<Omit<SiteRequest, 'pings'>> & {
  readonly pings: { id: unknown; answeredBy?: SiteRequest }[];
};

function bearerOf({ headers }: IncomingMessage): Bearer {
  const { authorization } = headers;
  if (authorization === undefined) return 'none';
  if (authorization === 'Bearer no-token-kept-yet') return 'no-token';
  const given = Object.entries(TOKENS).find(([, token]) => authorization === `Bearer ${token}`);
  return given === undefined ? 'unknown' : (given[0] as keyof typeof TOKENS);
}

/** The JSON messages of a piece of an answer: an event stream's, or the one it is. */
function messagesIn(piece: unknown): Record<string, unknown>[] {
  const text = typeof piece === 'string' || Buffer.isBuffer(piece) ? String(piece) : '';
  const events = text.split('\n').filter((line) => line.startsWith('data: '));
  const messages = events.length > 0 ? events.map((line) => line.slice('data: '.length)) : [text];
  return messages.flatMap((message) => {
    try {
      const parsed: unknown = JSON.parse(message);
      return typeof parsed === 'object' && parsed !== null
        ? [parsed as Record<string, unknown>]
        : [];
    } catch {
      return [];
    }
  });
}

/** The text a call's result holds. */
function resultTextOf({ result }: Record<string, unknown>): string | undefined {
  const { content } = (result ?? {}) as { content?: readonly { readonly text?: unknown }[] };
  return content?.map(({ text }) => String(text)).join('');
}

/** The mount of the agents' handler on the site. */
const MOUNT = '/agent';

/** What a test chooses about its site. */
export interface HostedTlsSiteOptions {
  /** How many calls a user may have open at once; the cockpit's own bound by default. */
  readonly callsPerUser?: number;
}

/** Starts the site, on free ports. The caller closes it. */
export async function startHostedTlsSite({
  callsPerUser,
}: HostedTlsSiteOptions = {}): Promise<HostedTlsSite> {
  const address = '127.0.0.2';
  const { certificate, key } = await certificateFor(address);
  const requests: Seen[] = [];
  const connections = new Map<SiteRequest, IncomingMessage['socket']>();
  const states = new Map<string, Told[]>();
  const presences: Told[] = [];
  const faults: string[] = [];
  const known = new Set<string>([TOKENS.first]);
  let answerToCut: string | undefined;
  let cockpit = newCockpit();
  let closed: Promise<void> | undefined;

  function newCockpit(): HostedCockpit<typeof CLAIMS> {
    const made = createHostedCockpit({
      name: QUEST,
      channel: CLAIMS,
      authenticate: (token) => (known.has(token) ? USER : undefined),
      browserUser: () => undefined,
      origins: ['https://quest.example'],
      ...(callsPerUser === undefined ? {} : { limits: { callsPerUser } }),
    });
    made.on('error', ({ message, cause }) => void faults.push(`${message} ${String(cause)}`));
    made.channel.followAssignments('check', ({ id, state }) => {
      noteState(`assignment ${id}`, state);
      states.set(id, [...(states.get(id) ?? []), { at: Date.now(), state }]);
    });
    made.channel.followPresence(({ target, state }) => {
      noteState(`place ${target.key}`, state);
      if (target.key === PLACE) presences.push({ at: Date.now(), state });
    });
    return made;
  }

  /** Reads what a request asks beside the cockpit, which reads its body itself. */
  function watchBody(request: IncomingMessage, seen: Seen): void {
    const chunks: Buffer[] = [];
    const push = request.push.bind(request);
    request.push = (chunk: unknown, encoding?: BufferEncoding) => {
      if (chunk === null) read();
      else chunks.push(Buffer.from(chunk as Buffer));
      return push(chunk, encoding);
    };
    function read(): void {
      const [message] = messagesIn(Buffer.concat(chunks));
      if (message === undefined) return;
      const params = (message.params ?? {}) as { name?: string; arguments?: object };
      seen.id = message.id;
      seen.asks = typeof message.method === 'string' ? message.method : 'answers a ping';
      if (params.name !== undefined) seen.tool = params.name;
      if (params.arguments !== undefined) seen.arguments = { ...params.arguments };
      noteState('site', `${seen.number} ${seen.by}: ${seen.asks} ${seen.tool ?? ''}`);
      if ('result' in message) {
        const ping = requests.flatMap(({ pings }) => pings).find(({ id }) => id === message.id);
        if (ping !== undefined) ping.answeredBy = seen;
      }
    }
  }

  /** Reads what a request is answered, and cuts it when the test asked for it. */
  function watchAnswer(request: IncomingMessage, response: ServerResponse, seen: Seen): void {
    /** Whether the connection was cut in place of this piece. */
    const isCut = (piece: unknown): boolean => {
      for (const message of messagesIn(piece)) {
        if (message.method === 'ping') seen.pings.push({ id: message.id });
        const text = seen.asks === 'tools/call' ? resultTextOf(message) : undefined;
        if (text === undefined) continue;
        seen.answer = text;
        if (seen.by !== "the user's agent" || seen.tool !== answerToCut) continue;
        answerToCut = undefined;
        seen.cut = true;
        request.socket.destroy();
        return true;
      }
      return false;
    };
    const write = response.write.bind(response) as (...given: unknown[]) => boolean;
    const end = response.end.bind(response) as (...given: unknown[]) => ServerResponse;
    response.write = (...given: unknown[]) => (isCut(given[0]) ? true : write(...given));
    response.end = (...given: unknown[]) => (isCut(given[0]) ? response : end(...given));
  }

  const serveTo =
    (by: SiteRequest['by']) =>
    (request: IncomingMessage, response: ServerResponse): void => {
      const { url = '/', method = '', headers } = request;
      const session = headers['mcp-session-id'];
      const seen: Seen = {
        number: requests.length + 1,
        at: Date.now(),
        by,
        method,
        path: url,
        bearer: bearerOf(request),
        session: typeof session === 'string' ? session : undefined,
        pings: [],
      };
      requests.push(seen);
      connections.set(seen, request.socket);
      response.on('close', () => {
        if (response.headersSent) seen.status = response.statusCode;
        seen.endedAt = Date.now();
        noteState(
          'site',
          `${seen.number} over: ${seen.cut ? 'cut' : (seen.status ?? 'unanswered')}`,
        );
      });
      if (!url.startsWith(`${MOUNT}/`)) {
        response.writeHead(404).end();
        return;
      }
      watchBody(request, seen);
      watchAnswer(request, response, seen);
      request.url = url.slice(MOUNT.length);
      try {
        cockpit.handleAgent(request, response);
      } catch (error) {
        faults.push(String(error));
        response.destroy();
      }
    };

  const overTls = createTlsServer({ key, cert: certificate }, serveTo("the user's agent"));
  const plain = createServer(serveTo('another agent'));
  const listeners: readonly [Server, string][] = [
    [overTls as unknown as Server, address],
    [plain, '127.0.0.1'],
  ];
  for (const [listener, host] of listeners) {
    listener.on('error', (error) => void faults.push(String(error)));
    listener.listen(0, host);
    await once(listener, 'listening');
  }
  const { port } = overTls.address() as AddressInfo;
  const { port: plainPort } = plain.address() as AddressInfo;
  const origin = `https://${address}:${port}`;
  const { commands } = claudeCodeSetup({ name: QUEST, url: `${origin}${MOUNT}`, key: PLACE });
  const openCalls = (): Seen[] =>
    requests.filter(
      ({ by, asks, endedAt }) =>
        by === "the user's agent" && asks === 'tools/call' && endedAt === undefined,
    );

  return {
    origin,
    plainPort,
    certificate,
    key,
    commands,
    requests: () => requests,
    waitingCalls: () => openCalls().filter(({ tool }) => tool === 'next_assignment'),
    statesOf: (id) => states.get(id) ?? [],
    presences: () => presences,
    presence: () => cockpit.channel.presence({ user: USER, key: PLACE }).state,
    faults: () => faults,
    async assign(claim) {
      const handed = await cockpit.channel.assign({ user: USER, key: PLACE }, 'check', { claim });
      return handed;
    },
    cut(request) {
      const seen = requests.find((each) => each === request);
      if (seen !== undefined) seen.cut = true;
      connections.get(request)?.destroy();
    },
    cutTheNextAnswerOf(tool) {
      answerToCut = tool;
    },
    async renewToken() {
      known.clear();
      known.add(TOKENS.second);
      await cockpit.revoke(USER);
    },
    async swap() {
      const held = openCalls();
      await cockpit.close();
      await eventually(() => {
        if (held.every(({ endedAt }) => endedAt !== undefined)) return;
        throw new Error("A call held open is not over by the cockpit's close() alone.");
      });
      for (const [listener] of listeners) listener.closeAllConnections();
      cockpit = newCockpit();
    },
    anotherAgent: (place = PLACE) =>
      new HttpAgent(plainPort, `${MOUNT}/${place}`, [...known][0] as string),
    close() {
      closed ??= runAll([
        () => cockpit.close(),
        ...listeners.map(([listener]) => async () => {
          const over = once(listener, 'close');
          listener.close();
          listener.closeAllConnections();
          await over;
        }),
      ]);
      return closed;
    },
  };
}

/** One answer of the scripted model: given, or made of what the model was given. */
export type ModelAnswer = ScriptedAnswer | ((request: LoggedRequest) => ScriptedAnswer);

/** The messages the model was given since it last wrote. */
function newestOf(request: LoggedRequest): readonly RequestMessage[] {
  const messages = request.body?.messages ?? [];
  return messages.slice(messages.findLastIndex(({ role }) => role === 'assistant') + 1);
}

/** The text of a content block: its own, or its result's. */
function blockText(block: Readonly<Record<string, unknown>>): string {
  if (typeof block.text === 'string') return block.text;
  if (typeof block.content === 'string') return block.content;
  return Array.isArray(block.content) ? block.content.map(blockText).join('') : '';
}

/**
 * Gives what the model was given since it last wrote: a tool's result, a
 * prompt, a notice of the agent's, joined by line breaks.
 *
 * @param request - The request that carries it.
 */
export function newlyGiven(request: LoggedRequest): string {
  return newestOf(request)
    .flatMap(({ content }) => (typeof content === 'string' ? [content] : content.map(blockText)))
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
  const blocksOf = ({ message }: TranscriptEntry): readonly Readonly<Record<string, unknown>>[] => {
    const { content } = (message ?? {}) as { content?: unknown };
    return Array.isArray(content) ? content : [];
  };
  const calls = new Set(
    entries
      .flatMap(blocksOf)
      .filter(({ type, name }) => type === 'tool_use' && name === LOOP_TOOL.next)
      .map(({ id }) => id),
  );
  return entries
    .filter(({ timestamp }) => Date.parse(String(timestamp)) >= open.at)
    .flatMap(blocksOf)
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
