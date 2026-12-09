import { batchPromptParts, buildBatchPrompt, parseGenerationResponse, prepareGeneration, type AnswerProvider, type GenerationRequest } from './AnswerGeneration';

export const openAITimeout = 27_000;
const endpoint = 'https://api.openai.com/v1/responses';
const object = (properties: Record<string, unknown>) => ({
  type: 'object', properties, required: Object.keys(properties), additionalProperties: false,
});

export function openAIRequest(request: GenerationRequest) {
  const common = { questionId: { type: 'string', enum: request.questions.map(({ id }) => id) }, answer: { type: 'string' } };
  const status = (value: string) => ({ type: 'string', enum: [value] });
  const schema = object({
    schemaVersion: { type: 'integer', enum: [1] },
    requestId: { type: 'string', enum: [request.requestId] },
    answers: { type: 'array', items: { anyOf: [
      object({ ...common, status: status('ready') }),
      object({ ...common, status: status('needs_information'), missingInformation: { type: 'array', items: { type: 'string' } } }),
    ] } },
  });
  return {
    model: request.preferences.model, ...batchPromptParts(request), store: false,
    max_output_tokens: Math.min(16_000, 1200 + request.questions.length * 450),
    text: { format: { name: 'application_answers', type: 'json_schema', strict: true, schema } },
  };
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const records = (value: unknown) => Array.isArray(value) ? value.map(record) : [];

export function readOpenAIResponse(payload: unknown) {
  const response = record(payload);
  if (response.status === 'incomplete') throw new Error('OpenAI returned an incomplete response. Try fewer questions or a different model.');
  if (response.status !== 'completed') throw new Error('OpenAI did not complete this request. Try again.');
  const parts = records(response.output).filter(({ type, role }) => type === 'message' && role === 'assistant')
    .flatMap(({ content }) => records(content));
  if (parts.some(({ type }) => type === 'refusal')) throw new Error('OpenAI declined this request. Review the questions or use ChatGPT Assisted.');
  const text = parts.flatMap((part) => part.type === 'output_text' && typeof part.text === 'string' ? [part.text] : []).join('');
  if (!text || text.length > 2_000_000) throw new Error('OpenAI returned no usable structured answer batch.');
  return text;
}

function responseError(status: number, payload: unknown) {
  const code = record(record(payload).error).code;
  if (status === 401 || status === 403) return 'OpenAI rejected access. Check the API key and project permissions.';
  if (status === 429) return code === 'insufficient_quota' ? 'The OpenAI project has insufficient quota. Check billing and limits.' :
    'OpenAI rate limited this request. Wait briefly and retry.';
  if (status === 400 || status === 404) return 'OpenAI rejected the request. Check that the configured model supports Structured Outputs.';
  return 'OpenAI could not complete the request. Try again or use ChatGPT Assisted.';
}

export async function generateWithOpenAI(request: GenerationRequest, credential: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const timeout = AbortSignal.timeout(openAITimeout);
  try {
    const response = await fetch(endpoint, {
      method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.any([signal, timeout]),
      headers: { Authorization: 'Bearer ' + credential, 'Content-Type': 'application/json' },
      body: JSON.stringify(openAIRequest(request)),
    });
    const payload: unknown = await response.json().catch(() => undefined);
    signal.throwIfAborted();
    timeout.throwIfAborted();
    if (!response.ok) throw new Error(responseError(response.status, payload));
    return readOpenAIResponse(payload);
  } catch (error) {
    signal.throwIfAborted();
    if (timeout.aborted) throw new Error('OpenAI generation timed out. Retry with fewer questions.', { cause: error });
    if (error instanceof TypeError) throw new Error('Could not reach OpenAI. Check the network and API access in Settings.', { cause: error });
    throw error;
  }
}

export const openAI = {
  name: 'OpenAI API', type: 'OPENAI_API',
  capabilities: { transport: 'api', batch: true, structuredOutput: true },
  prepare: prepareGeneration, prompt: buildBatchPrompt, generate: generateWithOpenAI,
  importResponse: (input, request, current) => parseGenerationResponse(input, request, current, { id: 'OpenAI API', allowChangedQuestions: true }),
} satisfies AnswerProvider;
