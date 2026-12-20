import { calibrateDupeKeys } from './eslint.js';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseJsonc } from '../jsonc.js';
import { strictFindings } from '../strict.js';
import { FAROL_ROOT, cacheDir, fingerprint, makeFinding, resolvePackageBin, runNodeBin, toRepoPath } from '../util.js';
/** Projetos Vite/Angular usam um tsconfig.json "solução" que só aponta para outros (references). */
export function tsconfigTargets(root) {
    const main = path.join(root, 'tsconfig.json');
    if (!existsSync(main))
        return [];
    let cfg;
    try {
        cfg = parseJsonc(readFileSync(main, 'utf8'));
    }
    catch {
        return [main];
    }
    const isSolution = cfg.references?.length && Array.isArray(cfg.files) && cfg.files.length === 0 && !cfg.include?.length;
    if (!isSolution)
        return [main];
    return cfg.references.map((r) => {
        const p = path.resolve(root, r.path);
        return existsSync(p) && statSync(p).isDirectory() ? path.join(p, 'tsconfig.json') : p;
    }).filter((p) => existsSync(p));
}
// src/app.ts(12,5): error TS2322: Type 'string' is not assignable to type 'number'.
const LINE_RE = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/;
export async function tscCollector(ctx) {
    const result = { tool: 'tsc', findings: [], warnings: [] };
    const targets = tsconfigTargets(ctx.root);
    if (!targets.length)
        return result; // projeto JS puro
    const bin = resolvePackageBin('typescript', 'tsc', ctx.root) ?? resolvePackageBin('typescript', 'tsc', FAROL_ROOT);
    if (!bin) {
        result.warnings.push('TypeScript não encontrado.');
        return result;
    }
    const seen = new Set();
    for (const target of targets) {
        // --incremental: a próxima execução só recheca o que mudou (o estado fica em .farol/cache)
        const buildInfo = path.join(cacheDir(ctx.root), `tsc-${fingerprint(target).slice(0, 8)}.tsbuildinfo`);
        const res = await runNodeBin(bin, ['--noEmit', '--pretty', 'false', '--incremental', '--tsBuildInfoFile', buildInfo, '-p', target], ctx.root, 10 * 60_000);
        for (const line of res.stdout.split(/\r?\n/)) {
            const m = LINE_RE.exec(line);
            if (!m) {
                if (/^error TS\d+/.test(line))
                    result.warnings.push(`tsc (${path.basename(target)}): ${line}`);
                continue;
            }
            const [, file, ln, col, code, msg] = m;
            const key = `${file}|${ln}|${code}`;
            if (seen.has(key))
                continue;
            seen.add(key);
            result.findings.push(makeFinding({
                tool: 'tsc', ruleId: `tsc/${code}`, message: msg, severity: 'blocker', category: 'bug',
                file: toRepoPath(ctx.root, file),
                line: Number(ln), column: Number(col), helpUri: `https://typescript.tv/errors/#${code.toLowerCase()}`,
            }, ctx.config.severityOverrides));
        }
    }
    await calibrateDupeKeys(ctx.root, result.findings, ctx.config.severityOverrides);
    result.metrics = { projects: targets.length };
    // para o modo estrito saber o que já é erro hoje
    writeFileSync(path.join(ctx.outDir, 'raw', 'tsc-keys.json'), JSON.stringify([...seen]));
    return result;
}
/** compilerOptions efetivas (segue "extends" relativo, que é o caso comum). */
function compilerOptions(file, depth = 0) {
    let cfg;
    try {
        cfg = parseJsonc(readFileSync(file, 'utf8'));
    }
    catch {
        return {};
    }
    let base = {};
    for (const ext of [cfg.extends ?? []].flat()) {
        if (depth < 5 && ext.startsWith('.')) {
            const p = path.resolve(path.dirname(file), ext.endsWith('.json') ? ext : `${ext}.json`);
            base = { ...base, ...compilerOptions(p, depth + 1) };
        }
    }
    return { ...base, ...cfg.compilerOptions };
}
/** Flags do modo estrito que o projeto ainda não liga. */
export function missingStrictFlags(target) {
    const o = compilerOptions(target);
    const flags = [];
    if (o.strict !== true)
        flags.push('--strict');
    if (o.noUncheckedIndexedAccess !== true)
        flags.push('--noUncheckedIndexedAccess');
    if (o.noImplicitReturns !== true)
        flags.push('--noImplicitReturns');
    if (o.noFallthroughCasesInSwitch !== true)
        flags.push('--noFallthroughCasesInSwitch');
    return flags;
}
/** tsc com as flags estritas que faltam: o que aparecer A MAIS que no tsc normal é o "custo" do modo estrito. */
export async function tscStrictCollector(ctx) {
    const result = { tool: 'tsc-strict', findings: [], warnings: [] };
    const targets = tsconfigTargets(ctx.root);
    const bin = resolvePackageBin('typescript', 'tsc', ctx.root) ?? resolvePackageBin('typescript', 'tsc', FAROL_ROOT);
    if (!targets.length || !bin)
        return result;
    const normal = new Set(readJsonSafe(path.join(ctx.outDir, 'raw', 'tsc-keys.json')) ?? []);
    const diags = [];
    const seen = new Set();
    let alreadyStrict = 0;
    for (const target of targets) {
        const flags = missingStrictFlags(target);
        if (!flags.length) {
            alreadyStrict++;
            continue;
        }
        const buildInfo = path.join(cacheDir(ctx.root), `tsc-strict-${fingerprint(target).slice(0, 8)}.tsbuildinfo`);
        const res = await runNodeBin(bin, ['--noEmit', '--pretty', 'false', '--incremental', '--tsBuildInfoFile', buildInfo, ...flags, '-p', target], ctx.root, 10 * 60_000);
        for (const line of res.stdout.split(/\r?\n/)) {
            const m = LINE_RE.exec(line);
            if (!m)
                continue;
            const [, file, ln, col, code, msg] = m;
            const key = `${file}|${ln}|${code}`;
            if (normal.has(key) || seen.has(key))
                continue;
            seen.add(key);
            diags.push({ file: toRepoPath(ctx.root, file), line: Number(ln), column: Number(col), code, message: msg });
        }
    }
    const { findings, total } = strictFindings(ctx, 'tsc-strict', 'tsc-strict', 'modo estrito do TypeScript', diags, (c) => `https://typescript.tv/errors/#${c.toLowerCase()}`);
    result.findings = findings;
    result.metrics = { strictProblems: total, alreadyStrict };
    return result;
}
function readJsonSafe(f) { try {
    return JSON.parse(readFileSync(f, 'utf8'));
}
catch {
    return null;
} }
