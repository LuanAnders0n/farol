import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Category, CollectorResult, Context, Finding, Severity } from '../types.js';
import { FAROL_ROOT, cacheDir, findTool, makeFinding, parseJsonLoose, resolvePackageBin, run, runNodeBin, toRepoPath } from '../util.js';

// ---------------- Ruff: bugs, segurança (regras do Bandit) e más práticas ----------------

/** Conjunto padrão do Farol quando o projeto não configura o Ruff: foco em bug e segurança, não em estilo. */
const RUFF_SELECT = 'E9,E722,F,B,S,PLE,PLW,ASYNC,BLE,T10,T20,RUF';

interface RuffItem { code: string | null; message: string; filename: string; location: { row: number; column: number }; end_location?: { row: number }; url?: string | null }

/** Regras de segurança graves (execução de código, injeção, desserialização insegura). */
const RUFF_CRITICAL_SEC = /^S(102|301|302|307|5\d\d|60[2-8]|608|701|702)$/;
/** Bugs graves: nome indefinido, comparação errada, erro de sintaxe e afins. */
const RUFF_CRITICAL_BUG = /^(F821|F822|F823|F632|F7\d\d|F811|PLE\d+|B(006|008|017|018|023|025|026|029|032|035))$/;

export function classifyRuff(code: string | null): { severity: Severity; category: Category } {
  if (!code) return { severity: 'blocker', category: 'bug' }; // erro de sintaxe
  if (code.startsWith('S')) return { severity: RUFF_CRITICAL_SEC.test(code) ? 'critical' : 'major', category: 'vulnerability' };
  if (RUFF_CRITICAL_BUG.test(code) || code.startsWith('E9')) return { severity: 'critical', category: 'bug' };
  if (/^(B|PLW|ASYNC|BLE|E722|T10|RUF006)/.test(code)) return { severity: 'major', category: 'bug' };
  return { severity: 'minor', category: 'code-smell' }; // F401 import sem uso, T20 print, etc.
}

function projectConfiguresRuff(root: string): boolean {
  if (existsSync(path.join(root, 'ruff.toml')) || existsSync(path.join(root, '.ruff.toml'))) return true;
  const pyproject = path.join(root, 'pyproject.toml');
  return existsSync(pyproject) && /^\[tool\.ruff(\.lint)?\]/m.test(readFileSync(pyproject, 'utf8'));
}

export async function ruffCollector(ctx: Context): Promise<CollectorResult> {
  const result: CollectorResult = { tool: 'ruff', findings: [], warnings: [] };
  const tool = await findTool('ruff', ctx.root);
  if (!tool) {
    result.warnings.push('Ruff não encontrado. Instale com: pip install ruff (ou uv tool install ruff).');
    result.failed = true;
    return result;
  }
  const targets = ctx.files ? ctx.files.filter((f) => f.endsWith('.py')).map((f) => path.relative(ctx.root, f)) : ['.'];
  if (!targets.length) return result;
  const args = ['check', '--output-format', 'json', '--no-fix', '--exit-zero', '--cache-dir', cacheDir(ctx.root, 'ruff')];
  if (!projectConfiguresRuff(ctx.root)) {
    args.push('--select', RUFF_SELECT,
      // assert é normal em teste
      '--config', 'lint.per-file-ignores = { "**/test_*.py" = ["S101"], "**/*_test.py" = ["S101"], "**/tests/**" = ["S101"], "**/conftest.py" = ["S101"] }');
    for (const g of ctx.config.ignore) args.push('--extend-exclude', g);
  }
  args.push(...targets);
  const res = await run(tool, args, { cwd: ctx.root, timeoutMs: 10 * 60_000 });
  let items: RuffItem[];
  try { items = JSON.parse(res.stdout) as RuffItem[]; } catch {
    result.warnings.push(`Ruff falhou (código ${res.code}): ${res.stderr.trim().split('\n')[0] ?? ''}`);
    result.failed = true;
    return result;
  }
  for (const r of items) {
    result.findings.push(makeFinding({
      tool: 'ruff', ruleId: r.code ? `ruff/${r.code}` : 'ruff/syntax-error', message: r.message, ...classifyRuff(r.code),
      file: toRepoPath(ctx.root, r.filename), line: r.location.row, endLine: r.end_location?.row, column: r.location.column,
      helpUri: r.url ?? undefined,
    } satisfies Omit<Finding, 'fingerprint'>, ctx.config.severityOverrides));
  }
  return result;
}

// ---------------- Pyright: erros de tipo ----------------

interface PyrightDiag { file: string; severity: 'error' | 'warning' | 'information'; message: string; rule?: string; range: { start: { line: number; character: number }; end: { line: number } } }

const MISSING_IMPORT = new Set(['reportMissingImports', 'reportMissingModuleSource']);

export async function pyrightCollector(ctx: Context): Promise<CollectorResult> {
  const result: CollectorResult = { tool: 'pyright', findings: [], warnings: [] };
  const bin = resolvePackageBin('pyright', 'pyright', ctx.root) ?? resolvePackageBin('pyright', 'pyright', FAROL_ROOT);
  if (!bin) { result.warnings.push('Pyright não encontrado.'); return result; }
  const args = ['--outputjson'];
  // usa o ambiente virtual do projeto para resolver os imports, se houver
  for (const v of ['.venv', 'venv']) {
    const py = process.platform === 'win32' ? path.join(ctx.root, v, 'Scripts', 'python.exe') : path.join(ctx.root, v, 'bin', 'python');
    if (existsSync(py)) { args.push('--pythonpath', py); break; }
  }
  const res = await runNodeBin(bin, args, ctx.root, 15 * 60_000);
  const json = parseJsonLoose<{ generalDiagnostics?: PyrightDiag[] }>(res.stdout);
  if (!json?.generalDiagnostics) {
    result.warnings.push(`Pyright falhou (código ${res.code}): ${res.stderr.trim().split('\n')[0] ?? ''}`);
    return result;
  }
  let missing = 0;
  const ignoreDirs = /(^|\/)(\.venv|venv|node_modules|site-packages|__pycache__|build|dist|\.farol)\//;
  for (const d of json.generalDiagnostics) {
    const file = toRepoPath(ctx.root, d.file);
    if (ignoreDirs.test(file)) continue;
    // imports não resolvidos = dependências não instaladas, não bug do código: vira um aviso só
    if (d.rule && MISSING_IMPORT.has(d.rule)) { missing++; continue; }
    if (d.severity === 'information') continue;
    // nome indefinido já vem do Ruff (F821): evita o mesmo achado duas vezes
    if (d.rule === 'reportUndefinedVariable' && ctx.config.collectors.ruff !== false) continue;
    result.findings.push(makeFinding({
      tool: 'pyright', ruleId: `pyright/${d.rule ?? 'error'}`, message: d.message.split('\n')[0]!,
      // Python não compila: erro de tipo é bug provável (major), não quebra de build
      severity: d.severity === 'error' ? 'major' : 'minor', category: 'bug',
      file, line: d.range.start.line + 1, endLine: d.range.end.line + 1, column: d.range.start.character + 1,
      helpUri: d.rule ? `https://microsoft.github.io/pyright/#/configuration?id=${d.rule.toLowerCase()}` : undefined,
    }, ctx.config.severityOverrides));
  }
  if (missing) result.warnings.push(`${missing} import(s) não resolvido(s): instale as dependências num .venv na raiz do projeto para o Pyright checar os tipos delas.`);
  return result;
}

// ---------------- pip-audit: dependências vulneráveis ----------------

interface PipAudit { dependencies?: Array<{ name: string; version?: string; vulns?: Array<{ id: string; fix_versions?: string[]; aliases?: string[]; description?: string }> }> }

export async function pipAuditCollector(ctx: Context): Promise<CollectorResult> {
  const result: CollectorResult = { tool: 'pip-audit', findings: [], warnings: [] };
  const reqs = ['requirements.txt', 'requirements-prod.txt', 'requirements/base.txt', 'requirements/prod.txt'].filter((f) => existsSync(path.join(ctx.root, f)));
  const hasPyproject = existsSync(path.join(ctx.root, 'pyproject.toml'));
  if (!reqs.length && !hasPyproject) return result;
  const tool = await findTool('pip-audit', ctx.root);
  if (!tool) { result.warnings.push('pip-audit não encontrado (pip install pip-audit): dependências Python não verificadas.'); return result; }

  const targets: Array<{ args: string[]; file: string }> = reqs.length
    ? reqs.map((r) => ({ args: ['-r', r], file: r }))
    : [{ args: ['.'], file: 'pyproject.toml' }];
  for (const t of targets) {
    const res = await run(tool, [...t.args, '-f', 'json', '--progress-spinner', 'off'], { cwd: ctx.root, timeoutMs: 15 * 60_000 });
    const json = parseJsonLoose<PipAudit>(res.stdout);
    if (!json?.dependencies) { result.warnings.push(`pip-audit falhou em ${t.file} (código ${res.code}): ${res.stderr.trim().split('\n').slice(-1)[0] ?? ''}`); continue; }
    for (const dep of json.dependencies) {
      const vulns = [...new Map((dep.vulns ?? []).map((v) => [v.id, v])).values()];
      if (!vulns.length) continue;
      const fixes = [...new Set(vulns.flatMap((v) => v.fix_versions ?? []))];
      result.findings.push(makeFinding({
        tool: 'pip-audit', ruleId: `pip-audit/${dep.name}`, category: 'dependency',
        // o pip-audit não informa severidade: vulnerabilidade conhecida em dependência = major
        severity: 'major',
        message: `Dependência vulnerável ${dep.name} ${dep.version ?? ''}: ${vulns.length} falha(s)${fixes.length ? `, corrigido em ${fixes.join(', ')}` : ''}`,
        details: vulns.map((v) => `${v.id}${v.aliases?.length ? ` (${v.aliases.join(', ')})` : ''}: ${(v.description ?? '').slice(0, 200)}`),
        file: t.file, line: 1, helpUri: `https://osv.dev/vulnerability/${vulns[0]!.id}`,
      }, ctx.config.severityOverrides));
    }
  }
  return result;
}
