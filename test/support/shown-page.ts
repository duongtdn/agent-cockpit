import { vi } from 'vitest';
import { openPage } from './browser-page.ts';

/** A browser page that may be looked at: shown, hidden, and given the focus. */
export interface ShownPage {
  /** Whether it is shown now. */
  readonly isShown: boolean;
  /** How many listeners the document and the window have. */
  readonly listeners: number;
  /** Becomes visible, as its tab is chosen: one event of the document's. */
  shows(): void;
  /** Is hidden, as another tab is chosen. */
  hides(): void;
  /** Its window gets the focus: one event of the window's. */
  focuses(): void;
}

/** An event target that knows how many listeners it has. */
class CountedTarget extends EventTarget {
  readonly #listeners = new Map<string, Set<unknown>>();

  get listeners(): number {
    return [...this.#listeners.values()].reduce((sum, { size }) => sum + size, 0);
  }

  override addEventListener(...given: Parameters<EventTarget['addEventListener']>): void {
    super.addEventListener(...given);
    const [type, listener] = given;
    this.#listeners.set(type, (this.#listeners.get(type) ?? new Set()).add(listener));
  }

  override removeEventListener(...given: Parameters<EventTarget['removeEventListener']>): void {
    super.removeEventListener(...given);
    const [type, listener] = given;
    this.#listeners.get(type)?.delete(listener);
  }
}

/** A page's own `document` and `window`, as far as it is looked at through them. */
export interface ShownTargets {
  readonly page: ShownPage;
  readonly document: EventTarget & { readonly visibilityState: DocumentVisibilityState };
  readonly window: EventTarget;
}

/** Makes the `document` and the `window` of a page: shown. */
export function shownTargets(): ShownTargets {
  let isShown = true;
  const window = new CountedTarget();
  const document = Object.defineProperties(new CountedTarget(), {
    visibilityState: { get: () => (isShown ? 'visible' : 'hidden') },
    hidden: { get: () => !isShown },
  }) as CountedTarget & { readonly visibilityState: DocumentVisibilityState };
  const becomes = (shown: boolean): void => {
    isShown = shown;
    document.dispatchEvent(new Event('visibilitychange'));
  };
  const page: ShownPage = {
    get isShown() {
      return isShown;
    },
    get listeners() {
      return window.listeners + document.listeners;
    },
    shows: () => becomes(true),
    hides: () => becomes(false),
    focuses: () => void window.dispatchEvent(new Event('focus')),
  };
  return { page, document, window };
}

/**
 * Opens a page as `openPage` does, with a `document` and a `window` too: shown, its
 * window without the focus's event. `vi.unstubAllGlobals()` closes it.
 *
 * @param address - The page's URL.
 * @param without - What it has none of, as a worker has no document: nothing by default.
 */
export function openShownPage(
  address: string,
  without: readonly ('document' | 'window')[] = [],
): ShownPage {
  openPage(address);
  const { page, document, window } = shownTargets();
  // The window's own methods, by its name or by none.
  vi.stubGlobal('addEventListener', window.addEventListener.bind(window));
  vi.stubGlobal('removeEventListener', window.removeEventListener.bind(window));
  if (!without.includes('window')) vi.stubGlobal('window', window);
  if (!without.includes('document')) vi.stubGlobal('document', document);
  return page;
}
