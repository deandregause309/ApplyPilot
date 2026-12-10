import { isLocalOllamaModel, ollamaEndpoint, type GenerationPreferences } from '../../models/ai';
import { batchPromptParts, buildBatchPrompt, parseGenerationResponse, prepareGeneration,
  type AnswerProvider, type GenerationRequest } from './AnswerGeneration';
import { generalKnowledgeQuestion } from './BackgroundDraftPolicy';

type ConnectionState = 'connected' | 'disconnected' | 'no-models' | 'model-unavailable' | 'error';
export interface OllamaConnection { state: ConnectionState; models: string[]; message: string }
type Configuration = Pick<GenerationPreferences, 'endpoint' | 'model' | 'timeoutSeconds'>;
interface ChatRequest {
  model: string;
  stream: false;
  messages: { role: 'system' | 'user'; content: string }[];
  format: 'json' | Record<string, unknown>;
  options: { temperature: number };
}
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

class OllamaError extends Error {
  constructor(message: string, readonly state: ConnectionState = 'error') { super(message); }
}

async function requestJson(configuration: Configuration, path: '/api/tags' | '/api/show' | '/api/chat', signal: AbortSignal,
  body?: ChatRequest | { model: string }): Promise<unknown> {
  const endpoint = ollamaEndpoint(configuration.endpoint);
  if (!endpoint) throw new OllamaError('Use a loopback HTTP endpoint such as http://localhost:11434.');
  let response: Response;
  try {
    response = await fetch(endpoint + path, {
      signal, redirect: 'error', credentials: 'omit', cache: 'no-store',
      ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new OllamaError('Ollama is not running or cannot be reached. Start Ollama and check the loopback endpoint.', 'disconnected');
  }
  if (response.status === 403) throw new OllamaError('Ollama refused this extension origin. Add the exact ApplyPilot origin to OLLAMA_ORIGINS and restart Ollama.');
  if (response.status === 404 && path !== '/api/tags') {
    throw new OllamaError('The selected model is unavailable. Check installed models in Local AI settings.', 'model-unavailable');
  }
  if (!response.ok) {
    if (path === '/api/chat' && response.status === 400 && body && 'format' in body && body.format !== 'json') {
      const problem = await response.json().catch(() => null);
      if (isRecord(problem) && typeof problem.error === 'string' &&
        /cannot unmarshal object.*format|format.*(?:must be|expected|only supports).*(?:string|json)/i.test(problem.error)) {
        return requestJson(configuration, path, signal, { ...body, format: 'json' });
      }
    }
    throw new OllamaError(`Ollama returned HTTP ${response.status}. Check the Ollama logs and retry.`);
  }
  try { return await response.json(); }
  catch (error) {
    if (signal.aborted) throw error;
    throw new OllamaError('Ollama returned invalid JSON. Check that the endpoint serves the Ollama API.');
  }
}

async function discover(configuration: Configuration, signal: AbortSignal): Promise<OllamaConnection> {
  const response = await requestJson(configuration, '/api/tags', signal);
  if (!isRecord(response) || !Array.isArray(response.models) ||
    response.models.some((model: unknown) => !isRecord(model) || typeof (model.model ?? model.name) !== 'string')) {
    throw new OllamaError('Ollama returned an invalid installed model list.');
  }
  const models = [...new Set(response.models.flatMap((model) => {
    const name = (model.model ?? model.name) as string;
    return isLocalOllamaModel(name) && !model.remote_model && !model.remote_host ? [name] : [];
  }))].sort();
  if (!models.length) return { state: 'no-models', models, message: 'No local AI model installed. Run ollama pull qwen2.5:7b.' };
  if (!models.includes(configuration.model)) {
    return { state: 'model-unavailable', models, message: 'Selected model unavailable. Choose an installed local model in Settings.' };
  }
  return { state: 'connected', models, message: 'Connected' };
}

async function verifyLocalModel(configuration: Configuration, signal: AbortSignal) {
  // /api/show exposes remote aliases, including models whose names lack a cloud suffix.
  const model = await requestJson(configuration, '/api/show', signal, { model: configuration.model });
  if (!isRecord(model) || !isRecord(model.details)) throw new OllamaError('Ollama returned invalid model details.');
  if (model.remote_model || model.remote_host) {
    throw new OllamaError('Selected model points to a remote service. Select an installed offline model.', 'model-unavailable');
  }
}

export async function checkOllama(configuration: Configuration): Promise<OllamaConnection> {
  const signal = AbortSignal.timeout(4_000);
  let models: string[] = [];
  try {
    const result = await discover(configuration, signal);
    models = result.models;
    if (result.state === 'connected') await verifyLocalModel(configuration, signal);
    return result;
  }
  catch (error) {
    return { state: error instanceof OllamaError ? error.state : 'error', models,
      message: signal.aborted ? 'Ollama connection timed out. Check the server and endpoint.' :
        error instanceof OllamaError ? error.message : 'Could not check the Ollama connection.' };
  }
}

export function ollamaChatRequest(request: GenerationRequest): ChatRequest {
  const questionId = { type: 'string', enum: request.questions.map(({ id }) => id) };
  const format = {
    type: 'object', additionalProperties: false, required: ['schemaVersion', 'requestId', 'answers'],
    properties: {
      schemaVersion: { type: 'integer', enum: [1] },
      requestId: { type: 'string', enum: [request.requestId] },
      answers: { type: 'array', minItems: request.questions.length, maxItems: request.questions.length,
        items: { type: 'object', additionalProperties: false, required: ['questionId', 'status', 'answer'], properties: {
          questionId, status: { type: 'string', enum: ['ready', 'needs_information'] },
          answer: { type: 'string' }, missingInformation: { type: 'array', maxItems: 30, items: { type: 'string', minLength: 1, maxLength: 1000 } },
        } },
      },
    },
  };
  const general = request.questions.filter(generalKnowledgeQuestion).map(({ id }) => id);
  const { instructions, input } = batchPromptParts(request, true, general.length === request.questions.length);
  return { model: request.preferences.model, stream: false, format, options: { temperature: 0.3 },
    messages: [
      { role: 'system', content: instructions + '\nFor general-knowledge answers, explain the function and its practical benefit in neutral third person. ' +
        'Answer common definitions from general knowledge with status ready. Missing applicant facts are irrelevant to these definitions. ' +
        'Avoid addressing the reader, making guarantees, or drawing unsupported conclusions. ' +
        'Use no applicant or job facts for these general-knowledge question IDs: ' + JSON.stringify(general) },
      { role: 'user', content: input },
    ],
  };
}

export const ollama = {
  name: 'Ollama', type: 'OLLAMA_LOCAL',
  capabilities: { transport: 'api', structuredOutput: true, batch: true },
  prepare: prepareGeneration, prompt: buildBatchPrompt,
  importResponse: (input, request, current) => parseGenerationResponse(input, request, current, {
    id: 'OLLAMA_LOCAL', allowChangedQuestions: true,
  }),
  async generate(request: GenerationRequest, cancellation: AbortSignal) {
    const configuration = request.preferences;
    const timeout = AbortSignal.timeout(configuration.timeoutSeconds * 1000);
    const signal = AbortSignal.any([timeout, cancellation]);
    try {
      const connection = await discover(configuration, signal);
      if (connection.state !== 'connected') throw new OllamaError(connection.message, connection.state);
      await verifyLocalModel(configuration, signal);
      const response = await requestJson(configuration, '/api/chat', signal, ollamaChatRequest(request));
      if (!isRecord(response) || response.done !== true || response.done_reason === 'length' ||
        !isRecord(response.message) || typeof response.message.content !== 'string' || !response.message.content.trim()) {
        throw new OllamaError('Ollama returned an incomplete or invalid chat response.');
      }
      return response.message.content;
    } catch (error) {
      if (timeout.aborted && !cancellation.aborted) throw new OllamaError('Local AI generation timed out. Increase the request timeout or use a smaller local model.');
      throw error;
    }
  },
} satisfies Omit<AnswerProvider, 'generate'> & { generate(request: GenerationRequest, signal: AbortSignal): Promise<string> };
