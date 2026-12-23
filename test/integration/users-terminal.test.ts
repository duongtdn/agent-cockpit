import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it, onTestFinished } from 'vitest';
import { claudeCodeSetup } from '../../src/claude-code/index.ts';
import { connectionArguments, socketNameFor } from '../../src/server/session-host/tmux-commands.ts';
import { createTmuxSessionHost } from '../../src/server/session-host/tmux-session-host.ts';
import { eventually } from '../support/eventually.ts';

/**
 * The terminal of a user's machine that the hosted example's `DEMO.md` has a
 * person open: a shell where `claude` is the pinned agent, guarded, and the
 * page's own commands are pasted. It is run in a real terminal; nothing
 * listens at the endpoint, and no session of the agent is started: `claude
 * mcp` alone, which asks no API.
 */

const run = promisify(execFile);
const PROGRAM = fileURLToPath(new URL('../support/users-terminal.ts', import.meta.url));
const ENDPOINT = 'http://127.0.0.1:4360';

const commandsFor = (origin: string) =>
  claudeCodeSetup({ name: 'study-desk', url: `${origin}/agent`, key: 'desk' }).commands;

/** The terminal, the program in it, and the folder of the run it named. */
async function openTerminal() {
  const appName = `users-terminal-${randomUUID()}`;
  const host = createTmuxSessionHost({ appName });
  onTestFinished(() => host.shutDown());
  await host.start({
    name: 'terminal',
    folder: '/',
    command: process.execPath,
    args: [PROGRAM, ENDPOINT],
    environment: {
      set: { OF_THE_PERSONS: 'made-up', TMPDIR: realpathSync(tmpdir()) },
      remove: [],
    },
    size: { columns: 200, rows: 50 },
  });
  const tmux = async (...args: string[]) => {
    const { stdout } = await run('tmux', [
      ...connectionArguments(socketNameFor(appName)),
      ...args,
      ...['-t', '=terminal:'],
    ]);
    return stdout;
  };
  const shown = () => tmux('capture-pane', '-p', '-J', '-S', '-');
  const root = await eventually(async () => {
    const found = /(\/\S*cockpit-real-agent-\w+)/.exec(await shown())?.[1];
    expect(found).toBeDefined();
    return found as string;
  });
  const types = async (line: string) => {
    await host.sendText('terminal', line);
    await host.sendKeys('terminal', ['Enter']);
  };
  /** Runs a command, and gives what it wrote, once it is over. */
  const does = async (command: string) => {
    const mark = randomUUID();
    await types(`${command}; echo "over-"${mark}`);
    return eventually(async () => {
      const text = await shown();
      expect(text).toContain(`over-${mark}`);
      return text.slice(text.lastIndexOf(`"over-"${mark}`), text.indexOf(`over-${mark}`));
    });
  };
  return {
    root,
    types,
    does,
    shown,
    /** Closes it as a window is closed: a hangup, and nothing after it. */
    closes: () => tmux('kill-pane'),
    processId: async () => (await host.processOf('terminal'))?.pid as number,
  };
}

/** Waits until nothing is left of a run: its folder, and each process that names it. */
const nothingLeftOf = (root: string) =>
  eventually(() => {
    expect(existsSync(root)).toBe(false);
    expect(processesNaming(root)).toEqual([]);
  });

function processesNaming(path: string): string[] {
  return readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name))
    .flatMap((name) => {
      try {
        const command = readFileSync(`/proc/${name}/cmdline`, 'utf8').replaceAll('\0', ' ');
        return command.includes(path) ? [`${name} ${command}`] : [];
      } catch {
        return []; // It ended meanwhile.
      }
    });
}

const configurationOf = (root: string) =>
  readFileSync(join(root, 'config', '.claude.json'), 'utf8');

it('takes the page’s own commands, with nothing of the person’s but four variables, and leaves nothing at its exit', async () => {
  const terminal = await openTerminal();
  const { root } = terminal;
  const commands = commandsFor(ENDPOINT);

  await terminal.types(commands.keepToken);
  await eventually(async () =>
    expect(await terminal.shown()).toMatch(/^Paste your .*not shown\): *$/m),
  );
  await terminal.types('made-up-one');
  await terminal.does(commands.addEntry);

  const [project] = Object.values(JSON.parse(configurationOf(root)).projects) as {
    mcpServers: Record<string, { url: string }>;
  }[];
  expect(project?.mcpServers['study-desk']?.url).toBe(`${ENDPOINT}/agent/desk`);
  expect(readdirSync(join(root, 'home', '.config', 'agent-cockpit'))).toEqual([
    'study-desk@127.0.0.1+4360',
  ]);

  // The names alone: no value of a person's is read, were one there.
  await terminal.does('compgen -e > "$HOME/names"');
  const names = readFileSync(join(root, 'home', 'names'), 'utf8')
    .trimEnd()
    .split('\n');
  const theShells = ['OLDPWD', 'PWD', 'SHLVL'];
  expect(names.filter((name) => !theShells.includes(name)).sort()).toEqual([
    'HOME',
    'PATH',
    'TERM',
    'TMPDIR',
  ]);

  await terminal.types('exit');
  await nothingLeftOf(root);
});

it('refuses, with the guard’s reason, a command that would have the agent reach another address, and runs nothing', async () => {
  const { root, does, types } = await openTerminal();
  const before = configurationOf(root);

  const said = await does(commandsFor('http://127.0.0.1:4361').addEntry);

  expect(said).toContain('The real agent is not started');
  expect(said).toContain(`is not at the endpoint ${ENDPOINT}`);
  expect(configurationOf(root)).toBe(before);
  await types('exit');
  await nothingLeftOf(root);
});

it.each<[string, (terminal: Awaited<ReturnType<typeof openTerminal>>) => unknown]>([
  ['its terminal is closed', ({ closes }) => closes()],
  ['it is sent SIGTERM', async ({ processId }) => process.kill(await processId(), 'SIGTERM')],
])('leaves nothing when %s', async (_how, end) => {
  const terminal = await openTerminal();
  // A program at work in it, whose arguments name the run's folder.
  await terminal.types('tail -F "$HOME/none"');
  await eventually(async () => expect(await terminal.shown()).toContain('cannot open'));

  await end(terminal);

  await nothingLeftOf(terminal.root);
});
