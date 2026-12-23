import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { type WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';
import type { FailureSite } from '../../channel-server/failures.js';
import type {
  ActivityHistoryOptions,
  ActivityPage,
  ActivitySnapshot,
} from '../../shared/activity.js';
import type { Ask, AskSettled } from '../../shared/ask.js';
import type {
  CancelResult,
  ChannelAssignment,
  ChannelCall,
  ChannelPresence,
  ChannelSettled,
} from '../../shared/channel.js';
import { CockpitError, isCockpitError, issuesOf } from '../../shared/cockpit-error.js';
import type { Choice, JobDescription } from '../../shared/job.js';
import type {
  EndResult,
  InterruptResult,
  OpenOptions,
  OpenResult,
  RemoveResult,
  RunOptions,
  RunResult,
  SendResult,
  Session,
} from '../../shared/session.js';
import {
  type ActivityServerMessage,
  type AsksServerMessage,
  type ChannelCancelRequest,
  type ChannelMessage,
  type ChannelServerMessage,
  EVERY_SESSION,
  freshOf,
  type HistoryBody,
  type JobsResponse,
  type KeyRequest,
  type KeyRule,
  type OpenRequest,
  type OptionsRequest,
  type OptionsResponse,
  RETRY_AFTER_SECONDS,
  type RetryResponse,
  type RunRequest,
  type SendRequest,
  type SessionsMessage,
  type SessionsResponse,
  WIRE_SUBPROTOCOL,
} from '../../shared/wire.js';
import type { CockpitOptions } from '../cockpit-options.js';
import { readBodyWithin } from './body.js';
import { type BridgedSessions, bridgeTerminal, SERVER_ERROR } from './pty-bridge.js';
import {
  type AccessRules,
  type Admission,
  admissionOf,
  type Reach,
  terminalRefusalOf,
} from './request-checks.js';
import { headerToken, subprotocolToken } from './request-token.js';
import { requestRouteOf, type SocketRoute, socketRouteOf } from './router.js';
import {
  answerOfFailure,
  errorAnswer,
  refuseUpgrade,
  type WireAnswer,
  writeAnswer,
} from './wire-errors.js';
import { createWritableCalls } from './writable-calls.js';

/**
 * The largest body of a request taken: a job's arguments are small, and a
 * larger body is refused rather than held in memory.
 */
export const MAX_BODY_BYTES = 1024 * 1024;

/**
 * The largest WebSocket message taken: a terminal's keys come a few at a
 * time, a paste at most a page of text.
 */
const MAX_MESSAGE_BYTES = 1024 * 1024;

/** The operations the browser asks for, as the cockpit's own do them. */
export interface Operations {
  /** Runs a job, as `cockpit.run` does. */
  run(jobId: string, args: unknown, options?: RunOptions): Promise<RunResult>;
  /** Sends a prompt to a unit of work, as `cockpit.send` does. */
  send(key: string, prompt: string): Promise<SendResult>;
  /** Opens a unit of work, as `cockpit.open` does. */
  open(key: string, options?: OpenOptions): Promise<OpenResult>;
  /** Interrupts a unit of work's turn, as `cockpit.interrupt` does. */
  interrupt(key: string): Promise<InterruptResult>;
  /** Ends a unit of work's session, as `cockpit.end` does. */
  end(key: string): Promise<EndResult>;
  /** Removes a unit of work, as `cockpit.remove` does. */
  remove(key: string): Promise<RemoveResult>;
  /** Describes the jobs, as `cockpit.jobs` does. */
  jobs(): readonly JobDescription[];
  /** Reads a field's choices, as `cockpit.options` does. */
  options(jobId: string, field: string, argsSoFar?: unknown): Promise<readonly Choice[]>;
  /** Answers an ask, as `cockpit.asks.answer` does, checking the answer as it checks it. */
  answer(id: string, answer: unknown): Promise<void>;
  /** Answers a channel request, as `cockpit.channel.respond` does, checking the answer as it checks it. */
  respond(id: string, output: unknown): Promise<void>;
  /** Cancels an assignment, as `cockpit.channel.cancel` does. */
  cancel(id: string): Promise<CancelResult>;
  /** Reads a page of a key's history, as `cockpit.activity.history` does. */
  history(key: string, options: ActivityHistoryOptions): Promise<ActivityPage>;
}

/**
 * The asks as the handler follows them for a browser: `cockpit.asks`'s
 * `follow` and `on('settled')`, and the settlements remembered, which a
 * browser that reconnects is sent to learn what was settled meanwhile.
 */
export interface FollowedAsks {
  /** Follows the asks of a scope, as `cockpit.asks.follow` does: each pending one at once, then each new or changed one. */
  follow(scope: string, handler: (ask: Ask) => void): () => void;
  /** Tells each settlement, as `cockpit.asks.on('settled')` does. */
  on(event: 'settled', handler: (settled: AskSettled) => void): () => void;
  /**
   * The settlements the cockpit remembers (at most a key's 1,000 most
   * recent, until the key is removed), oldest first.
   *
   * @param scope - A session's key, or `'*'` for every session.
   */
  settled(scope: string): readonly AskSettled[];
}

/** What a followed channel tells as it happens, each to a handler of its own. */
export interface ChannelWatcher {
  /** A call accepted, notice or request. */
  call(call: ChannelCall): void;
  /** A request settled. */
  settled(settled: ChannelSettled): void;
  /** An assignment as it stands after a change: of its state, or of a queued one's place. */
  assignment(assignment: ChannelAssignment): void;
  /** An agent's presence in the assignment loop, changed. */
  presence(presence: ChannelPresence): void;
}

/**
 * The app's channel as the handler follows it for a browser: where it
 * stands, which a browser that reconnects is sent, then each call,
 * settlement, assignment and presence, in the order they happen.
 */
export interface FollowedChannel {
  /**
   * Where the channel stands: the requests pending, in the order they
   * opened, and the settlements remembered (the 1,000 most recent), oldest
   * first; the open assignments, the settled ones remembered, each agent in
   * the assignment loop, and this process's epoch.
   */
  snapshot(): Omit<ChannelMessage, 'type'>;
  /**
   * Tells what happens on the channel, as it happens.
   *
   * @returns A function that stops telling it.
   */
  watch(watcher: ChannelWatcher): () => void;
}

/** The activity as the wire follows it. */
export interface FollowedActivity {
  /**
   * Opens a connection to a key's activity: the opening, then a replay or
   * a gap after the cursor given, then each new event.
   *
   * @returns A function that stops it.
   */
  connect(
    key: string,
    after: string | undefined,
    send: (message: ActivityServerMessage) => void,
  ): () => void;
}

/** What the handler serves the browser's requests with. */
export interface HandlerOptions {
  /** The app's token's constant-time comparison: a local request needs the token. */
  readonly tokenMatches: (candidate: string | undefined) => boolean;
  /** The operations each route asks for. */
  readonly operations: Operations;
  /** The sessions, to list and follow. */
  readonly sessions: {
    list(): readonly Session[];
    follow(listener: (sessions: readonly Session[]) => void): () => void;
  };
  /** The asks, to follow. */
  readonly asks: FollowedAsks;
  /** The app's channel, to follow. */
  readonly channel: FollowedChannel;
  /** The sessions' activity, to follow. */
  readonly activity: FollowedActivity;
  /** Where the pty bridge reaches a session. */
  readonly terminals: BridgedSessions;
  /** The driver's terminal keys. */
  readonly keyRules: readonly KeyRule[];
  /** The app's `authorize`, which alone lets a remote request in; none keeps the cockpit on loopback. */
  readonly authorize?: CockpitOptions['authorize'];
  /** The origins allowed beyond `127.0.0.1` and `localhost`. */
  readonly origins: readonly string[];
  /** The terminal's switch. */
  readonly terminal: 'on' | 'loopback' | 'off';
  /**
   * Gives the app a failure the browser is not told of: a 500 of the
   * handler's, a socket it could not serve, an `authorize` that throws.
   */
  readonly reportFailure: (
    where: Extract<FailureSite, 'handler' | 'authorize'>,
    cause: unknown,
  ) => void;
}

/** The cockpit's handler of the browser's requests, as the app mounts it. */
export interface Handler {
  /** Serves an HTTP request under the mount. */
  handle(request: IncomingMessage, response: ServerResponse): void;
  /** Serves a WebSocket upgrade under the mount. */
  upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void;
  /**
   * Renews the app's token: puts the new one in force, then closes every
   * browser-facing WebSocket — the sessions' and the asks' followers and
   * every terminal — so that each reconnect passes the checks again (a live terminal is a
   * shell). A request or handshake whose admission overlaps the renewal
   * was checked, or let in by the app's `authorize`, against a token that
   * may be revoked: it is never admitted, but answered 503 with
   * `Retry-After` and a `RetryResponse`, and comes back as a new request
   * (the client makes it again, its streams reconnect), checked afresh, so
   * that `authorize` is still asked once a request. A refusal stands.
   * Later requests are served as before.
   *
   * @param putInForce - Puts the new token in force; once it settles,
   * `tokenMatches` compares with the new token.
   * @returns A promise fulfilled once every terminal is detached; rejected
   * with what `putInForce` rejected with, no socket closed.
   */
  renewToken(putInForce: () => Promise<void>): Promise<void>;
  /**
   * Refuses every later request, ends every request whose admission is
   * under way (503: an `authorize` that never settles holds nothing open),
   * closes every WebSocket and detaches every terminal.
   *
   * @returns A promise fulfilled once every terminal is detached.
   */
  close(): Promise<void>;
}

/**
 * Creates the handler: every request, HTTP or upgrade, passes the request
 * checks — the app's `authorize` for a remote one, the app's token for a
 * local one — before it is routed, so that nothing of the routes shows to
 * a request that would be refused; the terminal's switch then applies to
 * the terminal's routes.
 *
 * @param options - See {@link HandlerOptions}.
 */
export function createHandler(options: HandlerOptions): Handler {
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_MESSAGE_BYTES,
    // The token's subprotocol is never echoed: the wire's own is chosen.
    handleProtocols: () => WIRE_SUBPROTOCOL,
  });
  const bridges = new Set<Promise<void>>();
  const isWritable = createWritableCalls();
  const rules: AccessRules = {
    origins: options.origins,
    ...(options.authorize === undefined ? {} : { authorize: options.authorize }),
    tokenMatches: options.tokenMatches,
    reportAuthorizeFailure: (cause) => options.reportFailure('authorize', cause),
  };
  let closed = false;
  // The renewals of the token under way: an admission that begins while one
  // is may have been checked against the token it revokes.
  let renewalsUnderWay = 0;
  // Each admission under way: the handler's closing ends it, since the
  // app's `authorize` may never settle; a renewal marks it as overlapped.
  const admissionsUnderWay = new Set<AdmissionUnderWay>();

  /**
   * Admits a request, as the request checks do, unless a renewal of the
   * token overlaps its admission (it is to come again, as a new request)
   * or the handler closes first (the admission, whenever it comes, is
   * dropped).
   */
  const admit = (request: IncomingMessage, token: string | undefined): Promise<Verdict> =>
    new Promise((resolve, reject) => {
      const underWay: AdmissionUnderWay = {
        overlapsRenewal: renewalsUnderWay > 0,
        end: () => {
          admissionsUnderWay.delete(underWay);
          resolve({ answer: CLOSING });
        },
      };
      admissionsUnderWay.add(underWay);
      admissionOf(request, token, rules).then(
        (admission) => {
          if (admissionsUnderWay.delete(underWay)) {
            resolve(verdictOf(admission, underWay.overlapsRenewal));
          }
        },
        (error: unknown) => {
          if (admissionsUnderWay.delete(underWay)) reject(error);
        },
      );
    });

  const handle: Handler['handle'] = (request, response) => {
    if (closed) return writeAnswer(response, CLOSING);
    admit(request, headerToken(request))
      .then((verdict) =>
        'answer' in verdict ? verdict.answer : serve(request, verdict.admitted, options),
      )
      .then(
        (answer) => {
          if (answer !== undefined) writeAnswer(response, answer);
        },
        (error: unknown) => {
          if (!isCockpitError(error)) options.reportFailure('handler', error);
          writeAnswer(response, answerOfFailure(error));
        },
      );
  };

  const admitUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    admit(request, subprotocolToken(request)).then(
      (verdict) => {
        if ('answer' in verdict) return refuseUpgrade(socket, verdict.answer);
        upgradeAdmitted(request, socket, head, verdict.admitted);
      },
      (error: unknown) => {
        options.reportFailure('handler', error);
        refuseUpgrade(socket, { status: 500 });
      },
    );
  };

  const serveSocket = (webSocket: WebSocket, route: SocketRoute): void => {
    if (route.route === 'follow-sessions') {
      followSessions(webSocket, options.sessions);
      return;
    }
    if (route.route === 'follow-asks') {
      followAsks(webSocket, options.asks, route.scope);
      return;
    }
    if (route.route === 'follow-channel') {
      followChannel(webSocket, options.channel, isWritable);
      return;
    }
    if (route.route === 'follow-activity') {
      followActivity(webSocket, options.activity, route.key, route.after, isWritable);
      return;
    }
    const bridge = bridgeTerminal(webSocket, route.key, options.terminals, options.keyRules);
    bridges.add(bridge);
    void bridge.then(() => bridges.delete(bridge));
  };

  const upgradeAdmitted = (
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    reach: Reach,
  ) => {
    const route = socketRouteOf(request.url ?? '');
    if (route === undefined) return refuseUpgrade(socket, { status: 404 });
    const refusal =
      route.route === 'terminal' ? terminalRefusalOf(options.terminal, reach) : undefined;
    if (refusal) return refuseUpgrade(socket, errorAnswer(refusal));
    sockets.handleUpgrade(request, socket, head, (webSocket) => {
      // A message over the limit is told as an error, which would crash the server
      // with no listener: `ws` closes that socket itself, 1009.
      webSocket.on('error', () => {});
      try {
        serveSocket(webSocket, route);
      } catch (error) {
        // Nobody awaits the upgrade: what is thrown here ends this connection, never the server.
        options.reportFailure('handler', error);
        webSocket.close(SERVER_ERROR, 'The server could not serve the socket.');
      }
    });
  };

  const renewToken: Handler['renewToken'] = async (putInForce) => {
    renewalsUnderWay += 1;
    for (const underWay of admissionsUnderWay) underWay.overlapsRenewal = true;
    try {
      await putInForce();
    } finally {
      renewalsUnderWay -= 1;
    }
    await closeAllSockets();
  };

  const closeAllSockets = async (): Promise<void> => {
    // Terminated, not closed with a handshake: a peer that never answers
    // the close must not keep a shell.
    for (const client of sockets.clients) client.terminate();
    await Promise.all(bridges);
  };

  return {
    handle,
    upgrade(request, socket, head) {
      // Node leaves an upgraded socket without an error listener: one is
      // needed while the admission is under way, or a reset peer would
      // crash the server.
      socket.on('error', () => socket.destroy());
      if (closed) return refuseUpgrade(socket, CLOSING);
      admitUpgrade(request, socket, head);
    },
    renewToken,
    async close() {
      closed = true;
      for (const underWay of [...admissionsUnderWay]) underWay.end();
      await closeAllSockets();
      await new Promise<void>((resolve) => sockets.close(() => resolve()));
    },
  };
}

/** An admission under way: how the handler's closing ends it, and whether a renewal overlapped it. */
interface AdmissionUnderWay {
  readonly end: () => void;
  overlapsRenewal: boolean;
}

/** What becomes of a request once admitted or not: served, from where, or answered at once. */
type Verdict = { readonly admitted: Reach } | { readonly answer: WireAnswer };

/** The answer to a request the handler does not serve because it is closing. */
const CLOSING: WireAnswer = { status: 503 };

/**
 * The answer to a request whose admission overlapped a renewal of the
 * token: no verdict of the checks, which may admit it now, but a request
 * to come again and be checked afresh — the client makes it again, its
 * streams reconnect — told apart from an error by its body.
 */
const RENEWED_MEANWHILE: WireAnswer = {
  status: 503,
  headers: { 'retry-after': String(RETRY_AFTER_SECONDS) },
  body: JSON.stringify({ retry: true } satisfies RetryResponse),
};

function verdictOf(admission: Admission, overlapsRenewal: boolean): Verdict {
  if ('refused' in admission) return { answer: errorAnswer(admission.refused) };
  return overlapsRenewal ? { answer: RENEWED_MEANWHILE } : admission;
}

async function serve(
  request: IncomingMessage,
  reach: Reach,
  options: HandlerOptions,
): Promise<WireAnswer> {
  const route = requestRouteOf(request.method ?? '', request.url ?? '');
  const { operations } = options;
  switch (route.route) {
    case 'run':
      return await answered(request, RUN_BODY, (body) =>
        operations.run(body.jobId, body.args, freshOf(body)),
      );
    case 'send':
      return await answered(request, SEND_BODY, ({ key, prompt }) => operations.send(key, prompt));
    case 'open':
      return await answered(request, OPEN_BODY, (body) => operations.open(body.key, freshOf(body)));
    case 'interrupt':
      return await answered(request, KEY_BODY, ({ key }) => operations.interrupt(key));
    case 'end':
      return await answered(request, KEY_BODY, ({ key }) => operations.end(key));
    case 'remove':
      return await answered(request, KEY_BODY, ({ key }) => operations.remove(key));
    case 'history':
      return await answered(request, HISTORY_BODY, ({ key, ...options }) =>
        operations.history(key, options),
      );
    case 'options':
      return await answered(request, OPTIONS_BODY, async ({ jobId, field, args }) => {
        const answer: OptionsResponse = {
          choices: await operations.options(jobId, field, args),
        };
        return answer;
      });
    case 'respond':
      return await answeredWithNothing(request, RESPOND_BODY, ({ id, output }) =>
        operations.respond(id, output),
      );
    case 'answer':
      return await answeredWithNothing(request, ANSWER_BODY, ({ id, answer }) =>
        operations.answer(id, answer),
      );
    case 'cancel':
      return await answered(request, CANCEL_BODY, ({ id }) => operations.cancel(id));
    case 'jobs': {
      const answer: JobsResponse = { jobs: operations.jobs() };
      return json(answer);
    }
    case 'sessions': {
      const answer: SessionsResponse = { sessions: options.sessions.list() };
      return json(answer);
    }
    case 'wrong-method':
      return { status: 405, headers: { allow: route.allow } };
    case 'terminal-probe': {
      const refusal = terminalRefusalOf(options.terminal, reach);
      return refusal ? errorAnswer(refusal) : UPGRADE_REQUIRED;
    }
    case 'upgrade-required':
      return UPGRADE_REQUIRED;
    case 'unknown':
      return { status: 404 };
  }
}

/** The body of a run, as the wire carries it. */
const RUN_BODY: z.ZodType<RunRequest> = z.object({
  jobId: z.string(),
  args: z.unknown(),
  fresh: z.boolean().optional(),
}) as z.ZodType<RunRequest>;

const SEND_BODY: z.ZodType<SendRequest> = z.object({ key: z.string(), prompt: z.string() });

const OPEN_BODY: z.ZodType<OpenRequest> = z.object({
  key: z.string(),
  fresh: z.boolean().optional(),
}) as z.ZodType<OpenRequest>;

/** The body of a history's read: the key, and the options, each a text; nothing else. */
export const HISTORY_BODY: z.ZodType<HistoryBody> = z.strictObject({
  key: z.string(),
  before: z.string().exactOptional(),
  conversation: z.string().exactOptional(),
  task: z.string().exactOptional(),
});

/** The body of an interrupt, an end and a remove: the key alone. */
const KEY_BODY: z.ZodType<KeyRequest> = z.object({ key: z.string() });

const OPTIONS_BODY: z.ZodType<OptionsRequest> = z.object({
  jobId: z.string(),
  field: z.string(),
  args: z.unknown(),
});

/**
 * The body of an answer to an ask: its answer of any shape, even missing,
 * which the operation checks against the ask's kind once it knows the ask
 * (an unknown id is refused before an answer that does not fit).
 */
const ANSWER_BODY = z.object({ id: z.string(), answer: z.unknown().optional() });

/** The body of an answer to a channel request: its output of any shape, which the channel checks. */
const RESPOND_BODY = z.object({ id: z.string(), output: z.unknown().optional() });

/** The body of an assignment's cancel: its id alone. */
const CANCEL_BODY: z.ZodType<ChannelCancelRequest> = z.object({ id: z.string() });

/**
 * Reads a request's body as its route takes it, then answers with what the
 * operation gives.
 */
async function answered<Body>(
  request: IncomingMessage,
  shape: z.ZodType<Body>,
  operation: (body: Body) => Promise<unknown>,
): Promise<WireAnswer> {
  return await servedWith(request, shape, async (body) => json(await operation(body)));
}

/** As {@link answered}, for an operation that gives nothing: `204`, with no body. */
async function answeredWithNothing<Body>(
  request: IncomingMessage,
  shape: z.ZodType<Body>,
  operation: (body: Body) => Promise<void>,
): Promise<WireAnswer> {
  return await servedWith(request, shape, async (body) => {
    await operation(body);
    return NO_CONTENT;
  });
}

/** Reads a request's body as its route takes it, then serves it; a body over the limit is refused. */
async function servedWith<Body>(
  request: IncomingMessage,
  shape: z.ZodType<Body>,
  serveBody: (body: Body) => Promise<WireAnswer>,
): Promise<WireAnswer> {
  const text = await readBodyWithin(request, MAX_BODY_BYTES);
  if (text === undefined) return { status: 413 };
  return await serveBody(bodyOf(text, shape));
}

/**
 * Reads a body; one that does not fit is refused as the operation's
 * arguments are.
 *
 * @throws `CockpitError` `invalid-arguments`, with each issue.
 */
function bodyOf<Body>(text: string, shape: z.ZodType<Body>): Body {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  const parsed = shape.safeParse(body);
  if (parsed.success) return parsed.data;
  throw new CockpitError('invalid-arguments', 'The request’s body does not fit.', {
    issues: issuesOf(parsed.error.issues),
  });
}

const UPGRADE_REQUIRED: WireAnswer = { status: 426, headers: { upgrade: 'websocket' } };

const NO_CONTENT: WireAnswer = { status: 204 };

function json(value: unknown): WireAnswer {
  return { status: 200, body: JSON.stringify(value) };
}

/** Sends the sessions at once, then at every change, until the socket closes. */
function followSessions(socket: WebSocket, sessions: HandlerOptions['sessions']): void {
  const stop = sessions.follow((list) => {
    const message: SessionsMessage = { type: 'sessions', sessions: list };
    socket.send(JSON.stringify(message));
  });
  socket.once('close', stop);
}

/**
 * Sends where the asks of the scope stand — the pending ones, then the
 * settlements remembered — then each ask that opens or changes and each
 * settlement of the scope, until the socket closes.
 */
function followAsks(socket: WebSocket, asks: FollowedAsks, scope: string): void {
  const send = (message: AsksServerMessage): void => socket.send(JSON.stringify(message));
  // The follow gives the pending asks at once: they make the first message, the later ones their own.
  const pending: Ask[] = [];
  let streaming = false;
  const stopFollowing = asks.follow(scope, (ask) => {
    if (streaming) send({ type: 'ask', ask });
    else pending.push(ask);
  });
  socket.once('close', stopFollowing);
  send({ type: 'asks', pending, settled: asks.settled(scope) });
  streaming = true;
  const stopTelling = asks.on('settled', (settled) => {
    if (scope === EVERY_SESSION || settled.key === scope) send({ type: 'settled', ...settled });
  });
  socket.once('close', stopTelling);
}

/**
 * Sends the key's activity, as the activity's connection gives it, until
 * the socket closes; the snapshots' `requests` leave out those whose input
 * JSON cannot write, and the events are sent as they are.
 */
function followActivity(
  socket: WebSocket,
  activity: FollowedActivity,
  key: string,
  after: string | undefined,
  isWritable: (call: ChannelCall) => boolean,
): void {
  const written = (snapshot: ActivitySnapshot): ActivitySnapshot => ({
    ...snapshot,
    requests: snapshot.requests.filter(isWritable),
  });
  const writtenOf = (message: ActivityServerMessage): ActivityServerMessage => {
    if (message.type === 'activity-opened') {
      return { ...message, snapshot: written(message.snapshot) };
    }
    const { event } = message;
    return event.type === 'gap'
      ? { ...message, event: { ...event, snapshot: written(event.snapshot) } }
      : message;
  };
  const stop = activity.connect(key, after, (message) =>
    socket.send(JSON.stringify(writtenOf(message))),
  );
  socket.once('close', stop);
}

/**
 * Sends where the channel stands, then each call accepted, each settlement,
 * each change of an assignment and of a presence, in the order they happen,
 * until the socket closes. A call whose input JSON cannot write is left
 * out, here and not of the activity, whose event has the arguments as sent;
 * its settlement, which holds no input, is told as any other.
 */
function followChannel(
  socket: WebSocket,
  channel: FollowedChannel,
  isWritable: (call: ChannelCall) => boolean,
): void {
  const send = (message: ChannelServerMessage): void => socket.send(JSON.stringify(message));
  const now = channel.snapshot();
  send({ type: 'channel', ...now, pending: now.pending.filter(isWritable) });
  const stop = channel.watch({
    call: (call) => {
      if (isWritable(call)) send({ type: 'channel-call', call });
    },
    settled: (each) => send({ type: 'channel-settled', ...each }),
    assignment: (assignment) => send({ type: 'channel-assignment', assignment }),
    presence: (presence) => send({ type: 'channel-presence', presence }),
  });
  socket.once('close', stop);
}
