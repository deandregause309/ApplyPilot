import { parentOf } from './DOM';
import type { Visibility } from '../../models/field';

export function createVisibilityDetector() {
  const styles = new WeakMap<Element, CSSStyleDeclaration>();
  const known = new WeakMap<Element, Visibility>();
  const styleFor = (element: Element) => {
    let style = styles.get(element);
    if (!style) {
      style = element.ownerDocument.defaultView?.getComputedStyle?.(element);
      if (style) styles.set(element, style);
    }
    return style;
  };

  return (element: Element): Visibility => {
    const cached = known.get(element);
    if (cached) return cached;
    let result: Visibility = 'visible';
    for (let node: Element | null = element; node; node = parentOf(node)) {
      if (node.matches('[inert],dialog:not([open]),[role="tabpanel"][hidden],[role="tabpanel"][aria-hidden="true"],[role="dialog"][aria-hidden="true"]')) {
        result = 'inactive';
        break;
      }
      if (node.matches('details:not([open])') && !node.querySelector(':scope > summary')?.contains(element)) {
        result = 'collapsed';
        break;
      }
      const style = styleFor(node);
      if (node.matches('[hidden],[aria-hidden="true"]') || style?.display === 'none' ||
        style?.contentVisibility === 'hidden' || style?.opacity === '0' ||
        (node === element && (style?.visibility === 'hidden' || style?.visibility === 'collapse'))) {
        result = node === element && element.matches('input[aria-hidden="true"]') ? 'backing' : 'hidden';
        break;
      }
    }

    const rect = element.getBoundingClientRect?.();
    const view = element.ownerDocument.defaultView;
    if (result === 'visible' && rect && view?.innerWidth) {
      if (rect.width <= 0 || rect.height <= 0) result = element.matches('input') ? 'backing' : 'hidden';
      else if (rect.bottom <= 0 || rect.right <= 0 || rect.top >= view.innerHeight || rect.left >= view.innerWidth) result = 'offscreen';
    }
    const iframe = view?.frameElement;
    if (result === 'visible' && iframe) {
      const bounds = iframe.getBoundingClientRect();
      const parent = iframe.ownerDocument.defaultView;
      if (parent && (bounds.top >= parent.innerHeight || bounds.left >= parent.innerWidth || bounds.bottom <= 0 || bounds.right <= 0)) result = 'offscreen';
    }
    known.set(element, result);
    return result;
  };
}
