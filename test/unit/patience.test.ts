import { afterEach, describe, expect, it, vi } from 'vitest';
import { slownessOf } from '../support/patience.ts';

describe('the slowness factor', () => {
  it('is 1 when the machine says nothing', () => {
    expect(slownessOf(undefined)).toBe(1);
    expect(slownessOf('')).toBe(1);
  });

  it('is the number the machine gives', () => {
    expect(slownessOf('2')).toBe(2);
    expect(slownessOf('1.5')).toBe(1.5);
  });

  it.each(['0.5', '0', '-2', 'two', 'Infinity'])(
    'refuses %s, which would shorten every wait or make none end',
    (value) => {
      expect(() => slownessOf(value)).toThrow('COCKPIT_TEST_SLOWNESS');
    },
  );
});

/** The table of bounds as a machine of the given slowness reads it: the module is loaded afresh. */
async function boundsAt(slowness: string): Promise<Record<string, number>> {
  vi.resetModules();
  vi.stubEnv('COCKPIT_TEST_SLOWNESS', slowness);
  return { ...(await import('../support/patience.ts')).PATIENCE };
}

describe('the table of bounds', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each(['1', '2', '2.5'])(
    'holds a probe command’s held request longer than the agent’s step and the answer to a dialog together, at slowness %s',
    async (slowness) => {
      const bounds = await boundsAt(slowness);

      expect(bounds.heldProbeRequest).toBeGreaterThan(
        (bounds.agentStep ?? 0) + (bounds.dialogAnswered ?? 0),
      );
    },
  );

  it.each(['1', '2', '2.5'])(
    'holds a probe command’s request longer than the answer to a dialog, at slowness %s',
    async (slowness) => {
      const bounds = await boundsAt(slowness);

      expect(bounds.probeRequest).toBeGreaterThan(bounds.dialogAnswered ?? 0);
    },
  );

  it('multiplies every bound by the slowness: at 2 each is twice what it is at 1', async () => {
    const quick = await boundsAt('1');
    const slow = await boundsAt('2');

    expect(Object.keys(slow)).toEqual(Object.keys(quick));
    for (const [name, bound] of Object.entries(quick)) {
      expect({ name, bound: slow[name] }).toEqual({ name, bound: 2 * bound });
    }
  });
});
