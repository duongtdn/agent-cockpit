// The one job of "Study desk", which puts the agent to work: it sends the
// prompt that has the agent wait for assignments. The channel itself tells
// the agent how the loop goes; the prompt only says to enter it. The page
// imports the prompt too, to show it to a person who would rather type it
// in the agent's terminal.

import { z } from 'zod';

/** The desk's one unit of work: the key of the session whose agent works for it. */
export const DESK = 'desk';

/** What puts the agent in the loop. */
export const LOOP_PROMPT =
  "Work for the study desk: call the channel's tool next_assignment and do each assignment it hands you, until I tell you to stop.";

/** The app's jobs. */
export const jobs = [
  {
    id: 'work',
    title: 'Work for the desk',
    args: z.object({}),
    key: () => DESK,
    prompt: () => LOOP_PROMPT,
  },
];
