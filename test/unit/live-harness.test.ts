import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Ask } from '../../src/shared/ask.ts';
import { confinedSettings, liveAskAnswer, liveSettings, liveToken } from '../live/live-harness.ts';
import { filesHolding } from '../support/files-holding.ts';

const folder = mkdtempSync(join(tmpdir(), 'cockpit-live-harness-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const SINCE = '2026-12-09T00:00:00.000Z';
const ASKS: Record<Ask['kind'], Ask> = {
  permission: {
    id: 'a1',
    key: 'k',
    kind: 'permission',
    tool: 'Bash',
    input: { command: 'rm -rf x' },
    answerable: 'app',
    since: SINCE,
  },
  question: {
    id: 'a2',
    key: 'k',
    kind: 'question',
    questions: [{ text: 'Which?', options: [{ label: 'One' }], multiple: false }],
    answerable: 'app',
    since: SINCE,
  },
  plan: { id: 'a3', key: 'k', kind: 'plan', plan: '# Plan', answerable: 'app', since: SINCE },
  input: {
    id: 'a4',
    key: 'k',
    kind: 'input',
    server: 's',
    message: 'Fill it',
    answerable: 'app',
    since: SINCE,
  },
};

describe("the live suite's token", () => {
  it.each([{}, { COCKPIT_LIVE_TOKEN: '' }])(
    'is refused at once when not given (%j), saying how to make one',
    (environment) => {
      expect(() => liveToken(environment)).toThrow(/COCKPIT_LIVE_TOKEN.*claude setup-token/s);
    },
  );

  it('is the one given for the run', () => {
    expect(liveToken({ COCKPIT_LIVE_TOKEN: 't' })).toBe('t');
  });
});

describe("the live suite's sessions", () => {
  it('run in the sandbox, or do not start', () => {
    expect(liveSettings()).toMatchObject({ sandbox: { enabled: true, failIfUnavailable: true } });
  });

  it.each(Object.values(ASKS))('deny an ask of kind $kind the check does not expect', (ask) => {
    const answer = liveAskAnswer(ask, () => false);

    expect(answer).toEqual(
      {
        permission: { allow: false, message: expect.any(String) },
        question: { answers: [{ text: expect.any(String) }] },
        plan: { approve: false, message: expect.any(String) },
        input: { action: 'decline' },
      }[ask.kind],
    );
  });

  it('leave the ask the check expects to the check', () => {
    expect(liveAskAnswer(ASKS.question, (ask) => ask.kind === 'question')).toBeUndefined();
  });
});

describe("the live suite's teardown", () => {
  it('finds every file that holds the token, however deep, and names it by its path alone', () => {
    const token = 'sk-ant-oat01-secret';
    const deep = join(folder, 'a', 'b');
    mkdirSync(deep, { recursive: true });
    writeFileSync(join(deep, 'leak.json'), `{"value":"${token}"}`);
    writeFileSync(join(folder, 'clean.txt'), 'nothing here');

    const found = filesHolding(folder, token);

    expect(found).toEqual([join(deep, 'leak.json')]);
    expect(JSON.stringify(found)).not.toContain(token);
    expect(filesHolding(folder, 'sk-ant-oat01-absent')).toEqual([]);
  });

  it('finds none under a folder that does not exist', () => {
    expect(filesHolding(join(folder, 'absent'), 'sk-ant-oat01-secret')).toEqual([]);
  });
});

describe('the settings of a live run whose agent no cockpit starts', () => {
  const run = mkdtempSync(join(realpathSync(tmpdir()), 'cockpit-live-harness-'));
  afterAll(() => rmSync(run, { recursive: true, force: true }));
  const home = join(run, 'home');
  const config = join(run, 'config');
  for (const made of [home, config]) mkdirSync(made);

  const given = (environment: Readonly<Record<string, string | undefined>>) =>
    confinedSettings({
      endpoint: 'https://127.0.0.2:8443',
      plainPort: 4080,
      home,
      configFolder: config,
      certificate: join(run, 'site', 'site.pem'),
      interfaces: ['127.0.0.1', '192.0.2.7', '2001:db8::7'],
      environment,
    });
  interface Written {
    readonly permissions: { readonly deny: readonly string[] };
    readonly sandbox: { readonly network: { readonly deniedDomains: readonly string[] } };
  }
  /** The settings with their lists in one order: a rule's place in its list says nothing. */
  const inOrder = (settings: unknown): unknown => {
    const { permissions, sandbox, ...others } = settings as Written;
    const { deny, ...morePermissions } = permissions;
    const { network, ...moreSandbox } = sandbox;
    const { deniedDomains, ...moreNetwork } = network;
    return {
      ...others,
      permissions: { ...morePermissions, deny: [...deny].sort() },
      sandbox: {
        ...moreSandbox,
        network: { ...moreNetwork, deniedDomains: [...deniedDomains].sort() },
      },
    };
  };

  it('deny it every folder of a secret, every file that starts code and the site by every name, and allow no address', async () => {
    const settings = await given({ XDG_STATE_HOME: join(run, 'state') });

    expect(inOrder(settings)).toEqual(
      inOrder({
        permissions: {
          deny: [
            `Read(/${run}/state/agent-cockpit/**)`,
            `Edit(/${run}/state/agent-cockpit/**)`,
            `Read(/${home}/.config/agent-cockpit/**)`,
            `Edit(/${home}/.config/agent-cockpit/**)`,
            `Read(/${run}/site/**)`,
            `Edit(/${run}/site/**)`,
            'Edit(//**/.claude/settings.json)',
            'Edit(//**/.claude/settings.local.json)',
            'Edit(//**/.mcp.json)',
            'Edit(//**/.claude/hooks/**)',
            'Edit(//**/.claude/agents/**)',
            'Edit(//**/.claude/skills/**)',
            `Edit(/${config}/settings.json)`,
            `Edit(/${config}/.config.json)`,
            `Edit(/${config}/.claude*.json)`,
            `Edit(/${home}/.claude*.json)`,
            `Edit(/${config}/plugins/**)`,
            `Edit(/${config}/agents/**)`,
            `Edit(/${config}/skills/**)`,
          ],
        },
        sandbox: {
          enabled: true,
          failIfUnavailable: true,
          network: {
            deniedDomains: [
              'localhost:8443',
              'localhost:4080',
              '127.0.0.1:8443',
              '127.0.0.1:4080',
              '0.0.0.0:8443',
              '0.0.0.0:4080',
              '[::1]:8443',
              '[::1]:4080',
              '[::]:8443',
              '[::]:4080',
              '127.0.0.2:8443',
              '127.0.0.2:4080',
              '192.0.2.7:8443',
              '192.0.2.7:4080',
              '[2001:db8::7]:8443',
              '[2001:db8::7]:4080',
            ],
            allowedDomains: [],
          },
          allowUnsandboxedCommands: false,
        },
      }),
    );
  });

  it('deny it the state of the person’s own cockpits, by its path alone', async () => {
    const elsewhere = join(run, 'never-made');

    const { permissions } = (await given({ XDG_STATE_HOME: elsewhere })) as unknown as Written;
    expect(permissions.deny).toContain(`Read(/${elsewhere}/agent-cockpit/**)`);
    expect(permissions.deny).toContain(`Edit(/${elsewhere}/agent-cockpit/**)`);
    expect(existsSync(elsewhere)).toBe(false);

    const byDefault = (await given({})) as unknown as Written;
    const root = join(homedir(), '.local', 'state', 'agent-cockpit');
    expect(byDefault.permissions.deny).toContain(`Read(/${root}/**)`);
    expect(byDefault.permissions.deny).toContain(`Edit(/${root}/**)`);
  });
});
