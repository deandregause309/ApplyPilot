import { browser } from 'wxt/browser';
import type { OllamaConnection } from '../../core/ai/Ollama';

export async function localAIConnection(): Promise<OllamaConnection & { model: string }> {
  const reply = await browser.runtime.sendMessage({ type: 'applypilot/ollama-connection' });
  if (!reply) throw new Error('Could not reach the Local AI worker. Reopen ApplyPilot and retry.');
  return reply;
}
