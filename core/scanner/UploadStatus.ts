export function uploadStatus(input: Element, target: Element, filename?: string) {
  const wrapper = input.closest('[data-upload-widget]');
  const ownWidget = wrapper?.querySelectorAll('input[type="file"]').length === 1 ? wrapper : null;
  const scoped = ownWidget ?? target;
  const markers = [scoped, ...scoped.querySelectorAll('[data-upload-status]')];
  const matched = markers.find((node) => node.hasAttribute('data-uploaded-filename') &&
    (filename === undefined || node.getAttribute('data-uploaded-filename') === filename));
  const state = matched?.getAttribute('data-upload-status')?.toLowerCase();
  if (filename === undefined && scoped !== input && [...scoped.querySelectorAll('button[aria-label]')].some((node) =>
    /^remove (?:uploaded )?(?:file|attachment|resume|cv|cover letter)$/i.test(node.getAttribute('aria-label')?.trim() ?? '') &&
    node.getClientRects().length > 0)) return 'attached';
  return state === 'uploaded' || state === 'complete' ? 'confirmed' :
    state === 'pending' || state === 'uploading' ? 'pending' : null;
}
