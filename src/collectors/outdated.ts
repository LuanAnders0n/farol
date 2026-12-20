import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { findDotnetTarget } from '../detect.js';
import type { CollectorResult, Context, Severity } from '../types.js';
import { makeFinding, parseJsonLoose, run, toRepoPath } from '../util.js';

const major = (v?: string) => Number(/(\d+)/.exec(v ?? '')?.[1] ?? NaN);
/** Quantas versões major de atraso fazem um pacote "defasado" (1 atrás é normal) */
const MAJORS_BEHIND = 2;

/** Pacotes npm deprecados (lidos do lockfile, sem rede) e muito atrás da última major (npm/pnpm outdated). */
export async function npmOutdatedCollector(ctx: Context): Promise<CollectorResult> {
  const result: CollectorResult = { tool: 'outdated', findings: [], warnings: [] };
  const pkgJson = JSON.parse(readFileSync(path.join(ctx.root, 'package.json'), 'utf8')) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  const direct = new Set([...Object.keys(pkgJson.dependencies ?? {}), ...Object.keys(pkgJson.devDependencies ?? {})]);
  const add = (name: string, severity: Severity, message: string, file: string, details?: string[]) =>
    result.findings.push(makeFinding({
      tool: 'outdated', ruleId: `outdated/${name}`, category: 'dependency', severity, message, details, file, line: 1,
      helpUri: `https://www.npmjs.com/package/${name}`,
    }, ctx.config.severityOverrides));

  // ---- deprecados (lockfile) ----
  const deprecated: Array<{ name: string; version: string; reason: string }> = [];
  let lockfile = '';
  const npmLock = path.join(ctx.root, 'package-lock.json');
  const pnpmLock = path.join(ctx.root, 'pnpm-lock.yaml');
  if (existsSync(npmLock)) {
    lockfile = 'package-lock.json';
    const data = JSON.parse(readFileSync(npmLock, 'utf8')) as { packages?: Record<string, { version?: string; deprecated?: string }> };
    for (const [key, p] of Object.entries(data.packages ?? {})) {
      if (key && p.deprecated) deprecated.push({ name: key.slice(key.lastIndexOf('node_modules/') + 13), version: p.version ?? '?', reason: p.deprecated });
    }
  } else if (existsSync(pnpmLock)) {
    lockfile = 'pnpm-lock.yaml';
    // pnpm: "  nome@1.2.3:\n    resolution: ...\n    deprecated: motivo"
    const text = readFileSync(pnpmLock, 'utf8');
    for (const m of text.matchAll(/^ {2}'?(@?[^@\s'][^@\s']*)@([^:'(\s]+)[^:]*'?:\n(?: {4}.*\n)*? {4}deprecated: (.+)$/gm)) {
      deprecated.push({ name: m[1]!, version: m[2]!, reason: m[3]!.replace(/^['"]|['"]$/g, '') });
    }
  }
  const transitive: string[] = [];
  for (const d of deprecated) {
    if (direct.has(d.name)) add(d.name, 'minor', `Pacote deprecado ${d.name}@${d.version}: ${d.reason}`, lockfile);
    else transitive.push(`${d.name}@${d.version}: ${d.reason}`);
  }
  if (transitive.length) {
    add('transitive-deprecated', 'info', `${transitive.length} dependência(s) indireta(s) deprecada(s): atualizar os pacotes que as trazem resolve`, lockfile, transitive);
  }

  // ---- muito desatualizados (precisa de rede e de node_modules) ----
  // yarn: o "npm outdated" lê as versões instaladas do node_modules, então serve também
  const yarn = existsSync(path.join(ctx.root, 'yarn.lock')) && existsSync(path.join(ctx.root, 'node_modules'));
  const pm = existsSync(pnpmLock) ? 'pnpm' : existsSync(npmLock) || yarn ? 'npm' : null;
  if (!pm) return result;
  const res = await run(pm, pm === 'pnpm' ? ['outdated', '--format', 'json'] : ['outdated', '--json'], { cwd: ctx.root, timeoutMs: 5 * 60_000 });
  const json = parseJsonLoose<Record<string, { current?: string; latest?: string; isDeprecated?: boolean }>>(res.stdout);
  if (!json) {
    if (res.stdout.trim() || res.code > 1) result.warnings.push(`${pm} outdated falhou (código ${res.code}); pacotes desatualizados não verificados.`);
    return result;
  }
  for (const [name, info] of Object.entries(json)) {
    const behind = major(info.latest) - major(info.current);
    if (behind >= MAJORS_BEHIND) {
      add(`${name}-major`, 'minor', `${name} está ${behind} versões major atrás (${info.current} → ${info.latest}): quanto mais tempo, mais difícil e arriscada a atualização`, 'package.json');
    }
  }
  return result;
}

interface ListJson { projects?: Array<{ path: string; frameworks?: Array<{ topLevelPackages?: Array<{ id: string; resolvedVersion: string; latestVersion?: string; deprecationReasons?: string[]; alternativePackage?: { id: string } }> }> }> }

/** NuGet: pacotes deprecados e muito desatualizados (dotnet list package). */
export async function nugetOutdatedCollector(ctx: Context): Promise<CollectorResult> {
  const result: CollectorResult = { tool: 'nuget-outdated', findings: [], warnings: [] };
  const { target } = findDotnetTarget(ctx.root, ctx.config.dotnetSolution);
  if (!target) return result;
  const env = { DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1' };
  const list = async (flag: string) => {
    const r = await run('dotnet', ['list', target, 'package', flag, '--format', 'json'], { cwd: ctx.root, timeoutMs: 10 * 60_000, env });
    if (r.notFound) return null;
    const j = parseJsonLoose<ListJson>(r.stdout);
    if (!j) result.warnings.push(`dotnet list package ${flag} falhou (código ${r.code}).`);
    return j;
  };
  const seen = new Set<string>();
  const each = (j: ListJson | null, fn: (proj: string, p: NonNullable<NonNullable<ListJson['projects']>[number]['frameworks']>[number]['topLevelPackages'] extends (infer T)[] | undefined ? T : never) => void) => {
    for (const proj of j?.projects ?? []) for (const fw of proj.frameworks ?? []) for (const p of fw.topLevelPackages ?? []) fn(proj.path, p);
  };
  each(await list('--deprecated'), (proj, p) => {
    const key = `d|${proj}|${p.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    result.findings.push(makeFinding({
      tool: 'nuget-outdated', ruleId: `nuget-deprecated/${p.id}`, category: 'dependency', severity: 'minor',
      message: `Pacote deprecado ${p.id} ${p.resolvedVersion}${p.deprecationReasons?.length ? ` (${p.deprecationReasons.join(', ')})` : ''}${p.alternativePackage ? `: troque por ${p.alternativePackage.id}` : ''}`,
      file: toRepoPath(ctx.root, proj), line: 1, helpUri: `https://www.nuget.org/packages/${p.id}`,
    }, ctx.config.severityOverrides));
  });
  each(await list('--outdated'), (proj, p) => {
    const behind = major(p.latestVersion) - major(p.resolvedVersion);
    const key = `o|${proj}|${p.id}`;
    if (behind < MAJORS_BEHIND || seen.has(key)) return;
    seen.add(key);
    result.findings.push(makeFinding({
      tool: 'nuget-outdated', ruleId: `nuget-outdated/${p.id}`, category: 'dependency', severity: 'minor',
      message: `${p.id} está ${behind} versões major atrás (${p.resolvedVersion} → ${p.latestVersion})`,
      file: toRepoPath(ctx.root, proj), line: 1, helpUri: `https://www.nuget.org/packages/${p.id}`,
    }, ctx.config.severityOverrides));
  });
  return result;
}
