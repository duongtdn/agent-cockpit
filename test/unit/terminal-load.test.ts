import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { claudeCode } from '../../src/claude-code/index.ts';
import { isCockpitError } from '../../src/shared/cockpit-error.ts';
import { pretend, refusalOfStart as refusal, restorePretended } from '../support/start-refusal.ts';

// node-pty, in this file only, as on a machine where it is not installed or
// its build failed: each load of it runs the factory, which counts and throws.
const { loads, UNBUILT } = vi.hoisted(() => ({
  loads: { count: 0 },
  UNBUILT: new Error('node-pty: no build here'),
}));
vi.mock('node-pty', () => {
  loads.count += 1;
  throw UNBUILT;
});

const MESSAGE =
  "The cockpit's terminal needs node-pty, which could not be loaded: install node-pty in the app (on Linux and WSL it compiles, with python3, make and a C++ compiler), or set terminal: 'off' if the app mounts no terminal.";

const folder = mkdtempSync(join(tmpdir(), 'cockpit-terminal-load-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

let states = 0;
/** A state folder of the test's own, which the start would open if it got that far. */
function freshStateDirectory(): string {
  states += 1;
  return join(folder, `state-${states}`);
}

const valid = () => ({ name: 'my-app', directory: folder, driver: claudeCode(), jobs: [] });

beforeEach(() => {
  loads.count = 0;
  // No tmux on the PATH: a start that reaches the machine's tmux refuses there, and starts none.
  vi.stubEnv('PATH', mkdtempSync(join(folder, 'no-tmux-')));
});

afterEach(() => {
  restorePretended();
  vi.unstubAllEnvs();
});

describe("the start's load of node-pty", () => {
  it.each([
    ['on', { terminal: 'on' }],
    ['loopback', { terminal: 'loopback' }],
    ['unset (the default)', {}],
  ])(
    'with the terminal %s and node-pty not loadable, refuses the start terminal-unavailable, having loaded it once and opened nothing',
    async (_terminal, switched) => {
      const stateDirectory = freshStateDirectory();

      const error = await refusal({ ...valid(), ...switched, stateDirectory });

      expect(isCockpitError(error, 'terminal-unavailable')).toBe(true);
      expect((error as Error).message).toBe(MESSAGE);
      expect(loads.count).toBe(1);
      expect(existsSync(stateDirectory)).toBe(false);
    },
  );

  it("keeps the loader's error as the refusal's cause", async () => {
    const error = await refusal({
      ...valid(),
      terminal: 'on',
      stateDirectory: freshStateDirectory(),
    });

    expect((error as Error).cause).toBeInstanceOf(Error);
    expect(((error as Error).cause as Error).cause).toBe(UNBUILT);
  });

  it("with the terminal off, never loads node-pty, and goes on to the machine's tmux", async () => {
    const error = await refusal({
      ...valid(),
      terminal: 'off',
      stateDirectory: freshStateDirectory(),
    });

    expect(error).toMatchObject({
      code: 'unsupported-machine',
      what: 'tmux',
      found: 'none',
      required: '3.2a or later',
    });
    expect(loads.count).toBe(0);
  });

  it('loads after the options, the platform and Node are checked', async () => {
    expect(
      await refusal({
        ...valid(),
        name: '',
        terminal: 'on',
        stateDirectory: freshStateDirectory(),
      }),
    ).toMatchObject({ code: 'invalid-options' });
    expect(loads.count).toBe(0);

    pretend(process.versions, 'node', '20.18.0');
    expect(
      await refusal({ ...valid(), terminal: 'on', stateDirectory: freshStateDirectory() }),
    ).toMatchObject({ code: 'unsupported-machine', what: 'node' });
    expect(loads.count).toBe(0);
  });
});
