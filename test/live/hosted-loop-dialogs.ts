import { setTimeout as pause } from 'node:timers/promises';
import type { AgentSession } from '../support/agent-session.ts';
import { cameTrue } from '../support/eventually.ts';
import { PATIENCE, POLL } from '../support/patience.ts';
import { messageOf } from './hosted-loop-judges.ts';

/**
 * How the dialogs of a user's agent are answered with nobody at its terminal:
 * a tool of the site's loop is let through as its person would, once and for
 * all, and anything else is refused.
 */

/** What a dialog of the agent is answered. */
export interface DialogAnswer {
  /**
   * The option's own key: `2`, "don't ask again", for a tool of the loop's;
   * the `No` of any other dialog, or `Escape` where it has none with a number.
   */
  readonly key: string;
  readonly answer: "don't ask again" | 'no';
  /** The dialog's own lines, and nothing of the screen above them; its options alone when no rule parts the two. */
  readonly dialog: string;
}

/**
 * Tells how to answer the dialog a screen shows, by what the dialog names in
 * its title: whatever it cannot read is answered No.
 *
 * @param screen - What the terminal shows.
 * @param server - The name of the site's MCP server.
 * @returns The answer; none when no dialog is shown.
 */
export function dialogAnswer(screen: string, server: string): DialogAnswer | undefined {
  const lines = screen.split('\n').map((line) => line.trimEnd());
  const isSelected = (line: string): boolean => /^\s*❯\s+\S/u.test(line);
  const isOption = (line: string): boolean => isSelected(line) || /^\s*\d\.\s+\S/u.test(line);
  const rule = lines.findLastIndex((line) => /^─+$/u.test(line));
  // Over the rule is the conversation, and at its top the start's banner, which names the
  // account. With no rule nothing tells them from the dialog, but for its options.
  const own = rule === -1 ? lines.filter(isOption) : lines.slice(rule + 1).filter(Boolean);
  if (!own.some(isSelected)) return undefined;
  const dialog = own.join('\n');
  const options = own.flatMap((line) => {
    const [, digit, label] = /^\s*(?:❯\s*)?(\d)\.\s+(.+)$/u.exec(line) ?? [];
    return digit === undefined || label === undefined ? [] : [{ digit, label }];
  });
  const [kind, tool] = own.map((line) => line.trim());
  const remembers = options.find(({ digit, label }) => digit === '2' && label.startsWith('Yes,'));
  if (kind === 'Tool use' && tool !== undefined && remembers && isOfTheLoop(tool, server)) {
    return { key: remembers.digit, answer: "don't ask again", dialog };
  }
  const no = options.findLast(({ label }) => /^No\b/u.test(label));
  return { key: no?.digit ?? 'Escape', answer: 'no', dialog };
}

/** Whether a dialog's line names a tool of the assignment loop, of this very server. */
function isOfTheLoop(line: string, server: string): boolean {
  const start = `${server} — `;
  return (
    line.startsWith(start) &&
    /^(?:Next Assignment|Return [A-Z][A-Za-z ]*|Fail Assignment) Tool: \(MCP\)$/u.test(
      line.slice(start.length),
    )
  );
}

/** How many times a dialog's key is pressed before the dialog counts as one that stays. */
const PRESSES = 3;

/** What becomes of the dialogs of an agent. */
interface DialogsTold<Answer> {
  /** One is answered: it is gone from the screen. */
  answered(answer: Answer): void;
  /** One stays, whatever is pressed: no other is answered after it. */
  stays(answer: Answer): void;
}

/**
 * Answers each dialog of an agent as it shows, until the agent is gone or
 * one stays.
 *
 * @param answerOf - The answer to the dialog a screen shows; none when it shows none.
 */
export async function answersDialogs<
  Answer extends { readonly key: string; readonly dialog: string },
>(
  session: AgentSession,
  answerOf: (screen: string) => Answer | undefined,
  told: DialogsTold<Answer>,
): Promise<void> {
  const shown = async (): Promise<Answer | undefined> => answerOf(await session.screen());
  /** Whether it went, a key the agent dropped pressed again. */
  const goes = async ({ key, dialog }: Answer): Promise<boolean> => {
    for (let presses = 1; presses <= PRESSES; presses++) {
      await (key === 'Escape' ? session.press(key) : session.type(key));
      const isGone = async () => (await shown())?.dialog !== dialog;
      if (await cameTrue(isGone, PATIENCE.dialogAnswered)) return true;
    }
    return false;
  };
  try {
    for (;;) {
      const answer = await shown();
      if (answer === undefined) {
        await pause(POLL.dialog);
      } else if (await goes(answer)) {
        told.answered(answer);
      } else {
        told.stays(answer);
        return;
      }
    }
  } catch (error) {
    // A terminal that is gone shows nothing, and its end is told elsewhere.
    if (await session.isLive().catch(() => false)) {
      throw new Error(`The dialogs could not be read: ${messageOf(error)}`);
    }
  }
}
