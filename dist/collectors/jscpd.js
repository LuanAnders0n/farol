import path from 'node:path';
import { FAROL_ROOT, makeFinding, readJson, resolvePackageBin, runNodeBin, toRepoPath } from '../util.js';
const FORMATS = {
    node: ['javascript', 'typescript', 'jsx', 'tsx'],
    dotnet: ['csharp'],
    python: ['python'],
    java: ['java'],
};
export async function jscpdCollector(ctx, stacks) {
    const result = { tool: 'jscpd', findings: [], warnings: [] };
    const bin = resolvePackageBin('jscpd', 'jscpd', FAROL_ROOT);
    if (!bin) {
        result.warnings.push('jscpd não encontrado.');
        return result;
    }
    const outDir = path.join(ctx.outDir, 'raw', 'jscpd');
    const args = [
        '.', '--reporters', 'json', '--output', outDir, '--silent', '--gitignore',
        '--min-lines', '6', '--min-tokens', '60',
        '--format', stacks.flatMap((s) => FORMATS[s]).join(','),
        '--ignore', ctx.config.ignore.join(','),
    ];
    const res = await runNodeBin(bin, args, ctx.root);
    const report = readJson(path.join(outDir, 'jscpd-report.json'));
    if (!report && res.code === 0)
        return result; // nenhum arquivo dos formatos analisados
    if (!report) {
        result.warnings.push(`jscpd falhou (código ${res.code}): ${res.stderr.trim().split('\n').slice(0, 3).join(' | ')}`);
        return result;
    }
    for (const d of report.duplicates) {
        const a = toRepoPath(ctx.root, d.firstFile.name);
        const b = toRepoPath(ctx.root, d.secondFile.name);
        result.findings.push(makeFinding({
            tool: 'jscpd', ruleId: 'jscpd/duplicated-block', severity: 'minor', category: 'duplication',
            message: `${d.lines} linhas duplicadas com ${b}:${d.secondFile.start}-${d.secondFile.end}`,
            file: a, line: d.firstFile.start, endLine: d.firstFile.end,
        }, ctx.config.severityOverrides));
    }
    const t = report.statistics.total;
    result.metrics = { duplicationPercent: t.percentage, duplicatedLines: t.duplicatedLines, clones: t.clones };
    return result;
}
