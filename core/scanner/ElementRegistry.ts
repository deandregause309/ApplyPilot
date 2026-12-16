import { browserId } from '../../lib/browser-id';
export function createElementRegistry() {
  const ids = new WeakMap<Element, string>();
  const groupIds = new WeakMap<Element, Map<string, string>>();
  let currentTargets = new Map<string, Element>();

  function idFor(element: Element) {
    let id = ids.get(element);
    if (!id) {
      id = browserId();
      ids.set(element, id);
    }
    return id;
  }

  function groupId(owner: Element, key: string) {
    let keys = groupIds.get(owner);
    if (!keys) {
      keys = new Map();
      groupIds.set(owner, keys);
    }
    let id = keys.get(key);
    if (!id) {
      id = browserId();
      keys.set(key, id);
    }
    return id;
  }

  return {
    idFor,
    reuseId(element: Element, id: string) { ids.set(element, id); },
    groupId,
    replaceTargets(targets: Map<string, Element>) { currentTargets = targets; },
    clear() { currentTargets.clear(); },
    resolve(id: string) {
      const element = currentTargets.get(id);
      if (!element?.isConnected) return null;
      let document = element.ownerDocument;
      while (document.defaultView?.frameElement) {
        const frame = document.defaultView.frameElement as HTMLIFrameElement;
        if (!frame.isConnected || frame.contentDocument !== document) return null;
        document = frame.ownerDocument;
      }
      return document.defaultView ? element : null;
    },
  };
}
