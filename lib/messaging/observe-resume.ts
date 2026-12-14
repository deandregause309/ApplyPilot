import { applicationResumeControls, resumeControlForEvent } from '../../core/documents/ApplicationAttachment';
import { applicationId } from '../../core/classification/ApplicationQuestions';
import { normalizeApplicationUrl } from '../../core/applications/identity';
import type { ScanSnapshot } from '../../core/execution/ElementResolver';
import { resumeBytes, sendResumeCapture } from './application-resume';

type ResumeSnapshot = { pageId: string; snapshot: ScanSnapshot };

export function observeResume(document: Document, inspect: (fresh: boolean) => ResumeSnapshot | null) {
  let pageId: string | undefined;
  let files = new WeakMap<File, string>();
  let observedAt = 0;
  let otherRoots: EventTarget[] = [];
  const handled = new WeakSet<Event>();
  const listener = new AbortController();
  let rootListeners = new AbortController();

  async function report(current: ResumeSnapshot, selection: 'file' | 'unavailable' | 'removed', userSelected: boolean, file?: File, filename?: string) {
    const pageUrl = normalizeApplicationUrl(document.URL);
    if (!pageUrl) return;
    if (pageId !== current.pageId) { pageId = current.pageId; files = new WeakMap(); }
    const revision = (file && !userSelected ? files.get(file) : undefined) ?? crypto.randomUUID();
    if (file) files.set(file, revision);
    observedAt = Math.max(Date.now(), observedAt + 1);
    const scope = { revision, pageId, pageUrl, applicationId: applicationId(current.snapshot.result, pageId) };
    const transfer = await sendResumeCapture({ ...scope, action: 'observe', selection, userSelected, observedAt,
      ...(file ? { filename: file.name, mime: file.type, size: file.size } : { filename }) });
    if (transfer !== true || !file) return;
    void resumeBytes(file).then((base64) => sendResumeCapture({ ...scope, action: 'transfer', base64 }))
      .catch(() => sendResumeCapture({ ...scope, action: 'failed' }).catch(() => {}));
  }

  function handle(event: Event) {
    if (!event.isTrusted || handled.has(event)) return;
    handled.add(event);
    const start = event.composedPath()[0];
    if (!start || (start as Node).nodeType !== 1) return;
    const target = start as Element;
    if (event.type === 'change' && !target.matches('input[type="file"]') ||
      event.type === 'drop' && !(event as DragEvent).dataTransfer?.files.length) return;
    const removeButton = event.type === 'click' ? target.closest('button[aria-label]') : null;
    if (event.type === 'click' && !/^remove (?:uploaded )?(?:file|attachment|resume|cv)$/i.test(removeButton?.getAttribute('aria-label') ?? '')) return;
    const action = event.type === 'change' || event.type === 'drop' ? event.type : 'remove';
    const current = inspect(true);
    if (!current) return;
    const control = resumeControlForEvent(current.snapshot, removeButton ?? target, action);
    if (!control) return;
    const selected = action === 'change' ? control.fileInput?.files : action === 'drop' ? (event as DragEvent).dataTransfer?.files : undefined;
    const file = selected?.length === 1 ? selected[0] : undefined;
    const selection = file ? 'file' : action === 'remove' || !selected?.length ? 'removed' : 'unavailable';
    void report(current, selection, true, file).catch(() => {});
  }

  function listen(root: EventTarget, signal: AbortSignal) {
    for (const action of ['change', 'drop', 'click']) root.addEventListener(action, handle, { capture: true, signal });
  }
  listen(document, listener.signal);

  return {
    async scan(current: ResumeSnapshot) {
      const roots = current.snapshot.roots.map(({ root }) => root).filter((root) => root !== document);
      if (roots.length !== otherRoots.length || roots.some((root, index) => root !== otherRoots[index])) {
        rootListeners.abort();
        rootListeners = new AbortController();
        otherRoots = roots;
        for (const root of roots) listen(root, rootListeners.signal);
      }
      const present = applicationResumeControls(current.snapshot).filter(({ fileInput, field }) => fileInput?.files?.length || field.hasValue);
      const files = present.length === 1 ? present[0]?.fileInput?.files : undefined;
      const file = files?.length === 1 ? files[0] : undefined;
      if (present.length) {
        const control = present.length === 1 ? present[0] : undefined;
        const wrapper = control?.fileInput?.closest('[data-upload-widget]') ?? control?.target;
        const marker = wrapper?.matches('[data-uploaded-filename]') ? wrapper : wrapper?.querySelector('[data-uploaded-filename]');
        const filename = marker?.getAttribute('data-uploaded-filename')?.split(/[/\\]/).pop()?.slice(0, 255);
        await report(current, file ? 'file' : 'unavailable', false, file, filename);
      }
    },
    dispose() { listener.abort(); rootListeners.abort(); },
  };
}
