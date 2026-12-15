import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { SessionHostError } from '../../src/server/session-host/session-host-error.ts';
import { createTmuxSessionHost } from '../../src/server/session-host/tmux-session-host.ts';

const folder = mkdtempSync(join(tmpdir(), 'cockpit-host-without-pty-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

describe('a session host made without node-pty', () => {
  it('refuses to attach, host-failed, before any tmux call', async () => {
    // In tmux's place: a script that writes down each call, and finds every session live.
    const calls = join(folder, 'calls');
    const executable = join(folder, 'tmux');
    writeFileSync(
      executable,
      `#!/bin/sh\necho "$*" >> '${calls}'\ncase "$*" in\n*has-session*) exit 0 ;;\nesac\n`,
    );
    chmodSync(executable, 0o755);
    const host = createTmuxSessionHost({ appName: 'my-app', executable });

    const error = await host.attach('s', { columns: 80, rows: 24 }).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );

    expect(error).toBeInstanceOf(SessionHostError);
    expect(error).toMatchObject({
      reason: 'host-failed',
      message: 'No terminal can attach: the host was made without node-pty.',
    });
    expect(existsSync(calls)).toBe(false);
  });
});
