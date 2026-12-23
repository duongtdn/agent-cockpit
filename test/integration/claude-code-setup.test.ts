import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it, onTestFinished } from 'vitest';
import { claudeCodeSetup } from '../../src/claude-code/index.ts';
import { connectionArguments, socketNameFor } from '../../src/server/session-host/tmux-commands.ts';
import { createTmuxSessionHost } from '../../src/server/session-host/tmux-session-host.ts';
import { eventually } from '../support/eventually.ts';

/**
 * The commands a user copies, run by a real shell on a machine of their
 * own: a home in the test's folder, whose name has a space, and nothing of
 * the calling process's environment. Every token is made up.
 */

const run = promisify(execFile);

const QUEST = { name: 'quest', url: 'https://learn.example/agent', key: 'rust' };
const PROMPT = 'Paste your quest token, then press Enter (it is not shown): ';
const NO_TOKEN = 'That is no token. Nothing was changed.';

/** What `keepToken` writes of a token. */
const kept = (token: string): string => `{"Authorization":"Bearer ${token}"}\n`;
const OLD = kept('made-up-old');

/** Where the system's own programs are, whatever stands before them. */
const SYSTEM_PATH = '/usr/local/bin:/usr/bin:/bin';

/** The machine of a user: a home, and programs that stand before the system's. */
interface UsersMachine {
  readonly folder: string;
  readonly home: string;
  readonly variables: Readonly<Record<string, string>>;
  /** Puts a program before the system's of its name. */
  program(name: string, text: string): void;
}

function usersMachine(): UsersMachine {
  const folder = mkdtempSync(join(realpathSync(tmpdir()), 'cockpit-setup-test-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const home = join(folder, "ann's home");
  const programs = join(folder, 'programs');
  for (const made of [home, programs]) mkdirSync(made);
  return {
    folder,
    home,
    variables: { HOME: home, PATH: `${programs}:${SYSTEM_PATH}`, LANG: 'C.UTF-8' },
    program: (name, text) => writeFileSync(join(programs, name), text, { mode: 0o700 }),
  };
}

/** The path a command names from `~`. */
const pathOf = ({ home }: UsersMachine, file: string): string => file.replace(/^~/, home);

const modeOf = (path: string): number => statSync(path).mode & 0o777;

/** Keeps a token as if it had been kept before, its file opened to others since. */
function keepBefore(machine: UsersMachine, file: string, content = OLD): string {
  const path = pathOf(machine, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, { mode: 0o644 });
  return path;
}

/** How a command ended in the terminal, as the script around it saw. */
interface Ending {
  readonly status: number;
  /** Whether the terminal shows what is typed, once the command is over. */
  readonly echo: boolean;
}

/** A command under way in a terminal. */
interface InTerminal {
  type(text: string): Promise<void>;
  press(key: string): Promise<void>;
  /** All the terminal shows and has shown, each line whole. */
  shown(): Promise<string>;
  /** How it ended, waited for. */
  ended(): Promise<Ending>;
}

/**
 * Runs a command in a terminal, within a script: no interactive shell, since
 * one puts the terminal right by itself after a command that did not. The
 * script goes on after Ctrl-C and Ctrl-\, which the command alone is ended by.
 */
async function inTerminal(machine: UsersMachine, command: string): Promise<InTerminal> {
  const appName = `setup-${randomUUID()}`;
  const host = createTmuxSessionHost({ appName });
  onTestFinished(() => host.shutDown());
  const report = join(machine.folder, 'ended');
  const script = [
    'trap : INT QUIT',
    // As most machines have it: what the command must keep to its user is its own to narrow.
    'umask 022',
    command,
    'status=$?',
    `{ echo "$status"; PATH=${SYSTEM_PATH} stty -a; } > "$REPORT.part"`,
    'mv "$REPORT.part" "$REPORT"',
    // What was shown is read after the end.
    'while :; do read -r _ || exit; done',
  ].join('\n');
  const variables = { ...machine.variables, REPORT: report };
  await host.start({
    name: 'terminal',
    folder: machine.folder,
    command: '/usr/bin/env',
    args: [
      '-i',
      ...Object.entries({ ...variables, TERM: 'screen' }).map(
        ([name, value]) => `${name}=${value}`,
      ),
      '/bin/sh',
      '-c',
      script,
    ],
    environment: { set: {}, remove: [] },
    size: { columns: 120, rows: 40 },
  });
  return {
    type: (text) => host.sendText('terminal', text),
    press: (key) => host.sendKeys('terminal', [key]),
    async shown() {
      const { stdout } = await run('tmux', [
        ...connectionArguments(socketNameFor(appName)),
        ...['capture-pane', '-p', '-J', '-S', '-', '-t', '=terminal:'],
      ]);
      return stdout;
    },
    ended: () =>
      eventually(() => {
        const [status, ...settings] = readFileSync(report, 'utf8').split('\n');
        const echo = /(?:^|\s)(-?)echo(?=\s|;|$)/.exec(settings.join('\n'));
        if (echo === null) throw new Error(`No echo among ${settings.join('\n')}`);
        return { status: Number(status), echo: echo[1] === '' };
      }),
  };
}

/** Runs `keepToken` in a terminal, up to its prompt. */
async function atThePrompt(machine: UsersMachine): Promise<InTerminal> {
  const terminal = await inTerminal(machine, claudeCodeSetup(QUEST).commands.keepToken);
  await eventually(async () => expect(await terminal.shown()).toContain(PROMPT.trim()));
  return terminal;
}

describe('the commands that call the agent', () => {
  it('give it exactly their words, a quote and a $ of the address among them', async () => {
    const machine = usersMachine();
    const words = join(machine.folder, 'words.json');
    machine.program(
      'claude',
      `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(words)}, JSON.stringify(process.argv.slice(2)));\n`,
    );
    const wordsOf = async (command: string): Promise<string[]> => {
      await run('/bin/sh', ['-c', command], { env: machine.variables });
      return JSON.parse(readFileSync(words, 'utf8'));
    };
    const { commands } = claudeCodeSetup({
      ...QUEST,
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the address itself holds it.
      url: "https://learn.example/it's/$HOME/${HOME}",
    });

    const [entry, ...before] = (await wordsOf(commands.addEntry)).reverse();
    expect(before.reverse()).toEqual(['mcp', 'add-json', '--scope', 'local', 'quest']);
    expect(JSON.parse(entry as string)).toEqual({
      type: 'http',
      url: "https://learn.example/it's/$HOME/$%7BHOME%7D/rust",
      headers: { Authorization: 'Bearer no-token-kept-yet' },
      headersHelper: 'cat ~/.config/agent-cockpit/quest@learn.example',
      timeout: 2_592_000_000,
    });
    expect(await wordsOf(commands.start)).toEqual(['--permission-mode', 'default']);
    expect(await wordsOf(commands.removeEntry)).toEqual([
      'mcp',
      'remove',
      '--scope',
      'local',
      'quest',
    ]);
  });
});

describe('the command that keeps a token', () => {
  const { tokenFile, commands } = claudeCodeSetup(QUEST);

  it('keeps what is typed at its prompt for its user alone, never shown, where the entry’s helper reads it', async () => {
    const machine = usersMachine();
    const terminal = await atThePrompt(machine);

    await terminal.type('made-up-one');
    await terminal.press('Enter');

    expect(await terminal.ended()).toEqual({ status: 0, echo: true });
    const path = pathOf(machine, tokenFile);
    const shown = await terminal.shown();
    expect(shown).toContain(`Token kept in ${path}`);
    expect(shown).not.toContain('made-up-one');
    expect(readFileSync(path, 'utf8')).toBe(kept('made-up-one'));
    expect(modeOf(path)).toBe(0o600);
    expect(modeOf(dirname(path))).toBe(0o700);
    expect(readdirSync(dirname(path))).toEqual(['quest@learn.example']);
    const helper = /"headersHelper":"([^"]*)"/.exec(commands.addEntry)?.[1] as string;
    const { stdout } = await run('/bin/sh', ['-c', helper], { env: machine.variables });
    expect(stdout).toBe(kept('made-up-one'));
  });

  it('turns the terminal’s echo off before it asks, so that nothing pasted on seeing the prompt shows', async () => {
    const machine = usersMachine();
    const goOn = join(machine.folder, 'go-on');
    // It waits no longer than the test's folder is there.
    const folder = machine.folder.replaceAll("'", `'\\''`);
    machine.program(
      'stty',
      `#!/bin/sh\necho "[stty $*]"\nwhile [ -d '${folder}' ] && [ ! -e '${folder}/go-on' ]; do sleep 0.02; done\nPATH=${SYSTEM_PATH} exec stty "$@"\n`,
    );
    const terminal = await inTerminal(machine, commands.keepToken);

    const first = await eventually(async () => {
      const shown = await terminal.shown();
      expect(shown).toContain('[stty ');
      return shown;
    });
    expect(first).toContain('[stty -echo]');
    expect(first).not.toContain('Paste your');
    writeFileSync(goOn, '');
    await eventually(async () => expect(await terminal.shown()).toContain(PROMPT.trim()));
    await terminal.press('Enter');
    expect((await terminal.ended()).echo).toBe(true);
  });

  it('puts a new token in the place of the old one, for its user alone again though the old was opened to others', async () => {
    const machine = usersMachine();
    const path = keepBefore(machine, tokenFile);
    const terminal = await atThePrompt(machine);

    await terminal.type('made-up-two');
    await terminal.press('Enter');

    expect(await terminal.ended()).toEqual({ status: 0, echo: true });
    expect(readFileSync(path, 'utf8')).toBe(kept('made-up-two'));
    expect(modeOf(path)).toBe(0o600);
  });

  it.each([
    ['nothing', ''],
    ['a whole header', 'Bearer x'],
    ['a quote', 'a"b'],
    ['a semicolon', 'a;b'],
    ['a command', '$(id)'],
    ['a space', 'a b'],
  ])('refuses %s, saying so, the old token as it was', async (_what, typed) => {
    const machine = usersMachine();
    const path = keepBefore(machine, tokenFile);
    const terminal = await atThePrompt(machine);

    if (typed !== '') await terminal.type(typed);
    await terminal.press('Enter');

    expect(await terminal.ended()).toEqual({ status: 1, echo: true });
    expect(await terminal.shown()).toContain(NO_TOKEN);
    expect(readFileSync(path, 'utf8')).toBe(OLD);
    expect(readdirSync(dirname(path))).toEqual(['quest@learn.example']);
  });

  it.each([
    ['Ctrl-C', 'C-c'],
    ['Ctrl-\\', 'C-\\'],
  ])('ended by %s at its prompt puts the echo back and changes nothing', async (_what, key) => {
    const machine = usersMachine();
    const path = keepBefore(machine, tokenFile);
    const terminal = await atThePrompt(machine);

    await terminal.press(key);

    expect(await terminal.ended()).toEqual({ status: 130, echo: true });
    expect(readFileSync(path, 'utf8')).toBe(OLD);
    expect(readdirSync(dirname(path))).toEqual(['quest@learn.example']);
  });

  it('says nothing was kept when it cannot write, the old token as it was; the command that forgets removes that file alone', async () => {
    const machine = usersMachine();
    const path = keepBefore(machine, tokenFile);
    const others = keepBefore(machine, tokenFile.replace('learn', 'other'), kept('made-up-other'));
    // A folder in the way: no user, however mighty, writes a file there.
    mkdirSync(`${path}.new`);
    const terminal = await atThePrompt(machine);

    await terminal.type('made-up-two');
    await terminal.press('Enter');

    expect((await terminal.ended()).status).not.toBe(0);
    expect(await terminal.shown()).not.toContain('Token kept');
    expect(readFileSync(path, 'utf8')).toBe(OLD);

    await run('/bin/sh', ['-c', commands.forgetToken], { env: machine.variables });
    expect(existsSync(path)).toBe(false);
    expect(readFileSync(others, 'utf8')).toBe(kept('made-up-other'));
  });
});
