import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { onTestFinished } from 'vitest';
import { type ChannelServer, createChannelServer } from '../../src/channel-server/index.ts';
import { HOUSE, type Told } from './channel-client.ts';
import type { HookReceiver } from './hooks/hook-receiver.ts';

/**
 * The channel's runtime for the agent's half of the contract suite: served
 * on the hook receiver's own address at `/channel`, as the cockpit's
 * listener serves it, named in an MCP configuration the agent is launched
 * with, as the driver writes it; every HTTP request it was sent logged.
 */

/** One HTTP request the agent's MCP client sent the channel. */
export interface ChannelRequestLog {
  /** The JSON-RPC method; none for a body that is no request or notification. */
  readonly method?: string;
  /** The JSON-RPC id; none for a notification. */
  readonly id?: unknown;
  /** The request's params. */
  readonly params?: Record<string, unknown>;
  /** When it arrived, `Date.now()`. */
  readonly at: number;
  /** How many hooks the receiver had received when it arrived. */
  readonly hooksBefore: number;
  /** When its connection closed, `Date.now()`; none while open. */
  closedAt?: number;
  /** Who closed it: the runtime, which ended its answer, or the agent, which left first. */
  closedBy?: 'server' | 'agent';
}

/** The runtime, served, and how a launch names it. */
export interface AgentChannel {
  readonly server: ChannelServer;
  /** The server's name, which the agent's tool names carry: `mcp__<name>__<message>`. */
  readonly name: string;
  /** Every sink call, in order. */
  readonly told: Told[];
  /** Every HTTP request, in order. */
  readonly log: ChannelRequestLog[];
  /** The options a launch adds: the MCP configuration, read-only, and only its servers. */
  readonly launchOptions: readonly string[];
  /** The `tools/call`s logged, in order. */
  calls(): ChannelRequestLog[];
}

/** The configuration's timeout, as the driver writes it: 30 days. */
export const THIRTY_DAYS_MS = 2_592_000_000;

/**
 * Writes an MCP configuration of one server as the driver writes the
 * channel's (`http`, at a receiver's `/channel`, its bearer token, its
 * timeout or none) in the run's root, read-only, and gives the options a
 * launch adds: the configuration, and only its servers.
 *
 * @param root - The run's root.
 * @param name - The server's name: the agent's tools are `mcp__<name>__<tool>`.
 * @param server - The receiver's address, the token, and the timeout, `'none'` for no field.
 */
export function channelLaunchOptions(
  root: string,
  name: string,
  server: { readonly address: string; readonly token: string; readonly timeout: number | 'none' },
): string[] {
  const folder = join(root, 'state');
  mkdirSync(folder, { recursive: true });
  const file = join(folder, `mcp-${randomUUID()}.json`);
  const configuration = {
    type: 'http',
    url: `${server.address}/channel`,
    headers: { Authorization: `Bearer ${server.token}` },
    ...(server.timeout === 'none' ? {} : { timeout: server.timeout }),
  };
  writeFileSync(file, JSON.stringify({ mcpServers: { [name]: configuration } }));
  chmodSync(file, 0o400);
  return ['--mcp-config', file, '--strict-mcp-config'];
}

/**
 * Serves {@link HOUSE} on the receiver and writes its MCP configuration in
 * the run's root, read-only, as the driver's launch writes it.
 *
 * @param hooks - The test's hook receiver.
 * @param root - The run's root.
 */
export function channelOnReceiver(hooks: HookReceiver, root: string, name = 'house'): AgentChannel {
  const token = `channel-${randomUUID()}`;
  const told: Told[] = [];
  const log: ChannelRequestLog[] = [];
  const server = createChannelServer({
    declaration: HOUSE,
    serverInfo: { name, version: '0.0.0' },
    authenticate: (given) => (given === token ? 'the-launch' : undefined),
    sinks: {
      notice: (call) => told.push(['notice', call]),
      requestOpened: (call) => told.push(['requestOpened', call]),
      requestSettled: (settlement) => told.push(['requestSettled', settlement]),
      callRefused: (refusal) => told.push(['callRefused', refusal]),
    },
    reportFailure: () => {},
  });
  onTestFinished(() => server.close());
  hooks.serveChannel(
    (request, response) => void logged(request, response, log, server, hooks.received.length),
  );
  return {
    server,
    name,
    told,
    log,
    launchOptions: channelLaunchOptions(root, name, {
      address: hooks.address,
      token,
      timeout: THIRTY_DAYS_MS,
    }),
    calls: () => log.filter((entry) => entry.method === 'tools/call'),
  };
}

/** Reads a request's body, logs it, then hands the runtime the same request with the same body. */
async function logged(
  request: IncomingMessage,
  response: ServerResponse,
  log: ChannelRequestLog[],
  server: ChannelServer,
  hooksBefore: number,
): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of request as AsyncIterable<Buffer>) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString('utf8');
  let body: { method?: string; id?: unknown; params?: Record<string, unknown> } = {};
  try {
    body = JSON.parse(text) as typeof body;
  } catch {
    body = {};
  }
  const entry: ChannelRequestLog = {
    ...(body.method === undefined ? {} : { method: body.method }),
    ...(body.id === undefined ? {} : { id: body.id }),
    ...(body.params === undefined ? {} : { params: body.params }),
    at: Date.now(),
    hooksBefore,
  };
  log.push(entry);
  response.on('close', () => {
    entry.closedAt = Date.now();
    entry.closedBy = response.writableFinished ? 'server' : 'agent';
  });
  const replay = Readable.from([Buffer.from(text)]) as Readable & Partial<IncomingMessage>;
  Object.assign(replay, {
    headers: request.headers,
    method: request.method,
    url: request.url,
    socket: request.socket,
  });
  server.handle(replay as IncomingMessage, response);
}
