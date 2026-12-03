import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { claudeCode } from '../../src/claude-code/index.ts';
import { createCockpitClient } from '../../src/client/index.ts';
import { ACTIVITY_BUFFER_BYTES } from '../../src/server/activity/stream.ts';
import { type Cockpit, createCockpit, type Job } from '../../src/server/index.ts';
import { createTmuxSessionHost } from '../../src/server/session-host/tmux-session-host.ts';
import type { ActivitySnapshot } from '../../src/shared/activity.ts';
import { followActivityPath } from '../../src/shared/wire.ts';
import { type FollowedEvent, followedActivity } from '../support/activity-events.ts';
import { writeAgentShim } from '../support/agent-shim.ts';
import { openPage } from '../support/browser-page.ts';
import { eventually } from '../support/eventually.ts';
import { fakeAgentCommand } from '../support/fake-agent/launching.ts';
import { type AskedCall, writeScript } from '../support/fake-agent/script.ts';
import { type NodeHttpApp, startNodeHttpApp } from '../support/node-http-app.ts';
import { installPageWebSocket } from '../support/page-web-socket.ts';
import { PATIENCE } from '../support/patience.ts';

/**
 * A key's activity through the assembled cockpit, the fake agent in tmux
 * and the real client in Node: what a page missed while its socket was
 * down is replayed after its cursor, or told as a gap with where things
 * stand once the buffer let it go.
 */

const explain = {
  id: 'explain',
  title: 'Explain a file',
  args: z.object({ file: z.string().min(1) }),
  key: ({ file }: { file: string }) => `explain-${file}`,
  prompt: ({ file }: { file: string }) => `Explain ${file}`,
} satisfies Job<z.ZodObject<{ file: z.ZodString }>>;

const KEY = 'explain-a';

const call = (name: string): AskedCall => ({
  tool: 'Bash',
  input: { command: `touch ${name}`, description: `Create ${name}` },
});

let root: string;
let made = 0;
const cleanups: (() => Promise<void> | void)[] = [];

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'cockpit-activity-')));
  const shims = join(root, 'bin');
  mkdirSync(shims);
  writeAgentShim(shims, fakeAgentCommand());
  vi.stubEnv('PATH', `${shims}:${process.env.PATH}`);
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(root, 'config'));
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllGlobals();
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

interface Started {
  readonly cockpit: Cockpit;
  readonly app: NodeHttpApp;
  readonly directory: string;
  /** The server's own follow of the key: the reference list. */
  readonly server: ReturnType<typeof followedActivity>;
  /** The page's follow of the key, through the real client. */
  readonly page: ReturnType<typeof followedActivity>;
}

/** A cockpit of an app of its own, its activity followed by the server and by a page. */
async function started(): Promise<Started> {
  made += 1;
  const name = `activity-${process.pid}-${made}`;
  const directory = join(root, `work-${made}`);
  mkdirSync(directory);
  const app = await startNodeHttpApp('127.0.0.1');
  cleanups.push(() => app.close());
  const cockpit = await createCockpit({
    name,
    directory,
    driver: claudeCode(),
    jobs: [explain as unknown as Job],
    stateDirectory: join(root, `state-${made}`),
    port: app.port,
  });
  cleanups.push(async () => {
    await cockpit.close();
    await createTmuxSessionHost({ appName: name }).shutDown();
  });
  app.serve(cockpit);
  const server = followedActivity();
  cleanups.push(cockpit.activity.follow(KEY, server.onEvent));
  openPage(cockpit.link(`http://127.0.0.1:${app.port}/`));
  installPageWebSocket();
  const page = followedActivity();
  const client = createCockpitClient({ baseUrl: '/cockpit' });
  cleanups.push(client.activity.follow(KEY, page.onEvent, page.onSnapshot));
  return { cockpit, app, directory, server, page };
}

const isAskOpened = (event: FollowedEvent) => event.type === 'ask-opened';

/** The events of the server's follow told after the one with the cursor. */
function after(events: readonly FollowedEvent[], cursor: string): FollowedEvent[] {
  return events.slice(events.findIndex((event) => event.cursor === cursor) + 1);
}

describe("a page's activity across a drop", () => {
  it(
    'is replayed after the last cursor the page received: the snapshot first, then nothing missed or twice',
    async () => {
      const { cockpit, app, directory, server, page } = await started();
      writeScript(directory, [
        { do: 'turn', reply: 'Made both.', texts: ['Making them.'], asks: [call('a'), call('b')] },
        { do: 'hold' },
      ]);
      await cockpit.run('explain', { file: 'a' });
      const first = await page.untilEvent(isAskOpened, PATIENCE.agentStep);
      await eventually(() => expect(page.events.at(-1)?.cursor).toBe(server.events.at(-1)?.cursor));
      const lastReceived = page.events.at(-1)?.cursor ?? '';

      const held = app.holdUpgrades();
      app.dropSockets();
      await cockpit.asks.answer(first.type === 'ask-opened' ? first.ask.id : '', { allow: true });
      const second = await server.untilEvent(
        (event) => isAskOpened(event) && event.cursor !== first.cursor,
        PATIENCE.agentStep,
      );
      await eventually(() => expect(held.paths).toHaveLength(1));
      held.admit();
      await page.until(([kind]) => kind === 'snapshot');
      await cockpit.asks.answer(second.type === 'ask-opened' ? second.ask.id : '', { allow: true });
      await page.untilEvent((event) => event.type === 'turn-ended', PATIENCE.agentStep);
      await eventually(() => expect(page.events.at(-1)?.cursor).toBe(server.events.at(-1)?.cursor));

      expect(held.paths).toEqual([followActivityPath(KEY, lastReceived)]);
      const snapshots = page.entries.filter(([kind]) => kind === 'snapshot');
      expect(snapshots).toHaveLength(1);
      const [, snapshot] = snapshots[0] as ['snapshot', ActivitySnapshot];
      expect(snapshot.session?.state).toBe('waiting');
      expect(snapshot.asks).toEqual([second.type === 'ask-opened' ? second.ask : undefined]);
      const atSnapshot = page.entries.findIndex(([kind]) => kind === 'snapshot');
      expect(page.entries.slice(atSnapshot + 1).map(([, value]) => value)).toEqual(
        after(server.events, lastReceived),
      );
      expect(page.events).toEqual(server.events);
      // The texts are read from the transcript, in the agent's order: the last before the turn's end.
      const kinds = server.events.map((event) =>
        event.type === 'message' ? `message ${event.text}` : event.type,
      );
      expect(kinds.filter((kind) => kind.startsWith('message'))).toEqual([
        'message Making them.',
        'message Made both.',
      ]);
      expect(kinds.slice(-2)).toEqual(['message Made both.', 'turn-ended']);
    },
    PATIENCE.integrationTest,
  );

  it(
    'is told as a gap once the buffer let what the page missed go: the snapshot, then the gap with it, nothing older',
    async () => {
      const { cockpit, app, directory, server, page } = await started();
      const fifth = Math.floor(ACTIVITY_BUFFER_BYTES / 5);
      const texts = ['1', '2', '3', '4', '5', '6'].map((mark) => mark.repeat(fifth));
      writeScript(directory, [
        { do: 'turn', reply: 'Wrote it all.', texts, asks: [call('a')] },
        { do: 'hold' },
      ]);
      await cockpit.run('explain', { file: 'a' });
      const asked = await page.untilEvent(isAskOpened, PATIENCE.agentStep);
      await eventually(() => expect(page.events.at(-1)?.cursor).toBe(server.events.at(-1)?.cursor));
      const toldBefore = page.events.length;

      const held = app.holdUpgrades();
      app.dropSockets();
      await cockpit.asks.answer(asked.type === 'ask-opened' ? asked.ask.id : '', { allow: true });
      await server.untilEvent((event) => event.type === 'turn-ended', PATIENCE.agentStep);
      await eventually(() => expect(held.paths).toHaveLength(1));
      held.admit();
      const gap = await page.untilEvent((event) => event.type === 'gap');

      const atSnapshot = page.entries.findIndex(([kind]) => kind === 'snapshot');
      const [, snapshot] = page.entries[atSnapshot] as ['snapshot', ActivitySnapshot];
      expect(snapshot.session).toMatchObject({ state: 'idle', lastMessage: 'Wrote it all.' });
      expect(page.entries[atSnapshot + 1]).toEqual(['event', gap]);
      expect(gap).toEqual({
        type: 'gap',
        key: KEY,
        at: expect.any(String),
        cursor: server.events.at(-1)?.cursor,
        snapshot,
      });
      expect(page.events.slice(toldBefore)).toEqual([gap]);
      // The texts that turned the buffer over were read from the transcript, each whole.
      expect(
        server.events.flatMap((event) => (event.type === 'message' ? [event.text] : [])),
      ).toEqual([...texts, 'Wrote it all.']);
    },
    PATIENCE.integrationTest,
  );
});
