import { existsSync } from 'node:fs';
import path from 'node:path';
import { makeFinding, parseJsonLoose, run } from '../util.js';
const MAP = { critical: 'blocker', high: 'critical', moderate: 'major', low: 'minor', info: 'info' };
/**
 * yarn 1: uma linha JSON por evento ({ type: "auditAdvisory", data: { advisory } }).
 * yarn 2+ ("yarn npm audit --json"): uma linha por pacote ({ value, children: { Issue, URL, Severity, ... } })
 * ou, em versões antigas, um objeto { advisories } no formato do npm 6.
 */
export function parseYarnAudit(stdout) {
    const out = [];
    let parsedAny = false;
    for (const line of stdout.split(/\r?\n/)) {
        const t = line.trim();
        if (!t.startsWith('{'))
            continue;
        let j;
        try {
            j = JSON.parse(t);
        }
        catch {
            continue;
        }
        parsedAny = true;
        if (j.type === 'auditAdvisory' && j.data?.advisory) {
            const a = j.data.advisory;
            out.push({ module: a.module_name, severity: a.severity, title: a.title, range: a.vulnerable_versions ?? '', url: a.url });
        }
        else if (j.value && j.children) {
            const c = j.children;
            out.push({ module: String(j.value), severity: String(c.Severity ?? 'moderate').toLowerCase(), title: c.Issue ?? 'vulnerabilidade', range: c['Vulnerable Versions'] ?? '', url: c.URL });
        }
        else if (j.advisories) {
            for (const a of Object.values(j.advisories))
                out.push({ module: a.module_name, severity: a.severity, title: a.title, range: a.vulnerable_versions ?? '', url: a.url });
        }
    }
    return parsedAny ? out : null;
}
export async function yarnMajor(root) {
    const v = await run('yarn', ['--version'], { cwd: root, timeoutMs: 30_000 });
    if (v.notFound || v.code !== 0)
        return null;
    return Number(/^(\d+)/.exec(v.stdout.trim())?.[1] ?? NaN) || null;
}
export async function auditCollector(ctx) {
    const result = { tool: 'audit', findings: [], warnings: [] };
    const has = (f) => existsSync(path.join(ctx.root, f));
    const pm = has('pnpm-lock.yaml') ? 'pnpm' : has('package-lock.json') ? 'npm' : has('yarn.lock') ? 'yarn' : null;
    if (!pm) {
        result.warnings.push('Sem package-lock.json, pnpm-lock.yaml nem yarn.lock: auditoria de dependências pulada.');
        return result;
    }
    const lockfile = pm === 'pnpm' ? 'pnpm-lock.yaml' : pm === 'yarn' ? 'yarn.lock' : 'package-lock.json';
    let advisories = [];
    if (pm === 'yarn') {
        const major = await yarnMajor(ctx.root);
        if (!major) {
            result.warnings.push('yarn não está instalado (ou não responde): auditoria de dependências pulada. Com Node 16.10+: corepack enable.');
            return result;
        }
        const args = major === 1 ? ['audit', '--json'] : ['npm', 'audit', '--all', '--recursive', '--json'];
        const res = await run('yarn', args, { cwd: ctx.root, timeoutMs: 5 * 60_000 });
        const parsed = parseYarnAudit(res.stdout);
        if (!parsed) {
            result.warnings.push(`yarn ${args.join(' ')} falhou (código ${res.code}): ${(res.stderr || res.stdout).trim().split('\n').slice(0, 3).join(' | ')}`);
            return result;
        }
        advisories = parsed;
    }
    else {
        const res = await run(pm, ['audit', '--json'], { cwd: ctx.root, timeoutMs: 5 * 60_000 });
        if (res.notFound) {
            result.warnings.push(`${pm} não está instalado.`);
            return result;
        }
        const json = parseJsonLoose(res.stdout);
        if (!json || json.error) {
            result.warnings.push(`${pm} audit falhou (código ${res.code}): ${(res.stderr || res.stdout).trim().split('\n').slice(0, 3).join(' | ')}`);
            return result;
        }
        for (const a of Object.values(json.advisories ?? {}))
            advisories.push({ module: a.module_name, severity: a.severity, title: a.title, range: a.vulnerable_versions, url: a.url });
        for (const v of Object.values(json.vulnerabilities ?? {})) {
            // só o pacote onde a falha nasce (via com objeto), não toda a cadeia de quem depende dele
            for (const d of v.via)
                if (typeof d === 'object')
                    advisories.push({ module: v.name, severity: v.severity, title: d.title ?? 'vulnerabilidade', range: v.range, url: d.url });
        }
    }
    const RANK = ['info', 'low', 'moderate', 'high', 'critical'];
    // agrupa por pacote: um achado por dependência, com as falhas listadas nos detalhes
    const byPkg = new Map();
    const collect = (pkg, sev, title, range, url) => {
        const e = byPkg.get(pkg) ?? { severity: sev, range: new Set(), items: new Map() };
        if (RANK.indexOf(sev) > RANK.indexOf(e.severity))
            e.severity = sev;
        if (range)
            e.range.add(range);
        if (!e.items.has(title))
            e.items.set(title, url);
        byPkg.set(pkg, e);
    };
    for (const a of advisories)
        collect(a.module, a.severity, a.title, a.range, a.url);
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
