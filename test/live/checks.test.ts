import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { z } from 'zod';
import type { LiveActivityEvent } from '../../src/shared/activity.ts';
import type { Ask } from '../../src/shared/ask.ts';
import type { Session } from '../../src/shared/session.ts';
import { type HarnessCockpit, SAID_KEY } from '../contract/cockpit-harness.ts';
import { HOUSE } from '../support/channel-client.ts';
import { eventually } from '../support/eventually.ts';
import { PATIENCE } from '../support/patience.ts';
import { LIVE_MODEL, startLiveCockpit } from './live-harness.ts';

/**
 * What only the real model shows, through the same cockpit as the
 * contract rows: the login, an automatic compaction, the model's own use
 * of the channel and of a question. Run by hand, `pnpm test:live`, with a
 * token given for the run; each value a check reads back is a nonce, so
 * that a model cannot pass by guessing.
 */

/** A word no model guesses. */
function nonce(): string {
  return `w${randomUUID().slice(0, 8)}`;
}

/**
 * Waits until the key's session is idle once more than it was: after a
 * turn the test started, as told by the cockpit.
 *
 * @param idleBefore - How many times the session was seen idle before the turn.
 */
async function nextIdle(cockpit: HarnessCockpit, idleBefore: number): Promise<Session> {
  return eventually(
    () => {
      const session = cockpit.cockpit.sessions.list().find((each) => each.key === SAID_KEY);
      if (idlesSoFar(cockpit) <= idleBefore || session?.state !== 'idle') {
        throw new Error(`The session went through: ${cockpit.states(SAID_KEY).join(', ')}.`);
      }
      return session;
    },
    undefined,
    PATIENCE.liveTurn,
  );
}

/** How many times the session was seen idle so far. */
function idlesSoFar(cockpit: HarnessCockpit): number {
  return cockpit.states(SAID_KEY).filter((state) => state === 'idle').length;
}

/** The last message of an idle session. */
function lastMessageOf(session: Session): string {
  return session.state === 'idle' ? (session.lastMessage ?? '') : '';
}

it("L1 — The login: a run through the cockpit gets the real model's reply, and a one-shot call with an output schema returns a value that fits it", async () => {
  const cockpit = await startLiveCockpit();
  const word = nonce();

  await cockpit.say(`Reply with the word ${word} alone.`);
  const idle = await nextIdle(cockpit, 0);
  const sum = await cockpit.cockpit.oneShot('What is 2 + 3? Give the sum.', {
    model: LIVE_MODEL,
    output: z.object({ sum: z.number() }),
  });

  expect(lastMessageOf(idle)).toContain(word);
  expect(sum.result).toEqual({ sum: 5 });
});

/**
 * At most this many long prompts for the context to fill past the early
 * threshold, and for a summary written in the background to be applied.
 */
const PROMPTS_FOR_A_COMPACTION = 8;

/** A long text the model is asked to keep: some 5,000 tokens. */
function longText(round: number): string {
  return Array.from(
    { length: 600 },
    (_, line) => `Line ${round}.${line}: the house has ${line} rooms on floor ${round}.`,
  ).join('\n');
}

it('L2 — An automatic compaction on the real model: with its threshold set low, the session compacts by itself (PostCompact trigger auto), idle between its turns, an automatic PreCompact moving its state at no time, and activity tells compacted, auto', async () => {
  const cockpit = await startLiveCockpit({
    variables: { CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: '50', CLAUDE_CODE_AUTO_COMPACT_WINDOW: '60000' },
  });
  const events: LiveActivityEvent[] = [];
  cockpit.cockpit.activity.follow(SAID_KEY, (event) => void events.push(event));
  // Claude Code may write the summary in the background, beside a turn, after it or while idle
  // (its PreCompact, trigger auto), and apply it at a later request: only PostCompact tells it done.
  const autoCompaction = () =>
    cockpit.hooksRead.some((request) => {
      const payload = request.body as Record<string, unknown>;
      return payload.hook_event_name === 'PostCompact' && payload.trigger === 'auto';
    });
  const listed = () => cockpit.cockpit.sessions.list().find((each) => each.key === SAID_KEY);

  await cockpit.say(`Keep this text in mind; reply OK.\n${longText(0)}`);
  await nextIdle(cockpit, 0);
  for (let round = 1; round < PROMPTS_FOR_A_COMPACTION && !autoCompaction(); round++) {
    // A summary armed after the last turn, or while idle, leaves the session waiting for a prompt.
    expect(listed()?.state).toBe('idle');
    const before = idlesSoFar(cockpit);
    await cockpit.send(SAID_KEY, `Keep this text in mind too; reply OK.\n${longText(round)}`);
    await nextIdle(cockpit, before);
  }

  expect(autoCompaction(), `No automatic compaction in ${PROMPTS_FOR_A_COMPACTION} prompts.`).toBe(
    true,
  );
  await eventually(() => expect(listed()?.state).toBe('idle'), undefined, PATIENCE.liveTurn);
  await eventually(
    () =>
      expect(events).toContainEqual(
        expect.objectContaining({ type: 'compacted', trigger: 'auto' }),
      ),
    undefined,
    PATIENCE.liveTurn,
  );
});

it("L3 — The channel: asked to get a value from the app, the model calls the channel's request, channel.on gets it with the session's key, and the app's answer reaches the reply", async () => {
  const cockpit = await startLiveCockpit({ channel: HOUSE });
  const word = nonce();
  const keys: (string | undefined)[] = [];
  cockpit.channel.on('awaitReview', (call) => {
    keys.push(call.session?.key);
    void cockpit.channel.respond(call.id, { approved: true, note: word });
  });

  await cockpit.say(
    `Call the awaitReview tool of the ${cockpit.name} server with the summary "two rooms", then reply with the note it returns, alone.`,
  );
  const idle = await nextIdle(cockpit, 0);

  expect(keys).toEqual([SAID_KEY]);
  expect(lastMessageOf(idle)).toContain(word);
});

it.each(['default', 'auto'] as const)(
  "L4 — A question in %s: the model asks the person to choose, the cockpit offers it to the app (question, answerable by the app), and the app's choice reaches the reply",
  async (permissionMode) => {
    const first = nonce();
    const second = nonce();
    const offered: Ask[] = [];
    const cockpit = await startLiveCockpit({
      driver: { permissionMode },
      expects: (ask) => ask.kind === 'question',
    });
    cockpit.cockpit.asks.follow(SAID_KEY, (ask) => {
      if (ask.kind !== 'question') return;
      offered.push(ask);
      void cockpit.cockpit.asks.answer(ask.id, { answers: [{ choices: [second] }] });
    });

    await cockpit.say(
      `Use your AskUserQuestion tool to ask me which of two options I prefer, labelled "${first}" and "${second}". Then reply with the label I chose, alone.`,
    );
    const idle = await nextIdle(cockpit, 0);

    expect(offered).toEqual([expect.objectContaining({ kind: 'question', answerable: 'app' })]);
    expect(lastMessageOf(idle)).toContain(second);
  },
);
