import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import { assignment, defineChannel, notice, request } from '../../src/channel/index.ts';

/**
 * The channel declaration: four functions that freeze what they are given
 * and carry its types. They check nothing at run time: a page that imports
 * the declaration never throws over it, and the check lives in the runtime.
 */

const input = z.object({ summary: z.string() });
const output = z.object({ approved: z.boolean() });

describe('the channel declaration', () => {
  it('builds a notice: frozen, its kind, its very schema', () => {
    const built = notice({ description: 'Publish.', input });

    expect(built).toEqual({ kind: 'notice', description: 'Publish.', input });
    expect(Object.isFrozen(built)).toBe(true);
    expect(built.input).toBe(input);
  });

  it('builds a request: frozen, its kind, its very schemas', () => {
    const built = request({ description: 'Review.', input, output });

    expect(built).toEqual({ kind: 'request', description: 'Review.', input, output });
    expect(Object.isFrozen(built)).toBe(true);
    expect(built.input).toBe(input);
    expect(built.output).toBe(output);
  });

  it('builds an assignment: frozen, its kind, its very schemas', () => {
    const built = assignment({ description: 'Check.', input, output });

    expect(built).toEqual({ kind: 'assignment', description: 'Check.', input, output });
    expect(Object.isFrozen(built)).toBe(true);
    expect(built.input).toBe(input);
    expect(built.output).toBe(output);
  });

  it('defines a channel as a frozen shallow copy: the keys in order, each message the very one given', () => {
    const publish = notice({ description: 'Publish.', input });
    const review = request({ description: 'Review.', input, output });
    const messages: Record<string, unknown> = { publish, review };

    const channel = defineChannel(messages as { publish: typeof publish; review: typeof review });
    messages.extra = publish;

    expect(Object.keys(channel)).toEqual(['publish', 'review']);
    expect(channel.publish).toBe(publish);
    expect(channel.review).toBe(review);
    expect(Object.isFrozen(channel)).toBe(true);
    expect('extra' in channel).toBe(false);
  });

  it('checks nothing at run time: what the runtime refuses is built and frozen as given', () => {
    const bad = notice({ description: '', input: z.string() as never });
    const noOutput = request({ description: 'Review.', input } as never);
    const empty = defineChannel({});
    const badName = defineChannel({ 'bad name': bad });

    expect(bad).toEqual({ kind: 'notice', description: '', input: expect.anything() });
    expect(Object.isFrozen(bad)).toBe(true);
    expect(noOutput).toEqual({ kind: 'request', description: 'Review.', input });
    expect(empty).toEqual({});
    expect(Object.isFrozen(empty)).toBe(true);
    expect(Object.keys(badName)).toEqual(['bad name']);
  });

  it('checks nothing of an assignment at run time: what the runtime refuses is built and frozen as given', () => {
    const noDescription = assignment({ description: '', input, output });
    const noSchema = assignment({ description: 'Check.', input, output: {} as never });

    expect(noDescription).toEqual({ kind: 'assignment', description: '', input, output });
    expect(Object.isFrozen(noDescription)).toBe(true);
    expect(noSchema).toEqual({ kind: 'assignment', description: 'Check.', input, output: {} });
    expect(Object.isFrozen(noSchema)).toBe(true);
  });

  it("carries an assignment's own types: its kind, the schemas given, an output that is no object", () => {
    const grade = z.int();
    const channel = defineChannel({
      check: assignment({ description: 'Check.', input, output }),
      grade: assignment({ description: 'Grade.', input: z.string(), output: grade }),
    });

    expectTypeOf(channel.check.kind).toEqualTypeOf<'assignment'>();
    expectTypeOf(channel.check.input).toEqualTypeOf<typeof input>();
    expectTypeOf(channel.check.output).toEqualTypeOf<typeof output>();
    expectTypeOf(channel.grade.output).toEqualTypeOf<typeof grade>();

    // @ts-expect-error An assignment has an output schema.
    assignment({ description: 'Check.', input });
  });

  it("carries each message's own types", () => {
    const channel = defineChannel({
      a: notice({ description: 'A.', input }),
      b: request({ description: 'B.', input, output }),
    });

    expectTypeOf(channel.a.kind).toEqualTypeOf<'notice'>();
    expectTypeOf(channel.b.kind).toEqualTypeOf<'request'>();
    expectTypeOf(channel.b.output).toEqualTypeOf<typeof output>();
    expectTypeOf(channel.a.input).toEqualTypeOf<typeof input>();

    // @ts-expect-error A notice's input is an object schema.
    notice({ description: 'A.', input: z.string() });
    // @ts-expect-error A request has an output schema.
    request({ description: 'B.', input });
  });
});
