import type { Driver, RecordStanding } from '../../src/server/driver.ts';

/** A driver that tells when it first read where each conversation stands. */
export interface FirstStanding {
  /** The given driver, in every member; its readings told by {@link read}. */
  readonly driver: Driver;
  /**
   * Waits for the driver's first `readStanding` of a conversation.
   *
   * @param conversationId - The conversation's id.
   * @returns Once that reading returned, with what it gave; a reading that
   * failed rejects with its error.
   */
  read(conversationId: string): Promise<RecordStanding>;
}

interface Waiting {
  readonly reading: Promise<RecordStanding>;
  give(reading: Promise<RecordStanding>): void;
}

/**
 * Gives a driver that is the given one, and tells the test when its first
 * reading of each conversation's standing returned: what a restarted
 * cockpit read first, before any reading again.
 *
 * @param driver - The driver whose readings these are.
 * @returns The driver, and the wait for each conversation's first reading.
 */
export function firstStanding(driver: Driver): FirstStanding {
  const firsts = new Map<string, Waiting>();
  const firstOf = (conversationId: string): Waiting => {
    const known = firsts.get(conversationId);
    if (known !== undefined) return known;
    let give: (reading: Promise<RecordStanding>) => void = () => {};
    const reading = new Promise<RecordStanding>((resolve) => {
      give = resolve;
    });
    const waiting = { reading, give };
    firsts.set(conversationId, waiting);
    return waiting;
  };
  const given = new Set<string>();
  return {
    driver: {
      ...driver,
      readStanding(conversation, options) {
        const reading = driver.readStanding(conversation, options);
        const { conversationId } = conversation;
        if (!given.has(conversationId)) {
          given.add(conversationId);
          // Told once settled either way, as the reading returned to the cockpit.
          firstOf(conversationId).give(reading);
        }
        return reading;
      },
    },
    read: (conversationId) => firstOf(conversationId).reading,
  };
}
