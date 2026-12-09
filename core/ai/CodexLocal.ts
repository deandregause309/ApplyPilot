import { batchPromptParts, parseGenerationResponse, prepareGeneration, type AnswerProvider } from './AnswerGeneration';

export const codexLocal = {
  name: 'Codex Local', type: 'CODEX_LOCAL',
  capabilities: { transport: 'api', batch: true, structuredOutput: true },
  prepare: prepareGeneration,
  prompt: (request) => {
    const { instructions, input } = batchPromptParts(request, request.preferences.includeJobDescription);
    return `${instructions}\n\n${input}`;
  },
  importResponse: (input, request, current) => parseGenerationResponse(input, request, current, { id: 'Codex Local', allowChangedQuestions: true }),
} satisfies AnswerProvider;

export async function codexBridge(token: string, command: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const deadline = AbortSignal.timeout(7000);
  let response: Response;
  try {
    response = await fetch('http://127.0.0.1:37641/v1', { method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store',
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(command) });
  } catch {
    signal?.throwIfAborted();
    if (deadline.aborted) throw new Error('The Codex bridge timed out. Check that it is running and retry Autofill.');
    throw new Error('Could not reach the Codex bridge. Start it and check AI settings.');
  }
  if (response.status === 401 || response.status === 403) throw new Error('Codex bridge pairing failed. Check the extension ID and pairing token.');
  if (response.status === 404) throw new Error('The Codex bridge no longer has this request. Retry Autofill.');
  if (!response.ok) throw new Error('The Codex bridge rejected the request. Retry with fewer questions after current requests finish.');
  return await response.json() as Record<string, unknown>;
}
