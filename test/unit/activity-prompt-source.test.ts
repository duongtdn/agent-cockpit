import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type Activity, createActivity } from '../../src/server/activity/activity.ts';
import type { DriverEvent } from '../../src/server/driver.ts';
import type { LiveActivityEvent } from '../../src/shared/activity.ts';
import { createTestAsks } from '../support/sessions-doubles.ts';

/** A prompt's source, as the core's notes of what it sent decide it. */

const KEY = 'chapter-1';
const OTHER = 'chapter-2';

let activity: Activity;
let told: LiveActivityEvent[];
let appTurns: string[];

beforeEach(() => {
  appTurns = [];
  activity = createActivity({
    session: () => undefined,
    conversationOf: () => '6f1c2f0e-3b1a-4c66-9d57-0a4b8a3e5c11',
    asks: createTestAsks(),
    appTurnTaken: (key, turn) => {
      appTurns.push(`${key} ${turn}`);
    },
  });
  told = [];
  activity.follow(KEY, (event) => told.push(event));
  activity.follow(OTHER, (event) => told.push(event));
});

afterEach(() => activity.close());

function taken(text: string, key = KEY, byAgent = false): void {
  const fact: DriverEvent = byAgent
    ? { type: 'prompt-taken', prompt: text, turn: 'p', byAgent: true }
    : { type: 'prompt-taken', prompt: text, turn: 'p' };
  activity.told(key, [fact, { type: 'recorded', anchor: { prompt: 'p' } }]);
}

/** The sources of the prompts told, in order: `<key> <source>`. */
function sources(): string[] {
  return told.flatMap((event) => (event.type === 'prompt' ? [`${event.key} ${event.source}`] : []));
}

describe("a prompt's source", () => {
  it("is the app's for the next prompt taken with the noted text, once: the same text again is the terminal's", () => {
    activity.noted(KEY, 'Explain a');
    taken('Explain a');
    taken('Explain a');

    expect(sources()).toEqual([`${KEY} app`, `${KEY} terminal`]);
  });

  it("is the terminal's for another text, the note kept for the prompt that matches it", () => {
    activity.noted(KEY, 'Explain a');
    taken('Explain b');
    taken('Explain a');

    expect(sources()).toEqual([`${KEY} terminal`, `${KEY} app`]);
  });

  it("is the agent's for a prompt it began itself, the note kept", () => {
    activity.noted(KEY, 'Explain a');
    taken('<task-notification>', KEY, true);
    taken('Explain a');

    expect(sources()).toEqual([`${KEY} agent`, `${KEY} app`]);
  });

  it("is the terminal's for the noted text once the note was dropped", () => {
    activity.noted(KEY, 'Explain a');
    activity.dropNote(KEY);
    taken('Explain a');

    expect(sources()).toEqual([`${KEY} terminal`]);
  });

  it("is the app's only on the noted key: another key's same text is the terminal's", () => {
    activity.noted(KEY, 'Explain a');
    taken('Explain a', OTHER);
    taken('Explain a');

    expect(sources()).toEqual([`${OTHER} terminal`, `${KEY} app`]);
  });

  it("is decided when the prompt is heard: held for the agent's record while the app notes its next prompt, it stays the app's", () => {
    activity.noted(KEY, 'Explain a');
    activity.told(KEY, [{ type: 'prompt-taken', prompt: 'Explain a', turn: 'p1' }]);
    activity.noted(KEY, 'Explain b');
    activity.told(KEY, [{ type: 'recorded', anchor: { prompt: 'p1' } }]);
    activity.told(KEY, [
      { type: 'prompt-taken', prompt: 'Explain b', turn: 'p2' },
      { type: 'recorded', anchor: { prompt: 'p2' } },
    ]);

    expect(sources()).toEqual([`${KEY} app`, `${KEY} app`]);
  });
});

describe("the app's turns, written for history", () => {
  it("are the turns of prompts the app's note matched, with their turn; not a terminal's, an agent's, or one with no turn", () => {
    activity.noted(KEY, 'Explain a');
    taken('Explain a');
    taken('Explain b');
    activity.noted(KEY, 'Explain c');
    taken('Explain c', KEY, true);
    activity.told(KEY, [{ type: 'prompt-taken', prompt: 'Explain c' }]);

    expect(appTurns).toEqual([`${KEY} p`]);
  });
});
