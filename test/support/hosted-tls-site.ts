import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { promisify } from 'node:util';
import { z } from 'zod';
import { assignment, defineChannel } from '../../src/channel/index.ts';
import { type ClaudeCodeSetup, claudeCodeSetup } from '../../src/claude-code/index.ts';
import {
  type ChannelAssignment,
  createHostedCockpit,
  type HostedCockpit,
} from '../../src/hosted/index.ts';
import { eventually } from './eventually.ts';
import { HttpAgent } from './http-agent.ts';
import { runAll } from './run-all.ts';
import { type Bearer, type SiteRequest, siteRequests } from './site-requests.ts';
import { noteState } from './timeline.ts';

/**
 * An app's own site with a hosted cockpit, over TLS, for an agent a user
 * starts: it sees every request of the agent's, and tells it on one clock
 * with what the app is told of the assignments and of the agent's presence.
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

/** A state the app was told of, and when. */
export interface Told {
  readonly at: number;
  readonly state: string;
}

/** The site. */
export interface HostedTlsSite {
  /** Its origin over TLS, `https://127.0.0.2:<port>`. */
  readonly origin: `https://${string}`;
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
  /** Destroys, once, the connection of the user's agent's next call of a tool that is answered with no error, in place of the answer. */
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

function bearerOf({ headers }: IncomingMessage): Bearer {
  const { authorization } = headers;
  if (authorization === undefined) return 'none';
  if (authorization === 'Bearer no-token-kept-yet') return 'no-token';
  const given = Object.entries(TOKENS).find(([, token]) => authorization === `Bearer ${token}`);
  return given === undefined ? 'unknown' : (given[0] as keyof typeof TOKENS);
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
  const requests = siteRequests(bearerOf);
  const states = new Map<string, Told[]>();
  const presences: Told[] = [];
  const faults: string[] = [];
  const known = new Set<string>([TOKENS.first]);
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

  const serveTo =
    (by: SiteRequest['by']) =>
    (request: IncomingMessage, response: ServerResponse): void => {
      const { url = '/' } = request;
      requests.watch(request, response, by);
      if (!url.startsWith(`${MOUNT}/`)) {
        response.writeHead(404).end();
        return;
      }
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
  const origin = `https://${address}:${port}` as const;
  const { commands } = claudeCodeSetup({ name: QUEST, url: `${origin}${MOUNT}`, key: PLACE });

  return {
    origin,
    plainPort,
    certificate,
    key,
    commands,
    requests: () => requests.all,
    waitingCalls: () => requests.openCalls().filter(({ tool }) => tool === 'next_assignment'),
    statesOf: (id) => states.get(id) ?? [],
    presences: () => presences,
    presence: () => cockpit.channel.presence({ user: USER, key: PLACE }).state,
    faults: () => faults,
    async assign(claim) {
      const handed = await cockpit.channel.assign({ user: USER, key: PLACE }, 'check', { claim });
      return handed;
    },
    cut: requests.cut,
    cutTheNextAnswerOf: requests.cutTheNextAnswerOf,
    async renewToken() {
      known.clear();
      known.add(TOKENS.second);
      await cockpit.revoke(USER);
    },
    async swap() {
      const held = requests.openCalls();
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
