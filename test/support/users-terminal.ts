/**
 * The terminal of a user of a hosted cockpit, for trying the hosted example
 * with no model, no login and no cost (`examples/study-desk/DEMO.md`): a shell
 * in an empty folder, on a home of its own, where `claude` is the Claude Code
 * this repository pins against a scripted API (`users-claude.ts`). The
 * commands the example's page shows are pasted in it as they are. Nothing of
 * the person's own configuration is seen, and all of it is removed at `exit`,
 * at a hangup and at `SIGTERM`.
 *
 *   node test/support/users-terminal.ts http://127.0.0.1:4360
 */

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { shellWord } from '../../src/claude-code/shell-word.ts';
import { startFakeApi } from './fake-api/index.ts';
import { endpointProblem, isWithoutTls } from './real-agent/endpoint-rules.ts';
import { agentsFolderOf, programsFolderOf } from './real-agent/environment.ts';
import { createAgentFolders, tearDownRun } from './real-agent/run-root.ts';
import { scriptedAnswerTo } from './scripted-agent.ts';

const endpoint = process.argv[2] ?? '';
if (endpointProblem(endpoint) !== undefined || !isWithoutTls(endpoint)) {
  console.error('Give the address the example printed: http://127.0.0.1:<port>, nothing after it.');
  process.exit(1);
}

/** Resolved once the terminal is closed, or this program told to stop. */
const toldToStop = new Promise<void>((resolve) => {
  for (const signal of ['SIGHUP', 'SIGTERM'] as const) process.on(signal, () => resolve());
});
// Ctrl+C is the shell's, and its programs'.
process.on('SIGINT', () => {});

const { root, home, workFolder } = await createAgentFolders(['folder-trust']);
const api = await startFakeApi({ fallback: scriptedAnswerTo });

mkdirSync(agentsFolderOf(root));
const claude = [process.execPath, fileURLToPath(new URL('users-claude.ts', import.meta.url))];
writeFileSync(
  join(programsFolderOf(root), 'claude'),
  `#!/bin/sh\nexec ${[...claude, root, endpoint, api.baseUrl].map(shellWord).join(' ')} "$@"\n`,
  { mode: 0o700 },
);
console.log(`A terminal of a user's, in a new, empty folder. "claude" here is the Claude Code this
repository pins, against a scripted API: no model, no login. Paste the commands
that the page at ${endpoint} shows.
"exit" ends it, and removes all of it: ${root}
To keep a new token while the agent here waits, open a second shell on this home:
  HOME=${home} bash --norc
`);
const { TERM = 'xterm', TMPDIR } = process.env;
const shell = spawn('/bin/bash', ['--noprofile', '--norc', '-i'], {
  cwd: workFolder,
  stdio: 'inherit',
  env: {
    HOME: home,
    PATH: `${programsFolderOf(root)}:/usr/local/bin:/usr/bin:/bin`,
    TERM,
    // The machine's, not the run's: the guard finds by it where a run's folder may be.
    ...(TMPDIR === undefined ? {} : { TMPDIR }),
  },
});

/** The shell, then each agent started in it that still lives. */
const processIds = (): number[] => [
  ...(shell.pid === undefined ? [] : [shell.pid]),
  ...readdirSync(agentsFolderOf(root)).map(Number),
];

await Promise.race([once(shell, 'exit'), toldToStop]);
try {
  await tearDownRun({
    endSessions: async () => processIds().forEach(hangUp),
    processIds: processIds(),
    root,
  });
} finally {
  await api.close();
}

/** Tells a process that its terminal is gone: a shell tells its programs, an agent ends. */
function hangUp(processId: number): void {
  try {
    process.kill(processId, 'SIGHUP');
  } catch {
    // It ended meanwhile.
  }
}
