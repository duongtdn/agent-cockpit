// The app's own content: its exercises. The server hands the agent an
// exercise's task from here, never one a page sent.

const EXERCISES = [{ id: 'palindrome', task: 'Write a palindrome of five letters or more.' }];

/** The exercise the page offers. */
export const TODAYS_EXERCISE = EXERCISES[0];

/**
 * Finds an exercise.
 *
 * @param id - The id a page sent: anything.
 * @returns The exercise; `undefined` for an id the app does not have.
 */
export function exerciseOf(id) {
  return EXERCISES.find((exercise) => exercise.id === id);
}
