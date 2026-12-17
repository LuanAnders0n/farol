import { existsSync } from 'node:fs';
import path from 'node:path';
import type { CollectorResult, Context, Severity } from '../types.js';
import { makeFinding, parseJsonLoose, run } from '../util.js';

const MAP: Record<string, Severity> = { critical: 'blocker', high: 'critical', moderate: 'major', low: 'minor', info: 'info' };

// npm 7+: { vulnerabilities: { pkg: { severity, via: [...], range, fixAvailable } } }
interface NpmReport { vulnerabilities?: Record<string, { name: string; severity: string; range: string; via: Array<string | { title?: string; url?: string; source?: number }> }> }
// pnpm (formato estilo npm 6): { advisories: { id: { module_name, severity, title, url, vulnerable_versions } } }
interface PnpmReport { advisories?: Record<string, { module_name: string; severity: string; title: string; url: string; vulnerable_versions: string }> }

export async function auditCollector(ctx: Context): Promise<CollectorResult> {
  const result: CollectorResult = { tool: 'audit', findings: [], warnings: [] };
  const has = (f: string) => existsSync(path.join(ctx.root, f));
  const pm = has('pnpm-lock.yaml') ? 'pnpm' : has('package-lock.json') ? 'npm' : null;
  if (!pm) { result.warnings.push('Sem pnpm-lock.yaml nem package-lock.json: auditoria de dependências pulada.'); return result; }

  const res = await run(pm, ['audit', '--json'], { cwd: ctx.root, timeoutMs: 5 * 60_000 });
  if (res.notFound) { result.warnings.push(`${pm} não está instalado.`); return result; }
  const json = parseJsonLoose<NpmReport & PnpmReport & { error?: unknown }>(res.stdout);
  if (!json || json.error) {
    result.warnings.push(`${pm} audit falhou (código ${res.code}): ${(res.stderr || res.stdout).trim().split('\n').slice(0, 3).join(' | ')}`);
    return result;
  }
  const lockfile = pm === 'pnpm' ? 'pnpm-lock.yaml' : 'package-lock.json';
  const RANK = ['info', 'low', 'moderate', 'high', 'critical'];
  // agrupa por pacote: um achado por dependência, com as falhas listadas nos detalhes
  const byPkg = new Map<string, { severity: string; range: Set<string>; items: Map<string, string | undefined> }>();
  const collect = (pkg: string, sev: string, title: string, range: string, url?: string) => {
    const e = byPkg.get(pkg) ?? { severity: sev, range: new Set<string>(), items: new Map() };
    if (RANK.indexOf(sev) > RANK.indexOf(e.severity)) e.severity = sev;
    if (range) e.range.add(range);
    if (!e.items.has(title)) e.items.set(title, url);
    byPkg.set(pkg, e);
  };
  for (const a of Object.values(json.advisories ?? {})) collect(a.module_name, a.severity, a.title, a.vulnerable_versions, a.url);
  for (const v of Object.values(json.vulnerabilities ?? {})) {
    // só o pacote onde a falha nasce (via com objeto), não toda a cadeia de quem depende dele
    for (const d of v.via) if (typeof d === 'object') collect(v.name, v.severity, d.title ?? 'vulnerabilidade', v.range, d.url);
  }
  for (const [pkg, e] of byPkg) {
    const n = e.items.size;
    const [first] = e.items.keys();
    result.findings.push(makeFinding({
      tool: 'audit', ruleId: `audit/${pkg}`, severity: MAP[e.severity] ?? 'major', category: 'dependency',
      message: `Dependência vulnerável ${pkg} (${[...e.range].join(' | ')}): ${n === 1 ? first : `${n} falhas, ex.: ${first}`}`,
      details: [...e.items].map(([t, u]) => (u ? `${t} — ${u}` : t)),
      file: lockfile, line: 1, helpUri: [...e.items.values()].find(Boolean),
    }, ctx.config.severityOverrides));
  }
  return result;
}
