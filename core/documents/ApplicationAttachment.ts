import { attachmentCategory } from './Attachment';
import type { ScanSnapshot } from '../execution/ElementResolver';

export function applicationResumeControls(snapshot: ScanSnapshot) {
  if (snapshot.result.application.status !== 'detected') return [];
  return [...snapshot.liveFields.values()].filter(({ field }) => !field.disabled && attachmentCategory(field) === 'RESUME');
}

export function resumeControlForEvent(snapshot: ScanSnapshot, target: Element, action: 'change' | 'drop' | 'remove') {
  const matches = applicationResumeControls(snapshot).filter(({ fileInput, target: wrapper }) => {
    if (fileInput === target) return true;
    if (action === 'change') return false;
    const roots = [wrapper, fileInput?.closest('[data-upload-widget]'), ...Array.from(fileInput?.labels ?? [])];
    return roots.some((root) => {
      if (!root?.contains(target)) return false;
      const inputs = root.querySelectorAll('input[type="file"]');
      return inputs.length <= 1 && (inputs.length === 0 || inputs[0] === fileInput);
    });
  });
  return matches.length === 1 ? matches[0] : undefined;
}
