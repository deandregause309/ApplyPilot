import type { FillOperation } from '../../models/execution';
import { acceptsDocument, attachmentCategory } from '../documents/Attachment';
import { fileState } from '../scanner/ControlState';
import { references, rootOf } from '../scanner/DOM';
import { uploadStatus } from '../scanner/UploadStatus';
import { ControlError, isInteractable, type LiveField } from './ElementResolver';
import { liveValid, notify, realm, type HandlerFactory } from './NativeControls';

export function attachmentTarget(live: LiveField, original: LiveField, operation: FillOperation) {
  const input = live.fileInput;
  const view = input && realm(input);
  if (!operation.reviewed || !operation.attachment || !input || !view?.DataTransfer || !input.isConnected ||
    !input.matches('input[type="file"]') || input.disabled || input.matches(':disabled,[webkitdirectory]') ||
    input.closest('[aria-disabled="true"],[inert]') || input !== original.fileInput ||
    attachmentCategory(live.field) !== operation.attachment.category || live.field.adapter?.manual ||
    (!isInteractable(input) && (live.target === input || !live.target.isConnected || !isInteractable(live.target))) ||
    input.form !== original.fileForm ||
    input.ownerDocument !== live.element.ownerDocument || rootOf(input) !== rootOf(live.element)) {
    throw new ControlError('UNSUPPORTED');
  }
  if (live.element !== input) {
    const choices = live.element.hasAttribute('aria-controls') ? references(live.element, 'aria-controls').filter((node) =>
      node.matches('input[type="file"]')) : [...(live.element.parentElement?.querySelectorAll('input[type="file"]') ?? [])];
    const linked = live.element.localName === 'label' ? (live.element as HTMLLabelElement).control === input :
      choices.length === 1 && choices[0] === input;
    if (!linked) throw new ControlError('STALE_PLAN');
  }
  return input;
}

export const fileHandler: HandlerFactory = (live, original, operation) => {
  if (operation.kind !== 'ATTACH_FILE') return null;
  const input = attachmentTarget(live, original, operation);
  const payload = operation.value.type === 'document' ? operation.value.payload : undefined;
  if (!payload) throw new ControlError('ATTACHMENT_UNAVAILABLE');
  const { filename, mime, size } = payload;
  const maxAttribute = Number(input.getAttribute('data-max-file-size') ?? live.target.getAttribute('data-max-file-size'));
  const limits = [maxAttribute, live.field.file?.maxBytes, live.field.adapter?.document?.maxBytes].filter(
    (limit): limit is number => typeof limit === 'number' && Number.isSafeInteger(limit) && limit > 0);
  const compatible = () => acceptsDocument(input.accept, filename, mime) && !limits.some((limit) => size > limit);
  if (!compatible()) throw new ControlError('ATTACHMENT_INCOMPATIBLE');
  const view = realm(input)!;
  const read = () => fileState(input);
  const setFiles = (transfer: DataTransfer) => {
    const setter = Object.getOwnPropertyDescriptor(view.HTMLInputElement.prototype, 'files')?.set;
    if (!setter) throw new ControlError('UNSUPPORTED');
    setter.call(input, transfer.files);
    notify(input);
  };
  return {
    desired: filename, read,
    matches: () => {
      const selected = input.files?.[0];
      return input.files?.length === 1 && selected?.name === filename && selected.type === mime && selected.size === size;
    },
    populated: (state) => state !== '[]',
    async apply(signal) {
      const before = read();
      const encoded = atob(payload.base64);
      if (encoded.length !== size) throw new ControlError('ATTACHMENT_UNAVAILABLE');
      const bytes = Uint8Array.from(encoded, (part) => part.charCodeAt(0));
      const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (byte) => byte.toString(16).padStart(2, '0')).join('');
      signal.throwIfAborted();
      if (digest !== payload.checksum) throw new ControlError('ATTACHMENT_UNAVAILABLE');
      if (read() !== before || !input.isConnected || input.multiple && Boolean(input.files?.length) ||
        (uploadStatus(input, live.target) && !input.files?.length)) {
        throw new ControlError('TARGET_VALUE_CHANGED');
      }
      attachmentTarget(live, original, operation);
      if (!compatible()) throw new ControlError('ATTACHMENT_INCOMPATIBLE');
      const transfer = new view.DataTransfer();
      transfer.items.add(new view.File([bytes], filename, { type: mime }));
      setFiles(transfer);
    },
    ...(!operation.overwrite ? { restore: () => setFiles(new view.DataTransfer()) } : {}),
    valid: () => liveValid(input),
  };
};
