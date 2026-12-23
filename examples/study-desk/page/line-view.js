// The line: a row per assignment the app handed, with what became of it,
// and under it what the agent asks the person while it works on it. A row
// and a question are each made once, then changed in place, so that a
// reply half typed stays as it is while the line moves.

import { explain } from './explain.js';
import { isOpen } from './work.js';

/**
 * Creates the line's view.
 *
 * @param elements - `line` (the rows' list), `empty` (what shows while there
 * is none), `otherQuestions` (where a question of no row's goes).
 * @param actions - `cancel(id)` cancels an assignment; `reply(id, answer)`
 * answers a question of the agent's. Each rejects with why it was refused.
 * @returns `draw(assignments)`, every one in the order to show; `asked` and
 * `settled`, for `client.channel.follow`.
 */
export function createLineView(elements, actions) {
  /** The rows, by their assignment's id. */
  const rows = new Map();
  /** The agent's open questions, by their request's id: the element, and the assignment it was asked in. */
  const questions = new Map();

  function draw(assignments) {
    elements.empty.hidden = assignments.length > 0;
    assignments.forEach((assignment, at) => {
      const row = rowOf(assignment);
      row.show(assignment);
      // Only a new row is put in: moving one would take the focus off a reply being typed in it.
      const there = elements.line.children[at];
      if (there !== row.element) elements.line.insertBefore(row.element, there ?? null);
    });
    placeQuestions();
  }

  function rowOf(assignment) {
    const { id } = assignment;
    const row = rows.get(id) ?? createRow(assignment, () => actions.cancel(id));
    rows.set(id, row);
    return row;
  }

  /** Puts each question under the row of the assignment it was asked in, or after the line. */
  function placeQuestions() {
    for (const { element, assignment } of questions.values()) {
      const home = rows.get(assignment)?.element ?? elements.otherQuestions;
      if (element.parentElement !== home) home.append(element);
    }
  }

  return {
    draw,
    asked(request) {
      questions.set(request.id, {
        element: questionOf(request, (answer) => actions.reply(request.id, answer)),
        assignment: request.assignment,
      });
      placeQuestions();
    },
    /** Takes a question away once it is settled, whatever settled it. */
    settled({ id }) {
      questions.get(id)?.element.remove();
      questions.delete(id);
    },
  };
}

/** The row of an assignment: `element`, and `show(assignment)` for each record of it. */
function createRow({ id, message, input }, cancel) {
  const element = document.createElement('li');
  element.dataset.id = id;
  const state = textOf('span', 'state');
  const output = textOf('span', 'output');
  const button = buttonOf('Cancel');
  const refusal = textOf('p', 'refusal');
  element.append(
    textOf('span', 'message', message),
    ` "${input.question ?? input.attempt}" `,
    state,
    output,
    ' ',
    button,
    refusal,
  );

  button.addEventListener('click', async () => {
    refusal.textContent = '';
    try {
      await cancel();
    } catch (error) {
      refusal.textContent = explain(error);
    }
  });

  return {
    element,
    show(assignment) {
      element.dataset.state = assignment.state;
      if (assignment.state === 'queued') element.dataset.place = assignment.place;
      else delete element.dataset.place;
      // As text, never as markup: what the agent returned is not the app's.
      const outcome = outcomeOf(assignment);
      state.textContent = stateOf(assignment) + (outcome === '' ? '' : ' — ');
      output.textContent = outcome;
      button.hidden = !isOpen(assignment);
      // Why a cancel was refused says nothing of a row that has settled since.
      if (!isOpen(assignment)) refusal.textContent = '';
    },
  };
}

function stateOf({ state, place }) {
  return state === 'queued' ? `queued, place ${place}` : state;
}

/** What came of an assignment, in words: its result, by its message, or why the agent could not do it. */
function outcomeOf({ state, message, output, reason }) {
  if (state === 'failed') return reason;
  if (state !== 'done') return '';
  if (message === 'check') return `${output.passed ? 'passed' : 'not passed'}: ${output.note}`;
  return output.answer;
}

/** The panel of a question the agent asks, with the form that replies to it. */
function questionOf(request, reply) {
  const panel = document.createElement('div');
  panel.className = 'agent-question';
  const form = document.createElement('form');
  const label = textOf('label', 'reply', 'Your reply');
  const field = document.createElement('input');
  field.autocomplete = 'off';
  label.append(field);
  const send = buttonOf('Reply');
  send.type = 'submit';
  const refusal = textOf('p', 'refusal');
  form.append(label, send, refusal);
  panel.append(textOf('p', 'asked', `The agent asks: ${request.input.question}`), form);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    refusal.textContent = '';
    try {
      await reply({ reply: field.value });
    } catch (error) {
      // Replied to on another page, or let go by the agent: its settlement takes the panel away.
      if (error.code !== 'already-settled') refusal.textContent = explain(error);
    }
  });
  return panel;
}

function textOf(tag, name, text = '') {
  const element = document.createElement(tag);
  element.className = name;
  element.textContent = text;
  return element;
}

function buttonOf(text) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = text;
  return button;
}
