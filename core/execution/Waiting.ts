export function wait(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });
}

export async function until<T>(read: () => T | null, deadline: number, signal: AbortSignal): Promise<T | null> {
  for (;;) {
    signal.throwIfAborted();
    const result = read();
    if (result !== null || performance.now() >= deadline) return result;
    await wait(Math.min(35, Math.max(0, deadline - performance.now())), signal);
  }
}
