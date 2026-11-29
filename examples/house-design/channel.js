// The channel of "House design": the messages between the agent and the
// app, declared once and imported by the server and by the page alike.
// The agent sees each as a tool, `mcp__house-design__<message>`, described
// by its description; its input is checked against its schema before the
// app is told it.

import { defineChannel, notice, request } from '@duongtdn/agent-cockpit/channel';
import { z } from 'zod';

/** An id: a room's, as a review's comment names it. */
const ROOM_ID = /^[a-z][a-z0-9-]{0,31}$/;

const room = z.object({
  id: z.string().regex(ROOM_ID),
  name: z.string().min(1).max(40),
  /** Square meters. */
  area: z.number().positive().max(200),
});

const floor = z.object({
  name: z.string().min(1).max(40),
  rooms: z.array(room).min(1).max(12),
});

/** The house model the agent publishes: a version of one house, its floors and their rooms. */
const houseModel = z
  .object({
    version: z.number().int().min(1),
    house: z.string().regex(/^[a-z0-9-]{1,40}$/),
    floors: z.array(floor).min(1).max(4),
  })
  .refine(
    (model) => {
      const ids = model.floors.flatMap((each) => each.rooms.map(({ id }) => id));
      return new Set(ids).size === ids.length;
    },
    { message: 'Each room’s id is used once', path: ['floors'] },
  );

/** What the agent says of a version it asks a review of. */
const reviewAsked = z.object({
  version: z.number().int().min(1),
  summary: z.string().min(1).max(500),
});

/**
 * A review of a version: approved, or comments on its rooms. The request's
 * answer, and the app's own check of a review given later: one schema, so
 * that both ways take the same answer.
 */
export const review = z
  .object({
    approved: z.boolean(),
    comments: z
      .array(z.object({ room: z.string().min(1).max(32), text: z.string().min(1).max(500) }))
      .max(48)
      .default([]),
  })
  .refine((answer) => answer.approved || answer.comments.length > 0, {
    message: 'Say what to change: a comment on one room at least',
    path: ['comments'],
  });

export const channel = defineChannel({
  publishModel: notice({
    description:
      'Publish the house model for the person to see, drawn as a plan. Call it after every version, before asking for a review.',
    input: houseModel,
  }),
  awaitReview: request({
    description:
      'Wait for the person’s review of a version you published. Returns { approved, comments }: when not approved, each comment names a room’s id and what to change.',
    input: reviewAsked,
    output: review,
  }),
  reviewRequested: notice({
    description:
      'Ask for a review of a version you published, to come later, then end your turn: the review arrives as a message.',
    input: reviewAsked,
  }),
});
