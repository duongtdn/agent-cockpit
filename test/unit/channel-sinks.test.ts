import { afterEach, describe, expect, it } from 'vitest';
import type { ChannelSinks } from '../../src/channel-server/index.ts';
import {
  closeServedChannels,
  END,
  readEvents,
  resultEvent,
  rpc,
  serveChannel,
  textResult,
  toolCall,
} from '../support/channel-client.ts';
import { eventually } from '../support/eventually.ts';

/**
 * The sinks and the failures: what a sink throws is reported and changes
 * nothing the agent reads; a failure after the stream began ends it.
 */

afterEach(closeServedChannels);

const failure = new Error('the sink broke');
const quiet: ChannelSinks = {
  notice: () => {},
  requestOpened: () => {},
  requestSettled: () => {},
  callRefused: () => {},
};

/** Sinks that throw from the one named and record the requests opened. */
function sinksThrowingFrom(name: keyof ChannelSinks, opened: string[]): ChannelSinks {
  return {
    ...quiet,
    requestOpened: (call) => opened.push(call.id),
    [name]: (record: { id?: string }) => {
      if (name === 'requestOpened' && record.id !== undefined) opened.push(record.id);
      throw failure;
    },
  };
}

describe('a sink that throws', () => {
  it('when told a notice: reported, the notice still delivered', async () => {
    const { base, failures } = await serveChannel({ sinks: sinksThrowingFrom('notice', []) });

    const response = await rpc(base, toolCall(1, 'publishModel', { rooms: [] }));

    expect(await readEvents(response).rest()).toEqual([
      resultEvent(1, textResult('Delivered to the app.')),
      END,
    ]);
    expect(failures).toEqual([failure]);
  });

  it('when told a refusal: reported, the tool error unchanged', async () => {
    const { base, failures } = await serveChannel({ sinks: sinksThrowingFrom('callRefused', []) });

    const response = await rpc(base, toolCall(1, 'publishModel', { rooms: 'none' }));
    const [event] = await readEvents(response).rest();

    expect(event).toEqual(
      resultEvent(1, {
        isError: true,
        content: [
          { type: 'text', text: expect.stringMatching(/^The input does not fit:\n- rooms: /) },
        ],
      }),
    );
    expect(failures).toEqual([failure]);
  });

  it.each(['requestOpened', 'requestSettled'] as const)(
    'when told %s: reported, the request open and answered',
    async (name) => {
      const opened: string[] = [];
      const { base, failures, server } = await serveChannel({
        sinks: sinksThrowingFrom(name, opened),
      });
      const response = await rpc(base, toolCall(3, 'awaitReview', { summary: 's' }));
      await eventually(() => expect(opened).toHaveLength(1));

      await server.respond(opened[0] ?? '', { approved: true });

      expect(await readEvents(response).rest()).toEqual([
        resultEvent(3, textResult('{"approved":true,"note":""}')),
        END,
      ]);
      expect(failures).toEqual([failure]);
    },
  );
});

describe('a failure after the stream began', () => {
  it('ends the stream and is reported', async () => {
    const broken = new Error('no time today');
    const { base, failures } = await serveChannel({
      clock: () => {
        throw broken;
      },
    });

    const response = await rpc(base, toolCall(1, 'publishModel', { rooms: [] }));

    expect(response.headers.get('content-type')).toBe('text/event-stream');
    expect(await readEvents(response).rest()).toEqual([END]);
    expect(failures).toEqual([broken]);
  });
});
