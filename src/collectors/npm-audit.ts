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

type Pm = 'npm' | 'pnpm' | 'yarn';

/** Roda a auditoria; prodOnly = só dependências de produção (o que vai para o usuário). */
async function runAudit(root: string, pm: Pm, yarnVer: number | null, prodOnly: boolean): Promise<Advisory[] | string> {
  if (pm === 'yarn') {
    const args = yarnVer === 1
      ? ['audit', '--json', ...(prodOnly ? ['--groups', 'dependencies', 'optionalDependencies'] : [])]
      : ['npm', 'audit', '--all', '--recursive', '--json', ...(prodOnly ? ['--environment', 'production'] : [])];
    const res = await run('yarn', args, { cwd: root, timeoutMs: 5 * 60_000 });
    return parseYarnAudit(res.stdout) ?? `yarn ${args.join(' ')} falhou (código ${res.code}): ${(res.stderr || res.stdout).trim().split('\n').slice(0, 3).join(' | ')}`;
  }
  const args = ['audit', '--json', ...(prodOnly ? [pm === 'pnpm' ? '--prod' : '--omit=dev'] : [])];
  const res = await run(pm, args, { cwd: root, timeoutMs: 5 * 60_000 });
  if (res.notFound) return `${pm} não está instalado.`;
  const json = parseJsonLoose<NpmReport & PnpmReport & { error?: unknown }>(res.stdout);
  if (!json || json.error) return `${pm} ${args.join(' ')} falhou (código ${res.code}): ${(res.stderr || res.stdout).trim().split('\n').slice(0, 3).join(' | ')}`;
  const out: Advisory[] = [];
  for (const a of Object.values(json.advisories ?? {})) out.push({ module: a.module_name, severity: a.severity, title: a.title, range: a.vulnerable_versions, url: a.url });
  for (const v of Object.values(json.vulnerabilities ?? {})) {
    // só o pacote onde a falha nasce (via com objeto), não toda a cadeia de quem depende dele
    for (const d of v.via) if (typeof d === 'object') out.push({ module: v.name, severity: v.severity, title: d.title ?? 'vulnerabilidade', range: v.range, url: d.url });
  }
  return out;
}

const MALWARE = /malware|malicious|embedded malicious|backdoor/i;

/**
 * Falha que só existe em dependência de desenvolvimento/build (vite, jest, eslint...) não vai para o usuário:
 * o risco é na máquina de quem desenvolve ou no CI. Desce de nível e não barra o gate.
 * Pacote malicioso continua grave: ele roda na instalação, em qualquer ambiente.
 */
export function devOnlySeverity(sev: Severity, titles: string[]): Severity {
  if (titles.some((t) => MALWARE.test(t))) return sev;
  return sev === 'blocker' ? 'major' : sev === 'info' ? 'info' : 'minor';
}

export async function auditCollector(ctx: Context): Promise<CollectorResult> {
  const result: CollectorResult = { tool: 'audit', findings: [], warnings: [] };
  const has = (f: string) => existsSync(path.join(ctx.root, f));
  const pm: Pm | null = has('pnpm-lock.yaml') ? 'pnpm' : has('package-lock.json') ? 'npm' : has('yarn.lock') ? 'yarn' : null;
  if (!pm) { result.warnings.push('Sem package-lock.json, pnpm-lock.yaml nem yarn.lock: auditoria de dependências pulada.'); return result; }
  const lockfile = pm === 'pnpm' ? 'pnpm-lock.yaml' : pm === 'yarn' ? 'yarn.lock' : 'package-lock.json';

  let yarnVer: number | null = null;
  if (pm === 'yarn') {
    yarnVer = await yarnMajor(ctx.root);
    if (!yarnVer) { result.warnings.push('yarn não está instalado (ou não responde): auditoria de dependências pulada. Com Node 16.10+: corepack enable.'); return result; }
  }
  // as duas em paralelo: tudo, e só produção
  const [all, prod] = await Promise.all([runAudit(ctx.root, pm, yarnVer, false), runAudit(ctx.root, pm, yarnVer, true)]);
  if (typeof all === 'string') { result.warnings.push(all); return result; }
  const advisories = all;
  let prodModules: Set<string> | null = null;
  if (typeof prod === 'string') result.warnings.push(`Não deu para separar dependências de produção e de desenvolvimento (${prod}). Todas as falhas mantêm a severidade cheia.`);
  else prodModules = new Set(prod.map((a) => a.module));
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
  let devCount = 0;
  for (const [pkg, e] of byPkg) {
    const n = e.items.size;
    const [first] = e.items.keys();
    const full = MAP[e.severity] ?? 'major';
    const devOnly = prodModules !== null && !prodModules.has(pkg);
    const severity = devOnly ? devOnlySeverity(full, [...e.items.keys()]) : full;
    if (devOnly) devCount++;
    result.findings.push(makeFinding({
      tool: 'audit', ruleId: `audit/${pkg}`, severity, category: 'dependency',
      message: `Dependência vulnerável ${pkg} (${[...e.range].join(' | ')})${devOnly ? ' [só desenvolvimento/build]' : ''}: ${n === 1 ? first : `${n} falhas, ex.: ${first}`}`,
      why: devOnly
        ? (severity === full ? 'pacote malicioso: roda na instalação, em qualquer ambiente' : `só em dependência de desenvolvimento/build: não vai para produção (seria ${full})`)
        : prodModules ? 'vai para produção junto com a aplicação' : undefined,
      details: [...e.items].map(([t, u]) => (u ? `${t} — ${u}` : t)),
      file: lockfile, line: 1, helpUri: [...e.items.values()].find(Boolean),
    }, ctx.config.severityOverrides));
  }
  result.metrics = { vulnerable: byPkg.size, devOnly: devCount };
  return result;
}
