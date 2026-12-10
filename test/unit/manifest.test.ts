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

  it('has the six entries, and no other', () => {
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

  it('depends at run time on node-pty, ws and xterm.js only', () => {
    const names = Object.keys(manifest.dependencies);

    expect(names).toEqual(expect.arrayContaining(['node-pty', 'ws', '@xterm/xterm']));
    expect(names.filter((name) => !['node-pty', 'ws'].includes(name))).toSatisfy(
      (others: string[]) => others.every((name) => name.startsWith('@xterm/')),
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
    expect(manifest.devDependencies['@anthropic-ai/claude-code']).toBe('2.1.337');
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

  it('takes zod 4 as a peer, and Fastify as an optional one', () => {
    expect(Object.keys(manifest.peerDependencies).sort()).toEqual(['fastify', 'zod']);
    expect(manifest.peerDependencies.zod).toBe('^4');
    expect(manifest.peerDependenciesMeta).toEqual({ fastify: { optional: true } });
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
    'check',
  ])('has the script %s', (script) => {
    expect(manifest.scripts[script]).toEqual(expect.any(String));
  });

  it('runs each suite by its project, so that no other run takes the contract suite along', () => {
    expect(manifest.scripts.test).toBe('vitest run --project unit');
    expect(manifest.scripts['test:integration']).toBe('vitest run --project integration');
    expect(manifest.scripts['test:browser']).toBe('vitest run --project browser');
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
    expect(manifest.scripts['test:coverage']).toBe(
      "pnpm test:coverage:clean && pnpm test:coverage:fast && pnpm test:coverage:contract --tags-filter='!slow' && pnpm test:coverage:merge",
    );
    expect(manifest.scripts['test:coverage:merge']).toMatch(
      /^vitest --merge-reports=test-results\/coverage-runs --coverage( |$)/,
    );
  });

  it('gates on the same runs as test:coverage, the contract rows of the pinned agent alone left out', () => {
    expect(manifest.scripts['test:coverage:gate']).toBe(
      "pnpm test:coverage:clean && pnpm test:coverage:fast && pnpm test:coverage:contract --tags-filter='!agent' && pnpm test:coverage:merge",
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
});

describe('check:ci', () => {
  const check = readFileSync(new URL('ci/check.ts', root), 'utf8');

  it('runs the whole contract suite a second time, the slow rows with it', () => {
    expect(check).toContain('pnpm test:contract || status=$?');
    expect(check).not.toContain('--tags-filter');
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

  it('CI runs the steps of check, in its order: the coverage gate on one Node, the unit and integration suites on the other', () => {
    expect(scriptsOfCi).toEqual(
      scriptsOfCheck.flatMap((script) =>
        script === 'test:coverage' ? ['test:coverage:gate', 'test', 'test:integration'] : [script],
      ),
    );
  });

  it("CI installs Playwright's Chromium before the browser tests", () => {
    const install = workflow.indexOf('run: pnpm exec playwright install --with-deps chromium');
    expect(install).toBeGreaterThan(-1);
    expect(install).toBeLessThan(workflow.indexOf('run: pnpm test:browser'));
  });

  it("CI installs Playwright's Chromium before the end-to-end tests", () => {
    const install = workflow.indexOf('run: pnpm exec playwright install --with-deps chromium');
    expect(install).toBeGreaterThan(-1);
    expect(install).toBeLessThan(workflow.indexOf('run: pnpm test:e2e'));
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

  it('CI keeps the contract results, whether the suite passed or not', () => {
    const [, step = ''] =
      /\n( {6}- uses: actions\/upload-artifact@v\d+\n(?: {8,}.*\n?)+)/.exec(workflow) ?? [];

    expect(step).toContain('if: always()');
    expect(step).toContain('path: test-results/contract.json');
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
