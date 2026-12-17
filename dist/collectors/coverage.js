import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { findFiles } from '../detect.js';
import { makeFinding, toRepoPath } from '../util.js';
function merge(map, file, line, hits) {
    let lines = map.get(file);
    if (!lines) {
        lines = new Map();
        map.set(file, lines);
    }
    lines.set(line, Math.max(lines.get(line) ?? 0, hits));
}
/** lcov.info (Vitest, Jest, c8, Karma) */
export function parseLcov(text, root, baseDir, map = new Map()) {
    let file = null;
    for (const raw of text.split(/\r?\n/)) {
        if (raw.startsWith('SF:'))
            file = toRepoPath(root, path.resolve(baseDir, raw.slice(3).trim()));
        else if (raw.startsWith('DA:') && file) {
            const [ln, hits] = raw.slice(3).split(',');
            merge(map, file, Number(ln), Number(hits));
        }
        else if (raw === 'end_of_record')
            file = null;
    }
    return map;
}
/** Cobertura XML (coverlet / dotnet test --collect "XPlat Code Coverage") */
export function parseCobertura(xml, root, baseDir, map = new Map()) {
    const sources = [...xml.matchAll(/<source>([^<]+)<\/source>/g)].map((m) => m[1].trim());
    const resolveFile = (name) => {
        if (path.isAbsolute(name))
            return name;
        for (const s of sources) {
            const p = path.resolve(s, name);
            if (existsSync(p))
                return p;
        }
        return path.resolve(sources[0] ?? baseDir, name);
    };
    const attr = (tag, name) => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1];
    for (const cls of xml.matchAll(/<class\b([^>]*)>([\s\S]*?)<\/class>/g)) {
        const fname = attr(cls[1], 'filename');
        if (!fname)
            continue;
        const file = toRepoPath(root, resolveFile(fname.replace(/\\/g, '/')));
        for (const line of cls[2].matchAll(/<line\b([^>]*)\/?>/g)) {
            const n = attr(line[1], 'number');
            const h = attr(line[1], 'hits');
            if (n && h)
                merge(map, file, Number(n), Number(h));
        }
    }
    return map;
}
function ranges(lines) {
    const out = [];
    for (let i = 0; i < lines.length; i++) {
        const start = lines[i];
        while (lines[i + 1] === lines[i] + 1)
            i++;
        out.push(start === lines[i] ? `${start}` : `${start}-${lines[i]}`);
    }
    return out.join(', ');
}
/** Lê relatórios de cobertura já gerados pelos testes (não roda os testes). */
export async function coverageCollector(ctx) {
    const result = { tool: 'coverage', findings: [], warnings: [] };
    const cfg = ctx.config.coverage;
    const lcov = (cfg.lcov ?? ['coverage/lcov.info']).map((p) => path.resolve(ctx.root, p)).filter((p) => existsSync(p));
    const cob = cfg.cobertura
        ? cfg.cobertura.map((p) => path.resolve(ctx.root, p)).filter((p) => existsSync(p))
        : findFiles(ctx.root, (n) => n === 'coverage.cobertura.xml', 6);
    if (!lcov.length && !cob.length) {
        if (cfg.minPercent != null || cfg.minNewCodePercent != null) {
            result.warnings.push('Nenhum relatório de cobertura encontrado. Rode os testes com cobertura antes (ex.: vitest --coverage, dotnet test --collect "XPlat Code Coverage").');
            result.failed = true;
        }
        return result;
    }
    const map = new Map();
    for (const f of lcov)
        parseLcov(readFileSync(f, 'utf8'), ctx.root, path.dirname(f), map);
    for (const f of cob)
        parseCobertura(readFileSync(f, 'utf8'), ctx.root, path.dirname(f), map);
    let total = 0, covered = 0, newTotal = 0, newCovered = 0;
    for (const [file, lines] of map) {
        const changed = ctx.changed?.get(file);
        const uncoveredNew = [];
        for (const [ln, hits] of lines) {
            total++;
            if (hits > 0)
                covered++;
            if (changed?.has(ln)) {
                newTotal++;
                if (hits > 0)
                    newCovered++;
                else
                    uncoveredNew.push(ln);
            }
        }
        if (uncoveredNew.length) {
            uncoveredNew.sort((a, b) => a - b);
            result.findings.push(makeFinding({
                tool: 'coverage', ruleId: 'coverage/new-lines-uncovered', severity: 'info', category: 'coverage',
                message: `${uncoveredNew.length} linha(s) nova(s) sem teste: ${ranges(uncoveredNew)}`,
                file, line: uncoveredNew[0],
            }, ctx.config.severityOverrides));
        }
    }
    result.metrics = {
        coveragePercent: total ? (covered / total) * 100 : 0, linesTotal: total, linesCovered: covered,
        ...(ctx.changed && newTotal ? { newCodeCoveragePercent: (newCovered / newTotal) * 100, newLines: newTotal } : {}),
    };
    return result;
}
