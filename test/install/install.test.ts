import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { environmentForNpm } from '../support/npm-environment.ts';
import { PATIENCE } from '../support/patience.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));

/** The Node the machine runs, by its major: `COCKPIT_INSTALL_NODE`, or the running Node's. */
const NODE = process.env.COCKPIT_INSTALL_NODE ?? process.versions.node.split('.')[0];

/** Runs Docker, failing the test, saying so, when the machine has none: the test is never skipped. */
function docker(args: readonly string[], timeout: number) {
  const result = spawnSync('docker', args, { encoding: 'utf8', timeout });
  if (result.error !== undefined) {
    throw new Error(`The install test needs Docker: ${result.error.message}`);
  }
  return result;
}

/** Packs the build into a new folder every user reads: the container runs as another user. */
function pack(): { folder: string; tarball: string } {
  const folder = mkdtempSync(join(tmpdir(), 'cockpit-install-'));
  try {
    chmodSync(folder, 0o755);
    execFileSync('npm', ['pack', '--pack-destination', folder], {
      cwd: root,
      env: environmentForNpm(),
      stdio: 'ignore',
    });
    const [tarball] = readdirSync(folder);
    if (tarball === undefined) throw new Error('npm pack wrote no tarball');
    chmodSync(join(folder, tarball), 0o644);
    return { folder, tarball };
  } catch (error) {
    rmSync(folder, { recursive: true, force: true });
    throw error;
  }
}

/** The JSON object the script prints last; the container's whole output in the failure when there is none. */
function lastLineRead(stdout: string, output: string): Record<string, unknown> {
  const last = stdout.trim().split('\n').at(-1) ?? '';
  try {
    return JSON.parse(last);
  } catch {
    throw new Error(`The install script printed no outcome:\n${output}`);
  }
}

describe('the packed cockpit, on a machine with no build tools', () => {
  it(`installs with npm without node-pty on Node ${NODE}; starts with the terminal off, and is refused terminal-unavailable with it on`, () => {
    const started = Date.now();
    const left = () => Math.max(PATIENCE.install - (Date.now() - started), 1);
    const image = `agent-cockpit-install:node${NODE}`;
    const container = `agent-cockpit-install-${process.pid}-${NODE}`;
    const { folder, tarball } = pack();
    try {
      const build = docker(
        [
          'build',
          '--file',
          join(root, 'ci', 'no-build-tools.Dockerfile'),
          '--build-arg',
          `NODE=${NODE}`,
          '--tag',
          image,
          join(root, 'ci'),
        ],
        left(),
      );
      expect(build.status, `${build.stdout}${build.stderr}`).toBe(0);

      const run = docker(
        [
          'run',
          '--rm',
          '--name',
          container,
          '--volume',
          `${folder}:/package:ro`,
          '--volume',
          `${join(root, 'test', 'install')}:/install:ro`,
          image,
          'sh',
          '/install/install-and-start.sh',
          `/package/${tarball}`,
        ],
        left(),
      );
      const output = `${run.stdout}${run.stderr}`;
      const outcome = lastLineRead(run.stdout, output);

      // Not a claim about the cockpit: without it, a machine that ships a compiler would pass.
      expect(outcome.buildTools, `not the machine this test needs:\n${output}`).toEqual([]);
      expect(outcome, output).toEqual({
        buildTools: [],
        install: 0,
        nodePtyInstalled: false,
        off: { started: true },
        on: { code: 'terminal-unavailable', message: expect.any(String) },
      });
      expect(run.status, output).toBe(0);
    } finally {
      rmSync(folder, { recursive: true, force: true });
      // Not through docker(): with no Docker it would throw again, over the test's own failure.
      spawnSync('docker', ['rm', '--force', container], {
        stdio: 'ignore',
        timeout: PATIENCE.exit,
      });
    }
  });
});
