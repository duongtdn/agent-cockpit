import { describe, expect, it } from 'vitest';
import type { AgentStanding, OpenCall, RecordStanding } from '../../src/server/driver.ts';
import {
  type LaunchFacts,
  rebuiltCourse as rebuiltCourseAt,
  recordLags,
  type ScreenSeen,
  screenNeeded,
} from '../../src/server/sessions/adoption.ts';
import { courseAfter, type SessionCourse } from '../../src/server/sessions/session-states.ts';
import { loopToolOf } from '../../src/shared/channel-shape.ts';
import type { BackgroundTask } from '../../src/shared/session.ts';
import { QUEST } from '../support/channel-client.ts';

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

/** The start of the process that takes the session back. */
const STARTED_AT = '2026-12-07T10:01:00.000Z';

const TASK: BackgroundTask = { id: 'a1', type: 'general-purpose' };
const COMMAND_LINE: LaunchFacts = { prompt: 'command-line', launchedAt: T0 };
const NO_PROMPT: LaunchFacts = { prompt: 'none', launchedAt: T0 };
const TYPED: LaunchFacts = { prompt: 'typed', launchedAt: T0 };
const UNREADABLE: ScreenSeen = { seen: 'unreadable' };

function rebuiltCourse(
  key: string,
  read: RecordStanding | undefined,
  screen: ScreenSeen,
  launch: LaunchFacts,
  startedAt = STARTED_AT,
  isLoopTool: (tool: string) => boolean = () => false,
) {
  return rebuiltCourseAt(key, read, screen, launch, { startedAt, isLoopTool });
}

/** Whether a channel's call is of a tool of the assignment loop, as a core given {@link QUEST} tells it. */
const isLoopToolOfQuest = (tool: string): boolean => loopToolOf(QUEST, tool) !== undefined;

/** A session found with calls open, rebuilt by a core whose channel declares assignments. */
function rebuiltInTheLoop(calls: readonly OpenCall[], screen: ScreenSeen, withdrawable?: string) {
  return rebuiltCourse(
    KEY,
    standing(inTurn(calls, withdrawable)),
    screen,
    COMMAND_LINE,
    STARTED_AT,
    isLoopToolOfQuest,
  );
}

/** An open call of a tool of the channel's server, recorded as the agent names it. */
function channelCallOf(ref: string, at: string, tool: string): OpenCall {
  return call(ref, at, tool, `mcp__house__${tool}`);
}

function read(
  shows: 'input-box' | 'nothing' | 'unknown' | 'panel' | 'dialog',
  ready = false,
): ScreenSeen {
  return { seen: 'read', shows, ready };
}

function standing(given: AgentStanding, tasks: readonly BackgroundTask[] = []): RecordStanding {
  return { offset: 120, tasks, standing: given };
}

function call(ref: string, at: string, channel?: string, tool = 'Bash'): OpenCall {
  return {
    ref,
    tool,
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
      read('input-box'),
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
      rebuiltCourse(
        KEY,
        standing({ kind: 'resting', at: T1, error }),
        read('input-box'),
        COMMAND_LINE,
      ).course.session,
    ).toEqual({
      key: KEY,
      state: 'idle',
      since: T1,
      error,
    });
    expect(
      rebuiltCourse(KEY, standing({ kind: 'resting', at: T1 }), read('input-box'), COMMAND_LINE)
        .course.session,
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
      read('input-box'),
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
    const rebuilt = rebuiltCourse(
      KEY,
      standing({ kind: 'resting', at: T1 }),
      read('input-box'),
      NO_PROMPT,
    );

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
      read('input-box'),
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

  it.each([read('input-box'), read('nothing'), UNREADABLE])(
    'is so whatever else its screen shows (%o): no dialog the record leaves unexplained',
    (screen) => {
      expect(
        rebuiltCourse(KEY, standing(inTurn([], 'Explain a.')), screen, COMMAND_LINE).course.session,
      ).toEqual({
        key: KEY,
        state: 'busy',
        since: T1,
      });
    },
  );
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

  it.each(
    ['Bash', 'AskUserQuestion', 'ExitPlanMode', 'mcp__elicit__choose_roof'].flatMap((tool) =>
      [read('dialog'), read('panel'), read('unknown')].map((screen) => [tool, screen] as const),
    ),
  )(
    'waits in the terminal on the %s call open when its screen shows no input box (%o), the call handed on to be taken back',
    (tool, screen) => {
      const open = call('toolu_1', T2, undefined, tool);
      const rebuilt = rebuiltCourse(KEY, standing(inTurn([open])), screen, COMMAND_LINE);

      expect(rebuilt).toEqual({
        course: {
          session: { key: KEY, state: 'waiting', since: T2, pending: [{ kind: 'terminal' }] },
          promptTakenAt: T1,
        },
        heard: true,
        watch: 'none',
        reopen: open,
      });
      expect(rebuilt.lostRequests).toBeUndefined();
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

  it('waits since its oldest open call, with no call handed on when several are open: the dialog is not told whose', () => {
    const calls = [call('toolu_2', T3), call('toolu_1', T2)];
    const rebuilt = rebuiltCourse(KEY, standing(inTurn(calls)), read('unknown'), COMMAND_LINE);

    expect(rebuilt.course.session).toEqual({
      key: KEY,
      state: 'waiting',
      since: T2,
      pending: [{ kind: 'terminal' }],
    });
    expect(rebuilt.reopen).toBeUndefined();
    expect(rebuilt.lostRequests).toBeUndefined();
  });
});

describe("a session in a turn with the app channel's call open", () => {
  const channelCall = call('toolu_1', T2, 'awaitReview');

  it.each([read('nothing'), read('input-box')])(
    'waits on the request, lost with the stopped server, since the call, whatever its screen shows over a box (%o)',
    (screen) => {
      const rebuilt = rebuiltCourse(KEY, standing(inTurn([channelCall])), screen, COMMAND_LINE);

      expect(rebuilt.lostRequests).toEqual([{ ref: 'toolu_1', at: T2, message: 'awaitReview' }]);
      expect(rebuilt.reopen).toBeUndefined();
      expect(rebuilt.course.session).toMatchObject({ key: KEY, state: 'waiting', since: T2 });
      expect(rebuilt.course.promptTakenAt).toBe(T1);
      expect(rebuilt.heard).toBe(true);
      expect(rebuilt.watch).toBe('none');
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

  it.each([
    [call('toolu_2', T3), channelCall],
    [call('toolu_2', T2), call('toolu_1', T3, 'awaitReview')],
  ])(
    'hands on both its own call and the request, beside a dialog, waiting since the older call (%o, %o)',
    (own, channel) => {
      const rebuilt = rebuiltCourse(
        KEY,
        standing(inTurn([own, channel])),
        read('unknown'),
        COMMAND_LINE,
      );

      expect(rebuilt.reopen).toEqual(own);
      expect(rebuilt.lostRequests).toEqual([
        { ref: channel.ref, at: channel.at, message: 'awaitReview' },
      ]);
      expect(rebuilt.course.session).toMatchObject({ state: 'waiting', since: T2 });
    },
  );

  it('hands on every channel call open, oldest first, each its own request, waiting since the oldest', () => {
    const rebuilt = rebuiltCourse(
      KEY,
      standing(inTurn([call('toolu_4', T3, 'awaitAnswer'), channelCall])),
      read('nothing'),
      COMMAND_LINE,
    );

    expect(rebuilt.lostRequests).toEqual([
      { ref: 'toolu_1', at: T2, message: 'awaitReview' },
      { ref: 'toolu_4', at: T3, message: 'awaitAnswer' },
    ]);
    expect(rebuilt.reopen).toBeUndefined();
    expect(rebuilt.course.session).toMatchObject({ state: 'waiting', since: T2, pending: [] });
  });

  it('hands on the request but no call when several of its own are open beside a dialog', () => {
    const rebuilt = rebuiltCourse(
      KEY,
      standing(inTurn([channelCall, call('toolu_2', T2), call('toolu_3', T3)])),
      read('unknown'),
      COMMAND_LINE,
    );

    expect(rebuilt.reopen).toBeUndefined();
    expect(rebuilt.lostRequests).toEqual([{ ref: 'toolu_1', at: T2, message: 'awaitReview' }]);
    expect(rebuilt.course.session).toMatchObject({
      state: 'waiting',
      pending: [{ kind: 'terminal' }],
    });
  });

  it('waits on the request alone when its screen shows the input box: its own calls run, no dialog', () => {
    const rebuilt = rebuiltCourse(
      KEY,
      standing(inTurn([channelCall, call('toolu_2', T3)])),
      read('input-box'),
      COMMAND_LINE,
    );

    expect(rebuilt.reopen).toBeUndefined();
    expect(rebuilt.lostRequests).toEqual([{ ref: 'toolu_1', at: T2, message: 'awaitReview' }]);
    expect(rebuilt.course.session).toMatchObject({ state: 'waiting', since: T2 });
  });

  it('lists the request, and a wait in the terminal, beside a dialog the record does not explain', () => {
    const rebuilt = rebuiltCourse(
      KEY,
      standing(inTurn([channelCall])),
      read('dialog'),
      COMMAND_LINE,
    );

    expect(rebuilt.lostRequests).toEqual([{ ref: 'toolu_1', at: T2, message: 'awaitReview' }]);
    expect(rebuilt.reopen).toBeUndefined();
    expect(rebuilt.course.session).toMatchObject({
      state: 'waiting',
      pending: [{ kind: 'terminal' }],
    });
  });

  it('is busy, nothing lost, when the agent recorded the call after the start: it is on its way', () => {
    const rebuilt = rebuiltCourse(
      KEY,
      standing(inTurn([channelCall])),
      read('nothing'),
      COMMAND_LINE,
      T1,
    );

    expect(rebuilt.lostRequests).toBeUndefined();
    expect(rebuilt.course.session).toEqual({ key: KEY, state: 'busy', since: T1 });
  });

  it('hands on only the calls recorded by the start, one of its very time among them', () => {
    const rebuilt = rebuiltCourse(
      KEY,
      standing(inTurn([channelCall, call('toolu_4', T3, 'awaitAnswer')])),
      read('nothing'),
      COMMAND_LINE,
      T2,
    );

    expect(rebuilt.lostRequests).toEqual([{ ref: 'toolu_1', at: T2, message: 'awaitReview' }]);
  });

  it('is idle, nothing lost, once the turn whose channel call ended is over', () => {
    const rebuilt = rebuiltCourse(
      KEY,
      standing({ kind: 'resting', at: T2, lastMessage: 'Done.' }),
      read('input-box'),
      COMMAND_LINE,
    );

    expect(rebuilt.course.session).toEqual({
      key: KEY,
      state: 'idle',
      since: T2,
      lastMessage: 'Done.',
    });
    expect(rebuilt.lostRequests).toBeUndefined();
    expect(rebuilt.reopen).toBeUndefined();
  });
});

describe("a session in a turn with a call of the assignment loop's open", () => {
  const waitingCall = channelCallOf('toolu_w', T2, 'next_assignment');

  it.each([read('input-box'), read('nothing')])(
    'is busy since its prompt when the call that waits for work is all that is open (%o): no request lost, nothing pending, its prompt not withdrawable',
    (screen) => {
      const rebuilt = rebuiltInTheLoop([waitingCall], screen, 'Work for this app.');

      expect(rebuilt).toEqual({
        course: { session: { key: KEY, state: 'busy', since: T1 }, promptTakenAt: T1 },
        heard: true,
        watch: 'none',
      });
      expect(rebuilt.lostRequests).toBeUndefined();
      expect(rebuilt.course.session).not.toHaveProperty('pending');
    },
  );

  it.each(['next_assignment', 'return_check', 'fail_assignment'])(
    'takes an open call of %s for neither a request lost nor a call of its own',
    (tool) => {
      const loopCall = channelCallOf('toolu_w', T2, tool);

      expect(rebuiltInTheLoop([loopCall], read('nothing')).lostRequests).toBeUndefined();

      // Behind a dialog a call of the session's own would be handed on, to be taken back.
      const atADialog = rebuiltInTheLoop([loopCall], read('unknown'));
      expect(atADialog.reopen).toBeUndefined();
      expect(atADialog.lostRequests).toBeUndefined();
      expect(atADialog.course.session).toEqual({
        key: KEY,
        state: 'waiting',
        since: T1,
        pending: [{ kind: 'terminal' }],
      });
    },
  );

  it("waits on a request alone when its call is open beside the loop's: that request lost, the loop's call not", () => {
    const rebuilt = rebuiltInTheLoop(
      [waitingCall, channelCallOf('toolu_r', T3, 'ask')],
      read('nothing'),
    );

    expect(rebuilt.lostRequests).toEqual([{ ref: 'toolu_r', at: T3, message: 'ask' }]);
    expect(rebuilt.reopen).toBeUndefined();
    expect(rebuilt.course.session).toEqual({
      key: KEY,
      state: 'waiting',
      since: T3,
      pending: [],
    });
  });

  it("hands on the one call of its own behind a dialog, the loop's call beside it not counted among its own", () => {
    const own = call('toolu_1', T3);
    const rebuilt = rebuiltInTheLoop([waitingCall, own], read('dialog'));

    expect(rebuilt.reopen).toEqual(own);
    expect(rebuilt.lostRequests).toBeUndefined();
    expect(rebuilt.course.session).toEqual({
      key: KEY,
      state: 'waiting',
      since: T3,
      pending: [{ kind: 'terminal' }],
    });
  });
});

describe('a dialog the record does not explain, once the record was read again for its bound', () => {
  it.each([read('dialog'), read('panel'), read('unknown')])(
    'waits in the terminal from the prompt of a turn open with no call (%o), moved on by the next hook',
    (screen) => {
      const rebuilt = rebuiltCourse(KEY, standing(inTurn()), screen, COMMAND_LINE);

      expect(rebuilt).toEqual({
        course: {
          session: { key: KEY, state: 'waiting', since: T1, pending: [{ kind: 'terminal' }] },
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
      expect(next(rebuilt.course, { type: 'turn-ended', lastMessage: 'Done.' })).toEqual({
        key: KEY,
        state: 'idle',
        since: LATER,
        lastMessage: 'Done.',
      });
    },
  );

  it('waits in the terminal from the end of a turn over with no task running', () => {
    const rebuilt = rebuiltCourse(
      KEY,
      standing({ kind: 'resting', at: T1 }),
      read('unknown'),
      COMMAND_LINE,
    );

    expect(rebuilt).toEqual({
      course: {
        session: { key: KEY, state: 'waiting', since: T1, pending: [{ kind: 'terminal' }] },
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
  });

  it('is idle, its tasks listed, when a background task runs: the dialog may be the task’s', () => {
    expect(
      rebuiltCourse(KEY, standing({ kind: 'resting', at: T1 }, [TASK]), read('dialog'), NO_PROMPT),
    ).toEqual({
      course: { session: { key: KEY, state: 'idle', since: T1, backgroundTasks: [TASK] } },
      heard: true,
      watch: 'none',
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

  it.each([read('input-box', true), read('nothing'), UNREADABLE])(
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

  it.each([read('input-box', false), read('nothing'), UNREADABLE])(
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

describe('a session whose agent recorded nothing, at a screen with no input box of no known kind', () => {
  it.each([COMMAND_LINE, NO_PROMPT, TYPED])(
    'waits in the terminal from the launch, unheard, its start watched, never starting (%o)',
    (launch) => {
      const rebuilt = rebuiltCourse(KEY, standing({ kind: 'nothing' }), read('unknown'), launch);

      expect(rebuilt).toEqual({
        course: {
          session: { key: KEY, state: 'waiting', since: T0, pending: [{ kind: 'terminal' }] },
        },
        heard: false,
        watch: 'start-up',
      });
      expect(next(rebuilt.course, { type: 'working' })).toEqual({
        key: KEY,
        state: 'busy',
        since: LATER,
      });
    },
  );

  it.each([COMMAND_LINE, NO_PROMPT, TYPED])(
    'is so when its record could not be read either (%o)',
    (launch) => {
      expect(rebuiltCourse(KEY, undefined, read('unknown'), launch)).toEqual(
        rebuiltCourse(KEY, standing({ kind: 'nothing' }), read('unknown'), launch),
      );
    },
  );
});

describe('whether the record lags what the screen shows', () => {
  /** A start-up dialog the screen names: never an ask's. */
  const NAMED_DIALOG: ScreenSeen = {
    seen: 'read',
    shows: 'dialog',
    dialog: 'trust-folder',
    ready: false,
  };
  const nothing = standing({ kind: 'nothing' });
  const turnNoCall = standing(inTurn());
  const channelOnly = standing(inTurn([call('toolu_1', T2, 'awaitReview')]));
  const ownCall = standing(inTurn([call('toolu_1', T2)]));
  const resting = standing({ kind: 'resting', at: T1 });
  const restingWithTask = standing({ kind: 'resting', at: T1 }, [TASK]);

  it.each([
    ['nothing recorded', nothing, read('dialog')],
    ['nothing recorded', nothing, read('unknown')],
    ['a turn with no call', turnNoCall, read('dialog')],
    ['a turn with no call', turnNoCall, read('unknown')],
    ["a turn with the channel's call only", channelOnly, read('dialog')],
    ['a rest with no task', resting, read('unknown')],
  ] as const)('does for %s under %o', (_, given, screen) => {
    expect(recordLags(given, screen)).toBe(true);
  });

  it.each([
    ['a turn with its own call', ownCall, read('dialog')],
    ['nothing recorded', nothing, read('input-box')],
    ['a turn with no call', turnNoCall, read('nothing')],
    ['a rest with no task', resting, UNREADABLE],
    ['a rest with a task', restingWithTask, read('dialog')],
    ['no record read', undefined, read('dialog')],
    ['nothing recorded', nothing, read('panel')],
    ['a turn with no call', turnNoCall, read('panel')],
    ['a rest with no task', resting, read('panel')],
    ['nothing recorded', nothing, NAMED_DIALOG],
  ] as const)('does not for %s under %o', (_, given, screen) => {
    expect(recordLags(given, screen)).toBe(false);
  });
});

describe('the screen a rebuild reads', () => {
  it.each([
    ['a resting record', { kind: 'resting', at: T1 }, COMMAND_LINE, 'shows'],
    ['a turn with no call open', inTurn(), COMMAND_LINE, 'shows'],
    [
      "a turn with the channel's call open",
      inTurn([call('toolu_1', T2, 'notice')]),
      COMMAND_LINE,
      'shows',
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
