import { attr, authoredText, cleanText, references, rootOf, word } from './DOM';
import type { LabelSource } from '../../models/field';

export const controlSelector = 'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="combobox"],[role="listbox"],[role="textbox"],[role="spinbutton"],[role="radio"],[role="checkbox"]';
const wrapperSelector = '[data-question],[data-field],.field,.form-field,.form-group';

export function labelledText(element: Element) {
  return cleanText(references(element, 'aria-labelledby').map((ref) => authoredText(ref)).filter(Boolean).join(' '));
}

export function containerLabel(element: Element) {
  return word(labelledText(element) ?? attr(element, 'aria-label') ??
    authoredText(element.querySelector(':scope > legend')) ??
    authoredText(element.querySelector(':scope > :is(h1,h2,h3,h4,h5,h6,[role="heading"])')));
}

export function createLabelExtractor() {
  const labelIndex = new WeakMap<Document | ShadowRoot, Map<string, HTMLLabelElement[]>>();

  function explicitLabels(element: Element) {
    if (!element.id) return [];
    const nativeLabels = (element as HTMLInputElement).labels;
    if (nativeLabels) return [...nativeLabels].filter((label) => label.hasAttribute('for'));
    const root = rootOf(element);
    let index = labelIndex.get(root);
    if (!index) {
      index = new Map();
      for (const label of root.querySelectorAll<HTMLLabelElement>('label[for]')) {
        const key = label.getAttribute('for') ?? '';
        const matches = index.get(key) ?? [];
        matches.push(label);
        index.set(key, matches);
      }
      labelIndex.set(root, index);
    }
    return (index.get(element.id) ?? []).filter((label) => {
      const control = label.control ?? root.getElementById(element.id);
      return control === element;
    });
  }

  return (element: Element, group?: Element | null) => {
    const warnings: string[] = [];
    const referenced = labelledText(element);
    const aria = attr(element, 'aria-label');
    const explicit = explicitLabels(element).map((label) => word(authoredText(label))).filter((label) => label !== null);
    const wrapper = element.closest('label:not([for])');
    const wrapped = wrapper && (!wrapper.querySelector(controlSelector) || wrapper.querySelector(controlSelector) === element) ?
      word(authoredText(wrapper)) : null;
    if (new Set(explicit).size > 1) warnings.push('Multiple explicit labels were found.');
    if (!referenced && element.hasAttribute('aria-labelledby')) warnings.push('The referenced accessible label could not be read.');
    const native = explicit.length ? cleanText(explicit.join(' ')) : wrapped;
    const accessibleName = word(referenced ?? aria ?? native ?? attr(element, 'title') ?? attr(element, 'placeholder'));
    const descriptionRefs = references(element, 'aria-describedby');
    const accessibleDescription = cleanText(descriptionRefs.map((ref) => authoredText(ref)).filter(Boolean).join(' ')) ??
      attr(element, 'aria-description', 240);
    const legend = group && containerLabel(group);
    const questionWrapper = element.closest(wrapperSelector);
    const questionHeading = questionWrapper?.querySelector(':scope > :is([data-question-label],h2,h3,h4,legend,.question-label)');
    const question = word(legend ?? authoredText(questionHeading ?? null) ?? attr(questionWrapper ?? element, 'data-question'));
    const row = element.parentElement;
    const prev = element.previousElementSibling;
    const adjacent = row && prev && !descriptionRefs.includes(prev) && !prev.matches('label,[role="alert"],[aria-live]') && !prev.querySelector(controlSelector) &&
      row.querySelectorAll(controlSelector).length === 1 ? word(authoredText(prev, 100)) : null;
    const heading = row?.querySelector(':scope > :is(h1,h2,h3,h4,h5,h6,[role="heading"])');
    const hint = (element.getAttribute('name') ?? element.id).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ');
    const candidates: [LabelSource, string | null | undefined][] = [
      ['aria-labelledby', referenced], ['aria-label', aria], ['explicit-label', explicit.length ? native : null],
      ['wrapped-label', wrapped], ['legend', legend], ['question', question],
      ['heading', heading && row?.querySelectorAll(controlSelector).length === 1 ? authoredText(heading) : null],
      ['adjacent', adjacent], ['placeholder', attr(element, 'placeholder')], ['title', attr(element, 'title')],
      ['attribute', cleanText(hint)],
    ];
    const [labelSource, label] = candidates.find(([, text]) => text) ?? ['unknown', null];
    if (labelSource === 'unknown') warnings.push('No field label was found.');
    if (labelSource === 'adjacent' || labelSource === 'attribute') warnings.push('The label was inferred from nearby text or an attribute.');
    if (element.getAttribute('aria-invalid') === 'true') warnings.push('The page marks this field invalid.');
    return { label: word(label ?? null), labelSource, question: question ?? (label?.endsWith('?') ? word(label) : null),
      accessibleName, accessibleDescription, warnings };
  };
}
