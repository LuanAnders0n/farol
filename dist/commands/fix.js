import { readdirSync } from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../config.js';
import { detectNodeFlavor, detectStacks, findDotnetTarget } from '../detect.js';
import { FAROL_ROOT, findTool, resolvePackageBin, run, runNodeBin } from '../util.js';
/** Aplica as correções automáticas das ferramentas. Sempre revise com "git diff" depois. */
export async function fix(root) {
    const cfg = loadConfig(root);
    const stacks = detectStacks(root);
    let code = 0;
    if (stacks.includes('node')) {
        const own = readdirSync(root).some((f) => /^eslint\.config\.(js|mjs|cjs|ts|mts|cts)$/.test(f));
        const bin = (own ? resolvePackageBin('eslint', 'eslint', root) : null) ?? resolvePackageBin('eslint', 'eslint', FAROL_ROOT);
        const args = ['.', '--fix', '--no-error-on-unmatched-pattern'];
        if (!own)
            args.push('--config', path.join(FAROL_ROOT, 'configs', 'eslint.config.js'));
        const flavor = detectNodeFlavor(root);
        process.env.FAROL_ROOT = root;
        process.env.FAROL_IGNORE = cfg.ignore.join(',');
        process.env.FAROL_RUNTIME = flavor.runtime;
        process.env.FAROL_FRAMEWORK = flavor.framework;
        console.log('🔧 eslint --fix ...');
        const r = await runNodeBin(bin, args, root);
        if (r.code === 2) {
            console.error(r.stderr.trim());
            code = 1;
        }
    }
    if (stacks.includes('dotnet')) {
        const { target, error } = findDotnetTarget(root, cfg.dotnetSolution);
        if (!target) {
            console.error(error);
            code = 1;
        }
        else {
            console.log('🔧 dotnet format (espaços, estilo e correções dos analisadores) ...');
            const r = await run('dotnet', ['format', target, '--verbosity', 'minimal'], { cwd: root, timeoutMs: 30 * 60_000 });
            if (r.notFound) {
                console.error('dotnet SDK não encontrado.');
                code = 1;
            }
            else if (r.code !== 0) {
                console.error((r.stdout + r.stderr).trim().split('\n').slice(-5).join('\n'));
                code = 1;
            }
        }
    }
    if (stacks.includes('python')) {
        const ruff = await findTool('ruff', root);
        if (!ruff) {
            console.error('Ruff não encontrado (pip install ruff).');
            code = 1;
        }
        else {
            console.log('🔧 ruff check --fix ...');
            // só correções seguras; o projeto com config própria usa as regras dele
            const r = await run(ruff, ['check', '--fix', '--exit-zero', '.'], { cwd: root, timeoutMs: 10 * 60_000 });
            if (r.code !== 0) {
                console.error(r.stderr.trim());
                code = 1;
            }
        }
    }
    if (stacks.includes('java'))
        console.log('ℹ Java: sem correção automática (use as ações rápidas da sua IDE nos achados do PMD).');
    const diff = await run('git', ['diff', '--stat'], { cwd: root });
    console.log(diff.code === 0 && diff.stdout.trim() ? `\nArquivos alterados:\n${diff.stdout}\nRevise com "git diff" antes de commitar.` : '\nNada a corrigir automaticamente.');
    return code;
}
