import { describe, expect, expectTypeOf, it } from 'vitest';
import type { Channel, ChannelShape } from '../../src/channel/index.ts';
import type { CockpitClient, CockpitClientOptions } from '../../src/client/index.ts';
import type { ChannelSettled, CockpitOptions } from '../../src/server/index.ts';
import {
  checkMessageName,
  loopToolOf,
  messageKind,
  type RequestNames,
  toolNamesOf,
} from '../../src/shared/channel-shape.ts';
import { HOUSE, QUEST } from '../support/channel-client.ts';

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
