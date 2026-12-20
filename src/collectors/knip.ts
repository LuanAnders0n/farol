import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { CollectorResult, Context } from '../types.js';
import { FAROL_ROOT, makeFinding, parseJsonLoose, resolvePackageBin, runNodeBin } from '../util.js';

interface KnipItem { name: string; line?: number; col?: number }
interface KnipReport { files?: string[]; issues?: Array<Record<string, unknown> & { file: string }> }

const LABELS: Record<string, string> = {
  dependencies: 'Dependência declarada e não usada',
  devDependencies: 'devDependency declarada e não usada',
  unlisted: 'Dependência usada mas não declarada no package.json',
  unresolved: 'Import que não resolve',
  binaries: 'Binário usado mas não declarado',
  exports: 'Export sem uso',
  types: 'Tipo exportado sem uso',
  enumMembers: 'Membro de enum sem uso',
  duplicates: 'Export duplicado',
};

/**
 * Arquivos de configuração não são importados por ninguém: quem os lê é uma ferramenta, pelo nome
 * (vite.config.ts, pwa-assets.config.ts, .eslintrc.cjs, jest.setup.ts...). Para o knip isso parece
 * código morto, mas apagar quebra o build. Ficam de fora do "arquivo não usado".
 */
export const CONFIG_FILE = /(^|\/)([^/]+[.-](config|conf|setup|rc)|\.[^/]+rc|[^/]*(plopfile|gulpfile|gruntfile|config-overrides)[^/]*|setupTests|setupProxy|test-setup|setup-tests|service-?worker|sw)\.[cm]?[jt]sx?$|(^|\/)\.[^/]+rc$/i;

/** Todos os textos do package.json (scripts, campos de ferramentas como "pwa", "icon", "jest"...). */
export function packageJsonStrings(root: string): string[] {
  const out: string[] = [];
  const walk = (v: unknown) => {
    if (typeof v === 'string') out.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.entries(v).forEach(([k, x]) => { out.push(k); walk(x); });
  };
  try { walk(JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))); } catch { /* sem package.json */ }
  return out;
}

/** O arquivo é citado no package.json (pelo caminho ou pelo nome, com ou sem extensão)? */
export function referencedIn(file: string, strings: string[]): boolean {
  const base = path.posix.basename(file);
  const stem = base.replace(/\.[^.]+$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // nome sozinho não basta ("vite build" não cita build.ts): precisa do caminho, do nome com extensão ou de "/nome"
  const asPath = new RegExp(`/${stem}($|[\\s"']|\\.[cm]?[jt]sx?\\b)`);
  return strings.some((s) => s.includes(file) || s.includes(base) || asPath.test(s));
}

export async function knipCollector(ctx: Context): Promise<CollectorResult> {
  const result: CollectorResult = { tool: 'knip', findings: [], warnings: [] };
  const bin = resolvePackageBin('knip', 'knip', ctx.root) ?? resolvePackageBin('knip', 'knip', FAROL_ROOT);
  if (!bin) { result.warnings.push('knip não encontrado.'); return result; }

  const res = await runNodeBin(bin, ['--reporter', 'json', '--no-exit-code', '--no-progress'], ctx.root);
  const report = parseJsonLoose<KnipReport>(res.stdout);
  if (!report) {
    result.warnings.push(`knip falhou (código ${res.code}): ${res.stderr.trim().split('\n').slice(0, 3).join(' | ')}`);
    return result;
  }
  const add = (ruleId: string, message: string, file: string, line = 1) =>
    result.findings.push(makeFinding({
      tool: 'knip', ruleId: `knip/${ruleId}`, message, file, line,
      // import que não resolve tende a ser bug; o resto é limpeza
      severity: ruleId === 'unresolved' || ruleId === 'unlisted' ? 'major' : 'minor',
      category: ruleId === 'unresolved' ? 'bug' : ruleId.endsWith('ependencies') || ruleId === 'unlisted' ? 'dependency' : 'code-smell',
    }, ctx.config.severityOverrides));

  const pkgStrings = packageJsonStrings(ctx.root);
  let skipped = 0;
  for (const f of report.files ?? []) {
    if (CONFIG_FILE.test(f) || referencedIn(f, pkgStrings)) { skipped++; continue; }
    add('files', 'Arquivo não é importado por ninguém (código morto)', f);
  }
  if (skipped) result.metrics = { configFilesSkipped: skipped };
  for (const issue of report.issues ?? []) {
    for (const [key, label] of Object.entries(LABELS)) {
      const raw = issue[key];
      // enumMembers vem como { NomeDoEnum: [...] }
      const items: KnipItem[] = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? Object.values(raw).flat() as KnipItem[] : [];
      for (const it of items) {
        add(key, `${label}: ${it.name ?? '?'}`, issue.file, it.line ?? 1);
      }
    }
  }
  return result;
}
