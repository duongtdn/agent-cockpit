import type { Channel } from '../../src/channel/index.ts';
import type { ChannelServerOptions } from '../../src/channel-server/index.ts';
import type { Asks } from '../../src/server/asks/asks.ts';
import {
  type ChannelRecord,
  createSessionChannels,
  type SessionChannels,
} from '../../src/server/sessions/session-channels.ts';
import { createSessions, type Sessions } from '../../src/server/sessions/sessions.ts';
import { createTerminalHolds } from '../../src/server/terminal-hold.ts';
import { HOUSE } from './channel-client.ts';
import {
  callInMemory,
  cancelInMemory,
  type InMemoryCall,
  type InMemoryExchange,
} from './channel-in-memory.ts';
import {
  createFakeHolds,
  createFakeHost,
  createRecordingHookAccess,
  createStubDriver,
  createTestAsks,
  type FakeHolds,
  type FakeHost,
  type RecordingHookAccess,
  type StubDriver,
  stubFolders,
} from './sessions-doubles.ts';

/**
 * The sessions core with a channel, on its test doubles, wired as
 * `createCockpit` wires them: the channel's runtime given the core's
 * `authenticate` and sinks, the sessions closing a launch's channel as
 * they leave `launching` or `live`. Calls go into the runtime in memory.
 */
export interface ChannelWorld {
  readonly sessions: Sessions;
  /** The channel as the core keeps it: `cockpit.channel`'s members, the wire's follow, the records. */
  readonly channels: SessionChannels;
  readonly host: FakeHost;
  readonly driver: StubDriver;
  readonly hooks: RecordingHookAccess;
  readonly asks: Asks;
  readonly holds: FakeHolds;
  /** The signals sent to agents' processes: `<pid> <signal>`. */
  readonly signals: string[];
  /** Every record of the channel's, as `channels.records` gives them. */
  readonly records: ChannelRecord[];
  /** Every failure the runtime reported. */
  readonly failures: unknown[];
  /** Makes a `tools/call`, with the key's token now unless one is given. */
  call(
    key: string,
    call: Omit<InMemoryCall, 'token'> & { readonly token?: string },
  ): InMemoryExchange;
  /** Sends a cancellation of a call, with the key's token now unless one is given. */
  cancel(key: string, rpcId: string | number, token?: string): InMemoryExchange;
  /** Closes the core and the channel, as the cockpit's close does. */
  close(): void;
}

/** The progress interval the world's runtime sends at: far above any step of a test. */
export const WORLD_PROGRESS_INTERVAL_MS = 15_000;

/**
 * Builds a {@link ChannelWorld}.
 *
 * @param options - The declaration ({@link HOUSE} by default), the
 * assignment loop's limits (the runtime's own by default), a signal handler
 * beside the record of signals.
 */
export function channelWorld(
  options: {
    readonly declaration?: Channel;
    readonly assignments?: ChannelServerOptions['assignments'];
    readonly signal?: (pid: number, signal: NodeJS.Signals) => void;
  } = {},
): ChannelWorld {
  const host = createFakeHost();
  const driver = createStubDriver();
  const hooks = createRecordingHookAccess();
  const asks = createTestAsks();
  const holds = createFakeHolds();
  const signals: string[] = [];
  const records: ChannelRecord[] = [];
  const failures: unknown[] = [];
  const channels = createSessionChannels({
    declaration: options.declaration ?? HOUSE,
    serverInfo: { name: 'house', version: '0.0.0' },
    url: 'http://127.0.0.1:4000/channel',
    callRefOf: (meta) => driver.callRefOf(meta),
    reportFailure: (cause) => failures.push(cause),
    progressIntervalMs: WORLD_PROGRESS_INTERVAL_MS,
    ...(options.assignments === undefined ? {} : { assignments: options.assignments }),
  });
  channels.records((record) => void records.push(record));
  const sessions = createSessions({
    host,
    driver,
    hooks,
    folders: stubFolders(),
    environment: () => ({ PATH: '/usr/bin' }),
    admitAgent: async () => {},
    confinement: async () => ({
      stateRoots: ['/state'],
      appAddresses: [],
      listener: { host: '127.0.0.1', port: 4000 },
    }),
    holds: createTerminalHolds(),
    asks,
    channel: channels,
    signal: (pid, signal) => {
      signals.push(`${pid} ${signal}`);
      options.signal?.(pid, signal);
    },
  });
  channels.bind(sessions);
  const handle = channels.handle;
  return {
    sessions,
    channels,
    host,
    driver,
    hooks,
    asks,
    holds,
    signals,
    records,
    failures,
    call: (key, call) =>
      callInMemory(handle, { ...call, token: call.token ?? hooks.tokenOf(key) ?? '' }),
    cancel: (key, rpcId, token) => cancelInMemory(handle, token ?? hooks.tokenOf(key) ?? '', rpcId),
    close() {
      channels.close();
      sessions.close();
    },
  };
}
