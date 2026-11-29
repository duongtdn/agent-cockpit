// A house's model drawn as a plan: a row per floor, a box per room, each
// as wide as its area makes it within its floor.

/**
 * Draws a model. Its words are the agent's, so they are set as text, never
 * as markup.
 *
 * @param model - The model, as the channel's `publishModel` gives it.
 * @returns The plan's element.
 */
export function drawPlan(model) {
  const plan = element('div', 'plan');
  for (const floor of model.floors) {
    const row = element('div', 'floor');
    const rooms = element('div', 'rooms');
    for (const room of floor.rooms) {
      const box = element('div', 'room');
      box.dataset.room = room.id;
      box.style.flexGrow = String(room.area);
      box.append(element('span', 'name', room.name), element('span', 'area', `${room.area} m²`));
      rooms.append(box);
    }
    row.append(element('h4', undefined, floor.name), rooms);
    plan.append(row);
  }
  return plan;
}

function element(tag, className, text) {
  const made = document.createElement(tag);
  if (className !== undefined) made.className = className;
  if (text !== undefined) made.textContent = text;
  return made;
}
