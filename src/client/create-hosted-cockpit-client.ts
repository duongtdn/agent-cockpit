import type { ChannelMembers, ChannelTarget, NoChannelMembers } from '../shared/channel.js';
import type { ChannelShape } from '../shared/channel-shape.js';
import { CockpitError } from '../shared/cockpit-error.js';
import { createAppHandlers, createErrorHandlers } from './app-handlers.js';
import { createConnection } from './connection.js';
import { createChannelFollowing } from './follow-channel.js';
import { createOwnedPage } from './owned-page.js';
import { createServerClock } from './server-clock.js';
import { NO_TOKEN } from './token.js';

/** What every record a hosted cockpit's page is given carries beside its own fields. */
export interface PagePlace {
  /** The key whose agent it is of. The user is the page's own, and is not told. */
  readonly target: ChannelTarget;
}

/** The channel's members on a hosted cockpit's page, as a declaration types them. */
export type HostedClientMembersOf<C> = C extends ChannelShape
  ? ChannelMembers<C, PagePlace>
  : NoChannelMembers<PagePlace>;

/** What `createHostedCockpitClient` takes; generic over the app's channel declaration. */
export interface HostedCockpitClientOptions<
  C extends ChannelShape | undefined = ChannelShape | undefined,
> {
  /**
   * Where the app mounted the cockpit's `handle` and `upgrade`: a path
   * (`/cockpit`), resolved against the page's address, or a URL of the
   * page's own origin.
   */
  readonly baseUrl: string;
  /**
   * The app's channel declaration, the very one its server gives
   * `createHostedCockpit`: for its types, and to refuse a message it does
   * not declare. The client checks no payload: the server does.
   */
  readonly channel?: C;
}

/** What the client has whatever its channel's declaration. */
interface HostedClientCore {
  /**
   * Tells that the page is its user's no more, or why the channel's stream
   * could not connect. `no-user`: nobody is signed in to the app in this
   * browser, or somebody else than the user the page first connected as. **The
   * page is then reloaded**, for whoever is there: it is given nothing and
   * sends nothing (`respond` and `cancel` reject `no-user`) until its own user
   * is back; once it met another, for good. `refused`, its `cause` `'limit'`:
   * the person has too many pages open. `unreachable`: the server cannot be
   * reached. The last two, and `no-user` while nobody is signed in, are told
   * once per failed attempt: the stream goes on trying, and follows once it is
   * let in. A connection that drops and reconnects is not reported. A handler
   * that throws stops neither the other handlers nor the stream; what it threw
   * goes to the console.
   *
   * @param event - `'error'`.
   * @param handler - Receives each error.
   * @returns A function that removes the handler.
   */
  on(event: 'error', handler: (error: CockpitError) => void): () => void;
  /**
   * Tells that the page follows, at each connection of the channel's stream,
   * once every follower was given all that it was to be told of the time
   * before. What opened and settled while the page was not connected is told
   * by nobody: an app that keeps its work in a store of its own reads it again
   * here. Whom the app drew the page for the cockpit does not know, so the app
   * asks here, by a route of its own, whether that is who is signed in.
   *
   * @param event - `'connected'`.
   * @param handler - Called with nothing; not for the connection there is as
   * it is added. What it throws goes to the console.
   * @returns A function that removes the handler.
   */
  on(event: 'connected', handler: () => void): () => void;
  /**
   * Gives the time by the server's clock, which every time of the channel's
   * records is by: what an agent's silence is measured against
   * (`silentSince`), whatever the page's own clock says. It is what the
   * channel's stream told at its last connection, carried on by the page's
   * clock; the page's own time before the first.
   *
   * @returns The time: another `Date` at each call.
   */
  serverTime(): Date;
}

/**
 * The browser's side of a hosted cockpit: the channel of the person signed
 * in, and of no one else, over the wire. It is generic over the channel's
 * declaration; a bare `HostedCockpitClient` takes one of any declaration.
 */
export type HostedCockpitClient<C extends ChannelShape | undefined = ChannelShape | undefined> =
  HostedClientCore & {
    /**
     * The channel's members a page has: `on`, `follow`, `respond`,
     * `followAssignments`, `followPresence` and `cancel`, over the person's
     * own agents. A page hands no assignment: the app's server does.
     */
    readonly channel: HostedClientMembersOf<C>;
  };

/**
 * Creates the client of a hosted cockpit's page. The browser proves who the
 * person is by the app's own cookie: the client holds no token, and reads
 * nothing of the page's address. The page is theirs for as long as it is open:
 * whoever signs in to the browser later, it is given nothing of theirs.
 *
 * @param options - See {@link HostedCockpitClientOptions}.
 * @returns The client.
 * @throws `CockpitError` `invalid-options` when `baseUrl` is not a path or
 * an HTTP URL, or is of another origin than the page's, where the browser
 * would send no cookie and the server would serve no page.
 */
export function createHostedCockpitClient<
  C extends ChannelShape | undefined = ChannelShape | undefined,
>({ baseUrl, channel }: HostedCockpitClientOptions<C>): HostedCockpitClient<C> {
  const connection = createConnection(baseUrl, NO_TOKEN);
  if (new URL(baseUrl, location.href).origin !== new URL(location.href).origin) {
    throw new CockpitError(
      'invalid-options',
      "The client needs a baseUrl of the page's own origin.",
      { issues: [{ path: ['baseUrl'], message: "Expected a URL of the page's own origin." }] },
    );
  }
  const errors = createErrorHandlers();
  const clock = createServerClock();
  const connected = createAppHandlers<void>();
  const page = createOwnedPage(connection, { report: errors.report, connected: connected.tell });
  return {
    // By name and value, as the wire takes them: the declaration types them for the app.
    channel: createChannelFollowing(
      page,
      page.stream,
      channel,
      clock,
    ) as unknown as HostedClientMembersOf<C>,
    on: (event: 'error' | 'connected', handler: (error: CockpitError) => void) =>
      event === 'connected'
        ? connected.add(() => (handler as () => void)())
        : errors.on(event, handler),
    serverTime: clock.now,
  };
}
