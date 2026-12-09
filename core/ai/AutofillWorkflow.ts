export const workflowLabels = {
  IDLE: '',
  SCANNING: 'Scanning application…',
  FILLING_PROFILE_FIELDS: 'Filling ready fields…',
  COLLECTING_AI_QUESTIONS: 'Collecting unanswered required questions…',
  PREPARING_PROMPT: 'Preparing AI request…',
  GENERATING_AI_ANSWERS: 'Generating AI answers…',
  WAITING_FOR_USER_TRANSFER: 'Waiting for ChatGPT transfer',
  RESPONSE_RECEIVED: 'AI response received',
  PARSING_RESPONSE: 'Validating AI answers…',
  REVIEW_REQUIRED: 'Review AI answers before filling',
  FILLING_TEXTAREAS: 'Filling approved answers…',
  VERIFYING: 'Checking textarea values…',
  COMPLETED: 'Autofill finished',
  PARTIALLY_COMPLETED: 'Autofill finished with fields remaining',
  FAILED: 'Autofill needs attention',
  CANCELLED: 'AI autofill cancelled',
} as const;

export type AutofillPhase = keyof typeof workflowLabels;
