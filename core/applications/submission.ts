import { authoredText } from '../scanner/DOM';
import { createVisibilityDetector } from '../scanner/VisibilityDetector';

// Confirmation must be explicit, visible, and outside an unfinished form.
const success = /^(?:(?:thank you|thanks) for applying(?: to [^.!?]{1,100})?|thank you for submitting your application|(?:your )?(?:job )?application (?:has been (?:successfully )?submitted|was (?:successfully )?submitted|submitted(?: successfully)?|(?:has been )?received)|we (?:have )?received your application)(?:[.!](?:\s|$)|\s*$)/i;
const error = /\b(?:error|failed|try again|required|invalid|captcha|could not|unable to)\b/i;

export function confirmationEvidence(document: Document) {
  const visibility = createVisibilityDetector();
  const visible = (node: Element) => ['visible', 'offscreen'].includes(visibility(node));
  const nodes = (selector: string) => [...document.querySelectorAll(selector)].slice(0, 100).filter(visible);
  if (nodes('form input:not([type="hidden"]):not([type="submit"]),form textarea,form select,[aria-invalid="true"],iframe[src*="captcha"][title*="challenge" i]').length) return false;
  if (nodes('[role="alert"],[aria-live="assertive"],[data-error],.field-error').some((node) => error.test(authoredText(node, 400) ?? ''))) return false;
  return nodes('h1,h2,h3,[role="heading"],[role="status"],[role="alert"],[aria-live="polite"],[data-application-confirmation],#application_confirmation')
    .some((node) => {
      const text = authoredText(node, 240) ?? '';
      return !node.closest('form,[data-job-description]') && !error.test(text) && success.test(text);
    });
}

export function isApplicationSubmit(event: Event, document: Document) {
  const form = event.target as Element | null;
  if (!event.isTrusted || form?.ownerDocument !== document || !form.matches('form')) return false;
  const submitter = (event as SubmitEvent).submitter;
  const title = submitter?.getAttribute('value') ?? authoredText(submitter ?? null, 120) ?? '';
  return Boolean(form.querySelector('input[type="email"],input[name="email"],input[autocomplete="email"]')) &&
    (/\b(?:submit|send)(?: (?:my|your|this))? application\b|^apply(?: now)?$/i.test(title.trim()) ||
      form.matches('#application-form,#application_form,#application,[data-application-form]'));
}
