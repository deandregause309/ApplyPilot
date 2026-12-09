import { buildBatchPrompt, parseGenerationResponse, prepareGeneration, type AnswerProvider } from './AnswerGeneration';
import { chatGptUrl } from '../../models/ai';
export const chatGpt = {
  name: 'ChatGPT',
  type: 'CHATGPT_ASSISTED',
  url: chatGptUrl,
  capabilities: { transport: 'manual', batch: true, structuredOutput: true },
  prepare: prepareGeneration,
  prompt: buildBatchPrompt,
  importResponse: (input, request, current) => parseGenerationResponse(input, request, current, { id: 'ChatGPT' }),
} satisfies AnswerProvider;
