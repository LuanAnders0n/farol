import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { findFiles } from '../detect.js';
import { matchesAny } from '../glob.js';
import { makeFinding, run, toRepoPath } from '../util.js';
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
const TEST_FILE = /(\.(test|spec)\.[cm]?[jt]sx?$)|(\/__tests__\/)|(^|\/)(test_[^/]+|[^/]+_test)\.py$|(Tests?|IT)\.(java|kt)$|(^|\/)[^/]*\.(Tests?|UnitTests|IntegrationTests|Specs)\/.*\.cs$|(Tests?|Spec)\.cs$|\.cy\.[jt]sx?$|\/e2e\/.*\.[jt]sx?$/;
const SOURCE_FILE = /\.(c|m)?(j|t)sx?$|\.(vue|svelte|cs|py|java|kt)$/;
const NOT_SOURCE = /(\.d\.ts$)|(\.config\.[cm]?[jt]s$)|(\.stories\.[jt]sx?$)|(^|\/)(Migrations|migrations)\/|\.Designer\.cs$|(^|\/)(obj|bin)\//;
/** Conta arquivos de teste e de código (git ls-files: respeita o .gitignore e é rápido). */
export async function testCensus(ctx) {
    const r = await run('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: ctx.root, timeoutMs: 60_000 });
    const files = r.code === 0
        ? r.stdout.split(/\r?\n/).filter(Boolean)
        : findFiles(ctx.root, (n) => SOURCE_FILE.test(n), 8).map((f) => toRepoPath(ctx.root, f));
    let tests = 0, source = 0;
    for (const f of files) {
        if (!SOURCE_FILE.test(f) || matchesAny(f, ctx.config.ignore))
            continue;
        if (TEST_FILE.test(f))
            tests++;
        else if (!NOT_SOURCE.test(f))
            source++;
    }
    const anchor = ['package.json', 'pyproject.toml', 'pom.xml', 'build.gradle'].find((f) => existsSync(path.join(ctx.root, f)))
        ?? files.find((f) => /\.(sln|slnx|csproj)$/i.test(f)) ?? 'package.json';
    return { tests, source, anchor };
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
        // sem relatório, ninguém sabe quanto do código é testado: isso também é um achado
        const census = await testCensus(ctx);
        if (census.source > 0) {
            const { tests, source, anchor } = census;
            const ratio = tests / source;
            const msg = tests === 0
                ? `Cobertura não é medida e o projeto não tem testes automatizados (${source} arquivos de código).`
                : `Cobertura não é medida: ${tests} arquivo(s) de teste para ${source} arquivos de código (${(ratio * 100).toFixed(1).replace('.', ',')}%), e nenhum relatório de cobertura.`;
            result.findings.push(makeFinding({
                tool: 'coverage', ruleId: 'coverage/not-measured', severity: 'major', category: 'coverage', message: msg,
                file: anchor, line: 1,
                details: [
                    'Sem medir, não dá para saber o que uma mudança pode quebrar sem ninguém perceber.',
                    'JS/TS (Vitest): npm i -D @vitest/coverage-v8 e rode "vitest run --coverage --coverage.reporter=lcov" antes do farol analyze.',
                    'JS/TS (Jest): "jest --coverage" gera coverage/lcov.info.',
                    '.NET: dotnet test --collect "XPlat Code Coverage" gera coverage.cobertura.xml.',
                    'Sem testes ainda: comece pelos arquivos do ranking "Por onde começar". Teste o que mais quebra, não o que é mais fácil.',
                    'O gate pode exigir cobertura só no código novo: "coverage": { "minNewCodePercent": 60 }.',
                ],
            }, ctx.config.severityOverrides));
            result.metrics = { testFiles: tests, sourceFiles: source };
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
