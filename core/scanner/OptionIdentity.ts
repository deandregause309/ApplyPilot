import { attr, authoredText } from './DOM';
import { createLabelExtractor } from './LabelExtractor';

export function optionLabel(node: Element) {
  return node.matches('option,[role="option"]') ?
    attr(node, 'aria-label') ?? attr(node, 'label') ?? authoredText(node) :
    createLabelExtractor()(node).label ?? authoredText(node);
}

export function optionSignature(node: Element, label: string | null = optionLabel(node)) {
  return JSON.stringify([label, node.matches('option,input') ? (node as HTMLInputElement | HTMLOptionElement).value : null]);
}
