import { describe, expect, expectTypeOf, it } from 'vitest';
import type { Channel, ChannelShape } from '../../src/channel/index.ts';
import type { CockpitClient, CockpitClientOptions } from '../../src/client/index.ts';
import type {
  ActivityEvent,
  CancelResult,
  ChannelAssignment,
  ChannelCall,
  ChannelPresence,
  ChannelRequest,
  ChannelSettled,
  Cockpit,
  CockpitOptions,
  Pending,
} from '../../src/server/index.ts';
import {
  type AssignInput,
  type AssignmentNames,
  type AssignmentResult,
  type CallInput,
  callKindOf,
  checkAssignmentName,
  checkMessageName,
  loopToolOf,
  messageKind,
  type RequestNames,
  toolNamesOf,
} from '../../src/shared/channel-shape.ts';
import { HOUSE, QUEST } from '../support/channel-client.ts';

/** A declaration with no assignment whose request has the name the loop's waiting tool takes elsewhere. */
const OWN_NEXT = {
  next_assignment: { kind: 'request', description: 'The app’s own.', input: {}, output: {} },
} as unknown as ChannelShape;

/**
 * Checks that two types are one, a type parameter still open among them,
 * which `expectTypeOf` cannot compare: takes `true` only when they are.
 */
function sameType<A, B>(
  _same: (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false,
): void {}

// What both sides read of a declaration, typed by its shape: the client imports no zod and no
// server code, yet a declaration's types reach its handlers and its answers.

describe("a declaration's shape", () => {
  it("keeps lost among a settlement's causes: a restart adds a value to emit, never a widening", () => {
    expectTypeOf<ChannelSettled['by']>().toEqualTypeOf<'app' | 'cancelled' | 'lost'>();
  });

  it("gives the client's handlers the input as the schema gives it, and respond the answer it takes", () => {
    // Its members do nothing: what is checked is what the compiler takes.
    const channel = {
      on: () => () => {},
      follow: () => () => {},
      respond: async () => {},
    } as unknown as CockpitClient<typeof HOUSE>['channel'];

    channel.on('awaitReview', (call) => {
      expectTypeOf(call.input).toEqualTypeOf<{ summary: string }>();
    });
    channel.on('publishModel', (call) => {
      expectTypeOf(call.input).toEqualTypeOf<{ rooms: { name: string }[]; floors: number }>();
    });
    expectTypeOf(channel.respond)
      .parameter(1)
      .toEqualTypeOf<{ approved: boolean; note?: string | undefined }>();
    // @ts-expect-error: a name the declaration does not hold
    expect(() => channel.on('nope', () => {})).toBeDefined();
    // @ts-expect-error: a notice is not followed
    expect(() => channel.follow('publishModel', () => {})).toBeDefined();
  });

  it('types what `on` gives by the message named, a declaration’s only one too, on both sides', () => {
    type One = { readonly say: (typeof QUEST)['say'] };
    const channel = { on: () => () => {} } as unknown as Cockpit<One>['channel'];

    channel.on('say', (call) =>
      expectTypeOf(call).toEqualTypeOf<ChannelCall<'say', { text: string }>>(),
    );
    // @ts-expect-error: a name the declaration does not hold
    expect(() => channel.on('ask', () => {})).toBeDefined();
    expectTypeOf<CockpitClient<One>['channel']['on']>().toEqualTypeOf<(typeof channel)['on']>();
  });

  it('types what `follow` gives by the request named, a declaration’s only one too, on both sides', () => {
    // Its members do nothing: what is checked is what the compiler takes.
    const channel = { follow: () => () => {} } as unknown as Cockpit<typeof QUEST>['channel'];

    channel.follow(
      'ask',
      (request) =>
        expectTypeOf(request).toEqualTypeOf<ChannelRequest<'ask', { question: string }>>(),
      (settled) => expectTypeOf(settled).toEqualTypeOf<ChannelSettled<'ask'>>(),
    );
    // @ts-expect-error: a notice is not followed
    expect(() => channel.follow('say', () => {})).toBeDefined();
    // @ts-expect-error: an assignment is not followed as a request
    expect(() => channel.follow('check', () => {})).toBeDefined();
    // @ts-expect-error: a name the declaration does not hold
    expect(() => channel.follow('nope', () => {})).toBeDefined();
    expectTypeOf<CockpitClient<typeof QUEST>['channel']['follow']>().toEqualTypeOf<
      (typeof channel)['follow']
    >();

    // Of several requests, each has its own input.
    const several = { follow: () => () => {} } as unknown as Cockpit<{
      readonly ask: (typeof QUEST)['ask'];
      readonly awaitReview: (typeof HOUSE)['awaitReview'];
    }>['channel'];
    several.follow('ask', ({ message, input }) => {
      expectTypeOf(message).toEqualTypeOf<'ask'>();
      expectTypeOf(input).toEqualTypeOf<{ question: string }>();
    });
    several.follow('awaitReview', ({ input }) => {
      expectTypeOf(input).toEqualTypeOf<{ summary: string }>();
    });
  });

  it('takes a name `on` and `follow` know only as a type parameter: a helper of an app’s, generic over the message or over the declaration', () => {
    type Two = {
      readonly say: (typeof QUEST)['say'];
      readonly ask: (typeof QUEST)['ask'];
      readonly awaitReview: (typeof HOUSE)['awaitReview'];
    };
    type One = { readonly ask: (typeof QUEST)['ask'] };
    // Never called: what is checked is what the compiler takes, and what it types the handler's.
    const helpers = {
      served<M extends 'ask' | 'awaitReview'>(cockpit: Cockpit<Two>, message: M) {
        cockpit.channel.on(message, (call) => {
          sameType<typeof call.message, M>(true);
          sameType<typeof call.input, CallInput<Two, M>>(true);
        });
        cockpit.channel.follow(
          message,
          (request) => {
            sameType<typeof request.input, CallInput<Two, M>>(true);
            const input: { question: string } | { summary: string } = request.input;
            return input;
          },
          (settled) => sameType<typeof settled.message, M>(true),
        );
      },
      browsed<M extends 'ask' | 'awaitReview'>(client: CockpitClient<Two>, message: M) {
        client.channel.on(message, ({ input }) => sameType<typeof input, CallInput<Two, M>>(true));
        client.channel.follow(message, ({ input }) =>
          sameType<typeof input, CallInput<Two, M>>(true),
        );
      },
      ofOne<M extends 'ask'>(cockpit: Cockpit<One>, client: CockpitClient<One>, message: M) {
        cockpit.channel.follow(message, () => {});
        client.channel.follow(message, () => {});
      },
      misnamed<M extends 'say' | 'ask'>(cockpit: Cockpit<Two>, message: M) {
        // @ts-expect-error: one of the names is a notice's
        cockpit.channel.follow(message, () => {});
      },
      anyServed<C extends ChannelShape, M extends Extract<keyof C, string>>(
        cockpit: Cockpit<C>,
        name: Extract<keyof C, string>,
        message: M,
      ) {
        cockpit.channel.on(name, () => {});
        cockpit.channel.on(message, (call) => sameType<typeof call.message, M>(true));
      },
      anyBrowsed<C extends ChannelShape, M extends Extract<keyof C, string>>(
        client: CockpitClient<C>,
        name: Extract<keyof C, string>,
        message: M,
      ) {
        client.channel.on(name, () => {});
        client.channel.on(message, () => {});
      },
      // A bare cockpit names no message: a name that is any's is taken, as a declaration of none has it.
      bare(cockpit: Cockpit, client: CockpitClient, name: never, handler: never) {
        cockpit.channel.on(name, handler);
        cockpit.channel.follow(name, handler);
        client.channel.on(name, handler);
        client.channel.follow(name, handler);
      },
      forwarded(cockpit: Cockpit<Two>, ...given: Parameters<Cockpit<Two>['channel']['on']>) {
        cockpit.channel.on(...given);
      },
    };

    expect(Object.keys(helpers)).toHaveLength(8);
  });

  it('tells a message’s kind at run time, and nothing of a name it lacks', () => {
    expect(messageKind(HOUSE, 'awaitReview')).toBe('request');
    expect(messageKind(HOUSE, 'publishModel')).toBe('notice');
    expect(messageKind(HOUSE, 'nope')).toBeUndefined();
    expect(messageKind(undefined, 'awaitReview')).toBeUndefined();
  });

  it('tells an assignment’s kind, beside the two it told', () => {
    expectTypeOf(messageKind).returns.toEqualTypeOf<
      'notice' | 'request' | 'assignment' | undefined
    >();
    expect(messageKind(QUEST, 'check')).toBe('assignment');
    expect(messageKind(QUEST, 'say')).toBe('notice');
    expect(messageKind(QUEST, 'ask')).toBe('request');
  });

  it('holds a declaration with an assignment as a shape, on both sides, and keeps it out of the requests', () => {
    expectTypeOf(QUEST).toExtend<ChannelShape>();
    expectTypeOf(QUEST).toExtend<NonNullable<CockpitOptions<typeof QUEST>['channel']>>();
    expectTypeOf(QUEST).toExtend<NonNullable<CockpitClientOptions<typeof QUEST>['channel']>>();
    expectTypeOf<RequestNames<typeof QUEST>>().toEqualTypeOf<'ask'>();
  });

  it('is what a declaration is, on the server and in the browser alike', () => {
    expectTypeOf<Channel>().toExtend<ChannelShape>();
    expectTypeOf(HOUSE).toExtend<NonNullable<CockpitOptions<typeof HOUSE>['channel']>>();
    expectTypeOf(HOUSE).toExtend<NonNullable<CockpitClientOptions<typeof HOUSE>['channel']>>();
  });
});

describe('a message name, as `on` and `follow` take it', () => {
  it.each([
    [true, 'The message "check" is an assignment: only a request is followed.'],
    [false, 'The message "check" is an assignment: the agent makes no call of it.'],
  ])('is refused for an assignment (only requests: %s)', (requestsOnly, said) => {
    const refused = () => checkMessageName(QUEST, 'check', requestsOnly);

    expect(refused).toThrow(TypeError);
    expect(refused).toThrow(new TypeError(said));
  });

  it.each([
    [QUEST, 'nope', false, 'The channel declares no message "nope".'],
    [undefined, 'ask', false, 'The cockpit has no channel: no message "ask".'],
    [QUEST, 'say', true, 'The message "say" is a notice: only a request is followed.'],
  ])('is refused as before: %#', (channel, name, requestsOnly, said) => {
    const refused = () => checkMessageName(channel, name, requestsOnly);

    expect(refused).toThrow(TypeError);
    expect(refused).toThrow(new TypeError(said));
  });

  it.each([
    ['ask', true],
    ['ask', false],
    ['say', false],
  ])('is taken as before: %s (only requests: %s)', (name, requestsOnly) => {
    expect(() => checkMessageName(QUEST, name, requestsOnly)).not.toThrow();
  });
});

describe("the loop's tools, told from a declaration's messages", () => {
  it.each([
    ['next_assignment', { tool: 'next' }],
    ['fail_assignment', { tool: 'fail' }],
    ['return_check', { tool: 'return', message: 'check' }],
    ['return_grade', { tool: 'return', message: 'grade' }],
  ])('are known by name: %s', (tool, loopTool) => {
    expect(loopToolOf(QUEST, tool)).toEqual(loopTool);
  });

  it.each([
    'say',
    'ask',
    'check',
    'return_say',
    'return_ask',
    'return_nope',
    'return_toString',
    'return___proto__',
    'return_',
    'nope',
  ])(
    'are none of a message’s name, an assignment’s own, or a result tool of no assignment: %s',
    (tool) => {
      expect(loopToolOf(QUEST, tool)).toBeUndefined();
    },
  );

  it.each(['next_assignment', 'fail_assignment', 'return_awaitReview', 'awaitReview'])(
    'are none in a declaration with no assignment, where the name may be the app’s own: %s',
    (tool) => {
      expect(loopToolOf(HOUSE, tool)).toBeUndefined();
      expect(loopToolOf(undefined, tool)).toBeUndefined();
    },
  );

  it('are named after the messages’ tools, in the order served', () => {
    expect(toolNamesOf(QUEST)).toEqual([
      'say',
      'ask',
      'next_assignment',
      'return_check',
      'return_grade',
      'fail_assignment',
    ]);
    expect(toolNamesOf(HOUSE)).toEqual(['publishModel', 'awaitReview']);
  });
});

describe('an assignment name, as `assign` and `followAssignments` take it', () => {
  it.each(['check', 'grade'])('is taken: %s', (name) => {
    expect(() => checkAssignmentName(QUEST, name)).not.toThrow();
  });

  it.each([
    [undefined, 'check', 'The cockpit has no channel: no message "check".'],
    [QUEST, 'nope', 'The channel declares no message "nope".'],
    [QUEST, 'toString', 'The channel declares no message "toString".'],
    [QUEST, 'say', 'The message "say" is a notice: only an assignment is handed.'],
    [QUEST, 'ask', 'The message "ask" is a request: only an assignment is handed.'],
  ])('is refused, a programming error: %#', (channel, name, said) => {
    const refused = () => checkAssignmentName(channel, name);

    expect(refused).toThrow(TypeError);
    expect(refused).toThrow(new TypeError(said));
  });
});

describe('what a call of a tool of the channel is, as the activity names it', () => {
  it.each([
    ['say', 'notice', QUEST],
    ['ask', 'request', QUEST],
    ['next_assignment', 'assignment', QUEST],
    ['return_check', 'assignment', QUEST],
    ['return_grade', 'assignment', QUEST],
    ['fail_assignment', 'assignment', QUEST],
    // An assignment's own name is no tool: the agent makes no call of it.
    ['check', undefined, QUEST],
    ['nope', undefined, QUEST],
    ['return_say', undefined, QUEST],
    // With no assignment declared the name is the app's own message.
    ['next_assignment', 'request', OWN_NEXT],
    ['next_assignment', undefined, undefined],
  ] as const)('%s is %s (row %#)', (tool, kind, channel) => {
    expect(callKindOf(channel, tool)).toBe(kind);
  });
});

describe("a declaration's assignments, typed", () => {
  it('names them, takes what the input schema takes, and returns what the output schema gives', () => {
    expectTypeOf<AssignmentNames<typeof QUEST>>().toEqualTypeOf<'check' | 'grade'>();
    expectTypeOf<AssignmentNames<typeof HOUSE>>().toEqualTypeOf<never>();

    // The two sides of a schema with a default differ: `assign` takes the input, the record holds the output.
    expectTypeOf<AssignInput<typeof QUEST, 'check'>>().toEqualTypeOf<{
      code: string;
      strict?: boolean | undefined;
    }>();
    expectTypeOf<CallInput<typeof QUEST, 'check'>>().toEqualTypeOf<{
      code: string;
      strict: boolean;
    }>();
    expectTypeOf<AssignmentResult<typeof QUEST, 'check'>>().toEqualTypeOf<{
      passed: boolean;
      notes: string;
    }>();
    expectTypeOf<AssignmentResult<typeof QUEST, 'grade'>>().toEqualTypeOf<number>();
  });

  it("types the server's members from the declaration, and the record by its state", () => {
    // Its members do nothing: what is checked is what the compiler takes.
    const channel = {
      assign: async () => ({}),
      cancel: async () => ({}),
      presence: () => ({}),
      followAssignments: () => () => {},
    } as unknown as Cockpit<typeof QUEST>['channel'];
    type Check = ChannelAssignment<
      'check',
      { code: string; strict: boolean },
      { passed: boolean; notes: string }
    >;

    expectTypeOf(
      channel.assign({ key: 'k' }, 'check', { code: 'x' }),
    ).resolves.toEqualTypeOf<Check>();
    // @ts-expect-error: a request is not handed
    expect(() => channel.assign({ key: 'k' }, 'ask', { question: 'q' })).toBeDefined();
    // @ts-expect-error: a notice is not handed
    expect(() => channel.assign({ key: 'k' }, 'say', { text: 't' })).toBeDefined();
    // @ts-expect-error: the input of another assignment
    expect(() => channel.assign({ key: 'k' }, 'check', { answer: 'a' })).toBeDefined();
    // @ts-expect-error: a request's assignments are not followed
    expect(() => channel.followAssignments('ask', () => {})).toBeDefined();

    channel.followAssignments('check', (assignment) => {
      expectTypeOf(assignment).toEqualTypeOf<Check>();
      expectTypeOf(assignment.input).toEqualTypeOf<{ code: string; strict: boolean }>();
      // @ts-expect-error: a result is read only once the state says there is one
      expect(() => assignment.output).toBeDefined();
      if (assignment.state === 'done') {
        expectTypeOf(assignment.output).toEqualTypeOf<{ passed: boolean; notes: string }>();
        expectTypeOf(assignment.takenAt).toEqualTypeOf<string>();
      }
      if (assignment.state === 'queued') {
        expectTypeOf(assignment.place).toEqualTypeOf<number>();
        // @ts-expect-error: one in line was never taken
        expect(() => assignment.takenAt).toBeDefined();
      }
      if (assignment.state === 'failed') {
        expectTypeOf(assignment.reason).toEqualTypeOf<string>();
      }
      if (assignment.state === 'cancelled' || assignment.state === 'lost') {
        expectTypeOf(assignment.takenAt).toEqualTypeOf<string | undefined>();
        expectTypeOf(assignment.settledAt).toEqualTypeOf<string>();
      }
    });
    expectTypeOf(channel.presence({ key: 'k' })).toEqualTypeOf<ChannelPresence>();
    expectTypeOf(channel.cancel('an-id')).resolves.toEqualTypeOf<CancelResult>();
  });

  it('takes an assignment’s name known only as a type parameter: a helper of an app’s, generic over the assignment', () => {
    type Quest = typeof QUEST;
    // Never called: what is checked is what the compiler takes, and what it types the handler's.
    const helpers = {
      served<M extends 'check' | 'grade'>(
        cockpit: Cockpit<Quest>,
        message: M,
        input: AssignInput<Quest, M>,
      ) {
        cockpit.channel.followAssignments(message, (assignment) => {
          sameType<typeof assignment.input, CallInput<Quest, M>>(true);
        });
        return cockpit.channel.assign({ key: 'k' }, message, input);
      },
      browsed<M extends 'check' | 'grade'>(client: CockpitClient<Quest>, message: M) {
        client.channel.followAssignments(message, (assignment) => {
          if (assignment.state !== 'done') return;
          sameType<typeof assignment.output, AssignmentResult<Quest, M>>(true);
        });
      },
    };

    expect(Object.keys(helpers)).toHaveLength(2);
  });

  it('gives the browser the following and the cancel, typed as the server’s, and no way to assign', () => {
    type Served = Cockpit<typeof QUEST>['channel'];
    type Browsed = CockpitClient<typeof QUEST>['channel'];

    expectTypeOf<Browsed['followAssignments']>().toEqualTypeOf<Served['followAssignments']>();
    expectTypeOf<Browsed['followPresence']>().toEqualTypeOf<Served['followPresence']>();
    expectTypeOf<Browsed['cancel']>().toEqualTypeOf<Served['cancel']>();
    expectTypeOf<Browsed>().not.toHaveProperty('assign');
    expectTypeOf<Browsed>().not.toHaveProperty('presence');
    expectTypeOf<CockpitClient['channel']>().not.toHaveProperty('assign');

    // With no declaration neither side takes a message.
    const served = {
      assign: async () => ({}),
      followAssignments: () => () => {},
    } as unknown as Cockpit['channel'];
    const browsed = { followAssignments: () => () => {} } as unknown as CockpitClient['channel'];
    // @ts-expect-error: no declaration, no assignment to hand
    expect(() => served.assign({ key: 'k' }, 'check', {})).toBeDefined();
    // @ts-expect-error: no declaration, no assignment to follow
    expect(() => served.followAssignments('check', () => {})).toBeDefined();
    // @ts-expect-error: no declaration, no assignment to follow
    expect(() => browsed.followAssignments('check', () => {})).toBeDefined();
  });

  it('adds one value to each of two public unions, and the assignment a call was made within', () => {
    expectTypeOf<Pending['kind']>().toEqualTypeOf<
      'ask' | 'request' | 'terminal' | 'next-assignment'
    >();
    expectTypeOf<Extract<ActivityEvent, { type: 'channel-call' }>['kind']>().toEqualTypeOf<
      'notice' | 'request' | 'assignment'
    >();
    expectTypeOf<ChannelCall['assignment']>().toEqualTypeOf<string | undefined>();
  });
});
