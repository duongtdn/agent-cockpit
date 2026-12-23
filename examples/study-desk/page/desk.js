// The desk itself, on either page of the app's: the forms, which ask the
// app's own routes to hand work to the agent, and the line, which shows
// what becomes of it.

import { TODAYS_EXERCISE } from './lesson.js';
import { createLineView } from './line-view.js';
import { createWork, isOpen } from './work.js';

/** The longest the page waits to read the results back again, in seconds. */
const LONGEST_WAIT = 30;

const byId = (id) => document.getElementById(id);

/**
 * Draws the desk, and follows its work.
 *
 * @param options - `client`: the cockpit's, whose `channel` it follows;
 * `askApp(path, init)`: a `fetch` of the app's own routes, with what proves
 * to them who asks; `refusals`: the words for a refusal, by its code, where the
 * page has better ones than the cockpit's.
 * @returns `readBack()`, to call each time the page is connected.
 */
export function createDesk({ client, askApp, refusals = {} }) {
  // The line: the open assignments come from the cockpit, first as they
  // stand, then at each change; what settled before this page could be told
  // comes from the app's store.
  const work = createWork();
  const line = createLineView(
    { line: byId('line'), empty: byId('nothing-handed'), otherQuestions: byId('other-questions') },
    { cancel, reply: (id, answer) => client.channel.respond(id, answer) },
  );

  function told(assignment) {
    work.told(assignment);
    line.draw(work.list());
  }

  client.channel.followAssignments('answer', told);
  client.channel.followAssignments('check', told);
  client.channel.follow('clarify', line.asked, line.settled);

  /** Cancels an assignment. The row changes when the cockpit tells of it, as at any other change. */
  async function cancel(id) {
    const { action } = await client.channel.cancel(id);
    // It settled before the page was told: the app's store says how.
    if (action === 'nothing-to-cancel') void readBack();
  }

  let readings = 0;

  /**
   * Reads what settled back from the app's store, trying again after a
   * failure until it goes through, or a newer reading begins.
   */
  async function readBack() {
    readings += 1;
    const reading = readings;
    const problem = byId('read-back');
    for (let wait = 1; reading === readings; wait = Math.min(2 * wait, LONGEST_WAIT)) {
      try {
        for (const assignment of await settledInTheStore()) work.told(assignment);
        line.draw(work.list());
        problem.hidden = true;
        return;
      } catch (error) {
        if (reading !== readings) return;
        problem.textContent = `The results could not be read back (${error.message}): the page tries again in ${wait} s.`;
        problem.hidden = false;
      }
      await new Promise((resolve) => setTimeout(resolve, wait * 1000));
    }
  }

  /**
   * The store's settled records. Its open ones are left out: they may be
   * older than what the cockpit told since, and it alone says what is open.
   */
  async function settledInTheStore() {
    const answer = await askApp('/api/work');
    if (!answer.ok) throw new Error(`status ${answer.status}`);
    return (await answer.json()).filter((assignment) => !isOpen(assignment));
  }

  byId('task').textContent = TODAYS_EXERCISE.task;
  handOnSubmit(byId('ask'), 'question', (question) => post('/api/questions', { question }));
  handOnSubmit(byId('check'), 'attempt', (attempt) =>
    post('/api/checks', { exercise: TODAYS_EXERCISE.id, attempt }),
  );

  /** Posts to a route of the app's that hands work; rejects with the words to show when it refuses. */
  async function post(route, body) {
    const answer = await askApp(route, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (answer.ok) return;
    if (answer.status === 413) throw new Error('This is too long.');
    const { error, message, issues } = await answer.json().catch(() => ({}));
    if (Object.hasOwn(refusals, error)) throw new Error(refusals[error]);
    const why = issues?.map((issue) => issue.message).join(' ') ?? message;
    throw new Error(`${error ?? answer.status}: ${why ?? 'the app refused it.'}`);
  }

  return { readBack };
}

/**
 * Hands what a form's field holds when it is submitted. The field is
 * emptied at once, for the next one, never when the answer comes: that
 * would erase what is typed meanwhile. A refused text is put back, unless
 * another was begun.
 */
function handOnSubmit(form, fieldName, hand) {
  const field = form.elements.namedItem(fieldName);
  const refusal = form.querySelector('.refusal');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const text = field.value;
    field.value = '';
    refusal.textContent = '';
    try {
      await hand(text);
    } catch (error) {
      refusal.textContent = error.message;
      if (field.value === '') field.value = text;
    }
  });
}
