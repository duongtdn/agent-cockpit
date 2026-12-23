import { afterEach, beforeEach, expect, vi } from 'vitest';
import {
  type ChannelAssignment,
  type ChannelCall,
  type ChannelPresence,
  type ChannelRequest,
  type ChannelSettled,
  type CockpitError,
  createHostedCockpit,
  type HostedCockpit,
  type HostedCockpitOptions,
  type HostedPlace,
  type HostedTarget,
} from '../../src/hosted/index.ts';
import { CLOCK_START, QUEST } from './channel-client.ts';
import { type InMemoryExchange, type InMemoryRequest, sendInMemory } from './channel-in-memory.ts';
import { isHeld, marked, type PingHabit, settle } from './channel-remote.ts';
import { type HostedPages, type MadePages, madePages, OTHER_SITE, SITE } from './hosted-pages.ts';
import {
  createSecrets,
  noteDigests,
  type OfUser,
  type Secrets,
  stopNotingDigests,
  strangersIn,
  watchConsole,
} from './secrets.ts';

export { answerTo, isHeld, pass, pingsOn, settle, since, standStill } from './channel-remote.ts';
export { HOSTED, HOSTED_TEXT, PAGES, UNJUDGED_STATUS } from './hosted-numbers.ts';

/**
 * A hosted cockpit and the agents of its users, in memory: the real
 * `createHostedCockpit` on a declaration with an assignment loop, every
 * timer and the clock faked, each request handed to `handleAgent`. An agent
 * is a scripted MCP client; what the app is told is one ordered list.
 */

/** What the app's `authenticate` does with a token: gives an id or nothing, throws, or takes its time. */
export type Lookup = () => unknown;

/** A record as an app is told it, whole, and as a line. */
export interface ToldRecord {
  readonly line: string;
  readonly record: HostedPlace;
}

/** How a request is sent. */
export interface HostedSend extends InMemoryRequest {
  readonly rpcId?: string | number;
  /** The mark of a call by which the agent knows it. */
  readonly mark?: string;
  readonly bodyHeld?: boolean;
  /** Another token than the agent's; none for `null`. */
  readonly token?: string | null;
  /** Whether the body goes as the test wrote it, with no mark in it. */
  readonly exact?: boolean;
}

/** A request, with its call's JSON-RPC id. */
export interface HostedExchange extends InMemoryExchange {
  readonly rpcId: string | number;
}

/** An agent: one MCP client, with one token, at one address. */
export interface HostedAgent {
  readonly target: HostedTarget;
  readonly token: string;
  /** The session id it sends: the one its last `initialize` was given. */
  session: string | undefined;
  /** When it answers a ping of a call. */
  pings: PingHabit | ((rpcId: string | number) => PingHabit);
  /** Sends a message and waits for nothing: for two in one step, and for one sent while the timers run. */
  post(message: Record<string, unknown>, options?: HostedSend): HostedExchange;
  /** Sends a message, and waits for what follows at once. */
  send(message: Record<string, unknown>, options?: HostedSend): Promise<HostedExchange>;
  /** Begins a session: the id given is sent from then on. */
  initialize(options?: HostedSend): Promise<HostedExchange>;
  call(tool: string, args?: Record<string, unknown>, options?: HostedSend): Promise<HostedExchange>;
  /** Calls the waiting tool, with the agent's own mark of the call when one is given. */
  wait(mark?: string, options?: HostedSend): Promise<HostedExchange>;
  say(options?: HostedSend): Promise<HostedExchange>;
  ask(options?: HostedSend): Promise<HostedExchange>;
  /** Returns a `check`. */
  returns(id: string, options?: HostedSend): Promise<HostedExchange>;
  cancel(rpcId: string | number, options?: HostedSend): Promise<HostedExchange>;
  /** Answers a ping by hand. */
  answer(id: string | number, options?: HostedSend): Promise<HostedExchange>;
}

/** The hosted cockpit, its users, their agents, and all the app was told. */
export interface HostedWorld extends HostedPages {
  readonly cockpit: HostedCockpit<typeof QUEST>;
  /** Every record told to a follower, in one order. */
  readonly told: ToldRecord[];
  /** Every failure told to `on('error')`. */
  readonly errors: CockpitError<'internal-failure'>[];
  /** Takes the handler of {@link errors} away. */
  readonly stopHearingErrors: () => void;
  /** Every call of the app's `authenticate`: its arguments, and when. */
  readonly asked: { readonly args: readonly unknown[]; readonly at: number }[];
  readonly secrets: Secrets;
  /** Called as a follower is told, after the record was noted. */
  onTold: ((line: string, record: HostedPlace) => void) | undefined;
  /** A token of a user's; with none, one the app does not know. */
  token(user?: string): string;
  /** Has the app's `authenticate` do this with a token from now on. */
  lookups(token: string, lookup: Lookup): void;
  /** A text of a user's own: no page of another's may be sent it. */
  mark(user: string): string;
  /** Every session id given to an agent, in order. */
  readonly sessionIds: string[];
  /** An agent that has called nothing yet; its user's one token unless another is given. */
  agent(user: string, key: string, token?: string): HostedAgent;
  /** An agent that has begun its session. */
  connected(user: string, key: string, token?: string): Promise<HostedAgent>;
  /** Sends a request that is no agent's. */
  request(message: Record<string, unknown>, options: HostedSend): Promise<HostedExchange>;
  /** Hands a `check` whose code is its label, and waits for what follows at once. */
  assign(user: string, key: string, label: string): Promise<ChannelAssignment & HostedPlace>;
  /** The lines told since a point of {@link told}: a presence told again in its state is left out. */
  linesSince(from: number): string[];
}

const LOOKUP_FAILURE = 'The database is away.';

interface Watched {
  readonly world: HostedWorld;
  readonly answers: InMemoryExchange[];
  readonly resolved: unknown[];
  readonly pages: MadePages;
  readonly ofUsers: () => OfUser[];
  heldACall: boolean;
}

const watched: Watched[] = [];
let consoleLines: (readonly unknown[])[] = [];

/** What the console was given in the running test. */
export const consoleSaid = (): readonly (readonly unknown[])[] => consoleLines;

/**
 * Prepares a file's tests of hosted cockpits: the clock and the timers faked
 * before each, and after each, every cockpit closed and the search made that
 * no cookie, token, header, body, session id or digest showed anywhere, that
 * no page was sent anything of another user's nor any user's id, and that the
 * heads of what it was answered are as they must be.
 */
export function useHostedWorlds(): void {
  beforeEach(beginHostedWorlds);
  afterEach(endHostedWorlds);
}

/** What {@link useHostedWorlds} does before a test: for a test that runs many of them. */
export function beginHostedWorlds(): void {
  vi.useFakeTimers({ now: CLOCK_START });
  noteDigests();
  consoleLines = watchConsole();
}

/** What {@link useHostedWorlds} does after a test: every cockpit closed, and the search made. */
export async function endHostedWorlds(): Promise<void> {
  const worlds = watched.splice(0);
  const found = worlds.flatMap(({ world, answers, resolved, pages, ofUsers }) => [
    ...strangersIn(pages.shown(), ofUsers()),
    ...pages.wrongHeads(),
    ...world.secrets.foundIn({
      records: [...world.told.map(({ record }) => record), ...resolved],
      errors: world.errors,
      answers,
      pages: pages.shown(),
      console: consoleLines,
    }),
  ]);
  // A mark of a held call's token made in a way the search does not see would go unnoticed.
  const unseen = worlds.filter(
    ({ world, heldACall }) => heldACall && world.secrets.digests() === 0,
  );
  for (const { world } of worlds) await world.cockpit.close();
  vi.restoreAllMocks();
  vi.useRealTimers();
  stopNotingDigests();
  expect(found).toEqual([]);
  expect(unseen).toEqual([]);
}

/** Creates a hosted cockpit on `QUEST`, whose users are those the test's tokens name. */
export function hostedWorld(
  options: Partial<HostedCockpitOptions<typeof QUEST>> = {},
): HostedWorld {
  const told: ToldRecord[] = [];
  const errors: CockpitError<'internal-failure'>[] = [];
  const asked: { args: readonly unknown[]; at: number }[] = [];
  const answers: InMemoryExchange[] = [];
  const resolved: unknown[] = [];
  const secrets = createSecrets();
  const lookups = new Map<string, Lookup>();
  const tokens = new Map<string, string>();
  const sessionIds: string[] = [];
  const marks = new Map<string, string[]>();
  const pages = madePages(() => cockpit, secrets);
  let rpcIds = 0;

  const cockpit = createHostedCockpit<typeof QUEST>({
    name: 'quest',
    channel: QUEST,
    authenticate: ((...args: [string]) => {
      asked.push({ args, at: Date.now() });
      return lookups.get(args[0])?.();
    }) as HostedCockpitOptions<typeof QUEST>['authenticate'],
    browserUser: pages.browserUser,
    origins: [SITE, OTHER_SITE],
    ...options,
  });

  const tell = (line: string, record: HostedPlace): void => {
    told.push({ line: `${line} ${placeText(record)}`, record });
    world.onTold?.(line, record);
  };
  const { channel } = cockpit;
  channel.on('say', (call: ChannelCall & HostedPlace) => tell('notice say', call));
  channel.follow(
    'ask',
    (request: ChannelRequest & HostedPlace) => tell('opened ask', request),
    (settled: ChannelSettled & HostedPlace) => tell(`${settled.by} ask`, settled),
  );
  for (const kind of ['check', 'grade'] as const) {
    channel.followAssignments(kind, (assignment) => tell(assignmentLine(assignment), assignment));
  }
  channel.followPresence((presence) => tell(presence.state, presence));
  const stopHearingErrors = cockpit.on('error', (error) => errors.push(error));

  function send(
    message: Record<string, unknown>,
    options: HostedSend,
    onEvent?: (event: unknown) => void,
  ): HostedExchange {
    const { rpcId, bodyHeld, token = null, exact, mark: _mark, ...request } = options;
    const exchange = sendInMemory(
      (request, response) => cockpit.handleAgent(request, response),
      token,
      exact === true ? message : marked(message, secrets),
      bodyHeld,
      {
        ...request,
        headers: { 'x-marked': secrets.header(), ...request.headers },
        onEvent: (event) => {
          onEvent?.(event);
          request.onEvent?.(event);
        },
      },
    );
    answers.push(exchange);
    const id = rpcId ?? (message.id as string | number | undefined) ?? 0;
    return Object.defineProperties(exchange, { rpcId: { value: id } }) as HostedExchange;
  }

  function noteSessionOf(exchange: HostedExchange): string | undefined {
    const id = exchange.headers['mcp-session-id'];
    if (id !== undefined && !sessionIds.includes(id)) {
      sessionIds.push(id);
      secrets.session(id);
    }
    return id;
  }

  function agent(user: string, key: string, token = tokenOf(user)): HostedAgent {
    const self: HostedAgent = {
      target: { user, key },
      token,
      session: undefined,
      pings: 'at-once',
      post(message, options = {}) {
        const id = options.rpcId ?? (message.id as string | number | undefined) ?? 0;
        return send(
          message,
          {
            path: `/${key}`,
            token,
            ...(self.session === undefined ? {} : { sessionId: self.session }),
            ...options,
          },
          (event) => heard(event, id),
        );
      },
      async send(message, options) {
        const exchange = self.post(message, options);
        await settle();
        watchedHere.heldACall ||= isHeld(exchange);
        noteSessionOf(exchange);
        return exchange;
      },
      async initialize(options) {
        self.session = undefined;
        const exchange = await self.send(INITIALIZE, options);
        self.session = noteSessionOf(exchange);
        return exchange;
      },
      call(tool, args = {}, options = {}) {
        rpcIds += 1;
        const id = options.rpcId ?? rpcIds;
        const meta = options.mark === undefined ? undefined : { [MARK]: options.mark };
        const params = {
          name: tool,
          arguments: args,
          ...(meta === undefined ? {} : { _meta: meta }),
        };
        return self.send(
          { jsonrpc: '2.0', id, method: 'tools/call', params },
          { ...options, rpcId: id },
        );
      },
      wait: (mark, options) =>
        self.call('next_assignment', {}, { ...options, ...(mark === undefined ? {} : { mark }) }),
      say: (options) => self.call('say', { text: 'Hello.' }, options),
      ask: (options) => self.call('ask', { question: 'Which?' }, options),
      returns: (id, options) =>
        self.call('return_check', { assignment: id, result: { passed: true } }, options),
      cancel: (rpcId, options) =>
        self.send(
          { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: rpcId } },
          options,
        ),
      answer: (id, options) => self.send({ jsonrpc: '2.0', id, result: {} }, options),
    };
    function heard(event: unknown, rpcId: string | number): void {
      const { method, id } = event as { method?: unknown; id?: string | number };
      if (method !== 'ping' || id === undefined) return;
      const habit = typeof self.pings === 'function' ? self.pings(rpcId) : self.pings;
      if (habit === 'never') return;
      // A request of its own, once the step that wrote the ping is over.
      const reply = () => void self.post({ jsonrpc: '2.0', id, result: {} });
      if (habit === 'at-once') process.nextTick(reply);
      else setTimeout(reply, habit);
    }
    return self;
  }

  function tokenOf(user: string): string {
    const known = tokens.get(user) ?? world.token(user);
    tokens.set(user, known);
    return known;
  }

  /** Every user of the world, with what is theirs alone. */
  function ofUsers(): OfUser[] {
    const records = [...told.map(({ record }) => record), ...(resolved as HostedPlace[])];
    const users = new Set([...tokens.keys(), ...marks.keys(), ...pages.users]);
    for (const { target } of records) users.add(target.user);
    return [...users].map((user) => ({
      user,
      ids: records.flatMap((record) => {
        const { target, id, connection } = record as HostedPlace & {
          readonly id?: string;
          readonly connection?: string;
        };
        return target.user === user ? [id, connection].filter((each) => each !== undefined) : [];
      }),
      marks: marks.get(user) ?? [],
    }));
  }

  const world: HostedWorld = {
    browserAsked: pages.browserAsked,
    cookie: pages.cookie,
    cookieOf: pages.cookieOf,
    signs: pages.signs,
    post: pages.post,
    posted: pages.posted,
    handshake: pages.handshake,
    opens: pages.opens,
    page: pages.page,
    mark(user) {
      const all = marks.get(user) ?? [];
      marks.set(user, all);
      const count = [...marks.values()].reduce((sum, each) => sum + each.length, 0);
      all.push(`mark-${count + 1}.`);
      return all.at(-1) as string;
    },
    cockpit,
    stopHearingErrors,
    told,
    errors,
    asked,
    secrets,
    sessionIds,
    onTold: undefined,
    token(user) {
      const token = secrets.token();
      lookups.set(token, () => user);
      return token;
    },
    lookups: (token, lookup) => void lookups.set(token, lookup),
    agent,
    async connected(user, key, token) {
      const connected = agent(user, key, token);
      await connected.initialize();
      return connected;
    },
    async request(message, options) {
      const exchange = send(message, options);
      await settle();
      noteSessionOf(exchange);
      return exchange;
    },
    async assign(user, key, label) {
      const assigned = await channel.assign({ user, key }, 'check', { code: label });
      resolved.push(assigned);
      await settle();
      return assigned;
    },
    linesSince(from) {
      const states = new Map<string, string>();
      const kept = told.filter(({ record }) => {
        const { state, connection } = record as unknown as { state: string; connection: string };
        if (!isPresence(record)) return true;
        const at = `${placeText(record)} ${connection}`;
        const again = states.get(at) === state;
        states.set(at, state);
        return !again;
      });
      const later = new Set(told.slice(from));
      return kept.filter((each) => later.has(each)).map(({ line }) => line);
    },
  };
  const watchedHere: Watched = {
    world,
    answers,
    resolved,
    pages,
    ofUsers,
    heldACall: false,
  };
  watched.push(watchedHere);
  return world;
}

/** The member of a call's `_meta` that carries the agent's own mark of it. */
const MARK = 'claudecode/toolUseId';

/** The message that begins a session. */
export const INITIALIZE = {
  jsonrpc: '2.0',
  id: 'initialize',
  method: 'initialize',
  params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'x' } },
} as const;

/** A lookup that fails, by a throw. */
export const failing = (cause: unknown = new Error(LOOKUP_FAILURE)): Lookup => {
  return () => {
    throw cause;
  };
};

const placeText = ({ target }: HostedPlace): string => `${target.user}/${target.key}`;

const isPresence = (record: object): boolean => !('id' in record);

function assignmentLine(assignment: ChannelAssignment): string {
  const { state, input } = assignment;
  const { code, answer } = input as { code?: string; answer?: string };
  const place = 'place' in assignment ? ` ${assignment.place}` : '';
  return `${state} ${code ?? answer}${place}`;
}

/** The connection of a place's agent, as its presence names it. */
export const connectionAt = (world: HostedWorld, user: string, key: string): string | undefined =>
  (world.cockpit.channel.presence({ user, key }) as ChannelPresence | undefined)?.connection;

/** The connection an agent's records name: read from a notice of its own, sent for it. */
export async function connectionOf(world: HostedWorld, agent: HostedAgent): Promise<string> {
  await agent.say();
  const { target, connection } = (world.told.at(-1)?.record ?? {}) as Partial<
    ChannelCall & HostedPlace
  >;
  expect(target).toEqual(agent.target);
  return connection as string;
}
