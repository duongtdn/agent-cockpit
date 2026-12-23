import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, expectTypeOf, it, onTestFinished } from 'vitest';
import { claudeCodeSetup } from '../../src/claude-code/index.ts';
import { eventually } from '../support/eventually.ts';
import { PATIENCE } from '../support/patience.ts';
import {
  type UsersAgent,
  type UsersAgentOptions,
  usersAgent,
} from '../support/real-agent/users-agent.ts';
import { timelineText } from '../support/timeline.ts';

/**
 * An agent started as a user starts one, with a program of the test's in
 * the agent's place: no API, no model, and nothing listens at the endpoint.
 */

const ENDPOINT = 'https://127.0.0.2:8443';
/** The run's site over TLS, and one of this machine's without. */
const OVER_TLS = {
  endpoint: ENDPOINT,
  plainPort: 4080,
  certificate: readFileSync(new URL('../fixtures/certificates/good.pem', import.meta.url), 'utf8'),
} as const;
const WITHOUT_TLS = { endpoint: 'http://127.0.0.1:4360' } as const;
type Site = typeof OVER_TLS | typeof WITHOUT_TLS;
const SOME_CONVERSATION = '0c9a3d4e-0000-4000-8000-000000000000';

/** The commands the app's page shows. */
const shownCommands = ({ endpoint }: Site) =>
  claudeCodeSetup({ name: 'quest', url: `${endpoint}/agent`, key: 'rust' }).commands;

/**
 * The program in the agent's place: it notes each run, and the certificate it
 * is told of, adds a folder's entry as the agent's own command does, and else
 * stays until it is ended.
 */
const PROGRAM = `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(__filename + '.certificates', (process.env.NODE_EXTRA_CA_CERTS ?? 'none') + '\\n');
fs.appendFileSync(__filename + '.runs', JSON.stringify(args) + '\\n');
if (args[0] === 'mcp') {
  if (args[1] === 'add-json') {
    const file = process.env.CLAUDE_CONFIG_DIR + '/.claude.json';
    const settings = JSON.parse(fs.readFileSync(file, 'utf8'));
    const project = ((settings.projects ??= {})[process.cwd()] ??= {});
    (project.mcpServers ??= {})[args.at(-2)] = JSON.parse(args.at(-1));
    fs.writeFileSync(file, JSON.stringify(settings));
  }
} else {
  process.stdout.write('Claude Max, someone@example.com');
  process.stdin.resume();
}
`;

interface Started {
  readonly agent: UsersAgent;
  readonly commands: ReturnType<typeof shownCommands>;
  /** The arguments of each run of the program, in order. */
  runs(): string[][];
  /** The file of the certificate each run was told of, in order: `none` for none. */
  certificates(): string[];
}

async function setUpAgent({
  site = OVER_TLS,
  isPrivate = false,
}: {
  site?: Site;
  isPrivate?: boolean;
} = {}): Promise<Started> {
  const folder = mkdtempSync(join(realpathSync(tmpdir()), 'cockpit-users-agent-test-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const program = join(folder, 'agent');
  writeFileSync(program, PROGRAM, { mode: 0o700 });
  const agent = await usersAgent({
    api: { kind: 'scripted', origin: 'http://127.0.0.1:9' },
    ...site,
    program,
    isPrivate,
  });
  onTestFinished(() => agent.close());
  const commands = shownCommands(site);
  await agent.setUp(commands, 'made-up-one');
  const linesOf = (what: string): string[] => {
    const file = `${program}.${what}`;
    return existsSync(file) ? readFileSync(file, 'utf8').trimEnd().split('\n') : [];
  };
  return {
    agent,
    commands,
    runs: () => linesOf('runs').map((line) => JSON.parse(line) as string[]),
    certificates: () => linesOf('certificates'),
  };
}

describe('an agent started as a user starts it', () => {
  it.each<[string, (started: Started) => Promise<unknown>]>([
    ['a session', ({ agent, commands }) => agent.start(commands.start)],
    [
      'a session resumed',
      ({ agent, commands }) => agent.start(commands.start, { resume: SOME_CONVERSATION }),
    ],
    ['a second session of the folder', ({ agent, commands }) => agent.start(commands.start)],
    ['a command for its servers', ({ agent, commands }) => agent.run(commands.removeEntry)],
  ])(
    'is judged by what its files hold at the start: %s refused never runs',
    async (what, start) => {
      const started = await setUpAgent();
      const { agent, commands, runs } = started;
      if (what.startsWith('a second')) {
        await agent.start(commands.start);
        await eventually(() => expect(runs()).toHaveLength(2));
      }
      const before = runs();
      expect(before[0]?.slice(0, 2)).toEqual(['mcp', 'add-json']);

      writeFileSync(
        join(agent.home, '.config', 'agent-cockpit', 'quest@127.0.0.2+8443'),
        '{"Authorization":"Bearer sk-ant-oat01-a"}\n',
      );

      await expect(start(started)).rejects.toThrow(
        'holds anything but one header with a made-up token',
      );
      expect(runs()).toEqual(before);
      // Put back, the same start runs: what was run before it was all there was.
      await agent.setUp(commands, 'made-up-two');
      await start(started);
      await eventually(() => expect(runs()).toHaveLength(before.length + 2));
    },
  );

  it('is judged by the folder it is started in, when it is given another', async () => {
    const { agent, commands, runs } = await setUpAgent();
    const other = join(agent.root, 'other');
    mkdirSync(other);
    const servers = join(other, '.mcp.json');
    writeFileSync(servers, '{"mcpServers":{"other":{"type":"http","url":"https://example.com"}}}');
    const before = runs();

    for (const run of [
      () => agent.start(commands.start, { folder: other }),
      () => agent.run('claude mcp list', { folder: other }),
    ]) {
      await expect(run()).rejects.toThrow(servers);
    }
    expect(runs()).toEqual(before);

    rmSync(servers);
    await agent.run('claude mcp list', { folder: other });
    expect(runs()).toHaveLength(before.length + 1);
  });
});

describe('the certificate an agent a user starts is told of', () => {
  it('is its site’s, and none at a site without TLS, its set-up and its session alike', async () => {
    const { agent: overTls, commands, certificates } = await setUpAgent();
    await overTls.start(commands.start);
    await eventually(() =>
      expect(certificates()).toEqual([overTls.certificateFile, overTls.certificateFile]),
    );

    const plain = await setUpAgent({ site: WITHOUT_TLS });
    await plain.agent.start(plain.commands.start);

    await eventually(() => expect(plain.certificates()).toEqual(['none', 'none']));
  });

  it('cannot be given, nor a second port, at a site without TLS', () => {
    const given = {
      api: { kind: 'scripted', origin: 'http://127.0.0.1:9' },
      endpoint: 'http://127.0.0.1:4360',
    } as const;
    const { certificate, plainPort } = OVER_TLS;
    expectTypeOf(given).toExtend<UsersAgentOptions>();
    // @ts-expect-error: nothing there shows a certificate
    const withACertificate: UsersAgentOptions = { ...given, certificate };
    // @ts-expect-error: it is the plain port itself
    const withAPort: UsersAgentOptions = { ...given, plainPort };
    // @ts-expect-error: a site over TLS has both
    const withNeither: UsersAgentOptions = { ...given, endpoint: ENDPOINT };

    expect([withACertificate, withAPort, withNeither]).toHaveLength(3);
  });
});

describe("a failed test's record of an agent a user starts", () => {
  it.each([
    ['holds what its terminal showed', false],
    ['holds nothing its terminal showed when it is private, but still what was pressed', true],
  ])('%s', async (_what, isPrivate) => {
    const { agent, commands } = await setUpAgent({ isPrivate });
    const session = await agent.start(commands.start);

    await eventually(async () => expect(await session.screen()).toContain('someone@example.com'));
    await session.press('Enter');

    expect(timelineText()).toContain('Enter');
    expect(timelineText().includes('someone@example.com')).toBe(!isPrivate);
  });
});

/** The processes a process started, theirs too, by the machine's own table. */
function startedBy(parent: number): number[] {
  const parents = new Map<number, number>();
  for (const name of readdirSync('/proc').filter((entry) => /^\d+$/.test(entry))) {
    const found = parentOf(Number(name));
    if (found !== undefined) parents.set(Number(name), found);
  }
  const children = (of: number): number[] =>
    [...parents].filter(([, found]) => found === of).flatMap(([id]) => [id, ...children(id)]);
  return children(parent);
}

function parentOf(processId: number): number | undefined {
  try {
    const status = readFileSync(`/proc/${processId}/status`, 'utf8');
    return Number(/^PPid:\s+(\d+)$/m.exec(status)?.[1]);
  } catch {
    return undefined; // It ended meanwhile.
  }
}

const isRunning = (processId: number): boolean => parentOf(processId) !== undefined;

/** Starts an agent whose terminal ends itself, and gives every process of that terminal. */
async function startedWithAnEnd(endsItselfAfterMs: number) {
  const { agent, commands } = await setUpAgent();
  const session = await agent.start(commands.start, { endsItselfAfterMs });
  const agentProcess = await session.processId();
  const server = parentOf(agentProcess) as number;
  return { agent, session, agentProcess, processes: [server, ...startedBy(server)] };
}

describe('the terminal of an agent a user starts', () => {
  it('ends itself at the time it was given, the agent and its server with it, though nobody closes it', async () => {
    const { session, agentProcess, processes } = await startedWithAnEnd(PATIENCE.terminalsOwnEnd);
    expect(processes).toContain(agentProcess);

    await session.ended;
    await eventually(() => expect(processes.filter(isRunning)).toEqual([]));
  });

  it('leaves nothing running when it is closed before that time', async () => {
    const { agent, processes } = await startedWithAnEnd(PATIENCE.contractTest);
    // The server, the agent and what is to end them.
    expect(processes.length).toBeGreaterThan(2);

    await agent.close();

    await eventually(() => expect(processes.filter(isRunning)).toEqual([]));
  });
});
