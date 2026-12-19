import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { globToRegExp } from '../glob.js';
import type { CollectorResult, Context, Severity } from '../types.js';
import { makeFinding, parseJsonLoose, run } from '../util.js';

interface Pkg { name: string; version: string; license: string }

/** Lê as dependências de PRODUÇÃO com suas licenças (package-lock ou pnpm). Dependências de dev não entram. */
async function prodPackages(ctx: Context): Promise<{ pkgs: Pkg[]; file: string } | { warning: string }> {
  const lock = path.join(ctx.root, 'package-lock.json');
  if (existsSync(lock)) {
    const data = JSON.parse(readFileSync(lock, 'utf8')) as { packages?: Record<string, { version?: string; license?: string | { type?: string }; dev?: boolean; devOptional?: boolean }> };
    const pkgs: Pkg[] = [];
    for (const [key, p] of Object.entries(data.packages ?? {})) {
      if (!key || p.dev || p.devOptional) continue;
      const name = key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length);
      const lic = typeof p.license === 'string' ? p.license : p.license?.type ?? '';
      pkgs.push({ name, version: p.version ?? '?', license: lic });
    }
    return { pkgs, file: 'package-lock.json' };
  }
  if (existsSync(path.join(ctx.root, 'pnpm-lock.yaml'))) {
    const res = await run('pnpm', ['licenses', 'list', '--prod', '--json'], { cwd: ctx.root, timeoutMs: 5 * 60_000 });
    if (res.notFound) return { warning: 'pnpm não está instalado.' };
    const json = parseJsonLoose<Record<string, Array<{ name: string; versions?: string[]; version?: string; license?: string }>>>(res.stdout);
    if (!json) return { warning: `pnpm licenses falhou (rode "pnpm install" antes): ${res.stderr.trim().split('\n')[0] ?? ''}` };
    const pkgs: Pkg[] = [];
    for (const [lic, list] of Object.entries(json)) {
      for (const p of list) pkgs.push({ name: p.name, version: (p.versions ?? [p.version ?? '?']).join(', '), license: p.license ?? lic });
    }
    return { pkgs, file: 'pnpm-lock.yaml' };
  }
  return { warning: 'Sem package-lock.json nem pnpm-lock.yaml: verificação de licenças pulada.' };
}

/** "(MIT OR GPL-3.0)" → [["MIT"], ["GPL-3.0"]] ; "MIT AND Apache-2.0" → [["MIT","Apache-2.0"]] */
function alternatives(expr: string): string[][] {
  return expr.replace(/[()]/g, ' ').split(/\s+OR\s+/i).map((alt) => alt.split(/\s+AND\s+/i).map((s) => s.trim()).filter(Boolean));
}

export function classifyLicense(expr: string, deny: string[], warn: string[]): 'deny' | 'warn' | 'unknown' | 'ok' {
  const e = expr.trim();
  if (!e || /^(UNLICENSED|UNKNOWN|SEE LICENSE IN)/i.test(e)) return 'unknown';
  const hit = (id: string, globs: string[]) => globs.some((g) => globToRegExp(g.toUpperCase()).test(id.toUpperCase()));
  // com OR, basta UMA alternativa aceitável; com AND, todas as licenças daquela alternativa contam
  const verdicts = alternatives(e).map((ids) =>
    ids.some((id) => hit(id, deny)) ? 2 : ids.some((id) => hit(id, warn)) ? 1 : 0);
  const best = Math.min(...verdicts);
  return best === 2 ? 'deny' : best === 1 ? 'warn' : 'ok';
}

export async function licensesCollector(ctx: Context): Promise<CollectorResult> {
  const result: CollectorResult = { tool: 'licenses', findings: [], warnings: [] };
  const got = await prodPackages(ctx);
  if ('warning' in got) { result.warnings.push(got.warning); return result; }
  const { deny, warn, exceptions } = ctx.config.licenses;
  const SEV: Record<string, Severity> = { deny: 'critical', warn: 'minor', unknown: 'info' };
  const MSG: Record<string, string> = {
    deny: 'licença proibida pela política do projeto (copyleft forte)',
    warn: 'copyleft fraco: confira se o uso está de acordo',
    unknown: 'licença não declarada',
  };
  for (const p of got.pkgs) {
    if (exceptions[p.name]) continue;
    const v = classifyLicense(p.license, deny, warn);
    if (v === 'ok') continue;
    result.findings.push(makeFinding({
      tool: 'licenses', ruleId: `license/${p.name}`, severity: SEV[v]!, category: 'license',
      message: `${p.name}@${p.version}: ${p.license || 'sem licença'} — ${MSG[v]}`,
      file: got.file, line: 1, helpUri: `https://www.npmjs.com/package/${p.name}`,
    }, ctx.config.severityOverrides));
  }
  result.metrics = { packages: got.pkgs.length };
  return result;
}
