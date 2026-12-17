import { readdirSync, statSync } from 'node:fs';
import { globToRegExp } from '../glob.js';
import path from 'node:path';
import { FAROL_ROOT, makeFinding, readJson, run, toRepoPath } from '../util.js';
const NOISE = ['**/pnpm-lock.yaml', '**/package-lock.json', '**/yarn.lock', '**/packages.lock.json', '**/*.min.js', '**/*.map'];
/** Usa o gitleaks se estiver instalado (mais regras); senão o secretlint, que vem junto com o Farol. */
export async function secretsCollector(ctx) {
    const result = { tool: 'secrets', findings: [], warnings: [] };
    const add = (rule, msg, file, line, column) => result.findings.push(makeFinding({
        tool: 'secrets', ruleId: `secret/${rule}`, severity: 'blocker', category: 'vulnerability',
        message: `Segredo exposto no código: ${msg}. Remova, troque (rotacione) a credencial e use variável de ambiente.`,
        file: toRepoPath(ctx.root, file), line, column,
    }, ctx.config.severityOverrides));
    // ---- gitleaks (opcional) ----
    if (ctx.config.collectors.gitleaks !== false && !ctx.files) {
        const ver = await run('gitleaks', ['version'], { cwd: ctx.root, timeoutMs: 15_000 });
        if (!ver.notFound && ver.code === 0) {
            const report = path.join(ctx.outDir, 'raw', 'gitleaks.json');
            const res = await run('gitleaks', ['dir', '.', '--report-format', 'json', '--report-path', report, '--redact', '--no-banner', '--exit-code', '0'], { cwd: ctx.root });
            const items = readJson(report);
            if (items) {
                for (const g of items) {
                    if (/(^|\/)(node_modules|\.farol|dist|bin|obj)\//.test(g.File.split(path.sep).join('/')))
                        continue;
                    add(g.RuleID, g.Description, path.resolve(ctx.root, g.File), g.StartLine, g.StartColumn);
                }
                result.metrics = { engine: 1 };
                return result;
            }
            result.warnings.push(`gitleaks falhou (código ${res.code}), usando secretlint.`);
        }
    }
    // ---- secretlint (padrão), rodando dentro do próprio processo ----
    const files = ctx.files ?? (await listProjectFiles(ctx.root, [...ctx.config.ignore, ...NOISE]));
    if (!files.length)
        return result;
    let engine;
    try {
        const { createEngine } = await import('@secretlint/node');
        engine = await createEngine({
            cwd: FAROL_ROOT, formatter: 'unix', color: false, maskSecrets: true,
            configFileJSON: { rules: [{ id: '@secretlint/secretlint-rule-preset-recommend' }] },
        });
    }
    catch (err) {
        result.warnings.push(`secretlint não carregou: ${err.message}`);
        return result;
    }
    // em lotes, para não estourar memória em repositórios grandes
    const re = /^(.+?):(\d+):(\d+): (?:\[(\w+)\] )?(.*?) \[\w+\/(.+)\]$/;
    for (let i = 0; i < files.length; i += 500) {
        const { output } = await engine.executeOnFiles({ filePathList: files.slice(i, i + 500) });
        for (const line of output.split(/\r?\n/)) {
            const m = re.exec(line);
            if (!m)
                continue;
            const rule = (m[4] ?? m[6].split('/').pop()).toLowerCase();
            add(rule, m[5].replace(/\(\*+\)|: \*+$/g, '').trim(), path.resolve(ctx.root, m[1]), Number(m[2]), Number(m[3]));
        }
    }
    result.metrics = { files: files.length };
    return result;
}
const BINARY = /\.(png|jpe?g|gif|webp|ico|svg|bmp|tiff?|pdf|zip|gz|tgz|7z|rar|jar|dll|exe|so|dylib|pdb|nupkg|woff2?|ttf|eot|otf|mp[34]|mov|avi|webm|wasm|db|sqlite|snk|pfx)$/i;
const SKIP_DIRS = new Set(['node_modules', '.git', '.farol', 'bin', 'obj', 'dist', 'build', 'coverage', '.next', 'out', '.nuxt', '.output', '.svelte-kit', '.angular', '.turbo', '.vercel', '.cache', '.vs', '.idea']);
/**
 * Arquivos a varrer. Em repositório git usa "git ls-files" (respeita o .gitignore: nada de .next, builds, etc.).
 * Fora do git, percorre as pastas pulando as de build. Ignora binários e arquivos acima de 1 MB.
 */
async function listProjectFiles(root, ignore) {
    const ignored = ignore.map(globToRegExp);
    const keep = (rel) => !BINARY.test(rel) && !ignored.some((r) => r.test(rel));
    let rels = null;
    const git = await run('git', ['ls-files', '-co', '--exclude-standard'], { cwd: root, timeoutMs: 60_000 });
    if (git.code === 0)
        rels = git.stdout.split(/\r?\n/).filter(Boolean);
    if (!rels) {
        rels = [];
        const walk = (dir) => {
            let entries;
            try {
                entries = readdirSync(dir, { withFileTypes: true });
            }
            catch {
                return;
            }
            for (const e of entries) {
                if (e.isDirectory()) {
                    if (!SKIP_DIRS.has(e.name))
                        walk(path.join(dir, e.name));
                }
                else if (e.isFile())
                    rels.push(path.relative(root, path.join(dir, e.name)).split(path.sep).join('/'));
            }
        };
        walk(root);
    }
    return rels.filter(keep).map((r) => path.join(root, r)).filter((abs) => {
        try {
            return statSync(abs).size < 1_000_000;
        }
        catch {
            return false;
        }
    });
}
