#!/usr/bin/env node
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { isEnabled, loadConfig } from './config.js';
import { detectStacks, dockerfiles, stackLabel } from './detect.js';
import { evaluateGate } from './gate.js';
import { autoNewCodeRef, changedLines, gitInfo, stagedFiles } from './git.js';
import { computeHotspots } from './hotspots.js';
import { checkCommit, checkCommits } from './commands/tickets.js';
import { hotspotsCommand, printHotspots } from './commands/hotspots.js';
import { appendHistory, severityCounts } from './history.js';
import { init } from './init.js';
import { applyIgnores, dedupe, loadBaseline, loadIgnoreRules, markNew, writeBaseline, BASELINE_FILE } from './precision.js';
import { printSummary } from './report/console.js';
import { toGitlabCodeQuality } from './report/gitlab.js';
import { toSarif } from './report/sarif.js';
import { runJobs } from './runner.js';
import { SEVERITY_ORDER } from './types.js';
import { auditCollector } from './collectors/npm-audit.js';
import { coverageCollector } from './collectors/coverage.js';
import { dotnetBuildCollector, dotnetVulnCollector } from './collectors/dotnet.js';
import { eslintCollector, projectHasEslintConfig } from './collectors/eslint.js';
import { jscpdCollector } from './collectors/jscpd.js';
import { knipCollector } from './collectors/knip.js';
import { secretsCollector } from './collectors/secrets.js';
import { semgrepCollector } from './collectors/semgrep.js';
import { tscCollector, tscStrictCollector } from './collectors/tsc.js';
import { licensesCollector } from './collectors/licenses.js';
import { hadolintCollector, trivyCollector } from './collectors/docker.js';
import { pipAuditCollector, pyrightCollector, ruffCollector } from './collectors/python.js';
import { javaBuildCollector, osvCollector, pmdCollector } from './collectors/java.js';
import { doctor } from './commands/doctor.js';
import { lifecycleCollector } from './collectors/lifecycle.js';
import { smokeCollector, smokeLogin } from './collectors/smoke.js';
import { depcruiseCollector, dotnetArchitectureCollector } from './collectors/architecture.js';
import { npmOutdatedCollector, nugetOutdatedCollector } from './collectors/outdated.js';
import { explain } from './commands/explain.js';
import { fix } from './commands/fix.js';
import { hook } from './commands/hook.js';
import { rerenderReport } from './commands/report.js';
import { canOpenBrowser, openInBrowser } from './commands/open.js';
import { stats } from './commands/stats.js';
const HELP = `farol — analisador de código (JS/TS, C#/.NET, Python, Java)

Comandos:
  farol init                  prepara o projeto (config, analisadores .NET, .gitignore)
  farol analyze [caminho]     roda a análise completa e aplica o quality gate
      --since <ref>           gate só no código alterado desde <ref> (ex.: origin/main)
      --staged                modo pre-commit: só arquivos staged, rápido
      --only <stack>          limita a uma stack: node, dotnet, python, java
      --no-gate               nunca quebra (só reporta)
      --out <pasta>           pasta dos relatórios (padrão .farol)
      --open                  abre o relatório no navegador ao terminar
  farol baseline              aceita os problemas atuais; o gate passa a barrar só os novos
  farol doctor                mostra quais ferramentas estão instaladas para este projeto
  farol smoke [--url <url>]   abre as rotas do front num navegador: erro de console, tela branca, API 5xx
  farol smoke --login         faz login uma vez e salva a sessão para os próximos smoke tests
  farol stats                 regras e arquivos que mais geram achados (para calibrar)
  farol fix                   aplica correções automáticas (eslint --fix, dotnet format)
  farol explain [--max 10]    explica os achados com IA (Anthropic ou API compatível com OpenAI)
  farol open                  abre o último relatório no navegador
  farol open smoke            abre o último relatório do smoke
  farol report                regera o report.html
  farol hotspots [--months 12] [--top 10]  por onde começar: arquivos que mais mudam, quebram e têm problemas
  farol check-commits [--since <ref>]     CI: o MR cita o chamado (título, branch ou commit)?
  farol hook install|uninstall  liga/desliga os hooks: análise no pre-commit e chamado no commit-msg

Coletores: eslint, tsc, knip, audit, licenses (JS/TS) · dotnet-build, nuget-audit (.NET)
           ruff, pyright, pip-audit (Python) · java-build, pmd, osv (Java)
           jscpd, secrets, semgrep, coverage, hadolint, trivy (todos)`;
async function analyze(root, opts) {
    const config = loadConfig(root);
    const outDir = path.resolve(root, opts.out, opts.sub ?? (opts.staged ? 'staged' : ''));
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
    let refLabel;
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
        let ref = opts.since ?? process.env.CI_MERGE_REQUEST_DIFF_BASE_SHA;
        refLabel = opts.since ?? (ref ? 'base do MR' : undefined);
        // newCodeOnly sem baseline: descobre sozinho contra o que comparar
        if (!ref && config.newCodeOnly && !opts.ignoreBaseline && !loadBaseline(root)) {
            const auto = await autoNewCodeRef(root);
            if (auto) {
                ref = auto.ref;
                refLabel = auto.label;
            }
            else
                notes.push('newCodeOnly: sem histórico do git para comparar. Rode "farol baseline" para aceitar o estado atual.');
        }
        if (ref) {
            const d = await changedLines(root, ref);
            if (d.changed)
                ctx.changed = d.changed;
            else
                notes.push(`--since ${ref}: ${d.error}. Considerando o projeto inteiro.`);
        }
    }
    const label = stackLabel(root, stacks);
    if (!opts.staged)
        console.log(`🔦 Analisando ${root} [${label.join(' + ')}]${ctx.changed ? ` · código novo desde ${refLabel ?? 'a referência'}` : ''}`);
    else
        console.log(`🔦 Farol pre-commit: ${ctx.files.length} arquivo(s) staged`);
    const jobs = [];
    const want = (name, stack) => (!stack || stacks.includes(stack)) && isEnabled(config, name);
    if (opts.staged) {
        // pre-commit precisa ser rápido: só o que roda por arquivo
        if (want('eslint', 'node'))
            jobs.push({ name: 'eslint', run: () => eslintCollector(ctx) });
        if (want('eslint-farol', 'node') && projectHasEslintConfig(root))
            jobs.push({ name: 'eslint-farol', run: () => eslintCollector(ctx, 'extras') });
        if (want('ruff', 'python'))
            jobs.push({ name: 'ruff', run: () => ruffCollector(ctx) });
        if (want('secrets'))
            jobs.push({ name: 'secrets', run: () => secretsCollector(ctx) });
        if (config.collectors.semgrep === true)
            jobs.push({ name: 'semgrep', run: () => semgrepCollector(ctx, stacks) });
    }
    else {
        if (want('eslint', 'node'))
            jobs.push({ name: 'eslint', run: () => eslintCollector(ctx) });
        if (want('eslint-farol', 'node') && projectHasEslintConfig(root))
            jobs.push({ name: 'eslint-farol', run: () => eslintCollector(ctx, 'extras') });
        if (want('tsc', 'node'))
            jobs.push({ name: 'tsc', run: () => tscCollector(ctx) });
        if (want('tsc', 'node') && config.strict.typescript)
            jobs.push({ name: 'tsc-strict', run: () => tscStrictCollector(ctx), after: 'tsc' });
        if (want('knip', 'node'))
            jobs.push({ name: 'knip', run: () => knipCollector(ctx) });
        if (want('audit', 'node'))
            jobs.push({ name: 'audit', run: () => auditCollector(ctx) });
        if (want('licenses', 'node'))
            jobs.push({ name: 'licenses', run: () => licensesCollector(ctx) });
        if (want('outdated', 'node'))
            jobs.push({ name: 'outdated', run: () => npmOutdatedCollector(ctx) });
        if (want('architecture', 'node'))
            jobs.push({ name: 'architecture', run: () => depcruiseCollector(ctx) });
        if (want('architecture', 'dotnet'))
            jobs.push({ name: 'architecture-net', run: () => dotnetArchitectureCollector(ctx) });
        if (want('ruff', 'python'))
            jobs.push({ name: 'ruff', run: () => ruffCollector(ctx) });
        if (want('pyright', 'python'))
            jobs.push({ name: 'pyright', run: () => pyrightCollector(ctx) });
        if (want('pip-audit', 'python'))
            jobs.push({ name: 'pip-audit', run: () => pipAuditCollector(ctx) });
        // Java: o build baixa as dependências que o PMD e o OSV não precisam, então rodam independentes
        if (want('java-build', 'java'))
            jobs.push({ name: 'java-build', run: () => javaBuildCollector(ctx) });
        if (want('pmd', 'java'))
            jobs.push({ name: 'pmd', run: () => pmdCollector(ctx) });
        if (want('osv', 'java'))
            jobs.push({ name: 'osv', run: () => osvCollector(ctx) });
        // build primeiro: ele faz o restore que o "dotnet list package" precisa
        if (want('dotnet-build', 'dotnet'))
            jobs.push({ name: 'dotnet-build', run: () => dotnetBuildCollector(ctx) });
        if (want('nuget-audit', 'dotnet'))
            jobs.push({ name: 'nuget-audit', run: () => dotnetVulnCollector(ctx), after: 'dotnet-build' });
        if (want('nuget-outdated', 'dotnet'))
            jobs.push({ name: 'nuget-outdated', run: () => nugetOutdatedCollector(ctx), after: 'dotnet-build' });
        if (want('jscpd'))
            jobs.push({ name: 'jscpd', run: () => jscpdCollector(ctx, stacks) });
        if (want('secrets'))
            jobs.push({ name: 'secrets', run: () => secretsCollector(ctx) });
        if (want('semgrep'))
            jobs.push({ name: 'semgrep', run: async () => {
                    const r = await semgrepCollector(ctx, stacks);
                    // Semgrep é opcional: sem ele instalado, só avisa se foi ligado explicitamente
                    if (config.collectors.semgrep !== true)
                        r.warnings = r.warnings.filter((w) => !w.startsWith('Semgrep não instalado'));
                    return r;
                } });
        if (want('coverage'))
            jobs.push({ name: 'coverage', run: () => coverageCollector(ctx) });
        if (want('lifecycle'))
            jobs.push({ name: 'lifecycle', run: () => lifecycleCollector(ctx, stacks) });
        if (opts.onlyJobs?.includes('smoke') || (config.smoke.inAnalyze && config.smoke.url))
            jobs.push({ name: 'smoke', run: () => smokeCollector(ctx) });
        const hasDocker = dockerfiles(root).length > 0;
        if (want('hadolint') && hasDocker)
            jobs.push({ name: 'hadolint', run: () => hadolintCollector(ctx) });
        if (want('trivy') && (hasDocker || config.docker.image))
            jobs.push({ name: 'trivy', run: () => trivyCollector(ctx) });
    }
    if (opts.onlyJobs)
        jobs.splice(0, jobs.length, ...jobs.filter((j) => opts.onlyJobs.includes(j.name)));
    // Em paralelo, com limite: as ferramentas já usam vários núcleos, então 2 por vez é o equilíbrio padrão
    const limit = Math.max(1, Math.min(8, config.parallel ?? 2));
    const results = await runJobs(jobs, limit, opts.staged);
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
    // ranking "por onde começar" (não afeta o gate)
    let hotspots = null;
    if (!opts.staged && !opts.sub && isEnabled(config, 'hotspots')) {
        hotspots = await computeHotspots(root, findings, config);
        for (const w of hotspots?.warnings ?? [])
            warnings.push({ tool: 'hotspots', message: w });
    }
    writeFileSync(path.join(outDir, 'farol.sarif'), JSON.stringify(toSarif(results.map((r) => ({ ...r, findings: findings.filter((f) => f.tool === r.tool) }))), null, 2));
    writeFileSync(path.join(outDir, 'gl-code-quality.json'), JSON.stringify(toGitlabCodeQuality(findings), null, 2));
    writeFileSync(path.join(outDir, 'findings.json'), JSON.stringify({
        generatedAt: new Date().toISOString(), ...git, stacks: label, gate, metrics, warnings, ignoredCount: ignored.length, findings,
        ...(hotspots ? { hotspots } : {}),
    }, null, 2));
    if (!opts.staged) {
        appendHistory(outDir, {
            date: new Date().toISOString(), ...git, total: findings.length, newCount: findings.filter((f) => f.isNew !== false).length,
            bySeverity: severityCounts(findings), coverage: metrics.coverage?.coveragePercent, duplication: metrics.jscpd?.duplicationPercent, passed: gate.passed,
        });
    }
    const reportFile = rerenderReport(root, outDir);
    printSummary(config, findings, results, gate, path.relative(root, outDir) || '.', ignored.length, opts.staged);
    if (hotspots?.hotspots.length)
        printHotspots(hotspots, 5);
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
            login: { type: 'boolean', default: false },
            url: { type: 'string' },
            months: { type: 'string' },
            top: { type: 'string' },
            help: { type: 'boolean', short: 'h' },
        },
    });
    const [cmd, arg1, arg2] = positionals;
    if (values.help || !cmd) {
        console.log(HELP);
        return 0;
    }
    const rootOf = (p) => {
        const dir = path.resolve(p ?? '.');
        if (!existsSync(dir) || !statSync(dir).isDirectory()) {
            const hint = p === 'open' && cmd === 'smoke' ? ' Para abrir o relatório do smoke, use: farol open smoke' : '';
            console.error(`Pasta não encontrada: ${dir}.${hint}`);
            process.exit(2);
        }
        return dir;
    };
    const out = values.out;
    switch (cmd) {
        case 'init': return init(rootOf(arg1));
        case 'analyze': {
            if (values.only && !['node', 'front', 'dotnet', 'python', 'java'].includes(values.only)) {
                console.error('--only aceita node, dotnet, python ou java');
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
        case 'doctor': return doctor(rootOf(arg1));
        case 'smoke': {
            const root = rootOf(arg1);
            if (values.url)
                process.env.FAROL_SMOKE_URL = values.url;
            if (values.login) {
                const config = loadConfig(root);
                return smokeLogin({ root, outDir: path.resolve(root, out, 'smoke'), config });
            }
            return (await analyze(root, { out, gate: !values['no-gate'], staged: false, onlyJobs: ['smoke'], sub: 'smoke', open: values.open })).code;
        }
        case 'fix': return fix(rootOf(arg1));
        case 'explain': return explain(rootOf(arg1), { out, max: Number(values.max) || 10, all: values.all, open: values.open });
        case 'report':
        case 'open': {
            // "farol open smoke" abre o relatório do smoke (que fica em .farol/smoke)
            const smokeReport = arg1 === 'smoke';
            const root = rootOf(smokeReport ? arg2 : arg1);
            const file = rerenderReport(root, path.resolve(root, out, smokeReport ? 'smoke' : ''));
            if (!file) {
                console.log(smokeReport ? 'Rode "farol smoke" antes.' : 'Rode "farol analyze" antes.');
                return 2;
            }
            if (cmd === 'open' || values.open)
                openInBrowser(file);
            console.log(`✔ ${file}`);
            return 0;
        }
        case 'hook': return hook(rootOf(arg2), arg1 ?? '');
        case 'hotspots': return hotspotsCommand(rootOf(arg1), out, { months: values.months ? Number(values.months) : undefined, top: values.top ? Number(values.top) : undefined, open: values.open });
        case 'check-commit': return checkCommit(process.cwd(), arg1 ?? '.git/COMMIT_EDITMSG');
        case 'check-commits': return checkCommits(rootOf(arg1), values.since);
        default:
            console.error(`Comando desconhecido: ${cmd}\n\n${HELP}`);
            return 2;
    }
}
main().then((code) => { process.exitCode = code; }, (err) => { console.error(err); process.exitCode = 2; });
