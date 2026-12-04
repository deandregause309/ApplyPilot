import { attr, cssString, rootOf, unique } from './DOM';
import type { Locator } from '../../models/field';

const indexedAttributes = ['id', 'name', 'aria-label', 'aria-labelledby', 'data-testid', 'data-test', 'data-automation-id'] as const;
const attributeQuery = indexedAttributes.map((attribute) => '[' + attribute + ']').join(',');

export function createLocatorGenerator() {
  const cache = new WeakMap<Element, Locator[]>();
  const indexes = new WeakMap<Document | ShadowRoot, Map<string, Element | null>>();
  const scopes = new WeakMap<Element, string | null>();
  return (element: Element, shadowPath: string[], form: Element | null, section: Element | null): Locator[] => {
    const cached = cache.get(element);
    if (cached) return cached;
    const root = rootOf(element);
    const locators: Locator[] = [];
    const add = (strategy: Locator['strategy'], selector: string) => {
      if (!locators.some((locator) => locator.selector === selector)) locators.push({ strategy, selector, shadowPath });
    };
    const tag = element.localName;
    let index = indexes.get(root);
    if (!index) {
      index = new Map();
      for (const node of root.querySelectorAll(attributeQuery)) {
        for (const attribute of indexedAttributes) {
          const value = node.getAttribute(attribute);
          if (value === null || value.length > 180) continue;
          const key = [attribute === 'id' ? '' : node.localName, attribute, value].join('\0');
          index.set(key, index.has(key) ? null : node);
        }
      }
      indexes.set(root, index);
    }
    for (const attribute of indexedAttributes) {
      const value = element.getAttribute(attribute);
      const prefix = attribute === 'id' ? '' : tag;
      if (value === null || index.get([prefix, attribute, value].join('\0')) !== element) continue;
      const strategy = attribute === 'id' || attribute === 'name' ? attribute : attribute.startsWith('aria-') ? 'label' : 'test-attribute';
      if (attribute === 'id' && element.ownerDocument.compatMode !== 'BackCompat' && /^[A-Za-z_][A-Za-z0-9_-]*$/.test(value)) {
        add(strategy, '#' + value);
        continue;
      }
      add(strategy, `${prefix}[${attribute}=${cssString(value)}]`);
    }
    const name = attr(element, 'name');
    if (!locators.length || (name && !locators.some((locator) => locator.strategy === 'name'))) {
      for (const [scope, strategy] of [[form, 'form'], [section, 'section']] as const) {
        if (!scope || scope === element || scope.getRootNode() !== root || !scope.contains(element)) continue;
        if (!scopes.has(scope)) {
          const path = boundarySelector(scope);
          scopes.set(scope, unique(root, path, scope) ? path : null);
        }
        const path = scopes.get(scope);
        const selector = name ? `${tag}[name=${cssString(name)}]` : tag;
        if (path && unique(scope, selector, element)) add(strategy, `${path} ${selector}`);
      }
    }
    if (!locators.length) {
      const selector = localStructuralSelector(element);
      if (unique(root, selector, element)) add('structure', selector);
    }
    cache.set(element, locators);
    return locators;
  };
}

export function localStructuralSelector(element: Element): string {
  const segments: string[] = [];
  for (let current: Element | null = element; current && segments.length < 24; current = current.parentElement) {
    const parent: ParentNode = current.parentElement ?? rootOf(current);
    const siblings = [...parent.children].filter((child) => child.localName === current?.localName);
    segments.unshift(siblings.length > 1 ? `${current.localName}:nth-of-type(${siblings.indexOf(current) + 1})` : current.localName);
  }
  return segments.join(' > ');
}

export function boundarySelector(element: Element): string {
  const candidate = element.id && `[id=${cssString(element.id)}]`;
  return candidate && unique(rootOf(element), candidate, element) ? candidate : localStructuralSelector(element);
}
