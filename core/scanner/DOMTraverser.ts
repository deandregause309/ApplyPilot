import { boundarySelector } from './SelectorGenerator';

type Root = Document | ShadowRoot;
export interface WalkRoot { root: Root; frameId: string; shadowPath: string[]; boundary: Element | null }
export interface FrameBoundary { frame: HTMLIFrameElement; parent: WalkRoot; id: string; accessible: boolean }
export const maxElements = 24_000;

export function traverse(document: Document, idFor: (element: Element) => string, visit: (element: Element, owner: WalkRoot) => void) {
  const owner: WalkRoot = { root: document, frameId: 'main', shadowPath: [], boundary: null };
  const roots: WalkRoot[] = [owner];
  const frames: FrameBoundary[] = [];
  const visited = new Set<Root>([document]);
  const stack = [...document.children].reverse().map((element) => ({ element, owner }));
  let count = 0;
  let truncated = false;

  while (stack.length && count < maxElements) {
    const next = stack.pop();
    if (!next) break;
    const { element, owner } = next;
    count++;
    if (element.matches('script,style,template,noscript,svg,[data-applypilot-ui]')) continue;
    visit(element, owner);

    const addRoot = (root: Root, nextOwner: WalkRoot) => {
      if (visited.has(root)) return;
      if (roots.length >= 64) {
        truncated = true;
        return;
      }
      roots.push(nextOwner);
      visited.add(root);
      for (const child of [...root.children].reverse()) stack.push({ element: child, owner: nextOwner });
    };

    for (const child of [...element.children].reverse()) stack.push({ element: child, owner });
    if (element.shadowRoot) {
      addRoot(element.shadowRoot, { ...owner, root: element.shadowRoot, shadowPath: [...owner.shadowPath, boundarySelector(element)] });
    }
    if (element.localName === 'iframe') {
      const frame = element as HTMLIFrameElement;
      let inner: Document | null = null;
      try { inner = frame.contentDocument; } catch { /* Chrome enforces same-origin access. */ }
      const id = idFor(frame);
      const accessible = Boolean(inner?.documentElement && (roots.length < 64 || (inner && visited.has(inner))));
      frames.push({ frame, parent: owner, id, accessible });
      if (inner && accessible) addRoot(inner, { root: inner, frameId: id, shadowPath: [], boundary: frame });
      if (roots.length >= 64) truncated = true;
    }
  }
  return { roots, frames, truncated: truncated || stack.length > 0 };
}
