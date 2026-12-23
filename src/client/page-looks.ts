/** What a page is told of the person who looks at it, or not. */
export interface PageLooks {
  /** It became visible, or its window has the focus: one return to a tab may give both. */
  looked(): void;
  /** It was hidden. */
  left(): void;
}

/**
 * Tells as a page is looked at. Where there is no `document` or no `window`,
 * as in a worker or on a server, nothing is ever told.
 *
 * @param looks - See {@link PageLooks}.
 * @returns A function that stops telling it.
 */
export function watchLooks({ looked, left }: PageLooks): () => void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return () => {};
  const changed = (): void => {
    if (isShown()) looked();
    else left();
  };
  document.addEventListener('visibilitychange', changed);
  window.addEventListener('focus', looked);
  return () => {
    document.removeEventListener('visibilitychange', changed);
    window.removeEventListener('focus', looked);
  };
}

/** Whether the page is visible. */
export function isShown(): boolean {
  return document.visibilityState === 'visible';
}
