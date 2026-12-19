import path from 'node:path';
import { readFileSync } from 'node:fs';
import { findDotnetTarget, findFiles } from '../detect.js';
import { strictFindings, type StrictDiag } from '../strict.js';
import type { Category, CollectorResult, Context, Finding, Severity } from '../types.js';
import { makeFinding, parseJsonLoose, run, toRepoPath } from '../util.js';

// ---------- classificação das regras Roslyn ----------

/** Regras de segurança (CA de segurança + regras de vulnerabilidade/hotspot do SonarAnalyzer). */
const SECURITY = /^(CA2100|CA2109|CA23\d\d|CA3\d{3}|CA5\d{3}|S2068|S2077|S2053|S2245|S2612|S3884|S4036|S4423|S4426|S4433|S4507|S4790|S4792|S4830|S5042|S5122|S5332|S5344|S5443|S5445|S5542|S5547|S5659|S5753|S5766|S5773|S6418|S6444)$/;

/** Bugs de verdade com alta chance de quebrar em produção. */
const CRITICAL_BUGS = new Set([
  'S2259', 'S3655', 'S2583', 'S2589', 'S1764', 'S1656', 'S4143', 'S2930', 'S2222', 'S2190', 'S2114', 'S2123',
  'S3263', 'S3887', 'S2953', 'S4275', 'S1048', 'S3249', 'S2952', 'S3871', 'S2674', 'S3168', 'S2551', 'S3010',
  'CA2000', 'CA2013', 'CA2017', 'CA2011', 'CA2245', 'CA2246', 'CA2012', 'CA2021',
  // async: deadlock por .Result/.Wait() e async void (exceção derruba o processo)
  'VSTHRD002', 'VSTHRD100', 'VSTHRD101',
  // recursos e async: vazamento de conexão/stream, async void, fire-and-forget
  'IDISP001', 'IDISP003', 'IDISP004', 'AsyncFixer03', 'AsyncFixer04',
]);

/** Outros bugs (confiabilidade), severidade major. */
const BUG = /^(RS0030|IDISP\d{3}|AsyncFixer0[25]|CS\d+|CA2\d{3}|VSTHRD(003|103|110|114)|MA00(40|42|79|80|99|100|134|147)|S(1206|1244|1751|1848|1862|1871|2201|2225|2234|2251|2328|2345|2346|2365|2372|2445|2688|2757|2761|2995|2996|2997|3005|3237|3244|3246|3247|3343|3363|3397|3415|3427|3433|3443|3449|3451|3453|3456|3464|3466|3598|3603|3610|3889|3903|3923|3926|3927|3981|3984|4158|4159|4210|4260|4277|4428|4583|4586|5856))$/;

export function classifyDotnet(code: string, level: string): { severity: Severity; category: Category } {
  if (level === 'error') return { severity: 'blocker', category: code.startsWith('NU') ? 'dependency' : 'bug' };
  if (SECURITY.test(code)) return { severity: 'critical', category: 'vulnerability' };
  if (CRITICAL_BUGS.has(code)) return { severity: 'critical', category: 'bug' };
  if (BUG.test(code)) return { severity: 'major', category: 'bug' };
  if (code.startsWith('NU')) return { severity: 'major', category: 'dependency' };
  return { severity: level === 'info' ? 'info' : 'minor', category: 'code-smell' };
}

// ---------- parser da saída do dotnet build ----------

// Ex.: /src/Api/Foo.cs(12,5): warning CA1822: Member 'X' ... [/src/Api/Api.csproj]
//      C:\src\Api\Foo.cs(12,5,12,20): error CS0103: The name 'y' does not exist ... [C:\src\Api\Api.csproj::TargetFramework=net8.0]
//      /src/Api/Api.csproj : warning NU1903: Package 'X' 1.0.0 has a known high severity vulnerability
const LINE_RE = /^\s*(?<file>.+?)(?:\((?<line>\d+)(?:,(?<col>\d+))?(?:,(?<endLine>\d+),\d+)?\))?\s*:\s*(?<level>warning|error|info)\s+(?<code>[A-Za-z]{1,12}\d{2,5})\s*:\s*(?<msg>.*?)(?:\s+\[(?<proj>[^\]]+)\])?\s*$/;

export interface BuildDiagnostic { file: string; line: number; column?: number; endLine?: number; level: string; code: string; message: string; project?: string }

export function parseBuildOutput(output: string): BuildDiagnostic[] {
  const out: BuildDiagnostic[] = [];
  const seen = new Set<string>();
  for (const raw of output.split(/\r?\n/)) {
    const m = LINE_RE.exec(raw);
    if (!m?.groups) continue;
    const g = m.groups as Record<string, string | undefined>;
    let file = g.file!.trim();
    // "CSC : error CS..." ou "MSBUILD : error ..." não têm arquivo: atribui ao projeto
    if (/^(CSC|MSBUILD|EXEC)$/i.test(file) && g.proj) file = g.proj.split('::')[0]!;
    const d: BuildDiagnostic = {
      file, line: Number(g.line ?? 1), column: g.col ? Number(g.col) : undefined,
      endLine: g.endLine ? Number(g.endLine) : undefined, level: g.level!, code: g.code!, message: g.msg!.trim(),
      project: g.proj ? g.proj.split('::')[0]!.trim() : undefined,
    };
    // projetos multi-target repetem o mesmo aviso por framework
    const key = `${d.file}|${d.line}|${d.column}|${d.code}|${d.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(d);
  }
  return out;
}

function docUrl(code: string): string | undefined {
  if (/^CA\d+$/.test(code)) return `https://learn.microsoft.com/dotnet/fundamentals/code-analysis/quality-rules/${code.toLowerCase()}`;
  if (/^IDE\d+$/.test(code)) return `https://learn.microsoft.com/dotnet/fundamentals/code-analysis/style-rules/${code.toLowerCase()}`;
  if (/^S\d+$/.test(code)) return `https://rules.sonarsource.com/csharp/RSPEC-${code.slice(1)}/`;
  if (/^IDISP\d+$/.test(code)) return `https://github.com/DotNetAnalyzers/IDisposableAnalyzers/blob/master/documentation/${code}.md`;
  if (/^AsyncFixer\d+$/.test(code)) return 'https://github.com/semihokur/AsyncFixer#readme';
  if (code === 'RS0030') return 'https://github.com/dotnet/roslyn/blob/main/src/RoslynAnalyzers/Microsoft.CodeAnalysis.BannedApiAnalyzers/BannedApiAnalyzers.Help.md';
  if (/^VSTHRD\d+$/.test(code)) return `https://microsoft.github.io/vs-threading/analyzers/${code}.html`;
  if (/^MA\d+$/.test(code)) return `https://github.com/meziantou/Meziantou.Analyzer/blob/main/docs/Rules/${code}.md`;
  if (/^RCS\d+$/.test(code)) return `https://josefpihrt.github.io/docs/roslynator/analyzers/${code}`;
  return undefined;
}

// ---------- modo estrito: nullable reference types ----------

/** Avisos de nullable (CS8600–CS8799) */
const NULLABLE = /^CS8[67]\d\d$/;

/** O projeto já liga nullable (no .csproj ou num Directory.Build.props acima dele)? */
export function projectHasNullable(projFile: string, root: string): boolean {
  const on = (f: string) => { try { return /<Nullable>\s*(enable|warnings)\s*<\/Nullable>/i.test(readFileSync(f, 'utf8')); } catch { return false; } };
  if (on(projFile)) return true;
  let dir = path.dirname(projFile);
  const top = path.resolve(root);
  while (true) {
    if (on(path.join(dir, 'Directory.Build.props'))) return true;
    if (path.resolve(dir) === top) return false;
    const parent = path.dirname(dir);
    if (parent === dir) return false;
    dir = parent;
  }
}

// ---------- coletor: build com analisadores ----------

export async function dotnetBuildCollector(ctx: Context): Promise<CollectorResult> {
  const result: CollectorResult = { tool: 'dotnet-build', findings: [], warnings: [] };
  const { target, error } = findDotnetTarget(ctx.root, ctx.config.dotnetSolution);
  if (!target) { result.warnings.push(error ?? 'Nenhum projeto .NET encontrado.'); result.failed = true; return result; }

  // modo estrito: liga nullable durante a análise se algum projeto não liga (o projeto em si não muda)
  const projects = findFiles(ctx.root, (n) => /\.csproj$/i.test(n), 6);
  const withoutNullable = new Set(projects.filter((p) => !projectHasNullable(p, ctx.root)).map((p) => path.resolve(p)));
  const strictOn = ctx.config.strict.dotnet && withoutNullable.size > 0;
  const args = [
    'build', target, '--no-incremental', '-nologo', '-v:q', '-clp:NoSummary',
    ...(strictOn ? ['-p:Nullable=enable'] : []),
    // garante os analisadores ligados mesmo em projetos sem o Directory.Build.props do Farol
    '-p:EnableNETAnalyzers=true', '-p:RunAnalyzersDuringBuild=true', '-p:TreatWarningsAsErrors=false',
  ];
  const res = await run('dotnet', args, {
    cwd: ctx.root, timeoutMs: 30 * 60_000,
    env: { MSBUILDTERMINALLOGGER: 'off', DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1' },
  });
  if (res.notFound) { result.warnings.push('dotnet SDK não encontrado no PATH.'); result.failed = true; return result; }

  const diags = parseBuildOutput(res.stdout + '\n' + res.stderr);
  const strictDiags: StrictDiag[] = [];
  for (const d of diags) {
    // aviso de nullable num projeto que não liga nullable: só existe por causa do modo estrito
    if (strictOn && NULLABLE.test(d.code) && d.project && withoutNullable.has(path.resolve(d.project))) {
      strictDiags.push({ file: toRepoPath(ctx.root, d.file), line: d.line, column: d.column, code: d.code, message: d.message });
      continue;
    }
    // NU1901-NU1904 (pacote vulnerável) já são cobertos pelo coletor nuget-audit
    if (/^NU190[1-4]$/.test(d.code)) continue;
    result.findings.push(makeFinding({
      tool: 'dotnet-build', ruleId: d.code, message: d.message, ...classifyDotnet(d.code, d.level),
      file: toRepoPath(ctx.root, d.file), line: d.line, column: d.column, endLine: d.endLine, helpUri: docUrl(d.code),
    } satisfies Omit<Finding, 'fingerprint'>, ctx.config.severityOverrides));
  }
  if (strictDiags.length) {
    const { findings, total } = strictFindings(ctx, 'dotnet-build', 'nullable', 'nullable do C#', strictDiags, () => 'https://learn.microsoft.com/dotnet/csharp/nullable-references');
    result.findings.push(...findings);
    result.metrics = { ...result.metrics, nullableProblems: total };
  }
  if (res.code !== 0 && !diags.some((d) => d.level === 'error')) {
    result.failed = true;
    result.warnings.push(`dotnet build terminou com código ${res.code} sem erro identificável. Rode "dotnet build ${path.relative(ctx.root, target)}" para ver o motivo.`);
  }
  return result;
}

// ---------- coletor: pacotes NuGet vulneráveis ----------

interface ListPackagesJson {
  projects?: Array<{
    path: string;
    frameworks?: Array<{ framework: string; topLevelPackages?: Pkg[]; transitivePackages?: Pkg[] }>;
  }>;
}
interface Pkg { id: string; resolvedVersion: string; vulnerabilities?: Array<{ severity: string; advisoryurl: string }> }

const NUGET_SEV: Record<string, Severity> = { critical: 'blocker', high: 'critical', moderate: 'major', low: 'minor' };

export async function dotnetVulnCollector(ctx: Context): Promise<CollectorResult> {
  const result: CollectorResult = { tool: 'nuget-audit', findings: [], warnings: [] };
  const { target, error } = findDotnetTarget(ctx.root, ctx.config.dotnetSolution);
  if (!target) { result.warnings.push(error ?? 'Nenhum projeto .NET encontrado.'); return result; }

  // --format json existe a partir do SDK 7.0.200
  const res = await run('dotnet', ['list', target, 'package', '--vulnerable', '--include-transitive', '--format', 'json'], {
    cwd: ctx.root, timeoutMs: 10 * 60_000, env: { DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1' },
  });
  if (res.notFound) { result.warnings.push('dotnet SDK não encontrado no PATH.'); return result; }
  const json = parseJsonLoose<ListPackagesJson>(res.stdout);
  if (!json) {
    result.warnings.push(`dotnet list package falhou (código ${res.code}). SDK 7.0.200+ é necessário. ${res.stderr.trim().split('\n')[0] ?? ''}`);
    return result;
  }
  const seen = new Set<string>();
  for (const proj of json.projects ?? []) {
    for (const fw of proj.frameworks ?? []) {
      for (const [kind, list] of [['direto', fw.topLevelPackages], ['transitivo', fw.transitivePackages]] as const) {
        for (const p of list ?? []) {
          for (const v of p.vulnerabilities ?? []) {
            const key = `${proj.path}|${p.id}|${v.advisoryurl}`;
            if (seen.has(key)) continue;
            seen.add(key);
            result.findings.push(makeFinding({
              tool: 'nuget-audit', ruleId: `nuget/${p.id}`, category: 'dependency',
              severity: NUGET_SEV[v.severity.toLowerCase()] ?? 'major',
              message: `Pacote vulnerável ${p.id} ${p.resolvedVersion} (${kind}, ${v.severity})`,
              file: toRepoPath(ctx.root, proj.path), line: 1, helpUri: v.advisoryurl,
            }, ctx.config.severityOverrides));
          }
        }
      }
    }
  }
  return result;
}
