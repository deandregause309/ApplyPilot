import type { FrameBoundary, WalkRoot } from '../scanner/DOMTraverser';
import { controlSelector } from '../scanner/LabelExtractor';

const observed = ['id', 'class', 'style', 'name', 'type', 'for', 'form', 'role', 'required', 'disabled', 'readonly', 'open',
  'inert', 'hidden', 'src', 'srcdoc', 'placeholder', 'title', 'autocomplete', 'label', 'multiple', 'slot',
  'min', 'max', 'step', 'minlength', 'maxlength', 'data-max-words', 'data-question', 'pattern', 'accept', 'contenteditable', 'aria-label', 'aria-labelledby', 'aria-multiline',
  'aria-description', 'aria-describedby', 'aria-required', 'aria-disabled', 'aria-readonly', 'aria-hidden',
  'aria-expanded', 'aria-controls', 'aria-owns', 'aria-selected', 'aria-checked', 'aria-invalid', 'aria-errormessage'];
const labels = 'label,legend,option,[role="option"],[data-question-label],.application-label';
const structural = controlSelector + ',iframe,form,fieldset,section,details,h1,h2,h3,' + labels;

function generated(node: Node) {
  const element = node.nodeType === 1 ? node as Element : node.parentElement;
  return Boolean(element?.closest('[data-applypilot-ui]'));
}

function hasCandidate(node: Node) {
  if (node.nodeType !== 1 || generated(node)) return false;
  const element = node as Element;
  return Boolean(element.shadowRoot || element.matches(structural) || element.querySelector(structural));
}

function relevant(record: MutationRecord) {
  if (generated(record.target)) return false;
  if (record.type === 'childList') {
    const nodes = [...record.addedNodes, ...record.removedNodes];
    if (nodes.length && nodes.every(generated)) return false;
    const target = record.target.nodeType === 1 ? record.target as Element : record.target.parentElement;
    return nodes.some(hasCandidate) || Boolean(target?.closest(labels) ||
      nodes.some((node) => node.nodeType === 3) && target?.closest('[id],textarea,[contenteditable]'));
  }
  const element = record.target.nodeType === 1 ? record.target as Element : record.target.parentElement;
  return Boolean(element?.matches(structural) || element?.closest('label,legend,[role="option"],form,[role="form"]') ||
    (record.type === 'attributes' && hasCandidate(record.target)));
}

export function createMutationMonitor(document: Document, rescan: () => void, onStructureChange?: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let firstChange = 0;
  let cleanup: (() => void)[] = [];
  function schedule() {
    if (document.visibilityState === 'hidden') return;
    const now = performance.now();
    if (!timer) firstChange = now;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      if (document.visibilityState !== 'hidden') rescan();
    }, Math.max(0, Math.min(250, 1000 - (now - firstChange))));
  }
  function stop() {
    clearTimeout(timer);
    timer = undefined;
    cleanup.forEach((dispose) => dispose());
    cleanup = [];
  }
  return {
    stop,
    observe(roots: WalkRoot[], frames: FrameBoundary[]) {
      stop();
      const observer = new MutationObserver((records) => {
        if (!records.some(relevant)) return;
        onStructureChange?.();
        schedule();
      });
      for (const { root } of roots) {
        observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: observed, characterData: true });
        root.addEventListener('change', schedule, true);
        cleanup.push(() => root.removeEventListener('change', schedule, true));
      }
      for (const { frame } of frames) {
        const onLoad = () => { onStructureChange?.(); schedule(); };
        frame.addEventListener('load', onLoad);
        cleanup.push(() => frame.removeEventListener('load', onLoad));
      }
      document.addEventListener('visibilitychange', schedule);
      cleanup.push(() => document.removeEventListener('visibilitychange', schedule), () => observer.disconnect());
    },
  };
}
