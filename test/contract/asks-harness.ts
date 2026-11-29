import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect } from 'vitest';
import type { Ask, AskSettled, PermissionAsk } from '../../src/shared/ask.ts';
import type { Session } from '../../src/shared/session.ts';
import type { AgentSession } from '../support/agent-session.ts';
import { eventually } from '../support/eventually.ts';
import { PATIENCE } from '../support/patience.ts';
import {
  type ContractCockpit,
  type ContractCockpitOptions,
  type HookPayload,
  SAID_KEY,
  startContractCockpit,
} from './cockpit-harness.ts';
import { userTexts } from './harness.ts';

/**
 * The asks of a cockpit the contract rows drive, followed as an app
 * follows them: what was told and settled, and what the agent's terminal
 * and the cockpit's listener show of them.
 */

/** What an app following every ask has seen of them. */
export interface AsksSeen {
  /** Each ask, as it was told. */
  readonly asks: Ask[];
  /** Each settlement, as it was told. */
  readonly settled: Settlement[];
}

/** A settlement, with the event of the last hook the cockpit had read when it was told. */
export interface Settlement extends AskSettled {
  readonly afterHook: unknown;
}

/** A cockpit, followed as an app follows its asks, and its session's terminal. */
export interface AskingCockpit {
  readonly cockpit: ContractCockpit;
  readonly seen: AsksSeen;
  /** The session's terminal, as a person at it sees it: once the session was launched. */
  terminal(): AgentSession;
}

/** Starts a cockpit, following every ask of it from the start, as an app does. */
export async function askingCockpit(options?: ContractCockpitOptions): Promise<AskingCockpit> {
  const cockpit = await startContractCockpit(options);
  const seen: AsksSeen = { asks: [], settled: [] };
  cockpit.cockpit.asks.follow('*', (ask) => seen.asks.push(ask));
  cockpit.cockpit.asks.on('settled', (settled) => {
    const afterHook = (cockpit.hooksRead.at(-1)?.body as HookPayload | undefined)?.hook_event_name;
    seen.settled.push({ ...settled, afterHook });
  });
  return { cockpit, seen, terminal: () => cockpit.terminal(SAID_KEY) };
}

/** Waits for something the agent's next steps bring, under their bound; an unscripted request fails it at once. */
export function agentWill<T>(cockpit: ContractCockpit, check: () => T): Promise<T> {
  return eventually(check, () => cockpit.api.assertNothingUnexpected(), PATIENCE.agentStep);
}

/** Waits for the ask told at a place of the order the asks were told in. */
export function askAt({ cockpit, seen }: AskingCockpit, index: number): Promise<Ask> {
  return agentWill(cockpit, () => {
    const ask = seen.asks[index];
    if (ask === undefined)
      throw new Error(`Waited for ask ${index + 1}; ${seen.asks.length} came.`);
    return ask;
  });
}

/** Waits for the settlement of an ask. */
export function settlementOf({ cockpit, seen }: AskingCockpit, id: string): Promise<Settlement> {
  return agentWill(cockpit, () => {
    const settled = seen.settled.find((settlement) => settlement.id === id);
    if (settled === undefined) throw new Error(`Waited for the ask ${id} to be settled.`);
    return settled;
  });
}

/** Waits for the session to end a turn with a reply, as the cockpit's following told it. */
export function turnEnded(cockpit: ContractCockpit, reply: string): Promise<Session> {
  return agentWill(cockpit, () => {
    const idle = cockpit.timeline
      .flatMap((moment) => ('session' in moment ? [moment.session] : []))
      .find((session) => session.state === 'idle' && session.lastMessage === reply);
    if (idle === undefined) throw new Error(`Waited for a turn to end on "${reply}".`);
    return idle;
  });
}

/** Waits until the session's terminal shows something, within the agent's step. */
export function untilShown(session: AgentSession, text: string): Promise<void> {
  return eventually(
    async () => expect(await session.screen()).toContain(text),
    undefined,
    PATIENCE.agentStep,
  );
}

/** Waits until a dialog is gone from the session's terminal. */
export function untilGone(session: AgentSession, text: string): Promise<void> {
  return eventually(
    async () => expect(await session.screen()).not.toContain(text),
    undefined,
    PATIENCE.dialogAnswered,
  );
}

/** Gives the events of the hooks the cockpit read, in order. */
export function eventsRead(cockpit: ContractCockpit): HookPayload[] {
  return cockpit.hooksRead.map((request) => request.body as HookPayload);
}

/** Gives the hooks the cockpit read of an event and a tool. */
export function hooksOf(cockpit: ContractCockpit, event: string, tool: string): HookPayload[] {
  return eventsRead(cockpit).filter(
    (hook) => hook.hook_event_name === event && hook.tool_name === tool,
  );
}

/** Gives the interruption markers the session's transcript records. */
export function markersIn(session: AgentSession): string[] {
  return userTexts(session).filter((text) => text.startsWith('[Request interrupted'));
}

/**
 * The port of the listener the session's agent reports its hooks to, as
 * the settings file the cockpit launched it with says.
 */
export function hooksPortOf(cockpit: ContractCockpit): number {
  const args = cockpit.launches.at(-1)?.args ?? [];
  const file = args[args.indexOf('--settings') + 1];
  if (file === undefined) throw new Error('The session was launched with no settings file.');
  const settings = JSON.parse(readFileSync(file, 'utf8')) as {
    hooks: Record<string, { hooks: { url?: string }[] }[]>;
  };
  const url = settings.hooks.PostToolUse?.[0]?.hooks[0]?.url;
  if (url === undefined) throw new Error('The settings file sends no PostToolUse to a URL.');
  return Number(new URL(url).port);
}

/**
 * The states, in `/proc/net/tcp`, of a connection whose listener's side is
 * still open: established, being opened, or closed by the agent alone
 * (`CLOSE_WAIT`). Every other state but `LISTEN` follows the listener's own
 * close, which ended the hook, whatever the agent does with its side.
 */
const OPEN_ON_THE_LISTENERS_SIDE: ReadonlySet<string> = new Set(['01', '03', '08']);

/**
 * Counts the connections still open on the listener's side of a port of
 * the loopback: a hook whose request the listener has not ended, or one
 * ended and kept alive, which the listener's server closes after its
 * keep-alive timeout (Node's 5 s) and the agent may close before.
 */
export function connectionsOpenTo(port: number): number {
  const local = `:${port.toString(16).toUpperCase().padStart(4, '0')}`;
  return readFileSync('/proc/net/tcp', 'utf8')
    .split('\n')
    .slice(1)
    .map((line) => line.trim().split(/\s+/))
    .filter(
      ([, address, , state]) =>
        address?.endsWith(local) && OPEN_ON_THE_LISTENERS_SIDE.has(state ?? ''),
    ).length;
}

/**
 * Waits until no hook of the agent's is left open on the cockpit's
 * listener: each one the agent left open after an answer in its terminal
 * was ended by the cockpit. One it never ended would stay open until the
 * agent exits.
 */
export function noHookLeftOpen(cockpit: ContractCockpit): Promise<void> {
  const port = hooksPortOf(cockpit);
  return agentWill(cockpit, () => expect(connectionsOpenTo(port)).toBe(0));
}

/** The permissions among the asks an app was told, in order. */
export function permissionsIn(seen: AsksSeen): PermissionAsk[] {
  return seen.asks.filter((ask): ask is PermissionAsk => ask.kind === 'permission');
}

/** The asks an app was told and not told settled since, in order. */
export function pendingIn(seen: AsksSeen): Ask[] {
  return seen.asks.filter((ask) => !seen.settled.some((settled) => settled.id === ask.id));
}

/** A folder beside the work folder, inside the run's root, where reading asks. */
export function outsideFolder(cockpit: ContractCockpit): string {
  const outside = join(dirname(cockpit.workFolder), 'outside');
  mkdirSync(outside, { recursive: true });
  return outside;
}

/** Writes files into a folder, each holding a line of its own name, giving their paths. */
export function filesIn(folder: string, ...names: string[]): string[] {
  return names.map((name) => {
    const file = join(folder, name);
    writeFileSync(file, `${name} read\n`);
    return file;
  });
}
