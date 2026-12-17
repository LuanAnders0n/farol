import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { detectNodeFlavor } from '../detect.js';
import type { Category, CollectorResult, Context, Finding, Severity } from '../types.js';
import { FAROL_ROOT, makeFinding, readJson, resolvePackageBin, runNodeBin, toRepoPath } from '../util.js';

interface EslintMessage { ruleId: string | null; severity: 1 | 2; message: string; line?: number; endLine?: number; column?: number; fatal?: boolean }
interface EslintFile { filePath: string; messages: EslintMessage[] }

/** Regras cujo achado é bug de verdade (não estilo) e merecem severidade crítica. */
const CRITICAL_RULES = new Set([
  '@typescript-eslint/no-floating-promises', '@typescript-eslint/no-misused-promises', '@typescript-eslint/await-thenable',
  'no-unsafe-finally', 'no-self-compare', 'no-unreachable-loop', 'no-constant-binary-expression', 'no-dupe-keys',
  'no-unsafe-optional-chaining', 'no-cond-assign', 'use-isnan', 'valid-typeof', 'no-func-assign', 'no-import-assign',
  'sonarjs/no-all-duplicated-branches', 'sonarjs/no-identical-expressions', 'sonarjs/no-use-of-empty-return-value',
  'sonarjs/no-element-overwrite', 'sonarjs/no-ignored-return', 'sonarjs/no-identical-conditions',
  'react-hooks/rules-of-hooks', 'react/no-direct-mutation-state',
]);
const SECURITY_RULES = /^(react\/no-danger|react\/jsx-no-target-blank|react\/jsx-no-script-url|no-eval|no-implied-eval|no-new-func|sonarjs\/(no-hardcoded-(passwords|ip|secrets)|code-eval|insecure-|pseudo-random|no-clear-text-protocols|cookie-no-httponly|unverified-|weak-ssl|hashing|encryption|os-command|sql-queries|xss|disabled-auto-escaping|no-unsafe-unzip|content-security-policy|link-with-target-blank))/;
const BUG_RULES = /^(react-hooks\/exhaustive-deps|react\/(jsx-key|no-unstable-nested-components|jsx-no-constructed-context-values|no-array-index-key|void-dom-elements-no-children|no-children-prop)|@angular-eslint\/(no-lifecycle-call|contextual-lifecycle|no-output-native|no-input-rename|use-lifecycle-interface)|no-(unreachable|undef|dupe|unsafe|self|cond-assign|constant|sparse|func-assign|import-assign|loss-of-precision)|use-isnan|valid-typeof|@typescript-eslint\/(no-floating|no-misused|await-thenable|no-unnecessary-condition|switch-exhaustiveness)|sonarjs\/(no-(all-duplicated|identical|use-of-empty|element-overwrite|ignored-return|collection-size|gratuitous|redundant-assignments|empty-collection|invariant-returns|unthrown-error|array-delete|in-misuse|misleading-array-reverse|alphabetical-sort)))/;

function classify(ruleId: string, eslintSeverity: 1 | 2): { severity: Severity; category: Category } {
  if (SECURITY_RULES.test(ruleId)) return { severity: ruleId.startsWith('react/') ? 'major' : 'critical', category: 'vulnerability' };
  if (CRITICAL_RULES.has(ruleId)) return { severity: 'critical', category: 'bug' };
  const category: Category = BUG_RULES.test(ruleId) ? 'bug' : 'code-smell';
  // bug com cara de bug é no mínimo major, mesmo que a regra esteja como 'warn'
  return { severity: eslintSeverity === 2 || category === 'bug' ? 'major' : 'minor', category };
}

function projectHasEslintConfig(root: string): boolean {
  return readdirSync(root).some((f) => /^eslint\.config\.(js|mjs|cjs|ts|mts|cts)$/.test(f));
}

export async function eslintCollector(ctx: Context): Promise<CollectorResult> {
  const result: CollectorResult = { tool: 'eslint', findings: [], warnings: [] };
  const outFile = path.join(ctx.outDir, 'raw', 'eslint.json');
  const useProject = projectHasEslintConfig(ctx.root);

  // Usa o ESLint do projeto com a config do projeto; senão, o ESLint e a config do Farol.
  const bin = useProject
    ? resolvePackageBin('eslint', 'eslint', ctx.root) ?? resolvePackageBin('eslint', 'eslint', FAROL_ROOT)
    : resolvePackageBin('eslint', 'eslint', FAROL_ROOT);
  if (!bin) { result.warnings.push('ESLint não encontrado.'); result.failed = true; return result; }

  const targets = ctx.files
    ? ctx.files.filter((f) => /\.(c|m)?(j|t)sx?$/.test(f)).map((f) => path.relative(ctx.root, f))
    : ['.'];
  if (!targets.length) return result;
  const args = [...targets, '--format', 'json', '--output-file', outFile, '--no-error-on-unmatched-pattern'];
  if (!useProject) args.push('--config', path.join(FAROL_ROOT, 'configs', 'eslint.config.js'));
  process.env.FAROL_ROOT = ctx.root;
  process.env.FAROL_IGNORE = ctx.config.ignore.join(',');
  const flavor = detectNodeFlavor(ctx.root);
  process.env.FAROL_RUNTIME = flavor.runtime;
  process.env.FAROL_FRAMEWORK = flavor.framework;

  const res = await runNodeBin(bin, args, ctx.root);
  // exit 1 = achou problemas (normal); 2 = ESLint quebrou
  if (res.code === 2 || !existsSync(outFile)) {
    result.failed = true;
    result.warnings.push(`ESLint falhou (código ${res.code}): ${res.stderr.trim().split('\n').slice(0, 5).join(' | ')}`);
    return result;
  }
  const files = readJson<EslintFile[]>(outFile) ?? [];
  for (const f of files) {
    for (const m of f.messages) {
      const ruleId = m.ruleId ?? (m.fatal ? 'parse-error' : 'eslint');
      const cls = m.fatal ? { severity: 'major' as Severity, category: 'bug' as Category } : classify(ruleId, m.severity);
      result.findings.push(makeFinding({
        tool: 'eslint', ruleId, message: m.message, ...cls,
        file: toRepoPath(ctx.root, f.filePath), line: m.line ?? 1, endLine: m.endLine, column: m.column,
        helpUri: ruleId.startsWith('sonarjs/') ? `https://github.com/SonarSource/SonarJS/blob/master/packages/jsts/src/rules/docs/${ruleId.slice(8)}.md` : undefined,
      } satisfies Omit<Finding, 'fingerprint'>, ctx.config.severityOverrides));
    }
  }
  result.metrics = { files: files.length };
  return result;
}
