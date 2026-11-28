/** Settles promptly even when an upstream SDK ignores AbortSignal. */
export function withAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  return new Promise<T>((resolve, reject) => {
    const aborted = () => reject(signal.reason || new DOMException('Canceled', 'AbortError'))
    const cleanup = () => signal.removeEventListener('abort', aborted)
    signal.addEventListener('abort', aborted, { once: true })
    // Attach to the original promise even after cancellation to consume its eventual rejection.
    promise.then(value => { cleanup(); resolve(value) }, error => { cleanup(); reject(error) })
    if (signal.aborted) aborted()
  })
}
