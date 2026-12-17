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

  for (const f of report.files ?? []) add('files', 'Arquivo não é importado por ninguém (código morto)', f);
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
