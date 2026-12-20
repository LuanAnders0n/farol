import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { detectNodeFlavor } from '../detect.js';
import { classifyEslint, type RuleType } from '../impact.js';
import { chooseTypescript } from '../typescript-version.js';
import type { Category, CollectorResult, Context, Finding, Severity } from '../types.js';
import { FAROL_ROOT, cacheDir, makeFinding, readJson, resolvePackageBin, runNodeBin, toRepoPath } from '../util.js';

interface EslintMessage { ruleId: string | null; severity: 1 | 2; message: string; line?: number; endLine?: number; column?: number; fatal?: boolean }
interface EslintFile { filePath: string; messages: EslintMessage[] }
/** Saída do formatter json-with-metadata: traz o meta.type de cada regra (problem/suggestion/layout). */
interface EslintOutput { results: EslintFile[]; metadata?: { rulesMeta?: Record<string, { type?: RuleType } | undefined> } }

/** Versão do ESLint a partir do package.json ao lado do binário. */
function eslintVersion(bin: string): [number, number] | null {
  let dir = path.dirname(bin);
  for (let i = 0; i < 4; i++) {
    const meta = readJson<{ name?: string; version?: string }>(path.join(dir, 'package.json'));
    if (meta?.name === 'eslint' && meta.version) {
      const [a, b] = meta.version.split('.').map(Number);
      return [a ?? 0, b ?? 0];
    }
    dir = path.dirname(dir);
  }
  return null;
}

function projectHasEslintConfig(root: string): boolean {
  return readdirSync(root).some((f) => /^eslint\.config\.(js|mjs|cjs|ts|mts|cts)$/.test(f));
}

export { projectHasEslintConfig };

/**
 * mode 'main': ESLint do projeto com a config do projeto (ou o do Farol com a config completa do Farol).
 * mode 'extras': em projetos com config própria, uma passada a mais só com as regras de estabilidade do Farol.
 */
export async function eslintCollector(ctx: Context, mode: 'main' | 'extras' = 'main'): Promise<CollectorResult> {
  const extras = mode === 'extras';
  const result: CollectorResult = { tool: extras ? 'eslint-farol' : 'eslint', findings: [], warnings: [] };
  const outFile = path.join(ctx.outDir, 'raw', extras ? 'eslint-farol.json' : 'eslint.json');
  const useProject = !extras && projectHasEslintConfig(ctx.root);

  // Usa o ESLint do projeto com a config do projeto; senão, o ESLint e a config do Farol.
  const bin = useProject
    ? resolvePackageBin('eslint', 'eslint', ctx.root) ?? resolvePackageBin('eslint', 'eslint', FAROL_ROOT)
    : resolvePackageBin('eslint', 'eslint', FAROL_ROOT);
  if (!bin) { result.warnings.push('ESLint não encontrado.'); result.failed = !extras; return result; }

  const targets = ctx.files
    ? ctx.files.filter((f) => /\.(c|m)?(j|t)sx?$/.test(f)).map((f) => path.relative(ctx.root, f))
    : ['.'];
  if (!targets.length) return result;
  const args = [...targets, '--format', 'json-with-metadata', '--output-file', outFile, '--no-error-on-unmatched-pattern'];
  if (!useProject) args.push('--config', path.join(FAROL_ROOT, 'configs', extras ? 'eslint.extras.config.js' : 'eslint.config.js'));
  // TypeScript que o typescript-eslint vai usar (só na config do Farol: com config própria, o projeto decide)
  const ts = useProject ? null : chooseTypescript(ctx.root);
  if (ts?.note && !extras) result.warnings.push(ts.note);
  // velocidade: só reanalisa arquivos que mudaram (cache por conteúdo, funciona também no CI com cache restaurado).
  // A versão do TypeScript entra no nome: trocar de versão muda o resultado das regras de tipo.
  const cacheName = `eslint-${extras ? 'extras' : useProject ? 'project' : `farol-ts${ts?.version ?? ''}`}.cache`;
  args.push('--cache', '--cache-strategy', 'content', '--cache-location', path.join(cacheDir(ctx.root), cacheName));
  // ESLint 9.34+ analisa em várias threads
  const ver = eslintVersion(bin);
  if (ver && (ver[0] > 9 || (ver[0] === 9 && ver[1] >= 34))) args.push('--concurrency', 'auto');
  process.env.FAROL_ROOT = ctx.root;
  process.env.FAROL_IGNORE = ctx.config.ignore.join(',');
  const flavor = detectNodeFlavor(ctx.root);
  process.env.FAROL_RUNTIME = flavor.runtime;
  process.env.FAROL_FRAMEWORK = flavor.framework;

  const res = await runNodeBin(bin, args, ctx.root, undefined, ts?.dir
    ? { nodeArgs: ['--require', path.join(FAROL_ROOT, 'configs', 'use-project-typescript.cjs')], env: { FAROL_TS_DIR: ts.dir } }
    : {});
  // exit 1 = achou problemas (normal); 2 = ESLint quebrou
  if (res.code === 2 || !existsSync(outFile)) {
    result.failed = !extras;
    result.warnings.push(`ESLint falhou (código ${res.code}): ${res.stderr.trim().split('\n').slice(0, 5).join(' | ')}`);
    return result;
  }
  const out = readJson<EslintOutput | EslintFile[]>(outFile);
  // ESLint antigo sem json-with-metadata devolveria o array puro do formatter json
  const files = Array.isArray(out) ? out : out?.results ?? [];
  const rulesMeta = Array.isArray(out) ? {} : out?.metadata?.rulesMeta ?? {};
  for (const f of files) {
    for (const m of f.messages) {
      const ruleId = m.ruleId ?? (m.fatal ? 'parse-error' : 'eslint');
      const cls = m.fatal
        ? { severity: 'major' as Severity, category: 'bug' as Category, why: 'o arquivo não pôde ser analisado' }
        : classifyEslint(ruleId, m.message, rulesMeta[ruleId]?.type);
      result.findings.push(makeFinding({
        tool: result.tool, ruleId, message: m.message, ...cls,
        file: toRepoPath(ctx.root, f.filePath), line: m.line ?? 1, endLine: m.endLine, column: m.column,
        helpUri: ruleId.startsWith('sonarjs/') ? `https://github.com/SonarSource/SonarJS/blob/master/packages/jsts/src/rules/docs/${ruleId.slice(8)}.md` : undefined,
      } satisfies Omit<Finding, 'fingerprint'>, ctx.config.severityOverrides));
    }
  }
  await calibrateDupeKeys(ctx.root, result.findings, ctx.config.severityOverrides);
  result.metrics = { files: files.length };
  return result;
}

/**
 * no-dupe-keys: se a chave repetida tem exatamente o mesmo valor da anterior, nada muda em tempo de execução.
 * Vira "redundante" (minor, code smell). Com valor diferente continua crítico: o primeiro valor some sem aviso.
 */
const DUPE_RULES = ['no-dupe-keys', 'tsc/TS1117'];

export async function calibrateDupeKeys(root: string, findings: Finding[], overrides: Record<string, Severity>): Promise<void> {
  // ESLint (no-dupe-keys) e TypeScript (TS1117) acusam a mesma coisa
  const dupes = findings.filter((f) => DUPE_RULES.includes(f.ruleId) && !overrides[f.ruleId]);
  if (!dupes.length) return;
  let ts: typeof import('typescript');
  try { ts = (await import('typescript')).default; } catch { return; }
  const byFile = new Map<string, Finding[]>();
  for (const f of dupes) byFile.set(f.file, [...(byFile.get(f.file) ?? []), f]);
  for (const [file, list] of byFile) {
    let text: string;
    try { text = readFileSync(path.join(root, file), 'utf8'); } catch { continue; }
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /x$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    // linha da chave repetida → é igual a alguma anterior do mesmo objeto?
    const sameAt = new Set<number>();
    const visit = (node: import('typescript').Node) => {
      if (ts.isObjectLiteralExpression(node)) {
        const seen = new Map<string, string[]>();
        for (const p of node.properties) {
          if (!p.name || ts.isComputedPropertyName(p.name)) continue;
          const key = ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) || ts.isNumericLiteral(p.name) || ts.isPrivateIdentifier(p.name) ? p.name.text : p.name.getText(sf);
          const value = (ts.isPropertyAssignment(p) ? p.initializer.getText(sf) : ts.isShorthandPropertyAssignment(p) ? key : p.getText(sf).slice(p.name.getEnd() - p.getStart(sf))).replace(/\s+/g, ' ').trim();
          const prev = seen.get(key) ?? [];
          if (prev.includes(value)) sameAt.add(sf.getLineAndCharacterOfPosition(p.name.getStart(sf)).line + 1);
          seen.set(key, [...prev, value]);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    for (const f of list) {
      if (!sameAt.has(f.line)) {
        f.message = `${f.message} Valor diferente da chave anterior: o primeiro valor é descartado sem aviso.`;
        continue;
      }
      f.severity = 'minor';
      f.category = 'code-smell';
      f.why = 'chave repetida com o mesmo valor: não muda nada em execução';
      f.message = `${f.message} Mesmo valor da chave anterior: é só redundante, pode apagar uma delas.`;
    }
  }
}
