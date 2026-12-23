import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MINIMUM_NODE_MAJOR } from '../../src/server/create-cockpit.ts';
import { ENTRY_FOLDERS } from '../support/entries.ts';

const root = new URL('../../', import.meta.url);

function readJson(file: string) {
  return JSON.parse(readFileSync(new URL(file, root), 'utf8'));
}

const manifest = readJson('package.json');

const EXACT_VERSION = /^\d+\.\d+\.\d+$/;

describe('package.json', () => {
  it('describes one ESM package for the Node createCockpit takes, under MIT', () => {
    expect(manifest).toMatchObject({
      name: '@duongtdn/agent-cockpit',
      type: 'module',
      engines: { node: `>=${MINIMUM_NODE_MAJOR}` },
      license: 'MIT',
      sideEffects: false,
    });
  });

  it('pins the package manager to one pnpm version', () => {
    expect(manifest.packageManager).toMatch(/^pnpm@\d+\.\d+\.\d+$/);
  });

  it('ships the build, the license, the readme and the changelog', () => {
    expect(manifest.files).toEqual(['dist', 'LICENSE', 'README.md', 'CHANGELOG.md']);
  });

  it('has the seven entries, and no other', () => {
    expect(Object.keys(ENTRY_FOLDERS)).toHaveLength(7);
    expect(Object.keys(manifest.exports)).toEqual(Object.keys(ENTRY_FOLDERS));
  });

  it.each(Object.entries(ENTRY_FOLDERS))(
    'points the entry %s at the build of src/%s, types first',
    (entry, folder) => {
      expect(Object.entries(manifest.exports[entry])).toEqual([
        ['types', `./dist/${folder}/index.d.ts`],
        ['import', `./dist/${folder}/index.js`],
      ]);
      expect(existsSync(new URL(`src/${folder}/index.ts`, root))).toBe(true);
    },
  );

  it('depends at run time on ws and xterm.js only', () => {
    const names = Object.keys(manifest.dependencies);

    expect(names).toEqual(expect.arrayContaining(['ws', '@xterm/xterm']));
    expect(names).not.toContain('node-pty');
    expect(names.filter((name) => name !== 'ws')).toSatisfy((others: string[]) =>
      others.every((name) => name.startsWith('@xterm/')),
    );
  });

  it('pins every dependency, run time and development, to an exact version', () => {
    const versions = Object.entries<string>({
      ...manifest.dependencies,
      ...manifest.devDependencies,
    });

    expect(versions.filter(([, version]) => !EXACT_VERSION.test(version))).toEqual([]);
  });

  it('pins the agent the contract suite runs to one exact version', () => {
    expect(manifest.devDependencies['@anthropic-ai/claude-code']).toBe('2.1.346');
  });

  it('lets pnpm run the install scripts of node-pty and of the pinned agent, and no other', () => {
    // Without its install script the agent's package holds a placeholder, not the agent.
    const workspace = readFileSync(new URL('pnpm-workspace.yaml', root), 'utf8');
    const [, list = ''] = /^onlyBuiltDependencies:\n((?: {2}- .+\n)+)/m.exec(workspace) ?? [];

    expect(
      list
        .trim()
        .split('\n')
        .map((line) => line.replace(/^ *- /, '').replaceAll('"', '')),
    ).toEqual(['@anthropic-ai/claude-code', 'node-pty']);
  });

  it('takes zod 4 as a peer, and Fastify and node-pty as optional ones', () => {
    expect(Object.keys(manifest.peerDependencies).sort()).toEqual(['fastify', 'node-pty', 'zod']);
    expect(manifest.peerDependencies.zod).toBe('^4');
    expect(manifest.peerDependenciesMeta).toEqual({
      fastify: { optional: true },
      'node-pty': { optional: true },
    });
  });

  it("states node-pty's peer range as a caret from the exact version it is developed with", () => {
    const developed = manifest.devDependencies['node-pty'];

    expect(developed).toMatch(EXACT_VERSION);
    expect(manifest.peerDependencies['node-pty']).toBe(`^${developed}`);
  });

  it.each([
    'build',
    'typecheck',
    'lint',
    'test',
    'test:integration',
    'test:coverage',
    'test:coverage:fast',
    'test:coverage:contract',
    'test:contract',
    'test:browser',
    'test:install',
    'check',
  ])('has the script %s', (script) => {
    expect(manifest.scripts[script]).toEqual(expect.any(String));
  });

  it('runs each suite by its project, so that no other run takes the contract suite along', () => {
    expect(manifest.scripts.test).toBe('vitest run --project unit');
    expect(manifest.scripts['test:integration']).toBe('vitest run --project integration');
    expect(manifest.scripts['test:browser']).toBe('vitest run --project browser');
    expect(manifest.scripts['test:install']).toBe('vitest run --project install');
    expect(manifest.scripts['test:contract']).toMatch(/^vitest run --project contract( |$)/);
  });

  it('fails the contract suite when it finds no test', () => {
    expect(manifest.scripts['test:contract']).not.toContain('passWithNoTests');
  });

  it('measures coverage over the unit, the integration and the contract tests together, as one number', () => {
    // The agent's behavior is the contract suite's to test, and the code that
    // follows it is counted there; the contract suite runs alone, never along
    // with another, so each run keeps its coverage and the gate holds the sum.
    const fast = manifest.scripts['test:coverage:fast'] ?? '';
    const contract = manifest.scripts['test:coverage:contract'] ?? '';
    expect(fast).toMatch(/^vitest run --project unit --project integration --coverage /);
    expect(contract).toMatch(/^vitest run --project contract --coverage /);
    for (const run of [fast, contract]) {
      expect(run).toContain('--coverage.thresholds.lines=0 --coverage.thresholds.branches=0');
      expect(run).toMatch(/--reporter=blob .*--outputFile\.blob=test-results\/coverage-runs\//);
    }
    expect(contract).toContain('--reporter=./test/contract/results-reporter.ts');
    // The rows of the pinned agent alone (the slow ones among them) run no code of src/:
    // they run where the pin can change, never in pnpm check.
    expect(manifest.scripts['test:coverage']).toBe(
      "pnpm test:coverage:clean && pnpm test:coverage:fast && pnpm test:coverage:contract --tags-filter='!agent' && pnpm test:coverage:merge",
    );
    expect(manifest.scripts['test:coverage:merge']).toMatch(
      /^vitest --merge-reports=test-results\/coverage-runs --coverage( |$)/,
    );
  });

  it('runs every contract row in test:contract, and leaves the filter to the script that calls the coverage run', () => {
    expect(manifest.scripts['test:contract']).toBe(
      'vitest run --project contract --reporter=default --reporter=./test/contract/results-reporter.ts',
    );
    expect(manifest.scripts['test:coverage:contract']).not.toContain('--tags-filter');
  });

  it('gives no script two filters', () => {
    const doubled = Object.entries<string>(manifest.scripts).filter(
      ([, command]) => command.split('--tags-filter').length > 2,
    );

    expect(doubled).toEqual([]);
  });

  it('runs the live suite by its own script, and in no other', () => {
    expect(manifest.scripts['test:live']).toBe(
      'vitest run --project live --reporter=default --reporter=./test/contract/results-reporter.ts',
    );
    const others = Object.entries<string>(manifest.scripts).filter(
      ([name, command]) => name !== 'test:live' && command.includes('--project live'),
    );
    expect(others).toEqual([]);
  });

  it('tries fresh seeds by a script of its own, which check:ci does not run', () => {
    // That neither check nor CI does is held by the exact lists of their scripts, below.
    expect(manifest.scripts['test:interleavings']).toBe('node ci/fresh-seeds.ts');
    expect(readFileSync(new URL('ci/check.ts', root), 'utf8')).not.toMatch(
      /test:interleavings|fresh-seeds/,
    );
  });
});

describe('check:ci', () => {
  const check = readFileSync(new URL('ci/check.ts', root), 'utf8');

  it('runs the whole contract suite a second time, the slow rows with it', () => {
    expect(check).toContain('pnpm test:contract || status=$?');
    expect(check).not.toContain('--tags-filter');
  });

  it('runs the install test on the host, for each Node, and not in its containers', () => {
    const [, inContainer = ''] = /const IN_CONTAINER = `([^`]*)`;/.exec(check) ?? [];

    expect(check).toContain('pnpm test:install');
    expect(check).toContain('COCKPIT_INSTALL_NODE');
    expect(inContainer).toContain('pnpm check');
    expect(inContainer).not.toContain('test:install');
  });
});

describe('the check script and CI', () => {
  const workflow = readFileSync(new URL('.github/workflows/ci.yml', root), 'utf8');
  // CI's machine preparation, shared with the nightly run.
  const machine = readFileSync(new URL('.github/actions/prepare-machine/action.yml', root), 'utf8');
  const scriptsOfCheck = [...manifest.scripts.check.matchAll(/pnpm ([a-z0-9:]+)/g)].map(
    ([, script]) => script,
  );
  const scriptsOfCi = [...workflow.matchAll(/run: pnpm ([a-z0-9:]+)$/gm)]
    .map(([, script]) => script)
    .filter((script) => script !== 'install');

  it('check typechecks, lints, runs the unit, integration and contract suites under the coverage gate, the browser suite, builds, packs, and runs the end-to-end tests on the build', () => {
    expect(scriptsOfCheck).toEqual([
      'typecheck',
      'lint',
      'test:coverage',
      'test:browser',
      'build',
      'test:pack',
      'test:e2e',
    ]);
  });

  it('CI runs a sanity check: typecheck, lint, the unit suite, build, pack, the install test, and the smoke suite, nothing of the regression suites', () => {
    expect(scriptsOfCi).toEqual([
      'typecheck',
      'lint',
      'test',
      'build',
      'test:pack',
      'test:install',
      'test:smoke',
    ]);
  });

  it('CI runs the install test on both Nodes, right after pack', () => {
    expect(workflow).toContain('      - run: pnpm test:pack\n      - run: pnpm test:install\n');
  });

  it('the smoke suite is in no script of the regression', () => {
    expect(manifest.scripts['test:smoke']).toBe('vitest run --project smoke');
    expect(manifest.scripts.check).not.toContain('smoke');
  });

  it('CI prepares its machine with the action it shares with the nightly run', () => {
    expect(workflow).toContain('uses: ./.github/actions/prepare-machine');
  });

  it('CI installs with the lockfile frozen', () => {
    expect(machine).toContain('pnpm install --frozen-lockfile');
  });

  it('CI installs tmux and what node-pty needs to compile', () => {
    const [, packages = ''] = /apt-get install --yes (.+)$/m.exec(machine) ?? [];

    expect(packages.split(' ')).toEqual(
      expect.arrayContaining(['tmux', 'build-essential', 'python3']),
    );
  });

  it('CI uses no secret', () => {
    expect(workflow).not.toContain('secrets.');
  });

  it('neither check nor CI runs the live suite', () => {
    expect(scriptsOfCheck).not.toContain('test:live');
    expect(workflow).not.toContain('test:live');
    expect(workflow).not.toContain('COCKPIT_LIVE_TOKEN');
  });
});

describe('the TypeScript configurations', () => {
  it('are strict, with checked index access and exact optional properties, on NodeNext', () => {
    expect(readJson('tsconfig.base.json').compilerOptions).toMatchObject({
      strict: true,
      noUncheckedIndexedAccess: true,
      exactOptionalPropertyTypes: true,
      module: 'NodeNext',
      moduleResolution: 'NodeNext',
    });
  });

  it('check browser code against the DOM library, without Node types', () => {
    const { compilerOptions, include } = readJson('tsconfig.browser.json');

    expect(compilerOptions.lib).toContain('DOM');
    expect(compilerOptions.types).toEqual([]);
    expect(include).toEqual(expect.arrayContaining(['src/client', 'src/terminal']));
  });

  it('check server code against Node types, without the DOM library', () => {
    const { compilerOptions, include } = readJson('tsconfig.server.json');

    expect(compilerOptions.lib).not.toContain('DOM');
    expect(compilerOptions.types).toEqual(['node']);
    expect(include).toEqual(
      expect.arrayContaining([
        'src/server',
        'src/fastify',
        'src/claude-code',
        'src/channel-server',
      ]),
    );
  });

  it('check the code of both sides under both', () => {
    for (const file of ['tsconfig.browser.json', 'tsconfig.server.json']) {
      expect(readJson(file).include).toEqual(expect.arrayContaining(['src/channel', 'src/shared']));
    }
  });

  it('build dist/ as a mirror of src/', () => {
    expect(readJson('tsconfig.build.json')).toMatchObject({
      compilerOptions: { rootDir: 'src', outDir: 'dist', declaration: true },
      include: ['src'],
    });
  });
});
