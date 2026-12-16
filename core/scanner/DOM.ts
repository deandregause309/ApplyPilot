export const multilineControl = 'textarea,[aria-multiline="true"][role="textbox"],[contenteditable="plaintext-only"]:not([aria-multiline="false"])';
export const rootOf = (element: Element) => element.getRootNode() as Document | ShadowRoot;
export const parentOf = (element: Element): Element | null => element.parentElement ??
  (element.getRootNode() as ShadowRoot).host ?? element.ownerDocument.defaultView?.frameElement ?? null;

export function attr(element: Element, name: string, limit = 180) {
  return cleanText(element.getAttribute(name), limit);
}

export function cleanText(value: string | null | undefined, limit = 180): string | null {
  const text = value?.replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, limit) : null;
}

export function word(value: string | null) {
  return value?.replace(/\s*(?:[*✱]+|\((?:optional|required)\))\s*$/i, '').trim() || null;
}

// Read authored text only. Do not include contents of controls, validation messages, or scripts.
export function authoredText(element: Element | DocumentFragment | null, limit = 180): string | null {
  if (!element) return null;
  const excluded = 'input,textarea,select,script,style,template,[contenteditable],[role="alert"],[aria-live],[aria-hidden="true"],[data-applypilot-ui]';
  if ('matches' in element && element.matches('input,textarea,select,script,style,[contenteditable],[data-applypilot-ui]')) return null;
  const chunks: string[] = [];
  let length = 0;
  const stack = [...element.childNodes].reverse();
  for (let visited = 0; stack.length && length < limit && (limit === Infinity || visited < 240); visited++) {
    const node = stack.pop();
    if (node?.nodeType === 1 && !(node as Element).matches(excluded)) {
      if ((node as Element).matches('br,p,div,li')) chunks.push(' ');
      for (const child of [...node.childNodes].reverse()) stack.push(child);
    } else if (node?.nodeType === 3) {
      const text = node.nodeValue?.slice(0, limit - length) ?? '';
      chunks.push(text);
      length += text.length;
    }
  }
  return cleanText(chunks.join(''), limit);
}

export function editableText(element: Element): string {
  if (element.childNodes.length === 1 && element.firstElementChild?.localName === 'br') return '';
  return ((element as HTMLElement).innerText ?? element.textContent ?? '').replace(/\r\n?/g, '\n');
}

export function references(element: Element, attribute: string, limit = 12): Element[] {
  return (element.getAttribute(attribute) ?? '').trim().split(/\s+/).filter(Boolean).slice(0, limit)
    .map((id) => rootOf(element).getElementById(id)).filter((node): node is HTMLElement => node !== null && node !== element);
}

export function cssString(value: string) {
  return '"' + Array.from(value, (character) => {
    const code = character.charCodeAt(0);
    return character === '"' || character === '\\' || code < 32 || code === 127 ? '\\' + code.toString(16) + ' ' : character;
  }).join('') + '"';
}

export function unique(root: ParentNode, selector: string, expected: Element) {
  try {
    const items = root.querySelectorAll(selector);
    return items.length === 1 && items[0] === expected;
  } catch {
    return false;
  }
}
