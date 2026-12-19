import type { FarolConfig } from './types.js';

/**
 * Cliente de IA independente de fornecedor.
 *  - anthropic: API Messages da Anthropic
 *  - openai: qualquer API compatível com OpenAI (OpenAI, Azure, Gemini, Groq, OpenRouter, DeepSeek, Ollama, LM Studio...)
 * Variáveis de ambiente têm prioridade sobre o farol.config.json. A chave NUNCA fica no config.
 */
export interface AiSettings { provider: 'anthropic' | 'openai'; baseUrl: string; model: string; apiKey?: string }

/** Remove espaços, aspas e \r (quebra de linha do Windows) que vêm grudados ao copiar/colar. */
const clean = (v?: string) => v?.replace(/[\r\n]/g, '').trim().replace(/^["']|["']$/g, '') || undefined;

export function aiSettings(cfg: FarolConfig): { settings?: AiSettings; error?: string } {
  const env = (k: string) => clean(process.env[k]);
  const provider = (env('FAROL_AI_PROVIDER') ?? cfg.ai.provider ?? 'anthropic') as AiSettings['provider'];
  if (provider !== 'anthropic' && provider !== 'openai') return { error: `FAROL_AI_PROVIDER inválido: ${provider} (use anthropic ou openai)` };
  const apiKey = env('FAROL_AI_API_KEY') ?? (provider === 'anthropic' ? env('ANTHROPIC_API_KEY') : env('OPENAI_API_KEY'));
  const baseUrl = (env('FAROL_AI_BASE_URL') ?? cfg.ai.baseUrl ?? (provider === 'anthropic' ? 'https://api.anthropic.com' : 'https://api.openai.com/v1')).replace(/\/+$/, '');
  const model = env('FAROL_AI_MODEL') ?? cfg.ai.model ?? (provider === 'anthropic' ? 'claude-sonnet-5-5' : undefined);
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
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${body.error?.message ?? res.statusText}${hint(res.status, body.error?.message ?? '')}`);
      return (body.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('').trim();
    }
    const res = await fetch(`${s.baseUrl}/chat/completions`, {
      method: 'POST', signal: ctrl.signal,
      headers: { 'content-type': 'application/json', ...(s.apiKey ? { authorization: `Bearer ${s.apiKey}` } : {}) },
      // modelos que raciocinam (Gemini 3, GPT o-series) gastam parte do limite pensando: dá folga
      body: JSON.stringify({ model: s.model, max_tokens: Math.max(maxTokens, 4096), messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }),
    });
    const raw = await res.text();
    let parsed: unknown = {};
    try { parsed = JSON.parse(raw); } catch { /* corpo não-JSON */ }
    // o Gemini devolve erros como lista: [{ error: { message } }]
    const body = (Array.isArray(parsed) ? parsed[0] ?? {} : parsed) as { choices?: Array<{ message?: { content?: string } }>; error?: { message?: string; status?: string } };
    const isHtml = /^\s*<(!doctype|html)/i.test(raw);
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${body.error?.message ?? (isHtml ? 'requisição recusada pelo servidor (página HTML de erro)' : raw.trim().slice(0, 300) || res.statusText)}${hint(res.status, body.error?.message ?? raw)}`);
    const text = body.choices?.[0]?.message?.content?.trim() ?? '';
    if (!text) throw new Error('resposta vazia do modelo (limite de tokens gasto no raciocínio?)');
    return text;
  } finally {
    clearTimeout(timer);
  }
}

/** Dica em português para os erros mais comuns de configuração. */
function hint(status: number, msg: string): string {
  if (/api key|api_key|invalid.*key|unauthenticated|permission/i.test(msg) || status === 401 || status === 403) return '\n     → chave inválida, apagada ou sem permissão: confira FAROL_AI_API_KEY (e abra um terminal novo após trocar).';
  if (/model|not found|does not exist/i.test(msg) || status === 404) return '\n     → modelo não encontrado: confira FAROL_AI_MODEL (o nome exato aparece na lista de modelos do provedor).';
  if (status === 429) return '\n     → limite de uso/cota atingido: espere um pouco ou confira o plano do provedor.';
  return '';
}
