// The job of "House design", and the prompts the app writes for it. The
// design prompt tells the agent which of the channel's tools to call and
// when; the later review's prompt is how a review asked for later reaches
// it. Both live here, in one file of the app's, because they are one
// agreement: the design prompt says how a later review arrives, and
// `reviewPrompt` writes it.

import { z } from 'zod';

/** A house's name, which is its session's key: a letter, then letters, digits and `-`. */
const HOUSE_NAME = /^[a-z][a-z0-9-]{0,39}$/;

const args = z.object({
  house: z
    .string()
    .regex(HOUSE_NAME, 'A house’s name: a letter, then letters, digits and -, 40 at most.')
    .meta({ label: 'House' }),
  review: z.enum(['now', 'later']).meta({ label: 'Review' }),
});

/**
 * The app's jobs: one, which designs a house. Each house is one session (its
 * key is the house's name): a run on an idle house sends the next prompt to
 * the same session, which continues its conversation.
 *
 * @returns The jobs, in the order the page offers them.
 */
export function jobsOf() {
  return [
    {
      id: 'design',
      title: 'Design a house',
      description:
        'The agent designs a house, publishes its model on the page and asks for your review: now (it waits) or later (it ends its turn).',
      args,
      key: ({ house }) => house,
      prompt: designPrompt,
    },
  ];
}

/** What the agent is told to do, by when the person reviews: now, while it waits, or later. */
function designPrompt({ house, review }) {
  if (review === 'now') {
    return `Design the house ${house}. Publish its model with the channel's tool publishModel, then wait for my review with awaitReview. When I ask for changes, revise the model, publish it again and wait for my review again, until I approve it.`;
  }
  return `Design the house ${house}. Publish its model with the channel's tool publishModel, then ask for my review with reviewRequested and end your turn: my review comes later, as a message that starts with 'Review of the house'.`;
}

/**
 * The prompt that carries a review given later, as the design prompt told
 * the agent it comes: an approval, or one line per comment, in the review's
 * order, then what to do. A comment's own line breaks are made spaces, so
 * that no comment can forge a line the agent would read as another item.
 *
 * @param house - The house: its session's key.
 * @param version - The version reviewed.
 * @param review - The review, as the channel's `review` schema gave it.
 * @returns The prompt.
 */
export function reviewPrompt(house, version, review) {
  const head = `Review of the house ${house}, version ${version}:`;
  if (review.approved) return `${head} approved. Say so, and stop.`;
  return [
    `${head} changes asked.`,
    ...review.comments.map(({ room, text }) => `- ${oneLine(room)}: ${oneLine(text)}`),
    'Revise the model, publish it with publishModel, and ask for my review again with reviewRequested.',
  ].join('\n');
}

function oneLine(text) {
  return text.replace(/\r\n|\r|\n/g, ' ');
}
