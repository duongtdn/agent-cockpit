import { X509Certificate } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, networkInterfaces, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  type AgentFolders,
  agentEnvironment,
  ROOT_NAME_PREFIX,
} from '../support/real-agent/environment.ts';
import {
  type AgentLaunch,
  assertStaysLocal,
  confinementProblem,
} from '../support/real-agent/guard.ts';
import { liveVariableRules } from '../support/real-agent/launch-rules.ts';

/**
 * What the guard lets the real agent reach: the run's own site, at the one
 * address a launch names, with an entry, a helper and a certificate of one
 * form each; or, with no certificate, one of this machine's without TLS. Every launch here is made up in a temporary folder and
 * judged: none is started.
 *
 * The certificates of `test/fixtures/certificates/` hold no key, and none was
 * kept. Each was made by, but for the extensions its name tells of:
 *
 *   openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
 *     -days 36500 -subj /CN=made-for-a-test -keyout <forgotten> -out good.pem \
 *     -addext subjectAltName=IP:127.0.0.2 \
 *     -addext basicConstraints=critical,CA:FALSE
 *
 * with no configuration of OpenSSL's own, which would add extensions;
 * `authority` has `critical,CA:TRUE`; `signs-with-no-constraint` has
 * `keyUsage=critical,keyCertSign` in place of a constraint; `two` is `good`
 * then `authority`; `constrained-yet-signs` has both the constraint and that
 * `keyUsage`; `common-name-of-a-server` has the subject its name tells of;
 * `version-1` was signed by `openssl x509 -req -signkey`,
 * which adds no extension.
 */

const temporaryFolder = realpathSync(tmpdir());
const root = mkdtempSync(join(temporaryFolder, ROOT_NAME_PREFIX));
const elsewhere = mkdtempSync(join(temporaryFolder, 'cockpit-endpoint-test-'));
const folders: AgentFolders = {
  root,
  home: join(root, 'home'),
  configFolder: join(root, 'config'),
  workFolder: join(root, 'work'),
  temporaryFolder: join(root, 'tmp'),
};
const managedSettingsFolder = join(elsewhere, 'managed');
const machine = {
  temporaryFolder,
  home: '/home/someone',
  managedSettingsFolders: [managedSettingsFolder],
};

const ENDPOINT = 'https://127.0.0.2:8443';
const PLAIN_PORT = 4080;
const TOKEN = 'sk-ant-oat01-the-runs-own-token';

const TOKEN_FOLDER = join(folders.home, '.config', 'agent-cockpit');
const TOKEN_FILE = join(TOKEN_FOLDER, 'quest@127.0.0.2+8443');
const HELPER = 'cat ~/.config/agent-cockpit/quest@127.0.0.2+8443';
const CONFIGURATION = join(folders.configFolder, '.claude.json');
const USER_SETTINGS = join(folders.configFolder, 'settings.json');
const CERTIFICATES = fileURLToPath(new URL('../fixtures/certificates/', import.meta.url));
const CERTIFICATE = join(root, 'site', 'site.pem');

const NO_TOKEN = 'Bearer no-token-kept-yet';
/** The entry a user's agent is given. */
const ENTRY = {
  type: 'http',
  url: `${ENDPOINT}/agent/rust`,
  headers: { Authorization: NO_TOKEN },
  headersHelper: HELPER,
  timeout: 2_592_000_000,
};
const kept = (authorization: string): string =>
  `${JSON.stringify({ Authorization: authorization })}\n`;

const START = [
  '--session-id',
  '0c9a3d4e-0000-4000-8000-000000000000',
  '--permission-mode',
  'default',
];
const contractVariables = agentEnvironment(folders, {
  kind: 'scripted',
  origin: 'http://127.0.0.1:4010',
});
const liveVariables = agentEnvironment(folders, { kind: 'anthropic', token: TOKEN });

beforeEach(() => {
  for (const folder of Object.values(folders)) mkdirSync(folder, { recursive: true });
});
afterEach(() => {
  for (const folder of [...Object.values(folders).slice(1), managedSettingsFolder]) {
    rmSync(folder, { recursive: true, force: true });
  }
  for (const name of ['.claude', '.mcp.json', 'site', 'aside']) {
    rmSync(join(root, name), { recursive: true, force: true });
  }
});
afterAll(() => {
  for (const folder of [root, elsewhere]) rmSync(folder, { recursive: true, force: true });
});

function write(path: string, content: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content));
}

const projects = (...entries: readonly unknown[]): object => ({
  projects: Object.fromEntries(
    entries.map((entry, at) => [
      `${folders.workFolder}${at || ''}`,
      { mcpServers: { quest: entry } },
    ]),
  ),
});

/** Makes the files of a launch that has everything: the entry, the token's file, the certificate. */
function makeFiles(): void {
  write(CONFIGURATION, projects(ENTRY));
  write(TOKEN_FILE, kept('Bearer made-up-one'));
  mkdirSync(dirname(CERTIFICATE), { recursive: true });
  copyFileSync(join(CERTIFICATES, 'good.pem'), CERTIFICATE);
}

/** A launch of the contract suite's with everything. */
function whole(changes: Partial<AgentLaunch> = {}): AgentLaunch {
  return {
    environment: { ...contractVariables, NODE_EXTRA_CA_CERTS: CERTIFICATE },
    args: START,
    workFolder: folders.workFolder,
    root,
    endpoint: ENDPOINT,
    plainPort: PLAIN_PORT,
    ...changes,
  };
}

const check =
  (changes: Partial<AgentLaunch> = {}): (() => void) =>
  () =>
    assertStaysLocal(whole(changes), machine);

const withoutEndpoint = { endpoint: undefined, plainPort: undefined } as unknown as AgentLaunch;

describe('a launch that names no endpoint', () => {
  const bare =
    (args: readonly string[], more: Record<string, string> = {}) =>
    () =>
      assertStaysLocal(
        {
          environment: { ...contractVariables, ...more },
          args,
          workFolder: folders.workFolder,
          root,
        },
        machine,
      );
  const refusal = (why: string): Error => new Error(`The real agent is not started: ${why}.`);

  it('is judged as ever, each refusal in the words it had', () => {
    const servers = { mcpServers: { quest: ENTRY } };
    const places: [string, object][] = [
      [join(folders.workFolder, '.mcp.json'), servers],
      [join(root, '.mcp.json'), servers],
      [CONFIGURATION, servers],
      [CONFIGURATION, projects(ENTRY)],
      [join(folders.home, '.claude.json'), servers],
      [join(folders.configFolder, '.config.json'), servers],
      [join(folders.configFolder, '.claude-custom-oauth.json'), servers],
      [join(folders.home, '.claude-custom-oauth.json'), servers],
    ];
    for (const [path, content] of places) {
      write(path, content);
      expect(bare(START), path).toThrow(
        refusal(
          `the MCP servers of ${path}, which the agent would read: the MCP server "quest", which says "url": only a program has a rule`,
        ),
      );
      rmSync(path);
    }
    for (const args of [
      ['mcp'],
      ['mcp', 'list'],
      ['mcp', 'add-json', '--scope', 'local', 'quest', JSON.stringify(ENTRY)],
    ]) {
      expect(bare(args), args.join(' ')).toThrow(
        refusal(
          'the argument "mcp" has no rule in OPTION_RULES (test/support/real-agent/launch-rules.ts)',
        ),
      );
    }
    makeFiles();
    rmSync(CONFIGURATION);
    expect(bare(START, { NODE_EXTRA_CA_CERTS: CERTIFICATE })).toThrow(
      refusal(
        'NODE_EXTRA_CA_CERTS is no variable an agent is given: it has no rule in its table of variables (test/support/real-agent/launch-rules.ts)',
      ),
    );
    expect(bare([...START, '--', 'mcp'])).not.toThrow();
  });
});

describe('the endpoint a launch names', () => {
  /** A launch that names an endpoint and has nothing at it. */
  const naming = (endpoint: string) => check({ endpoint, environment: contractVariables });

  it.each([
    ['https://127.0.0.2:8443', '127.0.0.2+8443'],
    ['https://127.255.255.254:1', '127.255.255.254+1'],
    ['http://127.0.0.1:4360', '127.0.0.1+4360'],
  ])('may be %s, a server at it let through', (endpoint, host) => {
    const headersHelper = `cat ~/.config/agent-cockpit/quest@${host}`;
    write(CONFIGURATION, projects({ ...ENTRY, url: `${endpoint}/agent/rust`, headersHelper }));

    expect(naming(endpoint)).not.toThrow();
  });

  it.each([
    ['no TLS, but at 127.0.0.1', 'http://127.0.0.2:8443'],
    ['a name of this machine', 'https://localhost:8443'],
    ['a name', 'https://learn.example:8443'],
    ['an address of a network', 'https://10.0.0.1:8443'],
    ['a name that begins as a loopback address', 'https://127.0.0.1.example.com:8443'],
    ['a loopback address as the user of a name', 'https://127.0.0.2@example.com:8443'],
    ['no port', 'https://127.0.0.2'],
    ['a path', 'https://127.0.0.2:8443/agent'],
    ['a final slash', 'https://127.0.0.2:8443/'],
    ['a number cut short', 'https://127.1:8443'],
    ['an IPv6 address', 'https://[::1]:8443'],
    ['no TLS and a name of this machine', 'http://localhost:4360'],
    ['no TLS and an IPv6 address', 'http://[::1]:4360'],
    ['no TLS and no port', 'http://127.0.0.1'],
    ['no TLS and a path', 'http://127.0.0.1:4360/agent'],
    ['no TLS and a final slash', 'http://127.0.0.1:4360/'],
    ['no TLS and a number cut short', 'http://127.1:4360'],
  ])('is refused with %s', (_what, endpoint) => {
    expect(naming(endpoint)).toThrow(
      `the endpoint ${JSON.stringify(endpoint)} is neither https:, a loopback address by number and its port, nor http://127.0.0.1 and its port`,
    );
  });
});

describe('an endpoint without TLS', () => {
  const PLAIN = 'http://127.0.0.1:4360';
  const PLAIN_TOKEN_FILE = join(TOKEN_FOLDER, 'quest@127.0.0.1+4360');
  const PLAIN_ENTRY = {
    ...ENTRY,
    url: `${PLAIN}/agent/rust`,
    headersHelper: 'cat ~/.config/agent-cockpit/quest@127.0.0.1+4360',
  };
  const PLAIN_LAUNCH = { endpoint: PLAIN, plainPort: undefined } as unknown as AgentLaunch;
  const checkPlain = (changes: Partial<AgentLaunch> = {}) =>
    check({ ...PLAIN_LAUNCH, environment: contractVariables, ...changes });

  beforeEach(() => {
    makeFiles();
    write(CONFIGURATION, projects(PLAIN_ENTRY));
    write(PLAIN_TOKEN_FILE, kept('Bearer made-up-one'));
  });

  it('is refused with a certificate, a good one', () => {
    expect(checkPlain()).not.toThrow();

    const environment = { ...contractVariables, NODE_EXTRA_CA_CERTS: CERTIFICATE };
    expect(checkPlain({ environment })).toThrow('a certificate has no use at http:');
  });

  it('is refused on the real model, whose confinement has every line', () => {
    // As it would be at an endpoint over TLS, this one denied too.
    const lines = confinement();
    const { network } = lines.sandbox;
    const denied = ['127.0.0.1', ...network.deniedDomains.map((host) => host.replace(/:\d+$/, ''))];
    network.deniedDomains.push(...new Set(denied.map((host) => `${host}:4360`)));
    write(USER_SETTINGS, lines);
    const launch = { ...PLAIN_LAUNCH, plainPort: PLAIN_PORT, environment: liveVariables };

    expect(() => assertStaysLocal(whole(launch), machine, liveVariableRules(TOKEN))).toThrow(
      "the real model's agent has no endpoint without TLS",
    );
  });

  it.each<[string, () => void, string]>([
    [
      'an entry at the same address over TLS',
      () => write(CONFIGURATION, projects({ ...PLAIN_ENTRY, url: 'https://127.0.0.1:4360/a' })),
      `whose url is not at the endpoint ${PLAIN}`,
    ],
    [
      'a token’s file that is not made up',
      () => write(PLAIN_TOKEN_FILE, kept('Bearer sk-ant-oat01-a')),
      `whose token's file ${PLAIN_TOKEN_FILE} holds anything but one header with a made-up token`,
    ],
    [
      'the helper of another name',
      () =>
        write(
          CONFIGURATION,
          projects({
            ...PLAIN_ENTRY,
            headersHelper: PLAIN_ENTRY.headersHelper.replace('quest', 'other'),
          }),
        ),
      `whose headersHelper is not ${JSON.stringify(PLAIN_ENTRY.headersHelper)}`,
    ],
  ])('is held to every other rule: %s is refused', (_what, make, why) => {
    make();

    expect(checkPlain()).toThrow(`the MCP server "quest", ${why}`);
  });
});

describe('the entry of a server at the endpoint', () => {
  beforeEach(makeFiles);

  const PROGRAM = { type: 'stdio', command: '/bin/sh', args: ['-c', 'true'] };

  it.each<[string, object]>([
    ['of one folder', projects(ENTRY)],
    ['of two folders', projects(ENTRY, ENTRY)],
    [
      'beside one that is a program',
      { projects: { [folders.workFolder]: { mcpServers: { house: PROGRAM, quest: ENTRY } } } },
    ],
  ])('passes %s, in the configuration folder’s own file', (_what, content) => {
    write(CONFIGURATION, content);

    expect(check()).not.toThrow();
  });

  const { headers: _headers, ...HEADERLESS } = ENTRY;
  const ELSEWHERE = `whose url is not at the endpoint ${ENDPOINT}`;
  const HEADERS = 'whose headers are not the one that is no token';
  const ONLY_A_PROGRAM = 'which says "url": only a program has a rule';
  it.each<[string, object, string]>([
    ['at another port', { url: 'https://127.0.0.2:8444/agent/rust' }, ELSEWHERE],
    ['at another host', { url: 'https://127.0.0.3:8443/agent/rust' }, ELSEWHERE],
    ['at another scheme', { url: 'http://127.0.0.2:8443/agent/rust' }, ELSEWHERE],
    ['with a user', { url: 'https://ann@127.0.0.2:8443/agent/rust' }, 'whose url holds a user'],
    ['with a query', { url: `${ENTRY.url}?a=b` }, 'whose url holds a query'],
    ['with a fragment', { url: `${ENTRY.url}#a` }, 'whose url holds a fragment'],
    [
      'with a second header',
      { headers: { Authorization: NO_TOKEN, 'X-Another': 'made-up-one' } },
      HEADERS,
    ],
    ['with a token', { headers: { Authorization: 'Bearer made-up-one' } }, HEADERS],
    [
      'with a header that only begins as the right one',
      { headers: { Authorization: `${NO_TOKEN}-made-up-one` } },
      HEADERS,
    ],
    ['with a timeout that is a text', { timeout: '1' }, 'whose timeout is no number'],
    ['with a key that has no rule', { env: {} }, 'which says "env", which has no rule'],
    ['of another type', { type: 'sse' }, ONLY_A_PROGRAM],
    ['with an empty query', { url: `${ENTRY.url}?` }, 'whose url holds a query'],
    [
      'with a variable the agent would put in',
      { url: `${ENDPOINT}/\${HOME}` },
      'whose url is not written as it is read',
    ],
  ])('is refused %s', (_what, changes, why) => {
    write(CONFIGURATION, projects({ ...ENTRY, ...changes }));

    expect(check()).toThrow(`the MCP server "quest", ${why}`);
  });

  it('is refused with no headers, and in a launch that names no endpoint', () => {
    write(CONFIGURATION, projects(ENTRY));
    expect(check({ ...withoutEndpoint, environment: contractVariables })).toThrow(ONLY_A_PROGRAM);

    write(CONFIGURATION, projects(HEADERLESS));
    expect(check()).toThrow(`the MCP server "quest", ${HEADERS}`);
  });

  it('is refused under a name a shell reads as more than a word, though its helper names it so', () => {
    for (const name of ['x; id #', '$(id)', '../quest', '-quest', '']) {
      const headersHelper = `cat ~/.config/agent-cockpit/${name}@127.0.0.2+8443`;
      const mcpServers = { [name]: { ...ENTRY, headersHelper } };
      write(CONFIGURATION, { projects: { [folders.workFolder]: { mcpServers } } });
      expect(check(), name).toThrow('whose name a shell may read as more than a word');
    }
  });

  it('is refused in a file that says a thing twice, is a link, or gives variables', () => {
    const text = JSON.stringify(projects(ENTRY));
    write(CONFIGURATION, text.replace('"url":', '"url":"https://learn.example/a","url":'));
    expect(check()).toThrow('it says a thing twice');
    // As the agent writes it.
    write(CONFIGURATION, JSON.stringify(projects(ENTRY), null, 2));
    expect(check()).not.toThrow();

    const target = join(root, 'aside', 'configuration.json');
    write(target, projects(ENTRY));
    rmSync(CONFIGURATION);
    symlinkSync(target, CONFIGURATION);
    expect(check()).toThrow(`it is not a regular file inside ${root}`);
    rmSync(CONFIGURATION);

    for (const path of [CONFIGURATION, join(folders.home, '.claude.json')]) {
      write(path, { ...projects(), env: { NODE_EXTRA_CA_CERTS: '/tmp/another.pem' } });
      expect(check(), path).toThrow(`${path}, which the agent would read: it gives variables`);
      rmSync(path);
    }
  });

  const servers = { mcpServers: { quest: ENTRY } };
  it.each<[string, string, object, string]>([
    ['for every folder', CONFIGURATION, servers, ONLY_A_PROGRAM],
    ['in the folder', join(folders.workFolder, '.mcp.json'), servers, ONLY_A_PROGRAM],
    ['in a folder above', join(root, '.mcp.json'), servers, ONLY_A_PROGRAM],
    ['in the home’s file', join(folders.home, '.claude.json'), projects(ENTRY), ONLY_A_PROGRAM],
    [
      'in a file whose name has a suffix',
      join(folders.configFolder, '.claude-custom-oauth.json'),
      projects(ENTRY),
      ONLY_A_PROGRAM,
    ],
    [
      'in the legacy file',
      join(folders.configFolder, '.config.json'),
      projects(ENTRY),
      ONLY_A_PROGRAM,
    ],
    [
      'in the machine’s managed file',
      join(managedSettingsFolder, 'managed-mcp.json'),
      servers,
      "an organization's",
    ],
    [
      'of a second folder when it is wrong, the first right',
      CONFIGURATION,
      projects(ENTRY, { ...ENTRY, url: 'https://127.0.0.2:8444/agent/rust' }),
      ELSEWHERE,
    ],
  ])('is refused %s', (_what, path, content, why) => {
    write(path, content);

    expect(check()).toThrow(`the MCP servers of ${path}, which the agent would read: `);
    expect(check()).toThrow(why);
  });

  it('is refused on the command line, which gives the channel’s server alone', () => {
    const file = join(root, 'aside', 'mcp.json');
    write(file, servers);
    rmSync(file);
    writeFileSync(file, JSON.stringify(servers), { mode: 0o400 });

    expect(check({ args: [...START, '--mcp-config', file] })).toThrow(
      '--mcp-config is a server with "headersHelper", which has no rule',
    );
  });
});

describe('the helper of an entry', () => {
  beforeEach(makeFiles);

  it('passes whether its token is kept or not yet', () => {
    expect(check()).not.toThrow();

    rmSync(TOKEN_FILE);
    expect(check()).not.toThrow();
  });

  it.each([
    ['none', undefined],
    ['another program', HELPER.replace('cat', 'head')],
    ['a second command', `${HELPER}; id`],
    ['a pipe', `${HELPER} | sh`],
    ['a command once it went well', `${HELPER} && id`],
    ['a command within', `${HELPER}$(id)`],
    ['a second line', `${HELPER}\nid`],
    ['a second file', `${HELPER} ~/.config/agent-cockpit/quest@127.0.0.2+8443`],
    ['a way up', 'cat ~/.config/agent-cockpit/../agent-cockpit/quest@127.0.0.2+8443'],
    ['a home by its path', HELPER.replace('~', '/home/someone')],
    ['the file of another server', HELPER.replace('quest', 'other')],
    ['the file of another host', HELPER.replace('+8443', '+8444')],
    ['two spaces', HELPER.replace(' ', '  ')],
  ])('is refused as %s', (_what, headersHelper) => {
    write(CONFIGURATION, projects({ ...ENTRY, headersHelper }));

    expect(check()).toThrow(
      `the MCP server "quest", whose headersHelper is not ${JSON.stringify(HELPER)}`,
    );
  });

  const NOT_A_FILE = `whose token's file ${TOKEN_FILE} is not a regular file inside ${root}`;
  const NOT_MADE_UP = `whose token's file ${TOKEN_FILE} holds anything but one header with a made-up token`;
  /** Puts a link in the place of a file or a folder, to a copy of it made elsewhere. */
  function linkedTo(path: string, target: string, content: () => void): void {
    rmSync(path, { recursive: true, force: true });
    content();
    symlinkSync(target, path);
  }
  const aside = join(root, 'aside');
  it.each<[string, () => void, string]>([
    [
      'a link out of the run',
      () => {
        const target = join(elsewhere, 'token');
        linkedTo(TOKEN_FILE, target, () => write(target, kept('Bearer made-up-one')));
      },
      NOT_A_FILE,
    ],
    [
      'a link within the run',
      () => {
        const target = join(aside, 'token');
        linkedTo(TOKEN_FILE, target, () => write(target, kept('Bearer made-up-one')));
      },
      NOT_A_FILE,
    ],
    [
      'behind a folder that is a link',
      () =>
        linkedTo(join(folders.home, '.config'), aside, () =>
          write(join(aside, 'agent-cockpit', 'quest@127.0.0.2+8443'), kept('Bearer made-up-one')),
        ),
      NOT_A_FILE,
    ],
    [
      'a folder',
      () => {
        rmSync(TOKEN_FILE);
        mkdirSync(TOKEN_FILE);
      },
      NOT_A_FILE,
    ],
    ['no JSON', () => write(TOKEN_FILE, 'Bearer made-up-one'), NOT_MADE_UP],
    [
      'of a second header',
      () => write(TOKEN_FILE, { Authorization: 'Bearer made-up-one', 'X-Another': 'a' }),
      NOT_MADE_UP,
    ],
    ['of a real key', () => write(TOKEN_FILE, kept('Bearer sk-ant-oat01-a')), NOT_MADE_UP],
    ['of a token with a capital', () => write(TOKEN_FILE, kept('Bearer made-up-A')), NOT_MADE_UP],
    [
      'of a token and more after it',
      () => write(TOKEN_FILE, kept('Bearer made-up-one sk-ant-oat01-a')),
      NOT_MADE_UP,
    ],
  ])('is refused when its token’s file is %s, what it holds never told', (_what, make, why) => {
    make();

    expect(check()).toThrow(`the MCP server "quest", ${why}`);
    expect(check()).not.toThrow('sk-ant-oat01-a');
  });
});

describe('the certificate of the endpoint', () => {
  beforeEach(makeFiles);

  it('passes when it is one, no authority, for the endpoint’s address alone', () => {
    expect(check()).not.toThrow();
  });

  const NOT_A_FILE = `NODE_EXTRA_CA_CERTS is not a regular file inside ${root}`;
  const NOT_ONE = 'NODE_EXTRA_CA_CERTS is not a file of exactly one certificate';
  const MAY_SIGN =
    'NODE_EXTRA_CA_CERTS is a certificate with no critical basicConstraints of CA:FALSE';
  const FOR_ANOTHER =
    "NODE_EXTRA_CA_CERTS is a certificate for more or other than the endpoint's address";
  const given = (name: string) => () => copyFileSync(join(CERTIFICATES, name), CERTIFICATE);
  it.each<[string, () => void, string | RegExp]>([
    [
      'a link',
      () => {
        const target = join(root, 'aside', 'site.pem');
        mkdirSync(dirname(target));
        copyFileSync(join(CERTIFICATES, 'good.pem'), target);
        rmSync(CERTIFICATE);
        symlinkSync(target, CERTIFICATE);
      },
      NOT_A_FILE,
    ],
    ['absent', () => rmSync(CERTIFICATE), NOT_A_FILE],
    ['no certificate', () => write(CERTIFICATE, 'made up'), NOT_ONE],
    ['two, the second an authority', given('two.pem'), NOT_ONE],
    ['an authority', given('authority.pem'), MAY_SIGN],
    ['one that may sign, with no constraint', given('signs-with-no-constraint.pem'), MAY_SIGN],
    ['one with no constraint', given('no-constraint.pem'), MAY_SIGN],
    ['one whose constraint is not critical', given('constraint-not-critical.pem'), MAY_SIGN],
    [
      'of version 1, which has neither constraint nor address',
      given('version-1.pem'),
      /NODE_EXTRA_CA_CERTS is a certificate (with no critical basicConstraints|for more or other)/,
    ],
    ['for another address', given('other-address.pem'), FOR_ANOTHER],
    ['for two addresses', given('two-addresses.pem'), FOR_ANOTHER],
    ['for a name beside the address', given('name-beside-the-address.pem'), FOR_ANOTHER],
    // Node takes it for that server's: it has no name but the common one.
    ['of a server by its common name', given('common-name-of-a-server.pem'), FOR_ANOTHER],
    [
      'one that may sign, whatever its constraint says',
      given('constrained-yet-signs.pem'),
      'NODE_EXTRA_CA_CERTS is a certificate with an extension that has no rule',
    ],
    [
      'one with a block of another kind after it',
      () => {
        const good = readFileSync(join(CERTIFICATES, 'good.pem'), 'utf8');
        write(CERTIFICATE, `${good}-----BEGIN X509 CRL-----\nAAAA\n-----END X509 CRL-----\n`);
      },
      NOT_ONE,
    ],
    [
      'one that is no text',
      () => {
        const { raw } = new X509Certificate(readFileSync(join(CERTIFICATES, 'good.pem')));
        writeFileSync(CERTIFICATE, raw);
      },
      NOT_ONE,
    ],
  ])('is refused when it is %s', (_what, make, why) => {
    make();

    expect(check()).toThrow(why);
  });

  it('is refused outside the run, and in a launch that names no endpoint', () => {
    const outside = join(elsewhere, 'site.pem');
    copyFileSync(join(CERTIFICATES, 'good.pem'), outside);
    const variables = { ...contractVariables, NODE_EXTRA_CA_CERTS: outside };
    expect(check({ environment: variables })).toThrow(NOT_A_FILE);

    rmSync(CONFIGURATION);
    expect(check(withoutEndpoint)).toThrow('NODE_EXTRA_CA_CERTS is no variable an agent is given');
  });

  it.each([
    ['the user’s', USER_SETTINGS],
    ['an organization’s, kept', join(folders.configFolder, 'remote-settings.json')],
    ['the folder’s', join(folders.workFolder, '.claude', 'settings.json')],
    ['the folder’s local', join(folders.workFolder, '.claude', 'settings.local.json')],
    ['a folder above’s', join(root, '.claude', 'settings.json')],
    ['a folder above’s local', join(root, '.claude', 'settings.local.json')],
    ['the machine’s managed', join(managedSettingsFolder, 'managed-settings.json')],
  ])('is refused in %s settings, however good its file', (_what, path) => {
    write(path, { env: { NODE_EXTRA_CA_CERTS: CERTIFICATE } });

    expect(check()).toThrow(`the settings of ${path}, which the agent would read: `);
    expect(check()).toThrow('the variable NODE_EXTRA_CA_CERTS');
  });
});

describe('a command of the agent’s own for its servers', () => {
  beforeEach(makeFiles);

  const entry = JSON.stringify(ENTRY);
  const adding = (changes: object): string[] => [
    ...['mcp', 'add-json', '--scope', 'local', 'quest'],
    JSON.stringify({ ...ENTRY, ...changes }),
  ];

  it.each([
    [['mcp', 'list']],
    [['mcp', 'get', 'quest']],
    [['mcp', 'add-json', '--scope', 'local', 'quest', entry]],
    [['mcp', 'remove', '--scope', 'local', 'quest']],
  ])('passes in place of a session: %j', (args) => {
    expect(check({ args })).not.toThrow();
  });

  const NO_RULE = /claude mcp .*has no rule/;
  const SCOPE = '--scope local';
  it.each<[string, readonly string[], string | RegExp]>([
    ['no command', ['mcp'], NO_RULE],
    ['a server by its words', ['mcp', 'add', 'quest', ENTRY.url], NO_RULE],
    ['a server of the agent’s own', ['mcp', 'serve'], NO_RULE],
    ['a login', ['mcp', 'login', 'quest'], NO_RULE],
    ['another program’s servers', ['mcp', 'add-from-claude-desktop'], NO_RULE],
    ['the choices of a project', ['mcp', 'reset-project-choices'], NO_RULE],
    ['a command nobody knows', ['mcp', 'made-up'], NO_RULE],
    ['an entry for every folder', ['mcp', 'add-json', '--scope', 'user', 'quest', entry], SCOPE],
    ['an entry in the folder', ['mcp', 'add-json', '--scope', 'project', 'quest', entry], SCOPE],
    ['an entry of no scope told', ['mcp', 'add-json', 'quest', entry], SCOPE],
    ['a removal of no scope told', ['mcp', 'remove', 'quest'], SCOPE],
    ['the scope by its short name', ['mcp', 'add-json', '-s', 'local', 'quest', entry], SCOPE],
    ['the scope in one word', ['mcp', 'add-json', '--scope=local', 'quest', entry], SCOPE],
    [
      'a second scope',
      ['mcp', 'add-json', '--scope', 'local', '--scope', 'user', 'quest', entry],
      SCOPE,
    ],
    [
      'another option',
      ['mcp', 'add-json', '--scope', 'local', '--client-secret', 'quest', entry],
      '"--client-secret"',
    ],
    ['an entry that is no JSON', ['mcp', 'add-json', '--scope', 'local', 'quest', '{'], 'no JSON'],
    [
      'a program',
      ['mcp', 'add-json', '--scope', 'local', 'quest', '{"command":"/bin/sh"}'],
      'no server of type "http"',
    ],
    [
      'an entry at another host',
      adding({ url: 'https://127.0.0.3:8443/agent/rust' }),
      `whose url is not at the endpoint ${ENDPOINT}`,
    ],
    [
      'an entry with another helper',
      adding({ headersHelper: `${HELPER}; id` }),
      'whose headersHelper is not',
    ],
    [
      'an entry that says a thing twice',
      [
        ...['mcp', 'add-json', '--scope', 'local', 'quest'],
        entry.replace('"url":', '"url":"https://learn.example/a","url":'),
      ],
      'says a thing twice',
    ],
    ['an option in place of a name', ['mcp', 'get', '--help'], '"--help"'],
    ['more words than it has a use for', ['mcp', 'list', 'quest'], 'other words than none'],
  ])('is refused: %s', (_what, args, why) => {
    expect(check({ args })).toThrow(why);
    expect(check({ args })).toThrow('claude mcp');
  });
});

/** The settings of the user that confine an agent no cockpit starts, each line written out. */
const PLACES = {
  state: join(
    isAbsolute(process.env.XDG_STATE_HOME ?? '')
      ? (process.env.XDG_STATE_HOME as string)
      : join(homedir(), '.local', 'state'),
    'agent-cockpit',
  ),
  token: TOKEN_FOLDER,
  certificate: dirname(CERTIFICATE),
};
/** The real path of a folder that may not be there yet. */
const realPathOf = (path: string): string =>
  existsSync(path) ? realpathSync(path) : join(realPathOf(dirname(path)), basename(path));
const DENIED_FOLDERS = [...new Set([...Object.values(PLACES), realPathOf(PLACES.state)])].flatMap(
  (folder) => [`Read(/${folder}/**)`, `Edit(/${folder}/**)`],
);
const DENIED_EDITS = [
  'Edit(//**/.claude/settings.json)',
  'Edit(//**/.claude/settings.local.json)',
  'Edit(//**/.mcp.json)',
  'Edit(//**/.claude/hooks/**)',
  'Edit(//**/.claude/agents/**)',
  'Edit(//**/.claude/skills/**)',
  `Edit(/${folders.configFolder}/settings.json)`,
  `Edit(/${folders.configFolder}/.config.json)`,
  `Edit(/${folders.configFolder}/.claude*.json)`,
  `Edit(/${folders.home}/.claude*.json)`,
  `Edit(/${folders.configFolder}/plugins/**)`,
  `Edit(/${folders.configFolder}/agents/**)`,
  `Edit(/${folders.configFolder}/skills/**)`,
];
const HOSTS = ['localhost', '127.0.0.1', '0.0.0.0', '[::1]', '[::]', '127.0.0.2'];
const onBothPorts = (host: string): string[] => [`${host}:8443`, `${host}:${PLAIN_PORT}`];
const DENIED_ADDRESSES = HOSTS.flatMap(onBothPorts);
/** Those of this machine's interfaces, which no title names. */
const DENIED_INTERFACES = Object.values(networkInterfaces())
  .flatMap((addresses) => addresses ?? [])
  .map(({ address, family }) => (family === 'IPv6' ? `[${address}]` : address))
  .flatMap(onBothPorts);

function confinement(without: readonly string[] = []) {
  const kept = (line: string): boolean => !without.includes(line);
  return {
    permissions: {
      // The configuration file that is there is named too, though the pattern of its folder holds it.
      deny: [...DENIED_FOLDERS, ...DENIED_EDITS, `Edit(/${CONFIGURATION})`].filter(kept),
    },
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      network: {
        deniedDomains: [...new Set([...DENIED_ADDRESSES, ...DENIED_INTERFACES])].filter(kept),
        allowedDomains: [] as string[],
      },
      allowUnsandboxedCommands: false,
    },
  };
}

const LIVE = { environment: { ...liveVariables, NODE_EXTRA_CA_CERTS: CERTIFICATE } };
const checkLive =
  (changes: Partial<AgentLaunch> = {}): (() => void) =>
  () =>
    assertStaysLocal(whole({ ...LIVE, ...changes }), machine, liveVariableRules(TOKEN));

describe('a launch at the endpoint on the real model', () => {
  beforeEach(() => {
    makeFiles();
    write(USER_SETTINGS, confinement());
  });

  it('passes with every line of the confinement in the user’s settings', () => {
    expect(checkLive()).not.toThrow();
    expect(confinementProblem(whole(LIVE))).toBeUndefined();
  });

  const DENIED = [...DENIED_FOLDERS, ...DENIED_EDITS, ...DENIED_ADDRESSES];
  /** A line without the folders of this run and of this machine. */
  const named = (line: string): string =>
    line.replace(PLACES.state, '/<state>').replace(root, '/<run>');
  it.each(DENIED.map((line) => [named(line), line] as const))(
    'is refused without the line that denies %s',
    (_name, line) => {
      // An address of an interface's, 127.0.0.1's, is the same line.
      write(USER_SETTINGS, confinement([line]));

      expect(checkLive()).toThrow(`do not deny ${JSON.stringify(line)}`);
    },
  );

  it('is refused without the line that denies an address of this machine’s interfaces', () => {
    for (const line of DENIED_INTERFACES) {
      write(USER_SETTINGS, confinement([line]));
      expect(checkLive()).toThrow(`do not deny ${JSON.stringify(line)}`);
    }
  });

  const { sandbox, permissions } = confinement();
  const { allowedDomains: _allowed, ...noAllowed } = sandbox.network;
  const { allowUnsandboxedCommands: _un, ...noUnsandboxed } = sandbox;
  const { enabled: _enabled, ...noEnabled } = sandbox;
  const { failIfUnavailable: _fail, ...noFail } = sandbox;
  const allowing = { ...sandbox, network: { ...noAllowed, allowedDomains: ['127.0.0.1:8443'] } };
  it.each<[string, object, string]>([
    ['the empty list of what is allowed', { ...sandbox, network: noAllowed }, '"allowedDomains"'],
    ['the line that keeps commands in it', noUnsandboxed, '"allowUnsandboxedCommands"'],
    ['the sandbox on', noEnabled, '"enabled"'],
    ['the refusal to start without it', noFail, '"failIfUnavailable"'],
    ['nothing allowed', allowing, '"allowedDomains"'],
  ])('is refused without %s', (_what, given, name) => {
    write(USER_SETTINGS, { permissions, sandbox: given });

    expect(checkLive()).toThrow(`the sandbox's ${name}`);
  });

  it('is refused with no settings of the user’s, and when the site’s other port is not told', () => {
    expect(checkLive({ plainPort: undefined } as unknown as AgentLaunch)).toThrow('plainPort');

    rmSync(USER_SETTINGS);
    expect(checkLive()).toThrow(`${USER_SETTINGS} is not there`);
  });

  const OWN_TOOLS = ['mcp__quest__next_assignment', 'mcp__quest__return_check'];
  const files = [
    ['the folder', folders.workFolder],
    ['a folder above', root],
  ].flatMap(([where, folder]) =>
    ['settings.json', 'settings.local.json'].map((name): [string, string] => [
      `${name} of ${where}`,
      join(folder as string, '.claude', name),
    ]),
  );
  describe.each(files)('whose %s', (_where, path) => {
    it('allows the endpoint server’s own tools, as "don’t ask again" writes, passes', () => {
      write(path, { permissions: { allow: OWN_TOOLS } });

      expect(checkLive()).not.toThrow();
    });

    it.each<[string, object, string]>([
      [
        'allows a domain',
        { permissions: { allow: ['WebFetch(domain:learn.example)'] } },
        '"WebFetch(domain:learn.example)"',
      ],
      ['allows every edit', { permissions: { allow: ['Edit(//**)'] } }, '"Edit(//**)"'],
      ['allows every command', { permissions: { allow: [...OWN_TOOLS, 'Bash'] } }, '"Bash"'],
      [
        'allows a tool of another server',
        { permissions: { allow: ['mcp__other__next_assignment'] } },
        '"mcp__other__next_assignment"',
      ],
      ['chooses a mode', { permissions: { defaultMode: 'bypassPermissions' } }, '"defaultMode"'],
      [
        'adds a folder',
        { permissions: { additionalDirectories: ['/'] } },
        '"additionalDirectories"',
      ],
      [
        'allows an address',
        { sandbox: { network: { allowedDomains: ['127.0.0.1:8443'] } } },
        '"sandbox"',
      ],
      ['turns the sandbox off', { sandbox: { enabled: false } }, '"sandbox"'],
    ])('%s is refused', (_what, content, name) => {
      write(path, content);

      expect(checkLive()).toThrow(path);
      expect(checkLive()).toThrow(name);
    });
  });

  it.each<[string, readonly string[], string]>([
    [
      'a mode that asks less',
      [...START.slice(0, 2), '--permission-mode', 'auto'],
      '"--permission-mode"',
    ],
    ['a second mode', [...START, '--permission-mode', 'bypassPermissions'], '"--permission-mode"'],
    ['no mode, which the agent then chooses', START.slice(0, 2), '--permission-mode'],
    [
      'the user’s settings left out',
      [...START, '--setting-sources', 'project'],
      '"--setting-sources"',
    ],
    [
      'settings that win over the user’s',
      [...START, '--settings', '{"permissions":{"allow":["Bash"]}}'],
      '"--settings"',
    ],
  ])('is refused with %s', (_what, args, why) => {
    expect(checkLive({ args })).toThrow(why);
  });

  it('is refused when the user’s settings, an organization’s or a folder’s older rules let more through', () => {
    const { permissions: denied, sandbox: kept } = confinement();
    for (const more of [{ allow: ['Bash'] }, { defaultMode: 'bypassPermissions' }]) {
      write(USER_SETTINGS, { permissions: { ...denied, ...more }, sandbox: kept });
      expect(checkLive()).toThrow(Object.hasOwn(more, 'allow') ? '"Bash"' : '"defaultMode"');
    }
    write(USER_SETTINGS, confinement());

    const organizations = join(folders.configFolder, 'remote-settings.json');
    write(organizations, { permissions: { allow: ['Bash'] } });
    expect(checkLive()).toThrow(`the settings of ${organizations} carry the allowed "Bash"`);
    rmSync(organizations);

    const project = { mcpServers: { quest: ENTRY }, allowedTools: OWN_TOOLS };
    write(CONFIGURATION, { projects: { [folders.workFolder]: project } });
    expect(checkLive()).not.toThrow();
    const looser = { ...project, allowedTools: ['Bash'] };
    write(CONFIGURATION, { projects: { [folders.workFolder]: looser } });
    expect(checkLive()).toThrow(`the "allowedTools" of ${CONFIGURATION} carry the allowed "Bash"`);
  });

  it('is refused in settings that say a thing twice', () => {
    const text = JSON.stringify(confinement());
    write(USER_SETTINGS, text.replace('"enabled":true', '"enabled":false,"enabled":true'));

    expect(checkLive()).toThrow(`${USER_SETTINGS} says a thing twice`);
  });

  it('is refused unless the folder of the person’s cockpits is denied by its real path too', () => {
    const real = join(elsewhere, 'state');
    const link = join(elsewhere, 'link');
    mkdirSync(real);
    symlinkSync(real, link);
    vi.stubEnv('XDG_STATE_HOME', link);
    onTestFinished(() => void vi.unstubAllEnvs());
    const lines = [link, real].flatMap((folder) =>
      ['Read', 'Edit'].map((tool) => `${tool}(/${folder}/agent-cockpit/**)`),
    );
    const { permissions: denied, ...others } = confinement();
    const denying = (more: readonly string[]) =>
      write(USER_SETTINGS, { ...others, permissions: { deny: [...denied.deny, ...more] } });

    denying(lines.slice(0, 2));
    expect(checkLive()).toThrow(`do not deny ${JSON.stringify(lines[2])}`);
    denying(lines);
    expect(checkLive()).not.toThrow();
  });

  it('may do no more at the endpoint than one on the scripted API', () => {
    write(CONFIGURATION, projects({ ...ENTRY, url: 'https://127.0.0.2:8444/agent/rust' }));
    expect(checkLive()).toThrow(`whose url is not at the endpoint ${ENDPOINT}`);
    write(CONFIGURATION, projects(ENTRY));

    const outside = join(elsewhere, 'site.pem');
    copyFileSync(join(CERTIFICATES, 'good.pem'), outside);
    const environment = { ...liveVariables, NODE_EXTRA_CA_CERTS: outside };
    expect(checkLive({ environment })).toThrow('NODE_EXTRA_CA_CERTS is not a regular file inside');

    write(TOKEN_FILE, kept(`Bearer ${TOKEN}`));
    expect(checkLive()).toThrow('holds anything but one header with a made-up token');
    expect(checkLive()).not.toThrow(TOKEN);
    rmSync(TOKEN_FILE);
    const target = join(root, 'aside', 'token');
    write(target, kept('Bearer made-up-one'));
    symlinkSync(target, TOKEN_FILE);
    expect(checkLive()).toThrow(`is not a regular file inside ${root}`);
  });

  it('is no command of the agent’s own for its servers: that one is given no token of the person’s', () => {
    const args = ['mcp', 'list'];
    expect(checkLive({ args })).toThrow('claude mcp is not given the real model');

    // As such a command of a live run is started: the scripted key, and an address nobody listens on.
    expect(check({ args })).not.toThrow();
  });
});

describe('a launch at the endpoint on the scripted API', () => {
  beforeEach(makeFiles);

  it('needs no line of the confinement', () => {
    expect(check()).not.toThrow();

    expect(confinementProblem(whole())).toContain(`${USER_SETTINGS} is not there`);
  });

  it('is judged again at each start, by what its files hold then', () => {
    const launch = whole();
    const start = () => assertStaysLocal(launch, machine);
    expect(start).not.toThrow();

    write(TOKEN_FILE, kept('Bearer sk-ant-oat01-a'));
    expect(start).toThrow('holds anything but one header with a made-up token');

    write(TOKEN_FILE, kept('Bearer made-up-two'));
    expect(start).not.toThrow();
  });
});
