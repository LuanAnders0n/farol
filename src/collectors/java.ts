import { existsSync } from 'node:fs';
import path from 'node:path';
import { javaBuild } from '../detect.js';
import type { Category, CollectorResult, Context, Finding, Severity } from '../types.js';
import { cacheDir, findTool, makeFinding, readJson, run, toRepoPath } from '../util.js';

// ---------------- compilação (Maven ou Gradle) ----------------

export interface JavacDiag { file: string; line: number; column?: number; level: 'error' | 'warning'; message: string; lint?: string }

// Maven:  [ERROR] /src/main/java/App.java:[10,5] cannot find symbol
//         [WARNING] /src/main/java/App.java:[7,5] found raw type: List
// Gradle e javac puro:  src/main/java/App.java:10: error: cannot find symbol
//                       src/main/java/App.java:7: warning: [rawtypes] found raw type: List
const MAVEN_RE = /^\[(ERROR|WARNING)\]\s+(.+?\.(?:java|kt)):\[(\d+),(\d+)\]\s+(.*)$/;
const JAVAC_RE = /^(.+?\.(?:java|kt)):(\d+):\s+(error|warning):\s+(?:\[([\w-]+)\]\s+)?(.*)$/;

export function parseJavacOutput(output: string): JavacDiag[] {
  const out: JavacDiag[] = [];
  const seen = new Set<string>();
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trimEnd();
    let d: JavacDiag | null = null;
    const m = MAVEN_RE.exec(line);
    if (m) {
      const lint = /^\[([\w-]+)\]\s+/.exec(m[5]!);
      d = { file: m[2]!, line: Number(m[3]), column: Number(m[4]), level: m[1] === 'ERROR' ? 'error' : 'warning', message: lint ? m[5]!.slice(lint[0].length) : m[5]!, lint: lint?.[1] };
    } else {
      const j = JAVAC_RE.exec(line);
      if (j) d = { file: j[1]!, line: Number(j[2]), level: j[3] as 'error' | 'warning', message: j[5]!, lint: j[4] };
    }
    if (!d) continue;
    const key = `${d.file}|${d.line}|${d.level}|${d.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(d);
  }
  return out;
}

function classifyJavac(d: JavacDiag): { severity: Severity; category: Category } {
  if (d.level === 'error') return { severity: 'blocker', category: 'bug' };
  if (d.lint === 'deprecation' || d.lint === 'removal') return { severity: d.lint === 'removal' ? 'major' : 'minor', category: 'code-smell' };
  if (d.lint === 'unchecked' || d.lint === 'rawtypes' || d.lint === 'cast' || d.lint === 'fallthrough' || d.lint === 'divzero' || d.lint === 'empty') return { severity: 'major', category: 'bug' };
  return { severity: 'minor', category: 'code-smell' };
}

export async function javaBuildCollector(ctx: Context): Promise<CollectorResult> {
  const result: CollectorResult = { tool: 'java-build', findings: [], warnings: [] };
  const kind = javaBuild(ctx.root);
  if (!kind) return result;
  const win = process.platform === 'win32';
  const wrapper = path.join(ctx.root, kind === 'maven' ? (win ? 'mvnw.cmd' : 'mvnw') : (win ? 'gradlew.bat' : 'gradlew'));
  const cmd = existsSync(wrapper) ? wrapper : kind === 'maven' ? 'mvn' : 'gradle';
  const args = kind === 'maven'
    ? ['-B', '-q', '-DskipTests', '-Dmaven.compiler.showWarnings=true', '-Dmaven.compiler.showDeprecation=true', 'compile']
    // --continue: não para no primeiro módulo com erro
    : ['compileJava', '--console=plain', '--continue', '-q'];
  const res = await run(cmd, args, { cwd: ctx.root, timeoutMs: 30 * 60_000 });
  if (res.notFound) {
    result.warnings.push(`${kind === 'maven' ? 'Maven (mvn)' : 'Gradle'} não encontrado: instale-o ou adicione o wrapper (${kind === 'maven' ? 'mvnw' : 'gradlew'}) ao projeto.`);
    result.failed = true;
    return result;
  }
  const diags = parseJavacOutput(res.stdout + '\n' + res.stderr);
  for (const d of diags) {
    result.findings.push(makeFinding({
      tool: 'java-build', ruleId: d.level === 'error' ? 'javac/error' : `javac/${d.lint ?? 'warning'}`, message: d.message,
      ...classifyJavac(d), file: toRepoPath(ctx.root, path.resolve(ctx.root, d.file)), line: d.line, column: d.column,
    } satisfies Omit<Finding, 'fingerprint'>, ctx.config.severityOverrides));
  }
  if (res.code !== 0 && !diags.some((d) => d.level === 'error')) {
    // falhou sem erro de código: dependência que não baixou, plugin, rede...
    result.failed = true;
    const why = (res.stdout + '\n' + res.stderr).split(/\r?\n/).filter((l) => /ERROR|FAIL|error:/i.test(l)).slice(0, 2).join(' | ');
    result.warnings.push(`Build ${kind} falhou (código ${res.code}) sem erro de compilação: ${why || 'veja o log do build'}`);
  }
  return result;
}

// ---------------- PMD: bugs e más práticas ----------------

interface PmdReport {
  files?: Array<{ filename: string; violations: Array<{ beginline: number; endline?: number; begincolumn?: number; description: string; rule: string; ruleset: string; priority: number; externalInfoUrl?: string }> }>;
  processingErrors?: Array<{ filename: string; message: string }>;
}

const PMD_RULESET = 'rulesets/java/quickstart.xml';
/** Regras do PMD que costumam ser bug de verdade */
const PMD_CRITICAL = new Set(['CloseResource', 'EmptyCatchBlock', 'ReturnFromFinallyBlock', 'AvoidCatchingThrowable', 'BrokenNullCheck', 'MisplacedNullCheck', 'CompareObjectsWithEquals', 'UseEqualsToCompareStrings', 'EqualsNull', 'JumbledIncrementer', 'DoubleCheckedLocking', 'NonThreadSafeSingleton', 'AvoidDecimalLiteralsInBigDecimalConstructor', 'UnconditionalIfStatement', 'ProperCloneImplementation', 'OverrideBothEqualsAndHashcode', 'ClassCastExceptionWithToArray', 'AvoidBranchingStatementAsLastInLoop']);

export async function pmdCollector(ctx: Context): Promise<CollectorResult> {
  const result: CollectorResult = { tool: 'pmd', findings: [], warnings: [] };
  const tool = await findTool('pmd', ctx.root, ['--version']);
  if (!tool) { result.warnings.push('PMD não instalado (recomendado para Java): https://pmd.github.io/ — baixe e coloque a pasta bin no PATH.'); return result; }
  const report = path.join(ctx.outDir, 'raw', 'pmd.json');
  const dirs = ['src/main/java', 'src'].filter((d) => existsSync(path.join(ctx.root, d)));
  const targets = ctx.files ? ctx.files.filter((f) => f.endsWith('.java')).map((f) => path.relative(ctx.root, f)) : [dirs[0] ?? '.'];
  if (!targets.length) return result;
  const args = ['check', '--rulesets', ctx.config.java.pmdRuleset ?? PMD_RULESET,
    '--format', 'json', '--report-file', report, '--no-progress', '--no-fail-on-violation', '--no-fail-on-error',
    '--cache', path.join(cacheDir(ctx.root), 'pmd.cache')];
  for (const t of targets) args.push('--dir', t);
  const res = await run(tool, args, { cwd: ctx.root, timeoutMs: 20 * 60_000 });
  const json = readJson<PmdReport>(report);
  if (!json) { result.warnings.push(`PMD falhou (código ${res.code}): ${res.stderr.trim().split('\n').slice(-1)[0] ?? ''}`); return result; }
  for (const f of json.files ?? []) {
    for (const v of f.violations) {
      const isBugRuleset = /error prone|multithreading/i.test(v.ruleset);
      const category: Category = /security/i.test(v.ruleset) ? 'vulnerability' : isBugRuleset ? 'bug' : 'code-smell';
      const severity: Severity = PMD_CRITICAL.has(v.rule) || v.priority === 1 ? 'critical'
        : category !== 'code-smell' || v.priority === 2 ? 'major' : v.priority >= 4 ? 'info' : 'minor';
      result.findings.push(makeFinding({
        tool: 'pmd', ruleId: `pmd/${v.rule}`, message: v.description, severity, category,
        file: toRepoPath(ctx.root, path.resolve(ctx.root, f.filename)), line: v.beginline, endLine: v.endline, column: v.begincolumn,
        helpUri: v.externalInfoUrl,
      }, ctx.config.severityOverrides));
    }
  }
  for (const e of json.processingErrors ?? []) result.warnings.push(`PMD não leu ${toRepoPath(ctx.root, e.filename)}: ${e.message.split('\n')[0]}`);
  return result;
}

// ---------------- OSV-Scanner: dependências vulneráveis (Maven/Gradle) ----------------

interface OsvReport {
  results?: Array<{
    source: { path: string };
    packages?: Array<{
      package: { name: string; version: string; ecosystem: string };
      vulnerabilities?: Array<{ id: string; summary?: string; aliases?: string[] }>;
      groups?: Array<{ ids: string[]; max_severity?: string }>;
    }>;
  }>;
}

/** Nota CVSS → severidade do Farol (mesma régua do audit: crítica bloqueia). */
export function cvssToSeverity(score?: string): Severity {
  const n = Number(score);
  if (!score || Number.isNaN(n)) return 'major';
  return n >= 9 ? 'blocker' : n >= 7 ? 'critical' : n >= 4 ? 'major' : 'minor';
}

/** Opcional: usa o osv-scanner (Google) se instalado. Lê pom.xml, gradle.lockfile e afins. */
export async function osvCollector(ctx: Context): Promise<CollectorResult> {
  const result: CollectorResult = { tool: 'osv', findings: [], warnings: [] };
  const tool = await findTool('osv-scanner', ctx.root);
  if (!tool) { result.warnings.push('osv-scanner não instalado (opcional): dependências Java não verificadas. https://google.github.io/osv-scanner/installation/'); return result; }
  // v2: "scan source"; v1: flags direto
  let res = await run(tool, ['scan', 'source', '--format', 'json', '-r', '.'], { cwd: ctx.root, timeoutMs: 15 * 60_000 });
  let json = (() => { try { return JSON.parse(res.stdout.slice(res.stdout.indexOf('{'))) as OsvReport; } catch { return null; } })();
  if (!json) {
    res = await run(tool, ['--format', 'json', '-r', '.'], { cwd: ctx.root, timeoutMs: 15 * 60_000 });
    try { json = JSON.parse(res.stdout.slice(res.stdout.indexOf('{'))) as OsvReport; } catch { json = null; }
  }
  if (!json) { result.warnings.push(`osv-scanner falhou (código ${res.code}): ${res.stderr.trim().split('\n').slice(-1)[0] ?? ''}`); return result; }
  for (const r of json.results ?? []) {
    // só Maven/Gradle aqui; npm, PyPI e NuGet já têm coletor próprio
    for (const p of (r.packages ?? []).filter((x) => x.package.ecosystem === 'Maven')) {
      const vulns = p.vulnerabilities ?? [];
      if (!vulns.length) continue;
      const max = Math.max(...(p.groups ?? []).map((g) => Number(g.max_severity) || 0));
      result.findings.push(makeFinding({
        tool: 'osv', ruleId: `osv/${p.package.name}`, category: 'dependency', severity: cvssToSeverity(max ? String(max) : undefined),
        message: `Dependência vulnerável ${p.package.name} ${p.package.version}: ${vulns.length} falha(s)`,
        details: vulns.map((v) => `${v.id}${v.aliases?.length ? ` (${v.aliases.join(', ')})` : ''}: ${v.summary ?? ''} — https://osv.dev/vulnerability/${v.id}`),
        file: toRepoPath(ctx.root, path.resolve(ctx.root, r.source.path)), line: 1, helpUri: `https://osv.dev/vulnerability/${vulns[0]!.id}`,
      }, ctx.config.severityOverrides));
    }
  }
  return result;
}
