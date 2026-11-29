import { describe, expect, expectTypeOf, it } from 'vitest';
import type { Channel, ChannelShape } from '../../src/channel/index.ts';
import type { CockpitClient, CockpitClientOptions } from '../../src/client/index.ts';
import type { ChannelSettled, CockpitOptions } from '../../src/server/index.ts';
import { messageKind } from '../../src/shared/channel-shape.ts';
import { HOUSE } from '../support/channel-client.ts';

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

  it('is what a declaration is, on the server and in the browser alike', () => {
    expectTypeOf<Channel>().toExtend<ChannelShape>();
    expectTypeOf(HOUSE).toExtend<NonNullable<CockpitOptions<typeof HOUSE>['channel']>>();
    expectTypeOf(HOUSE).toExtend<NonNullable<CockpitClientOptions<typeof HOUSE>['channel']>>();
  });
});
