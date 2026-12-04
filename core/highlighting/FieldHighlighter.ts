export function createFieldHighlighter() {
  let stop: (() => void) | undefined;

  function clear() {
    stop?.();
    stop = undefined;
  }

  return {
    clear,
    show(target: Element, scroll: boolean, current: () => boolean) {
      clear();
      const document = target.ownerDocument;
      const view = document.defaultView;
      if (!view || !target.getClientRects().length) return false;
      const initial = target.getBoundingClientRect();
      if (!initial.width || !initial.height) return false;
      if (scroll) target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      const outline = document.createElement('div');
      outline.setAttribute('data-applypilot-ui', '');
      outline.setAttribute('aria-hidden', 'true');
      outline.style.cssText = 'all:initial;position:fixed;pointer-events:none;z-index:2147483647;box-sizing:border-box;border:3px solid #0284c7;border-radius:6px;box-shadow:0 0 0 2px white;';
      document.documentElement.append(outline);

      let frame = 0;
      const timeout = view.setTimeout(clear, 2200);
      stop = () => {
        view.cancelAnimationFrame(frame);
        view.clearTimeout(timeout);
        outline.remove();
      };
      function follow() {
        if (!view || !target.isConnected || !current()) {
          clear();
          return;
        }
        const bounds = target.getBoundingClientRect();
        outline.style.left = bounds.left + 'px';
        outline.style.top = bounds.top + 'px';
        outline.style.width = bounds.width + 'px';
        outline.style.height = bounds.height + 'px';
        frame = view.requestAnimationFrame(follow);
      }
      follow();
      return true;
    },
  };
}
