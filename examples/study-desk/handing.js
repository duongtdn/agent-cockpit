// The routes by which a page asks that work be handed to the agent: one per
// kind of work a person may ask for. There is none that takes a message's
// name, or whom it is for, from the page: what is handed to an agent is a
// prompt by another way, so the app decides it.

import { isCockpitError } from '@duongtdn/agent-cockpit';
import { exerciseOf } from './lesson.js';

/** What a route that hands work reads at most: more than the longest input the declaration takes. */
const HANDING = { bodyLimit: 8 * 1024 };

/**
 * Adds the routes to a part of the app's API that has checked who asks.
 *
 * @param api - The Fastify scope.
 * @param assign - `(request, message, input)`: hands the work to the agent
 * of whoever sent the request, and resolves with the assignment as handed.
 */
export function addHandingRoutes(api, assign) {
  api.post('/questions', HANDING, async (request, reply) => {
    const question = request.body?.question;
    return handedOrRefused(reply, assign(request, 'answer', { question }));
  });

  api.post('/checks', HANDING, async (request, reply) => {
    const exercise = exerciseOf(request.body?.exercise);
    if (exercise === undefined) {
      return reply
        .code(404)
        .send({ error: 'unknown-exercise', message: 'The app has no such exercise.' });
    }
    // The task is the app's own; the page gives the attempt alone.
    const input = { task: exercise.task, attempt: request.body.attempt };
    return handedOrRefused(reply, assign(request, 'check', input));
  });
}

/**
 * Answers with the assignment as handed, `taken` or `queued`, or with why
 * it was refused. Its result comes later, to those who follow it.
 */
async function handedOrRefused(reply, handing) {
  try {
    return await handing;
  } catch (error) {
    if (!isCockpitError(error)) throw error;
    switch (error.code) {
      case 'invalid-input':
        return reply.code(400).send({ error: error.code, issues: error.issues });
      case 'agent-absent':
      case 'line-full':
        return reply.code(409).send({ error: error.code, message: error.message });
      default:
        throw error;
    }
  }
}
