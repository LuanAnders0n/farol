#!/usr/bin/env node
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { isEnabled, loadConfig } from './config.js';
import { detectNodeFlavor, detectStacks } from './detect.js';
import { evaluateGate } from './gate.js';
import { changedLines, gitInfo, stagedFiles } from './git.js';
import { appendHistory, severityCounts } from './history.js';
import { init } from './init.js';
import { applyIgnores, dedupe, loadBaseline, loadIgnoreRules, markNew, writeBaseline, BASELINE_FILE } from './precision.js';
import { printSummary } from './report/console.js';
import { toGitlabCodeQuality } from './report/gitlab.js';
import { toSarif } from './report/sarif.js';
import { SEVERITY_ORDER } from './types.js';
import { auditCollector } from './collectors/npm-audit.js';
import { coverageCollector } from './collectors/coverage.js';
import { dotnetBuildCollector, dotnetVulnCollector } from './collectors/dotnet.js';
import { eslintCollector } from './collectors/eslint.js';
import { jscpdCollector } from './collectors/jscpd.js';
import { knipCollector } from './collectors/knip.js';
import { secretsCollector } from './collectors/secrets.js';
import { semgrepCollector } from './collectors/semgrep.js';
import { tscCollector } from './collectors/tsc.js';
import { explain } from './commands/explain.js';
import { fix } from './commands/fix.js';
import { hook } from './commands/hook.js';
import { rerenderReport } from './commands/report.js';
import { canOpenBrowser, openInBrowser } from './commands/open.js';
import { stats } from './commands/stats.js';
const HELP = `farol — analisador de código (JS/TS + C#/.NET)

Comandos:
  farol init                  prepara o projeto (config, analisadores .NET, .gitignore)
  farol analyze [caminho]     roda a análise completa e aplica o quality gate
      --since <ref>           gate só no código alterado desde <ref> (ex.: origin/main)
      --staged                modo pre-commit: só arquivos staged, rápido
      --only node|dotnet      limita a uma stack
      --no-gate               nunca quebra (só reporta)
      --out <pasta>           pasta dos relatórios (padrão .farol)
      --open                  abre o relatório no navegador ao terminar
  farol baseline              aceita os problemas atuais; o gate passa a barrar só os novos
  farol stats                 regras e arquivos que mais geram achados (para calibrar)
  farol fix                   aplica correções automáticas (eslint --fix, dotnet format)
  farol explain [--max 10]    explica os achados com IA (Anthropic ou API compatível com OpenAI)
  farol open                  abre o último relatório no navegador
  farol report                regera o report.html
  farol hook install|uninstall  liga/desliga a análise no pre-commit

Coletores: eslint, tsc, knip, audit (JS/TS) · dotnet-build, nuget-audit (.NET)
           jscpd, secrets, semgrep (opcional), coverage (ambos)`;
async function analyze(root, opts) {
    const config = loadConfig(root);
    const outDir = path.resolve(root, opts.out, opts.staged ? 'staged' : '');
    // histórico e explicações de IA ficam; o resto é regerado
    for (const f of ['raw', 'findings.json', 'farol.sarif', 'gl-code-quality.json', 'report.html'])
        rmSync(path.join(outDir, f), { recursive: true, force: true });
    mkdirSync(path.join(outDir, 'raw'), { recursive: true });
    const ctx = { root, outDir, config };
    let stacks = detectStacks(root);
    if (opts.only)
        stacks = stacks.filter((s) => s === (opts.only === 'front' ? 'node' : opts.only));
    if (!stacks.length) {
        console.error('Nenhum package.json ou projeto .NET encontrado em ' + root);
        return { code: 2, findings: [] };
    }
    const notes = [];
    if (opts.staged) {
        ctx.files = (await stagedFiles(root)).filter((f) => existsSync(f));
        if (!ctx.files.length) {
            console.log('Farol: nada staged para analisar.');
            return { code: 0, findings: [] };
        }
        const d = await changedLines(root, 'staged');
        ctx.changed = d.changed;
    }
    else {
        const ref = opts.since ?? process.env.CI_MERGE_REQUEST_DIFF_BASE_SHA;
        if (ref) {
            const d = await changedLines(root, ref);
            if (d.changed)
                ctx.changed = d.changed;
            else
                notes.push(`--since ${ref}: ${d.error}. Considerando o projeto inteiro.`);
        }
    }
    const label = stacks.map((s) => (s === 'node' ? `JS/TS: ${detectNodeFlavor(root).framework}` : '.NET'));
    if (!opts.staged)
        console.log(`🔦 Analisando ${root} [${label.join(' + ')}]${ctx.changed ? ` · código novo desde ${opts.since ?? 'base do MR'}` : ''}`);
    else
        console.log(`🔦 Farol pre-commit: ${ctx.files.length} arquivo(s) staged`);
    const jobs = [];
    const want = (name, stack) => (!stack || stacks.includes(stack)) && isEnabled(config, name);
    if (opts.staged) {
        // pre-commit precisa ser rápido: só o que roda por arquivo
        if (want('eslint', 'node'))
            jobs.push(['eslint', () => eslintCollector(ctx)]);
        if (want('secrets'))
            jobs.push(['secrets', () => secretsCollector(ctx)]);
        if (config.collectors.semgrep === true)
            jobs.push(['semgrep', () => semgrepCollector(ctx, stacks)]);
    }
    else {
        if (want('eslint', 'node'))
            jobs.push(['eslint', () => eslintCollector(ctx)]);
        if (want('tsc', 'node'))
            jobs.push(['tsc', () => tscCollector(ctx)]);
        if (want('knip', 'node'))
            jobs.push(['knip', () => knipCollector(ctx)]);
        if (want('audit', 'node'))
            jobs.push(['audit', () => auditCollector(ctx)]);
        // build primeiro: ele faz o restore que o "dotnet list package" precisa
        if (want('dotnet-build', 'dotnet'))
            jobs.push(['dotnet-build', () => dotnetBuildCollector(ctx)]);
        if (want('nuget-audit', 'dotnet'))
            jobs.push(['nuget-audit', () => dotnetVulnCollector(ctx)]);
        if (want('jscpd'))
            jobs.push(['jscpd', () => jscpdCollector(ctx, stacks)]);
        if (want('secrets'))
            jobs.push(['secrets', () => secretsCollector(ctx)]);
        if (want('semgrep'))
            jobs.push(['semgrep', async () => {
                    const r = await semgrepCollector(ctx, stacks);
                    // Semgrep é opcional: sem ele instalado, só avisa se foi ligado explicitamente
                    if (config.collectors.semgrep !== true)
                        r.warnings = r.warnings.filter((w) => !w.startsWith('Semgrep não instalado'));
                    return r;
                }]);
        if (want('coverage'))
            jobs.push(['coverage', () => coverageCollector(ctx)]);
    }
    // Em sequência: as ferramentas já usam vários núcleos e rodar junto só disputa CPU/memória no CI.
    const results = [];
    for (const [name, job] of jobs) {
        const t0 = Date.now();
        const showProgress = !opts.staged;
        const tty = process.stdout.isTTY;
        if (showProgress)
            process.stdout.write(`  · ${name}... `);
        // em terminal interativo, mostra o tempo correndo para ficar claro que não travou
        const ticker = showProgress && tty
            ? setInterval(() => process.stdout.write(`\r  · ${name}... ${Math.round((Date.now() - t0) / 1000)}s `), 1000)
            : null;
        let r;
        try {
            r = await job();
        }
        catch (err) {
            r = { tool: name, findings: [], warnings: [`erro interno: ${err.message}`] };
        }
        if (ticker) {
            clearInterval(ticker);
            process.stdout.write(`\r  · ${name}... `);
        }
        if (showProgress)
            console.log(`${r.findings.length} achado(s) em ${((Date.now() - t0) / 1000).toFixed(1)}s    `);
        results.push(r);
    }
    // ---- precisão: ignores, duplicatas entre ferramentas, baseline/código novo ----
    const rules = loadIgnoreRules(root, (w) => notes.push(w));
    if (notes.length)
        results.push({ tool: 'farol', findings: [], warnings: notes });
    const { kept, ignored } = applyIgnores(root, results.flatMap((r) => r.findings), rules);
    let findings = dedupe(kept);
    markNew(findings, opts.ignoreBaseline ? null : loadBaseline(root), ctx.changed);
    findings = findings.sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) || a.file.localeCompare(b.file) || a.line - b.line);
    const gate = evaluateGate(config, findings, results);
    const metrics = Object.fromEntries(results.map((r) => [r.tool, r.metrics ?? {}]));
    const warnings = results.flatMap((r) => r.warnings.map((w) => ({ tool: r.tool, message: w })));
    const git = await gitInfo(root);
    writeFileSync(path.join(outDir, 'farol.sarif'), JSON.stringify(toSarif(results.map((r) => ({ ...r, findings: findings.filter((f) => f.tool === r.tool) }))), null, 2));
    writeFileSync(path.join(outDir, 'gl-code-quality.json'), JSON.stringify(toGitlabCodeQuality(findings), null, 2));
    writeFileSync(path.join(outDir, 'findings.json'), JSON.stringify({
        generatedAt: new Date().toISOString(), ...git, stacks: label, gate, metrics, warnings, ignoredCount: ignored.length, findings,
    }, null, 2));
    if (!opts.staged) {
        appendHistory(outDir, {
            date: new Date().toISOString(), ...git, total: findings.length, newCount: findings.filter((f) => f.isNew !== false).length,
            bySeverity: severityCounts(findings), coverage: metrics.coverage?.coveragePercent, duplication: metrics.jscpd?.duplicationPercent, passed: gate.passed,
        });
    }
    const reportFile = rerenderReport(root, outDir);
    printSummary(config, findings, results, gate, path.relative(root, outDir) || '.', ignored.length, opts.staged);
    if (!opts.staged && reportFile && (opts.open || config.openReport) && canOpenBrowser())
        openInBrowser(reportFile);
    return { code: opts.gate && !gate.passed ? 1 : 0, findings };
}
async function main() {
    const { values, positionals } = parseArgs({
        allowPositionals: true,
        options: {
            out: { type: 'string', default: '.farol' },
            only: { type: 'string' },
            since: { type: 'string' },
            staged: { type: 'boolean', default: false },
            'no-gate': { type: 'boolean', default: false },
            max: { type: 'string', default: '10' },
            all: { type: 'boolean', default: false },
            open: { type: 'boolean', default: false },
            help: { type: 'boolean', short: 'h' },
        },
    });
    const [cmd, arg1, arg2] = positionals;
    if (values.help || !cmd) {
        console.log(HELP);
        return 0;
    }
    const rootOf = (p) => path.resolve(p ?? '.');
    const out = values.out;
    switch (cmd) {
        case 'init': return init(rootOf(arg1));
        case 'analyze': {
            if (values.only && !['node', 'front', 'dotnet'].includes(values.only)) {
                console.error('--only aceita node ou dotnet');
                return 2;
            }
            return (await analyze(rootOf(arg1), { out, only: values.only, gate: !values['no-gate'], since: values.since, staged: values.staged, open: values.open })).code;
        }
        case 'baseline': {
            const root = rootOf(arg1);
            const { findings, code } = await analyze(root, { out, only: values.only, gate: false, staged: false, ignoreBaseline: true });
            if (code === 2)
                return 2;
            const n = writeBaseline(root, findings);
            console.log(`✔ ${BASELINE_FILE} criado com ${n} achado(s) aceitos. Faça commit dele: a partir de agora o gate barra só problemas novos.`);
            return 0;
        }
        case 'stats': return stats(rootOf(arg1), out);
        case 'fix': return fix(rootOf(arg1));
        case 'explain': return explain(rootOf(arg1), { out, max: Number(values.max) || 10, all: values.all, open: values.open });
        case 'report':
        case 'open': {
            const file = rerenderReport(rootOf(arg1), path.resolve(rootOf(arg1), out));
            if (!file) {
                console.log('Rode "farol analyze" antes.');
                return 2;
            }
            if (cmd === 'open' || values.open)
                openInBrowser(file);
            console.log(`✔ ${file}`);
            return 0;
        }
        case 'hook': return hook(rootOf(arg2), arg1 ?? '');
        default:
            console.error(`Comando desconhecido: ${cmd}\n\n${HELP}`);
            return 2;
    }
}
main().then((code) => { process.exitCode = code; }, (err) => { console.error(err); process.exitCode = 2; });
