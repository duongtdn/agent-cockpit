import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AgentSignalError,
  anyInterruption,
  chooseRole,
  interruption,
  interruptionForToolUse,
  isRecordOf,
  localCommandCaveat,
  localCommandError,
  localCommandName,
  localCommandOutput,
  localCommandTags,
  optionOf,
  permission,
  pressOnDialog,
  type RecordSignal,
  recordedIn,
  type ScreenSignal,
  selectRole,
  shows,
  typeRole,
  untilGoneOf,
  untilRecorded,
  untilShows,
  useAgentVersionFrom,
  waitsForTheBox,
} from '../contract/dialog-keys.ts';
import type { AgentSession, TranscriptEntry } from '../support/agent-session.ts';
import { eventually } from '../support/eventually.ts';
import { PATIENCE, POLL } from '../support/patience.ts';
import { pinnedAgentVersion } from '../support/real-agent/binary.ts';
import { transcripts } from '../support/transcript-corpus.ts';

// The wait of `eventually` pauses with Node's timers, which a fake clock does not move:
// its pause is the global timer's, so that the fake clock moves both the time and the pause.
vi.mock('node:timers/promises', () => ({
  setTimeout: (ms: number) => new Promise<void>((resolve) => globalThis.setTimeout(resolve, ms)),
}));

/**
 * A session whose agent took the first key but acts on it slowly: it is
 * still there when the key is pressed again, and gone by the time the
 * press reaches its terminal.
 */
function sessionLeavingSlowly(): AgentSession & { presses: number } {
  let live = true;
  const session = {
    name: 'slow-1',
    id: 'id',
    presses: 0,
    async press() {
      session.presses += 1;
      if (session.presses === 1) return;
      live = false;
      throw new Error('no server running');
    },
    isLive: async () => live,
    screen: async () => 'a dialog',
    screenWithCursor: async () => ({ text: 'a dialog', cursor: { row: 0, column: 0 } }),
    type: async () => {},
    typeInOneWrite: async () => {},
    transcript: () => [],
    processId: async () => 1,
    ended: new Promise<never>(() => {}),
  };
  return session;
}

describe('a key pressed on a start-up dialog', () => {
  it('is taken when the session it would leave is gone before the key is pressed again', async () => {
    const session = sessionLeavingSlowly();

    await pressOnDialog(session, 'Enter', (screen) => screen === undefined);

    expect(session.presses).toBe(2);
  });

  it('fails on a press that fails while the session lives', async () => {
    const session = { ...sessionLeavingSlowly(), isLive: async () => true };
    session.press = async () => {
      throw new Error('tmux failed');
    };

    await expect(pressOnDialog(session, 'Enter', () => false)).rejects.toThrow('tmux failed');
  });
});

/** A session that shows what a function says, with the rest of what a session has. */
function sessionShowing(
  screen: () => string,
  transcript: () => TranscriptEntry[] = () => [],
): AgentSession {
  return {
    name: 'planted-1',
    id: 'id',
    press: async () => {},
    isLive: async () => true,
    screen: async () => screen(),
    screenWithCursor: async () => ({ text: screen(), cursor: { row: 0, column: 0 } }),
    type: async () => {},
    typeInOneWrite: async () => {},
    transcript,
    processId: async () => 1,
    ended: new Promise<never>(() => {}),
  };
}

/** A question the planted dialogs ask, with invented words and the roles of its options. */
const zeta: ScreenSignal = {
  kind: 'screen',
  name: 'zeta',
  what: 'the zeta question',
  words: ['Zeta omega?', 'Zeta sigma?'],
  options: {
    alpha: { lead: 'Alpha' },
    beta: { lead: 'Beta' },
    gamma: { lead: 'Gamma' },
    delta: { lead: 'Delta' },
  },
};

/** A place in a queue, a signal made of its arguments. */
const place: ScreenSignal = {
  kind: 'screen',
  name: 'queue-place',
  what: 'a place in the zeta queue',
  params: ['position', 'total'],
  words: ({ position, total }) => [`${position} of ${total}`],
};

/** Whose queue it is, the words of a composed line. */
const owner: ScreenSignal = {
  kind: 'screen',
  name: 'owner',
  what: 'the owner of the zeta queue',
  words: ['from the zeta agent'],
};

/** The owner's words, then the place: one line, one signal. */
const ownedPlace: ScreenSignal = {
  kind: 'screen',
  name: 'owned-place',
  what: 'a place in the queue of the zeta agent',
  params: ['position', 'total'],
  fixed: owner.words as readonly string[],
  words: ({ position, total }) => [
    `${(owner.words as readonly string[])[0]} ${position} of ${total}`,
  ],
};

/** What a started wait has come to, as far as the clock has been moved. */
interface Tracked<T> {
  state: 'pending' | 'resolved' | 'rejected';
  value?: T;
  error?: unknown;
}

/** Follows a promise from the moment it is made, so that a rejection is never unhandled. */
function tracked<T>(promise: Promise<T>): Tracked<T> {
  const result: Tracked<T> = { state: 'pending' };
  promise.then(
    (value) => {
      result.state = 'resolved';
      result.value = value;
    },
    (error: unknown) => {
      result.state = 'rejected';
      result.error = error;
    },
  );
  return result;
}

/** Moves the fake clock, a poll at a time, until the promise has come to an end. */
async function runOut<T>(promise: Promise<T>): Promise<Tracked<T>> {
  const result = tracked(promise);
  for (let steps = 0; steps < 10_000 && result.state === 'pending'; steps++) {
    await vi.advanceTimersByTimeAsync(POLL.condition);
  }
  if (result.state === 'pending') throw new Error('The wait never came to an end.');
  return result;
}

/** A planted dialog of options that behaves as the switches say, and what was done to it. */
function dialogSession(
  behavior: {
    rows: string[];
    selected?: number;
    above?: string[];
    dropFirstMove?: boolean;
    dropFirstEnter?: boolean;
    dropFirstDigit?: boolean;
    /** The row whose reaching makes the dialog draw itself again, 150 ms later, its selection on the first row. */
    redrawAfterReaching?: number;
    keepsNothing?: boolean;
  } = { rows: [] },
) {
  let redraw: Promise<void> | undefined;
  let moveDropped = false;
  let enterDropped = false;
  let digitDropped = false;
  let redrawn = false;
  const dialog = {
    selected: behavior.selected ?? 0,
    open: true,
    hint: undefined as string | undefined,
    presses: [] as string[],
    typed: [] as string[],
    typedAt: [] as number[],
    chosen: undefined as string | undefined,
  };
  const draw = () =>
    dialog.open
      ? [
          ...(behavior.above ?? []),
          'Zeta omega?',
          ...behavior.rows.map(
            (row, index) => `${index === dialog.selected ? '❯' : ' '} ${index + 1}. ${row}`,
          ),
          '',
          dialog.hint ?? '',
        ].join('\n')
      : 'the dialog is gone';
  const session = sessionShowing(draw);
  session.press = async (...keys) => {
    for (const key of keys) {
      dialog.presses.push(key);
      if (redraw !== undefined) await redraw;
      if (key === 'Enter') {
        if (behavior.dropFirstEnter === true && !enterDropped) {
          enterDropped = true;
          continue;
        }
        dialog.chosen = behavior.rows[dialog.selected];
        dialog.open = false;
        continue;
      }
      if (behavior.dropFirstMove === true && !moveDropped) {
        moveDropped = true;
        continue;
      }
      if (behavior.keepsNothing === true) continue;
      dialog.selected = Math.min(
        behavior.rows.length - 1,
        Math.max(0, dialog.selected + (key === 'Down' ? 1 : -1)),
      );
      if (behavior.redrawAfterReaching === dialog.selected && !redrawn) {
        redrawn = true;
        redraw = new Promise<void>((resolve) => {
          globalThis.setTimeout(() => {
            dialog.selected = 0;
            redraw = undefined;
            resolve();
          }, 150);
        });
      }
    }
  };
  session.type = async (character) => {
    dialog.typed.push(character);
    dialog.typedAt.push(Date.now());
    if (behavior.dropFirstDigit === true && !digitDropped) {
      digitDropped = true;
      return;
    }
    dialog.chosen = behavior.rows[Number(character) - 1];
    dialog.open = false;
  };
  return Object.assign(session, dialog, {
    /** The dialog's own state, which the session's methods change. */
    state: dialog,
  });
}

describe('the signals and the keys of a dialog, on a clock the test moves', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] });
    useAgentVersionFrom(() => '9.9.9');
  });

  afterEach(() => {
    vi.useRealTimers();
    useAgentVersionFrom(pinnedAgentVersion);
  });

  describe('the wait for a signal', () => {
    it('lasts the agent’s next step by default: pending just short of it, over at it, through the real wait', async () => {
      const outcome = tracked(
        untilShows(
          sessionShowing(() => 'nothing'),
          zeta,
        ),
      );

      await vi.advanceTimersByTimeAsync(PATIENCE.agentStep - 1);
      expect(outcome.state).toBe('pending');
      await vi.advanceTimersByTimeAsync(POLL.condition);

      expect(outcome.state).toBe('rejected');
    });

    it('resolves with the screen on which the signal showed', async () => {
      const screens = ['not yet', 'still not', 'Zeta omega? at last', 'later'];
      let read = 0;
      const session = sessionShowing(() => screens[Math.min(read++, screens.length - 1)] ?? '');

      const outcome = await runOut(untilShows(session, zeta));

      expect(outcome).toMatchObject({ state: 'resolved', value: 'Zeta omega? at last' });
    });

    it('fails, once the bound is out, with the failure that says the agent changed, naming the signal', async () => {
      const outcome = await runOut(
        untilShows(
          sessionShowing(() => 'nothing'),
          zeta,
        ),
      );

      expect(outcome.error).toBeInstanceOf(AgentSignalError);
      expect((outcome.error as AgentSignalError).signal).toBe('zeta');
    });

    it('says in its first element what the signal is for', async () => {
      const outcome = await runOut(
        untilShows(
          sessionShowing(() => 'nothing'),
          zeta,
        ),
      );

      const [first] = (outcome.error as Error).message.split('\n\n');
      expect(first).toContain('zeta');
      expect(first).toContain('the zeta question');
    });

    it('says in its second element every alternative waited for, the arguments put in, and the agent’s version', async () => {
      const plain = await runOut(
        untilShows(
          sessionShowing(() => 'nothing'),
          zeta,
        ),
      );
      const queued = await runOut(
        untilShows(
          sessionShowing(() => 'nothing'),
          place,
          { position: 2, total: 3 },
        ),
      );

      const [, second] = (plain.error as Error).message.split('\n\n');
      expect(second).toContain('Zeta omega?');
      expect(second).toContain('Zeta sigma?');
      expect(second).toContain('9.9.9');
      expect((queued.error as Error).message.split('\n\n')[1]).toContain('2 of 3');
    });

    it('tells in its third element the last 25 rows of the screen', async () => {
      const rows = Array.from(
        { length: 40 },
        (_, index) => `row ${String(index + 1).padStart(2, '0')}`,
      );

      const outcome = await runOut(
        untilShows(
          sessionShowing(() => rows.join('\n')),
          zeta,
        ),
      );

      const [, , third] = (outcome.error as Error).message.split('\n\n');
      expect(third).toContain('row 40');
      expect(third).toContain('row 16');
      expect(third).not.toContain('row 15');
    });

    it('says in its last element where to change the signal, and keeps the four in their order', async () => {
      const outcome = await runOut(
        untilShows(
          sessionShowing(() => 'a screen row'),
          zeta,
        ),
      );

      const message = (outcome.error as Error).message;
      const marks = ['the zeta question', '9.9.9', 'a screen row', 'contract/dialog-keys.ts'];
      expect(message).toContain('contract/dialog-keys.ts');
      expect(marks.map((mark) => message.indexOf(mark))).toEqual(
        marks.map((mark) => message.indexOf(mark)).toSorted((a, b) => a - b),
      );
    });

    it('asks for the agent’s version only when a failure is built, and once', async () => {
      const source = vi.fn(() => '9.9.9');
      useAgentVersionFrom(source);

      await runOut(
        untilShows(
          sessionShowing(() => 'Zeta omega?'),
          zeta,
        ),
      );
      expect(source).toHaveBeenCalledTimes(0);
      await runOut(
        untilShows(
          sessionShowing(() => 'nothing'),
          zeta,
        ),
      );
      await runOut(
        untilShows(
          sessionShowing(() => 'nothing'),
          zeta,
        ),
      );

      expect(source).toHaveBeenCalledTimes(1);
    });

    it('ends at once with the failure of the wait itself, not wrapped as the agent having changed', async () => {
      const hookFailed = <T>(check: () => T | Promise<T>) =>
        eventually(check, () => {
          throw new Error('hook failed');
        });

      const outcome = await runOut(
        untilShows(
          sessionShowing(() => 'nothing'),
          zeta,
          undefined,
          hookFailed,
        ),
      );

      expect(outcome.error).not.toBeInstanceOf(AgentSignalError);
      expect(outcome.error).toEqual(new Error('hook failed'));
    });
  });

  describe('the wait for a signal to go', () => {
    it('holds while the dialog shows and ends when it is gone', async () => {
      const dialog = dialogSession({ rows: ['Alpha'] });
      const outcome = tracked(untilGoneOf(dialog, zeta));

      await vi.advanceTimersByTimeAsync(PATIENCE.dialogAnswered / 2);
      expect(outcome.state).toBe('pending');
      dialog.state.open = false;
      await vi.advanceTimersByTimeAsync(POLL.condition);

      expect(outcome.state).toBe('resolved');
    });

    it('fails with a plain error, not the agent having changed, when it still shows past the bound', async () => {
      const outcome = await runOut(untilGoneOf(dialogSession({ rows: ['Alpha'] }), zeta));

      expect(outcome.error).toBeInstanceOf(Error);
      expect(outcome.error).not.toBeInstanceOf(AgentSignalError);
      expect((outcome.error as Error).message).toContain('zeta');
      expect((outcome.error as Error).message).toContain('still shows');
    });
  });

  describe('a signal shown on a screen', () => {
    it('is shown when any one of its alternatives is, and not when none is', () => {
      expect(shows('Zeta sigma? only the second', zeta)).toBe(true);
      expect(shows('Zeta omega? only the first', zeta)).toBe(true);
      expect(shows('neither of them', zeta)).toBe(false);
    });

    it.each(['ZETA OMEGA?', 'Zeta   omega?', 'Zeta\nomega?', 'zeta\n   omega?'])(
      'is read in matched form: %j',
      (screen) => {
        expect(shows(screen, zeta)).toBe(true);
      },
    );

    it.each(['Zeta', 'Zeta omega', 'omega?', ''])(
      'is not shown by the prefix or the part %j',
      (screen) => {
        expect(shows(screen, zeta)).toBe(false);
      },
    );

    it.each([
      ['waiting 2 of 3', 2, 3, true],
      ['waiting 2 of 3', 2, 2, false],
      ['waiting 2 of 3', 1, 3, false],
    ])(
      'shows a place only for its own arguments: %j for (%i, %i)',
      (screen, position, total, expected) => {
        expect(shows(screen, place, { position, total })).toBe(expected);
      },
    );

    it.each([
      ['arguments to a signal that takes none', zeta, { position: 1 }, /takes no arguments/u],
      ['no arguments to a signal that needs some', place, undefined, /needs its arguments/u],
      ['an argument missing', place, { position: 2 }, /missing: total/u],
      [
        'an argument it does not take',
        place,
        { position: 2, total: 3, extra: 1 },
        /unknown: extra/u,
      ],
    ])('refuses, naming the signal: %s', (_what, signal, args, message) => {
      expect(() => shows('a screen', signal, args)).toThrow(message);
      expect(() => shows('a screen', signal, args)).toThrow(signal.name);
    });

    it('is a composed line only when the owner and the place both show', () => {
      const own = { position: 2, total: 2 };

      expect(shows('from the zeta agent  2 of 2', ownedPlace, own)).toBe(true);
      expect(shows('from the zeta agent', ownedPlace, own)).toBe(false);
      expect(shows('from the eta agent 2 of 2', ownedPlace, own)).toBe(false);
    });
  });

  /** A permission screen the agent drew, as saved on a version of it. */
  function savedPermissionScreen(version: string): string {
    return readFileSync(
      new URL(`../fixtures/screens/v${version}-permission-dialog-0.txt`, import.meta.url),
      'utf8',
    );
  }

  describe('the option of a role', () => {
    it.each(['2.1.346', '2.1.351', '2.1.352', '2.1.353'])(
      'is read from the permission dialog the agent drew on %s',
      (version) => {
        const screen = savedPermissionScreen(version);

        expect([
          optionOf(screen, permission, 'yes'),
          optionOf(screen, permission, 'yes-remember'),
          optionOf(screen, permission, 'yes-and-switch-mode'),
          optionOf(screen, permission, 'no'),
        ]).toEqual(['1', '2', '3', '4']);
      },
    );

    /** The saved 2.1.346 dialog without its third option, `No` renumbered 3. */
    const threeOptions = savedPermissionScreen('2.1.346')
      .replace(/^.*3\. Yes, and switch.*\n/mu, '')
      .replace('4. No', '3. No');

    it('follows the live screen: a dialog of three options has its No at 3, its third Yes absent', () => {
      expect(optionOf(threeOptions, permission, 'no')).toBe('3');
      expect(optionOf(threeOptions, permission, 'yes-remember')).toBe('2');
      expect(() => optionOf(threeOptions, permission, 'yes-and-switch-mode')).toThrow(
        AgentSignalError,
      );
    });

    it('is not read from the conversation above the dialog', () => {
      const screen = `The agent said:\n  4. No, thanks\n❯ 3. a prompt row\n${threeOptions}`;

      expect(optionOf(screen, permission, 'no')).toBe('3');
    });

    it('is an error that lists the option rows it saw when the dialog has no such role', () => {
      const screen = 'Do you want to proceed?\n❯ 1. Yes\n  2. No';

      expect(() => optionOf(screen, permission, 'yes-and-switch-mode')).toThrow(AgentSignalError);
      expect(() => optionOf(screen, permission, 'yes-and-switch-mode')).toThrow(
        /1\. Yes \| 2\. No/u,
      );
    });
  });

  describe('moving the selection to a role', () => {
    const rows = ['Alpha first', 'Beta second', 'Gamma third', 'Delta fourth'];

    it('presses the key the live rows say, as many times as they say, from the first row', async () => {
      const dialog = dialogSession({ rows });

      const outcome = await runOut(selectRole(dialog, zeta, 'gamma'));

      expect(outcome.state).toBe('resolved');
      expect(dialog.state.presses).toEqual(['Down', 'Down']);
      expect(dialog.state.selected).toBe(2);
    });

    it('goes up from the last row, as a start-up dialog opens with its No selected', async () => {
      const dialog = dialogSession({ rows, selected: 3 });

      await runOut(selectRole(dialog, zeta, 'alpha'));

      expect(dialog.state.presses).toEqual(['Up', 'Up', 'Up']);
    });

    it('presses nothing when the role is selected and stays so', async () => {
      const dialog = dialogSession({ rows, selected: 1 });

      const outcome = await runOut(selectRole(dialog, zeta, 'beta'));

      expect(outcome.state).toBe('resolved');
      expect(dialog.state.presses).toEqual([]);
    });

    it('presses again a move the dialog dropped', async () => {
      const dialog = dialogSession({ rows, dropFirstMove: true });

      const outcome = await runOut(selectRole(dialog, zeta, 'beta'));

      expect(outcome.state).toBe('resolved');
      expect(dialog.state.presses).toEqual(['Down', 'Down']);
      expect(dialog.state.selected).toBe(1);
    });

    it('moves again when the dialog draws itself again with its selection on the first row, and stays', async () => {
      const dialog = dialogSession({ rows, redrawAfterReaching: 1 });

      const outcome = await runOut(selectRole(dialog, zeta, 'beta'));
      await vi.advanceTimersByTimeAsync(1_000);

      expect(outcome.state).toBe('resolved');
      expect(dialog.state.selected).toBe(1);
    });

    it('fails with a plain error, not the agent having changed, when the dialog never keeps the selection', async () => {
      const dialog = dialogSession({ rows, keepsNothing: true });

      const outcome = await runOut(selectRole(dialog, zeta, 'gamma'));

      expect(outcome.error).toBeInstanceOf(Error);
      expect(outcome.error).not.toBeInstanceOf(AgentSignalError);
      expect((outcome.error as Error).message).toMatch(/did not keep "gamma" selected/u);
    });

    it('fails with the agent having changed, before any key, when the dialog has no such role', async () => {
      const dialog = dialogSession({ rows: rows.slice(0, 3) });

      const outcome = await runOut(selectRole(dialog, zeta, 'delta'));

      expect(outcome.error).toBeInstanceOf(AgentSignalError);
      expect(dialog.state.presses).toEqual([]);
    });
  });

  describe('typing the digit of a role', () => {
    const rows = ['Alpha first', 'Beta second', 'Gamma third'];

    it('types the digit the screen shows for the role', async () => {
      const dialog = dialogSession({ rows: ['Beta second', 'Gamma third', 'Alpha first'] });

      await runOut(typeRole(dialog, zeta, 'gamma'));

      expect(dialog.state.typed).toEqual(['2']);
    });

    it('types a digit the dialog dropped again only after the key’s own wait, and not twice at once', async () => {
      const dialog = dialogSession({ rows, dropFirstDigit: true });
      const outcome = tracked(typeRole(dialog, zeta, 'gamma'));

      await vi.advanceTimersByTimeAsync(PATIENCE.dialogKey - POLL.condition * 2);
      expect(dialog.state.typed).toEqual(['3']);
      await vi.advanceTimersByTimeAsync(POLL.condition * 4);

      expect(dialog.state.typed).toEqual(['3', '3']);
      expect(dialog.state.typedAt[1]).toBeGreaterThanOrEqual(
        (dialog.state.typedAt[0] ?? 0) + PATIENCE.dialogKey,
      );
      expect(outcome.state).toBe('resolved');
    });

    it('types no more once the signal is gone', async () => {
      const dialog = dialogSession({ rows });

      await runOut(typeRole(dialog, zeta, 'gamma'));
      await vi.advanceTimersByTimeAsync(PATIENCE.dialogKey * 4);

      expect(dialog.state.typed).toEqual(['3']);
    });
  });

  describe('choosing a role', () => {
    const rows = ['Alpha first', 'Beta second', 'Gamma third'];

    it('selects it, then presses Enter', async () => {
      const dialog = dialogSession({ rows });

      await runOut(chooseRole(dialog, zeta, 'beta'));

      expect(dialog.state.presses).toEqual(['Down', 'Enter']);
      expect(dialog.state.chosen).toBe('Beta second');
    });

    it('presses again an Enter the dialog dropped, and chooses once', async () => {
      const dialog = dialogSession({ rows, dropFirstEnter: true });

      const outcome = await runOut(chooseRole(dialog, zeta, 'beta'));

      expect(outcome.state).toBe('resolved');
      expect(dialog.state.presses).toEqual(['Down', 'Enter', 'Enter']);
      expect(dialog.state.chosen).toBe('Beta second');
    });

    it('presses its Enter only once the selection stayed through the dialog’s redraw', async () => {
      const dialog = dialogSession({ rows, redrawAfterReaching: 1 });

      await runOut(chooseRole(dialog, zeta, 'beta'));

      expect(dialog.state.chosen).toBe('Beta second');
    });
  });

  describe('a key on a dialog that waits for the input box', () => {
    it.each(waitsForTheBox.words as readonly string[])(
      'is not pressed while the dialog says: %s',
      async (hint) => {
        const dialog = dialogSession({ rows: ['Alpha'] });
        dialog.state.hint = hint;
        const outcome = tracked(
          pressOnDialog(dialog, 'Enter', (screen) => !screen?.includes('Zeta')),
        );

        await vi.advanceTimersByTimeAsync(PATIENCE.dialogKey / 2);
        expect(dialog.state.presses).toEqual([]);
        dialog.state.hint = undefined;
        await vi.advanceTimersByTimeAsync(POLL.screen * 4);

        expect(dialog.state.presses).toEqual(['Enter']);
        expect(outcome.state).toBe('resolved');
      },
    );

    it('is pressed at once when the dialog says nothing of the kind', async () => {
      const dialog = dialogSession({ rows: ['Alpha'] });
      tracked(pressOnDialog(dialog, 'Enter', (screen) => !screen?.includes('Zeta')));

      await vi.advanceTimersByTimeAsync(1);

      expect(dialog.state.presses).toEqual(['Enter']);
    });
  });

  /** A transcript entry of a side, with one text. */
  function entry(type: string, content: unknown): TranscriptEntry {
    return { type, ...(type === 'system' ? { content } : { message: { content } }) };
  }

  /** The saved transcripts of the corpus by file name, as a session shows each. */
  function savedTranscript(name: string): AgentSession {
    const found = transcripts().find((candidate) => candidate.name === name);
    if (found === undefined) throw new Error(`No saved transcript named ${name}.`);
    return sessionShowing(
      () => '',
      () => found.entries,
    );
  }

  describe('a record read from the transcript of every version held', () => {
    it.each([
      ['v2.1.346-interrupts', 1, 1],
      ['v2.1.351-interrupts', 1, 1],
      ['v2.1.352-interrupts', 1, 1],
      ['v2.1.353-interrupts', 1, 1],
      ['interrupted-mid-stream', 1, 0],
      ['standing-e2', 0, 1],
    ])('sees the markers of %s: %i plain, %i of tool use', (name, plain, toolUse) => {
      const session = savedTranscript(name);

      expect(recordedIn(session, interruption)).toHaveLength(plain);
      expect(recordedIn(session, interruptionForToolUse)).toHaveLength(toolUse);
      expect(recordedIn(session, anyInterruption)).toHaveLength(plain + toolUse);
    });

    it.each(['launch-turn', 'shell-task'])(
      'sees no marker in %s, a transcript with none',
      (name) => {
        const session = savedTranscript(name);

        expect(recordedIn(session, interruption)).toEqual([]);
        expect(recordedIn(session, interruptionForToolUse)).toEqual([]);
        expect(recordedIn(session, anyInterruption)).toEqual([]);
      },
    );

    it.each([
      ['v2.1.346-local-commands', 4],
      ['v2.1.351-local-commands', 4],
      ['v2.1.352-local-commands', 4],
      ['v2.1.353-local-commands', 4],
      ['compact-completes', 2],
      ['launch-clear', 2],
      ['launch-nosuchcommand', 1],
      ['launch-turn', 0],
    ])('sees the local command records of %s: %i', (name, count) => {
      expect(recordedIn(savedTranscript(name), localCommandTags)).toHaveLength(count);
    });
  });

  describe('the kinds of a local command’s record, read from the transcripts held', () => {
    it.each([
      ['v2.1.346-local-commands', 1, 2, 2, 0],
      ['v2.1.353-local-commands', 1, 2, 2, 0],
      ['compact-completes', 1, 1, 1, 0],
      ['compact-fails', 1, 1, 0, 1],
      ['compact-interrupted', 1, 0, 0, 0],
      ['launch-turn', 0, 0, 0, 0],
    ])(
      '%s: %i caveat, %i name, %i output, %i error',
      (name, caveat, commandName, output, error) => {
        const session = savedTranscript(name);

        expect(recordedIn(session, localCommandCaveat)).toHaveLength(caveat);
        expect(recordedIn(session, localCommandName)).toHaveLength(commandName);
        expect(recordedIn(session, localCommandOutput)).toHaveLength(output);
        expect(recordedIn(session, localCommandError)).toHaveLength(error);
      },
    );
  });

  describe('a record text', () => {
    const exact: RecordSignal = {
      kind: 'record',
      name: 'whole',
      what: 'a whole text',
      words: ['[Zeta stopped]'],
      match: 'exact',
    };
    const stem: RecordSignal = { ...exact, name: 'start', match: 'stem', words: ['[Zeta'] };

    it.each([
      ['[Zeta stopped]', exact, true],
      ['[Zeta stopped] and more', exact, false],
      ['[Zeta', exact, false],
      ['[Zeta stopped]', stem, true],
      ['[Zeta stopped] and more', stem, true],
      ['say [Zeta stopped]', stem, false],
    ])('%j is a record of the %s signal: %s', (text, signal, expected) => {
      expect(isRecordOf(text, signal)).toBe(expected);
    });

    it('is read from the user’s side only', () => {
      const session = sessionShowing(
        () => '',
        () => [
          entry('user', '[Zeta stopped]'),
          entry('assistant', [{ type: 'text', text: '[Zeta stopped]' }]),
          entry('user', [
            { type: 'tool_result', content: [{ type: 'text', text: '[Zeta stopped]' }] },
          ]),
          entry('system', '[Zeta stopped]'),
        ],
      );

      expect(recordedIn(session, exact)).toEqual(['[Zeta stopped]']);
    });

    it('is waited for until there is one, and handed over in order', async () => {
      let polls = 0;
      const session = sessionShowing(
        () => '',
        () =>
          polls++ < 2
            ? []
            : [entry('user', 'first'), entry('user', '[Zeta one]'), entry('user', '[Zeta two]')],
      );

      const outcome = await runOut(untilRecorded(session, stem));

      expect(outcome).toMatchObject({ state: 'resolved', value: ['[Zeta one]', '[Zeta two]'] });
    });

    it('fails, when none comes, saying the signal, its words and mode, the version, and the last 10 texts', async () => {
      const texts = Array.from(
        { length: 15 },
        (_, index) => `text ${String(index + 1).padStart(2, '0')}`,
      );
      const session = sessionShowing(
        () => '',
        () => texts.map((text) => entry('user', text)),
      );

      const outcome = await runOut(untilRecorded(session, exact));

      expect(outcome.error).toBeInstanceOf(AgentSignalError);
      const message = (outcome.error as AgentSignalError).message;
      expect(message).toContain('whole');
      expect(message).toContain('[Zeta stopped]');
      expect(message).toContain('exact');
      expect(message).toContain('9.9.9');
      expect(message).toContain('text 15');
      expect(message).toContain('text 06');
      expect(message).not.toContain('text 05');
    });
  });
});
