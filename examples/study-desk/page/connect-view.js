// How a user connects their own Claude Code: the token, shown once, and the
// commands to copy. What each does is said in `hosted.html`.

/** What puts the agent to work, once a session: Claude Code waits for its person's word. */
const SENTENCE = 'Call next_assignment and keep the loop going.';

const byId = (id) => document.getElementById(id);

/**
 * Draws the commands, and the token's buttons.
 *
 * @param options - `setup`, what `claudeCodeSetup` gave the server;
 * `hasToken`, whether the user has one now; `askApp(path, init)`, a `fetch`
 * of the app's own routes.
 */
export function createConnectView({ setup, hasToken, askApp }) {
  const { tokenFile, commands } = setup;
  showToCopy(byId('keep-token'), commands.keepToken);
  showToCopy(byId('add-entry'), commands.addEntry);
  showToCopy(byId('start'), commands.start);
  showToCopy(byId('sentence'), SENTENCE);
  showToCopy(byId('remove-entry'), commands.removeEntry);
  showToCopy(byId('forget-token'), commands.forgetToken);
  for (const place of document.querySelectorAll('.token-file')) place.textContent = tokenFile;

  drawToken(hasToken);
  onClick('make-token', async () => {
    const { token } = await changeToken('POST');
    drawToken(true, token);
  });
  onClick('take-back', async () => {
    await changeToken('DELETE');
    drawToken(false);
  });

  async function changeToken(method) {
    const answer = await askApp('/api/token', { method });
    if (!answer.ok) throw new Error(`The app answered ${answer.status}: try again.`);
    return answer.status === 204 ? undefined : answer.json();
  }
}

/** Draws whether there is a token; the token itself is given only as it was just made. */
function drawToken(hasToken, token) {
  byId('make-token').textContent = hasToken ? 'Make a new token' : 'Make a token';
  byId('take-back').hidden = !hasToken;
  byId('new-token').hidden = !hasToken;
  byId('token').hidden = token === undefined;
  if (token === undefined) byId('token').replaceChildren();
  else showToCopy(byId('token'), token);
}

/** Does what a button is for; why it could not is said beside it. */
function onClick(id, act) {
  byId(id).addEventListener('click', async () => {
    const refusal = byId('token-refusal');
    refusal.textContent = '';
    try {
      await act();
    } catch (error) {
      refusal.textContent = error.message;
    }
  });
}

/** Shows a text as it is to be pasted, with a button that copies it. */
function showToCopy(place, text) {
  const code = document.createElement('code');
  code.textContent = text;
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Copy';
  button.addEventListener('click', async () => {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied';
    setTimeout(() => {
      button.textContent = 'Copy';
    }, 2000);
  });
  place.className = 'to-copy';
  place.replaceChildren(code, button);
}
