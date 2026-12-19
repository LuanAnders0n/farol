import { existsSync } from 'node:fs';
import path from 'node:path';
import type { Category, CollectorResult, Context, Severity, Stack } from '../types.js';
import { makeFinding, parseJsonLoose, run, toRepoPath } from '../util.js';

interface SemgrepResult {
  check_id: string; path: string;
  start: { line: number; col: number }; end: { line: number };
  extra: { message: string; severity: string; metadata?: { category?: string; source?: string; references?: string[]; cwe?: string | string[] } };
}

const DEFAULT_CONFIGS: Record<Stack, string[]> = { node: ['p/javascript', 'p/typescript'], dotnet: ['p/csharp'], python: ['p/python'], java: ['p/java'] };
const SEV: Record<string, Severity> = { ERROR: 'critical', WARNING: 'major', INFO: 'minor' };
/** Pasta de regras próprias do time (YAML do Semgrep), se existir no repositório */
export const LOCAL_RULES_DIR = 'farol-rules';

/** Opcional: só roda se o Semgrep estiver instalado (pip install semgrep). */
export async function semgrepCollector(ctx: Context, stacks: Stack[]): Promise<CollectorResult> {
  const result: CollectorResult = { tool: 'semgrep', findings: [], warnings: [] };
  const env = { SEMGREP_ENABLE_VERSION_CHECK: '0', SEMGREP_SEND_METRICS: 'off' };
  const configs = [...(ctx.config.semgrep.configs ?? stacks.flatMap((s) => DEFAULT_CONFIGS[s]))];
  if (existsSync(path.join(ctx.root, LOCAL_RULES_DIR))) configs.push(LOCAL_RULES_DIR);

  const args = ['scan', '--json', '--metrics=off', '--quiet', '--disable-version-check', '--timeout', '30'];
  for (const c of configs) args.push('--config', c);
  for (const g of ctx.config.ignore) args.push('--exclude', g.replace(/^\*\*\//, '').replace(/\/\*\*$/, ''));
  args.push(...(ctx.files?.map((f) => path.relative(ctx.root, f)) ?? ['.']));

  const res = await run('semgrep', args, { cwd: ctx.root, env, timeoutMs: 10 * 60_000 });
  if (res.notFound) { result.warnings.push('Semgrep não instalado (opcional: pip install semgrep).'); return result; }
  const json = parseJsonLoose<{ results?: SemgrepResult[]; errors?: Array<{ message?: string; level?: string }> }>(res.stdout);
  if (!json?.results) {
    const why = json?.errors?.map((e) => e.message?.split('\n')[0]).filter(Boolean).join(' | ') || (res.stderr || res.stdout).trim().split('\n').slice(-2).join(' | ');
    result.warnings.push(`Semgrep falhou (código ${res.code}): ${why || 'sem detalhes'}. As regras do registry (p/...) precisam de acesso a semgrep.dev.`);
    return result;
  }
  for (const e of json.errors ?? []) if (e.level === 'error') result.warnings.push(`Semgrep: ${e.message?.split('\n')[0]}`);
  for (const r of json.results) {
    const meta = r.extra.metadata ?? {};
    const category: Category = meta.category === 'security' ? 'vulnerability' : meta.category === 'correctness' ? 'bug' : 'code-smell';
    result.findings.push(makeFinding({
      tool: 'semgrep', ruleId: r.check_id.replace(/^.*?\.(?=[^.]+\.[^.]+$)/, ''),
      message: r.extra.message.trim().split('\n')[0]!, severity: SEV[r.extra.severity] ?? 'major', category,
      file: toRepoPath(ctx.root, path.resolve(ctx.root, r.path)), line: r.start.line, endLine: r.end.line, column: r.start.col,
      helpUri: meta.source ?? meta.references?.[0],
    }, ctx.config.severityOverrides));
  }
  return result;
}
