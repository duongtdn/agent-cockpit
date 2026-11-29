// The review form of one model, for both kinds of panel: a comment per
// room, Approve, Send comments, and the line that says why a review was
// refused.

/**
 * Makes the form. Its buttons are disabled while a review is being sent,
 * and enabled again when it is refused.
 *
 * @param model - The model reviewed: a field per room.
 * @param send - Sends a review (`{ approved, comments }`); its promise
 * rejects with the words to show when the panel stays.
 * @returns The form's element.
 */
export function reviewForm(model, send) {
  const form = document.createElement('form');
  form.className = 'review-form';
  const rooms = model.floors.flatMap((floor) => floor.rooms);
  for (const room of rooms) {
    const label = document.createElement('label');
    label.textContent = `Comment on ${room.name} `;
    const field = document.createElement('input');
    field.name = room.id;
    field.autocomplete = 'off';
    label.append(field);
    form.append(label);
  }
  const approve = button('Approve');
  const comment = button('Send comments');
  const refusal = document.createElement('p');
  refusal.className = 'refusal';
  form.append(approve, comment, refusal);

  async function sending(review) {
    approve.disabled = true;
    comment.disabled = true;
    refusal.textContent = '';
    try {
      await send(review);
    } catch (error) {
      refusal.textContent = error.message;
      approve.disabled = false;
      comment.disabled = false;
    }
  }

  approve.addEventListener('click', () => sending({ approved: true, comments: [] }));
  comment.addEventListener('click', () => {
    const comments = rooms
      .map((room) => ({ room: room.id, text: form.elements.namedItem(room.id).value.trim() }))
      .filter(({ text }) => text !== '');
    sending({ approved: false, comments });
  });
  form.addEventListener('submit', (event) => event.preventDefault());
  return form;
}

function button(text) {
  const made = document.createElement('button');
  made.type = 'button';
  made.textContent = text;
  return made;
}
