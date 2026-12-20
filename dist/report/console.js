import { SEVERITY_ORDER } from '../types.js';
import { counts } from '../gate.js';
import { categoryLabel } from '../util.js';
const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code, s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
const COLOR = { blocker: 35, critical: 31, major: 33, minor: 36, info: 90 };
export function printSummary(cfg, findings, results, gate, outDir, ignoredCount, compact = false) {
    const log = console.log;
    log('');
    if (!compact) {
        log(c(1, '🔦 Farol — resultado da análise'));
        log('');
        for (const r of results) {
            const m = r.metrics ?? {};
            const extra = [
                m.duplicationPercent != null ? `duplicação ${m.duplicationPercent.toFixed(1)}%` : '',
                m.coveragePercent != null ? `cobertura ${m.coveragePercent.toFixed(1)}%` : '',
                m.newCodeCoveragePercent != null ? `código novo ${m.newCodeCoveragePercent.toFixed(1)}%` : '',
            ].filter(Boolean).join(', ');
            log(`  ${r.tool.padEnd(14)} ${String(r.findings.length).padStart(5)} achado(s)${extra ? ` (${extra})` : ''}`);
        }
        log('');
        log('  ' + SEVERITY_ORDER.map((s) => c(COLOR[s], `${s}: ${findings.filter((f) => f.severity === s).length}`)).join('  '));
        const cats = Object.keys(categoryLabel).filter((k) => findings.some((f) => f.category === k));
        if (cats.length)
            log('  ' + cats.map((k) => `${categoryLabel[k]}: ${findings.filter((f) => f.category === k).length}`).join('  '));
        const fragile = findings.filter((f) => f.fragile).length;
        if (fragile)
            log(c(90, `  Padrões frágeis: ${fragile} (funcionam hoje, quebram fácil; ficam como major e não barram o gate)`));
        if (gate.newCodeOnly)
            log(`  ${c(1, `Novos: ${findings.filter(counts).length}`)} ${c(90, '(o gate considera só estes)')}`);
        if (ignoredCount)
            log(c(90, `  Ignorados: ${ignoredCount} (farol-ignore / farol.ignore.json)`));
    }
    const blocking = findings.filter((f) => cfg.failOn.includes(f.severity) && counts(f));
    if (blocking.length) {
        log('');
        log(c(1, '  Bloqueantes:'));
        for (const f of blocking.slice(0, 25)) {
            log(`  ${c(COLOR[f.severity], f.severity.toUpperCase().padEnd(8))} ${f.file}:${f.line}  ${c(90, f.ruleId)}  ${f.message.split(/\r?\n/)[0]}`);
        }
        if (blocking.length > 25)
            log(c(90, `  ... e mais ${blocking.length - 25} (veja o relatório)`));
    }
    const warnings = results.flatMap((r) => r.warnings.map((w) => `[${r.tool}] ${w}`));
    if (warnings.length) {
        log('');
        log(c(33, '  Avisos das ferramentas:'));
        for (const w of warnings)
            log(`  - ${w}`);
    }
    if (!compact) {
        log('');
        log(`  Relatório: ${outDir}/report.html  ·  abra com: ${outDir.replace(/\\/g, '/').endsWith('smoke') ? 'farol open smoke' : 'farol open'}`);
    }
    log('');
    log(gate.passed ? c(32, '  ✔ Quality gate APROVADO') : c(31, `  ✘ Quality gate REPROVADO: ${gate.reasons.join('; ')}`));
    log('');
}
