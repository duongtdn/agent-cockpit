// The houses: one item each, its name, its version and its plan.

import { drawPlan } from './house-plan.js';

/**
 * Shows the houses that have a model, in the order of their keys. A house's
 * item is drawn again only when its version changes.
 *
 * @param list - The list.
 * @param empty - What shows while there is no house.
 * @param houses - The page's houses: key → `{ model?, awaited? }`.
 */
export function showHouses(list, empty, houses) {
  const drawn = new Map([...list.children].map((item) => [item.dataset.key, item]));
  const items = [...houses]
    .filter(([, entry]) => entry.model !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, { model }]) => {
      const item = drawn.get(key);
      return item?.dataset.version === String(model.version) ? item : houseItem(key, model);
    });
  empty.hidden = items.length > 0;
  if (
    items.some((item, index) => list.children[index] !== item) ||
    list.children.length !== items.length
  ) {
    list.replaceChildren(...items);
  }
}

function houseItem(key, model) {
  const item = document.createElement('li');
  item.className = 'house';
  item.dataset.key = key;
  item.dataset.version = String(model.version);
  const title = document.createElement('h3');
  title.textContent = `${key} — version ${model.version}`;
  item.append(title, drawPlan(model));
  return item;
}
