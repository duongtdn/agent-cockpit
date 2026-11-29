import { afterEach, describe, expect, it } from 'vitest';
import {
  cancellation,
  closeServedChannels,
  END,
  readEvents,
  rpc,
  serveChannel,
  TOKEN,
  toolCall,
} from '../support/channel-client.ts';
import { eventually } from '../support/eventually.ts';

/**
 * An MCP client's whole session with the runtime, as the pinned agent runs
 * it, each step a request of its own on a token no session owns: the
 * runtime stands alone, stateless. Each step's own answer is tested where
 * it is owned; this test asserts the statuses, the order of what is told
 * and that no answer carries an MCP session id.
 */

afterEach(closeServedChannels);

describe("an MCP client's session", () => {
  it('runs from the probe to a misfit with no session id', async () => {
    const served = await serveChannel();
    const responses: Response[] = [];
    const send = async (message: unknown) => {
      const response = await rpc(served.base, message, { token: TOKEN });
      responses.push(response);
      return response;
    };
    const opened = () => served.told.filter(([sink]) => sink === 'requestOpened');

    expect(
      (await send({ jsonrpc: '2.0', id: 'server-discover-probe-1', method: 'server/discover' }))
        .status,
    ).toBe(200);
    expect(
      (
        await send({
          jsonrpc: '2.0',
          id: 0,
          method: 'initialize',
          params: { protocolVersion: '2025-11-25' },
        })
      ).status,
    ).toBe(200);
    expect((await send({ jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202);
    const stream = await fetch(served.base, {
      headers: { authorization: `Bearer ${TOKEN}`, accept: 'text/event-stream' },
    });
    responses.push(stream);
    expect(stream.status).toBe(405);
    expect((await send({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).status).toBe(200);

    const delivered = await send(toolCall(2, 'publishModel', { rooms: [] }));
    expect(delivered.status).toBe(200);
    expect((await readEvents(delivered).rest()).at(-1)).toBe(END);

    const answered = await send(toolCall(3, 'awaitReview', { summary: 'a' }, { progressToken: 3 }));
    expect(answered.status).toBe(200);
    await eventually(() => expect(opened()).toHaveLength(1));
    const [[, request] = []] = opened();
    await served.server.respond((request as { id: string }).id, { approved: true });
    expect((await readEvents(answered).rest()).at(-1)).toBe(END);

    const cancelled = await send(
      toolCall(4, 'awaitReview', { summary: 'b' }, { progressToken: 4 }),
    );
    await eventually(() => expect(opened()).toHaveLength(2));
    expect((await send(cancellation(4))).status).toBe(202);
    expect((await readEvents(cancelled).rest()).at(-1)).toBe(END);

    const misfit = await send(toolCall(5, 'publishModel', { rooms: 'none' }));
    expect((await readEvents(misfit).rest()).at(-1)).toBe(END);

    expect(responses.filter((response) => response.headers.has('mcp-session-id'))).toEqual([]);
    expect(served.told.map(([sink]) => sink)).toEqual([
      'notice',
      'requestOpened',
      'requestSettled',
      'requestOpened',
      'requestSettled',
      'callRefused',
    ]);
  });
});
