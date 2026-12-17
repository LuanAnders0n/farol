import type { FarolConfig } from './types.js';

/**
 * Cliente de IA independente de fornecedor.
 *  - anthropic: API Messages da Anthropic
 *  - openai: qualquer API compatível com OpenAI (OpenAI, Azure, Gemini, Groq, OpenRouter, DeepSeek, Ollama, LM Studio...)
 * Variáveis de ambiente têm prioridade sobre o farol.config.json. A chave NUNCA fica no config.
 */
export interface AiSettings { provider: 'anthropic' | 'openai'; baseUrl: string; model: string; apiKey?: string }

export function aiSettings(cfg: FarolConfig): { settings?: AiSettings; error?: string } {
  const provider = (process.env.FAROL_AI_PROVIDER ?? cfg.ai.provider ?? 'anthropic') as AiSettings['provider'];
  if (provider !== 'anthropic' && provider !== 'openai') return { error: `FAROL_AI_PROVIDER inválido: ${provider} (use anthropic ou openai)` };
  const apiKey = process.env.FAROL_AI_API_KEY ?? (provider === 'anthropic' ? process.env.ANTHROPIC_API_KEY : process.env.OPENAI_API_KEY);
  const baseUrl = (process.env.FAROL_AI_BASE_URL ?? cfg.ai.baseUrl ?? (provider === 'anthropic' ? 'https://api.anthropic.com' : 'https://api.openai.com/v1')).replace(/\/+$/, '');
  const model = process.env.FAROL_AI_MODEL ?? cfg.ai.model ?? (provider === 'anthropic' ? 'claude-sonnet-5-5' : undefined);
  if (!model) return { error: 'Defina o modelo em FAROL_AI_MODEL (ex.: gpt-4.1-mini, gemini-2.5-flash, qwen2.5-coder).' };
  const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])/.test(baseUrl);
  if (!apiKey && !isLocal) return { error: 'Defina a chave em FAROL_AI_API_KEY (ou use um modelo local, ex.: Ollama, com FAROL_AI_BASE_URL=http://localhost:11434/v1).' };
  return { settings: { provider, baseUrl, model, apiKey } };
}

export async function complete(s: AiSettings, system: string, user: string, maxTokens = 900): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 120_000);
  try {
    if (s.provider === 'anthropic') {
      const res = await fetch(`${s.baseUrl}/v1/messages`, {
        method: 'POST', signal: ctrl.signal,
        headers: { 'content-type': 'application/json', 'x-api-key': s.apiKey ?? '', 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: s.model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] }),
      });
      const body = (await res.json().catch(() => ({}))) as { content?: Array<{ type: string; text?: string }>; error?: { message?: string } };
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${body.error?.message ?? res.statusText}`);
      return (body.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('').trim();
    }
    const res = await fetch(`${s.baseUrl}/chat/completions`, {
      method: 'POST', signal: ctrl.signal,
      headers: { 'content-type': 'application/json', ...(s.apiKey ? { authorization: `Bearer ${s.apiKey}` } : {}) },
      body: JSON.stringify({ model: s.model, max_tokens: maxTokens, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }),
    });
    const body = (await res.json().catch(() => ({}))) as { choices?: Array<{ message?: { content?: string } }>; error?: { message?: string } };
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${body.error?.message ?? res.statusText}`);
    return body.choices?.[0]?.message?.content?.trim() ?? '';
  } finally {
    clearTimeout(timer);
  }
}
