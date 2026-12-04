import { attr, authoredText, rootOf } from './DOM';
import { containerLabel } from './LabelExtractor';

const headingSelector = 'h1,h2,h3,h4,h5,h6,[role="heading"]';

export interface SectionContext { element: Element; label: string | null }

export function formFor(element: Element) {
  const associated = (element as HTMLInputElement).form ?? (element.getAttribute('form') ?
    rootOf(element).getElementById(element.getAttribute('form') ?? '') : null);
  return (associated?.localName === 'form' ? associated : null) ?? element.closest('form,[role="form"]');
}

export function sectionFor(element: Element): SectionContext | null {
  const owner = element.closest('fieldset,section,[role="group"],[role="radiogroup"],[role="tabpanel"],[data-section],[data-repeat],form,[role="form"]') ?? formFor(element);
  if (owner && !owner.matches('form,[role="form"]')) return { element: owner, label: containerLabel(owner) ?? attr(owner, 'data-section') };
  for (let container: Element | null = element; container && container !== owner; container = container.parentElement) {
    for (let sibling = container.previousElementSibling, count = 0; sibling && count < 4; sibling = sibling.previousElementSibling, count++) {
      if (sibling.matches(headingSelector)) return { element: sibling, label: authoredText(sibling) };
    }
    if (container.parentElement?.localName === 'body') break;
  }
  return owner ? { element: owner, label: containerLabel(owner) } : null;
}
