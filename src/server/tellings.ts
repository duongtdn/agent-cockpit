import { tellHandler } from './tell-handler.js';

/** Someone told facts of one kind, until stopped: a follower of the app's, or a watcher of the wire's. */
export interface Recipient<Fact> {
  /** What it throws goes to `console.error`. */
  readonly handler: (fact: Fact) => void;
  /** Set once it follows no more: from then on it is told nothing, not even a fact made before. */
  stopped: boolean;
}

/**
 * What the app is told of the channel, in one order: a fact made from
 * inside a handler (it cancels an assignment, say) is told once the fact
 * under way reached everyone, so that every follower, and the wire, are
 * told the same facts in the order they were made.
 */
export interface Tellings {
  /**
   * Tells a fact, after every fact before it.
   *
   * @param recipients - Who followed it when it was made.
   * @param fact - The fact.
   */
  tell<Fact>(recipients: readonly Recipient<Fact>[], fact: Fact): void;
  /**
   * Gives a follower that begins what stands, whole, before this returns: a
   * fact its handler makes meanwhile is told after it. From inside another
   * telling it is given at once, ahead of the facts that wait, none of
   * which has this follower among its recipients: what stands holds them.
   *
   * @param recipient - The follower, already among those told what comes next.
   * @param standing - What stands now.
   */
  giveStanding<Fact>(recipient: Recipient<Fact>, standing: readonly Fact[]): void;
}

/**
 * Creates the tellings of one channel.
 *
 * @returns The tellings, none under way.
 */
export function createTellings(): Tellings {
  /** The tellings still to make, in the order of the facts. */
  const waiting: (() => void)[] = [];
  let telling = false;

  /** Makes the tellings that wait, those added meanwhile too, unless one under way will. */
  function makeInOrder(): void {
    if (telling) return;
    telling = true;
    try {
      for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) next();
    } finally {
      telling = false;
    }
  }

  return {
    tell(recipients, fact) {
      waiting.push(() => {
        for (const recipient of recipients) {
          if (!recipient.stopped) tellHandler(recipient.handler, fact);
        }
      });
      makeInOrder();
    },
    giveStanding({ handler }, standing) {
      const give = (): void => {
        for (const fact of standing) tellHandler(handler, fact);
      };
      if (telling) return give();
      waiting.push(give);
      makeInOrder();
    },
  };
}
