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

// Observe briefly during an authorized dropdown interaction. The fallback tick
// also detects property changes and bounds the wait when the page is quiet.
export async function untilChanged<T>(root: Node, read: () => T | null, deadline: number, signal: AbortSignal): Promise<T | null> {
  let resume: (() => void) | undefined;
  const observer = new MutationObserver(() => resume?.());
  observer.observe(root, { subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: ['aria-busy', 'aria-expanded', 'aria-selected', 'aria-disabled', 'disabled', 'hidden', 'class', 'style'] });
  try {
    for (;;) {
      signal.throwIfAborted();
      const result = read();
      const remaining = deadline - performance.now();
      if (result !== null || remaining <= 0) return result;
      await new Promise<void>((resolve) => {
        const wake = () => {
          clearTimeout(timer);
          signal.removeEventListener('abort', wake);
          resume = undefined;
          resolve();
        };
        const timer = setTimeout(wake, Math.min(35, remaining));
        resume = wake;
        signal.addEventListener('abort', wake, { once: true });
      });
    }
  } finally { observer.disconnect(); }
}
