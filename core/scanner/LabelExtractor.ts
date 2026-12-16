import { attr, authoredText, cleanText, multilineControl, references, rootOf, word } from './DOM';
import { incompleteQuestionWarning, type LabelSource } from '../../models/field';

export const controlSelector = 'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="combobox"],[role="listbox"],[role="textbox"],[role="spinbutton"],[role="radio"],[role="checkbox"]';
const wrapperSelector = '[data-question],[data-field],.field,.form-field,.form-group,.application-question,.application-additional';
const questionLimit = 8_000;
const helpMarker = /(?:^|[-_])(?:description|instructions?|help|helper|hint)(?:$|[-_])/i;
const genericPrompt = /^(?:start typing|type here|select(?: an? option)?|enter text|choose an? option)[\s.…:!?]*$/i;
const meaningful = (text: string | null | undefined) => text && !genericPrompt.test(text) ? text : null;

function isHelp(node: Element) {
  return node.matches('[data-description],[data-help],[data-instructions]') ||
    [...node.classList].some((token) => helpMarker.test(token));
}

function kulaQuestionCutOff(element: Element, placeholder: string | null, question: string | null) {
  if (!question || /[.!?]$/.test(question) || !placeholder || !/^Enter /i.test(placeholder) ||
    !/^https:\/\/careers\.kula\.ai\//.test(element.ownerDocument.URL)) return false;
  // Kula mirrors the title in the placeholder. Its field limit can cut a UTF-8 title mid-word
  // or leave a trailing space that is trimmed when the label is rendered.
  const title = placeholder.slice('Enter '.length);
  const bytes = new TextEncoder().encode(title).length;
  return title.length === 255 || bytes === 255 || bytes === 254 && /[,;:]$/.test(question);
}

function fieldContainer(element: Element, multiline: boolean) {
  for (let node = element.parentElement, depth = 0; node && depth < (multiline ? 5 : 3); node = node.parentElement, depth++) {
    if (node.matches('form,fieldset,section,body,[role="form"]')) break;
    const controls = node.querySelectorAll(controlSelector);
    if (controls.length !== 1 || controls[0] !== element) break;
    const label = node.querySelector(':scope > label');
    const heading = node.querySelector(':scope > :is([data-question-label],h2,h3,h4,[role="heading"])');
    if (label || node.matches(wrapperSelector) || multiline && heading) return { row: node, label, heading };
  }
  return null;
}

export function labelledText(element: Element, limit = questionLimit) {
  return cleanText(references(element, 'aria-labelledby', limit === Infinity ? Infinity : undefined)
    .map((ref) => authoredText(ref, limit)).filter(Boolean).join(' '), limit);
}

export function containerLabel(element: Element) {
  return word(labelledText(element) ?? attr(element, 'aria-label', questionLimit) ??
    authoredText(element.querySelector(':scope > legend'), questionLimit) ??
    authoredText(element.querySelector(':scope > :is(h1,h2,h3,h4,h5,h6,[role="heading"])'), questionLimit));
}

export function createLabelExtractor() {
  const labelIndex = new WeakMap<Document | ShadowRoot, Map<string, HTMLLabelElement[]>>();
  const directHeadings = new WeakMap<Element, Element | null>();

  function explicitLabels(element: Element) {
    if (!element.id) return [];
    // Index explicit labels once per root. Re-reading the native labels collection
    // for every control can repeat document-wide association work on large forms.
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
      const control = label.control;
      return control === element || (control == null && (control === undefined || !('labels' in element)) &&
        root.getElementById(element.id) === element);
    });
  }

  return (element: Element, group?: Element | null) => {
    const multiline = element.matches(multilineControl);
    const limit = multiline ? Infinity : questionLimit;
    const warnings: string[] = [];
    const referenced = labelledText(element, limit);
    const aria = attr(element, 'aria-label', limit);
    const explicit = explicitLabels(element).map((label) => word(authoredText(label, limit))).filter((label) => label !== null);
    const wrapper = element.closest('label:not([for])');
    const applicationRow = element.closest('.application-question');
    const applicationLabel = applicationRow?.querySelector(':scope > .application-label,:scope > :is(div,label) > .application-label') ?? null;
    const applicationWording = word(authoredText(applicationLabel, limit));
    const wrapped = wrapper && (!wrapper.querySelector(controlSelector) || wrapper.querySelector(controlSelector) === element) ?
      (wrapper.contains(applicationLabel) ? applicationWording : word(authoredText(wrapper, limit))) : null;
    if (new Set(explicit).size > 1) warnings.push('Multiple explicit labels were found.');
    if (!referenced && element.hasAttribute('aria-labelledby')) warnings.push('The referenced accessible label could not be read.');
    const native = explicit.length ? cleanText(explicit.join(' '), limit) : wrapped;
    const title = attr(element, 'title', multiline ? Infinity : 180);
    const placeholder = attr(element, 'placeholder', multiline ? Infinity : 180);
    const container = fieldContainer(element, multiline);
    const rowLabel = container?.label;
    const labelFor = rowLabel?.getAttribute('for');
    const labelTarget = labelFor && rootOf(element).getElementById(labelFor);
    const rowWording = word(authoredText(rowLabel ?? null, limit));
    const repeatedPrompt = multiline && Boolean(rowWording && placeholder?.replace(/^enter\s+/i, '').toLowerCase() === rowWording.toLowerCase());
    // Some inputs omit the ID expected by their label. Use the row relationship only
    // when it contains one control and the label cannot point to a different element.
    const nearbyLabel = rowLabel && !rowLabel.querySelector(controlSelector) &&
      (!labelFor || labelFor === element.id || (!element.id || repeatedPrompt) && (!labelTarget || labelTarget.contains(element))) ?
      rowWording : null;
    // An unlinked combobox label can mark a required field using a visible CSS asterisk.
    const marker = !native && nearbyLabel && rowLabel && element.getAttribute('role') === 'combobox' ?
      rowLabel.ownerDocument.defaultView?.getComputedStyle?.(rowLabel, '::after')?.content : null;
    const requiredIndicator = nearbyLabel && rowLabel?.querySelector('.chakra-form__required-indicator');
    const requiredByLabel = Boolean(marker && /^["']\s*[*∗✱]\s*["']$/.test(marker) ||
      requiredIndicator && /^\s*[*∗✱]\s*$/.test(requiredIndicator.textContent ?? ''));
    const accessibleName = word(meaningful(referenced) ?? meaningful(aria) ?? meaningful(native) ?? nearbyLabel ??
      meaningful(title) ?? meaningful(placeholder));
    const descriptionRefs = references(element, 'aria-describedby', multiline ? Infinity : undefined);
    const descriptionLimit = multiline ? Infinity : 180;
    const accessibleDescription = cleanText(descriptionRefs.filter((ref) => !ref.matches('[role="alert"],[aria-live]'))
      .map((ref) => authoredText(ref, descriptionLimit)).filter(Boolean).join(' '), descriptionLimit) ??
      attr(element, 'aria-description', multiline ? Infinity : 240);
    const legend = group && containerLabel(group);
    const questionWrapper = element.closest(wrapperSelector);
    const questionHeading = questionWrapper?.querySelector(':scope > :is([data-question-label],h2,h3,h4,legend,.question-label,.application-label)');
    const question = word(legend ?? applicationWording ?? authoredText(questionHeading ?? (multiline ? container?.heading : null) ?? null, limit) ??
      attr(questionWrapper ?? element, 'data-question', limit));
    const row = element.parentElement;
    const prev = element.previousElementSibling;
    const adjacent = row && prev && !descriptionRefs.includes(prev) && !isHelp(prev) &&
      !prev.matches('label,[role="alert"],[aria-live]') && !prev.querySelector(controlSelector) &&
      row.querySelectorAll(controlSelector).length === 1 ? word(authoredText(prev, multiline ? Infinity : 100)) : null;
    if (row && !directHeadings.has(row)) directHeadings.set(row, row.querySelector(':scope > :is(h1,h2,h3,h4,h5,h6,[role="heading"])'));
    const heading = row && directHeadings.get(row);
    const hint = (element.getAttribute('name') ?? element.id).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ');
    const candidates: [LabelSource, string | null | undefined][] = [
      ['aria-labelledby', meaningful(referenced)], ['aria-label', meaningful(aria)], ['explicit-label', explicit.length ? meaningful(native) : null],
      ['wrapped-label', meaningful(wrapped)], ['question', nearbyLabel], ['legend', legend], ['question', question],
      ['heading', heading && row?.querySelectorAll(controlSelector).length === 1 ? authoredText(heading, multiline ? Infinity : 180) : null],
      ['adjacent', meaningful(adjacent)], ['title', meaningful(title)], ['placeholder', meaningful(placeholder)],
      ['attribute', cleanText(hint)], ['placeholder', placeholder],
    ];
    const [labelSource, label] = candidates.find(([, text]) => text) ?? ['unknown', null];
    if (labelSource === 'unknown') warnings.push('No field label was found.');
    if (labelSource === 'adjacent' || labelSource === 'attribute') warnings.push('The label was inferred from nearby text or an attribute.');
    if (element.getAttribute('aria-invalid') === 'true') warnings.push('The page marks this field invalid.');
    const instructions = multiline && container ? cleanText([...container.row.children].filter((node) =>
      node !== rowLabel && node !== element && !descriptionRefs.includes(node) && !node.querySelector(controlSelector) &&
      !node.matches('[hidden],[aria-hidden="true"],[role="alert"],[aria-live]') && (isHelp(node) || Boolean((nearbyLabel || container.heading) && node.matches('p,small'))),
    ).map((node) => authoredText(node, Infinity)).filter(Boolean).join(' '), Infinity) : null;
    let multilineQuestion = [question, native, meaningful(referenced), meaningful(aria), label].reduce<string | null>(
      (longest, candidate) => candidate && candidate.length > (longest?.length ?? 0) ? candidate : longest, null);
    const clipped = /(?:\.{3}|…)(?:\s*(?:read|show|see) more)?\s*$/i;
    let truncated = multiline && (repeatedPrompt && kulaQuestionCutOff(element, element.getAttribute('placeholder'), multilineQuestion) ||
      clipped.test(word(multilineQuestion) ?? ''));
    if (truncated && multilineQuestion) {
      const prefix = multilineQuestion.replace(clipped, '').trim().toLowerCase();
      const expandedTargets = container ? [...container.row.querySelectorAll('[aria-controls]')].flatMap((control) =>
        references(control, 'aria-controls').filter((target) => container.row.contains(target) &&
          !target.querySelector(controlSelector))) : [];
      const expanded = [referenced, aria, title, placeholder?.replace(/^enter\s+/i, ''), accessibleDescription, instructions,
        ...expandedTargets.map((node) => authoredText(node, questionLimit)),
        authoredText(container?.row.querySelector('details > :not(summary)') ?? null, questionLimit)]
        .filter((candidate): candidate is string => Boolean(candidate && candidate.length > prefix.length &&
          !clipped.test(candidate) && candidate.toLowerCase().startsWith(prefix) &&
          !kulaQuestionCutOff(element, 'Enter ' + candidate, candidate)))
        .sort((first, second) => second.length - first.length)[0];
      if (expanded) {
        multilineQuestion = expanded;
        truncated = false;
      }
    }
    if (truncated) warnings.push(incompleteQuestionWarning);
    return { label: word(label ?? null), labelSource, requiredByLabel,
      question: multiline ? word(multilineQuestion) : question ?? (label?.endsWith('?') ? word(label) : null),
      accessibleName, accessibleDescription, ...(instructions ? { instructions } : {}), warnings };
  };
}
