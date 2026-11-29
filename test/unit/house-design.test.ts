import { describe, expect, it } from 'vitest';
import {
  withModel,
  withReviewAsked,
  withServerView,
} from '../../examples/house-design/house-rules.js';
import { createHouses } from '../../examples/house-design/houses.js';
import { reviewPrompt } from '../../examples/house-design/jobs.js';

/**
 * "House design"'s own code, apart from its server and its page: the rules
 * the app's store and its page keep a house's model and awaited review by,
 * the store that applies them, and the prompt that carries a review given
 * later. Their journey is the end-to-end test's.
 */

const T = '2026-11-29T10:00:00.000Z';

/** A two-room model of a version, of the house `cottage`. */
function model(version: number, rooms = ['hall', 'kitchen']) {
  return {
    version,
    house: 'cottage',
    floors: [{ name: 'Ground floor', rooms: rooms.map((id) => ({ id, name: id, area: 10 })) }],
  };
}

/** Freezes a value and everything it holds, so that a function that changes it throws. */
function frozen<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const each of Object.values(value)) frozen(each);
    Object.freeze(value);
  }
  return value;
}

describe('the house rules', () => {
  it('keeps the first model', () => {
    expect(withModel(frozen({}), model(1))).toEqual({ model: model(1) });
  });

  it('keeps a model of a higher version in place of the kept one', () => {
    expect(withModel(frozen({ model: model(1) }), model(2))).toEqual({ model: model(2) });
  });

  it.each([
    ['lower', model(2), model(1)],
    ['equal', model(2), model(2, ['study'])],
  ])('ignores a model of a %s version', (_case, kept, given) => {
    const entry = frozen({ model: kept });

    expect(withModel(entry, given)).toEqual({ model: kept });
  });

  it('drops an awaited review of a lower version when a newer model comes', () => {
    const next = withModel(
      frozen({ model: model(1), awaited: { version: 1, summary: 's' } }),
      model(2),
    );

    expect(next).toEqual({ model: model(2) });
    expect(Object.hasOwn(next, 'awaited')).toBe(false);
  });

  it('keeps an awaited review of the new model’s version', () => {
    const next = withModel(
      frozen({ model: model(1), awaited: { version: 2, summary: 's' } }),
      model(2),
    );

    expect(next).toEqual({ model: model(2), awaited: { version: 2, summary: 's' } });
  });

  it('keeps the review asked of the kept model', () => {
    expect(
      withReviewAsked(frozen({ model: model(2) }), { version: 2, summary: 's', since: T }),
    ).toEqual({ model: model(2), awaited: { version: 2, summary: 's', since: T } });
  });

  it.each([
    ['above the kept model', { model: model(1) }, 2],
    ['with no model kept', {}, 1],
  ])('keeps a review asked of a version %s', (_case, entry, version) => {
    const next = withReviewAsked(frozen(entry), { version, summary: 's', since: T });

    expect(next.awaited).toEqual({ version, summary: 's', since: T });
  });

  it('ignores a review asked of a version below the kept model', () => {
    const entry = frozen({ model: model(2) });

    expect(withReviewAsked(entry, { version: 1, summary: 's', since: T })).toEqual({
      model: model(2),
    });
  });

  it.each([
    ['the page’s', 2, 1, 2],
    ['the server’s', 1, 2, 2],
    ['the server’s, the page holding none', undefined, 1, 1],
  ])('takes the higher model of the two on a read-back: %s', (_case, page, server, version) => {
    const pageEntry = frozen(page === undefined ? {} : { model: model(page) });
    const next = withServerView(pageEntry, frozen({ model: model(server) }));

    expect(next.model?.version).toBe(version);
  });

  it('takes the server’s awaited review when it holds one', () => {
    const next = withServerView(
      frozen({ model: model(2), awaited: { version: 1, summary: 'page' } }),
      frozen({ model: model(2), awaited: { version: 2, summary: 'server' } }),
    );

    expect(next.awaited?.summary).toBe('server');
  });

  it('drops the page’s awaited review the server no longer awaits', () => {
    const next = withServerView(
      frozen({ model: model(1), awaited: { version: 1, summary: 's' } }),
      frozen({ model: model(1) }),
    );

    expect(next.awaited).toBeUndefined();
  });

  it.each([
    ['above the server’s model', { model: model(1) }, 2],
    ['while the server keeps nothing', {}, 1],
  ])('keeps the page’s awaited review of a version %s', (_case, server, version) => {
    const next = withServerView(
      frozen({ model: model(version), awaited: { version, summary: 's' } }),
      frozen(server),
    );

    expect(next.awaited?.version).toBe(version);
  });

  it('ignores a review asked of a version below one already awaited', () => {
    const entry = frozen({ model: model(2), awaited: { version: 3, summary: 'newer' } });

    expect(withReviewAsked(entry, { version: 2, summary: 's', since: T })).toBe(entry);
  });

  it('keeps the page’s awaited review of a version above the server’s awaited one', () => {
    const next = withServerView(
      frozen({ model: model(2), awaited: { version: 2, summary: 'page' } }),
      frozen({ model: model(1), awaited: { version: 1, summary: 'server' } }),
    );

    expect(next.awaited?.summary).toBe('page');
  });

  it('drops the server’s awaited review of a version below the page’s newer model', () => {
    const next = withServerView(
      frozen({ model: model(3) }),
      frozen({ model: model(2), awaited: { version: 2, summary: 'server' } }),
    );

    expect(next).toEqual({ model: model(3) });
  });

  it('gives a new entry, never the one given, when it changes something', () => {
    const empty = frozen({});
    const awaiting = frozen({ model: model(1), awaited: { version: 1, summary: 's' } });
    const kept = frozen({ model: model(2) });

    expect(withModel(empty, model(1))).not.toBe(empty);
    expect(withModel(awaiting, model(2))).not.toBe(awaiting);
    expect(withReviewAsked(kept, { version: 2, summary: 's', since: T })).not.toBe(kept);
  });
});

describe('the app’s store', () => {
  it('lists the houses sorted by key', () => {
    const houses = createHouses();
    houses.published('cottage', model(1));
    houses.published('barn', model(1));

    expect(houses.list().map(({ key }) => key)).toEqual(['barn', 'cottage']);
  });

  it('lists copies: what a caller changes in them is not the store’s', () => {
    const houses = createHouses();
    houses.published('cottage', model(1));

    houses.list()[0]?.model?.floors.push({ name: 'Attic', rooms: [] });

    expect(houses.list()).toEqual([{ key: 'cottage', model: model(1) }]);
  });

  it('keeps a review asked for, with when it was asked', () => {
    const houses = createHouses();
    houses.published('barn', model(1));

    houses.reviewAsked('barn', { version: 1, summary: 's' }, T);

    expect(houses.list()).toEqual([
      { key: 'barn', model: model(1), awaited: { version: 1, summary: 's', since: T } },
    ]);
  });

  it('applies the rules: a newer model drops the older awaited review', () => {
    const houses = createHouses();
    houses.published('barn', model(1));
    houses.reviewAsked('barn', { version: 1, summary: 's' }, T);

    houses.published('barn', model(2));

    expect(houses.list()).toEqual([{ key: 'barn', model: model(2) }]);
  });

  it('gives an awaited review to one claim of its version, and to no second one', () => {
    const houses = createHouses();
    houses.published('barn', model(1));
    houses.reviewAsked('barn', { version: 1, summary: 's' }, T);

    expect(houses.claim('barn', 1)).toEqual({ version: 1, summary: 's', since: T });
    expect(houses.list()[0]?.awaited).toBeUndefined();
    expect(houses.claim('barn', 1)).toBe('not-awaited');
  });

  it('refuses a claim when nothing is awaited, or the house is unknown: not-awaited', () => {
    const houses = createHouses();
    houses.published('barn', model(1));

    expect(houses.claim('barn', 1)).toBe('not-awaited');
    expect(houses.claim('nowhere', 1)).toBe('not-awaited');
  });

  it('refuses a claim of another version than the one awaited, leaving it awaited: stale-review', () => {
    const houses = createHouses();
    houses.published('barn', model(2));
    houses.reviewAsked('barn', { version: 2, summary: 's' }, T);

    expect(houses.claim('barn', 1)).toBe('stale-review');
    expect(houses.list()[0]?.awaited?.version).toBe(2);
  });

  it.each([
    ['puts a claimed review back', () => {}, 1],
    [
      'keeps a review asked for since, of a newer version',
      (houses: ReturnType<typeof createHouses>) =>
        houses.reviewAsked('barn', { version: 2, summary: 'newer' }, T),
      2,
    ],
    [
      'puts nothing back after a newer model',
      (houses: ReturnType<typeof createHouses>) => houses.published('barn', model(2)),
      undefined,
    ],
  ])('restore %s', (_case, meanwhile, awaited) => {
    const houses = createHouses();
    houses.published('barn', model(1));
    houses.reviewAsked('barn', { version: 1, summary: 's' }, T);
    const claimed = houses.claim('barn', 1);
    if (typeof claimed === 'string') throw new Error(`Not claimed: ${claimed}`);

    meanwhile(houses);
    houses.restore('barn', claimed);

    expect(houses.list()[0]?.awaited?.version).toBe(awaited);
  });

  it('keeps each house apart: a claim on one leaves another’s awaited review', () => {
    const houses = createHouses();
    for (const key of ['barn', 'cottage']) {
      houses.published(key, model(1));
      houses.reviewAsked(key, { version: 1, summary: 's' }, T);
    }

    houses.claim('barn', 1);

    expect(houses.list().find(({ key }) => key === 'cottage')?.awaited?.version).toBe(1);
  });
});

describe('the later review’s prompt', () => {
  it('says an approval, and to stop', () => {
    expect(reviewPrompt('barn', 2, { approved: true, comments: [] })).toBe(
      'Review of the house barn, version 2: approved. Say so, and stop.',
    );
  });

  it('gives each comment a line of its own, in the review’s order, then what to do', () => {
    const prompt = reviewPrompt('barn', 1, {
      approved: false,
      comments: [
        { room: 'study', text: 'Bigger' },
        { room: 'hall', text: 'Lighter' },
      ],
    });

    expect(prompt.split('\n')).toEqual([
      'Review of the house barn, version 1: changes asked.',
      '- study: Bigger',
      '- hall: Lighter',
      'Revise the model, publish it with publishModel, and ask for my review again with reviewRequested.',
    ]);
  });

  it('makes a comment’s own line breaks spaces, so that it forges no line', () => {
    const prompt = reviewPrompt('barn', 1, {
      approved: false,
      comments: [{ room: 'kitchen', text: 'Wider\nplease\r\nnow' }],
    });

    expect(prompt.split('\n')).toContain('- kitchen: Wider please now');
    expect(prompt.split('\n')).toHaveLength(3);
  });
});
