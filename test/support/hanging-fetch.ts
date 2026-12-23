/**
 * A `fetch` that hangs until its request is given up, as a browser's does
 * behind a server or a proxy that goes silent.
 *
 * @param isAnswered - Whether an answer comes, a refusal, whose body never ends;
 * else none does.
 */
export function hangingFetch(isAnswered: boolean): typeof fetch {
  return (_url, init) => {
    const signal = init?.signal;
    if (!isAnswered) {
      return new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason));
      });
    }
    return Promise.resolve(new Response(unendingBody(signal), { status: 403 }));
  };
}

/** A body that never ends, and breaks off once its request is given up. */
export function unendingBody(signal: AbortSignal | null | undefined): ReadableStream {
  return new ReadableStream({
    start: (body) => signal?.addEventListener('abort', () => body.error(signal.reason)),
  });
}
