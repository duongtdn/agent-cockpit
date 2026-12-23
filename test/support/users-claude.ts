/**
 * The `claude` of the terminal `users-terminal.ts` opens: the pinned agent
 * against the run's scripted API, whatever a person types to it. Each run is
 * judged by the contract suite's launch guard just before it, by the files the
 * agent would read then; one the guard refuses is said why, and runs nothing.
 *
 *   users-claude.ts <root> <endpoint> <the API's origin> <what was typed…>
 */

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pinnedAgentBinary } from './real-agent/binary.ts';
import {
  AGENT_MODEL,
  agentEnvironment,
  agentsFolderOf,
  TERMINAL_VARIABLES,
} from './real-agent/environment.ts';
import { assertStaysLocal } from './real-agent/guard.ts';
import { agentFoldersOf } from './real-agent/run-root.ts';

const [root = '', endpoint = '', api = '', ...typed] = process.argv.slice(2);

// A session names its conversation and the cheapest model, as every launch of the suites does.
const args =
  typed[0] === 'mcp' ? typed : [...typed, '--session-id', randomUUID(), '--model', AGENT_MODEL];
const environment = agentEnvironment(agentFoldersOf(root), { kind: 'scripted', origin: api });

try {
  assertStaysLocal({ environment, args, workFolder: process.cwd(), root, endpoint });
  runAgent();
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}

function runAgent(): void {
  const terminals = TERMINAL_VARIABLES.flatMap((name) => {
    const value = process.env[name];
    return value === undefined ? [] : [[name, value]];
  });
  const agent = spawn(pinnedAgentBinary(), args, {
    env: { ...Object.fromEntries(terminals), ...environment },
    stdio: 'inherit',
  });
  // Ctrl+C is the agent's to read: it goes to this process too.
  process.on('SIGINT', () => {});
  const entry = join(agentsFolderOf(root), String(agent.pid));
  writeFileSync(entry, '');
  agent.on('exit', (status) => {
    rmSync(entry, { force: true });
    process.exitCode = status ?? 1;
  });
}
