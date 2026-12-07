import { describe, expect, it } from 'vitest';
import type { AgentStanding, OpenCall, RecordStanding } from '../../src/server/driver.ts';
import {
  type LaunchFacts,
  rebuiltCourse,
  type ScreenSeen,
  screenNeeded,
} from '../../src/server/sessions/adoption.ts';
import { courseAfter, type SessionCourse } from '../../src/server/sessions/session-states.ts';
import type { BackgroundTask } from '../../src/shared/session.ts';

/**
 * The state a live session found as the cockpit starts is rebuilt into,
 * row by row, and the next event after each: the rebuilt course must move
 * as the course of a session that lived through it moves.
 */

const KEY = 'explain-readme';
/** The launch. */
const T0 = '2026-12-07T10:00:00.000Z';
/** An entry of the agent's after it. */
const T1 = '2026-12-07T10:00:05.000Z';
const T2 = '2026-12-07T10:00:09.000Z';
const T3 = '2026-12-07T10:00:12.000Z';
/** The time of the next event. */
const LATER = '2026-12-07T10:05:00.000Z';

const TASK: BackgroundTask = { id: 'a1', type: 'general-purpose' };
const COMMAND_LINE: LaunchFacts = { prompt: 'command-line', launchedAt: T0 };
const NO_PROMPT: LaunchFacts = { prompt: 'none', launchedAt: T0 };
const TYPED: LaunchFacts = { prompt: 'typed', launchedAt: T0 };
const NOT_READ: ScreenSeen = { seen: 'not-read' };
const UNREADABLE: ScreenSeen = { seen: 'unreadable' };

function read(
  shows: 'input-box' | 'nothing' | 'unknown' | 'panel' | 'dialog',
  ready = false,
): ScreenSeen {
  return { seen: 'read', shows, ready };
}

function standing(given: AgentStanding, tasks: readonly BackgroundTask[] = []): RecordStanding {
  return { offset: 120, tasks, standing: given };
}

function call(ref: string, at: string, channel?: string): OpenCall {
  return {
    ref,
    tool: 'Bash',
    input: { command: 'ls' },
    at,
    ...(channel === undefined ? {} : { channel }),
  };
}

const inTurn = (calls: readonly OpenCall[] = [], withdrawable?: string): AgentStanding => ({
  kind: 'in-turn',
  at: T1,
  calls,
  ...(withdrawable === undefined ? {} : { withdrawable }),
});

function next(course: SessionCourse, event: Parameters<typeof courseAfter>[1], prompt = false) {
  return courseAfter(course, event, prompt, LATER).session;
}

describe('a session whose last turn is over (its record resting)', () => {
  it('is idle from that end, with its last message, heard, and watched by nothing', () => {
    const rebuilt = rebuiltCourse(
      KEY,
      standing({ kind: 'resting', at: T1, lastMessage: 'Done.' }),
      NOT_READ,
      COMMAND_LINE,
    );

    expect(rebuilt).toEqual({
      course: { session: { key: KEY, state: 'idle', since: T1, lastMessage: 'Done.' } },
      heard: true,
      watch: 'none',
    });
    expect(next(rebuilt.course, { type: 'prompt-taken', prompt: 'Go on.' })).toEqual({
      key: KEY,
      state: 'busy',
      since: LATER,
    });
  });

  it('is idle with the error of a turn that failed, and with neither after an interruption', () => {
    const error = { kind: 'server', message: 'Overloaded.' } as const;

    expect(
      rebuiltCourse(KEY, standing({ kind: 'resting', at: T1, error }), NOT_READ, COMMAND_LINE)
        .course.session,
    ).toEqual({
      key: KEY,
      state: 'idle',
      since: T1,
      error,
    });
    expect(
      rebuiltCourse(KEY, standing({ kind: 'resting', at: T1 }), NOT_READ, COMMAND_LINE).course
        .session,
    ).toEqual({
      key: KEY,
      state: 'idle',
      since: T1,
    });
  });

  it('lists the background tasks still running, which the next finish takes off', () => {
    const rebuilt = rebuiltCourse(
      KEY,
      standing({ kind: 'resting', at: T1 }, [TASK]),
      NOT_READ,
      NO_PROMPT,
    );

    expect(rebuilt.course.session).toEqual({
      key: KEY,
      state: 'idle',
      since: T1,
      backgroundTasks: [TASK],
    });
    expect(next(rebuilt.course, { type: 'task-finished', id: TASK.id })).toEqual({
      key: KEY,
      state: 'idle',
      since: T1,
    });
  });

  it("stays idle through a compaction's end it never saw begin, its time kept", () => {
    const rebuilt = rebuiltCourse(KEY, standing({ kind: 'resting', at: T1 }), NOT_READ, NO_PROMPT);

    expect(rebuilt.course.session.state).toBe('idle');
    expect(next(rebuilt.course, { type: 'compaction-ended' })).toEqual({
      key: KEY,
      state: 'idle',
      since: T1,
    });
  });
});

describe('a session in a turn with no call open', () => {
  it("is busy from its prompt's time, with the turn's facts: its prompt withdrawable, its tasks set aside", () => {
    const rebuilt = rebuiltCourse(
      KEY,
      standing(inTurn([], 'Explain a.'), [TASK]),
      NOT_READ,
      COMMAND_LINE,
    );

    expect(rebuilt).toEqual({
      course: {
        session: { key: KEY, state: 'busy', since: T1 },
        promptTakenAt: T1,
        withdrawablePrompt: 'Explain a.',
        tasksDuringTurn: [TASK],
      },
      heard: true,
      watch: 'none',
    });
    expect(next(rebuilt.course, { type: 'turn-ended', lastMessage: 'Done.' })).toEqual({
      key: KEY,
      state: 'idle',
      since: LATER,
      lastMessage: 'Done.',
    });
    expect(next(rebuilt.course, { type: 'interrupted' })).toEqual({
      key: KEY,
      state: 'idle',
      since: LATER,
      backgroundTasks: [TASK],
    });
  });

  it('is so whatever a screen read by mistake shows: the row reads none', () => {
    expect(
      rebuiltCourse(KEY, standing(inTurn([], 'Explain a.')), read('unknown'), COMMAND_LINE).course
        .session,
    ).toEqual({
      key: KEY,
      state: 'busy',
      since: T1,
    });
  });
});

describe('a session in a turn with a call open', () => {
  it.each([read('input-box'), read('nothing')])(
    'is busy when its screen shows no dialog (%o): a tool runs',
    (screen) => {
      const rebuilt = rebuiltCourse(
        KEY,
        standing(inTurn([call('toolu_1', T2)])),
        screen,
        COMMAND_LINE,
      );

      expect(rebuilt).toEqual({
        course: { session: { key: KEY, state: 'busy', since: T1 }, promptTakenAt: T1 },
        heard: true,
        watch: 'none',
      });
      expect(next(rebuilt.course, { type: 'working' })).toBe(rebuilt.course.session);
    },
  );

  it('is busy when its screen cannot be read: never waiting on a guess', () => {
    expect(
      rebuiltCourse(KEY, standing(inTurn([call('toolu_1', T2)])), UNREADABLE, COMMAND_LINE).course
        .session,
    ).toEqual({
      key: KEY,
      state: 'busy',
      since: T1,
    });
  });

  it.each([read('dialog'), read('panel'), read('unknown')])(
    'waits in the terminal when its screen shows no input box (%o): a dialog the hooks no longer hold',
    (screen) => {
      const rebuilt = rebuiltCourse(
        KEY,
        standing(inTurn([call('toolu_1', T2)])),
        screen,
        COMMAND_LINE,
      );

      expect(rebuilt).toEqual({
        course: {
          session: { key: KEY, state: 'waiting', since: T2, pending: [{ kind: 'terminal' }] },
          promptTakenAt: T1,
        },
        heard: true,
        watch: 'none',
      });
      expect(next(rebuilt.course, { type: 'working' })).toEqual({
        key: KEY,
        state: 'busy',
        since: LATER,
      });
      expect(next(rebuilt.course, { type: 'interrupted' })).toEqual({
        key: KEY,
        state: 'idle',
        since: LATER,
      });
      expect(next(rebuilt.course, { type: 'turn-ended', lastMessage: 'Done.' })).toEqual({
        key: KEY,
        state: 'idle',
        since: LATER,
        lastMessage: 'Done.',
      });
    },
  );

  it('waits since its oldest open call', () => {
    const calls = [call('toolu_1', T2), call('toolu_2', T3)];

    expect(
      rebuiltCourse(KEY, standing(inTurn(calls)), read('unknown'), COMMAND_LINE).course.session,
    ).toMatchObject({
      state: 'waiting',
      since: T2,
    });
  });

  it("is busy when the call open is the app channel's, its screen unread", () => {
    const channelCall = standing(inTurn([call('toolu_1', T2, 'notice')]));

    expect(screenNeeded(channelCall.standing, COMMAND_LINE)).toBe('none');
    expect(rebuiltCourse(KEY, channelCall, NOT_READ, COMMAND_LINE).course.session).toEqual({
      key: KEY,
      state: 'busy',
      since: T1,
    });
  });
});

describe('a session whose agent recorded nothing since a launch with a prompt on its command line', () => {
  it('waits in the terminal at a start-up dialog, named, from the launch, unheard, its start watched', () => {
    const rebuilt = rebuiltCourse(KEY, standing({ kind: 'nothing' }), read('dialog'), COMMAND_LINE);
    expect(rebuilt).toEqual({
      course: {
        session: { key: KEY, state: 'waiting', since: T0, pending: [{ kind: 'terminal' }] },
      },
      heard: false,
      watch: 'start-up',
    });

    const named: ScreenSeen = {
      seen: 'read',
      shows: 'dialog',
      dialog: 'trust-folder',
      ready: false,
    };
    expect(
      rebuiltCourse(KEY, standing({ kind: 'nothing' }), named, COMMAND_LINE).course.session,
    ).toEqual({
      key: KEY,
      state: 'waiting',
      since: T0,
      pending: [{ kind: 'terminal', dialog: 'trust-folder' }],
    });
  });

  it('waits in the terminal on a panel its launch prompt opened, the panel watched to its close', () => {
    expect(rebuiltCourse(KEY, standing({ kind: 'nothing' }), read('panel'), COMMAND_LINE)).toEqual({
      course: {
        session: { key: KEY, state: 'waiting', since: T0, pending: [{ kind: 'terminal' }] },
      },
      heard: false,
      watch: 'panel',
    });
  });

  it.each([read('input-box', true), read('nothing'), read('unknown'), UNREADABLE, NOT_READ])(
    'is starting from the launch, its prompt not taken yet, when the screen shows %o',
    (screen) => {
      const rebuilt = rebuiltCourse(KEY, standing({ kind: 'nothing' }), screen, COMMAND_LINE);

      expect(rebuilt).toEqual({
        course: { session: { key: KEY, state: 'starting', since: T0 } },
        heard: false,
        watch: 'start-up',
      });
      expect(next(rebuilt.course, { type: 'prompt-taken', prompt: 'Hi' }, true)).toEqual({
        key: KEY,
        state: 'busy',
        since: LATER,
      });
    },
  );
});

describe('a session whose agent recorded nothing since a launch with no prompt on its command line', () => {
  it.each([NO_PROMPT, TYPED])(
    'is idle from the launch when its input box was read free twice alike (%o)',
    (launch) => {
      const rebuilt = rebuiltCourse(
        KEY,
        standing({ kind: 'nothing' }),
        read('input-box', true),
        launch,
      );

      expect(rebuilt).toEqual({
        course: { session: { key: KEY, state: 'idle', since: T0 } },
        heard: true,
        watch: 'none',
      });
      expect(next(rebuilt.course, { type: 'prompt-taken', prompt: 'Hi' })).toEqual({
        key: KEY,
        state: 'busy',
        since: LATER,
      });
    },
  );

  it.each([read('input-box', false), read('nothing'), read('unknown'), UNREADABLE])(
    'is starting, its idle box watched for, when the box was not read free twice alike (%o)',
    (screen) => {
      expect(rebuiltCourse(KEY, standing({ kind: 'nothing' }), screen, NO_PROMPT)).toEqual({
        course: { session: { key: KEY, state: 'starting', since: T0 } },
        heard: false,
        watch: 'start-up-idle-box',
      });
    },
  );

  it('waits in the terminal at a start-up dialog, or on a panel, its start watched', () => {
    const named: ScreenSeen = {
      seen: 'read',
      shows: 'dialog',
      dialog: 'trust-folder',
      ready: false,
    };
    expect(rebuiltCourse(KEY, standing({ kind: 'nothing' }), named, NO_PROMPT)).toEqual({
      course: {
        session: {
          key: KEY,
          state: 'waiting',
          since: T0,
          pending: [{ kind: 'terminal', dialog: 'trust-folder' }],
        },
      },
      heard: false,
      watch: 'start-up',
    });
    expect(rebuiltCourse(KEY, standing({ kind: 'nothing' }), read('panel'), NO_PROMPT)).toEqual({
      course: {
        session: { key: KEY, state: 'waiting', since: T0, pending: [{ kind: 'terminal' }] },
      },
      heard: false,
      watch: 'start-up',
    });
  });
});

describe('a session whose record cannot be read', () => {
  it.each([
    [
      COMMAND_LINE,
      { seen: 'read', shows: 'dialog', dialog: 'trust-folder', ready: false } as ScreenSeen,
      {
        session: {
          key: KEY,
          state: 'waiting',
          since: T0,
          pending: [{ kind: 'terminal', dialog: 'trust-folder' }],
        },
      },
      false,
      'start-up',
    ],
    [
      COMMAND_LINE,
      read('nothing'),
      { session: { key: KEY, state: 'starting', since: T0 } },
      false,
      'start-up',
    ],
    [
      NO_PROMPT,
      read('input-box', true),
      { session: { key: KEY, state: 'idle', since: T0 } },
      true,
      'none',
    ],
    [
      NO_PROMPT,
      read('nothing'),
      { session: { key: KEY, state: 'starting', since: T0 } },
      false,
      'start-up-idle-box',
    ],
  ] as const)(
    'is rebuilt by its screen alone, as one that recorded nothing (%o, %o)',
    (launch, screen, course, heard, watch) => {
      expect(rebuiltCourse(KEY, undefined, screen, launch)).toEqual({ course, heard, watch });
    },
  );
});

describe('a screen read where the row reads none', () => {
  it('changes nothing', () => {
    expect(
      rebuiltCourse(
        KEY,
        standing({ kind: 'resting', at: T1, lastMessage: 'Done.' }),
        read('dialog'),
        COMMAND_LINE,
      ),
    ).toEqual(
      rebuiltCourse(
        KEY,
        standing({ kind: 'resting', at: T1, lastMessage: 'Done.' }),
        NOT_READ,
        COMMAND_LINE,
      ),
    );
  });
});

describe('the screen a rebuild reads', () => {
  it.each([
    ['a resting record', { kind: 'resting', at: T1 }, COMMAND_LINE, 'none'],
    ['a turn with no call open', inTurn(), COMMAND_LINE, 'none'],
    [
      "a turn with the channel's call open",
      inTurn([call('toolu_1', T2, 'notice')]),
      COMMAND_LINE,
      'none',
    ],
    ['a turn with another call open', inTurn([call('toolu_1', T2)]), NO_PROMPT, 'shows'],
    ['nothing, after a prompt on the command line', { kind: 'nothing' }, COMMAND_LINE, 'shows'],
    ['no record read, after a prompt on the command line', undefined, COMMAND_LINE, 'shows'],
    ['nothing, after no prompt', { kind: 'nothing' }, NO_PROMPT, 'shows-and-ready'],
    ['nothing, after a prompt to type', { kind: 'nothing' }, TYPED, 'shows-and-ready'],
    ['no record read, after no prompt', undefined, NO_PROMPT, 'shows-and-ready'],
  ] as const)('for %s: %s', (_, given, launch, expected) => {
    expect(screenNeeded(given as AgentStanding | undefined, launch)).toBe(expected);
  });
});
