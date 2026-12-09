type AutofillEvent = 'AUTOFILL_STARTED' | 'AI_QUESTIONS_COLLECTED' | 'AI_PROVIDER_SELECTED' | 'AI_REQUEST_PREPARED' |
  'AI_GENERATION_STARTED' | 'AI_TRANSFER_REQUIRED' | 'AI_RESPONSE_RECEIVED' | 'AI_RESPONSE_VALIDATED' |
  'AI_ANSWERS_MAPPED' | 'AI_TEXTAREA_FILL_STARTED' | 'AI_TEXTAREA_VERIFIED' | 'AUTOFILL_COMPLETED' | 'AUTOFILL_FAILED';

export function traceAutofill(event: AutofillEvent, data: {
  requestId?: string; tabId: number; fieldIds?: readonly string[]; count?: number; reason?: string; provider?: string;
  generationRequestIds?: readonly string[];
}) {
  if (import.meta.env.DEV) console.debug('[ApplyPilot autofill]', { event, ...data });
}
