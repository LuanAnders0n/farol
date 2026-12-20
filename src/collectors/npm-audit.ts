import { existsSync } from 'node:fs';
import path from 'node:path';
import type { CollectorResult, Context, Severity } from '../types.js';
import { makeFinding, parseJsonLoose, run } from '../util.js';

const MAP: Record<string, Severity> = { critical: 'blocker', high: 'critical', moderate: 'major', low: 'minor', info: 'info' };

// npm 7+: { vulnerabilities: { pkg: { severity, via: [...], range, fixAvailable } } }
interface NpmReport { vulnerabilities?: Record<string, { name: string; severity: string; range: string; via: Array<string | { title?: string; url?: string; source?: number }> }> }
// pnpm (formato estilo npm 6): { advisories: { id: { module_name, severity, title, url, vulnerable_versions } } }
interface PnpmReport { advisories?: Record<string, { module_name: string; severity: string; title: string; url: string; vulnerable_versions: string }> }

interface Advisory { module: string; severity: string; title: string; range: string; url?: string }

/**
 * yarn 1: uma linha JSON por evento ({ type: "auditAdvisory", data: { advisory } }).
 * yarn 2+ ("yarn npm audit --json"): uma linha por pacote ({ value, children: { Issue, URL, Severity, ... } })
 * ou, em versões antigas, um objeto { advisories } no formato do npm 6.
 */
export function parseYarnAudit(stdout: string): Advisory[] | null {
  const out: Advisory[] = [];
  let parsedAny = false;
  for (const line of stdout.split(/\r?\n/)) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    let j: Record<string, any>;
    try { j = JSON.parse(t); } catch { continue; }
    parsedAny = true;
    if (j.type === 'auditAdvisory' && j.data?.advisory) {
      const a = j.data.advisory;
      out.push({ module: a.module_name, severity: a.severity, title: a.title, range: a.vulnerable_versions ?? '', url: a.url });
    } else if (j.value && j.children) {
      const c = j.children;
      out.push({ module: String(j.value), severity: String(c.Severity ?? 'moderate').toLowerCase(), title: c.Issue ?? 'vulnerabilidade', range: c['Vulnerable Versions'] ?? '', url: c.URL });
    } else if (j.advisories) {
      for (const a of Object.values(j.advisories as Record<string, any>)) out.push({ module: a.module_name, severity: a.severity, title: a.title, range: a.vulnerable_versions ?? '', url: a.url });
    }
  }
  return parsedAny ? out : null;
}

export async function yarnMajor(root: string): Promise<number | null> {
  const v = await run('yarn', ['--version'], { cwd: root, timeoutMs: 30_000 });
  if (v.notFound || v.code !== 0) return null;
  return Number(/^(\d+)/.exec(v.stdout.trim())?.[1] ?? NaN) || null;
}

export async function auditCollector(ctx: Context): Promise<CollectorResult> {
  const result: CollectorResult = { tool: 'audit', findings: [], warnings: [] };
  const has = (f: string) => existsSync(path.join(ctx.root, f));
  const pm = has('pnpm-lock.yaml') ? 'pnpm' : has('package-lock.json') ? 'npm' : has('yarn.lock') ? 'yarn' : null;
  if (!pm) { result.warnings.push('Sem package-lock.json, pnpm-lock.yaml nem yarn.lock: auditoria de dependências pulada.'); return result; }
  const lockfile = pm === 'pnpm' ? 'pnpm-lock.yaml' : pm === 'yarn' ? 'yarn.lock' : 'package-lock.json';

  let advisories: Advisory[] = [];
  if (pm === 'yarn') {
    const major = await yarnMajor(ctx.root);
    if (!major) { result.warnings.push('yarn não está instalado (ou não responde): auditoria de dependências pulada. Com Node 16.10+: corepack enable.'); return result; }
    const args = major === 1 ? ['audit', '--json'] : ['npm', 'audit', '--all', '--recursive', '--json'];
    const res = await run('yarn', args, { cwd: ctx.root, timeoutMs: 5 * 60_000 });
    const parsed = parseYarnAudit(res.stdout);
    if (!parsed) {
      result.warnings.push(`yarn ${args.join(' ')} falhou (código ${res.code}): ${(res.stderr || res.stdout).trim().split('\n').slice(0, 3).join(' | ')}`);
      return result;
    }
    advisories = parsed;
  } else {
    const res = await run(pm, ['audit', '--json'], { cwd: ctx.root, timeoutMs: 5 * 60_000 });
    if (res.notFound) { result.warnings.push(`${pm} não está instalado.`); return result; }
    const json = parseJsonLoose<NpmReport & PnpmReport & { error?: unknown }>(res.stdout);
    if (!json || json.error) {
      result.warnings.push(`${pm} audit falhou (código ${res.code}): ${(res.stderr || res.stdout).trim().split('\n').slice(0, 3).join(' | ')}`);
      return result;
    }
    for (const a of Object.values(json.advisories ?? {})) advisories.push({ module: a.module_name, severity: a.severity, title: a.title, range: a.vulnerable_versions, url: a.url });
    for (const v of Object.values(json.vulnerabilities ?? {})) {
      // só o pacote onde a falha nasce (via com objeto), não toda a cadeia de quem depende dele
      for (const d of v.via) if (typeof d === 'object') advisories.push({ module: v.name, severity: v.severity, title: d.title ?? 'vulnerabilidade', range: v.range, url: d.url });
    }
  }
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
  for (const a of advisories) collect(a.module, a.severity, a.title, a.range, a.url);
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
