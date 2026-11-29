// The reviews: a panel per request the agent waits on (answered through
// the channel), a panel per review it asked for later (sent through the
// app's route), and the requests settled since the page opened.

import { explain } from './explain.js';
import { drawPlan } from './house-plan.js';
import { reviewForm } from './review-form.js';

/** What a settlement means, by what settled it. */
const SETTLED_BY = {
  app: 'answered on the page',
  cancelled: 'the agent no longer waits: stopped, or its session ended',
};

/**
 * Creates the reviews' view.
 *
 * @param elements - `list` (the panels), `empty`, `settled` (the settled list), `noSettled`.
 * @param houses - The page's houses: key → `{ model?, awaited? }`, read at each draw.
 * @param actions - `respond(id, review)` answers a request; `sendLater(key,
 * version, review)` sends a later review (rejecting with the words to show);
 * `say(words)` tells the person something outside a panel.
 * @returns `requested` and `settled`, for `client.channel.follow`, and `draw`.
 */
export function createReviewsView(elements, houses, actions) {
  /** The pending requests, by id. */
  const requests = new Map();

  function draw() {
    const drawn = new Map([...elements.list.children].map((panel) => [panel.dataset.panel, panel]));
    const panels = wantedPanels().map((wanted) => {
      const panel = drawn.get(wanted.identity);
      const stillGood = panel !== undefined && (panel.dataset.drawn === 'model' || !wanted.model);
      return stillGood ? panel : panelOf(wanted);
    });
    elements.empty.hidden = panels.length > 0;
    const children = [...elements.list.children];
    if (panels.length !== children.length || panels.some((panel, at) => children[at] !== panel)) {
      elements.list.replaceChildren(...panels);
    }
  }

  /** Every panel there should be: the requests', then the later reviews', each with its model when the page has that version. */
  function wantedPanels() {
    const modelOf = (key, version) => {
      const model = houses.get(key)?.model;
      return model?.version === version ? model : undefined;
    };
    const now = [...requests.values()].map((request) => {
      const key = request.session?.key ?? '';
      const { version, summary } = request.input;
      return {
        identity: `now:${request.id}`,
        kind: 'now',
        id: request.id,
        key,
        version,
        summary,
        model: modelOf(key, version),
      };
    });
    const later = [...houses]
      .filter(([, entry]) => entry.awaited !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, { awaited }]) => ({
        identity: `later:${key}:${awaited.version}`,
        kind: 'later',
        key,
        version: awaited.version,
        summary: awaited.summary,
        model: modelOf(key, awaited.version),
      }));
    return [...now, ...later];
  }

  function panelOf(wanted) {
    const panel = document.createElement('li');
    panel.className = 'review';
    panel.dataset.panel = wanted.identity;
    panel.dataset.kind = wanted.kind;
    panel.dataset.key = wanted.key;
    panel.dataset.version = String(wanted.version);
    if (wanted.id !== undefined) panel.dataset.id = wanted.id;
    const title = document.createElement('h3');
    title.textContent = `${wanted.key} — version ${wanted.version}${wanted.kind === 'later' ? ' (review later)' : ''}`;
    const summary = document.createElement('p');
    summary.className = 'summary';
    summary.textContent = wanted.summary;
    panel.append(title, summary);
    if (wanted.model === undefined) {
      // A reloaded page may be given the request before its model is read back.
      const waiting = document.createElement('p');
      waiting.className = 'waiting';
      waiting.textContent = `Waiting for version ${wanted.version}'s model…`;
      panel.append(waiting);
      return panel;
    }
    panel.dataset.drawn = 'model';
    const send =
      wanted.kind === 'now'
        ? (review) => answer(wanted.id, review)
        : (review) => actions.sendLater(wanted.key, wanted.version, review);
    panel.append(drawPlan(wanted.model), reviewForm(wanted.model, send));
    return panel;
  }

  /**
   * Answers a request. Its panel closes when its settlement comes, whatever
   * settled it; a refused answer keeps it, saying why.
   */
  async function answer(id, review) {
    try {
      await actions.respond(id, review);
    } catch (error) {
      // Settled already, by another page or by the agent: its settlement closes the panel.
      if (error.code === 'already-settled') return;
      if (error.code === 'unknown-id') {
        requests.delete(id);
        draw();
        actions.say('This review is no longer waited on.');
        return;
      }
      throw new Error(explain(error));
    }
  }

  function requested(request) {
    requests.set(request.id, request);
    draw();
  }

  function settled(settlement) {
    const request = requests.get(settlement.id);
    requests.delete(settlement.id);
    elements.settled.append(settledItem(settlement, request));
    elements.noSettled.hidden = true;
    draw();
  }

  return { requested, settled, draw };
}

function settledItem(settlement, request) {
  const item = document.createElement('li');
  item.dataset.id = settlement.id;
  const what =
    request === undefined
      ? 'a review'
      : `house ${request.session?.key}, version ${request.input.version}`;
  const by = document.createElement('span');
  by.className = 'by';
  by.textContent = settlement.by;
  const meaning = SETTLED_BY[settlement.by];
  item.append(`${what}: settled by `, by, meaning === undefined ? '' : ` (${meaning})`);
  return item;
}
