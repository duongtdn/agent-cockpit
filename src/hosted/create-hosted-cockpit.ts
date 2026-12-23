import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { createAssignmentFollowing } from '../channel-server/assignment-following.js';
import {
  assignedOf,
  cancelledOf,
  createChannelFollowing,
} from '../channel-server/channel-following.js';
import type { ConnectionPlace } from '../channel-server/connection-place.js';
import { createFailureReport } from '../channel-server/failures.js';
import {
  type ChannelServer,
  createChannelServer,
  type GatedCall,
} from '../channel-server/index.js';
import { PACKAGE_VERSION } from '../channel-server/package-version.js';
import { createTellings } from '../channel-server/tellings.js';
import { callRefOf } from '../shared/call-ref.js';
import type {
  CancelResult,
  ChannelAssignment,
  ChannelCall,
  ChannelPresence,
  ChannelRequest,
  ChannelSettled,
  NoServerChannelMembers,
  ServerChannelMembers,
} from '../shared/channel.js';
import {
  type ChannelShape,
  checkAssignmentName,
  checkMessageName,
} from '../shared/channel-shape.js';
import type { CockpitError } from '../shared/cockpit-error.js';
import { deepFrozen } from '../shared/deep-frozen.js';
import { Admission, TOO_MANY_CALLS } from './admission.js';
import { BrowserRequests } from './browser-requests.js';
import { checkHostedOptions, type HostedCockpitOptions } from './hosted-options.js';
import { PageSockets } from './page-sockets.js';
import { PageViews } from './page-views.js';
import { checkTarget, type HostedTarget, isUserId, Places } from './places.js';

/** What every record of a hosted channel carries beside its own fields. */
export interface HostedPlace {
  /** The user and the key whose agent it is of, as `assign` takes them. */
  readonly target: HostedTarget;
}

/** The channel's members as a declaration types them, over a user and a key. */
export type HostedChannelMembersOf<C> = C extends ChannelShape
  ? ServerChannelMembers<C, HostedTarget, HostedPlace>
  : NoServerChannelMembers<HostedTarget, HostedPlace>;

/** What a revocation did. */
export interface RevokeResult {
  /** `revoked`: an agent or a page of the user's was connected, and is no more; `nothing-to-revoke`: none was. */
  readonly action: 'revoked' | 'nothing-to-revoke';
}

/** What a hosted cockpit has whatever its declaration. */
interface HostedCore {
  /**
   * Serves one HTTP request of an agent's MCP client, mounted: the app gives
   * it the requests under a path of its own, that path removed from
   * `request.url`, so that `/<key>` is left. Every request carries
   * `Authorization: Bearer <token>`; one with an `Origin`, a browser's, is
   * refused. A function that needs no `this`.
   */
  handleAgent(request: IncomingMessage, response: ServerResponse): void;
  /**
   * Serves an HTTP request of a page's, mounted under a path of its own as
   * `handleAgent` is: the client's `respond` and `cancel`, and why a socket
   * of its did not open. It is served as the user `browserUser` gives, who
   * reaches the requests and the assignments of their own agents alone. A
   * function that needs no `this`.
   */
  handle(request: IncomingMessage, response: ServerResponse): void;
  /**
   * Serves a WebSocket upgrade of a page's, mounted as `handle` is, on the
   * server's `upgrade` event: the channel as its user's agents have it. A
   * function that needs no `this`.
   */
  upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void;
  /**
   * Ends a user's agents: every call of theirs held open, their work
   * settled `lost`, their requests `cancelled`, each told before the
   * promise is fulfilled; forgets what they settled; and closes the user's
   * pages, once they were told of it too. The app forgets the token first:
   * this is no ban, and a token `authenticate` still knows is served again,
   * as is a page of a person still signed in.
   *
   * @param user - The user's id, as `authenticate` gives it.
   * @returns Whether an agent or a page of theirs was connected.
   * @throws `TypeError` for what is no user's id.
   */
  revoke(user: string): Promise<RevokeResult>;
  /**
   * Tells the app of what failed while an agent or a page was served: each
   * an `internal-failure`, `where` `'authenticate'` or `'browserUser'` for
   * the app's own function, `'agent-endpoint'` for the rest of an agent's,
   * `'handler'` for the rest of a page's, its `cause` what was thrown. While
   * the app has no handler, they go to `console.error`.
   *
   * @param event - `'error'`.
   * @param handler - Receives each failure.
   * @returns A function that removes the handler.
   * @throws `TypeError` for an event the cockpit does not have.
   */
  on(event: 'error', handler: (error: CockpitError<'internal-failure'>) => void): () => void;
  /**
   * Closes the cockpit: every call held open ends, every page's WebSocket is
   * cut, nobody is told, every later request is answered 503, and `assign`,
   * `respond` and `cancel` reject with an error with no code. Closing it
   * again does nothing.
   */
  close(): Promise<void>;
}

/**
 * A hosted cockpit: the channel alone, for agents the app's users run on
 * their own machines. All it knows is in the memory of one process.
 */
export type HostedCockpit<C extends ChannelShape | undefined = ChannelShape | undefined> =
  HostedCore & {
    /** The channel's members, those of a cockpit of sessions, over `{ user, key }`. */
    readonly channel: HostedChannelMembersOf<C>;
  };

/** How long a request's body may take to come whole. */
const BODY_WITHIN_MS = 30_000;

/** How the calls of an agent across a network are held: how often it is asked about, and when its work is given again. */
const REMOTE = {
  askEveryMs: 40_000,
  pingWithinMs: 30_000,
  giveAgainFirstMs: 2_000,
  giveAgainMs: 90_000,
} as const;

/** How long a session with nothing open, and what a user settled, are kept. */
const KEPT_MS = 24 * 3_600_000;

/** How often what is past its time is looked for. */
const LOOK_EVERY_MS = 3_600_000;

/** What the server's instructions add for an agent on another machine: its connection may be lost, and its waiting call moved to the background. */
const INSTRUCTIONS = [
  'If next_assignment ends with an error that says it never answered, timed out, lost its connection or is not connected, nothing is wrong with your work: the network dropped or this machine slept. Call it again, up to five times in a row. Between two attempts wait about 30 seconds if you can do so without asking the person anything; if you cannot, call again at once. If the fifth fails too, stop, tell the person that the connection is down, and wait for them.',
  'If a return_... or fail_assignment ends that way, send it again exactly as it was, by the same rule: if the first one arrived, you are told so and nothing is taken twice. If you are told that the assignment is no longer yours, it is settled: do not send it again, call next_assignment.',
  'While nothing is to be done, next_assignment may be moved to the background after about two minutes. That is normal and it goes on waiting: end your turn, and do not call it again, stop it or check on it. When the app hands you an assignment, a notification that this task completed brings it as its result: that result is your next assignment. Do it at once, as if the call had just returned, though the notification says it is no message from the person.',
].join('\n');

/** A connection no agent has: what a place with no agent is handed to, which finds nobody. */
const NO_CONNECTION = '';

/**
 * Creates a hosted cockpit: the endpoint the agents of an app's users call
 * over the network, what their pages call, and the app's side of the channel.
 *
 * @param options - See {@link HostedCockpitOptions}.
 * @returns The cockpit. It listens to nothing by itself: the app mounts `handleAgent`, `handle` and `upgrade`.
 * @throws `CockpitError` `invalid-options` with every issue found.
 */
export function createHostedCockpit<const C extends ChannelShape>(
  options: HostedCockpitOptions<C>,
): HostedCockpit<C> {
  const checked = checkHostedOptions(options);
  const declaration = checked.channel;
  const failures = createFailureReport();
  const places = new Places(
    {
      presence: (connection) => runtime.presence(connection),
      closeConnection: (connection) => runtime.closeConnection(connection),
      marksOf: (connection) => runtime.marksOf(connection),
      succeed: (from, to, how) => runtime.succeed(from, to, how),
    },
    checked.keysPerUser,
  );
  const admission = new Admission({
    requestsPerUser: checked.callsPerUser,
    bodyWithinMs: BODY_WITHIN_MS,
    authenticate: checked.authenticate,
    reportFailure: (cause) => failures.report('authenticate', cause),
    sessionOf: (target, id) => places.find(target, id),
    begin: (target) => places.begin(target),
    end: (session) => places.end(session),
  });

  const placeOf = (connection: string): ConnectionPlace | undefined => {
    const target = places.of(connection)?.target;
    return target && { target };
  };
  const ownerOf = (connection: string): string => places.of(connection)?.target.user ?? '';
  // One order for all the channel tells, the assignments and the presence among it.
  const tellings = createTellings();
  const calls = createChannelFollowing({
    placeOf,
    ownerOf,
    pending: () => runtime.pending(),
    tellings,
  });
  const work = createAssignmentFollowing({
    placeOf,
    ownerOf,
    open: () => runtime.assignments(),
    tellings,
  });
  /** The bounds before the place: a call refused over one takes nothing from anyone. */
  function gate(call: GatedCall): string | undefined {
    const user = ownerOf(call.connection);
    const opens = call.tool === 'next' || call.tool === 'request';
    if (opens && admission.heldBy(user) >= checked.callsPerUser) return TOO_MANY_CALLS;
    return places.admit(call);
  }
  const runtime: ChannelServer = createChannelServer({
    declaration,
    serverInfo: { name: checked.name, version: PACKAGE_VERSION },
    authenticate: (token, request) => admission.authenticate(token, request),
    sinks: { ...calls.sinks, ...work.sinks, callRefused: () => {}, loopCalled: () => {} },
    reportFailure: (cause, where) => failures.report(where ?? 'agent-endpoint', cause),
    assignments: checked.loopLimits,
    body: { maxBytes: checked.callBytes, withinMs: BODY_WITHIN_MS },
    remote: { ...REMOTE, instructions: INSTRUCTIONS },
    ownerOf,
    gate,
    callRefOf,
  });

  // What is kept until its time: nothing else would ever end it.
  const looking = setInterval(() => {
    const past = Date.now() - KEPT_MS;
    places.endIdleSince(past);
    for (const each of [runtime, calls, work]) each.forgetBefore(new Date(past));
  }, LOOK_EVERY_MS).unref();

  const views = new PageViews({
    snapshot: (user) => ({ ...calls.snapshot(user), ...work.snapshot(user) }),
    watch({ call, settled, assignment, presence }) {
      const stops = [calls.watch(call, settled), work.watch(assignment, presence)];
      return () => {
        for (const stop of stops) stop();
      };
    },
  });
  const sockets = new PageSockets({
    viewOf: (user) => views.viewOf(user),
    userOf: (request) => browser.userOf(request),
    reportFailure: (where, cause) => failures.report(where, cause),
  });
  const browser: BrowserRequests = new BrowserRequests({
    browserUser: checked.browserUser,
    origins: checked.origins,
    runtime,
    sockets,
    reportFailure: (where, cause) => failures.report(where, cause),
  });

  const members = {
    on(message: string, handler: (call: ChannelCall) => void): () => void {
      checkMessageName(declaration, message, false);
      return calls.on(message, handler);
    },
    follow(
      message: string,
      handler: (request: ChannelRequest) => void,
      settled?: (settled: ChannelSettled) => void,
    ): () => void {
      checkMessageName(declaration, message, true);
      return calls.follow(message, handler, settled);
    },
    respond: (id: string, output: unknown): Promise<void> => runtime.respond(id, output),
    async assign(
      target: HostedTarget,
      message: string,
      input: unknown,
    ): Promise<ChannelAssignment> {
      checkTarget(target);
      checkAssignmentName(declaration, message);
      const { user, key } = target;
      const connectionNow = (): string => places.holderOf(target)?.connection ?? NO_CONNECTION;
      for (;;) {
        const connection = connectionNow();
        const outcome = await runtime.assign(connection, message, input);
        // The place changed hands while the input was checked: it is for whoever has it now.
        const left = 'refused' in outcome && outcome.refused === 'no-agent';
        if (left && connectionNow() !== connection) continue;
        return work.publicAssignment(assignedOf(outcome, { user, key }, message));
      }
    },
    cancel: async (id: string): Promise<CancelResult> => cancelledOf(runtime.cancel(id), id),
    presence(target: HostedTarget): ChannelPresence {
      checkTarget(target);
      const connection = places.holderOf(target)?.connection;
      if (connection !== undefined) return work.publicPresence(runtime.presence(connection));
      const { user, key } = target;
      return deepFrozen({
        state: 'absent',
        since: new Date().toISOString(),
        target: { user, key },
      });
    },
    followAssignments(
      message: string,
      handler: (assignment: ChannelAssignment) => void,
    ): () => void {
      checkAssignmentName(declaration, message);
      return work.followAssignments(message, handler);
    },
    followPresence: (handler: (presence: ChannelPresence) => void): (() => void) =>
      work.followPresence(handler),
  };

  return {
    handleAgent(request, response) {
      void admission.serve(request, response, () => runtime.handle(request, response));
    },
    handle: (request, response) => browser.handle(request, response),
    upgrade: (request, socket, head) => browser.upgrade(request, socket, head),
    async revoke(user) {
      if (!isUserId(user)) {
        throw new TypeError("Expected a user's id, a text of 1 to 256 characters.");
      }
      // First: one of theirs that a handler told of the end lets through would begin anew.
      admission.revoke(user);
      browser.revoke(user);
      const watched = sockets.has(user);
      const connected = places.endAllOf(user);
      // Called by a follower, it waits for the step that tells it: what is lost then is forgotten too.
      await undefined;
      for (const each of [runtime, calls, work]) each.forget(user);
      // Last, so that they were told all of it. One opened meanwhile saw what is forgotten now.
      const watchedSince = sockets.has(user);
      sockets.revoke(user);
      return { action: connected || watched || watchedSince ? 'revoked' : 'nothing-to-revoke' };
    },
    on(event, handler) {
      if (event !== 'error') {
        throw new TypeError(`The cockpit has no event ${JSON.stringify(event)}.`);
      }
      return failures.on(handler);
    },
    async close() {
      clearInterval(looking);
      runtime.close();
      admission.close();
      browser.close();
      views.close();
      sockets.close();
      places.clear();
    },
    // By name and value, as the runtime takes them: the declaration types them for the app.
    channel: members as unknown as HostedChannelMembersOf<C>,
  };
}
