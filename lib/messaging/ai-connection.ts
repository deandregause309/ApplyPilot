import { browser } from 'wxt/browser';
import { codexBridge } from '../../core/ai/CodexLocal';
import { codexBridgeOrigin, openAIOrigin, type GenerationProvider } from '../../models/ai';
import { readCodexBridgeToken, readOpenAIKey } from '../storage/ai';

export async function generationConnection(provider: GenerationProvider): Promise<{ ready: boolean; label: string }> {
  if (provider === 'CHATGPT_ASSISTED') return { ready: true, label: 'Manual transfer selected' };
  if (provider === 'OPENAI_API') {
    const [key, allowed] = await Promise.all([readOpenAIKey(), browser.permissions.contains({ origins: [openAIOrigin] })]);
    return key && allowed ? { ready: true, label: 'API configured' } : { ready: false, label: 'Set up OpenAI access in Settings' };
  }
  const [token, allowed] = await Promise.all([readCodexBridgeToken(), browser.permissions.contains({ origins: [codexBridgeOrigin] })]);
  if (!token || !allowed) return { ready: false, label: 'Pair the Codex bridge in Settings' };
  try {
    const result = await codexBridge(token, { action: 'status' });
    return result.signedIn === true ? { ready: true, label: 'Connected' } : { ready: false, label: 'Run codex login to connect' };
  } catch (error) {
    return { ready: false, label: error instanceof Error ? error.message : 'Check the Codex bridge in Settings' };
  }
}
