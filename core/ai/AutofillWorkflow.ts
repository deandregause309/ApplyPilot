export const workflowLabels = {
  IDLE: '',
  SCANNING: 'Scanning application…',
  FILLING_PROFILE_FIELDS: 'Filling profile fields…',
  PREPARING_PROMPT: 'Preparing AI request…',
  QUEUED: 'Queued for Ollama',
  GENERATING_AI_ANSWERS: 'Generating AI answers locally…',
  PARSING_RESPONSE: 'Validating AI answers…',
  REPAIRING: 'Revising an AI answer…',
  REVIEW_REQUIRED: 'Needs attention',
  FILLING_TEXTAREAS: 'Filling generated answers…',
  VERIFYING: 'Verifying fields…',
  COMPLETED: 'Autofill completed',
  PARTIALLY_COMPLETED: 'Needs attention',
  GENERATION_FAILED: 'Local AI generation failed',
  FAILED: 'Autofill needs attention',
  CANCELLED: 'AI autofill cancelled',
} as const;

export type AutofillPhase = keyof typeof workflowLabels;
